import PencilKit
import UIKit

enum SheetPDF {
  // Preserve native coordinates. Render only a small strip at a time even
  // when the user has written far to either side of the main column.
  static func write(_ drawing: PKDrawing, origin: CGFloat, to url: URL) throws {
    let bounds = drawing.bounds
    let minX = bounds.isNull ? origin : min(origin, floor(bounds.minX) - 12)
    let maxX = bounds.isNull ? origin + 834 : max(origin + 834, ceil(bounds.maxX) + 12)
    let top = bounds.isNull ? 0 : max(0, floor((bounds.minY - 28) / 28) * 28)
    let bottom = bounds.isNull ? 1176 : ceil(bounds.maxY) + 28
    let width = maxX - minX
    let pageHeight: CGFloat = 1176
    let factor = min(1, 1200 / width)
    let page = CGRect(x: 0, y: 0, width: width * factor, height: pageHeight * factor)
    let renderer = UIGraphicsPDFRenderer(bounds: page)
    let light = UITraitCollection(userInterfaceStyle: .light)
    try renderer.writePDF(to: url) { context in
      light.performAsCurrent {
        var y = top
        while y < bottom {
          context.beginPage()
          let cg = context.cgContext
          cg.saveGState()
          cg.scaleBy(x: factor, y: factor)
          let frame = CGRect(x: minX, y: y, width: width, height: pageHeight)
          cg.translateBy(x: -minX, y: -y)
          paper(frame, origin: origin, in: cg)
          var x = minX
          while x < maxX {
            let part = CGRect(x: x, y: y, width: min(840, maxX - x), height: pageHeight)
            if bounds.intersects(part) {
              autoreleasepool {
                let area = part.insetBy(dx: -3, dy: -3)
                let image = drawing.image(from: area, scale: 2)
                cg.saveGState()
                cg.clip(to: part)
                image.draw(in: area)
                cg.restoreGState()
              }
            }
            x += part.width
          }
          cg.restoreGState()
          y += pageHeight
        }
      }
    }
  }

  private static func paper(_ frame: CGRect, origin: CGFloat, in cg: CGContext) {
    cg.setFillColor(UIColor.paper.cgColor)
    cg.fill(frame)
    cg.setFillColor(UIColor.dots.cgColor)
    var x = origin + 14 + floor((frame.minX - origin - 14) / 28) * 28
    while x < frame.maxX {
      var y = frame.minY + 14
      while y < frame.maxY {
        cg.fillEllipse(in: CGRect(x: x - 1, y: y - 1, width: 2, height: 2))
        y += 28
      }
      x += 28
    }
    cg.setFillColor(UIColor.margin.cgColor)
    cg.fill(CGRect(x: origin, y: frame.minY, width: 112, height: frame.height))
    for (dx, opacity): (CGFloat, CGFloat) in [(0, 0.55), (111, 1), (812, 0.72)] {
      cg.setFillColor(UIColor.guide.withAlphaComponent(opacity).cgColor)
      cg.fill(CGRect(x: origin + dx, y: frame.minY, width: 1, height: frame.height))
    }
  }
}
