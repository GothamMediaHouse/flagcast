import XCTest
@testable import Flagcast

/// The green view's sums (Model/Green.swift) give the same yards as the website's (public/golf/gps.js greenGeom):
/// a round green 30 m across, the tee 150 m short of it. The numbers below come from gps.js (test/greenview.test.mjs
/// checks the same green there).
final class GreenTests: XCTestCase {
    static let json = #"{"tee":[39.9986434,-73],"f":[39.9998643,-73],"m":[40,-73],"b":[40.0001357,-73],"gr":[[40,-72.9998241],[40.0000351,-72.9998301],[40.0000678,-72.9998477],[40.0000959,-72.9998756],[40.0001175,-72.9999121],[40.000131,-72.9999545],[40.0001357,-73],[40.000131,-73.0000455],[40.0001175,-73.0000879],[40.0000959,-73.0001244],[40.0000678,-73.0001523],[40.0000351,-73.0001699],[40,-73.0001759],[39.9999649,-73.0001699],[39.9999322,-73.0001523],[39.9999041,-73.0001244],[39.9998825,-73.0000879],[39.999869,-73.0000455],[39.9998643,-73],[39.999869,-72.9999545],[39.9998825,-72.9999121],[39.9999041,-72.9998756],[39.9999322,-72.9998477],[39.9999649,-72.9998301]],"hz":[]}"#
    let hole = try! JSONDecoder().decode(HoleMap.self, from: Data(GreenTests.json.utf8))

    func testFromTheTeeWithABackLeftPin() throws {
        let g = try XCTUnwrap(Geo.greenGeom(hole, from: nil, pin: PinSpot(d: "B", s: "L", on: 22, off: 4)))
        XCTAssertEqual(hole.gr.count, 24)
        XCTAssertEqual([g.yf, g.yc, g.yb, g.ypin, g.deep], [152, 165, 177, 171, 24])
    }

    func testFromTheSideWithAFrontRightPin() throws {
        let g = try XCTUnwrap(Geo.greenGeom(hole, from: GeoPoint(lat: 39.9989148, lng: -73.0007036), pin: PinSpot(d: "F", s: "R")))
        XCTAssertEqual([g.yf, g.yc, g.yb, g.ypin, g.deep], [134, 147, 160, 143, 25])
    }

    func testNoOutlineUsesTheMapsFrontAndBack() throws {
        var h = hole; h.gr = []
        let g = try XCTUnwrap(Geo.greenGeom(h, from: nil, pin: PinSpot(d: "M", s: "L")))
        XCTAssertEqual([g.yf, g.yc, g.yb, g.ypin, g.deep], [148, 165, 181, 165, 33])
        XCTAssertNil(Geo.greenGeom(h, from: nil, pin: nil)?.ypin)
    }
}
