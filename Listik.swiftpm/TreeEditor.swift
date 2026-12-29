import SwiftUI

@MainActor
struct TreeEditor: View {
  @EnvironmentObject var store: Store
  @AppStorage("scale") private var scale = 100
  @FocusState private var cursor: String?
  @State private var filter = ""
  @State private var moveItem: String?
  private var doc: Outline { store.doc }
  private var id: String { store.current }
  private var trash: Bool { id == Outline.trash }
  private var rows: [Line] {
    let list = doc.lines(
      id, all: !filter.isEmpty, hideDone: store.space.hideDone && !trash,
      searchable: !filter.isEmpty)
    return filter.isEmpty
      ? list : list.filter { doc.title($0.id).localizedCaseInsensitiveContains(filter) }
  }
  private var size: CGFloat { 17 * CGFloat(scale) / 100 }
  private var isWeek: Bool {
    doc.title(id).range(of: #"^@w\d\d$"#, options: .regularExpression) != nil
  }
  var body: some View {
    ScrollViewReader { reader in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          heading
          ForEach(rows) { row in
            if let node = doc.nodes[row.id], let content = doc.nodes[doc.origin(row.id)] {
              line(row, node, content).id(row.id)
            }
          }
          if !trash {
            Button {
              store.add(parent: id)
            } label: {
              Image(systemName: "plus.circle.fill").font(.title2).symbolRenderingMode(.hierarchical)
                .foregroundStyle(.secondary).frame(width: 44, height: 44)
            }.accessibilityLabel("Новый пункт")
          }
        }
        .frame(maxWidth: 860, alignment: .leading)
        .padding(.horizontal, 13).padding(.bottom, 100)
        .frame(maxWidth: .infinity)
      }
      .scrollDismissesKeyboard(.interactively)
      .onChange(of: store.focus) { _, target in
        guard let target else { return }
        reader.scrollTo(target, anchor: .center)
        DispatchQueue.main.async {
          cursor = target
          store.focus = nil
        }
      }
    }
    .buttonStyle(.plain)
    .onChange(of: cursor) { previous, _ in
      if let previous, store.doc.nodes[previous]?.text.hasPrefix("((") == true {
        store.edit { $0.makeMirror(previous) }
      }
    }
    .safeAreaInset(edge: .bottom) {
      if let key = cursor, key != id, doc.live(key), !trash {
        HStack(spacing: 4) {
          tool("Отменить", "arrow.uturn.backward") { store.undo() }.disabled(!store.canUndo)
          tool("Повторить", "arrow.uturn.forward") { store.undo(true) }.disabled(!store.canRedo)
          tool("Вынести", "decrease.indent") { arrange(key, -1) }
          tool("Вложить", "increase.indent") { arrange(key, 1) }
          tool("Задача", "checkmark.square") { store.toggleTask(key, status: false) }
          tool("Вверх", "arrow.up") { arrange(key, -2) }
          tool("Вниз", "arrow.down") { arrange(key, 2) }
          tool("Готово", "keyboard.chevron.compact.down") { cursor = nil }
        }.padding(4).glass().padding(.bottom, 5)
      }
    }
    .sheet(isPresented: Binding(get: { moveItem != nil }, set: { if !$0 { moveItem = nil } })) {
      Finder(title: "Переместить в") { dest in
        if let key = moveItem { store.edit { $0.move(key, to: dest, index: 0) } }
      }
    }
  }

  private func tool(_ label: String, _ symbol: String, _ action: @escaping () -> Void) -> some View
  {
    Button(action: action) { Image(systemName: symbol).frame(width: 36, height: 38) }
      .accessibilityLabel(label)
  }
  private func arrange(_ key: String, _ by: Int) {
    guard let parent = doc.nodes[key]?.parent, by != -1 || parent != id else { return }
    store.edit { $0.arrange(key, by: by) }
  }

  @ViewBuilder private var heading: some View {
    VStack(alignment: .leading, spacing: 7) {
      HStack(spacing: 12) {
        if id == doc.root || trash {
          Text(doc.title(id)).frame(maxWidth: .infinity, alignment: .leading)
        } else {
          let title = doc.title(id)
          let titleWidth = (title as NSString).size(withAttributes: [
            .font: UIFont.boldSystemFont(ofSize: size * 1.6)
          ]).width
          TextField("Без названия", text: store.text(id), axis: .vertical)
            .focused($cursor, equals: id)
            .foregroundStyle(cursor == id ? Color.primary : Color.clear)
            .overlay(alignment: .leading) {
              if cursor != id {
                Text(Inline.display(title, size: size * 1.6, done: false)).allowsHitTesting(false)
              }
            }
            .frame(
              maxWidth: cursor == id ? .infinity : max(88, titleWidth + 10), alignment: .leading)
          if isWeek {
            Button {
              store.week(id)
            } label: {
              Image(systemName: doc.sheets[id] == nil ? "book.closed" : "book.closed.fill")
            }.font(.title3).accessibilityLabel("Лист недели")
          }
          star(id)
        }
        Spacer(minLength: 0)
      }.font(.system(size: size * 1.6, weight: .bold))
      let links = doc.portals.keys.sorted().filter { week in
        doc.live(week) && doc.portals[week]?.contains(where: { $0.target == id }) == true
      }
      ForEach(links, id: \.self) { week in
        Button("Лист · " + doc.title(week), systemImage: "arrow.up.right.circle") {
          store.jumpY = doc.portals[week]?.first(where: { $0.target == id })?.y
          store.week(week)
        }.font(.subheadline).foregroundStyle(Color.accentColor)
      }
      if !filter.isEmpty {
        Button(filter + "  ×") { filter = "" }.font(.subheadline).foregroundStyle(Color.accentColor)
      }
    }.padding(.top, 18).padding(.bottom, 14).padding(.leading, 48)
  }

  private func star(_ key: String) -> some View {
    let original = doc.origin(key)
    let marked = doc.nodes[original]?.favorite == true
    return Button {
      store.edit { $0.toggleFavorite(original) }
    } label: {
      Image(systemName: marked ? "star.fill" : "star").foregroundStyle(
        marked ? Color.orange : Color.secondary)
    }.font(.body).accessibilityLabel(marked ? "Убрать из избранного" : "В избранное")
  }

  private func line(_ row: Line, _ n: Bullet, _ b: Bullet) -> some View {
    HStack(alignment: .top, spacing: 0) {
      Button {
        store.edit { $0.nodes[n.id]?.collapsed.toggle() }
      } label: {
        Image(systemName: n.collapsed ? "chevron.right" : "chevron.down")
          .font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
          .frame(width: 22, height: 31).contentShape(Rectangle())
      }.opacity(n.children.isEmpty ? 0 : 1).disabled(n.children.isEmpty)
      Button {
        store.open(b.id)
      } label: {
        Image(
          systemName: n.mirror != nil
            ? "link" : n.collapsed && !n.children.isEmpty ? "circle.inset.filled" : "circle.fill"
        )
        .font(.system(size: n.mirror != nil || n.collapsed && !n.children.isEmpty ? 13 : 6))
        .foregroundStyle(.secondary).frame(width: 26, height: 31).contentShape(Rectangle())
      }.disabled(trash).accessibilityLabel("Открыть ветку")
      if b.todo {
        Button {
          store.toggleTask(b.id, status: true)
        } label: {
          Image(systemName: b.done ? "checkmark.square.fill" : "square")
            .foregroundStyle(b.done ? Color.accentColor : Color.secondary)
            .frame(width: 28, height: 31)
        }.disabled(trash)
      }
      if trash {
        Text(b.text).padding(.vertical, 5)
        Spacer()
        Button("Вернуть") {
          let root = doc.root
          store.edit { $0.move(n.id, to: root, index: 0) }
        }.foregroundStyle(Color.accentColor).font(.caption)
      } else {
        TextField("", text: lineText(n), axis: .vertical)
          .focused($cursor, equals: n.id)
          .foregroundStyle(cursor == n.id ? Color.primary : Color.clear)
          .overlay(alignment: .leading) {
            if cursor != n.id {
              Text(Inline.display(b.text, size: size, done: b.done))
                .allowsHitTesting(false)
            }
          }
          .padding(.vertical, 5)
          .onKeyPress(.tab, phases: .down) { press in
            arrange(n.id, press.modifiers.contains(.shift) ? -1 : 1)
            return .handled
          }
          .onKeyPress("l", phases: .down) { press in
            guard press.modifiers.contains(.command) else { return .ignored }
            store.toggleTask(n.id, status: false)
            return .handled
          }
          .onKeyPress(.return, phases: .down) { press in
            if press.modifiers.contains(.command) {
              store.toggleTask(n.id, status: true)
            } else {
              store.add(parent: n.parent, after: n.id)
            }
            return .handled
          }

      }
    }
    .font(.system(size: size))
    .padding(.leading, CGFloat(min(row.depth, 12)) * 36)
    .background(alignment: .leading) {
      ForEach(0..<min(row.depth, 12), id: \.self) { depth in
        Rectangle().fill(Color.secondary.opacity(0.24)).frame(width: 1)
          .offset(x: 35 + CGFloat(depth) * 36)
      }
    }
    .contentShape(Rectangle())
    .contextMenu { if !trash { options(n, b) } }
  }

  private func lineText(_ n: Bullet) -> Binding<String> {
    Binding(
      get: { store.doc.titleOrEmpty(n.id) },
      set: { value in
        if let split = value.firstIndex(of: "\n") {
          store.text(n.id).wrappedValue = String(value[..<split])
          let tail = String(value[value.index(after: split)...])
          store.add(parent: n.parent, after: n.id, value: tail)
        } else {
          store.text(n.id).wrappedValue = value
        }
      })
  }

  private func inlineLinks(_ text: String) -> [String] {
    let ns = text as NSString
    let links = Inline.syntax.matches(in: text, range: NSRange(location: 0, length: ns.length))
      .map { ns.substring(with: $0.range) }
      .filter { $0.hasPrefix("[[") || $0.hasPrefix("http") }
    return Array(Set(links)).sorted()
  }

  @ViewBuilder private func options(_ n: Bullet, _ b: Bullet) -> some View {
    Button("Открыть ветку", systemImage: "arrow.right.circle") { store.open(b.id) }
    Button(b.favorite ? "Убрать из избранного" : "В избранное", systemImage: "star") {
      store.edit { $0.toggleFavorite(b.id) }
    }
    Button(b.todo ? "Убрать чекбокс" : "Задача", systemImage: "checkmark.square") {
      store.toggleTask(b.id, status: false)
    }
    Button("Добавить подпункт", systemImage: "plus") { store.add(parent: b.id) }
    ForEach(inlineLinks(b.text), id: \.self) { link in
      if link.hasPrefix("[[") {
        Button(link) {
          if let target = doc.resolve(String(link.dropFirst(2).dropLast(2))) { store.open(target) }
        }
      } else if let url = URL(string: link) {
        Link(link, destination: url)
      }
    }
    Button("Переместить…", systemImage: "folder") { moveItem = n.id }
    ForEach(
      Array(
        Set(
          b.text.split(whereSeparator: { $0.isWhitespace }).map(String.init).filter {
            $0.hasPrefix("#") || $0.hasPrefix("@")
          })
      ).sorted(), id: \.self
    ) { tag in
      Button(tag) { filter = tag }
    }
    Button("Удалить", systemImage: "trash", role: .destructive) {
      cursor = nil
      store.edit { $0.move(n.id, to: Outline.trash, index: Int.max) }
    }
  }
}

extension Outline {
  func titleOrEmpty(_ id: String) -> String { nodes[origin(id)]?.text ?? "" }
}
