import PencilKit
import UIKit

protocol NativePencilHostDelegate: AnyObject {
    func pencilHost(_ host: NativePencilHostView, didChangeStrokes sheetId: String, add: [OutgoingStrokeAdd], remove: [String])
    func pencilHost(_ host: NativePencilHostView, didChangeCamera sheetId: String, camera: NotebookCamera)
    func pencilHost(_ host: NativePencilHostView, didPlacePortal sheetId: String, y: Double)
    func pencilHost(_ host: NativePencilHostView, didFollowPortal sheetId: String, id: String)
    func pencilHost(_ host: NativePencilHostView, didRemovePortal sheetId: String, id: String)
    func pencilHost(_ host: NativePencilHostView, didSwitchTool sheetId: String, tool: ListikTool)
    func pencilHost(_ host: NativePencilHostView, didRequestUndoRedo sheetId: String, redo: Bool)
    func pencilHost(_ host: NativePencilHostView, didEngage sheetId: String)
}

/// Three-layer native notebook surface embedded directly over the PWA's `.notebook-scroll` slot:
/// 1. `NotebookPaperView` (bottom): crisp 120 Hz dot grid, margin band, right column guide.
/// 2. `PKCanvasView` (middle): native Apple Pencil drawing with Apple's floating `PKToolPicker`,
///    native 1-finger scroll + 2-finger pinch-zoom (20%..100%) on iPad, vector/bitmap eraser, lasso, ruler.
/// 3. `PortalsOverlayView` (top): synchronized margin portals with pass-through hit testing.
final class NativePencilHostView: UIView, PKCanvasViewDelegate, PKToolPickerObserver, UIGestureRecognizerDelegate {
    weak var delegate: NativePencilHostDelegate?

    private struct TrackedStroke: Codable {
        let id: String
        let order: Int
        let ink: ListikInk
        let fingerprint: PKStrokeFingerprint
    }

    private static let toolPreferencesKey = "dev.listik.pencilkit.toolPreferences.v1"
    private static let toolPickerAutosaveName = "dev.listik.pencilkit.toolpicker"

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
    private var isToolPickerAttached: Bool = false
    private var pickerFocusGeneration: Int = 0
    private var hasInitializedTool: Bool = false
    private var isApplyingProgrammaticTool: Bool = false
    private var toolPreferences: PencilToolPreferences
    private var trackedStrokes: [TrackedStroke] = []
    private var unscaledWidth: Double = NotebookConstants.defaultUnscaledWidth
    private var unscaledHeight: Double = NotebookConstants.defaultUnscaledHeight
    private var isApplyingRemoteDrawing = false
    private var isApplyingProgrammaticCamera = false
    private var cameraAnimationGeneration = 0
    private var lastReportedCamera: NotebookCamera?
    private var allowFingerDrawing: Bool

