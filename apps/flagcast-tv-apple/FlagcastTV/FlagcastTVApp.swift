import SwiftUI
import UIKit

/// Flagcast TV for Apple TV: the club's leaderboard screen. Native, because tvOS has no web views; it draws the same
/// pages as the web board (public/golf/board/) from the feed flagcast.app builds for TVs (tvfeed.js).
@main
struct FlagcastTVApp: App {
    @State private var store = TVStore()
    var body: some Scene {
        WindowGroup {
            Root(store: store)
                .onAppear { UIApplication.shared.isIdleTimerDisabled = true; store.start() }   // a club screen never sleeps
        }
    }
}

struct Root: View {
    @Bindable var store: TVStore
    @State private var options = false
    @State private var sure = false
    /// a club's own screen (not the code screen, not the demo): the clickpad or Play/Pause opens TV options
    private var clubScreen: Bool { !store.demo && (store.screen == .idle || store.screen == .live) }
    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            switch store.screen {
            case .starting: ProgressView().tint(Theme.dim)
            case .pairing: PairView(hello: store.hello, problem: store.problem) { store.watchDemo() }
            case .idle: if let n = store.now { optionsButton { IdleView(now: n) } }
            case .live: if let n = store.now, let f = n.feed { optionsButton { BoardView(feed: f, eventName: n.event?.name ?? "") } }
            }
            if store.offline {
                VStack { Spacer(); HStack { Text("Reconnecting…").font(.system(size: 22, design: .monospaced)).foregroundStyle(Theme.red)
                    .padding(.horizontal, 14).padding(.vertical, 6).background(.black.opacity(0.6), in: .rect(cornerRadius: 8)); Spacer() } }
                    .padding(40)
            }
        }
        .overlay(alignment: .bottomLeading) {
            if store.demo && store.screen == .live {
                // focusable, so the remote has something to press and Menu reaches onExitCommand
                Button { store.stopDemo() } label: {
                    Text("DEMO · CONNECT YOUR CLUB").font(Theme.mono(18, .semibold)).tracking(2).foregroundStyle(Color(hex: "1a1a10"))
                        .padding(.horizontal, 14).padding(.vertical, 6).background(Theme.flag, in: .rect(cornerRadius: 8))
                }
                .buttonStyle(.plain).padding(.leading, 46).padding(.bottom, 104)  // just above the board's bottom bar
            }
        }
        .overlay(alignment: .topLeading) {
            if store.hint && clubScreen {
                (Text("Press ") + Text(Image(systemName: "playpause.fill")).foregroundStyle(Theme.flag) + Text(" or the clickpad for TV options"))
                    .font(Theme.mono(22)).foregroundStyle(Theme.txt)
                    .padding(.horizontal, 22).padding(.vertical, 10).background(.black.opacity(0.72), in: .capsule)
                    .padding(.leading, 40).padding(.top, 30).transition(.opacity)
            }
        }
        .overlay(alignment: .top) {
            if let n = store.note {
                Label(n, systemImage: "checkmark").font(.system(size: 24)).foregroundStyle(Color(hex: "dff3e6"))
                    .padding(.horizontal, 24).padding(.vertical, 10).background(Color(hex: "173d2b"), in: .capsule)
                    .padding(.top, 34).transition(.opacity)
            }
        }
        .onPlayPauseCommand { if clubScreen { options = true } }
        .confirmationDialog(store.now.map { "\($0.tv.name) · \($0.club.name)" } ?? "This TV", isPresented: $options, titleVisibility: .visible) {
            Button("Pair a new code") { sure = true }
            Button("Reload screen") { store.reload() }
            Button("Close", role: .cancel) {}
        } message: { Text("To leave the app, press the TV button.") }
        .alert("Pair a new code?", isPresented: $sure) {
            Button("Pair a new code", role: .destructive) { Task { await store.leave() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This TV leaves \(store.now?.club.name.isEmpty == false ? store.now!.club.name : "its club") and comes off its TV list in the Manager. It will show a new code you can add to any club.")
        }
        .animation(.easeInOut(duration: 0.3), value: store.note)
        .animation(.easeInOut(duration: 0.3), value: store.hint)
        // Menu on the remote leaves the demo for the code screen (and nothing else: a club screen keeps playing)
        .onExitCommand(perform: store.demo ? { store.stopDemo() } : nil)
        .animation(.easeInOut(duration: 0.5), value: store.screen)
    }
}

extension Root {
    /// the whole club screen as one button: the clickpad opens TV options. No focus look, so the screen stays as it is.
    func optionsButton<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        Button { options = true } label: { content() }.buttonStyle(Bare())
    }
}
private struct Bare: ButtonStyle { func makeBody(configuration: Configuration) -> some View { configuration.label } }

enum Theme {
    static let bg = Color(hex: "0a120e"), panel = Color(hex: "0d1a14"), row = Color(hex: "10201a"), rule = Color(hex: "1d3328")
    static let txt = Color(hex: "eef3ec"), dim = Color(hex: "8fa596"), flag = Color(hex: "e8c547"), red = Color(hex: "ff6b5e"), green = Color(hex: "123628")
    // the board's new look (public/golf/board/): flag yellow chips with dark ink, the LIVE dot, ink on white tiles, cup colours
    static let onFlag = Color(hex: "1a1a10"), redDot = Color(hex: "c8312b"), ink = Color(hex: "1b1b1b")
    static let cupA = Color(hex: "ff8a80"), cupB = Color(hex: "8fb4ff"), cupABar = Color(hex: "c8312b"), cupBBar = Color(hex: "2f62c4")
    static func display(_ size: CGFloat) -> Font { .system(size: size, weight: .heavy).width(.condensed) }
    static func mono(_ size: CGFloat, _ w: Font.Weight = .medium) -> Font { .system(size: size, weight: w, design: .monospaced) }
}

extension Color {
    init(hex: String) {
        var v: UInt64 = 0; Scanner(string: hex.replacingOccurrences(of: "#", with: "")).scanHexInt64(&v)
        self.init(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
    }
    /// this colour moved part way to another (0…1): the board's tints of the club's colour
    func mix(_ other: Color, _ amount: Double) -> Color {
        let a = UIColor(self), b = UIColor(other)
        var r1: CGFloat = 0, g1: CGFloat = 0, b1: CGFloat = 0, a1: CGFloat = 0, r2: CGFloat = 0, g2: CGFloat = 0, b2: CGFloat = 0, a2: CGFloat = 0
        a.getRed(&r1, green: &g1, blue: &b1, alpha: &a1); b.getRed(&r2, green: &g2, blue: &b2, alpha: &a2)
        let t = CGFloat(amount)
        return Color(red: Double(r1 + (r2 - r1) * t), green: Double(g1 + (g2 - g1) * t), blue: Double(b1 + (b2 - b1) * t))
    }
    /// the club's accent, or Flagcast's flag yellow
    static func accent(_ hex: String) -> Color { hex.range(of: "^#?[0-9a-fA-F]{6}$", options: .regularExpression) != nil ? Color(hex: hex) : Theme.flag }
}
