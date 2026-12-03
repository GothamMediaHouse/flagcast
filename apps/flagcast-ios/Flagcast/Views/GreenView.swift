import SwiftUI
import MapKit

/// The green view: the satellite picture zoomed in on the hole's green, turned so you play into it from the bottom,
/// with its outline (OpenStreetMap), today's pin from the pin sheet, front / middle / back where your line crosses
/// the green, the bunkers round it, and tap anywhere to measure. Matches the web scorecard's green view (gpscard.js).
/// A hole the course map doesn't have shows the drawn green with today's pin, without yards.
struct GreenView: View {
    var state: EventState
    @State var hole: Int
    var onHole: (Int) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var loc = Locator.shared
    @State private var camera: MapCameraPosition = .automatic
    @State private var tap: GeoPoint?

    private var h: HoleMap? { state.map.holes[hole].flatMap { Geo.middle($0) != nil ? $0 : nil } }
    private var pin: PinSpot? { state.pinsheet[hole] }
    private var origin: (at: GeoPoint, me: Bool)? { h.flatMap { Geo.origin($0, loc.fix?.at) } }
    private var geo: Geo.GreenGeom? { h.flatMap { Geo.greenGeom($0, from: origin?.at, pin: pin) } }

    var body: some View {
        ZStack(alignment: .top) {
            if let h, let g = Geo.middle(h), let geo {
                MapReader { proxy in
                    Map(position: $camera, interactionModes: [.zoom, .pan]) { content(h, g, geo) }
                        .mapStyle(.imagery(elevation: .flat))
                        .mapControlVisibility(.hidden)
                        .onTapGesture { pt in
                            guard let c = proxy.convert(pt, from: .local) else { return }
                            let p = GeoPoint(c)
                            if let t = tap, let d = Geo.yds(t, p), d < 3 { tap = nil } else { tap = p }
                        }
                }
                .ignoresSafeArea()
                .onAppear { frame() }
                .onChange(of: hole) { _, _ in tap = nil; frame() }
                .onChange(of: origin?.me) { _, _ in frame() }
                .overlay(alignment: .top) { chips(geo).padding(.top, 74) }
                .overlay(alignment: .bottom) { numbers(geo).padding(.horizontal, 16).padding(.bottom, 10) }
            } else {
                Color(UIColor(hex: 0x0b1a12)).ignoresSafeArea()
                drawnGreen.padding(.top, 110)
            }
            topBar
        }
        .safeAreaInset(edge: .bottom) { footer }
        .preferredColorScheme(.dark)
        .onAppear { if loc.on { loc.resume() } }
    }

    // MARK: the map

    @MapContentBuilder
    private func content(_ h: HoleMap, _ g: GeoPoint, _ geo: Geo.GreenGeom) -> some MapContent {
        if !geo.gr.isEmpty {
            MapPolygon(coordinates: geo.gr.map(\.coordinate))
                .foregroundStyle(Color(red: 0.47, green: 0.86, blue: 0.55).opacity(0.10))
                .stroke(.white.opacity(0.7), lineWidth: 2)
        }
        // your line in, toward the pin (or the middle)
        let target = geo.pin ?? geo.c
        if let at = geo.at {
            let back = Geo.bearing(target, at)
            MapPolyline(coordinates: [Geo.offset(target, yards: min(150, Geo.yds(at, target) ?? 150), bearing: back).coordinate, target.coordinate])
                .stroke(.white.opacity(0.85), style: StrokeStyle(lineWidth: 2, dash: [7, 7]))
        }
        // front, middle and back where that line crosses the green
        ForEach(marks(geo), id: \.label) { m in
            Annotation("", coordinate: m.at.coordinate, anchor: .leading) {
                HStack(spacing: 8) {
                    Circle().fill(.white.opacity(m.label == "Middle" ? 0.7 : 1)).frame(width: m.label == "Middle" ? 7 : 10, height: m.label == "Middle" ? 7 : 10)
                        .shadow(color: .black.opacity(0.5), radius: 3)
                    if let y = m.yards { pill(m.label, "\(y)") }
                }
                .offset(x: -5)
            }
        }
        // bunkers and water round the green
        ForEach(h.hz.filter { (Geo.yds($0.p, g) ?? 999) < 45 }) { z in
            Annotation("", coordinate: z.p.coordinate) {
                VStack(spacing: 2) {
                    Circle().fill(Color(UIColor(hex: z.k == "water" ? 0x5fb4ff : 0xf2e2b0))).frame(width: 9, height: 9).overlay(Circle().stroke(.black.opacity(0.5), lineWidth: 1))
                    if let at = geo.at, let r = Geo.yds(at, z.p) {
                        Text("\(Int(jsRound(r)))\(z.c.flatMap { Geo.yds(at, $0) }.map { "–\(Int(jsRound($0)))" } ?? "")")
                            .font(.caption2.weight(.bold)).foregroundStyle(.white).shadow(color: .black.opacity(0.7), radius: 2)
                    }
                }
            }
        }
        // the flag: today's pin, else the middle
        Annotation("", coordinate: (geo.pin ?? g).coordinate, anchor: .bottomLeading) {
            Image(systemName: "flag.fill").font(.system(size: 30)).foregroundStyle(Color(UIColor(hex: 0xe0362c)).opacity(geo.pin == nil ? 0.6 : 1))
                .shadow(color: .black.opacity(0.5), radius: 3).offset(x: -4)
        }
        if let t = tap {
            Annotation("", coordinate: t.coordinate) {
                HStack(spacing: 6) {
                    Circle().stroke(.white, lineWidth: 2.5).frame(width: 18, height: 18).overlay(Circle().fill(.white).frame(width: 5, height: 5))
                    if let at = geo.at, let y = Geo.yds(at, t) {
                        Text("\(Int(jsRound(y))) yds").font(.system(size: 14, weight: .heavy)).monospacedDigit()
                            .padding(.horizontal, 9).padding(.vertical, 4).background(.white, in: Capsule()).foregroundStyle(Color(UIColor(hex: 0x123628)))
                            .shadow(color: .black.opacity(0.4), radius: 4, y: 2)
                    }
                }
                .offset(x: 30)
            }
        }
        if let me = loc.fix?.at {
            Annotation("", coordinate: me.coordinate) {
                Circle().fill(Color(UIColor(hex: 0x2f7bff))).frame(width: 15, height: 15).overlay(Circle().stroke(.white, lineWidth: 3))
            }
        }
    }

