import PencilKit
import UIKit

protocol NativePencilHostDelegate: AnyObject {
    func pencilHost(_ host: NativePencilHostView, didChangeStrokes sheetId: String, add: [OutgoingStrokeAdd], remove: [String])
    func pencilHost(_ host: NativePencilHostView, didChangeCamera sheetId: String, camera: NotebookCamera)
    func pencilHost(_ host: NativePencilHostView, didPlacePortal sheetId: String, y: Double)
    func pencilHost(_ host: NativePencilHostView, didFollowPortal sheetId: String, id: String)
    func pencilHost(_ host: NativePencilHostView, didRemovePortal sheetId: String, id: String)
    func pencilHost(_ host: NativePencilHostView, didSwitchTool sheetId: String, tool: ListikTool)
    func pencilHost(_ host: NativePencilHostView, didEngage sheetId: String)
}

/// Three-layer native notebook surface embedded directly over the PWA's `.notebook-scroll` slot:
/// 1. `NotebookPaperView` (bottom): crisp 120 Hz dot grid, margin band, right column guide.
/// 2. `PKCanvasView` (middle): native Apple Pencil drawing with Apple's floating `PKToolPicker`,
///    2-finger pan/zoom (20%..100%), vector/bitmap eraser, lasso, ruler.
/// 3. `PortalsOverlayView` (top): synchronized margin portals with pass-through hit testing.
final class NativePencilHostView: UIView, PKCanvasViewDelegate, PKToolPickerObserver {
    weak var delegate: NativePencilHostDelegate?

    private struct TrackedStroke {
        let id: String
        let order: Int
        let ink: ListikInk
        let fingerprint: PKStrokeFingerprint
    }

    private let paperView = NotebookPaperView()
    private let canvasView = PKCanvasView()
    private let portalsView = PortalsOverlayView()
    private let toolPicker = PKToolPicker()
    private let saveQueue = DispatchQueue(label: "dev.listik.pkdrawing-save", qos: .utility)

    private(set) var activeSheetId: String?
    private var activeTool: ListikTool = .pen
    private var readOnly: Bool = false
    private var palette: BridgePalette = .lightFallback
    private var obscured: Bool = false
    private var pickerUserHidden: Bool = false
    private var hasInitializedTool: Bool = false
    private var trackedStrokes: [TrackedStroke] = []
    private var unscaledWidth: Double = NotebookConstants.defaultUnscaledWidth
    private var unscaledHeight: Double = NotebookConstants.defaultUnscaledHeight
    private var isApplyingRemoteDrawing = false
    private var isApplyingProgrammaticCamera = false
    private var lastReportedCamera: NotebookCamera?
    private var allowFingerDrawing: Bool

