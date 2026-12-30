import Foundation
import XCTest
@testable import BridgeCore

final class BridgeCoreTests: XCTestCase {
    func testDecodesAllIncomingBridgeMessages() throws {
        let mountJSON = """
        {
          "type": "mount",
          "sheetId": "week-52",
          "rect": { "x": 260, "y": 88, "width": 764, "height": 680 },
          "obscured": false,
          "panX": -40,
          "panY": 120,
          "zoom": 0.75,
          "tool": "pen",
          "readOnly": false,
          "palette": {
            "pen": "#293534",
            "yellow": "rgba(245, 217, 108, 0.45)",
            "red": "rgba(240, 146, 146, 0.40)",
            "green": "rgba(148, 216, 168, 0.42)",
            "canvas": "#fbfaf7",
            "margin": "#f4f2ec",
            "marginPlace": "#e6efe9",
            "guide": "#e2dfd7",
            "dot": "#cdd1cb",
            "link": "#2e6f4e",
            "surface": "#ffffff",
            "hairline": "#e4e2dc",
            "ring": "#73ab8c",
            "dark": false
          },
          "strokes": [
            { "id": "s1", "ink": "pen", "color": "#2563eb", "order": 1, "points": [[120.5, 45.2, 4.5], [140.0, 50.0, 4.5]] },
            { "id": "s2", "ink": "pen", "order": 2, "points": [[10, 20, 1.45]] }
          ],
          "portals": [
            { "id": "p1", "y": 200, "title": "Встреча" }
          ]
        }
        """
        let decoded = try IncomingBridgeMessage.decode(from: mountJSON)
        guard case .mount(let payload) = decoded else {
            return XCTFail("Expected .mount message")
        }
        XCTAssertEqual(payload.sheetId, "week-52")
        XCTAssertEqual(payload.rect, BridgeRect(x: 260, y: 88, width: 764, height: 680))
        XCTAssertEqual(payload.strokes.count, 2)
        XCTAssertEqual(payload.strokes[0].ink, .pen)
        XCTAssertEqual(payload.strokes[0].color, "#2563eb")
        XCTAssertNil(payload.strokes[1].color)
        XCTAssertEqual(payload.portals, [BridgePortal(id: "p1", y: 200, title: "Встреча")])

        let frame = try IncomingBridgeMessage.decode(from: #"{"type":"frame","sheetId":"week-52","rect":{"x":0,"y":88,"width":1024,"height":680},"obscured":true}"#)
        guard case .frame(let f) = frame else { return XCTFail("Expected .frame") }
        XCTAssertTrue(f.obscured)

        let tool = try IncomingBridgeMessage.decode(from: #"{"type":"tool","sheetId":"week-52","tool":"eraser","readOnly":false}"#)
        guard case .tool(let t) = tool else { return XCTFail("Expected .tool") }
        XCTAssertEqual(t.tool, .eraser)

        let camera = try IncomingBridgeMessage.decode(from: #"{"type":"camera","sheetId":"week-52","panX":0,"panY":300,"zoom":1,"animated":true}"#)
        guard case .camera(let c) = camera else { return XCTFail("Expected .camera") }
        XCTAssertTrue(c.animated)
        XCTAssertEqual(c.panY, 300)

        let toggle = try IncomingBridgeMessage.decode(from: #"{"type":"togglePicker","sheetId":"week-52"}"#)
        guard case .togglePicker(let tp) = toggle else { return XCTFail("Expected .togglePicker") }
        XCTAssertEqual(tp.sheetId, "week-52")

        let appTheme = try IncomingBridgeMessage.decode(from: ##"{"type":"appTheme","dark":true,"topbarColor":"#2b2e2f"}"##)
        guard case .appTheme(let at) = appTheme else { return XCTFail("Expected .appTheme") }
        XCTAssertTrue(at.dark)
        XCTAssertEqual(at.topbarColor, "#2b2e2f")

        let unmount = try IncomingBridgeMessage.decode(from: #"{"type":"unmount","sheetId":"week-52"}"#)
        guard case .unmount(let u) = unmount else { return XCTFail("Expected .unmount") }
        XCTAssertEqual(u.sheetId, "week-52")
    }

    func testCameraAndContentOffsetRoundTrip() {
        let cameras: [NotebookCamera] = [
            NotebookCamera(panX: 0, panY: 0, zoom: 1.0),
            NotebookCamera(panX: -320.5, panY: 450.25, zoom: 0.5),
            NotebookCamera(panX: 1200, panY: 3200, zoom: 0.2),
            NotebookCamera(panX: 88, panY: 16, zoom: 0.85),
        ]
        for expected in cameras {
            let offset = NotebookCoordinateSpace.contentOffset(for: expected)
            let roundTripped = NotebookCoordinateSpace.camera(
                fromContentOffsetX: offset.x,
                offsetY: offset.y,
                zoomScale: expected.zoom
            )
            XCTAssertEqual(roundTripped.panX, expected.panX, accuracy: 0.0001)
            XCTAssertEqual(roundTripped.panY, expected.panY, accuracy: 0.0001)
            XCTAssertEqual(roundTripped.zoom, expected.zoom, accuracy: 0.0001)
        }
    }

    func testZoomClampingAndNegativePanYProtection() {
        let cam = NotebookCamera(panX: -100, panY: -50, zoom: 2.5)
        XCTAssertEqual(cam.panY, 0)
        XCTAssertEqual(cam.zoom, 1.0)
        XCTAssertEqual(NotebookCoordinateSpace.clampZoom(0.05), 0.2)
    }

    func testUnscaledHeightGrowth() {
        XCTAssertEqual(
            NotebookCoordinateSpace.requiredUnscaledHeight(currentHeight: 8192, maxWorldY: 2000),
            8192
        )
        XCTAssertEqual(
            NotebookCoordinateSpace.requiredUnscaledHeight(currentHeight: 8192, maxWorldY: 7000),
            12288
        )
    }

    func testCSSColorParsing() {
        let hex = RGBAColor.parse(css: "#293534")
        XCTAssertNotNil(hex)
        XCTAssertEqual(hex!.r, 0x29 / 255.0, accuracy: 0.001)
        XCTAssertEqual(hex!.g, 0x35 / 255.0, accuracy: 0.001)
        XCTAssertEqual(hex!.b, 0x34 / 255.0, accuracy: 0.001)
        XCTAssertEqual(hex!.a, 1.0, accuracy: 0.001)

        let rgba = RGBAColor.parse(css: "rgba(245, 217, 108, 0.45)")
        XCTAssertNotNil(rgba)
        XCTAssertEqual(rgba!.r, 245.0 / 255.0, accuracy: 0.001)
        XCTAssertEqual(rgba!.a, 0.45, accuracy: 0.001)

        let css4 = RGBAColor.parse(css: "rgb(41 53 52 / 50%)")
        XCTAssertNotNil(css4)
        XCTAssertEqual(css4!.a, 0.5, accuracy: 0.001)

        let srgb = RGBAColor.parse(css: "color(srgb 0.2 0.4 0.6 / 0.8)")
        XCTAssertNotNil(srgb)
        XCTAssertEqual(srgb!.r, 0.2, accuracy: 0.001)
        XCTAssertEqual(srgb!.b, 0.6, accuracy: 0.001)
        XCTAssertEqual(srgb!.a, 0.8, accuracy: 0.001)

        XCTAssertNil(RGBAColor.parse(css: "not-a-color"))

        XCTAssertTrue(RGBAColor(r: 0, g: 0, b: 0, a: 1).isMonochrome)
        XCTAssertTrue(RGBAColor(r: 0.95, g: 0.95, b: 0.94, a: 1).isMonochrome)
        XCTAssertFalse(RGBAColor(r: 0.145, g: 0.388, b: 0.922, a: 1).isMonochrome)
        XCTAssertEqual(RGBAColor(r: 0.145, g: 0.388, b: 0.922, a: 1).cssString, "#2563eb")
        XCTAssertEqual(RGBAColor(r: 1.0, g: 0.0, b: 0.0, a: 0.45).cssString, "rgba(255, 0, 0, 0.45)")
    }

    func testStrokeDifferHandlesAdditionsRemovalsAndDuplicates() {
        let diff1 = StrokeDiffer.diff(old: ["a", "b", "c"], new: ["a", "c", "d"])
        XCTAssertEqual(diff1.removedIndices, [1])
        XCTAssertEqual(diff1.addedIndices, [2])
        XCTAssertEqual(diff1.matchedPairs.count, 2)

        // Two identical fingerprints where one is erased
        let diff2 = StrokeDiffer.diff(old: ["x", "x", "y"], new: ["x", "y"])
        XCTAssertEqual(diff2.removedIndices, [1])
        XCTAssertEqual(diff2.addedIndices, [])
        XCTAssertEqual(diff2.matchedPairs.count, 2)
    }

    func testLocalHTTPHelperSecurityAndMimeTypes() {
        let root = URL(fileURLWithPath: "/tmp/listik-webapp")
        XCTAssertEqual(
            LocalHTTPHelper.resolveFileURL(path: "/", root: root)?.path,
            "/tmp/listik-webapp/index.html"
        )
        XCTAssertEqual(
            LocalHTTPHelper.resolveFileURL(path: "/assets/index.js", root: root)?.path,
            "/tmp/listik-webapp/assets/index.js"
        )
        XCTAssertNil(LocalHTTPHelper.resolveFileURL(path: "/../etc/passwd", root: root))
        XCTAssertNil(LocalHTTPHelper.resolveFileURL(path: "/assets/../../secret", root: root))

        let req = LocalHTTPHelper.parseRequestTarget(from: "GET /assets/app.js?v=123 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        XCTAssertEqual(req?.method, "GET")
        XCTAssertEqual(req?.path, "/assets/app.js")

        XCTAssertEqual(LocalHTTPHelper.mimeType(for: "wasm"), "application/wasm")
        XCTAssertEqual(LocalHTTPHelper.mimeType(for: "webmanifest"), "application/manifest+json; charset=utf-8")

        let resp = LocalHTTPHelper.httpResponse(status: 200, reason: "OK", mimeType: "text/plain", body: Data("hi".utf8))
        let text = String(decoding: resp, as: UTF8.self)
        XCTAssertTrue(text.hasPrefix("HTTP/1.1 200 OK\r\n"))
        XCTAssertTrue(text.hasSuffix("\r\n\r\nhi"))
    }

    func testLocalHTTPProxyParsingAndRequestHead() {
        let valid = LocalHTTPHelper.parseProxyTargetURL(from: "/__sync_proxy?url=https%3A%2F%2Fsync.example.com%2Fdocs%2Fabc%2Fkeyslot")
        XCTAssertEqual(valid?.absoluteString, "https://sync.example.com/docs/abc/keyslot")
        XCTAssertNil(LocalHTTPHelper.parseProxyTargetURL(from: "/__sync_proxy?url=http%3A%2F%2Fsync.example.com%2Fdocs"))
        XCTAssertNil(LocalHTTPHelper.parseProxyTargetURL(from: "/__sync_proxy?url=file%3A%2F%2F%2Fetc%2Fpasswd"))
        XCTAssertNil(LocalHTTPHelper.parseProxyTargetURL(from: "/other?url=https%3A%2F%2Fsync.example.com"))

        var raw = Data("PUT /__sync_proxy?url=https%3A%2F%2Fsync.example.com%2Fsnapshot HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer tok\r\nContent-Length: 4\r\n\r\n".utf8)
        let body = Data([0x01, 0x02, 0x03, 0x04])
        raw.append(body)
        let head = LocalHTTPHelper.parseHTTPRequestHead(from: raw)
        XCTAssertNotNil(head)
        XCTAssertEqual(head?.method, "PUT")
        XCTAssertEqual(head?.contentLength, 4)
        let start = raw.index(raw.startIndex, offsetBy: head!.bodyStartIndex)
        XCTAssertEqual(Data(raw[start...]), body)
        XCTAssertTrue(head!.headers.contains(where: { $0.0 == "Authorization" && $0.1 == "Bearer tok" }))
    }

    func testPencilToolPreferencesPersistenceAndNormalization() throws {
        var prefs = PencilToolPreferences()

        // Monochrome ink color normalizes to nil (theme-adaptive), while width persists.
        prefs.recordInking(
            inkTypeRawValue: "pen",
            width: 5.5,
            lightCanonicalColor: RGBAColor(r: 0.05, g: 0.05, b: 0.05, a: 1.0)
        )
        XCTAssertEqual(prefs.width(forInkType: "pen", defaultWidth: 2.9), 5.5, accuracy: 0.0001)
        XCTAssertNil(prefs.color(forInkType: "pen"))
        XCTAssertEqual(prefs.activeKind, .inking)
        XCTAssertEqual(prefs.activeInking?.inkTypeRawValue, "pen")
        XCTAssertNil(prefs.activeInking?.color)

        // Colored ink preserves light-canonical RGBA and its own per-tool width.
        let blue = RGBAColor(r: 0.14, g: 0.39, b: 0.92, a: 1.0)
        prefs.recordInking(inkTypeRawValue: "marker", width: 18.0, lightCanonicalColor: blue)
        XCTAssertEqual(prefs.width(forInkType: "pen", defaultWidth: 2.9), 5.5, accuracy: 0.0001)
        XCTAssertEqual(prefs.width(forInkType: "marker", defaultWidth: 26.0), 18.0, accuracy: 0.0001)
        XCTAssertEqual(prefs.color(forInkType: "marker"), blue)
        XCTAssertEqual(prefs.activeInking?.color, blue)

        // Invalid widths are ignored.
        prefs.recordInking(inkTypeRawValue: "pen", width: 0, lightCanonicalColor: blue)
        prefs.recordInking(inkTypeRawValue: "pen", width: .nan, lightCanonicalColor: blue)
        XCTAssertEqual(prefs.width(forInkType: "pen", defaultWidth: 2.9), 5.5, accuracy: 0.0001)

        // Switching to a monochrome color clears the stored custom color for that tool.
        prefs.recordInking(
            inkTypeRawValue: "marker",
            width: 14.0,
            lightCanonicalColor: RGBAColor(r: 1.0, g: 1.0, b: 1.0, a: 1.0)
        )
        XCTAssertEqual(prefs.width(forInkType: "marker", defaultWidth: 26.0), 14.0, accuracy: 0.0001)
        XCTAssertNil(prefs.color(forInkType: "marker"))

        // Switching to eraser or lasso updates activeKind without losing saved brush widths.
        prefs.recordEraser(isVector: false)
        XCTAssertEqual(prefs.activeKind, .bitmapEraser)
        XCTAssertEqual(prefs.width(forInkType: "pen", defaultWidth: 2.9), 5.5, accuracy: 0.0001)
        XCTAssertEqual(prefs.width(forInkType: "marker", defaultWidth: 26.0), 14.0, accuracy: 0.0001)

        prefs.recordLasso()
        XCTAssertEqual(prefs.activeKind, .lasso)
        XCTAssertEqual(prefs.width(forInkType: "pen", defaultWidth: 2.9), 5.5, accuracy: 0.0001)

        // JSON round-trip preserves full state.
        let encoded = try JSONEncoder().encode(prefs)
        let decoded = try JSONDecoder().decode(PencilToolPreferences.self, from: encoded)
        XCTAssertEqual(decoded, prefs)
    }

    func testPortalLayoutPreventsOverlap() {
        let sparse = PortalLayout.resolveTops([
            PortalVerticalLayoutInput(id: "b", anchorY: 200, height: 28),
            PortalVerticalLayoutInput(id: "a", anchorY: 50, height: 40),
        ])
        XCTAssertEqual(sparse["a"]!, 30, accuracy: 0.0001)
        XCTAssertEqual(sparse["b"]!, 186, accuracy: 0.0001)

        let tall = PortalLayout.resolveTops([
            PortalVerticalLayoutInput(id: "a", anchorY: 100, height: 90),
            PortalVerticalLayoutInput(id: "b", anchorY: 140, height: 28),
        ])
        XCTAssertEqual(tall["a"]!, 55, accuracy: 0.0001)
        XCTAssertEqual(tall["b"]!, 145 + PortalLayout.verticalGap, accuracy: 0.0001)

        let cascade = [
            PortalVerticalLayoutInput(id: "p3", anchorY: 36, height: 28),
            PortalVerticalLayoutInput(id: "p1", anchorY: 20, height: 52),
            PortalVerticalLayoutInput(id: "p2", anchorY: 28, height: 44),
            PortalVerticalLayoutInput(id: "p4", anchorY: 28, height: 32),
        ]
        let resolved = PortalLayout.resolveTops(cascade, gap: 4.0)
        let ordered = cascade.sorted { $0.anchorY != $1.anchorY ? $0.anchorY < $1.anchorY : $0.id < $1.id }
        for i in 1..<ordered.count {
            let prev = ordered[i - 1]
            let curr = ordered[i]
            XCTAssertGreaterThanOrEqual(resolved[curr.id]!, resolved[prev.id]! + prev.height + 4.0)
        }
    }
}
