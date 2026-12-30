import Foundation

// MARK: - Listik Notebook Constants

public enum NotebookConstants {
    public static let marginWidth: Double = 112.0
    public static let columnRight: Double = 812.0
    public static let gridStep: Double = 28.0
    public static let minZoom: Double = 0.2
    public static let maxZoom: Double = 1.0
    public static let penRadius: Double = 1.45
    public static let minPenRadius: Double = 0.95
    public static let maxPenRadius: Double = 2.05
    public static let markerRadius: Double = 13.0
    public static let worldOriginX: Double = 4096.0
    public static let defaultUnscaledWidth: Double = 12288.0
    public static let defaultUnscaledHeight: Double = 8192.0
    public static let heightGrowthStep: Double = 4096.0
    public static let preferredServerPort: UInt16 = 41739
}

// MARK: - Bridge Protocol Models

public enum ListikInk: String, Codable, Equatable, Hashable, Sendable {
    case pen
    case yellow
    case red
    case green
}

public enum ListikTool: String, Codable, Equatable, Hashable, Sendable {
    case pen
    case yellow
    case red
    case green
    case eraser
    case portal

    public var ink: ListikInk? {
        switch self {
        case .pen: return .pen
        case .yellow: return .yellow
        case .red: return .red
        case .green: return .green
        case .eraser, .portal: return nil
        }
    }
}

public struct BridgeRect: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public struct BridgePalette: Codable, Equatable, Sendable {
    public var pen: String
    public var yellow: String
    public var red: String
    public var green: String
    public var canvas: String
    public var margin: String
    public var marginPlace: String
    public var guide: String
    public var dot: String
    public var link: String
    public var surface: String
    public var hairline: String
    public var ring: String
    public var dark: Bool

    public init(
        pen: String,
        yellow: String,
        red: String,
        green: String,
        canvas: String,
        margin: String,
        marginPlace: String,
        guide: String,
        dot: String,
        link: String,
        surface: String,
        hairline: String,
        ring: String,
        dark: Bool
    ) {
        self.pen = pen
        self.yellow = yellow
        self.red = red
        self.green = green
        self.canvas = canvas
        self.margin = margin
        self.marginPlace = marginPlace
        self.guide = guide
        self.dot = dot
        self.link = link
        self.surface = surface
        self.hairline = hairline
        self.ring = ring
        self.dark = dark
    }

    public static let lightFallback = BridgePalette(
        pen: "#293534",
        yellow: "rgba(245, 217, 108, 0.45)",
        red: "rgba(240, 146, 146, 0.40)",
        green: "rgba(148, 216, 168, 0.42)",
        canvas: "#fbfaf7",
        margin: "#f4f2ec",
        marginPlace: "#e6efe9",
        guide: "#e2dfd7",
        dot: "#cdd1cb",
        link: "#2e6f4e",
        surface: "#ffffff",
        hairline: "#e4e2dc",
        ring: "#73ab8c",
        dark: false
    )
}

public struct BridgePortal: Codable, Equatable, Sendable {
    public var id: String
    public var y: Double
    public var title: String

    public init(id: String, y: Double, title: String) {
        self.id = id
        self.y = y
        self.title = title
    }
}

public struct BridgeStroke: Codable, Equatable, Sendable {
    public var id: String
    public var ink: ListikInk
    public var color: String?
    public var order: Int
    /// Array of [x, y, radius] tuples in Listik world coordinates.
    public var points: [[Double]]

    public init(id: String, ink: ListikInk, order: Int, points: [[Double]], color: String? = nil) {
        self.id = id
        self.ink = ink
        self.color = color
        self.order = order
        self.points = points
    }
}

public struct OutgoingStrokeAdd: Codable, Equatable, Sendable {
    public var id: String
    public var ink: ListikInk
    public var color: String?
    public var points: [[Double]]

    public init(id: String, ink: ListikInk, points: [[Double]], color: String? = nil) {
        self.id = id
        self.ink = ink
        self.color = color
        self.points = points
    }
}

