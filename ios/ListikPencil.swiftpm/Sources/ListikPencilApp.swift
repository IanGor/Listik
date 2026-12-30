import SwiftUI
import UIKit

@main
struct ListikPencilApp: App {
    var body: some Scene {
        WindowGroup {
            RootContainerView()
        }
    }
}

private struct RootContainerView: View {
    @AppStorage("listik.customURL") private var customURL: String = ""
    @AppStorage("listik.allowFingerDrawing") private var allowFingerDrawing: Bool = defaultAllowFingerDrawing()
    @State private var showSettings = false
    @State private var statusText = "Запуск локального PWA…"
    @State private var reloadTrigger = 0
    @State private var preferredDark: Bool? = nil

    var body: some View {
        WebPencilRepresentable(
            customURL: customURL,
            allowFingerDrawing: allowFingerDrawing,
            reloadTrigger: reloadTrigger,
            onOpenSettings: { showSettings = true },
            onStatusChanged: { statusText = $0 },
            onThemeChanged: { preferredDark = $0 }
        )
        .ignoresSafeArea(.container, edges: .all)
        .preferredColorScheme(preferredDark.map { $0 ? .dark : .light })
        .sheet(isPresented: $showSettings) {
            NavigationStack {
                Form {
                    Section("Источник PWA") {
                        TextField("Пусто = встроенный бандл (127.0.0.1)", text: $customURL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                        Text(statusText)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Section("PencilKit") {
                        Toggle("Рисовать пальцем / мышью", isOn: $allowFingerDrawing)
                        Text("По умолчанию на iPad рисует только Apple Pencil, а два пальца скроллят и масштабируют лист. Вызов настроек: Cmd+, или двойной тап тремя пальцами.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Section {
                        Button("Перезагрузить PWA") {
                            reloadTrigger += 1
                            showSettings = false
                        }
                        if !customURL.isEmpty {
                            Button("Вернуться к встроенному бандлу", role: .destructive) {
                                customURL = ""
                                reloadTrigger += 1
                            }
                        }
                    }
                }
                .navigationTitle("Listik PencilKit")
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Готово") { showSettings = false }
                    }
                }
            }
            .preferredColorScheme(preferredDark.map { $0 ? .dark : .light })
        }
    }
}

private func defaultAllowFingerDrawing() -> Bool {
    #if targetEnvironment(simulator)
    return true
    #else
    return UIDevice.current.userInterfaceIdiom != .pad
    #endif
}

private struct WebPencilRepresentable: UIViewControllerRepresentable {
    let customURL: String
    let allowFingerDrawing: Bool
    let reloadTrigger: Int
    let onOpenSettings: () -> Void
    let onStatusChanged: (String) -> Void
    let onThemeChanged: (Bool) -> Void

    final class Coordinator {
        var lastReloadTrigger: Int = 0
    }

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIViewController(context: Context) -> WebPencilViewController {
        let controller = WebPencilViewController()
        controller.onOpenSettings = onOpenSettings
        controller.onStatusChanged = onStatusChanged
        controller.onThemeChanged = onThemeChanged
        controller.applySettings(customURL: customURL, allowFingerDrawing: allowFingerDrawing)
        context.coordinator.lastReloadTrigger = reloadTrigger
        return controller
    }

    func updateUIViewController(_ uiViewController: WebPencilViewController, context: Context) {
        uiViewController.onOpenSettings = onOpenSettings
        uiViewController.onStatusChanged = onStatusChanged
        uiViewController.onThemeChanged = onThemeChanged
        uiViewController.applySettings(customURL: customURL, allowFingerDrawing: allowFingerDrawing)
        if context.coordinator.lastReloadTrigger != reloadTrigger {
            context.coordinator.lastReloadTrigger = reloadTrigger
            uiViewController.reloadPWA()
        }
    }
}
