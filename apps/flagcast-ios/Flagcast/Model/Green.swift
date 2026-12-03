import Foundation

// The green view (matches public/golf/gps.js greenGeom / pinPoint): a close-up of the hole's green with its outline
// (HoleMap.gr, from OpenStreetMap), today's pin from the pin sheet as a point on it, and front / middle / back
// where your line to the pin crosses the green. Without an outline the map's front and back points stand in.

extension Geo {
    /// Flat x/y in metres round a point (x east, y north): fine at the size of a green.
    struct Frame {
        let o: GeoPoint, kx: Double, ky = 110574.0
        init(_ o: GeoPoint) { self.o = o; kx = 111320 * cos(o.lat * .pi / 180) }
        func to(_ p: GeoPoint) -> SIMD2<Double> { SIMD2((p.lng - o.lng) * kx, (p.lat - o.lat) * ky) }
        func back(_ q: SIMD2<Double>) -> GeoPoint { GeoPoint(lat: o.lat + q.y / ky, lng: o.lng + q.x / kx) }
    }

    /// Where the line a + t·d crosses the outline: every t, smallest first.
    static func crossings(_ a: SIMD2<Double>, _ d: SIMD2<Double>, _ poly: [SIMD2<Double>]) -> [Double] {
        var ts: [Double] = []
        var j = poly.count - 1
        for i in poly.indices {
            let p = poly[j], q = poly[i], e = q - p, den = d.x * e.y - d.y * e.x
            j = i
            if abs(den) < 1e-9 { continue }
            let t = ((p.x - a.x) * e.y - (p.y - a.y) * e.x) / den, u = ((p.x - a.x) * d.y - (p.y - a.y) * d.x) / den
            if u >= 0 && u <= 1 { ts.append(t) }
        }
        return ts.sorted()
    }

    private static func unit(_ v: SIMD2<Double>) -> SIMD2<Double> { let l = (v.x * v.x + v.y * v.y).squareRoot(); return l > 0 ? v / l : SIMD2(0, 1) }
    static let greenHalf = 11.0 // metres from the middle to the side, when there's no outline

    /// Today's pin as a point on the green: down the green from the front (paces on from the front edge when the sheet
    /// has them, else a quarter in from the front or back), then across (paces in from that side, else halfway out).
    static func pinPoint(_ h: HoleMap, _ p: PinSpot?) -> GeoPoint? {
        guard let p, ["F", "M", "B"].contains(p.d), let g = middle(h) else { return nil }
        let F = Frame(g), gr = h.gr.count >= 3 ? h.gr.map(F.to) : nil
        let f = h.f.map(F.to), b = h.b.map(F.to)
        let u: SIMD2<Double>
        if let f, let b { u = unit(b - f) } else if let f { u = unit(-f) } else if let b { u = unit(b) } else if let t = h.tee { u = unit(-F.to(t)) } else { u = SIMD2(0, 1) }
        var lo = f.map { $0.x * u.x + $0.y * u.y } ?? -12, hi = b.map { $0.x * u.x + $0.y * u.y } ?? 12
        if let gr { let ts = crossings(.zero, u, gr); if ts.count >= 2 { lo = ts[0]; hi = ts[ts.count - 1] } }
        let deep = max(4, hi - lo)
        let t = p.on > 0 ? lo + min(Double(p.on) / YD, deep - 1) : p.d == "F" ? lo + deep * 0.25 : p.d == "B" ? hi - deep * 0.25 : (lo + hi) / 2
        let base = u * t, v = SIMD2(u.y, -u.x) // v: to the right, looking from the front to the back
        var L = -greenHalf, R = greenHalf
        if let gr { let ts = crossings(base, v, gr); if ts.count >= 2 { L = ts[0]; R = ts[ts.count - 1] } }
        var s = 0.0
        if p.s == "L" { s = p.off > 0 ? min(L + Double(p.off) / YD, -0.5) : L / 2 }
        if p.s == "R" { s = p.off > 0 ? max(R - Double(p.off) / YD, 0.5) : R / 2 }
        return F.back(base + v * s)
    }

    struct GreenHazard: Identifiable { var id: String; var name: String; var k: String; var reach: Int; var carry: Int? }
    struct GreenGeom {
        var gr: [GeoPoint]
        var at: GeoPoint?
        var f: GeoPoint?, c: GeoPoint, b: GeoPoint?
        var pin: GeoPoint?
        var yf: Int?, yc: Int?, yb: Int?, ypin: Int?
        var deep: Int?
        var hz: [GreenHazard]
    }

    /// The green as seen from `from` (you, or the tee when nil).
    static func greenGeom(_ h: HoleMap, from: GeoPoint?, pin: PinSpot?) -> GreenGeom? {
        guard let g = middle(h) else { return nil }
        let F = Frame(g), at = from ?? h.tee, pp = pinPoint(h, pin)
        var f = h.f, b = h.b, c = g
        if let at, h.gr.count >= 3 {
            let a = F.to(at), d = unit(F.to(pp ?? g) - a)
            let ts = crossings(a, d, h.gr.map(F.to)).filter { $0 > 0 }
            if ts.count >= 2, let t0 = ts.first, let t1 = ts.last {
                f = F.back(a + d * t0); b = F.back(a + d * t1); c = F.back(a + d * ((t0 + t1) / 2))
            }
        }
        func r(_ p: GeoPoint?) -> Int? { guard let at, let p, let y = yds(at, p) else { return nil }; return Int(jsRound(y)) }
        let yb = r(b)
        let hz = h.hz.filter { (yds($0.p, g) ?? 999) < 45 }.compactMap { z -> GreenHazard? in
            guard let reach = r(z.p), let yb, reach <= yb + 10 else { return nil }
            return GreenHazard(id: z.id, name: z.n.isEmpty ? (hazardName[z.k] ?? "Hazard") : z.n, k: z.k, reach: reach, carry: r(z.c))
        }.sorted { $0.reach < $1.reach }
        return GreenGeom(gr: h.gr.count >= 3 ? h.gr : [], at: at, f: f, c: c, b: b, pin: pp, yf: r(f), yc: r(c), yb: yb, ypin: r(pp),
                         deep: f.flatMap { f in b.flatMap { yds(f, $0) } }.map { Int(jsRound($0)) }, hz: Array(hz.prefix(3)))
    }

    /// Yards to today's pin as a point on the green (the green view's sum), so every screen shows the same number.
    static func toPin(_ h: HoleMap, from: GeoPoint, pin: PinSpot?) -> Int? { pin == nil ? nil : greenGeom(h, from: from, pin: pin)?.ypin }
}
