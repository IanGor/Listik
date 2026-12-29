import PencilKit
import SwiftUI

@MainActor
final class Pad: NSObject, ObservableObject, PKCanvasViewDelegate {
  // Native document coordinates include blank space west of the Cornell margin.
  static let origin: CGFloat = 8192
  let canvas = PKCanvasView()
  weak var paper: Paper?
  private let picker = PKToolPicker()
  @Published var showTools = true
  @Published var exporting = false
  @Published var exportFailed = false
  @Published var share: SharedSheet?
  private var exportFolder: URL?
  @Published var canUndo = false
  @Published var canRedo = false
  @Published var percent = 100
  @Published var away = false
  @Published var error: String?
  private var ready = false
  private var dirty = false
  private var drawingNow = false
  private var height: CGFloat = 16384
  private var pending: DispatchWorkItem?
  private let queue = DispatchQueue(label: "app.listik.canvas.save", qos: .utility)
  private let file: URL
  private let key: String
  let viewport = Viewport()
  private static let writer = DispatchQueue(label: "listik.ink.writer", qos: .utility)
  private static var recent: [String: PKDrawing] = [:]
  private static var versions: [String: UUID] = [:]
  private let prefs = UserDefaults.standard

  init(key: String) {
    self.key = key
    self.file = URL.documentsDirectory.appendingPathComponent(key + ".drawing")
    super.init()
    picker.stateAutosaveName = "Listik.Canvas.Palette"
    picker.maximumSupportedContentVersion = .latest
    canvas.maximumSupportedContentVersion = .latest
    picker.showsDrawingPolicyControls = false
    picker.addObserver(canvas)
    canvas.backgroundColor = .clear
    canvas.isOpaque = false
    canvas.contentInsetAdjustmentBehavior = .never
    canvas.drawingPolicy = .pencilOnly
    canvas.panGestureRecognizer.minimumNumberOfTouches = 2
    canvas.showsVerticalScrollIndicator = false
    canvas.showsHorizontalScrollIndicator = false
    canvas.bounces = false
    canvas.bouncesZoom = false
    canvas.minimumZoomScale = 0.2
    canvas.maximumZoomScale = 1
    if let memory = Self.recent[key] {
      canvas.drawing = memory
      height = max(height, memory.bounds.maxY + 16384)
    } else if FileManager.default.fileExists(atPath: file.path) {
      do {
        canvas.drawing = try PKDrawing(data: Data(contentsOf: file))
        height = max(height, canvas.drawing.bounds.maxY + 16384)
      } catch {
        self.error = "Не удалось открыть лист недели. Запись отключена, чтобы сохранить оригинал."
        canvas.isUserInteractionEnabled = false
      }
    }
    canvas.delegate = self
  }

  func togglePicker() {
    showTools.toggle()
    updatePicker()
  }

  func updatePicker() {
    guard canvas.window != nil else { return }
    picker.setVisible(showTools && share == nil, forFirstResponder: canvas)
    canvas.becomeFirstResponder()
  }

  func export(pdf: Bool) {
    guard !exporting, share == nil else { return }
    flush()
    exporting = true
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let url = folder.appendingPathComponent(pdf ? "Listik.pdf" : "Listik.drawing")
    let snapshot = canvas.drawing
    let origin = Self.origin
    queue.async { [weak self] in
      do {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        if pdf {
          try SheetPDF.write(snapshot, origin: origin, to: url)
        } else {
          try snapshot.dataRepresentation().write(to: url, options: .atomic)
        }
        DispatchQueue.main.async { [weak self] in
          guard let self else { return }
          self.exporting = false
          self.exportFolder = folder
          self.picker.setVisible(false, forFirstResponder: self.canvas)
          self.share = SharedSheet(url: url)
        }
      } catch {
        try? FileManager.default.removeItem(at: folder)
        DispatchQueue.main.async { [weak self] in
          self?.exporting = false
          self?.exportFailed = true
        }
      }
    }
  }

  func finishShare() {
    if let folder = exportFolder { try? FileManager.default.removeItem(at: folder) }
    exportFolder = nil
    updatePicker()
  }

  func layout() {
    if !ready {
      let z = CGFloat(prefs.double(forKey: key + ".zoom"))
      let x = Self.origin + CGFloat(prefs.double(forKey: key + ".x"))
      let y = max(0, CGFloat(prefs.double(forKey: key + ".y")))
      height = max(height, y + 16384)
      canvas.contentSize = CGSize(width: 2 * Self.origin, height: height)
      canvas.zoomScale = z > 0 ? min(1, max(0.2, z)) : 1
      canvas.contentOffset = CGPoint(x: x * canvas.zoomScale, y: y * canvas.zoomScale)
      ready = true
      updatePicker()
    }
    refresh()
  }

