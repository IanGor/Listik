import Foundation
import Network

/// Lightweight in-process HTTP server on `127.0.0.1` so the bundled PWA runs
/// in a real Secure Context (`crypto.subtle`, Argon2 WASM, IndexedDB, Web Workers)
/// with a stable origin across relaunches, plus a streaming same-origin HTTPS proxy
/// (`/__sync_proxy?url=...`) so sync works without CORS errors from `127.0.0.1`.
final class LocalWebServer {
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "dev.listik.local-web-server")
    private let rootDirectory: URL
    private var isReady = false
    private var preferredPort: UInt16 = NotebookConstants.preferredServerPort
    private(set) var port: UInt16 = 0

    init(rootDirectory: URL) {
        self.rootDirectory = rootDirectory
    }

    deinit {
        stop()
    }

    func start(preferredPort: UInt16 = NotebookConstants.preferredServerPort, completion: @escaping (Result<URL, Error>) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            self.preferredPort = preferredPort
            self.listener?.cancel()
            self.listener = nil
            self.isReady = false
            self.startListener(port: NWEndpoint.Port(rawValue: preferredPort), allowFallback: true, completion: completion)
        }
    }

    func ensureRunning(completion: @escaping (Result<URL, Error>) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            if self.isReady,
               self.listener != nil,
               self.port != 0,
               let url = URL(string: "http://127.0.0.1:\(self.port)/") {
                completion(.success(url))
                return
            }
            self.listener?.cancel()
            self.listener = nil
            self.isReady = false
            let targetPort = self.port != 0 ? self.port : self.preferredPort
            self.startListener(port: NWEndpoint.Port(rawValue: targetPort), allowFallback: true, completion: completion)
        }
    }

    func stop() {
        isReady = false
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
                if self.listener === listener {
                    self.isReady = true
                }
                guard !didComplete else { return }
                didComplete = true
                let actualPort = listener.port?.rawValue ?? 0
                self.port = actualPort
                if let url = URL(string: "http://127.0.0.1:\(actualPort)/") {
                    completion(.success(url))
                } else {
                    completion(.failure(NSError(domain: "LocalWebServer", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid server port"])))
                }
            case .waiting:
                if self.listener === listener {
                    self.isReady = false
                }
            case .failed(let error):
                listener.cancel()
                if self.listener === listener {
                    self.isReady = false
                    self.listener = nil
                }
                guard !didComplete else { return }
                if allowFallback && requestedPort != nil {
                    didComplete = true
                    self.startListener(port: nil, allowFallback: false, completion: completion)
                } else {
                    didComplete = true
                    completion(.failure(error))
                }
            case .cancelled:
                if self.listener === listener {
                    self.isReady = false
                    self.listener = nil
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
        receiveRequest(on: connection, buffer: Data())
    }

    private func receiveRequest(on connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] chunk, _, isComplete, error in
            guard let self else {
                connection.cancel()
                return
            }
            if error != nil {
                connection.cancel()
                return
            }
            var next = buffer
            if let chunk {
                next.append(chunk)
            }

            if let parsed = LocalHTTPHelper.parseHTTPRequestHead(from: next) {
                let totalNeeded = parsed.bodyStartIndex + parsed.contentLength
                if next.count >= totalNeeded || isComplete {
                    let start = next.index(next.startIndex, offsetBy: min(parsed.bodyStartIndex, next.count))
                    let end = next.index(next.startIndex, offsetBy: min(totalNeeded, next.count))
                    let body = start < end ? Data(next[start..<end]) : Data()
                    self.dispatch(
                        connection: connection,
                        method: parsed.method,
                        target: parsed.target,
                        headers: parsed.headers,
                        body: body
                    )
                    return
                }
            } else if next.count > 65_536 || (isComplete && next.isEmpty) {
                connection.cancel()
                return
            }

            if isComplete {
                connection.cancel()
                return
            }
            self.receiveRequest(on: connection, buffer: next)
        }
    }

    private func dispatch(
        connection: NWConnection,
        method: String,
        target: String,
        headers: [(String, String)],
        body: Data
    ) {
        let pathOnly = target.split(separator: "?", maxSplits: 1).first.map(String.init) ?? "/"
        if pathOnly == "/__sync_proxy" {
            handleSyncProxy(connection: connection, method: method, target: target, headers: headers, body: body)
            return
        }

        let decodedPath = pathOnly.removingPercentEncoding ?? pathOnly
        let response = buildStaticResponse(method: method, path: decodedPath)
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

    private func handleSyncProxy(
        connection: NWConnection,
        method: String,
        target: String,
        headers: [(String, String)],
        body: Data
    ) {
        guard let targetURL = LocalHTTPHelper.parseProxyTargetURL(from: target) else {
            sendSimple(
                connection: connection,
                status: 400,
                reason: "Bad Request",
                body: "Invalid proxy target (HTTPS URL required)"
            )
            return
        }

        let allowedMethods: Set<String> = ["GET", "POST", "PUT", "DELETE", "HEAD"]
        guard allowedMethods.contains(method) else {
            sendSimple(connection: connection, status: 405, reason: "Method Not Allowed", body: "Method Not Allowed")
            return
        }

        var request = URLRequest(url: targetURL)
        request.httpMethod = method
        request.timeoutInterval = 3600

        let allowedHeaders: Set<String> = [
            "authorization",
            "content-type",
            "x-seq",
            "if-match",
            "if-none-match",
            "accept",
        ]
        for (key, value) in headers {
            if allowedHeaders.contains(key.lowercased()) {
                request.setValue(value, forHTTPHeaderField: key)
            }
        }
        if !body.isEmpty && method != "GET" && method != "HEAD" {
            request.httpBody = body
        }

        let delegate = StreamingProxyDelegate(connection: connection, queue: queue, headOnly: method == "HEAD")
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 3600
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        let task = session.dataTask(with: request)
        delegate.attach(session: session, task: task)

        connection.stateUpdateHandler = { state in
            switch state {
            case .cancelled, .failed:
                delegate.cancel()
            default:
                break
            }
        }

        task.resume()
    }

    private func sendSimple(connection: NWConnection, status: Int, reason: String, body: String) {
        let response = LocalHTTPHelper.httpResponse(
            status: status,
            reason: reason,
            mimeType: "text/plain; charset=utf-8",
            body: Data(body.utf8)
        )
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

    private func buildStaticResponse(method: String, path: String) -> Data {
        guard method == "GET" || method == "HEAD" else {
            return LocalHTTPHelper.httpResponse(
                status: 405,
                reason: "Method Not Allowed",
                mimeType: "text/plain; charset=utf-8",
                body: Data("Method Not Allowed".utf8),
                headOnly: method == "HEAD"
            )
        }
        guard let fileURL = LocalHTTPHelper.resolveFileURL(path: path, root: rootDirectory) else {
            return LocalHTTPHelper.httpResponse(
                status: 403,
                reason: "Forbidden",
                mimeType: "text/plain; charset=utf-8",
                body: Data("Forbidden".utf8),
                headOnly: method == "HEAD"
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
                headOnly: method == "HEAD"
            )
        }

        let mime = LocalHTTPHelper.mimeType(for: targetURL.pathExtension)
        return LocalHTTPHelper.httpResponse(
            status: 200,
            reason: "OK",
            mimeType: mime,
            body: body,
            headOnly: method == "HEAD"
        )
    }
}

/// Streams upstream HTTPS responses (including long-lived SSE `/events` streams)
/// directly over `NWConnection` using HTTP/1.1 chunked transfer encoding.
private final class StreamingProxyDelegate: NSObject, URLSessionDataDelegate {
    private let connection: NWConnection
    private let queue: DispatchQueue
    private let headOnly: Bool
    private var session: URLSession?
    private var task: URLSessionDataTask?
    private var sentHeaders = false
    private var noBodyStatus = false
    private var closed = false

    init(connection: NWConnection, queue: DispatchQueue, headOnly: Bool) {
        self.connection = connection
        self.queue = queue
        self.headOnly = headOnly
    }

    func attach(session: URLSession, task: URLSessionDataTask) {
        queue.async {
            self.session = session
            self.task = task
        }
    }

    func cancel() {
        queue.async {
            guard !self.closed else { return }
            self.closed = true
            self.task?.cancel()
            self.session?.invalidateAndCancel()
            self.task = nil
            self.session = nil
        }
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        queue.async {
            guard !self.closed else {
                completionHandler(.cancel)
                return
            }
            guard let http = response as? HTTPURLResponse else {
                completionHandler(.cancel)
                return
            }
            self.sentHeaders = true
            let status = http.statusCode
            let reason = HTTPURLResponse.localizedString(forStatusCode: status)
            self.noBodyStatus = self.headOnly || status == 204 || status == 304 || (100..<200).contains(status)

            var head = "HTTP/1.1 \(status) \(reason)\r\n"
            let forwardHeaders: Set<String> = [
                "content-type",
                "etag",
                "x-seq",
                "x-head",
                "cache-control",
            ]
            for (k, v) in http.allHeaderFields {
                let name = String(describing: k)
                if forwardHeaders.contains(name.lowercased()) {
                    head += "\(name): \(v)\r\n"
                }
            }
            if self.noBodyStatus {
                head += "Content-Length: 0\r\n"
            } else {
                head += "Transfer-Encoding: chunked\r\n"
            }
            head += "Connection: close\r\n\r\n"

            self.connection.send(content: Data(head.utf8), completion: .contentProcessed { _ in })
            completionHandler(.allow)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard !data.isEmpty else { return }
        queue.async {
            guard !self.closed, !self.noBodyStatus else { return }
            var chunk = Data("\(String(data.count, radix: 16))\r\n".utf8)
            chunk.append(data)
            chunk.append(Data("\r\n".utf8))
            self.connection.send(content: chunk, completion: .contentProcessed { _ in })
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        queue.async {
            guard !self.closed else { return }
            self.closed = true
            if !self.sentHeaders {
                let msg = error?.localizedDescription ?? "Upstream request failed"
                let resp = LocalHTTPHelper.httpResponse(
                    status: 502,
                    reason: "Bad Gateway",
                    mimeType: "text/plain; charset=utf-8",
                    body: Data(msg.utf8)
                )
                self.connection.send(
                    content: resp,
                    contentContext: .finalMessage,
                    isComplete: true,
                    completion: .contentProcessed { _ in
                        self.queue.asyncAfter(deadline: .now() + 0.1) {
                            self.connection.cancel()
                        }
                    }
                )
            } else if !self.noBodyStatus {
                let trailer = Data("0\r\n\r\n".utf8)
                self.connection.send(
                    content: trailer,
                    contentContext: .finalMessage,
                    isComplete: true,
                    completion: .contentProcessed { _ in
                        self.queue.asyncAfter(deadline: .now() + 0.1) {
                            self.connection.cancel()
                        }
                    }
                )
            } else {
                self.connection.send(
                    content: nil,
                    contentContext: .finalMessage,
                    isComplete: true,
                    completion: .contentProcessed { _ in
                        self.queue.asyncAfter(deadline: .now() + 0.1) {
                            self.connection.cancel()
                        }
                    }
                )
            }
            self.session?.finishTasksAndInvalidate()
            self.task = nil
            self.session = nil
        }
    }
}
