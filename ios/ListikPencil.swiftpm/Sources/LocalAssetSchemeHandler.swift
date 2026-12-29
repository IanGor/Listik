import Foundation
import WebKit

/// Fallback `WKURLSchemeHandler` serving the bundled experimental PWA directly from
/// `Bundle.main` (`listik-app://local/`) with zero network/ATS/sandbox dependencies
/// if the loopback `LocalWebServer` cannot bind inside Swift Playgrounds.
final class LocalAssetSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "listik-app"
    static let startURL = URL(string: "listik-app://local/index.html")!

    private let rootDirectory: URL

    init(rootDirectory: URL) {
        self.rootDirectory = rootDirectory
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }

        let path = url.path.isEmpty ? "/index.html" : url.path
        guard let resolved = LocalHTTPHelper.resolveFileURL(path: path, root: rootDirectory) else {
            urlSchemeTask.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }

        let fm = FileManager.default
        var targetURL = resolved
        var isDir: ObjCBool = false
        if fm.fileExists(atPath: targetURL.path, isDirectory: &isDir), isDir.boolValue {
            targetURL = targetURL.appendingPathComponent("index.html")
        } else if !fm.fileExists(atPath: targetURL.path), targetURL.pathExtension.isEmpty {
            targetURL = rootDirectory.appendingPathComponent("index.html")
        }

        guard let data = try? Data(contentsOf: targetURL) else {
            let response = HTTPURLResponse(
                url: url,
                statusCode: 404,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "text/plain; charset=utf-8"]
            )!
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(Data("Not Found".utf8))
            urlSchemeTask.didFinish()
            return
        }

        let mime = LocalHTTPHelper.mimeType(for: targetURL.pathExtension)
        let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": mime,
                "Content-Length": "\(data.count)",
                "Cache-Control": "no-cache",
                "Access-Control-Allow-Origin": "*",
            ]
        )!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Synchronous in-memory response; nothing pending to cancel.
    }
}
