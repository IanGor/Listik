import Foundation

struct Bullet: Codable, Identifiable {
  var id = UUID().uuidString
  var parent: String
  var text: String
  var children = [String]()
  var order = ""
  var collapsed = false
  var todo = false
  var done = false
  var favorite = false
  var mirror: String?
  var note = ""
  var created = Int(Date().timeIntervalSince1970 * 1000)
  var updated = Int(Date().timeIntervalSince1970 * 1000)
  var doneAt: Int?
  var paraOrigin: String?
  var strokes: [[String: String]]?
}

struct Portal: Codable, Identifiable {
  var id = UUID().uuidString
  let target: String
  var y: Double
}

struct Line: Identifiable {
  let id: String
  let depth: Int
}

struct Outline: Codable {
  var root: String
  var nodes = [String: Bullet]()
  var portals = [String: [Portal]]()
  var sheets = [String: String]()
  static let trash = "trash"
  static var calendar: Calendar {
    var c = Calendar(identifier: .iso8601)
    c.timeZone = .current
    return c
  }
  init(root: String = UUID().uuidString) {
    self.root = root
    nodes[root] = Bullet(id: root, parent: "", text: "Главная")
    nodes[Self.trash] = Bullet(id: Self.trash, parent: "", text: "Корзина")
  }
  static func fresh() -> Self {
    var d = Self()
    d.append("📥 Inbox", to: d.root)
    d.makeYear(Date())
    return d
  }
  func origin(_ id: String) -> String { nodes[id]?.mirror ?? id }
  func title(_ id: String) -> String {
    let t = nodes[origin(id)]?.text ?? ""
    return t.isEmpty ? "Без названия" : t
  }
  func path(_ id: String) -> [String] {
    var ids = [String]()
    var next = id
    while let b = nodes[next], ids.count <= nodes.count {
      ids.append(next)
      next = b.parent
    }
    return ids.reversed()
  }
  func live(_ id: String) -> Bool { path(id).first == root }
  func children(_ id: String) -> [String] { nodes[id]?.children ?? [] }
  func lines(_ id: String, all: Bool = false, hideDone: Bool = false, searchable: Bool = false)
    -> [Line]
  {
    var result = [Line]()
    var stack = children(id).reversed().map { Line(id: $0, depth: 0) }
    while let line = stack.popLast() {
      guard let b = nodes[origin(line.id)], !(hideDone && b.done) else { continue }
      if searchable && (b.text.contains("#") || b.note.contains("#"))
        && (b.text + " " + b.note).range(
          of: #"(?i)(?<![\p{L}\d_])#secret(?![\p{L}\d_])"#, options: .regularExpression) != nil
      {
        continue
      }
      result.append(line)
      if all || nodes[line.id]?.collapsed == false {
        for sub in children(line.id).reversed() {
          stack.append(Line(id: sub, depth: line.depth + 1))
        }
      }
    }
    return result
  }
  func find(_ text: String, in parent: String) -> String? {
    children(parent).first { nodes[$0]?.text == text }
  }
  @discardableResult
  mutating func append(
    _ text: String, to parent: String, at index: Int? = nil, fixed: String? = nil,
    folded: Bool = false
  ) -> String {
    let id = fixed.flatMap { nodes[$0] == nil ? $0 : nil } ?? UUID().uuidString
    let place = min(children(parent).count, max(0, index ?? Int.max))
    nodes[id] = Bullet(id: id, parent: parent, text: text, collapsed: folded)
    nodes[parent]?.children.insert(id, at: place)
    return id
  }
  mutating func move(_ id: String, to dest: String, index: Int) {
    guard let parent = nodes[id]?.parent, !parent.isEmpty, let target = nodes[dest],
      target.mirror == nil, !path(dest).contains(id)
    else { return }
    nodes[parent]?.children.removeAll { $0 == id }
    let place = max(0, min(index, children(dest).count))
    nodes[dest]?.children.insert(id, at: place)
    nodes[id]?.parent = dest
    if dest == Self.trash {
      let stamp = String(Int(Date().timeIntervalSince1970 * 1000), radix: 36)
      nodes[id]?.order = String(repeating: "0", count: max(0, 9 - stamp.count)) + stamp
    } else {
      nodes[id]?.order = ""
    }
  }
  mutating func arrange(_ id: String, by action: Int) {
    guard let p = nodes[id]?.parent, let i = children(p).firstIndex(of: id) else { return }
    let siblings = children(p)
    switch action {
    case 1 where i > 0:
      let prev = siblings[i - 1]
      move(id, to: prev, index: children(prev).count)
      nodes[prev]?.collapsed = false
    case -1:
      if let top = nodes[p]?.parent, let n = children(top).firstIndex(of: p) {
        move(id, to: top, index: n + 1)
      }
    case 2, -2: move(id, to: p, index: i + action / 2)
    default: break
    }
  }
  mutating func addPortal(week: String, target: String, y: Double) {
    var slot = max(16, y)
    let list = (portals[week] ?? []).sorted { $0.y < $1.y }
    for item in list {
      if slot + 40 <= item.y { break }
      slot = max(slot, item.y + 40)
    }
    portals[week, default: []].append(Portal(target: target, y: slot))
    portals[week]?.sort { $0.y < $1.y }
  }

  static func labels(_ date: Date) -> [String] {
    let c = calendar
    let y = String(format: "@y%02d", c.component(.year, from: date) % 100)
    let m = String(format: "@m%02d", c.component(.month, from: date))
    let w = String(format: "@w%02d", c.component(.weekOfYear, from: date))
    let d = String(format: "@d%02d", c.component(.day, from: date))
    let weekdays = [
      "@воскресенье", "@понедельник", "@вторник", "@среда", "@четверг", "@пятница", "@суббота",
    ]
    return [
      "Calendar", y, m, w,
      [d, m, y, weekdays[c.component(.weekday, from: date) - 1]].joined(separator: " "),
    ]
  }
  func period(_ date: Date, week: Bool) -> String? {
    var id = root
    for label in Self.labels(date).prefix(week ? 4 : 5) {
      guard let match = find(label, in: id) else { return nil }
      id = match
    }
    return id
  }
  mutating func makeYear(_ date: Date) {
    let c = Self.calendar
    let year = c.component(.year, from: date)
    let cal =
      find("Calendar", in: root)
      ?? append("Calendar", to: root, fixed: root + "~calendar", folded: true)
    let stem = root + "~calendar~y\(year)~0"
    let tag = Self.labels(date)[1]
    let annual = find(tag, in: cal) ?? append(tag, to: cal, at: 0, fixed: stem, folded: true)
    guard let interval = c.dateInterval(of: .year, for: date) else { return }
    var day = interval.start
    while day < interval.end {
      let labels = Self.labels(day)
      var parent = annual
      for label in labels.dropFirst(2) {
        let key = parent + "." + String(children(parent).count)
        parent = find(label, in: parent) ?? append(label, to: parent, fixed: key, folded: true)
      }
      guard let tomorrow = c.date(byAdding: .day, value: 1, to: day) else { break }
      day = tomorrow
    }
  }
  mutating func ensure(_ date: Date, week: Bool) -> String {
    if period(date, week: week) == nil { makeYear(date) }
    guard let id = period(date, week: week) else { return root }
    if !week && children(id).isEmpty {
      let template = find("daynote_template #template", in: root)
      if let t = template, !children(t).isEmpty {
        copyChildren(t, to: id)
      } else {
        for (i, t) in ["#daynote", "#notes", "📅"].enumerated() {
          append(t, to: id, fixed: id + "~\(i)")
        }
      }
    }
    return id
  }
  mutating func copyChildren(_ source: String, to destination: String) {
    guard !path(destination).contains(source) else { return }
    var stack = [(source, destination)]
    while let (from, to) = stack.popLast() {
      for (i, child) in children(from).enumerated() {
        guard let b = nodes[origin(child)] else { continue }
        let id = append(b.text, to: to, fixed: to + "~\(i)", folded: b.collapsed)
        nodes[id]?.todo = b.todo
        nodes[id]?.note = b.note
        stack.append((child, id))
      }
    }
  }
}

extension Outline {
  static func normalized(_ text: String) -> String {
    text.lowercased().replacingOccurrences(of: "ё", with: "е")
      .replacingOccurrences(
        of: #"\*\*?|==[grc]:|==|\[\[|\]\]"#, with: "", options: .regularExpression
      )
      .trimmingCharacters(in: .whitespacesAndNewlines)
  }
  func resolve(_ text: String) -> String? {
    let needle = Self.normalized(text)
    guard !needle.isEmpty else { return nil }
    return lines(root, all: true, searchable: true).first {
      Self.normalized(title($0.id)) == needle
    }?.id
  }
  mutating func makeMirror(_ id: String) {
    guard let b = nodes[id], b.mirror == nil, b.children.isEmpty, b.text.hasPrefix("(("),
      b.text.hasSuffix("))"), b.text.count > 4,
      let target = resolve(String(b.text.dropFirst(2).dropLast(2))), target != id
    else { return }
    let original = origin(target)
    nodes[id]?.mirror = original
    nodes[id]?.text = ""
  }
}

struct ContentsEntry: Identifiable {
  var id: String { portal.id }
  let portal: Portal
  let level: Int
}

extension Outline {
  func contents(_ week: String) -> [ContentsEntry] {
    let list = (portals[week] ?? []).filter { live($0.target) }.sorted { $0.y < $1.y }
    var first = [String: String]()
    for p in list where first[origin(p.target)] == nil { first[origin(p.target)] = p.id }
    var groups = [String: [Portal]]()
    for p in list {
      let item = origin(p.target)
      let parent = path(p.target).dropLast().reversed().map(origin).first {
        $0 != item && first[$0] != nil
      }
      let key = parent.flatMap { first[$0] } ?? ""
      groups[key, default: []].append(p)
    }
    var result = [ContentsEntry]()
    var seen = Set<String>()
    var queue = ((groups[""] ?? []) + list).reversed().map { ContentsEntry(portal: $0, level: 0) }
    while let entry = queue.popLast() {
      if !seen.insert(entry.id).inserted { continue }
      result.append(entry)
      for p in (groups[entry.id] ?? []).reversed() {
        queue.append(ContentsEntry(portal: p, level: entry.level + 1))
      }
    }
    return result
  }
}

extension Outline {
  func favoriteIDs() -> [String] {
    lines(root, all: true).compactMap { row in
      guard let node = nodes[row.id], node.favorite, node.mirror == nil else { return nil }
      return row.id
    }
  }

  mutating func toggleFavorite(_ id: String) {
    let key = origin(id)
    guard key != root, live(key) else { return }
    nodes[key]?.favorite.toggle()
  }
}
