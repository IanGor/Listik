import UIKit
import WebKit

/// Hosts the full Listik PWA inside `WKWebView` and embeds `NativePencilHostView` (`PKCanvasView` + `PKToolPicker`)
/// directly over the `.notebook-scroll` area when a weekly notebook sheet is open.
final class WebPencilViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, NativePencilHostDelegate {
    private static let handlerName = "listikPencil"
    private static let googleAuthHandlerName = "listikGoogleAuth"

    private let contentContainer = UIView()
    private var webView: WKWebView?
    private let pencilHost = NativePencilHostView()
    private let googleAuth = GoogleDriveAuth()
    private let errorLabel = UILabel()
    private var server: LocalWebServer?
    private var schemeHandler: LocalAssetSchemeHandler?
    private var bundledServerURL: URL?
    private var webAppDirectory: URL?
    private var fellBackToSchemeHandler = false
    private var hasLoadedInitialURL = false
    private var wasInBackground = false
    private var isRecoveringWebView = false
    private var consecutiveRecoveryCount = 0
    private var lastRecoveryDate: Date = .distantPast
    private var healthCheckGeneration = 0
    private var currentInterfaceStyle: UIUserInterfaceStyle = .unspecified

    var onOpenSettings: (() -> Void)?
    var onStatusChanged: ((String) -> Void)?
    var onThemeChanged: ((Bool) -> Void)?

    private var customURLString: String = ""
    private var allowFingerDrawing: Bool = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor { traitCollection in
            traitCollection.userInterfaceStyle == .dark
                ? UIColor(red: 43.0 / 255.0, green: 46.0 / 255.0, blue: 47.0 / 255.0, alpha: 1.0) // #2b2e2f
                : UIColor(red: 237.0 / 255.0, green: 238.0 / 255.0, blue: 235.0 / 255.0, alpha: 1.0) // #edeeeb
        }

