import UIKit

/// Floating margin portals overlay synchronized with PKCanvasView scroll & zoom.
/// Passes all non-button touches straight through to PKCanvasView, except when
/// `tool == .portal` and the user taps inside the `0..112` world-X margin band.
final class PortalsOverlayView: UIView {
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
        addGestureRecognizer(tap)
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
        let marginW = CGFloat(NotebookConstants.marginWidth) * z

        for portal in portals {
            guard let pill = portalViews[portal.id] else { continue }
            let screenY = (CGFloat(portal.y) - panY) * z
            let visible = screenY >= -48 && screenY <= bounds.height + 48
                && marginX + marginW >= -10 && marginX <= bounds.width + 10
            pill.isHidden = !visible
            guard visible else { continue }

            let width = max(24, marginW - 5 * z)
            let height = max(18, 32 * z)
            pill.frame = CGRect(
                x: marginX + 2 * z,
                y: screenY - height / 2,
                width: width,
                height: height
            )
            pill.setCompactScale(z)
        }
    }
}

private final class PortalPillView: UIView {
    var onTapLink: (() -> Void)?
    var onTapDelete: (() -> Void)?

    private let linkButton = UIButton(type: .system)
    private let deleteButton = UIButton(type: .system)
    private var readOnly = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear

        var linkConfig = UIButton.Configuration.plain()
        linkConfig.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 5, bottom: 0, trailing: 5)
        linkButton.configuration = linkConfig
        linkButton.contentHorizontalAlignment = .left
        linkButton.titleLabel?.font = UIFont.systemFont(ofSize: 11, weight: .medium)
        linkButton.titleLabel?.lineBreakMode = .byTruncatingTail
        linkButton.layer.cornerRadius = 7
        linkButton.layer.borderWidth = 1
        linkButton.addTarget(self, action: #selector(linkTapped), for: .touchUpInside)

        deleteButton.setTitle("×", for: .normal)
        deleteButton.titleLabel?.font = UIFont.systemFont(ofSize: 13, weight: .medium)
        deleteButton.layer.cornerRadius = 7
        deleteButton.layer.borderWidth = 1
        deleteButton.addTarget(self, action: #selector(deleteTapped), for: .touchUpInside)

        addSubview(linkButton)
        addSubview(deleteButton)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(title: String, readOnly: Bool, palette: BridgePalette) {
        self.readOnly = readOnly
        linkButton.setTitle("↗ \(title)", for: .normal)
        deleteButton.isHidden = readOnly
        applyPalette(palette)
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

        for button in [linkButton, deleteButton] {
            button.backgroundColor = surface
            button.layer.borderColor = hairline.cgColor
            button.setTitleColor(link, for: .normal)
        }
    }

    func setCompactScale(_ zoom: CGFloat) {
        let fontSize = max(8.0, min(11.0, 11.0 * zoom))
        linkButton.titleLabel?.font = UIFont.systemFont(ofSize: fontSize, weight: .medium)
        deleteButton.titleLabel?.font = UIFont.systemFont(ofSize: max(10.0, 13.0 * zoom), weight: .medium)
        let radius = max(4.0, 7.0 * zoom)
        linkButton.layer.cornerRadius = radius
        deleteButton.layer.cornerRadius = radius
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = bounds.height
        let w = bounds.width
        if readOnly || w < 46 {
            deleteButton.isHidden = true
            linkButton.frame = bounds
        } else {
            deleteButton.isHidden = false
            let delW = min(28, max(18, h))
            linkButton.frame = CGRect(x: 0, y: 0, width: max(0, w - delW), height: h)
            deleteButton.frame = CGRect(x: w - delW, y: 0, width: delW, height: h)
        }
    }

    @objc private func linkTapped() { onTapLink?() }
    @objc private func deleteTapped() { onTapDelete?() }
}
