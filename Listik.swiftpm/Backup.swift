import Foundation

extension Outline {
  enum Invalid: Error { case backup }
  static func readSnapshot(_ data: Data) throws -> Outline {
    guard let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
      let version = json["v"] as? Int, (1...9).contains(version),
      let root = json["root"] as? String, root != trash, !root.isEmpty,
      let rows = json["rows"] as? [[Any]]
    else { throw Invalid.backup }
    var result = Outline(root: root)
    result.nodes[root]?.note = json["rootNote"] as? String ?? ""
    var ids = [String]()
    for r in rows {
      guard r.count >= 7, let id = r[0] as? String, !id.isEmpty, result.nodes[id] == nil,
        let p = r[1] as? Int, p >= -2, p < ids.count,
        let order = r[2] as? String, let text = r[3] as? String,
        let created = r[5] as? Int, let updated = r[6] as? Int
      else { throw Invalid.backup }
      let parent = p == -1 ? root : p == -2 ? trash : ids[p]
      func field(_ i: Int) -> Any? { i < r.count ? r[i] : nil }
      let done = field(7) as? Int == 1
      let mirror = field(10) as? String ?? ""
      let b = Bullet(
        id: id, parent: parent, text: text, order: order, collapsed: r[4] as? Int == 1,
        todo: done || field(9) as? Int == 1, done: done, favorite: field(14) as? Int == 1,
        mirror: mirror.isEmpty ? nil : mirror, note: field(8) as? String ?? "",
        created: created, updated: updated, doneAt: field(12) as? Int,
        paraOrigin: field(13) as? String, strokes: field(11) as? [[String: String]])
      result.nodes[id] = b
      result.nodes[parent]?.children.append(id)
      ids.append(id)
    }
    for b in result.nodes.values {
      if let m = b.mirror,
        result.nodes[m] == nil || result.nodes[m]?.mirror != nil || !b.children.isEmpty
      {
        throw Invalid.backup
      }
    }
    return result
  }

  func snapshot() throws -> Data {
    var rows = [[Any]]()
    var stack = [(String, Int, String)]()
    func push(_ id: String, _ parent: Int) {
      let list = children(id)
      var last = ""
      let keep = list.allSatisfy { key in
        let order = nodes[key]?.order ?? ""
        defer { last = order }
        return order > last
      }
      for i in list.indices.reversed() {
        let key = list[i]
        // Fixed-width base-62 integer keys are valid fractional-indexing keys.
        let order: String
        if keep {
          order = nodes[key]!.order
        } else if id == Self.trash {
          let keyTime = String(Int(Date().timeIntervalSince1970 * 1000) - list.count + i, radix: 36)
          order = String(repeating: "0", count: max(0, 9 - keyTime.count)) + keyTime
        } else {
          order = String(format: "h%08d", i)
        }
        stack.append((key, parent, order))
      }
    }
    push(Self.trash, -2)
    push(root, -1)
    while let (id, p, order) = stack.popLast() {
      guard let b = nodes[id] else { throw Invalid.backup }
      var row: [Any] = [
        id, p, order, b.text, b.collapsed ? 1 : 0, b.created, b.updated,
        b.done ? 1 : 0, b.note, b.todo ? 1 : 0, b.mirror ?? "",
      ]
      if b.strokes != nil || b.doneAt != nil || b.paraOrigin != nil || b.favorite {
        row += [
          b.strokes as Any? ?? NSNull(), b.doneAt as Any? ?? NSNull(),
          b.paraOrigin as Any? ?? NSNull(), b.favorite ? 1 : 0,
        ]
      }
      push(id, rows.count)
      rows.append(row)
    }
    return try JSONSerialization.data(withJSONObject: [
      "v": 9, "root": root, "rootNote": nodes[root]?.note ?? "", "rows": rows,
    ])
  }
}