public enum IncomingBridgeMessage: Equatable, Sendable {
    case mount(MountPayload)
    case frame(FramePayload)
    case tool(ToolPayload)
    case camera(CameraPayload)
    case theme(ThemePayload)
    case strokes(StrokesPayload)
    case portals(PortalsPayload)
    case togglePicker(TogglePickerPayload)
    case appTheme(AppThemePayload)
    case unmount(UnmountPayload)

    public struct MountPayload: Codable, Equatable, Sendable {
        public var sheetId: String
        public var rect: BridgeRect
        public var obscured: Bool
        public var panX: Double
        public var panY: Double
        public var zoom: Double
        public var tool: ListikTool
        public var readOnly: Bool
        public var palette: BridgePalette
        public var strokes: [BridgeStroke]
        public var portals: [BridgePortal]
    }

    public struct FramePayload: Codable, Equatable, Sendable {
        public var sheetId: String
        public var rect: BridgeRect
        public var obscured: Bool
    }

    public struct ToolPayload: Codable, Equatable, Sendable {
        public var sheetId: String
        public var tool: ListikTool
        public var readOnly: Bool
    }

    public struct CameraPayload: Codable, Equatable, Sendable {
        public var sheetId: String
        public var panX: Double
        public var panY: Double
        public var zoom: Double
        public var animated: Bool
    }

    public struct ThemePayload: Codable, Equatable, Sendable {
        public var sheetId: String
        public var palette: BridgePalette
    }

    public struct StrokesPayload: Codable, Equatable, Sendable {
        public var sheetId: String
        public var strokes: [BridgeStroke]
    }

    public struct PortalsPayload: Codable, Equatable, Sendable {
        public var sheetId: String
        public var portals: [BridgePortal]
    }

    public struct TogglePickerPayload: Codable, Equatable, Sendable {
        public var sheetId: String
    }

    public struct AppThemePayload: Codable, Equatable, Sendable {
        public var dark: Bool
        public var topbarColor: String
    }

    public struct UnmountPayload: Codable, Equatable, Sendable {
        public var sheetId: String
    }

    private struct Envelope: Decodable {
        var type: String
    }

    public static func decode(from jsonString: String) throws -> IncomingBridgeMessage {
        guard let data = jsonString.data(using: .utf8) else {
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Invalid UTF-8"))
        }
        return try decode(from: data)
    }

    public static func decode(from data: Data) throws -> IncomingBridgeMessage {
        let decoder = JSONDecoder()
        let envelope = try decoder.decode(Envelope.self, from: data)
        switch envelope.type {
        case "mount":
            return .mount(try decoder.decode(MountPayload.self, from: data))
        case "frame":
            return .frame(try decoder.decode(FramePayload.self, from: data))
        case "tool":
            return .tool(try decoder.decode(ToolPayload.self, from: data))
        case "camera":
            return .camera(try decoder.decode(CameraPayload.self, from: data))
        case "theme":
            return .theme(try decoder.decode(ThemePayload.self, from: data))
        case "strokes":
            return .strokes(try decoder.decode(StrokesPayload.self, from: data))
        case "portals":
            return .portals(try decoder.decode(PortalsPayload.self, from: data))
        case "togglePicker":
            return .togglePicker(try decoder.decode(TogglePickerPayload.self, from: data))
        case "appTheme":
            return .appTheme(try decoder.decode(AppThemePayload.self, from: data))
        case "unmount":
            return .unmount(try decoder.decode(UnmountPayload.self, from: data))
        default:
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Unknown message type: \(envelope.type)"))
        }
    }
}

// MARK: - Coordinate & Camera Math

public struct NotebookCamera: Equatable, Sendable {
    public var panX: Double
    public var panY: Double
    public var zoom: Double

    public init(panX: Double, panY: Double, zoom: Double) {
        self.panX = panX
        self.panY = max(0.0, panY)
        self.zoom = NotebookCoordinateSpace.clampZoom(zoom)
    }
}