        contentContainer.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(contentContainer)
        NSLayoutConstraint.activate([
            contentContainer.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            contentContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            contentContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            contentContainer.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        webAppDirectory = resolveWebAppDirectory()

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.userContentController.add(self, name: Self.handlerName)
        config.userContentController.add(self, name: Self.googleAuthHandlerName)
        if let dir = webAppDirectory {
            let handler = LocalAssetSchemeHandler(rootDirectory: dir)
            self.schemeHandler = handler
            config.setURLSchemeHandler(handler, forURLScheme: LocalAssetSchemeHandler.scheme)
        }

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.translatesAutoresizingMaskIntoConstraints = false
        wv.isUserInteractionEnabled = true
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.scrollView.bounces = false
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.isOpaque = false
        wv.backgroundColor = .clear
        wv.scrollView.backgroundColor = .clear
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

        errorLabel.translatesAutoresizingMaskIntoConstraints = false
        errorLabel.numberOfLines = 0
        errorLabel.textAlignment = .center
        errorLabel.font = UIFont.monospacedSystemFont(ofSize: 13, weight: .regular)
        errorLabel.textColor = .secondaryLabel
        errorLabel.isHidden = true
        contentContainer.addSubview(errorLabel)
        NSLayoutConstraint.activate([
            errorLabel.centerYAnchor.constraint(equalTo: contentContainer.centerYAnchor),
            errorLabel.leadingAnchor.constraint(equalTo: contentContainer.leadingAnchor, constant: 24),
            errorLabel.trailingAnchor.constraint(equalTo: contentContainer.trailingAnchor, constant: -24),
        ])

        // Three-finger double tap opens the discreet experiment settings sheet.
        let settingsTap = UITapGestureRecognizer(target: self, action: #selector(handleSettingsGesture))
        settingsTap.numberOfTouchesRequired = 3
        settingsTap.numberOfTapsRequired = 2
        settingsTap.cancelsTouchesInView = false
        settingsTap.delaysTouchesBegan = false
        view.addGestureRecognizer(settingsTap)

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )

        startBundledServerAndLoad()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        applyInterfaceStyleToWindows(currentInterfaceStyle)
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.handlerName)
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: Self.googleAuthHandlerName)
        server?.stop()
    }

    @objc private func handleSettingsGesture() {
        onOpenSettings?()
    }

    @objc private func handleAppDidEnterBackground() {
        wasInBackground = true
        healthCheckGeneration += 1
    }

    @objc private func handleAppDidBecomeActive() {
        guard wasInBackground else { return }
        wasInBackground = false
        if customURLString.isEmpty && !fellBackToSchemeHandler, let server {
            server.ensureRunning { [weak self] result in
                DispatchQueue.main.async {
                    guard let self else { return }
                    switch result {
                    case .success(let url):
                        if self.bundledServerURL != url {
                            self.bundledServerURL = url
                            self.recoverWebViewAfterTermination(reason: "Локальный сервер перезапущен после фона")
                        } else {
                            self.checkWebViewHealthAfterResume()
                        }
                    case .failure:
                        self.checkWebViewHealthAfterResume()
                    }
                }
            }
        } else {
            checkWebViewHealthAfterResume()
        }
    }

    private func checkWebViewHealthAfterResume() {
        guard isViewLoaded, let webView, hasLoadedInitialURL, !isRecoveringWebView else { return }
        if webView.url == nil {
            recoverWebViewAfterTermination(reason: "Восстановление PWA после фона")
            return
        }
        healthCheckGeneration += 1
        let generation = healthCheckGeneration
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
            guard let self,
                  self.healthCheckGeneration == generation,
                  !self.isRecoveringWebView,
                  UIApplication.shared.applicationState == .active else { return }
            self.recoverWebViewAfterTermination(reason: "WebView не отвечает после возврата из фона")
        }
        let probe = "(function(){ var ok = Boolean(document.body && document.body.childElementCount > 0 && document.readyState !== 'uninitialized'); if (ok) { window.dispatchEvent(new Event('resize')); } return ok; })()"
        webView.evaluateJavaScript(probe) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self, self.healthCheckGeneration == generation else { return }
                self.healthCheckGeneration += 1
                if error != nil || (result as? Bool) != true {
                    self.recoverWebViewAfterTermination(reason: "Восстановление PWA после фона")
                }
            }
        }
    }

    private func recoverWebViewAfterTermination(reason: String) {
        guard isViewLoaded, !isRecoveringWebView else { return }
        if Date().timeIntervalSince(lastRecoveryDate) > 15 {
            consecutiveRecoveryCount = 0
        }
        if consecutiveRecoveryCount >= 3 {
            showDiagnosticError("WebView несколько раз перезапустился. Откройте настройки (двойной тап тремя пальцами) и нажмите «Перезагрузить PWA».")
            return
        }
        isRecoveringWebView = true
        consecutiveRecoveryCount += 1
        lastRecoveryDate = Date()
        healthCheckGeneration += 1
        pencilHost.reset()
        onStatusChanged?(reason)
        ensureBundledServerAndLoad()
    }

    private func ensureBundledServerAndLoad() {
        if !customURLString.isEmpty || fellBackToSchemeHandler || server == nil {
            loadConfiguredURL()
            return
        }
        server?.ensureRunning { [weak self] result in
            DispatchQueue.main.async {
                guard let self else { return }
                switch result {
                case .success(let url):
                    self.bundledServerURL = url
                    self.loadConfiguredURL()
                case .failure(let error):
                    self.onStatusChanged?("NWListener недоступен (\(error.localizedDescription)), переключение на listik-app://")
                    self.loadSchemeHandlerFallback()
                }
            }
        }
    }

    func applySettings(customURL: String, allowFingerDrawing: Bool) {
        let trimmed = customURL.trimmingCharacters(in: .whitespacesAndNewlines)
        let urlChanged = trimmed != customURLString
        self.customURLString = trimmed
        self.allowFingerDrawing = allowFingerDrawing
        pencilHost.setAllowFingerDrawing(allowFingerDrawing)
        if urlChanged {
            fellBackToSchemeHandler = false
            pencilHost.reset()
            loadConfiguredURL()
        }
    }

    func reloadPWA() {
        consecutiveRecoveryCount = 0
        isRecoveringWebView = false
        fellBackToSchemeHandler = false
        pencilHost.reset()
        ensureBundledServerAndLoad()
    }

    private func resolveWebAppDirectory() -> URL? {
        let fm = FileManager.default
        let hasIndex: (URL) -> Bool = { dir in
            fm.fileExists(atPath: dir.appendingPathComponent("index.html").path)
        }

        if let direct = Bundle.main.url(forResource: "WebApp", withExtension: nil), hasIndex(direct) {
            return direct
        }
        if let index = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "WebApp") {
            return index.deletingLastPathComponent()
        }
        if let index = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "Resources/WebApp") {
            return index.deletingLastPathComponent()
        }

        let roots = [Bundle.main.resourceURL, Bundle.main.bundleURL].compactMap { $0 }
        for root in roots {
            for rel in ["WebApp", "Resources/WebApp"] {
                let candidate = root.appendingPathComponent(rel)
                if hasIndex(candidate) {
                    return candidate
                }
            }
            if let enumerator = fm.enumerator(
                at: root,
                includingPropertiesForKeys: [.isDirectoryKey],
                options: [.skipsHiddenFiles]
            ) {
                for case let url as URL in enumerator {
                    if url.lastPathComponent == "index.html" {
                        let parent = url.deletingLastPathComponent()
                        if fm.fileExists(atPath: parent.appendingPathComponent("assets").path) {
                            return parent
                        }
                    }
                }
            }
        }
        return nil
    }

    private func startBundledServerAndLoad() {
        guard let webAppDir = webAppDirectory else {
            let entries = (try? FileManager.default.contentsOfDirectory(atPath: Bundle.main.bundlePath)) ?? []
            let msg = "Встроенный бандл WebApp не найден в Bundle.main.\nСодержимое: \(entries.prefix(12).joined(separator: ", "))"
            onStatusChanged?(msg)
            showDiagnosticError(msg)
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
                    self.onStatusChanged?("NWListener недоступен (\(error.localizedDescription)), переключение на listik-app://")
                    self.loadSchemeHandlerFallback()
                }
            }
        }
    }

    private func loadConfiguredURL() {
        guard isViewLoaded, let webView else { return }
        errorLabel.isHidden = true
        if !customURLString.isEmpty, let url = URL(string: customURLString) {
            onStatusChanged?("Загрузка: \(url.absoluteString)")
            webView.load(URLRequest(url: url))
            return
        }
        if !fellBackToSchemeHandler, let local = bundledServerURL {
            onStatusChanged?("Локальный PWA: \(local.absoluteString)")
            webView.load(URLRequest(url: local))
            return
        }
        if schemeHandler != nil {
            loadSchemeHandlerFallback()
            return
        }
        showDiagnosticError("Не удалось запустить локальный PWA. Откройте настройки (Cmd+, или двойной тап тремя пальцами).")
    }

    private func loadSchemeHandlerFallback() {
        guard isViewLoaded, let webView, schemeHandler != nil else { return }
        fellBackToSchemeHandler = true
        errorLabel.isHidden = true
        onStatusChanged?("Встроенный PWA: \(LocalAssetSchemeHandler.startURL.absoluteString)")
        webView.load(URLRequest(url: LocalAssetSchemeHandler.startURL))
    }

    private func showDiagnosticError(_ message: String) {
        errorLabel.text = message
        errorLabel.isHidden = false
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == Self.googleAuthHandlerName {
            handleGoogleAuthMessage(message.body)
            return
        }
        guard message.name == Self.handlerName else { return }
        guard let jsonString = message.body as? String else { return }
        do {
            let decoded = try IncomingBridgeMessage.decode(from: jsonString)
            if case .appTheme(let payload) = decoded {
                let fallback = payload.dark
                    ? UIColor(red: 43.0 / 255.0, green: 46.0 / 255.0, blue: 47.0 / 255.0, alpha: 1.0)
                    : UIColor(red: 237.0 / 255.0, green: 238.0 / 255.0, blue: 235.0 / 255.0, alpha: 1.0)
                view.backgroundColor = UIColor.fromCSS(payload.topbarColor, fallback: fallback)
                applyInterfaceStyle(payload.dark ? .dark : .light)
                return
            }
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

    private func handleGoogleAuthMessage(_ body: Any) {
        struct AuthRequest: Decodable {
            let requestId: String
            let scope: String
            let silent: Bool
        }
        struct AuthResponse: Encodable {
            let requestId: String
            let token: String?
            let expiresIn: Int?
            let error: String?
        }

        guard let jsonString = body as? String,
              let data = jsonString.data(using: .utf8),
              let req = try? JSONDecoder().decode(AuthRequest.self, from: data) else {
            return
        }

        googleAuth.requestAccessToken(
            scope: req.scope,
            silent: req.silent,
            anchor: view.window
        ) { [weak self] result in
            DispatchQueue.main.async {
                guard let webView = self?.webView else { return }
                let resp: AuthResponse
                switch result {
                case .success(let pair):
                    resp = AuthResponse(requestId: req.requestId, token: pair.token, expiresIn: pair.expiresIn, error: nil)
                case .failure(let error):
                    resp = AuthResponse(requestId: req.requestId, token: nil, expiresIn: nil, error: error.localizedDescription)
                }
                guard let encoded = try? JSONEncoder().encode(resp),
                      let json = String(data: encoded, encoding: .utf8) else { return }
                webView.evaluateJavaScript("window.__listikGoogleAuthResolve && window.__listikGoogleAuthResolve(\(json));", completionHandler: nil)
            }
        }
    }

    private func applyInterfaceStyle(_ style: UIUserInterfaceStyle) {
        currentInterfaceStyle = style
        overrideUserInterfaceStyle = style
        if style == .dark || style == .light {
            onThemeChanged?(style == .dark)
        }
        applyInterfaceStyleToWindows(style)
    }

    private func applyInterfaceStyleToWindows(_ style: UIUserInterfaceStyle) {
        guard style != .unspecified else { return }
        if let windows = view.window?.windowScene?.windows {
            for win in windows {
                win.overrideUserInterfaceStyle = style
            }
        } else if let win = view.window {
            win.overrideUserInterfaceStyle = style
        }
    }

    private func updateSafeAreaBackdrop(for palette: BridgePalette) {
        applyInterfaceStyle(palette.dark ? .dark : .light)
    }

    // MARK: - WKUIDelegate & WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        hasLoadedInitialURL = true
        isRecoveringWebView = false
        consecutiveRecoveryCount = 0
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        isRecoveringWebView = false
        if customURLString.isEmpty && !fellBackToSchemeHandler && schemeHandler != nil {
            onStatusChanged?("127.0.0.1 недоступен (\(error.localizedDescription)), переход на listik-app://")
            loadSchemeHandlerFallback()
        } else {
            onStatusChanged?("Ошибка загрузки: \(error.localizedDescription)")
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        isRecoveringWebView = false
        onStatusChanged?("Ошибка загрузки: \(error.localizedDescription)")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        NSLog("[ListikPencil] WKWebView WebContent process terminated; recovering")
        recoverWebViewAfterTermination(reason: "WebContent процесс перезапущен системой")
    }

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

    func pencilHost(_ host: NativePencilHostView, didRequestUndoRedo sheetId: String, redo: Bool) {
        struct Payload: Encodable {
            let sheetId: String
            let redo: Bool
        }
        callJS("onUndoRedo", payload: Payload(sheetId: sheetId, redo: redo))
    }

    func pencilHost(_ host: NativePencilHostView, didEngage sheetId: String) {
        struct Payload: Encodable {
            let sheetId: String
        }
        callJS("onEngage", payload: Payload(sheetId: sheetId))
    }
}
