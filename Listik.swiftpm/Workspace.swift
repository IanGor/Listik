import Foundation

struct PageTab: Identifiable, Codable {
  var id = UUID().uuidString
  var node: String
  var ink = false
  var back = [String]()
  var forward = [String]()
}

struct Workspace: Codable {
  var doc: Outline
  var tabs: [PageTab]
  var active = 0
  var lastText: String
  var hideDone = false

  init(_ doc: Outline) {
    self.doc = doc
    let first = PageTab(node: doc.root)
    tabs = [first]
    lastText = first.id
  }
  var tab: PageTab { tabs[active] }
  mutating func select(_ i: Int) {
    guard tabs.indices.contains(i) else { return }
    active = i
    if !tab.ink { lastText = tab.id }
  }
  mutating func newTab() {
    tabs.append(PageTab(node: doc.root))
    select(tabs.count - 1)
  }
  mutating func reorder(_ from: Int, to index: Int) {
    guard from != index, tabs.indices.contains(from), tabs.indices.contains(index) else { return }
    let current = tab.id
    let value = tabs.remove(at: from)
    tabs.insert(value, at: index)
    active = tabs.firstIndex(where: { $0.id == current }) ?? 0
  }

  mutating func close(_ index: Int) {
    guard tabs.indices.contains(index) else { return }
    tabs.remove(at: index)
    if tabs.isEmpty { newTab() }
    select(min(tabs.count - 1, active > index ? active - 1 : active))
  }
  mutating func open(_ id: String) {
    guard doc.live(id) || id == Outline.trash else { return }
    if tab.ink {
      if let i = tabs.firstIndex(where: { $0.id == lastText && !$0.ink })
        ?? tabs.firstIndex(where: { !$0.ink })
      {
        select(i)
      } else {
        newTab()
      }
    }
    if tab.node == id { return }
    let old = tab.node
    tabs[active].back.append(old)
    tabs[active].forward = []
    tabs[active].node = id
  }
  mutating func history(back: Bool) {
    guard !tab.ink else { return }
    let from = tab.node
    while let next = back ? tabs[active].back.popLast() : tabs[active].forward.popLast() {
      if doc.live(next) || next == Outline.trash {
        if back { tabs[active].forward.append(from) } else { tabs[active].back.append(from) }
        tabs[active].node = next
        return
      }
    }
  }
  mutating func sheet(_ week: String) {
    guard doc.live(week) else { return }
    if doc.sheets[week] == nil { doc.sheets[week] = UUID().uuidString }
    if let i = tabs.firstIndex(where: { $0.ink && $0.node == week }) {
      select(i)
    } else {
      tabs.append(PageTab(node: week, ink: true))
      select(tabs.count - 1)
    }
  }
  mutating func revertTree(_ previous: Outline) {
    let drawings = doc.sheets
    doc = previous
    doc.sheets.merge(drawings) { _, latest in latest }
    repair()
  }
  mutating func repair() {
    for i in tabs.indices {
      let key = tabs[i].node
      if (!doc.live(key) && key != Outline.trash) || (tabs[i].ink && doc.sheets[key] == nil) {
        tabs[i] = PageTab(node: doc.root)
      }
    }
  }
}
