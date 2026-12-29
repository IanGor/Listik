import SwiftUI

@MainActor
final class Store: ObservableObject {
  private(set) var space: Workspace
  private(set) var favorites = [String]()
  var doc: Outline { space.doc }
  var tab: PageTab { space.tab }
  var current: String { tab.node }
  @Published var error: String?
  @Published var focus: String?
  var jumpY: Double?
  private var undoStack = [Outline]()
  private var redoStack = [Outline]()
  private var lastEdit: String?
  private var lastChange = Date.distantPast
  private var pending: DispatchWorkItem?
  private let queue = DispatchQueue(label: "listik.workspace", qos: .utility)
  private let file = URL.documentsDirectory.appendingPathComponent("Workspace.json")
  private var writable = true
  var canUndo: Bool { !undoStack.isEmpty }
  var canRedo: Bool { !redoStack.isEmpty }

  init() {
    let url = URL.documentsDirectory.appendingPathComponent("Workspace.json")
    if FileManager.default.fileExists(atPath: url.path) {
      do {
        let w = try JSONDecoder().decode(Workspace.self, from: Data(contentsOf: url))
        guard w.tabs.indices.contains(w.active), w.doc.nodes[w.doc.root] != nil else {
          throw Outline.Invalid.backup
        }
        space = w
      } catch {
        space = Workspace(.fresh())
        writable = false
        self.error = "Не удалось открыть локальную копию. Сохранение отключено для защиты данных."
      }
    } else {
      space = Workspace(.fresh())
    }
    favorites = space.doc.favoriteIDs()
  }
  func save() {
    pending?.cancel()
    guard writable else { return }
    let value = space
    let url = file
    queue.async { [weak self] in
      do {
        try JSONEncoder().encode(value).write(to: url, options: [.atomic, .completeFileProtection])
      } catch {
        DispatchQueue.main.async { [weak self] in self?.error = "Не удалось сохранить документ." }
      }
    }
  }
  private func schedule() {
    pending?.cancel()
    let next = DispatchWorkItem { [weak self] in self?.save() }
    pending = next
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.45, execute: next)
  }
  func navigate(_ action: (inout Workspace) -> Void) {
    objectWillChange.send()
    lastEdit = nil
    action(&space)
    schedule()
  }
  func edit(_ id: String? = nil, _ action: (inout Outline) -> Void) {
    objectWillChange.send()
    if id == nil || id != lastEdit || Date().timeIntervalSince(lastChange) > 1.2 {
      undoStack.append(space.doc)
      if undoStack.count > 20 { undoStack.removeFirst() }
    }
    lastEdit = id
    lastChange = Date()
    redoStack.removeAll()
    action(&space.doc)
    if id == nil {
      space.repair()
      favorites = space.doc.favoriteIDs()
    }
    schedule()
  }
  func undo(_ redo: Bool = false) {
    guard let previous = redo ? redoStack.popLast() : undoStack.popLast() else { return }
    if redo { undoStack.append(doc) } else { redoStack.append(doc) }
    navigate { $0.revertTree(previous) }
    favorites = space.doc.favoriteIDs()
  }
  func text(_ id: String) -> Binding<String> {
    Binding(
      get: { self.doc.nodes[self.doc.origin(id)]?.text ?? "" },
      set: { value in
        let key = self.doc.origin(id)
        guard self.doc.nodes[key]?.text != value else { return }
        self.edit(key) {
          $0.nodes[key]?.text = value
          $0.nodes[key]?.updated = Int(Date().timeIntervalSince1970 * 1000)
        }
      })
  }
  func open(_ id: String) { navigate { $0.open(id) } }
  func week(_ key: String) { navigate { $0.sheet(key) } }
  func day(_ date: Date, sheet: Bool = false, week: Bool = false) {
    navigate {
      let id = $0.doc.ensure(date, week: sheet || week)
      if sheet { $0.sheet(id) } else { $0.open(id) }
    }
  }
  func add(parent: String, after: String? = nil, value: String = "") {
    guard doc.nodes[parent]?.mirror == nil, doc.live(parent) else { return }
    var id = ""
    edit { d in
      let i = after.flatMap { d.children(parent).firstIndex(of: $0) }.map { $0 + 1 }
      id = d.append(value, to: parent, at: i)
      d.nodes[parent]?.collapsed = false
    }
    if value.isEmpty { focus = id }
  }
  func capture(_ value: String) {
    edit { d in
      let inbox = d.find("📥 Inbox", in: d.root) ?? d.append("📥 Inbox", to: d.root, at: 0)
      d.append(value, to: inbox, at: 0)
    }
  }
  func toggleTask(_ id: String, status: Bool) {
    let key = doc.origin(id)
    guard var b = doc.nodes[key] else { return }
    if status {
      b.todo = true
      b.done.toggle()
    } else {
      b.todo.toggle()
      b.done = false
    }
    b.doneAt = b.done ? Int(Date().timeIntervalSince1970 * 1000) : nil
    edit { $0.nodes[key] = b }
  }
  func restore(_ outline: Outline) {
    let previous = space
    let copy = URL.documentsDirectory.appendingPathComponent("Local-" + UUID().uuidString + ".json")
    do {
      try JSONEncoder().encode(previous).write(
        to: copy, options: [.atomic, .completeFileProtection])
      var imported = outline
      if previous.doc.root == outline.root {
        imported.sheets = previous.doc.sheets
        imported.portals = previous.doc.portals
      }
      undoStack.removeAll()
      redoStack.removeAll()
      navigate { $0 = Workspace(imported) }
      favorites = space.doc.favoriteIDs()
      save()
    } catch { self.error = "Не удалось сохранить предыдущий документ. Импорт отменён." }
  }
}