public enum NotebookCoordinateSpace {
    public static func clampZoom(_ zoom: Double) -> Double {
        min(NotebookConstants.maxZoom, max(NotebookConstants.minZoom, zoom))
    }

    public static func worldToCanvasX(_ worldX: Double, originX: Double = NotebookConstants.worldOriginX) -> Double {
        worldX + originX
    }

    public static func canvasToWorldX(_ canvasX: Double, originX: Double = NotebookConstants.worldOriginX) -> Double {
        canvasX - originX
    }

    /// Converts Listik camera `(panX, panY, zoom)` to `UIScrollView.contentOffset` in zoomed screen points.
    public static func contentOffset(for camera: NotebookCamera, originX: Double = NotebookConstants.worldOriginX) -> (x: Double, y: Double) {
        let z = clampZoom(camera.zoom)
        return (
            x: (camera.panX + originX) * z,
            y: max(0.0, camera.panY) * z
        )
    }

    /// Converts `UIScrollView.contentOffset` and `zoomScale` back to Listik camera `(panX, panY, zoom)`.
    public static func camera(fromContentOffsetX offsetX: Double, offsetY: Double, zoomScale: Double, originX: Double = NotebookConstants.worldOriginX) -> NotebookCamera {
        let z = clampZoom(zoomScale)
        return NotebookCamera(
            panX: offsetX / z - originX,
            panY: max(0.0, offsetY / z),
            zoom: z
        )
    }

    /// Computes required unscaled height in multiples of `heightGrowthStep`.
    public static func requiredUnscaledHeight(currentHeight: Double, maxWorldY: Double) -> Double {
        let needed = maxWorldY + 2500.0
        guard needed > currentHeight else { return currentHeight }
        let steps = ceil(needed / NotebookConstants.heightGrowthStep)
        return max(NotebookConstants.defaultUnscaledHeight, steps * NotebookConstants.heightGrowthStep)
    }
}

// MARK: - CSS Color Parsing (Pure Swift)

public struct RGBAColor: Codable, Equatable, Sendable {
    public var r: Double
    public var g: Double
    public var b: Double
    public var a: Double

    public init(r: Double, g: Double, b: Double, a: Double = 1.0) {
        self.r = r
        self.g = g
        self.b = b
        self.a = a
    }

    public static func parse(css: String) -> RGBAColor? {
        let s = css.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if s.hasPrefix("#") {
            let hex = String(s.dropFirst())
            guard let val = UInt64(hex, radix: 16) else { return nil }
            switch hex.count {
            case 6:
                return RGBAColor(
                    r: Double((val >> 16) & 0xFF) / 255.0,
                    g: Double((val >> 8) & 0xFF) / 255.0,
                    b: Double(val & 0xFF) / 255.0,
                    a: 1.0
                )
            case 8:
                return RGBAColor(
                    r: Double((val >> 24) & 0xFF) / 255.0,
                    g: Double((val >> 16) & 0xFF) / 255.0,
                    b: Double((val >> 8) & 0xFF) / 255.0,
                    a: Double(val & 0xFF) / 255.0
                )
            case 3:
                let r = Double((val >> 8) & 0xF) / 15.0
                let g = Double((val >> 4) & 0xF) / 15.0
                let b = Double(val & 0xF) / 15.0
                return RGBAColor(r: r, g: g, b: b, a: 1.0)
            default:
                return nil
            }
        }

        if s.hasPrefix("rgb(") || s.hasPrefix("rgba(") {
            guard let open = s.firstIndex(of: "("), let close = s.lastIndex(of: ")") else { return nil }
            let inner = s[s.index(after: open)..<close]
                .replacingOccurrences(of: "/", with: " ")
                .replacingOccurrences(of: ",", with: " ")
            let parts = inner.split(whereSeparator: { $0.isWhitespace }).map(String.init)
            guard parts.count >= 3,
                  let r = parseChannel(parts[0]),
                  let g = parseChannel(parts[1]),
                  let b = parseChannel(parts[2]) else { return nil }
            let a = parts.count >= 4 ? (parseAlpha(parts[3]) ?? 1.0) : 1.0
            return RGBAColor(r: r, g: g, b: b, a: a)
        }

        if s.hasPrefix("color(srgb ") {
            guard let open = s.firstIndex(of: "("), let close = s.lastIndex(of: ")") else { return nil }
            let inner = s[s.index(after: open)..<close]
                .replacingOccurrences(of: "/", with: " ")
            let parts = inner.split(whereSeparator: { $0.isWhitespace }).map(String.init)
            guard parts.count >= 4,
                  let r = Double(parts[1]),
                  let g = Double(parts[2]),
                  let b = Double(parts[3]) else { return nil }
            let a = parts.count >= 5 ? (parseAlpha(parts[4]) ?? 1.0) : 1.0
            return RGBAColor(r: clamp01(r), g: clamp01(g), b: clamp01(b), a: a)
        }

        return nil
    }

