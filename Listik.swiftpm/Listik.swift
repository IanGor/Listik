import SwiftUI
import UniformTypeIdentifiers

@main
@MainActor
struct ListikApp: App {
  @StateObject private var store = Store()
  @AppStorage("theme") private var theme = 0
  var body: some Scene {
    WindowGroup {
      Desk().environmentObject(store)
        .preferredColorScheme(theme == 1 ? .light : theme == 2 ? .dark : nil)
        .environment(\.locale, Locale(identifier: "ru_RU"))
    }
  }
}

extension View {
  @ViewBuilder func glass() -> some View {
    #if compiler(>=6.2)
      if #available(iOS 26.0, *) {
        self.glassEffect(.regular, in: Capsule())
      } else {
        self.background(.regularMaterial, in: Capsule())
      }
    #else
      self.background(.regularMaterial, in: Capsule())
    #endif
  }
}

struct JSONCopy: FileDocument {
  static var readableContentTypes: [UTType] { [.json] }
  let bytes: Data
  init(_ data: Data) { bytes = data }
  init(configuration: ReadConfiguration) throws {
    bytes = configuration.file.regularFileContents ?? Data()
  }
  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
    FileWrapper(regularFileWithContents: bytes)
  }
}

@MainActor
struct Desk: View {
  @EnvironmentObject var store: Store
  @Environment(\.scenePhase) private var phase
  @AppStorage("theme") private var theme = 0
  @AppStorage("scale") private var scale = 100
  @State private var visibility = NavigationSplitViewVisibility.all
  @State private var search = false
  @State private var capture = false
  @State private var draft = ""
  @State private var importing = false
  @State private var restoring = false
  @State private var pending: Outline?
  @State private var file: JSONCopy?
  @State private var exporting = false
  @State private var working = false

  var body: some View {
    NavigationSplitView(columnVisibility: $visibility) {
      Sidebar().navigationSplitViewColumnWidth(min: 250, ideal: 274, max: 340)
    } detail: {
      VStack(spacing: 0) {
        TabStrip()
        if store.tab.ink, let key = store.doc.sheets[store.current] {
          InkSheet(week: store.current, key: key).id(key)
        } else {
          TreeEditor().id(store.tab.id + ":" + store.current)
        }
      }
      .navigationTitle("")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { controls }
      .background(Color(uiColor: .systemBackground))
    }
    .navigationSplitViewStyle(.balanced)
    .onChange(of: phase) { _, v in if v != .active { store.save() } }
    .sheet(isPresented: $search) { Finder { store.open($0) } }
    .sheet(isPresented: $capture) {
      NavigationStack {
        TextEditor(text: $draft).padding().navigationTitle("Записать в Inbox")
          .navigationBarTitleDisplayMode(.inline)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Отмена") { capture = false } }
            ToolbarItem(placement: .confirmationAction) {
              Button("Записать") {
                store.capture(draft)
                draft = ""
                capture = false
              }
              .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
          }
      }.presentationDetents([.medium])
    }
    .fileImporter(isPresented: $importing, allowedContentTypes: [.json]) { result in
      guard case .success(let url) = result else { return }
      working = true
      Task {
        do {
          let parsed = try await Task.detached {
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            return try Outline.readSnapshot(Data(contentsOf: url))
          }.value
          pending = parsed
          restoring = true
        } catch { store.error = "Не удалось прочитать резервную копию Listik версии 1–9." }
        working = false
      }
    }
    .fileExporter(
      isPresented: $exporting, document: file, contentType: .json, defaultFilename: "listik-backup"
    ) { result in
      if case .failure = result { store.error = "Не удалось экспортировать дерево." }
      file = nil
    }
    .alert("Открыть копию дерева?", isPresented: $restoring) {
      Button("Отмена", role: .cancel) { pending = nil }
      Button("Открыть", role: .destructive) {
        if let pending { store.restore(pending) }
        pending = nil
      }
    } message: {
      Text(
        "Локальное дерево заменится. Предыдущее будет сохранено в каталоге приложения. Файл не содержит недельных рисунков."
      )
    }
    .alert(
      "Listik",
      isPresented: Binding(get: { store.error != nil }, set: { if !$0 { store.error = nil } })
    ) {
      Button("Закрыть") { store.error = nil }
    } message: {
      Text(store.error ?? "")
    }
    .overlay { if working { ProgressView().padding(24).glass() } }
  }

  private func fold(_ value: Bool) {
    let list = store.doc.lines(store.current, all: true)
    store.edit { d in
      for line in list where !d.children(line.id).isEmpty {
        d.nodes[line.id]?.collapsed = value || line.depth >= 1
      }
    }
  }

