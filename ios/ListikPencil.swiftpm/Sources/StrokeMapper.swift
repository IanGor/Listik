import PencilKit
import UIKit

extension UIColor {
    static func fromCSS(_ css: String, fallback: UIColor) -> UIColor {
        guard let rgba = RGBAColor.parse(css: css) else { return fallback }
        return UIColor(red: rgba.r, green: rgba.g, blue: rgba.b, alpha: rgba.a)
    }
}

/// Stable structural fingerprint for matching unchanged PKStroke structs across
/// `canvasViewDrawingDidChange` callbacks without requiring PKStroke: Equatable.
struct PKStrokeFingerprint: Codable, Hashable {
    let creationTimeMs: Int64
    let pointCount: Int
    let inkKind: Int
    let firstX: Int
    let firstY: Int
    let lastX: Int
    let lastY: Int
    let boundsX: Int
    let boundsY: Int
    let boundsW: Int
    let boundsH: Int

    init(stroke: PKStroke) {
        self.creationTimeMs = Int64((stroke.path.creationDate.timeIntervalSinceReferenceDate * 1000.0).rounded())
        self.pointCount = stroke.path.count
        self.inkKind = stroke.ink.inkType.rawValue.hashValue
        if let first = stroke.path.first {
            self.firstX = Int((first.location.x * 10.0).rounded())
            self.firstY = Int((first.location.y * 10.0).rounded())
        } else {
            self.firstX = 0
            self.firstY = 0
        }
        if let last = stroke.path.last {
            self.lastX = Int((last.location.x * 10.0).rounded())
            self.lastY = Int((last.location.y * 10.0).rounded())
        } else {
            self.lastX = 0
            self.lastY = 0
        }
        let rb = stroke.renderBounds
        self.boundsX = Int((rb.origin.x * 10.0).rounded())
        self.boundsY = Int((rb.origin.y * 10.0).rounded())
        self.boundsW = Int((rb.size.width * 10.0).rounded())
        self.boundsH = Int((rb.size.height * 10.0).rounded())
    }
}

enum StrokeMapper {
    static func color(for ink: ListikInk, palette: BridgePalette) -> UIColor {
        switch ink {
        case .pen:
            // PencilKit stores colors in light-mode canonical space and auto-inverts
            // black -> white when overrideUserInterfaceStyle / colorUserInterfaceStyle is .dark.
            // Passing UIColor.label causes double-inversion (invisible black-on-dark!).
            return .black
        case .yellow:
            return UIColor.fromCSS(palette.yellow, fallback: UIColor.systemYellow.withAlphaComponent(0.45))
        case .red:
            return UIColor.fromCSS(palette.red, fallback: UIColor.systemRed.withAlphaComponent(0.4))
        case .green:
            return UIColor.fromCSS(palette.green, fallback: UIColor.systemGreen.withAlphaComponent(0.42))
        }
    }

    static func rgba(from color: UIColor, dark: Bool) -> RGBAColor {
        let traits = UITraitCollection(userInterfaceStyle: dark ? .dark : .light)
        let resolved = color.resolvedColor(with: traits)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        if resolved.getRed(&r, green: &g, blue: &b, alpha: &a) {
            return RGBAColor(r: Double(r), g: Double(g), b: Double(b), a: Double(a))
        }
        var white: CGFloat = 0
        if resolved.getWhite(&white, alpha: &a) {
            return RGBAColor(r: Double(white), g: Double(white), b: Double(white), a: Double(a))
        }
        return dark ? RGBAColor(r: 1, g: 1, b: 1, a: 1) : RGBAColor(r: 0, g: 0, b: 0, a: 1)
    }

    static func isMonochromeColor(_ color: UIColor, dark: Bool) -> Bool {
        rgba(from: color, dark: dark).isMonochrome
    }