    private static func parseChannel(_ token: String) -> Double? {
        if token.hasSuffix("%"), let v = Double(token.dropLast()) {
            return clamp01(v / 100.0)
        }
        guard let v = Double(token) else { return nil }
        return clamp01(v / 255.0)
    }

    private static func parseAlpha(_ token: String) -> Double? {
        if token.hasSuffix("%"), let v = Double(token.dropLast()) {
            return clamp01(v / 100.0)
        }
        guard let v = Double(token) else { return nil }
        return clamp01(v)
    }

    private static func clamp01(_ v: Double) -> Double {
        min(1.0, max(0.0, v))
    }

    public var isMonochrome: Bool {
        max(r, g, b) - min(r, g, b) < 0.08
    }

    public var cssString: String {
        let ri = Int((Self.clamp01(r) * 255.0).rounded())
        let gi = Int((Self.clamp01(g) * 255.0).rounded())
        let bi = Int((Self.clamp01(b) * 255.0).rounded())
        let ai = Self.clamp01(a)
        if ai >= 0.99 {
            return String(format: "#%02x%02x%02x", ri, gi, bi)
        }
        let roundedA = (ai * 100.0).rounded() / 100.0
        return "rgba(\(ri), \(gi), \(bi), \(roundedA))"
    }
}

// MARK: - PencilKit Tool Preferences Persistence (Pure Swift)

public struct PencilToolPreferences: Codable, Equatable, Sendable {
    public struct SavedInkingTool: Codable, Equatable, Sendable {
        public var inkTypeRawValue: String
        public var width: Double
        /// Light-mode canonical RGBA color. `nil` means monochrome theme-adaptive ink.
        public var color: RGBAColor?

        public init(inkTypeRawValue: String, width: Double, color: RGBAColor? = nil) {
            self.inkTypeRawValue = inkTypeRawValue
            self.width = width
            self.color = color
        }
    }

    public enum ActiveKind: String, Codable, Equatable, Sendable {
        case inking
        case vectorEraser
        case bitmapEraser
        case lasso
    }

    public var widthsByInkType: [String: Double]
    public var colorsByInkType: [String: RGBAColor]
    public var activeKind: ActiveKind
    public var activeInking: SavedInkingTool?

    public init(
        widthsByInkType: [String: Double] = [:],
        colorsByInkType: [String: RGBAColor] = [:],
        activeKind: ActiveKind = .inking,
        activeInking: SavedInkingTool? = nil
    ) {
        self.widthsByInkType = widthsByInkType
        self.colorsByInkType = colorsByInkType
        self.activeKind = activeKind
        self.activeInking = activeInking
    }

    public mutating func recordInking(inkTypeRawValue: String, width: Double, lightCanonicalColor: RGBAColor) {
        guard width.isFinite, width > 0 else { return }
        widthsByInkType[inkTypeRawValue] = width
        let normalizedColor: RGBAColor? = lightCanonicalColor.isMonochrome ? nil : lightCanonicalColor
        if let normalizedColor {
            colorsByInkType[inkTypeRawValue] = normalizedColor
        } else {
            colorsByInkType.removeValue(forKey: inkTypeRawValue)
        }
        activeKind = .inking
        activeInking = SavedInkingTool(inkTypeRawValue: inkTypeRawValue, width: width, color: normalizedColor)
    }

