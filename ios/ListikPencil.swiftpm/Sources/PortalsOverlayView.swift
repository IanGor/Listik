import UIKit

/// Floating margin portals overlay synchronized with PKCanvasView scroll & zoom.
/// Passes all non-button touches straight through to PKCanvasView, except when
/// `tool == .portal` and the user taps inside the `0..112` world-X margin band.
final class PortalsOverlayView: UIView, UIGestureRecognizerDelegate {
    var onPlacePortal: ((Double) -> Void)?
    var onFollowPortal: ((String) -> Void)?
    var onRemovePortal: ((String) -> Void)?

    private var portals: [BridgePortal] = []
    private var panX: CGFloat = 0
    private var panY: CGFloat = 0
    private var zoom: CGFloat = 1
    private var tool: ListikTool = .pen
    private var readOnly: Bool = false
    private var palette: BridgePalette = .lightFallback

    private var portalViews: [String: PortalPillView] = [:]

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        clipsToBounds = true
        let tap = UITapGestureRecognizer(target: self, action: #selector(handleMarginTap(_:)))
        tap.cancelsTouchesInView = false
        tap.delegate = self
        addGestureRecognizer(tap)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        touch.view === self
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setPortals(_ portals: [BridgePortal]) {
        self.portals = portals
        syncPortalViews()
        layoutPortals()
    }

    func updateCamera(panX: Double, panY: Double, zoom: Double) {
        self.panX = CGFloat(panX)
        self.panY = CGFloat(max(0.0, panY))
        self.zoom = CGFloat(NotebookCoordinateSpace.clampZoom(zoom))
        layoutPortals()
    }

    func updateTool(_ tool: ListikTool, readOnly: Bool) {
        self.tool = tool
        self.readOnly = readOnly
        for view in portalViews.values {
            view.setReadOnly(readOnly)
        }
        layoutPortals()
    }

    func updatePalette(_ palette: BridgePalette) {
        self.palette = palette
        for view in portalViews.values {
            view.applyPalette(palette)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layoutPortals()
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, alpha > 0.01 else { return nil }
        for subview in subviews.reversed() where !subview.isHidden {
            let local = subview.convert(point, from: self)
            if let hit = subview.hitTest(local, with: event) {
                return hit
            }
        }
        if tool == .portal && !readOnly {
            let z = max(CGFloat(NotebookConstants.minZoom), zoom)
            let worldX = panX + point.x / z
            let worldY = panY + point.y / z
            if worldX >= 0 && worldX <= CGFloat(NotebookConstants.marginWidth) && worldY >= 0 {
                return self
            }
        }
        return nil
    }

    @objc private func handleMarginTap(_ recognizer: UITapGestureRecognizer) {
        guard recognizer.state == .ended, tool == .portal, !readOnly else { return }
        let point = recognizer.location(in: self)
        let z = max(CGFloat(NotebookConstants.minZoom), zoom)
        let worldX = panX + point.x / z
        let worldY = max(0, panY + point.y / z)
        if worldX >= 0 && worldX <= CGFloat(NotebookConstants.marginWidth) {
            onPlacePortal?(Double(worldY))
        }
    }

    private func syncPortalViews() {
        let validIds = Set(portals.map(\.id))
        for (id, view) in portalViews where !validIds.contains(id) {
            view.removeFromSuperview()
            portalViews.removeValue(forKey: id)
        }
        for portal in portals {
            if let existing = portalViews[portal.id] {
                existing.configure(title: portal.title, readOnly: readOnly, palette: palette)
            } else {
                let pill = PortalPillView()
                pill.configure(title: portal.title, readOnly: readOnly, palette: palette)
                pill.onTapLink = { [weak self] in
                    guard let self else { return }
                    if self.tool == .eraser && !self.readOnly {
                        self.onRemovePortal?(portal.id)
                    } else {
                        self.onFollowPortal?(portal.id)
                    }
                }
                pill.onTapDelete = { [weak self] in
                    self?.onRemovePortal?(portal.id)
                }
                addSubview(pill)
                portalViews[portal.id] = pill
            }
        }
    }

    private func layoutPortals() {
        let z = max(CGFloat(NotebookConstants.minZoom), zoom)
        let marginX = (0 - panX) * z
        let pillWidth = CGFloat(NotebookConstants.marginWidth) - 4.0
        let columnVisible = marginX + pillWidth >= -10 && marginX <= bounds.width + 10
        guard columnVisible else {
            for pill in portalViews.values {
                pill.isHidden = true
            }
            return
        }

        var inputs: [PortalVerticalLayoutInput] = []
        var heightsById: [String: CGFloat] = [:]
        inputs.reserveCapacity(portals.count)
        heightsById.reserveCapacity(portals.count)

        for portal in portals {
            guard let pill = portalViews[portal.id] else { continue }
            let anchorY = Double((CGFloat(portal.y) - panY) * z)
            let height = pill.requiredHeight(forWidth: pillWidth)
            heightsById[portal.id] = height
            inputs.append(PortalVerticalLayoutInput(id: portal.id, anchorY: anchorY, height: Double(height)))
        }

        let tops = PortalLayout.resolveTops(inputs)
        for portal in portals {
            guard let pill = portalViews[portal.id],
                  let topDouble = tops[portal.id],
                  let height = heightsById[portal.id] else { continue }
            let top = CGFloat(topDouble)
            let visible = top + height >= -20 && top <= bounds.height + 20
            pill.isHidden = !visible
            guard visible else { continue }

            pill.frame = CGRect(
                x: marginX + 2.0,
                y: top,
                width: pillWidth,
                height: height
            )
        }
    }
}

private final class PortalPillView: UIView {
    private static let deleteWidth: CGFloat = 22.0
    private static let horizontalPadding: CGFloat = 5.0
    private static let verticalPadding: CGFloat = 5.0
    private static let arrowWidth: CGFloat = 11.0
    private static let arrowGap: CGFloat = 3.0
    private static let minPillHeight: CGFloat = 28.0
    private static let pillCornerRadius: CGFloat = 7.0

    var onTapLink: (() -> Void)?
    var onTapDelete: (() -> Void)?

    private let linkControl = UIButton(type: .custom)
    private let arrowLabel = UILabel()
    private let titleLabel = UILabel()
    private let deleteButton = UIButton(type: .system)
    private var readOnly = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear

        linkControl.layer.cornerRadius = Self.pillCornerRadius
        linkControl.layer.borderWidth = 1
        linkControl.clipsToBounds = true
        linkControl.isAccessibilityElement = true
        linkControl.accessibilityTraits = .button
        linkControl.addTarget(self, action: #selector(linkTouchDown), for: .touchDown)
        linkControl.addTarget(self, action: #selector(linkTouchCancelled), for: [.touchUpOutside, .touchCancel, .touchDragExit])
        linkControl.addTarget(self, action: #selector(linkTapped), for: .touchUpInside)

        arrowLabel.text = "↗"
        arrowLabel.font = UIFont.systemFont(ofSize: 10, weight: .medium)
        arrowLabel.textAlignment = .center
        arrowLabel.alpha = 0.78
        arrowLabel.isUserInteractionEnabled = false

        titleLabel.font = UIFont.systemFont(ofSize: 11, weight: .medium)
        titleLabel.numberOfLines = 0
        titleLabel.lineBreakMode = .byWordWrapping
        titleLabel.textAlignment = .left
        titleLabel.isUserInteractionEnabled = false

        linkControl.addSubview(arrowLabel)
        linkControl.addSubview(titleLabel)

        deleteButton.setTitle("×", for: .normal)
        deleteButton.titleLabel?.font = UIFont.systemFont(ofSize: 13, weight: .medium)
        deleteButton.layer.cornerRadius = Self.pillCornerRadius
        deleteButton.layer.borderWidth = 1
        deleteButton.accessibilityLabel = "Удалить портал"
        deleteButton.addTarget(self, action: #selector(deleteTapped), for: .touchUpInside)

        addSubview(linkControl)
        addSubview(deleteButton)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(title: String, readOnly: Bool, palette: BridgePalette) {
        self.readOnly = readOnly
        titleLabel.text = title
        linkControl.accessibilityLabel = title
        deleteButton.isHidden = readOnly
        applyPalette(palette)
        setNeedsLayout()
    }

    func setReadOnly(_ readOnly: Bool) {
        self.readOnly = readOnly
        deleteButton.isHidden = readOnly
        setNeedsLayout()
    }

    func applyPalette(_ palette: BridgePalette) {
        let surface = UIColor.fromCSS(palette.surface, fallback: palette.dark ? UIColor(white: 0.14, alpha: 1) : .white)
        let hairline = UIColor.fromCSS(palette.hairline, fallback: palette.dark ? UIColor(white: 0.24, alpha: 1) : UIColor(white: 0.88, alpha: 1))
        let link = UIColor.fromCSS(palette.link, fallback: .systemGreen)

        linkControl.backgroundColor = surface
        linkControl.layer.borderColor = hairline.cgColor
        arrowLabel.textColor = link
        titleLabel.textColor = link

        deleteButton.backgroundColor = surface
        deleteButton.layer.borderColor = hairline.cgColor
        deleteButton.setTitleColor(link, for: .normal)
    }

    func requiredHeight(forWidth width: CGFloat) -> CGFloat {
        let delW: CGFloat = readOnly ? 0 : Self.deleteWidth
        let linkW = max(24, width - delW)
        let reserved = Self.horizontalPadding * 2 + Self.arrowWidth + Self.arrowGap
        let textWidth = max(12, linkW - reserved)
        let textSize = titleLabel.sizeThatFits(CGSize(width: textWidth, height: .greatestFiniteMagnitude))
        return max(Self.minPillHeight, ceil(textSize.height) + Self.verticalPadding * 2)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = bounds.height
        let w = bounds.width
        if readOnly {
            deleteButton.isHidden = true
            linkControl.frame = bounds
        } else {
            deleteButton.isHidden = false
            let delW = Self.deleteWidth
            linkControl.frame = CGRect(x: 0, y: 0, width: max(0, w - delW), height: h)
            deleteButton.frame = CGRect(x: w - delW, y: 0, width: delW, height: h)
        }

        let arrowY: CGFloat = h <= Self.minPillHeight + 1.0 ? (h - 14.0) / 2.0 : Self.verticalPadding
        arrowLabel.frame = CGRect(x: Self.horizontalPadding, y: arrowY, width: Self.arrowWidth, height: 14.0)
        let textX = Self.horizontalPadding + Self.arrowWidth + Self.arrowGap
        let textW = max(0, linkControl.bounds.width - textX - Self.horizontalPadding)
        titleLabel.frame = CGRect(
            x: textX,
            y: Self.verticalPadding,
            width: textW,
            height: max(0, linkControl.bounds.height - Self.verticalPadding * 2)
        )
    }

    @objc private func linkTouchDown() { linkControl.alpha = 0.65 }
    @objc private func linkTouchCancelled() { linkControl.alpha = 1.0 }
    @objc private func linkTapped() {
        linkControl.alpha = 1.0
        onTapLink?()
    }
    @objc private func deleteTapped() { onTapDelete?() }
}
