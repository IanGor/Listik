import UIKit

/// Renders Listik's notebook paper background, dot grid (28 pt), left margin band (0..112 pt),
/// and right writing column guide (812 pt) synchronously at 120 Hz behind the transparent PKCanvasView.
final class NotebookPaperView: UIView {
    private var panX: CGFloat = 0
    private var panY: CGFloat = 0
    private var zoom: CGFloat = 1
    private var palette: BridgePalette = .lightFallback
    private var isPlacingPortal: Bool = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        contentMode = .redraw
        isOpaque = true
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func update(panX: Double, panY: Double, zoom: Double, palette: BridgePalette, isPlacingPortal: Bool) {
        let nextPanX = CGFloat(panX)
        let nextPanY = CGFloat(max(0.0, panY))
        let nextZoom = CGFloat(NotebookCoordinateSpace.clampZoom(zoom))
        let changed = self.panX != nextPanX
            || self.panY != nextPanY
            || self.zoom != nextZoom
            || self.palette != palette
            || self.isPlacingPortal != isPlacingPortal
        guard changed else { return }
        self.panX = nextPanX
        self.panY = nextPanY
        self.zoom = nextZoom
        self.palette = palette
        self.isPlacingPortal = isPlacingPortal
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }

        // 1. Paper canvas background
        let canvasColor = UIColor.fromCSS(
            palette.canvas,
            fallback: palette.dark ? UIColor(red: 0.09, green: 0.10, blue: 0.10, alpha: 1) : UIColor(red: 0.984, green: 0.980, blue: 0.969, alpha: 1)
        )
        ctx.setFillColor(canvasColor.cgColor)
        ctx.fill(rect)

        let z = max(CGFloat(NotebookConstants.minZoom), zoom)
        let toScreenX: (CGFloat) -> CGFloat = { worldX in (worldX - self.panX) * z }
        let toScreenY: (CGFloat) -> CGFloat = { worldY in (worldY - self.panY) * z }

        // 2. Dot grid (28 pt world step)
        let worldStep = CGFloat(NotebookConstants.gridStep)
        let screenStep = worldStep * z
        if screenStep >= 6.0 {
            let dotColor = UIColor.fromCSS(
                palette.dot,
                fallback: palette.dark ? UIColor(white: 0.27, alpha: 1) : UIColor(white: 0.80, alpha: 1)
            )
            ctx.setFillColor(dotColor.cgColor)

            let startWorldX = floor((panX + rect.minX / z) / worldStep) * worldStep
            let endWorldX = panX + rect.maxX / z + worldStep
            let startWorldY = max(0, floor((panY + rect.minY / z) / worldStep) * worldStep)
            let endWorldY = panY + rect.maxY / z + worldStep
            let dotRadius: CGFloat = max(0.65, min(1.0, 0.85 * sqrt(z)))
            let dotDiameter = dotRadius * 2.0

            var wy = startWorldY
            while wy <= endWorldY {
                let sy = toScreenY(wy)
                if sy >= rect.minY - 2 && sy <= rect.maxY + 2 {
                    var wx = startWorldX
                    while wx <= endWorldX {
                        let sx = toScreenX(wx)
                        if sx >= rect.minX - 2 && sx <= rect.maxX + 2 {
                            ctx.fillEllipse(in: CGRect(x: sx - dotRadius, y: sy - dotRadius, width: dotDiameter, height: dotDiameter))
                        }
                        wx += worldStep
                    }
                }
                wy += worldStep
            }
        }

        // 3. Left margin band (world X 0..112, world Y >= 0)
        let marginLeft = toScreenX(0)
        let marginRight = toScreenX(CGFloat(NotebookConstants.marginWidth))
        let paperTop = max(rect.minY, toScreenY(0))
        if marginRight >= rect.minX && marginLeft <= rect.maxX && paperTop < rect.maxY {
            let marginRect = CGRect(
                x: marginLeft,
                y: paperTop,
                width: max(0, marginRight - marginLeft),
                height: rect.maxY - paperTop
            )
            let marginColor = isPlacingPortal
                ? UIColor.fromCSS(palette.marginPlace, fallback: UIColor.systemTeal.withAlphaComponent(0.14))
                : UIColor.fromCSS(palette.margin, fallback: palette.dark ? UIColor(white: 0.13, alpha: 1) : UIColor(red: 0.957, green: 0.949, blue: 0.925, alpha: 1))
            ctx.setFillColor(marginColor.cgColor)
            ctx.fill(marginRect)

            let guideColor = UIColor.fromCSS(
                palette.guide,
                fallback: palette.dark ? UIColor(white: 0.22, alpha: 1) : UIColor(white: 0.87, alpha: 1)
            )
            ctx.setLineWidth(1.0)
            ctx.setStrokeColor(guideColor.withAlphaComponent(0.55).cgColor)
            ctx.beginPath()
            ctx.move(to: CGPoint(x: marginLeft + 0.5, y: paperTop))
            ctx.addLine(to: CGPoint(x: marginLeft + 0.5, y: rect.maxY))
            ctx.strokePath()

            ctx.setStrokeColor(guideColor.cgColor)
            ctx.beginPath()
            ctx.move(to: CGPoint(x: marginRight - 0.5, y: paperTop))
            ctx.addLine(to: CGPoint(x: marginRight - 0.5, y: rect.maxY))
            ctx.strokePath()
        }

        // 4. Right writing guide (world X = 812)
        let rightGuideX = toScreenX(CGFloat(NotebookConstants.columnRight))
        if rightGuideX >= rect.minX - 1 && rightGuideX <= rect.maxX + 1 && paperTop < rect.maxY {
            let guideColor = UIColor.fromCSS(
                palette.guide,
                fallback: palette.dark ? UIColor(white: 0.22, alpha: 1) : UIColor(white: 0.87, alpha: 1)
            )
            ctx.setLineWidth(1.0)
            ctx.setStrokeColor(guideColor.withAlphaComponent(0.72).cgColor)
            ctx.beginPath()
            ctx.move(to: CGPoint(x: rightGuideX + 0.5, y: paperTop))
            ctx.addLine(to: CGPoint(x: rightGuideX + 0.5, y: rect.maxY))
            ctx.strokePath()
        }
    }
}
