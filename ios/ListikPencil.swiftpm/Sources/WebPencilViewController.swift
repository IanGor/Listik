import UIKit
import WebKit

/// Hosts the full Listik PWA inside `WKWebView` and embeds `NativePencilHostView` (`PKCanvasView`)
/// directly over the `.notebook-scroll` area when a weekly notebook sheet is open.
final class WebPencilViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, NativePencilHostDelegate {
    private static let handlerName = "listikPencil"

    private let contentContainer = UIView()
    private var webView: WKWebView?
    private let pencilHost = NativePencilHostView()
    private var server: LocalWebServer?
    private var bundledServerURL: URL?

    var onOpenSettings: (() -> Void)?
    var onStatusChanged: ((String) -> Void)?

    private var customURLString: String = ""
    private var allowFingerDrawing: Bool = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.systemBackground

        contentContainer.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(contentContainer)
        NSLayoutConstraint.activate([
            contentContainer.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            contentContainer.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            contentContainer.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            contentContainer.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ])

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.userContentController.add(self, name: Self.handlerName)

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.scrollView.bounces = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        if #available(iOS 16.4, *) {
            wv.isInspectable = true
        }
        #endif
        self.webView = wv

        contentContainer.addSubview(wv)
        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: contentContainer.topAnchor),
            wv.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor),
            wv.bottomAnchor.constraint(equalTo: contentContainer.bottomAnchor),
        ])

        pencilHost.delegate = self
        contentContainer.addSubview(pencilHost)

        // Three-finger double tap opens the discreet experiment settings sheet.
        let settingsTap = UITapGestureRecognizer(target: self, action: #selector(handleSettingsGesture))
        settingsTap.numberOfTouchesRequired = 3
        settingsTap.numberOfTapsRequired = 2
        view.addGestureRecognizer(settingsTap)

        startBundledServerAndLoad()
    }

    deinit {
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.handlerName)
        server?.stop()
    }

    override var keyCommands: [UIKeyCommand]? {
        [
            UIKeyCommand(
                title: "Настройки оболочки PencilKit",
                action: #selector(handleSettingsGesture),
                input: ",",
                modifierFlags: .command
            )
        ]
    }

    @objc private func handleSettingsGesture() {
        onOpenSettings?()
    }

    func applySettings(customURL: String, allowFingerDrawing: Bool) {
        let trimmed = customURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let urlChanged = trimmed != customURLString
        self.customURLString = trimmed
        self.allowFingerDrawing = allowFingerDrawing
        pencilHost.setAllowFingerDrawing(allowFingerDrawing)
        if urlChanged {
            loadConfiguredURL()
        }
    }

    func reloadPWA() {
        loadConfiguredURL()
    }

    private func resolveWebAppDirectory() -> URL? {
        let fm = FileManager.default
        if let direct = Bundle.main.url(forResource: "WebApp", withExtension: nil),
           fm.fileExists(atPath: direct.appendingPathComponent("index.html").path) {
            return direct
        }
        if let resourceRoot = Bundle.main.resourceURL {
            let candidate = resourceRoot.appendingPathComponent("WebApp")
            if fm.fileExists(atPath: candidate.appendingPathComponent("index.html").path) {
                return candidate
            }
            if let items = try? fm.contentsOfDirectory(at: resourceRoot, includingPropertiesForKeys: nil) {
                for item in items where item.pathExtension == "bundle" {
                    let nested = item.appendingPathComponent("WebApp")
                    if fm.fileExists(atPath: nested.appendingPathComponent("index.html").path) {
                        return nested
                    }
                }
            }
        }
        return nil
    }

    private func startBundledServerAndLoad() {
        guard let webAppDir = resolveWebAppDirectory() else {
            onStatusChanged?("Встроенный бандл WebApp не найден")
            loadConfiguredURL()
            return
        }
        let localServer = LocalWebServer(rootDirectory: webAppDir)
        self.server = localServer
        localServer.start { [weak self] (result: Result<URL, Error>) in
            DispatchQueue.main.async {
                guard let self else { return }
                switch result {
                case .success(let url):
                    self.bundledServerURL = url
                    self.onStatusChanged?("Локальный PWA: \(url.absoluteString)")
                    self.loadConfiguredURL()
                case .failure(let error):
                    self.onStatusChanged?("Ошибка локального сервера: \(error.localizedDescription)")
                    self.loadConfiguredURL()
                }
            }
        }
    }

    private func loadConfiguredURL() {
        guard isViewLoaded, let webView else { return }
        if !customURLString.isEmpty, let url = URL(string: customURLString) {
            onStatusChanged?("Загрузка: \(url.absoluteString)")
            webView.load(URLRequest(url: url))
            return
        }
        if let local = bundledServerURL {
            onStatusChanged?("Локальный PWA: \(local.absoluteString)")
            webView.load(URLRequest(url: local))
            return
        }
        if let fallback = URL(string: "https://iangor.github.io/Listik/") {
            onStatusChanged?("Fallback: \(fallback.absoluteString)")
            webView.load(URLRequest(url: fallback))
        }
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.handlerName else { return }
        guard let jsonString = message.body as? String else { return }
        do {
            let decoded = try IncomingBridgeMessage.decode(from: jsonString)
            if case .mount(let payload) = decoded {
                updateSafeAreaBackdrop(for: payload.palette)
            } else if case .theme(let payload) = decoded {
                updateSafeAreaBackdrop(for: payload.palette)
            }
            pencilHost.handle(decoded)
        } catch {
            NSLog("[ListikPencil] Failed to decode bridge message: \(error)")
        }
    }

    private func updateSafeAreaBackdrop(for palette: BridgePalette) {
        view.backgroundColor = UIColor.fromCSS(
            palette.canvas,
            fallback: palette.dark ? UIColor(red: 0.09, green: 0.10, blue: 0.10, alpha: 1) : UIColor(red: 0.984, green: 0.980, blue: 0.969, alpha: 1)
        )
        overrideUserInterfaceStyle = palette.dark ? .dark : .light
    }

    // MARK: - WKUIDelegate & WKNavigationDelegate

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            UIApplication.shared.open(url)
        }
        return nil
    }

    // MARK: - NativePencilHostDelegate (Swift -> JS)

    private func callJS<T: Encodable>(_ method: String, payload: T) {
        guard let webView,
              let data = try? JSONEncoder().encode(payload),
              let json = String(data: data, encoding: .utf8) else { return }
        let script = "window.__listikPencil && window.__listikPencil.\(method)(\(json));"
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    func pencilHost(_ host: NativePencilHostView, didChangeStrokes sheetId: String, add: [OutgoingStrokeAdd], remove: [String]) {
        struct Payload: Encodable {
            let sheetId: String
            let add: [OutgoingStrokeAdd]
            let remove: [String]
        }
        callJS("onStrokeChange", payload: Payload(sheetId: sheetId, add: add, remove: remove))
    }

    func pencilHost(_ host: NativePencilHostView, didChangeCamera sheetId: String, camera: NotebookCamera) {
        struct Payload: Encodable {
            let sheetId: String
            let panX: Double
            let panY: Double
            let zoom: Double
        }
        callJS("onCameraChange", payload: Payload(sheetId: sheetId, panX: camera.panX, panY: camera.panY, zoom: camera.zoom))
    }

    func pencilHost(_ host: NativePencilHostView, didPlacePortal sheetId: String, y: Double) {
        struct Payload: Encodable {
            let sheetId: String
            let y: Double
        }
        callJS("onPlacePortal", payload: Payload(sheetId: sheetId, y: y))
    }

    func pencilHost(_ host: NativePencilHostView, didFollowPortal sheetId: String, id: String) {
        struct Payload: Encodable {
            let sheetId: String
            let id: String
        }
        callJS("onFollowPortal", payload: Payload(sheetId: sheetId, id: id))
    }

    func pencilHost(_ host: NativePencilHostView, didRemovePortal sheetId: String, id: String) {
        struct Payload: Encodable {
            let sheetId: String
            let id: String
        }
        callJS("onRemovePortal", payload: Payload(sheetId: sheetId, id: id))
    }

    func pencilHost(_ host: NativePencilHostView, didSwitchTool sheetId: String, tool: ListikTool) {
        struct Payload: Encodable {
            let sheetId: String
            let tool: ListikTool
        }
        callJS("onToolChange", payload: Payload(sheetId: sheetId, tool: tool))
    }

    func pencilHost(_ host: NativePencilHostView, didEngage sheetId: String) {
        struct Payload: Encodable {
            let sheetId: String
        }
        callJS("onEngage", payload: Payload(sheetId: sheetId))
    }
}