    private struct Mark { var label: String; var at: GeoPoint; var yards: Int? }
    private func marks(_ geo: Geo.GreenGeom) -> [Mark] {
        var out: [Mark] = []
        if let f = geo.f { out.append(Mark(label: "Front", at: f, yards: geo.yf)) }
        out.append(Mark(label: "Middle", at: geo.c, yards: geo.yc))
        if let b = geo.b { out.append(Mark(label: "Back", at: b, yards: geo.yb)) }
        return out
    }

    /// The green in the middle, a little above centre, turned so you play into it from the bottom; zoomed so the green
    /// (its outline, else front to back) fills most of the width.
    private func frame() {
        guard let h, let g = Geo.middle(h) else { return }
        let F = Geo.Frame(g)
        let pts = (h.gr.count >= 3 ? h.gr : [h.f, h.b].compactMap { $0 }).map(F.to)
        let across = max(36, 2 * max(16, pts.map { ($0.x * $0.x + $0.y * $0.y).squareRoot() }.max() ?? 16)) * 1.15
        let from = origin?.at, heading = from.map { Geo.bearing($0, g) } ?? 0
        // the camera's height in metres: ~7× the width to show (tuned the same way as the course view)
        let centre = Geo.offset(g, yards: across * 0.18 * Geo.YD, bearing: heading + 180)
        withAnimation(.easeInOut(duration: 0.4)) {
            camera = .camera(MapCamera(centerCoordinate: centre.coordinate, distance: across * 7, heading: heading, pitch: 0))
        }
    }

    // MARK: around the map

