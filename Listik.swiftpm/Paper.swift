import PencilKit
import SwiftUI
import UIKit

struct Surface: UIViewRepresentable {
  let pad: Pad
  func makeUIView(context: Context) -> Paper {
    let view = Paper()
    view.backgroundColor = .paper
    view.contentMode = .redraw
    view.pad = pad
    view.addSubview(pad.canvas)
    pad.paper = view
    return view
  }
  func updateUIView(_ uiView: Paper, context: Context) {}
}

// Only the visible area is painted. The grid doesn't depend on the stroke count.
final class Paper: UIView {
  weak var pad: Pad?
  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil { pad?.updatePicker() }
  }
  private var grid: UIColor?
  private var gridScale: CGFloat = 0
  private var gridStyle = UIUserInterfaceStyle.unspecified

  private func pattern(_ z: CGFloat) -> UIColor {
    let style = traitCollection.userInterfaceStyle
    if let grid, gridScale == z, gridStyle == style { return grid }
    let d = max(0.52, z) / z
    let image = UIGraphicsImageRenderer(size: CGSize(width: 28, height: 28)).image { r in
      r.cgContext.setFillColor(UIColor.dots.cgColor)
      r.cgContext.fillEllipse(in: CGRect(x: 14 - d, y: 14 - d, width: 2 * d, height: 2 * d))
    }
    let color = UIColor(patternImage: image)
    grid = color
    gridScale = z
    gridStyle = style
    return color
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let pad, bounds.width > 0, bounds.height > 0 else { return }
    pad.canvas.frame = bounds
    pad.layout()
    setNeedsDisplay()
  }

  override func draw(_ rect: CGRect) {
    guard let canvas = pad?.canvas, let ctx = UIGraphicsGetCurrentContext() else { return }
    let z = canvas.zoomScale
    let offset = canvas.contentOffset
    let left = Pad.origin * z - offset.x
    let step = 28 * z
    ctx.setFillColor(UIColor.paper.cgColor)
    ctx.fill(bounds)
    ctx.saveGState()
    ctx.translateBy(
      x: left.truncatingRemainder(dividingBy: step),
      y: -offset.y.truncatingRemainder(dividingBy: step))
    ctx.scaleBy(x: z, y: z)
    pattern(z).setFill()
    ctx.fill(ctx.boundingBoxOfClipPath)
    ctx.restoreGState()
    ctx.setFillColor(UIColor.margin.cgColor)
    ctx.fill(CGRect(x: left, y: 0, width: 112 * z, height: bounds.height))
    for (x, alpha): (CGFloat, CGFloat) in [(0, 0.55), (111, 1), (812, 0.72)] {
      ctx.setFillColor(UIColor.guide.withAlphaComponent(alpha).cgColor)
      ctx.fill(CGRect(x: left + x * z, y: 0, width: max(0.5, z), height: bounds.height))
    }
  }
}