  func detach() {
    pending?.cancel()
    flush()
    picker.setVisible(false, forFirstResponder: canvas)
    canvas.resignFirstResponder()
  }

  func jump(_ y: Double) {
    guard ready else { return }
    height = max(height, CGFloat(y) + 16384)
    canvas.zoomScale = 1
    canvas.contentSize = CGSize(width: 2 * Self.origin, height: height)
    canvas.contentOffset = CGPoint(
      x: Self.origin, y: max(0, CGFloat(y) - canvas.bounds.height * 0.3))
    refresh()
  }

  func home(center: Bool) {
    let z = canvas.zoomScale
    let mid = CGPoint(x: canvas.bounds.midX / z, y: canvas.bounds.midY / z)
    canvas.setContentOffset(canvas.contentOffset, animated: false)
    canvas.zoomScale = 1
    let x = center ? mid.x - canvas.bounds.width / 2 : Self.origin
    let y = center ? mid.y - canvas.bounds.height / 2 : canvas.drawing.bounds.maxY - 52
    canvas.contentOffset = CGPoint(
      x: max(0, min(x, canvas.contentSize.width - canvas.bounds.width)),
      y: max(0, y))
    refresh()
  }

  func scrollViewDidScroll(_ scrollView: UIScrollView) { refresh() }
  func scrollViewDidZoom(_ scrollView: UIScrollView) { refresh() }

  private func refresh() {
    guard ready else { return }
    let z = canvas.zoomScale
    let y = canvas.bounds.maxY / z
    if height - y < 8192 {
      height = y + 16384
      canvas.contentSize = CGSize(width: 2 * Self.origin * z, height: height * z)
    }
    paper?.setNeedsDisplay()
    let position = Camera(
      left: Self.origin * z - canvas.contentOffset.x, top: -canvas.contentOffset.y, zoom: z)
    if viewport.camera != position {
      DispatchQueue.main.async { [weak self] in self?.viewport.camera = position }
    }
    let p = Int((z * 100).rounded())
    let displaced = abs(canvas.contentOffset.x / z - Self.origin) > 24 || p < 100
    if percent != p { percent = p }
    if away != displaced { away = displaced }
  }

  func canvasViewDidBeginUsingTool(_ canvasView: PKCanvasView) {
    drawingNow = true
    pending?.cancel()
    canvas.panGestureRecognizer.isEnabled = false
    canvas.pinchGestureRecognizer?.isEnabled = false
  }

  func canvasViewDidEndUsingTool(_ canvasView: PKCanvasView) {
    drawingNow = false
    canvas.panGestureRecognizer.isEnabled = true
    canvas.pinchGestureRecognizer?.isEnabled = true
    schedule()
  }

  func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
    guard ready, canvas.isUserInteractionEnabled else { return }
    dirty = true
    if !drawingNow { schedule() }
  }

  private func schedule() {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.canUndo = self.canvas.undoManager?.canUndo ?? false
      self.canRedo = self.canvas.undoManager?.canRedo ?? false
    }
    pending?.cancel()
    let work = DispatchWorkItem { [weak self] in self?.flush() }
    pending = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: work)
  }

  func flush() {
    guard ready, canvas.isUserInteractionEnabled else { return }
    let z = canvas.zoomScale
    prefs.set(z, forKey: key + ".zoom")
    prefs.set(canvas.contentOffset.x / z - Self.origin, forKey: key + ".x")
    prefs.set(canvas.contentOffset.y / z, forKey: key + ".y")
    guard dirty else { return }
    dirty = false
    let snapshot = canvas.drawing
    let url = file
    let name = key
    let version = UUID()
    Self.recent[name] = snapshot
    Self.versions[name] = version
    Self.writer.async { [weak self] in
      do {
        try snapshot.dataRepresentation().write(
          to: url, options: [.atomic, .completeFileProtection])
        DispatchQueue.main.async { [weak self] in
          if Pad.versions[name] == version {
            Pad.recent[name] = nil
            Pad.versions[name] = nil
          }
          self?.error = nil
        }
      } catch {
        DispatchQueue.main.async { [weak self] in
          self?.dirty = true
          self?.error = "Не удалось сохранить лист. Проверь свободное место на iPad."
        }
      }
    }
  }
}