    private var topBar: some View {
        let H = state.course.holes.indices.contains(hole - 1) ? state.course.holes[hole - 1] : nil
        return HStack(spacing: 10) {
            Button { dismiss() } label: { Image(systemName: "xmark").font(.headline).frame(width: 40, height: 40).background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 8)) }
                .accessibilityLabel("Close")
            if let u = state.brand.logoURL { ClubLogo(url: u).frame(width: 34, height: 34).accessibilityHidden(true) }
            VStack(alignment: .leading, spacing: 2) {
                Text("Hole \(hole) · Green").font(FCType.display(24)).textCase(.uppercase).lineLimit(1).minimumScaleFactor(0.7)
                Text([H.map { "Par \($0.par)" }, pin.map { "Pin \($0.label.lowercased())" }].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption.monospaced()).foregroundStyle(Color(UIColor(hex: 0xa9bdb0)))
            }
            Spacer()
            Button { step(-1) } label: { Image(systemName: "chevron.left").font(.headline).frame(width: 40, height: 40).background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 8)) }
                .accessibilityLabel("Previous hole")
            Button { step(1) } label: { Image(systemName: "chevron.right").font(.headline).frame(width: 40, height: 40).background(.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 8)) }
                .accessibilityLabel("Next hole")
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(Color(UIColor(hex: 0x0b1a12)).opacity(0.92))
    }

    private func step(_ d: Int) {
        let ph = Core.playHoles(state), i = ph.firstIndex(of: hole) ?? 0
        hole = ph[(i + d + ph.count) % ph.count]
        onHole(d)
    }

    private func chips(_ geo: Geo.GreenGeom) -> some View {
        HStack {
            Label(origin?.me == true ? "From you\(loc.fix.map { " ±\($0.acc) yds" } ?? "")" : "From the tee", systemImage: origin?.me == true ? "location.fill" : "flag.2.crossed")
                .chip()
            Spacer()
            if let p = pin, !p.paces.isEmpty { Label(p.paces, systemImage: "flag.fill").chip() }
        }
        .padding(.horizontal, 12)
    }

    private func numbers(_ geo: Geo.GreenGeom) -> some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 0) {
                Text(geo.ypin != nil ? "To the pin" : "To the middle").font(.system(size: 11, weight: .heavy)).tracking(1.4).textCase(.uppercase)
                    .foregroundStyle(Color(UIColor(hex: 0xf0cf55)))
                Text((geo.ypin ?? geo.yc).map(String.init) ?? "—").font(FCType.display(60)).monospacedDigit().contentTransition(.numericText())
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 4) {
                if let z = geo.hz.first { line("\(z.carry != nil ? "Carry" : "Reach") \(z.name.lowercased())", z.carry ?? z.reach) }
                if let b = geo.yb { line("Over the green", b) }
                if let d = geo.deep { (Text("Green is ") + Text("\(d)").font(FCType.display(17)).foregroundColor(.white) + Text(" yds deep")).font(.footnote).foregroundStyle(Color(UIColor(hex: 0xa9bdb0))) }
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 18).padding(.vertical, 12)
        .background(Color(UIColor(hex: 0x0c1610)).opacity(0.9), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .accessibilityElement(children: .combine)
    }
    private func line(_ label: String, _ v: Int) -> some View {
        (Text("\(label) ") + Text("\(v)").font(FCType.display(17)).foregroundColor(.white)).font(.footnote).foregroundStyle(Color(UIColor(hex: 0xa9bdb0))).lineLimit(1)
    }

    private var footer: some View {
        HStack(spacing: 10) {
            Text(h == nil ? "" : tap != nil ? "Tap the spot again to clear it." : "Tap the green to measure to any spot.")
                .font(.footnote).foregroundStyle(Color(UIColor(hex: 0xcfdcd3))).frame(maxWidth: .infinity, alignment: .leading)
            if h != nil && !loc.on { Button("Use my GPS") { loc.start() }.buttonStyle(.fc(.plain, full: false)) }
            Button("Scorecard") { dismiss() }.buttonStyle(.fc(.dark, full: false))
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .background(Color(UIColor(hex: 0x0b1a12)).opacity(0.92))
        .overlay(alignment: .topTrailing) {
            Text(state.map.src == "osm" || !(h?.gr.isEmpty ?? true) ? "Course data © OpenStreetMap" : "").font(.system(size: 10)).foregroundStyle(.white.opacity(0.6)).padding(.trailing, 8).offset(y: -16)
        }
    }

    /// No course map for this hole: the drawn green with today's pin, and why there are no yards.
    private var drawnGreen: some View {
        VStack(spacing: 18) {
            GreenYards(y: nil, pin: pin, fromMe: false).frame(width: 300, height: 282)
            Text("\(pin.map { "Pin \($0.label.lowercased())\($0.paces.isEmpty ? "" : " · \($0.paces)"). " } ?? "")Yards show once the course map has this hole.")
                .font(.subheadline).foregroundStyle(Color(UIColor(hex: 0xa9bdb0))).multilineTextAlignment(.center).padding(.horizontal, 40)
        }
    }

    private func pill(_ small: String, _ big: String) -> some View {
        (Text(small.uppercased() + " ").font(.system(size: 10, weight: .heavy)).foregroundColor(Color(UIColor(hex: 0xa9bdb0)))
         + Text(big).font(.system(size: 16, weight: .heavy)).foregroundColor(.white))
            .monospacedDigit()
            .padding(.horizontal, 10).padding(.vertical, 4)
            .background(Color(red: 12 / 255, green: 22 / 255, blue: 16 / 255).opacity(0.86), in: Capsule())
            .shadow(color: .black.opacity(0.45), radius: 4, y: 1)
    }
}

private extension View {
    func chip() -> some View {
        self.font(.footnote.weight(.semibold)).foregroundStyle(.white).lineLimit(1)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(Color(UIColor(hex: 0x0c1610)).opacity(0.85), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}