    static func inkType(from rawValue: String) -> PKInk.InkType? {
        switch rawValue {
        case PKInk.InkType.pen.rawValue:
            return .pen
        case PKInk.InkType.pencil.rawValue:
            return .pencil
        case PKInk.InkType.marker.rawValue:
            return .marker
        case PKInk.InkType.monoline.rawValue:
            return .monoline
        case PKInk.InkType.fountainPen.rawValue:
            return .fountainPen
        case PKInk.InkType.watercolor.rawValue:
            return .watercolor
        case PKInk.InkType.crayon.rawValue:
            return .crayon
        default:
            guard !rawValue.isEmpty else { return nil }
            return PKInk.InkType(rawValue: rawValue)
        }
    }

    static func pkTool(for tool: ListikTool, palette: BridgePalette, preferences: PencilToolPreferences? = nil) -> PKTool {
        let penWidth = preferences?.width(forInkType: PKInk.InkType.pen.rawValue, defaultWidth: NotebookConstants.penRadius * 2.0)
            ?? (NotebookConstants.penRadius * 2.0)
        let markerWidth = preferences?.width(forInkType: PKInk.InkType.marker.rawValue, defaultWidth: NotebookConstants.markerRadius * 2.0)
            ?? (NotebookConstants.markerRadius * 2.0)
        switch tool {
        case .pen:
            return PKInkingTool(.pen, color: .black, width: penWidth)
        case .yellow:
            return PKInkingTool(.marker, color: color(for: .yellow, palette: palette), width: markerWidth)
        case .red:
            return PKInkingTool(.marker, color: color(for: .red, palette: palette), width: markerWidth)
        case .green:
            return PKInkingTool(.marker, color: color(for: .green, palette: palette), width: markerWidth)
        case .eraser:
            return PKEraserTool(.vector)
        case .portal:
            return PKInkingTool(.pen, color: .black, width: penWidth)
        }
    }

    static func restoredTool(from preferences: PencilToolPreferences, palette: BridgePalette) -> PKTool? {
        switch preferences.activeKind {
        case .vectorEraser:
            return PKEraserTool(.vector)
        case .bitmapEraser:
            return PKEraserTool(.bitmap)
        case .lasso:
            return PKLassoTool()
        case .inking:
            guard let active = preferences.activeInking,
                  let inkType = inkType(from: active.inkTypeRawValue) else {
                return nil
            }
            let width = preferences.width(forInkType: active.inkTypeRawValue, defaultWidth: active.width)
            let uiColor: UIColor
            if let rgba = active.color ?? preferences.color(forInkType: active.inkTypeRawValue) {
                uiColor = UIColor(red: rgba.r, green: rgba.g, blue: rgba.b, alpha: rgba.a)
            } else {
                uiColor = .black
            }
            return PKInkingTool(inkType, color: uiColor, width: width)
        }
    }

    static func pkStroke(from stroke: BridgeStroke, palette: BridgePalette, originX: Double = NotebookConstants.worldOriginX) -> PKStroke? {
        guard !stroke.points.isEmpty else { return nil }
        let inkType: PKInk.InkType = stroke.ink == .pen ? .pen : .marker
        let strokeColor: UIColor
        if let custom = stroke.color, !custom.isEmpty {
            strokeColor = UIColor.fromCSS(custom, fallback: color(for: stroke.ink, palette: palette))
        } else {
            strokeColor = color(for: stroke.ink, palette: palette)
        }
        let pkInk = PKInk(inkType, color: strokeColor)

        var controlPoints: [PKStrokePoint] = []
        controlPoints.reserveCapacity(stroke.points.count)
        for (idx, pt) in stroke.points.enumerated() where pt.count >= 3 {
            let x = NotebookCoordinateSpace.worldToCanvasX(pt[0], originX: originX)
            let y = max(0.0, pt[1])
            let diameter = max(1.0, pt[2] * 2.0)
            let point = PKStrokePoint(
                location: CGPoint(x: x, y: y),
                timeOffset: TimeInterval(idx) * 0.008,
                size: CGSize(width: diameter, height: diameter),
                opacity: 1.0,
                force: 1.0,
                azimuth: 0.0,
                altitude: .pi / 2.0
            )
            controlPoints.append(point)
        }
        guard !controlPoints.isEmpty else { return nil }

        // Ensure deterministic unique creationDate per stroke order so fingerprints never collide.
        let creationDate = Date(timeIntervalSinceReferenceDate: 700_000_000.0 + Double(stroke.order) * 0.001)
        let path = PKStrokePath(controlPoints: controlPoints, creationDate: creationDate)
        return PKStroke(ink: pkInk, path: path)
    }