    public mutating func recordEraser(isVector: Bool) {
        activeKind = isVector ? .vectorEraser : .bitmapEraser
    }

    public mutating func recordLasso() {
        activeKind = .lasso
    }

    public func width(forInkType rawValue: String, defaultWidth: Double) -> Double {
        if let saved = widthsByInkType[rawValue], saved.isFinite, saved > 0 {
            return saved
        }
        return defaultWidth
    }

    public func color(forInkType rawValue: String) -> RGBAColor? {
        colorsByInkType[rawValue]
    }
}

// MARK: - Portal Vertical Layout (Pure Swift)

public struct PortalVerticalLayoutInput: Equatable, Sendable {
    public var id: String
    public var anchorY: Double
    public var height: Double

    public init(id: String, anchorY: Double, height: Double) {
        self.id = id
        self.anchorY = anchorY
        self.height = height
    }
}

public enum PortalLayout {
    public static let verticalGap: Double = 4.0

    /// Resolves screen-space `top` coordinates for portal pills so multi-line titles
    /// and zoomed-out layouts never overlap each other.
    public static func resolveTops(_ items: [PortalVerticalLayoutInput], gap: Double = verticalGap) -> [String: Double] {
        let sorted = items.sorted { lhs, rhs in
            if lhs.anchorY != rhs.anchorY {
                return lhs.anchorY < rhs.anchorY
            }
            return lhs.id < rhs.id
        }
        var tops: [String: Double] = [:]
        tops.reserveCapacity(sorted.count)
        var minTop = -Double.greatestFiniteMagnitude
        for item in sorted {
            let height = max(0.0, item.height)
            let top = max(item.anchorY - height / 2.0, minTop)
            tops[item.id] = top
            minTop = top + height + gap
        }
        return tops
    }
}

// MARK: - Stroke Multiset Diffing (Pure Swift)

public struct StrokeDiffResult<Fingerprint: Hashable>: Equatable {
    public var removedIndices: [Int]
    public var addedIndices: [Int]
    public var matchedPairs: [(oldIndex: Int, newIndex: Int)]

    public static func == (lhs: StrokeDiffResult<Fingerprint>, rhs: StrokeDiffResult<Fingerprint>) -> Bool {
        lhs.removedIndices == rhs.removedIndices
            && lhs.addedIndices == rhs.addedIndices
            && lhs.matchedPairs.count == rhs.matchedPairs.count
            && zip(lhs.matchedPairs, rhs.matchedPairs).allSatisfy { $0.0 == $1.0 && $0.1 == $1.1 }
    }
}

public enum StrokeDiffer {
    /// Diffs previous tracked stroke fingerprints against the current PKDrawing stroke fingerprints.
    /// Preserves 1-to-1 matching even if two strokes happen to share a fingerprint.
    public static func diff<F: Hashable>(old: [F], new: [F]) -> StrokeDiffResult<F> {
        var availableOld: [F: [Int]] = [:]
        for (idx, fp) in old.enumerated() {
            availableOld[fp, default: []].append(idx)
        }

        var matchedOld = Set<Int>()
        var matchedPairs: [(oldIndex: Int, newIndex: Int)] = []
        var addedIndices: [Int] = []

        for (newIdx, fp) in new.enumerated() {
            if var queue = availableOld[fp], !queue.isEmpty {
                let oldIdx = queue.removeFirst()
                availableOld[fp] = queue
                matchedOld.insert(oldIdx)
                matchedPairs.append((oldIndex: oldIdx, newIndex: newIdx))
            } else {
                addedIndices.append(newIdx)
            }
        }

        let removedIndices = old.indices.filter { !matchedOld.contains($0) }
        return StrokeDiffResult(
            removedIndices: removedIndices,
            addedIndices: addedIndices,
            matchedPairs: matchedPairs
        )
    }
}