    override init(frame: CGRect) {
        #if targetEnvironment(simulator)
        self.allowFingerDrawing = true
        #else
        self.allowFingerDrawing = UIDevice.current.userInterfaceIdiom != .pad
        #endif
        self.toolPreferences = Self.loadToolPreferences()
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
        isUserInteractionEnabled = false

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
        toolPicker.stateAutosaveName = Self.toolPickerAutosaveName

        applyDrawingPolicy()

        // Standard iPadOS/Procreate tap gestures: 2-finger tap = Undo, 3-finger tap = Redo.
        let undoTap = UITapGestureRecognizer(target: self, action: #selector(handleUndoTap(_:)))
        undoTap.numberOfTouchesRequired = 2
        undoTap.numberOfTapsRequired = 1
        undoTap.cancelsTouchesInView = false
        undoTap.delaysTouchesBegan = false
        undoTap.delegate = self
        canvasView.addGestureRecognizer(undoTap)

        let redoTap = UITapGestureRecognizer(target: self, action: #selector(handleRedoTap(_:)))
        redoTap.numberOfTouchesRequired = 3
        redoTap.numberOfTapsRequired = 1
        redoTap.cancelsTouchesInView = false
        redoTap.delaysTouchesBegan = false
        redoTap.delegate = self
        canvasView.addGestureRecognizer(redoTap)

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

    // MARK: - UIGestureRecognizerDelegate

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        true
    }

    @objc private func handleUndoTap(_ recognizer: UITapGestureRecognizer) {
        guard recognizer.state == .ended,
              let sheetId = activeSheetId,
              !readOnly,
              activeTool != .portal,
              !canvasView.isDragging,
              !canvasView.isZooming else { return }
        if canvasView.undoManager?.canUndo == true {
            canvasView.undoManager?.undo()
        } else {
            delegate?.pencilHost(self, didRequestUndoRedo: sheetId, redo: false)
        }
    }

    @objc private func handleRedoTap(_ recognizer: UITapGestureRecognizer) {
        guard recognizer.state == .ended,
              let sheetId = activeSheetId,
              !readOnly,
              activeTool != .portal,
              !canvasView.isDragging,
              !canvasView.isZooming else { return }
        if canvasView.undoManager?.canRedo == true {
            canvasView.undoManager?.redo()
        } else {
            delegate?.pencilHost(self, didRequestUndoRedo: sheetId, redo: true)
        }
    }

    private func applyDrawingPolicy() {
        if allowFingerDrawing {
            canvasView.drawingPolicy = .anyInput
            canvasView.panGestureRecognizer.minimumNumberOfTouches = 2
        } else {
            canvasView.drawingPolicy = .pencilOnly
            // Apple Pencil draws; 1 finger scrolls and 2 fingers pinch-zoom natively.
            canvasView.panGestureRecognizer.minimumNumberOfTouches = 1
        }
    }

    private static func loadToolPreferences() -> PencilToolPreferences {
        guard let data = UserDefaults.standard.data(forKey: toolPreferencesKey),
              let prefs = try? JSONDecoder().decode(PencilToolPreferences.self, from: data) else {
            return PencilToolPreferences()
        }
        return prefs
    }

    private func saveToolPreferences() {
        guard let data = try? JSONEncoder().encode(toolPreferences) else { return }
        UserDefaults.standard.set(data, forKey: Self.toolPreferencesKey)
    }

    private func recordSelectedTool(_ tool: PKTool) {
        if let inking = tool as? PKInkingTool {
            let lightColor = StrokeMapper.rgba(from: inking.color, dark: false)
            toolPreferences.recordInking(
                inkTypeRawValue: inking.inkType.rawValue,
                width: Double(inking.width),
                lightCanonicalColor: lightColor
            )
            saveToolPreferences()
        } else if let eraser = tool as? PKEraserTool {
            toolPreferences.recordEraser(isVector: eraser.eraserType == .vector)
            saveToolPreferences()
        } else if tool is PKLassoTool {
            toolPreferences.recordLasso()
            saveToolPreferences()
        }
    }

    private func applyInterfaceStyleToWindows(_ style: UIUserInterfaceStyle) {
        if let windows = window?.windowScene?.windows {
            for win in windows {
                win.overrideUserInterfaceStyle = style
            }
        } else if let win = window {
            win.overrideUserInterfaceStyle = style
        }
    }

    private func applyToolAndPolicy(overrideCanvasTool: Bool) {
        if overrideCanvasTool && activeTool != .portal {
            let pkTool = StrokeMapper.pkTool(for: activeTool, palette: palette, preferences: toolPreferences)
            let prevProgrammatic = isApplyingProgrammaticTool
            isApplyingProgrammaticTool = true
            canvasView.tool = pkTool
            toolPicker.selectedTool = pkTool
            isApplyingProgrammaticTool = prevProgrammatic
        } else if !hasInitializedTool {
            hasInitializedTool = true
            let initialTool = StrokeMapper.restoredTool(from: toolPreferences, palette: palette)
                ?? StrokeMapper.pkTool(for: .pen, palette: palette, preferences: toolPreferences)
            let prevProgrammatic = isApplyingProgrammaticTool
            isApplyingProgrammaticTool = true
            canvasView.tool = initialTool
            toolPicker.selectedTool = initialTool
            isApplyingProgrammaticTool = prevProgrammatic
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
        pickerFocusGeneration += 1
        let generation = pickerFocusGeneration

        if shouldDisplayToolPicker {
            if !isToolPickerAttached {
                toolPicker.addObserver(canvasView)
                toolPicker.addObserver(self)
                isToolPickerAttached = true
            }
            let style: UIUserInterfaceStyle = palette.dark ? .dark : .light
            toolPicker.overrideUserInterfaceStyle = style
            toolPicker.colorUserInterfaceStyle = style
            applyInterfaceStyleToWindows(style)
            toolPicker.setVisible(true, forFirstResponder: canvasView)
            if focusIfVisible {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
                    guard let self,
                          self.pickerFocusGeneration == generation,
                          self.shouldDisplayToolPicker else { return }
                    let currentStyle: UIUserInterfaceStyle = self.palette.dark ? .dark : .light
                    self.toolPicker.overrideUserInterfaceStyle = currentStyle
                    self.toolPicker.colorUserInterfaceStyle = currentStyle
                    self.applyInterfaceStyleToWindows(currentStyle)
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
            if isToolPickerAttached {
                toolPicker.removeObserver(canvasView)
                toolPicker.removeObserver(self)
                isToolPickerAttached = false
            }
        }
    }

    private func applyVisibility() {
        let shouldShow = activeSheetId != nil && !obscured && frame.width > 1 && frame.height > 1
        let wasHidden = isHidden
        isHidden = !shouldShow
        isUserInteractionEnabled = shouldShow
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
        let prevProgrammatic = isApplyingProgrammaticCamera
        isApplyingProgrammaticCamera = true
        canvasView.contentSize = CGSize(width: unscaledWidth * z, height: unscaledHeight * z)
        if abs(canvasView.contentOffset.x - savedOffset.x) > 0.5 || abs(canvasView.contentOffset.y - savedOffset.y) > 0.5 {
            canvasView.contentOffset = savedOffset
        }
        isApplyingProgrammaticCamera = prevProgrammatic
    }

    private func expandContentSizeForViewportIfIdle() {
        guard !canvasView.isDragging, !canvasView.isDecelerating, !canvasView.isZooming else { return }
        let cam = currentCamera()
        let viewportWorldHeight = Double(bounds.height) / cam.zoom
        updateContentSizeIfNeeded(maxWorldY: cam.panY + viewportWorldHeight * 3.0)
    }

    // MARK: - Native PKDrawing Local Persistence (+ ID sidecar manifest)

    private func drawingsDirectory() -> URL? {
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            return nil
        }
        let dir = docs.appendingPathComponent("PencilKitDrawings", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func safeSheetName(_ sheetId: String) -> String {
        sheetId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "sheet"
    }

    private func drawingFileURL(for sheetId: String) -> URL? {
        drawingsDirectory()?.appendingPathComponent("\(safeSheetName(sheetId)).pkdrawing")
    }

    private func manifestFileURL(for sheetId: String) -> URL? {
        drawingsDirectory()?.appendingPathComponent("\(safeSheetName(sheetId)).pkmanifest.json")
    }

    private func loadNativeDrawingWithManifest(for sheetId: String) -> (drawing: PKDrawing, manifest: [TrackedStroke])? {
        guard let url = drawingFileURL(for: sheetId),
              let data = try? Data(contentsOf: url),
              let drawing = try? PKDrawing(data: data) else {
            return nil
        }
        if let manifestURL = manifestFileURL(for: sheetId),
           let manifestData = try? Data(contentsOf: manifestURL),
           let manifest = try? JSONDecoder().decode([TrackedStroke].self, from: manifestData),
           manifest.count == drawing.strokes.count {
            return (drawing, manifest)
        }
        return (drawing, [])
    }

    private func persistNativeDrawing(_ drawing: PKDrawing, tracked: [TrackedStroke], for sheetId: String) {
        guard let drawingURL = drawingFileURL(for: sheetId),
              let manifestURL = manifestFileURL(for: sheetId) else { return }
        let drawingData = drawing.dataRepresentation()
        let manifestData = try? JSONEncoder().encode(tracked)
        saveQueue.async {
            try? drawingData.write(to: drawingURL, options: .atomic)
            if let manifestData {
                try? manifestData.write(to: manifestURL, options: .atomic)
            }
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

            isApplyingProgrammaticCamera = true
            frame = CGRect(
                x: payload.rect.x,
                y: payload.rect.y,
                width: max(0, payload.rect.width),
                height: max(0, payload.rect.height)
            )
            applyTheme(payload.palette)
            applyStrokes(payload.strokes, sheetId: payload.sheetId, loadFromDisk: true)
            portalsView.setPortals(payload.portals)
            applyToolAndPolicy(overrideCanvasTool: false)
            let initialCamera = NotebookCamera(panX: payload.panX, panY: payload.panY, zoom: payload.zoom)
            applyCamera(initialCamera, animated: false)
            isApplyingProgrammaticCamera = false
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
            applyStrokes(payload.strokes, sheetId: payload.sheetId, loadFromDisk: false)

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

        case .appTheme:
            break

        case .unmount(let payload):
            guard payload.sheetId == activeSheetId else { return }
            reset()
        }
    }

    func reset() {
        activeSheetId = nil
        trackedStrokes = []
        pickerFocusGeneration += 1
        toolPicker.setVisible(false, forFirstResponder: canvasView)
        if canvasView.isFirstResponder {
            canvasView.resignFirstResponder()
        }
        if isToolPickerAttached {
            toolPicker.removeObserver(canvasView)
            toolPicker.removeObserver(self)
            isToolPickerAttached = false
        }
        isApplyingRemoteDrawing = true
        canvasView.drawing = PKDrawing()
        isApplyingRemoteDrawing = false
        isHidden = true
        isUserInteractionEnabled = false
    }

    private func applyTheme(_ nextPalette: BridgePalette) {
        palette = nextPalette
        let style: UIUserInterfaceStyle = nextPalette.dark ? .dark : .light
        overrideUserInterfaceStyle = style
        canvasView.overrideUserInterfaceStyle = style
        toolPicker.overrideUserInterfaceStyle = style
        toolPicker.colorUserInterfaceStyle = style
        applyInterfaceStyleToWindows(style)

        // PencilKit stores colors in light-mode canonical space and auto-inverts .black -> white in dark mode.
        let prevProgrammatic = isApplyingProgrammaticTool
        isApplyingProgrammaticTool = true
        if let inking = toolPicker.selectedTool as? PKInkingTool,
           StrokeMapper.isMonochromeColor(inking.color, dark: false) {
            let adapted = PKInkingTool(inking.inkType, color: .black, width: inking.width)
            toolPicker.selectedTool = adapted
            if activeTool != .portal && activeTool != .eraser {
                canvasView.tool = adapted
            }
        } else if let inking = canvasView.tool as? PKInkingTool,
                  StrokeMapper.isMonochromeColor(inking.color, dark: false) {
            canvasView.tool = PKInkingTool(inking.inkType, color: .black, width: inking.width)
        }
        isApplyingProgrammaticTool = prevProgrammatic

        canvasView.setNeedsDisplay()
        portalsView.updatePalette(nextPalette)
        syncVisualLayersFromScrollView()
    }

    /// Incrementally merges incoming Listik strokes with local native `PKStroke`s by `id`
    /// so custom Apple Pencil textures (fountain pen, watercolor, pencil, crayon, colors)
    /// are preserved across remote sync updates from other platforms.
    private func applyStrokes(_ strokes: [BridgeStroke], sheetId: String, loadFromDisk: Bool) {
        var nativeById: [String: PKStroke] = [:]

        if loadFromDisk, let saved = loadNativeDrawingWithManifest(for: sheetId) {
            if saved.manifest.count == saved.drawing.strokes.count && !saved.manifest.isEmpty {
                for (meta, pk) in zip(saved.manifest, saved.drawing.strokes) {
                    nativeById[meta.id] = pk
                }
            } else if saved.drawing.strokes.count == strokes.count {
                // Legacy migration before manifest existed: match by position once.
                for (stroke, pk) in zip(strokes, saved.drawing.strokes) {
                    nativeById[stroke.id] = pk
                }
            }
        } else if canvasView.drawing.strokes.count == trackedStrokes.count {
            for (meta, pk) in zip(trackedStrokes, canvasView.drawing.strokes) {
                nativeById[meta.id] = pk
            }
        }

        var maxY = 0.0
        var mergedStrokes: [PKStroke] = []
        var nextTracked: [TrackedStroke] = []
        mergedStrokes.reserveCapacity(strokes.count)
        nextTracked.reserveCapacity(strokes.count)

        for stroke in strokes {
            for pt in stroke.points where pt.count >= 2 {
                if pt[1] > maxY { maxY = pt[1] }
            }
            if let existing = nativeById[stroke.id] {
                maxY = max(maxY, Double(existing.renderBounds.maxY))
                mergedStrokes.append(existing)
                nextTracked.append(TrackedStroke(
                    id: stroke.id,
                    order: stroke.order,
                    ink: stroke.ink,
                    fingerprint: PKStrokeFingerprint(stroke: existing)
                ))
            } else if let pk = StrokeMapper.pkStroke(from: stroke, palette: palette) {
                maxY = max(maxY, Double(pk.renderBounds.maxY))
                mergedStrokes.append(pk)
                nextTracked.append(TrackedStroke(
                    id: stroke.id,
                    order: stroke.order,
                    ink: stroke.ink,
                    fingerprint: PKStrokeFingerprint(stroke: pk)
                ))
            }
        }

        updateContentSizeIfNeeded(maxWorldY: maxY)

        let nextDrawing = PKDrawing(strokes: mergedStrokes)
        isApplyingRemoteDrawing = true
        canvasView.drawing = nextDrawing
        trackedStrokes = nextTracked
        isApplyingRemoteDrawing = false
        persistNativeDrawing(nextDrawing, tracked: nextTracked, for: sheetId)
    }

    private func applyCamera(_ camera: NotebookCamera, animated: Bool) {
        if animated && (canvasView.isDragging || canvasView.isZooming) {
            return
        }
        let viewportWorldHeight = Double(bounds.height) / camera.zoom
        updateContentSizeIfNeeded(maxWorldY: camera.panY + viewportWorldHeight * 3.0)
        let targetZoom = CGFloat(camera.zoom)
        let offset = NotebookCoordinateSpace.contentOffset(for: camera)
        let targetOffset = CGPoint(x: offset.x, y: offset.y)

        cameraAnimationGeneration += 1
        let generation = cameraAnimationGeneration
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
                guard self.cameraAnimationGeneration == generation else { return }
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
        if !isApplyingProgrammaticTool {
            recordSelectedTool(toolPicker.selectedTool)
        }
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

        let currentStrokes = canvasView.drawing.strokes
        let newFingerprints = currentStrokes.map { PKStrokeFingerprint(stroke: $0) }
        let oldFingerprints = trackedStrokes.map(\.fingerprint)
        let diff = StrokeDiffer.diff(old: oldFingerprints, new: newFingerprints)

        guard !diff.addedIndices.isEmpty || !diff.removedIndices.isEmpty else {
            persistNativeDrawing(canvasView.drawing, tracked: trackedStrokes, for: sheetId)
            return
        }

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
        persistNativeDrawing(canvasView.drawing, tracked: nextTracked, for: sheetId)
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
        syncVisualLayersFromScrollView()
        expandContentSizeForViewportIfIdle()
        reportCameraIfNeeded()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate {
            expandContentSizeForViewportIfIdle()
            reportCameraIfNeeded()
        }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        expandContentSizeForViewportIfIdle()
        reportCameraIfNeeded()
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        syncVisualLayersFromScrollView()
        reportCameraIfNeeded()
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
        expandContentSizeForViewportIfIdle()
        reportCameraIfNeeded()
    }
}
