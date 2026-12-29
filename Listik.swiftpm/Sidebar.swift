import SwiftUI

@MainActor
struct Sidebar: View {
  @EnvironmentObject var store: Store
  @State private var date = Date()
  @AppStorage("calendarExpanded") private var expanded = true
  private let cal = Outline.calendar

  private var start: Date { cal.dateInterval(of: .month, for: date)?.start ?? date }
  private var first: Date {
    cal.date(byAdding: .day, value: -((cal.component(.weekday, from: start) + 5) % 7), to: start)
      ?? date
  }
  private var month: String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "ru_RU")
    f.dateFormat = "LLLL’yy"
    return f.string(from: date).capitalized
  }
  private func step(_ n: Int) { date = cal.date(byAdding: .month, value: n, to: start) ?? date }
  private func offset(_ n: Int) -> Date { cal.date(byAdding: .day, value: n, to: first) ?? date }
  private func inside(_ day: Date) -> Bool { cal.isDate(day, equalTo: date, toGranularity: .month) }
  var body: some View {
    VStack(spacing: 0) {
      VStack(spacing: 5) {
        HStack(spacing: 10) {
          Button {
            expanded.toggle()
          } label: {
            HStack(spacing: 3) {
              Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2)
              Text(month).font(.system(size: 14, weight: .semibold)).lineLimit(1)
            }
          }.foregroundStyle(.primary)
          Spacer()
          Button("Сегодня") {
            date = Date()
            store.day(date)
          }.font(.system(size: 13)).lineLimit(1)
          Button("Назад", systemImage: "chevron.left") { step(-1) }
          Button("Вперёд", systemImage: "chevron.right") { step(1) }
        }.labelStyle(.iconOnly).buttonStyle(.borderless)
        if expanded {
          Grid(horizontalSpacing: 0, verticalSpacing: 4) {
            GridRow {
              ForEach(["№", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"], id: \.self) {
                Text($0).font(.caption2.weight(.medium)).foregroundStyle(.secondary).frame(
                  maxWidth: .infinity)
              }
            }
            ForEach(0..<6, id: \.self) { week in
              if week == 0 || inside(offset(week * 7)) {
                GridRow {
                  weekCell(week == 0 ? start : offset(week * 7))
                  ForEach(0..<7, id: \.self) { i in dayCell(offset(week * 7 + i)) }
                }
              }
            }
          }.buttonStyle(.plain)
        }
      }.padding(.horizontal, 14).padding(.vertical, 7)
      Divider().padding(.horizontal, 14)
      favoritesPanel
    }
    .navigationTitle("Listik")
    .navigationBarTitleDisplayMode(.inline)
  }

  private var favoritesPanel: some View {
    let ids = store.favorites
    return ScrollView {
      LazyVStack(alignment: .leading, spacing: 3) {
        if ids.isEmpty {
          Label("Избранное", systemImage: "star")
            .font(.subheadline.weight(.medium))
          Text("Нажмите ☆ у заголовка ветки, чтобы добавить её сюда.")
            .font(.footnote).foregroundStyle(.secondary).fixedSize(
              horizontal: false, vertical: true
            )
            .padding(.top, 3)
        } else {
          ForEach(ids, id: \.self) { key in favoriteRow(key) }
        }
      }.padding(.horizontal, 10).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }.accessibilityLabel("Избранное")
  }

  private func favoriteRow(_ key: String) -> some View {
    let doc = store.doc
    let selected = !store.tab.ink && doc.origin(store.current) == key
    let path = doc.path(key).dropFirst().dropLast().reversed().map(doc.title).joined(
      separator: " › ")
    return HStack(spacing: 0) {
      Button {
        store.open(key)
      } label: {
        VStack(alignment: .leading, spacing: 1) {
          Text(doc.title(key)).font(.subheadline.weight(selected ? .semibold : .regular)).lineLimit(
            1)
          if !path.isEmpty {
            Text(path).font(.caption).foregroundStyle(.secondary).lineLimit(1)
          }
        }.frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
          .padding(.leading, 9).contentShape(Rectangle())
      }
      Button {
        store.edit { $0.toggleFavorite(key) }
      } label: {
        Image(systemName: "star.fill").font(.subheadline).foregroundStyle(.orange)
          .frame(width: 38, height: 46).contentShape(Rectangle())
      }.accessibilityLabel("Убрать из избранного «" + doc.title(key) + "»")
    }.buttonStyle(.plain)
      .background(
        selected ? Color.accentColor.opacity(0.13) : Color.clear,
        in: RoundedRectangle(cornerRadius: 10))
  }

  private func weekCell(_ day: Date) -> some View {
    let id = store.doc.period(day, week: true)
    return Button {
      store.day(day, week: true)
    } label: {
      Text(String(cal.component(.weekOfYear, from: day))).font(.caption2.weight(.medium))
        .foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 28)
        .overlay(alignment: .bottom) {
          if let id, store.doc.sheets[id] != nil { Circle().fill(.blue).frame(width: 4, height: 4) }
        }
    }.contextMenu { Button("Лист недели") { store.day(day, sheet: true) } }
  }
  private func dayCell(_ day: Date) -> some View {
    let id = store.doc.period(day, week: false)
    let selected = id == store.current
    let today = cal.isDateInToday(day)
    let recorded =
      id.map { key in
        let kids = store.doc.children(key)
        return !kids.isEmpty
          && (kids.map(store.doc.title) != ["#daynote", "#notes", "📅"]
            || kids.contains { !store.doc.children($0).isEmpty })
      } ?? false
    return Button {
      store.day(day)
    } label: {
      Text(String(cal.component(.day, from: day)))
        .font(.system(size: 13, weight: today ? .bold : .regular))
        .foregroundStyle(today ? Color.black : Color.primary)
        .frame(maxWidth: .infinity, minHeight: 28)
        .background {
          if today {
            Circle().fill(Color.orange)
          } else if selected {
            Circle().fill(Color.secondary.opacity(0.2))
          }
        }
        .overlay(alignment: .bottom) {
          if recorded {
            Circle().fill(Color.primary.opacity(0.65)).frame(width: 3, height: 3).offset(y: 1)
          }
        }
        .opacity(inside(day) ? 1 : 0.28)
    }
  }
}

