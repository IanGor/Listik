import Foundation
import Network

/// Lightweight in-process HTTP server on `127.0.0.1` so the bundled PWA runs
/// in a real Secure Context (`crypto.subtle`, Argon2 WASM, IndexedDB, Web Workers)
/// with a stable origin across relaunches.
final class LocalWebServer {
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "dev.listik.local-web-server")
    private let rootDirectory: URL
    private(set) var port: UInt16 = 0

    init(rootDirectory: URL) {
        self.rootDirectory = rootDirectory
    }

    deinit {
        stop()
    }

    func start(preferredPort: UInt16 = NotebookConstants.preferredServerPort, completion: @escaping (Result<URL, Error>) -> Void) {
        startListener(port: NWEndpoint.Port(rawValue: preferredPort), allowFallback: true, completion: completion)
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func startListener(port requestedPort: NWEndpoint.Port?, allowFallback: Bool, completion: @escaping (Result<URL, Error>) -> Void) {
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        params.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: NWEndpoint.Host.ipv4(.loopback),
            port: requestedPort ?? .any
        )

        let listener: NWListener
        do {
            listener = try NWListener(using: params)
        } catch {
            if allowFallback && requestedPort != nil {
                startListener(port: nil, allowFallback: false, completion: completion)
            } else {
                completion(.failure(error))
            }
            return
        }

        var didComplete = false
        listener.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            switch state {
            case .ready:
                guard !didComplete else { return }
                didComplete = true
                let actualPort = listener.port?.rawValue ?? 0
                self.port = actualPort
                if let url = URL(string: "http://127.0.0.1:\(actualPort)/") {
                    completion(.success(url))
                } else {
                    completion(.failure(NSError(domain: "LocalWebServer", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid server port"])))
                }
            case .failed(let error):
                listener.cancel()
                guard !didComplete else { return }
                if allowFallback && requestedPort != nil {
                    didComplete = true
                    self.startListener(port: nil, allowFallback: false, completion: completion)
                } else {
                    didComplete = true
                    completion(.failure(error))
                }
            default:
                break
            }
        }

        listener.newConnectionHandler = { [weak self] connection in
            self?.handle(connection)
        }

        self.listener = listener
        listener.start(queue: queue)
    }

    private func handle(_ connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { [weak self] data, _, _, error in
            guard let self, error == nil, let data, let raw = String(data: data, encoding: .utf8) else {
                connection.cancel()
                return
            }
            let response = self.buildResponse(for: raw)
            connection.send(
                content: response,
                contentContext: .finalMessage,
                isComplete: true,
                completion: .contentProcessed { [weak self] _ in
                    self?.queue.asyncAfter(deadline: .now() + 0.2) {
                        connection.cancel()
                    }
                }
            )
        }
    }

    private func buildResponse(for rawRequest: String) -> Data {
        guard let req = LocalHTTPHelper.parseRequestTarget(from: rawRequest) else {
            return LocalHTTPHelper.httpResponse(
                status: 400,
                reason: "Bad Request",
                mimeType: "text/plain; charset=utf-8",
                body: Data("Bad Request".utf8)
            )
        }
        guard req.method == "GET" || req.method == "HEAD" else {
            return LocalHTTPHelper.httpResponse(
                status: 405,
                reason: "Method Not Allowed",
                mimeType: "text/plain; charset=utf-8",
                body: Data("Method Not Allowed".utf8),
                headOnly: req.method == "HEAD"
            )
        }
        guard let fileURL = LocalHTTPHelper.resolveFileURL(path: req.path, root: rootDirectory) else {
            return LocalHTTPHelper.httpResponse(
                status: 403,
                reason: "Forbidden",
                mimeType: "text/plain; charset=utf-8",
                body: Data("Forbidden".utf8),
                headOnly: req.method == "HEAD"
            )
        }

        let fm = FileManager.default
        var targetURL = fileURL
        var isDir: ObjCBool = false
        if fm.fileExists(atPath: targetURL.path, isDirectory: &isDir), isDir.boolValue {
            targetURL = targetURL.appendingPathComponent("index.html")
        } else if !fm.fileExists(atPath: targetURL.path), targetURL.pathExtension.isEmpty {
            targetURL = rootDirectory.appendingPathComponent("index.html")
        }

        guard let body = try? Data(contentsOf: targetURL) else {
            return LocalHTTPHelper.httpResponse(
                status: 404,
                reason: "Not Found",
                mimeType: "text/plain; charset=utf-8",
                body: Data("Not Found".utf8),
                headOnly: req.method == "HEAD"
            )
        }

        let mime = LocalHTTPHelper.mimeType(for: targetURL.pathExtension)
        return LocalHTTPHelper.httpResponse(
            status: 200,
            reason: "OK",
            mimeType: mime,
            body: body,
            headOnly: req.method == "HEAD"
        )
    }
}