    override init(frame: CGRect) {
        #if targetEnvironment(simulator)
        self.allowFingerDrawing = true
        #else
        self.allowFingerDrawing = UIDevice.current.userInterfaceIdiom != .pad
        #endif
        super.init(frame: frame)
        setupViews()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setAllowFingerDrawing(_ allowed: Bool) {
        allowFingerDrawing = allowed
        applyDrawingPolicy()
    }

    private func setupViews() {
        clipsToBounds = true
        isHidden = true

        addSubview(paperView)
        addSubview(canvasView)
        addSubview(portalsView)

        canvasView.backgroundColor = .clear
        canvasView.isOpaque = false
        canvasView.delegate = self
        canvasView.minimumZoomScale = CGFloat(NotebookConstants.minZoom)
        canvasView.maximumZoomScale = CGFloat(NotebookConstants.maxZoom)
        canvasView.zoomScale = 1.0
        canvasView.bounces = true
        canvasView.bouncesZoom = true
        canvasView.alwaysBounceVertical = true
        canvasView.alwaysBounceHorizontal = true
        canvasView.showsHorizontalScrollIndicator = false
        canvasView.showsVerticalScrollIndicator = false
        canvasView.contentInsetAdjustmentBehavior = .never
        canvasView.isRulerActive = false
        canvasView.contentSize = CGSize(width: unscaledWidth, height: unscaledHeight)

        toolPicker.showsDrawingPolicyControls = true
        toolPicker.addObserver(canvasView)
        toolPicker.addObserver(self)

        applyDrawingPolicy()

        portalsView.onPlacePortal = { [weak self] y in
            guard let self, let sheetId = self.activeSheetId else { return }
            self.delegate?.pencilHost(self, didPlacePortal: sheetId, y: y)
        }
        portalsView.onFollowPortal = { [weak self] id in
            guard let self, let sheetId = self.activeSheetId else { return }
            self.delegate?.pencilHost(self, didFollowPortal: sheetId, id: id)
        }
        portalsView.onRemovePortal = { [weak self] id in
            guard let self, let sheetId = self.activeSheetId else { return }
            self.delegate?.pencilHost(self, didRemovePortal: sheetId, id: id)
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            syncToolPickerVisibility(focusIfVisible: true)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        paperView.frame = bounds
        canvasView.frame = bounds
        portalsView.frame = bounds
        syncVisualLayersFromScrollView()
    }

    private func applyDrawingPolicy() {
        canvasView.drawingPolicy = allowFingerDrawing ? .anyInput : .pencilOnly
        // Two fingers pan & pinch-zoom; single finger / palm does not shift the sheet.
        canvasView.panGestureRecognizer.minimumNumberOfTouches = 2
    }

    private func applyToolAndPolicy(overrideCanvasTool: Bool) {
        if overrideCanvasTool && activeTool != .portal {
            let pkTool = StrokeMapper.pkTool(for: activeTool, palette: palette)
            canvasView.tool = pkTool
            toolPicker.selectedTool = pkTool
        } else if !hasInitializedTool {
            hasInitializedTool = true
            let defaultTool = StrokeMapper.pkTool(for: .pen, palette: palette)
            canvasView.tool = defaultTool
            toolPicker.selectedTool = defaultTool
        }
        let canDraw = !readOnly && activeTool != .portal
        canvasView.drawingGestureRecognizer.isEnabled = canDraw
        portalsView.updateTool(activeTool, readOnly: readOnly)
        syncVisualLayersFromScrollView()
        syncToolPickerVisibility(focusIfVisible: canDraw)
    }

    private var shouldDisplayToolPicker: Bool {
        activeSheetId != nil
            && !obscured
            && !readOnly
            && activeTool != .portal
            && !pickerUserHidden
            && !isHidden
            && window != nil
    }

    private func syncToolPickerVisibility(focusIfVisible: Bool) {
        if shouldDisplayToolPicker {
            toolPicker.colorUserInterfaceStyle = palette.dark ? .dark : .light
            toolPicker.setVisible(true, forFirstResponder: canvasView)
            if focusIfVisible {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
                    guard let self, self.shouldDisplayToolPicker else { return }
                    self.toolPicker.setVisible(true, forFirstResponder: self.canvasView)
                    if !self.canvasView.isFirstResponder {
                        self.canvasView.becomeFirstResponder()
                    }
                }
            }
        } else {
            toolPicker.setVisible(false, forFirstResponder: canvasView)
            if canvasView.isFirstResponder {
                canvasView.resignFirstResponder()
            }
        }
    }

    private func applyVisibility() {
        let shouldShow = activeSheetId != nil && !obscured && frame.width > 1 && frame.height > 1
        let wasHidden = isHidden
        isHidden = !shouldShow
        syncToolPickerVisibility(focusIfVisible: shouldShow && wasHidden)
    }

    private func updateContentSizeIfNeeded(maxWorldY: Double) {
        let neededHeight = NotebookCoordinateSpace.requiredUnscaledHeight(
            currentHeight: unscaledHeight,
            maxWorldY: maxWorldY
        )
        guard neededHeight > unscaledHeight else { return }
        unscaledHeight = neededHeight
        let z = Double(canvasView.zoomScale)
        let savedOffset = canvasView.contentOffset
        isApplyingProgrammaticCamera = true
        canvasView.contentSize = CGSize(width: unscaledWidth * z, height: unscaledHeight * z)
        canvasView.contentOffset = savedOffset
        isApplyingProgrammaticCamera = false
    }

    // MARK: - Native PKDrawing Local Persistence

    private func drawingFileURL(for sheetId: String) -> URL? {
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return nil
        }
        let dir = docs.appendingPathComponent("PencilKitDrawings", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let safeName = sheetId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "sheet"
        return dir.appendingPathComponent("\(safeName).pkdrawing")
    }

    private func loadNativeDrawing(for sheetId: String) -> PKDrawing? {
        guard let url = drawingFileURL(for: sheetId),
              let data = try? Data(contentsOf: url),
              let drawing = try? PKDrawing(data: data) else {
            return nil
        }
        return drawing
    }

    private func persistNativeDrawing(_ drawing: PKDrawing, for sheetId: String) {
        guard let url = drawingFileURL(for: sheetId) else { return }
        let data = drawing.dataRepresentation()
        saveQueue.async {
            try? data.write(to: url, options: .atomic)
        }
    }

    // MARK: - Bridge Commands

    func handle(_ message: IncomingBridgeMessage) {
        switch message {
        case .mount(let payload):
            activeSheetId = payload.sheetId
            palette = payload.palette
            activeTool = payload.tool
            readOnly = payload.readOnly
            obscured = payload.obscured
            pickerUserHidden = false
            unscaledWidth = NotebookConstants.defaultUnscaledWidth
            unscaledHeight = NotebookConstants.defaultUnscaledHeight

            frame = CGRect(
                x: payload.rect.x,
                y: payload.rect.y,
                width: max(0, payload.rect.width),
                height: max(0, payload.rect.height)
            )
            applyTheme(payload.palette)
            applyStrokes(payload.strokes, preferLocalNativeFor: payload.sheetId)
            portalsView.setPortals(payload.portals)
            applyToolAndPolicy(overrideCanvasTool: false)
            let initialCamera = NotebookCamera(panX: payload.panX, panY: payload.panY, zoom: payload.zoom)
            applyCamera(initialCamera, animated: false)
            applyVisibility()

        case .frame(let payload):
            guard payload.sheetId == activeSheetId else { return }
            obscured = payload.obscured
            let newFrame = CGRect(
                x: payload.rect.x,
                y: payload.rect.y,
                width: max(0, payload.rect.width),
                height: max(0, payload.rect.height)
            )
            if frame != newFrame {
                frame = newFrame
            }
            applyVisibility()

        case .tool(let payload):
            guard payload.sheetId == activeSheetId else { return }
            let previousTool = activeTool
            activeTool = payload.tool
            readOnly = payload.readOnly
            let shouldOverride = payload.tool != .portal && previousTool != .portal && payload.tool != .pen
            applyToolAndPolicy(overrideCanvasTool: shouldOverride)

        case .camera(let payload):
            guard payload.sheetId == activeSheetId else { return }
            let target = NotebookCamera(panX: payload.panX, panY: payload.panY, zoom: payload.zoom)
            applyCamera(target, animated: payload.animated)

        case .theme(let payload):
            guard payload.sheetId == activeSheetId else { return }
            applyTheme(payload.palette)
            syncToolPickerVisibility(focusIfVisible: false)

        case .strokes(let payload):
            guard payload.sheetId == activeSheetId else { return }
            applyStrokes(payload.strokes, preferLocalNativeFor: nil)
            persistNativeDrawing(canvasView.drawing, for: payload.sheetId)

        case .portals(let payload):
            guard payload.sheetId == activeSheetId else { return }
            let maxPortalY = payload.portals.map(\.y).max() ?? 0
            updateContentSizeIfNeeded(maxWorldY: maxPortalY)
            portalsView.setPortals(payload.portals)
            syncVisualLayersFromScrollView()

        case .togglePicker(let payload):
            guard payload.sheetId == activeSheetId, !readOnly else { return }
            if activeTool == .portal {
                activeTool = .pen
                pickerUserHidden = false
                applyToolAndPolicy(overrideCanvasTool: false)
                delegate?.pencilHost(self, didSwitchTool: payload.sheetId, tool: .pen)
            } else {
                pickerUserHidden = toolPicker.isVisible
                syncToolPickerVisibility(focusIfVisible: !pickerUserHidden)
            }

        case .unmount(let payload):
            guard payload.sheetId == activeSheetId else { return }
            activeSheetId = nil
            trackedStrokes = []
            toolPicker.setVisible(false, forFirstResponder: canvasView)
            if canvasView.isFirstResponder {
                canvasView.resignFirstResponder()
            }
            isApplyingRemoteDrawing = true
            canvasView.drawing = PKDrawing()
            isApplyingRemoteDrawing = false
            isHidden = true
        }
    }

    private func applyTheme(_ nextPalette: BridgePalette) {
        palette = nextPalette
        overrideUserInterfaceStyle = nextPalette.dark ? .dark : .light
        canvasView.overrideUserInterfaceStyle = nextPalette.dark ? .dark : .light
        toolPicker.colorUserInterfaceStyle = nextPalette.dark ? .dark : .light
        portalsView.updatePalette(nextPalette)
        syncVisualLayersFromScrollView()
    }

    private func applyStrokes(_ strokes: [BridgeStroke], preferLocalNativeFor sheetId: String?) {
        var maxY = 0.0
        for stroke in strokes {
            for pt in stroke.points where pt.count >= 2 {
                if pt[1] > maxY { maxY = pt[1] }
            }
        }

        if let sheetId,
           !strokes.isEmpty,
           let saved = loadNativeDrawing(for: sheetId),
           saved.strokes.count == strokes.count {
            for pk in saved.strokes {
                maxY = max(maxY, Double(pk.renderBounds.maxY))
            }
            updateContentSizeIfNeeded(maxWorldY: maxY)
            var nextTracked: [TrackedStroke] = []
            nextTracked.reserveCapacity(strokes.count)
            for (stroke, pk) in zip(strokes, saved.strokes) {
                nextTracked.append(TrackedStroke(
                    id: stroke.id,
                    order: stroke.order,
                    ink: stroke.ink,
                    fingerprint: PKStrokeFingerprint(stroke: pk)
                ))
            }
            isApplyingRemoteDrawing = true
            canvasView.drawing = saved
            trackedStrokes = nextTracked
            isApplyingRemoteDrawing = false
            return
        }

        var pkStrokes: [PKStroke] = []
        var nextTracked: [TrackedStroke] = []
        pkStrokes.reserveCapacity(strokes.count)
        nextTracked.reserveCapacity(strokes.count)

        for stroke in strokes {
            if let pk = StrokeMapper.pkStroke(from: stroke, palette: palette) {
                pkStrokes.append(pk)
                nextTracked.append(TrackedStroke(
                    id: stroke.id,
                    order: stroke.order,
                    ink: stroke.ink,
                    fingerprint: PKStrokeFingerprint(stroke: pk)
                ))
            }
        }

        updateContentSizeIfNeeded(maxWorldY: maxY)

        isApplyingRemoteDrawing = true
        canvasView.drawing = PKDrawing(strokes: pkStrokes)
        trackedStrokes = nextTracked
        isApplyingRemoteDrawing = false
    }

    private func applyCamera(_ camera: NotebookCamera, animated: Bool) {
        updateContentSizeIfNeeded(maxWorldY: camera.panY + Double(bounds.height) / camera.zoom)
        let targetZoom = CGFloat(camera.zoom)
        let offset = NotebookCoordinateSpace.contentOffset(for: camera)
        let targetOffset = CGPoint(x: offset.x, y: offset.y)

        isApplyingProgrammaticCamera = true
        let apply = {
            if abs(self.canvasView.zoomScale - targetZoom) > 0.0005 {
                self.canvasView.zoomScale = targetZoom
            }
            self.canvasView.contentSize = CGSize(
                width: self.unscaledWidth * Double(targetZoom),
                height: self.unscaledHeight * Double(targetZoom)
            )
            self.canvasView.contentOffset = targetOffset
            self.syncVisualLayersFromScrollView()
        }
        if animated {
            UIView.animate(withDuration: 0.22, delay: 0, options: [.curveEaseOut, .beginFromCurrentState], animations: apply) { _ in
                self.isApplyingProgrammaticCamera = false
                self.lastReportedCamera = camera
            }
        } else {
            apply()
            isApplyingProgrammaticCamera = false
            lastReportedCamera = camera
        }
    }

    private func currentCamera() -> NotebookCamera {
        NotebookCoordinateSpace.camera(
            fromContentOffsetX: Double(canvasView.contentOffset.x),
            offsetY: Double(canvasView.contentOffset.y),
            zoomScale: Double(canvasView.zoomScale)
        )
    }

    private func syncVisualLayersFromScrollView() {
        let cam = currentCamera()
        paperView.update(
            panX: cam.panX,
            panY: cam.panY,
            zoom: cam.zoom,
            palette: palette,
            isPlacingPortal: activeTool == .portal
        )
        portalsView.updateCamera(panX: cam.panX, panY: cam.panY, zoom: cam.zoom)
    }

    private func reportCameraIfNeeded() {
        guard !isApplyingProgrammaticCamera, let sheetId = activeSheetId else { return }
        let cam = currentCamera()
        if let prev = lastReportedCamera,
           abs(prev.panX - cam.panX) < 0.5,
           abs(prev.panY - cam.panY) < 0.5,
           abs(prev.zoom - cam.zoom) < 0.002 {
            return
        }
        lastReportedCamera = cam
        delegate?.pencilHost(self, didChangeCamera: sheetId, camera: cam)
    }

    // MARK: - PKToolPickerObserver

    func toolPickerSelectedToolDidChange(_ toolPicker: PKToolPicker) {
        canvasView.tool = toolPicker.selectedTool
        if activeTool == .portal, let sheetId = activeSheetId {
            activeTool = .pen
            applyToolAndPolicy(overrideCanvasTool: false)
            delegate?.pencilHost(self, didSwitchTool: sheetId, tool: .pen)
        }
    }

    func toolPickerIsRulerActiveDidChange(_ toolPicker: PKToolPicker) {
        canvasView.isRulerActive = toolPicker.isRulerActive
    }

    // MARK: - PKCanvasViewDelegate

    func canvasViewDidBeginUsingTool(_ canvasView: PKCanvasView) {
        guard let sheetId = activeSheetId else { return }
        if !canvasView.isFirstResponder && shouldDisplayToolPicker {
            canvasView.becomeFirstResponder()
        }
        delegate?.pencilHost(self, didEngage: sheetId)
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        guard !isApplyingRemoteDrawing, let sheetId = activeSheetId else { return }
        persistNativeDrawing(canvasView.drawing, for: sheetId)

        let currentStrokes = canvasView.drawing.strokes
        let newFingerprints = currentStrokes.map { PKStrokeFingerprint(stroke: $0) }
        let oldFingerprints = trackedStrokes.map(\.fingerprint)
        let diff = StrokeDiffer.diff(old: oldFingerprints, new: newFingerprints)

        guard !diff.addedIndices.isEmpty || !diff.removedIndices.isEmpty else { return }

        let removedIds = diff.removedIndices.map { trackedStrokes[$0].id }
        var matchedByNewIndex: [Int: TrackedStroke] = [:]
        for pair in diff.matchedPairs {
            matchedByNewIndex[pair.newIndex] = trackedStrokes[pair.oldIndex]
        }

        var nextOrder = (trackedStrokes.map(\.order).max() ?? 0)
        var addedPayloads: [OutgoingStrokeAdd] = []
        var nextTracked: [TrackedStroke] = []
        nextTracked.reserveCapacity(currentStrokes.count)
        var maxY = 0.0

        for (newIdx, pkStroke) in currentStrokes.enumerated() {
            if let existing = matchedByNewIndex[newIdx] {
                nextTracked.append(existing)
            } else {
                let id = "pk-\(UUID().uuidString.prefix(12).lowercased())"
                nextOrder += 1
                let outgoing = StrokeMapper.outgoingStroke(
                    from: pkStroke,
                    id: id,
                    activeTool: activeTool,
                    palette: palette
                )
                for pt in outgoing.points where pt.count >= 2 {
                    if pt[1] > maxY { maxY = pt[1] }
                }
                addedPayloads.append(outgoing)
                nextTracked.append(TrackedStroke(
                    id: id,
                    order: nextOrder,
                    ink: outgoing.ink,
                    fingerprint: newFingerprints[newIdx]
                ))
            }
        }

        trackedStrokes = nextTracked
        if maxY > 0 {
            updateContentSizeIfNeeded(maxWorldY: maxY)
        }
        delegate?.pencilHost(self, didChangeStrokes: sheetId, add: addedPayloads, remove: removedIds)
    }

    // MARK: - UIScrollViewDelegate

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        guard let sheetId = activeSheetId else { return }
        delegate?.pencilHost(self, didEngage: sheetId)
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if scrollView.contentOffset.y < 0 {
            scrollView.contentOffset.y = 0
        }
        syncVisualLayersFromScrollView()
        let cam = currentCamera()
        updateContentSizeIfNeeded(maxWorldY: cam.panY + Double(bounds.height) / cam.zoom)
        reportCameraIfNeeded()
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        syncVisualLayersFromScrollView()
        reportCameraIfNeeded()
    }
}
