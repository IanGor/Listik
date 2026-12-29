import PencilKit
import SwiftUI

extension UIColor {
  convenience init(rgb: Int) {
    self.init(
      red: CGFloat(rgb >> 16) / 255,
      green: CGFloat((rgb >> 8) & 255) / 255,
      blue: CGFloat(rgb & 255) / 255, alpha: 1)
  }
  static func pair(_ day: Int, _ night: Int) -> UIColor {
    UIColor { UIColor(rgb: $0.userInterfaceStyle == .dark ? night : day) }
  }
  static let paper = UIColor.pair(0xfafbf9, 0x1b1d1e)
  static let margin = UIColor.pair(0xf3f5f1, 0x212425)
  static let guide = UIColor.pair(0xdedfda, 0x3b403f)
  static let dots = UIColor.pair(0xcdd1cb, 0x414646)
}

@MainActor
struct InkSheet: View {
  let week: String
  @EnvironmentObject var store: Store
  @StateObject private var pad: Pad
  @State private var placing = false
  @State private var choosing = false
  @State private var targetY = 0.0
  init(week: String, key: String) {
    self.week = week
    _pad = StateObject(wrappedValue: Pad(key: key))
  }
  private var links: [Portal] {
    (store.doc.portals[week] ?? []).filter { store.doc.live($0.target) }
  }
  @Environment(\.scenePhase) private var phase

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 0) {
        Button {
          pad.canvas.undoManager?.undo()
        } label: {
          Image(systemName: "arrow.uturn.backward").frame(width: 40, height: 44)
        }.disabled(!pad.canUndo).accessibilityLabel("Отменить штрих")
        Button {
          pad.canvas.undoManager?.redo()
        } label: {
          Image(systemName: "arrow.uturn.forward").frame(width: 40, height: 44)
        }.disabled(!pad.canRedo).accessibilityLabel("Повторить штрих")
        Spacer(minLength: 0)
        if pad.percent < 100 {
          Button("\(pad.percent)%") { pad.home(center: true) }
            .font(.system(size: 12, weight: .medium)).frame(width: 45, height: 44)
            .accessibilityLabel("Вернуть масштаб 100%")
        }
        if pad.away {
          Button {
            pad.home(center: false)
          } label: {
            Image(systemName: "arrow.left.to.line").frame(width: 40, height: 44)
          }.accessibilityLabel("К полям")
        }
        Spacer(minLength: 0)
        if !links.isEmpty {
          Menu {
            ForEach(store.doc.contents(week)) { entry in
              let prefix = String(repeating: "　", count: min(6, entry.level))
              Button(prefix + store.doc.title(entry.portal.target)) { pad.jump(entry.portal.y) }
            }
          } label: {
            Image(systemName: "list.bullet").frame(width: 36, height: 44)
          }
          .accessibilityLabel("Оглавление листа")
        }
        Button {
          placing.toggle()
        } label: {
          Image(systemName: placing ? "arrow.up.right.circle.fill" : "arrow.up.right.circle")
            .frame(width: 36, height: 44)
        }.accessibilityLabel("Поставить портал на полях")
        Button {
          pad.togglePicker()
        } label: {
          Image(
            systemName: pad.showTools ? "pencil.tip.crop.circle.fill" : "pencil.tip.crop.circle"
          )
          .frame(width: 44, height: 44)
        }.accessibilityLabel(pad.showTools ? "Скрыть палитру" : "Показать палитру")
        if pad.exporting {
          ProgressView().frame(width: 44, height: 44)
        } else {
          Menu {
            Button("PDF для просмотра", systemImage: "doc.richtext") { pad.export(pdf: true) }
            Button("Оригинал PencilKit", systemImage: "pencil.and.outline") {
              pad.export(pdf: false)
            }
          } label: {
            Image(systemName: "square.and.arrow.up").frame(width: 44, height: 44)
          }.accessibilityLabel("Поделиться листом")
        }
      }
      .padding(.horizontal, 8)
      .foregroundStyle(Color(uiColor: .pair(0x202220, 0xe3e5e3)))
      .buttonStyle(.plain)
      if let error = pad.error {
        Text(error).font(.footnote).foregroundStyle(.red).padding(5)
      }
      Surface(pad: pad)
        .overlay {
          PortalLayer(viewport: pad.viewport, week: week, placing: placing, links: links) { y in
            targetY = y
            placing = false
            choosing = true
          }
        }
        .clipped()
        .ignoresSafeArea(edges: .bottom)
    }
    .background(Color(uiColor: .paper).ignoresSafeArea())
    .onAppear {
      DispatchQueue.main.async {
        pad.updatePicker()
        if let y = store.jumpY {
          pad.jump(y)
          store.jumpY = nil
        }
      }
    }
    .onDisappear { pad.detach() }
    .sheet(isPresented: $choosing, onDismiss: { pad.updatePicker() }) {
      Finder(title: "Портал на полях") { key in
        store.edit { $0.addPortal(week: week, target: key, y: targetY) }
      }
    }
    .onChange(of: phase) { _, value in
      if value != .active { pad.flush() } else if pad.share == nil { pad.updatePicker() }
    }
    .sheet(item: $pad.share, onDismiss: { pad.finishShare() }) { file in
      Activity(url: file.url)
    }
    .alert("Не удалось экспортировать лист", isPresented: $pad.exportFailed) {
      Button("Закрыть", role: .cancel) {}
    } message: {
      Text("Проверь свободное место и повтори попытку.")
    }
  }
}

struct SharedSheet: Identifiable {
  let url: URL
  var id: URL { url }
}

struct Activity: UIViewControllerRepresentable {
  let url: URL
  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: [url], applicationActivities: nil)
  }
  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct Camera: Equatable {
  var left: CGFloat = 0
  var top: CGFloat = 0
  var zoom: CGFloat = 1
}
final class Viewport: ObservableObject {
  @Published var camera = Camera()
}

@MainActor
struct PortalLayer: View {
  @EnvironmentObject var store: Store
  @ObservedObject var viewport: Viewport
  let week: String
  let placing: Bool
  let links: [Portal]
  let place: (Double) -> Void

  var body: some View {
    let c = viewport.camera
    GeometryReader { geo in
      ZStack(alignment: .topLeading) {
        if placing {
          Rectangle().fill(Color.accentColor.opacity(0.13))
            .frame(width: 112 * c.zoom, height: geo.size.height)
            .onTapGesture { location in place(Double((location.y - c.top) / c.zoom)) }
            .offset(x: c.left)
        }
        ForEach(links) { item in
          let y = c.top + CGFloat(item.y) * c.zoom
          if y > -40 && y < geo.size.height {
            HStack(spacing: 0) {
              Button {
                store.open(item.target)
              } label: {
                HStack(spacing: 2) {
                  Image(systemName: "arrow.up.right")
                  Text(store.doc.title(item.target)).lineLimit(1)
                }.frame(width: 76, height: 34)
              }
              Button {
                store.edit { $0.portals[week]?.removeAll { $0.id == item.id } }
              } label: {
                Image(systemName: "xmark").frame(width: 26, height: 34)
              }
              .accessibilityLabel("Удалить портал")
            }.font(.caption.weight(.medium)).buttonStyle(.plain)
              .foregroundStyle(Color.accentColor)
              .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
              .scaleEffect(c.zoom, anchor: .topLeading)
              .offset(x: c.left + 5 * c.zoom, y: y)
          }
        }
      }.frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
    }
  }
}