@MainActor
struct Finder: View {
  @EnvironmentObject var store: Store
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""
  @State private var rows = [Line]()
  var title = "Поиск и переход"
  let pick: (String) -> Void
  var body: some View {
    NavigationStack {
      List(rows) { row in
        Button {
          pick(row.id)
          dismiss()
        } label: {
          VStack(alignment: .leading, spacing: 5) {
            Text(store.doc.title(row.id)).lineLimit(2)
            Text(store.doc.path(row.id).dropLast().map(store.doc.title).joined(separator: " › "))
              .foregroundStyle(.secondary).font(.caption).lineLimit(1)
          }
        }.buttonStyle(.plain)
      }
      .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Отмена") { dismiss() } } }
      .searchable(
        text: $query, placement: .navigationBarDrawer(displayMode: .always),
        prompt: "Текст, #тег или @метка"
      )
      .overlay {
        if rows.isEmpty && !query.isEmpty {
          ContentUnavailableView.search(text: query)
        }
      }
      .task(id: query) {
        let doc = store.doc
        let text = query
        let matches = await Task.detached {
          let parts = text.split(whereSeparator: { $0.isWhitespace }).map(String.init)
          return doc.lines(doc.root, all: true, searchable: true).filter { row in
            let value = doc.title(row.id)
            return parts.allSatisfy { value.localizedCaseInsensitiveContains($0) }
          }
        }.value
        if !Task.isCancelled { rows = matches }
      }
    }
  }
}