// MARK: - Static HTTP Routing Helpers (Pure Swift)

public enum LocalHTTPHelper {
    public static func parseRequestTarget(from rawRequest: String) -> (method: String, path: String)? {
        guard let firstLine = rawRequest.split(whereSeparator: { $0 == "\r" || $0 == "\n" }).first else {
            return nil
        }
        let parts = firstLine.split(separator: " ")
        guard parts.count >= 2 else { return nil }
        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1])
        let pathOnly = rawTarget.split(separator: "?", maxSplits: 1).first.map(String.init) ?? "/"
        let decoded = pathOnly.removingPercentEncoding ?? pathOnly
        return (method, decoded)
    }

    /// Resolves a URL path safely within `root`, rejecting directory traversal.
    public static func resolveFileURL(path: String, root: URL) -> URL? {
        let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
        let components = trimmed.split(separator: "/").map(String.init)
        if components.contains("..") || components.contains(".") {
            return nil
        }
        let relative = components.isEmpty ? "index.html" : components.joined(separator: "/")
        let candidate = root.appendingPathComponent(relative).standardizedFileURL
        let standardizedRoot = root.standardizedFileURL
        guard candidate.path == standardizedRoot.path || candidate.path.hasPrefix(standardizedRoot.path + "/") else {
            return nil
        }
        return candidate
    }

    public static func mimeType(for fileExtension: String) -> String {
        switch fileExtension.lowercased() {
        case "html", "htm": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "webmanifest": return "application/manifest+json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "ico": return "image/x-icon"
        case "wasm": return "application/wasm"
        case "txt": return "text/plain; charset=utf-8"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }

    public static func httpResponse(status: Int, reason: String, mimeType: String, body: Data, headOnly: Bool = false) -> Data {
        var header = "HTTP/1.1 \(status) \(reason)\r\n"
        header += "Content-Type: \(mimeType)\r\n"
        header += "Content-Length: \(body.count)\r\n"
        header += "Cache-Control: no-cache\r\n"
        header += "Connection: close\r\n"
        header += "\r\n"
        var data = Data(header.utf8)
        if !headOnly {
            data.append(body)
        }
        return data
    }

    public static func parseHTTPRequestHead(from data: Data) -> (method: String, target: String, headers: [(String, String)], bodyStartIndex: Int, contentLength: Int)? {
        let separator = Data([0x0D, 0x0A, 0x0D, 0x0A]) // \r\n\r\n
        guard let sepRange = data.range(of: separator) else { return nil }
        guard let headString = String(data: data[data.startIndex..<sepRange.lowerBound], encoding: .utf8) else {
            return nil
        }
        let lines = headString.components(separatedBy: "\r\n")
        guard let firstLine = lines.first else { return nil }
        let parts = firstLine.split(separator: " ")
        guard parts.count >= 2 else { return nil }
        let method = String(parts[0]).uppercased()
        let target = String(parts[1])

        var headers: [(String, String)] = []
        var contentLength = 0
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
            let value = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            headers.append((key, value))
            if key.lowercased() == "content-length", let n = Int(value), n >= 0 {
                contentLength = n
            }
        }
        let bodyStartOffset = data.distance(from: data.startIndex, to: sepRange.upperBound)
        return (method, target, headers, bodyStartOffset, contentLength)
    }

    /// Extracts and validates the HTTPS target URL from `/__sync_proxy?url=<encoded>`.
    public static func parseProxyTargetURL(from rawTarget: String) -> URL? {
        guard let comps = URLComponents(string: "http://127.0.0.1\(rawTarget)"),
              comps.path == "/__sync_proxy",
              let rawURL = comps.queryItems?.first(where: { $0.name == "url" })?.value,
              let target = URL(string: rawURL),
              target.scheme?.lowercased() == "https",
              target.host != nil else {
            return nil
        }
        return target
    }
}