  @ToolbarContentBuilder var controls: some ToolbarContent {
    ToolbarItemGroup(placement: .topBarLeading) {
      Button("Главная", systemImage: "house") { store.open(store.doc.root) }
      if !store.tab.ink {
        Button("Назад", systemImage: "chevron.left") { store.navigate { $0.history(back: true) } }
          .disabled(store.tab.back.isEmpty).keyboardShortcut(.leftArrow, modifiers: .option)
        Button("Вперёд", systemImage: "chevron.right") {
          store.navigate { $0.history(back: false) }
        }
        .disabled(store.tab.forward.isEmpty).keyboardShortcut(.rightArrow, modifiers: .option)
      }
    }
    if !store.tab.ink && store.doc.path(store.current).count > 2 {
      ToolbarItem(placement: .principal) {
        ScrollView(.horizontal) {
          HStack(spacing: 5) {
            ForEach(store.doc.path(store.current).dropFirst().dropLast(), id: \.self) { key in
              Image(systemName: "chevron.right").font(.caption2)
              Button(store.doc.title(key)) { store.open(key) }.lineLimit(1)
            }
          }.font(.subheadline).foregroundStyle(.secondary).buttonStyle(.plain)
        }.scrollIndicators(.hidden).frame(maxWidth: 280).frame(height: 34).defaultScrollAnchor(.trailing)
      }
    }
    ToolbarItemGroup(placement: .topBarTrailing) {
      if !store.tab.ink && store.current != Outline.trash {
        Menu {
          Button("Свернуть все") { fold(true) }
          Button("Раскрыть два уровня") { fold(false) }
        } label: {
          Image(systemName: "chevron.up.chevron.down")
        }
        .accessibilityLabel("Вложенные пункты")
      }
      Button("Inbox", systemImage: "square.and.pencil") { capture = true }.keyboardShortcut(
        .space, modifiers: [.command, .shift])
      Button("Лист недели", systemImage: "book.closed") { store.day(Date(), sheet: true) }
      Button("Поиск", systemImage: "magnifyingglass") { search = true }.keyboardShortcut("k")
      Menu {
        if !store.tab.ink {
          Button("Отменить", systemImage: "arrow.uturn.backward") { store.undo() }.disabled(
            !store.canUndo)
          Button("Повторить", systemImage: "arrow.uturn.forward") { store.undo(true) }.disabled(
            !store.canRedo)
          Toggle(
            "Скрыть выполненные",
            isOn: Binding(
              get: { store.space.hideDone }, set: { v in store.navigate { $0.hideDone = v } }))
          Button("Корзина", systemImage: "trash") { store.open(Outline.trash) }
        }
        Picker("Оформление", selection: $theme) {
          Text("Авто").tag(0)
          Text("Светлая").tag(1)
          Text("Тёмная").tag(2)
        }
        Menu("Размер текста · \(scale)%") {
          Button("Увеличить") { scale = min(150, scale + 5) }
          Button("100%") { scale = 100 }
          Button("Уменьшить") { scale = max(85, scale - 5) }
        }
        Section("Резервные копии") {
          Button("Открыть JSON…", systemImage: "folder") { importing = true }
          Button("Сохранить дерево…", systemImage: "square.and.arrow.up") {
            do {
              file = JSONCopy(try store.doc.snapshot())
              exporting = true
            } catch { store.error = "Ошибка сохранения дерева." }
          }
        }
        Text("Listik 0.3.2 · Локальная копия")
      } label: {
        Image(systemName: "ellipsis.circle")
      }
    }
  }
}

@MainActor
struct TabStrip: View {
  @EnvironmentObject var store: Store
  var body: some View {
    HStack(spacing: 6) {
      ScrollViewReader { reader in
        ScrollView(.horizontal) {
          HStack(spacing: 5) {
            ForEach(Array(store.space.tabs.enumerated()), id: \.element.id) { index, t in
              let selected = store.tab.id == t.id
              HStack(spacing: 6) {
                Button {
                  store.navigate { $0.select(index) }
                } label: {
                  HStack(spacing: 6) {
                    if t.ink { Image(systemName: "book.closed.fill") }
                    Text(
                      t.ink
                        ? "Неделя " + String(store.doc.title(t.node).dropFirst(2))
                        : store.doc.title(t.node)
                    )
                    .lineLimit(1).frame(maxWidth: 175)
                  }.frame(height: 30).contentShape(Rectangle())
                }
                if store.space.tabs.count > 1 {
                  Button {
                    store.navigate { $0.close(index) }
                  } label: {
                    Image(systemName: "xmark").font(.caption2.bold()).frame(width: 24, height: 30)
                  }.accessibilityLabel("Закрыть вкладку")
                }
              }.padding(.horizontal, 9)
                .foregroundStyle(selected ? Color.primary : Color.secondary)
                .background {
                  if selected {
                    Capsule().fill(Color(uiColor: .systemBackground)).shadow(
                      color: .black.opacity(0.10), radius: 3, y: 1)
                  }
                }
                .draggable(t.id)
                .dropDestination(for: String.self) { items, _ in
                  guard let key = items.first,
                    let source = store.space.tabs.firstIndex(where: { $0.id == key })
                  else { return false }
                  store.navigate { $0.reorder(source, to: index) }
                  return true
                }
                .id(t.id)
            }
          }.padding(2)
        }.scrollIndicators(.hidden)
          .onChange(of: store.tab.id, initial: true) { _, key in reader.scrollTo(key) }
      }
      Button {
        store.navigate { $0.newTab() }
      } label: {
        Image(systemName: "plus").frame(width: 34, height: 34)
      }
      .keyboardShortcut("t").accessibilityLabel("Новая вкладка")
    }.font(.subheadline.weight(.medium)).buttonStyle(.plain)
      .frame(height: 34).padding(.horizontal, 4).background(.thinMaterial, in: Capsule()).padding(
        .horizontal, 10
      )
      .padding(.vertical, 3)
  }
}