    static func outgoingStroke(
        from pkStroke: PKStroke,
        id: String,
        activeTool: ListikTool,
        palette: BridgePalette,
        originX: Double = NotebookConstants.worldOriginX
    ) -> OutgoingStrokeAdd {
        let ink = inferInk(from: pkStroke, activeTool: activeTool, palette: palette)
        let step: CGFloat = ink == .pen ? 2.0 : 4.0
        var points: [[Double]] = []

        for pt in pkStroke.path.interpolatedPoints(by: .distance(step)) {
            let worldX = round2(NotebookCoordinateSpace.canvasToWorldX(Double(pt.location.x), originX: originX))
            let worldY = round2(max(0.0, Double(pt.location.y)))
            let rawRadius = Double(max(pt.size.width, pt.size.height)) * 0.5
            let radius: Double
            if ink == .pen {
                let clamped = min(32.0, max(0.65, rawRadius))
                radius = round2(clamped)
            } else {
                let clamped = min(40.0, max(4.0, rawRadius))
                radius = round2(clamped)
            }
            points.append([worldX, worldY, radius])
        }

        // Preserve very short tap dots that interpolatedPoints might reduce to empty.
        if points.isEmpty, let first = pkStroke.path.first {
            let worldX = round2(NotebookCoordinateSpace.canvasToWorldX(Double(first.location.x), originX: originX))
            let worldY = round2(max(0.0, Double(first.location.y)))
            let rawRadius = Double(max(first.size.width, first.size.height)) * 0.5
            let radius = ink == .pen
                ? round2(min(32.0, max(0.65, rawRadius)))
                : round2(min(40.0, max(4.0, rawRadius)))
            points.append([worldX, worldY, radius])
        }

        // Keep default monochrome pen theme-adaptive across platforms (color = nil).
        // Resolve in light-mode canonical space because PencilKit stores stroke colors in light space.
        var colorRGBA = rgba(from: pkStroke.ink.color, dark: false)
        if ink != .pen && colorRGBA.a > 0.65 {
            colorRGBA.a = 0.45
        }
        let customColor: String? = (ink == .pen && colorRGBA.isMonochrome) ? nil : colorRGBA.cssString

        return OutgoingStrokeAdd(id: id, ink: ink, points: points, color: customColor)
    }

    private static func inferInk(from pkStroke: PKStroke, activeTool: ListikTool, palette: BridgePalette) -> ListikInk {
        if pkStroke.ink.inkType != .marker {
            return .pen
        }
        let strokeRGBA = rgba(from: pkStroke.ink.color, dark: palette.dark)
        let candidates: [ListikInk] = [.yellow, .red, .green]
        var best: ListikInk = .yellow
        var bestDist = Double.greatestFiniteMagnitude
        for candidate in candidates {
            let cRGBA = rgba(from: color(for: candidate, palette: palette), dark: palette.dark)
            let dist = (strokeRGBA.r - cRGBA.r) * (strokeRGBA.r - cRGBA.r)
                + (strokeRGBA.g - cRGBA.g) * (strokeRGBA.g - cRGBA.g)
                + (strokeRGBA.b - cRGBA.b) * (strokeRGBA.b - cRGBA.b)
            if dist < bestDist {
                bestDist = dist
                best = candidate
            }
        }
        return best
    }

    private static func round2(_ value: Double) -> Double {
        (value * 100.0).rounded() / 100.0
    }
}
