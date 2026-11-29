import SwiftUI
import AVKit
import CoreImage.CIFilterBuiltins

/// Tournament day: the board, in the same look as the web board (public/golf/board/). The club owns the screen: its
/// colour (darkened by the server for white text) fills the top bar and tints the background, and its logo sits top
/// left. The pages play in turn, each for its seconds; the bottom bar shows the title sponsor, the ticker, what's next
/// and where we are in the loop. Takeovers (hole in one, a message, a sponsor moment) cover everything.
struct BoardView: View {
    let feed: Feed
    let eventName: String
    @State private var index = 0
    @State private var shownAt = Date()

    private var pages: [Page] { feed.pages.isEmpty ? [Page(k: "empty", text: "Scores will show here once the first group is out.")] : feed.pages }
    private var current: Page { pages[min(index, pages.count - 1)] }
    private var club: Color { Color(hex: feed.color ?? "1c4a37") }

    var body: some View {
        ZStack {
            Backdrop(club: club, plain: feed.bg == "black")
            VStack(spacing: 0) {
                header
                ZStack {
                    PageView(page: current, club: club).id(current.id).transition(.opacity)
                    if !feed.flash.isEmpty { flashBanner }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                footer
            }
        }
        .overlay { if let t = feed.take, Date().timeIntervalSince1970 * 1000 < t.until { TakeView(take: t, club: club) } }
        .animation(.easeInOut(duration: 0.6), value: current.id)
        .task(id: feed.pages.map(\.id).joined(separator: ",")) {
            // the pages changed (a new playlist, a forced page): keep going from the same kind of page if it's still there
            if index >= pages.count { index = 0 }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                if Date().timeIntervalSince(shownAt) >= max(4, current.secs ?? 12) { index = (index + 1) % max(1, pages.count); shownAt = Date() }
            }
        }
    }

    // the top bar: the club's logo, the tournament, the round, the clock and LIVE
    private var header: some View {
        HStack(spacing: 28) {
            ClubLogo(url: feed.flagcast ? nil : Server.url(feed.logo), height: feed.flagcast || feed.logo.isEmpty ? 62 : 88)
            VStack(alignment: .leading, spacing: 6) {
                Text(feed.title.uppercased()).font(Theme.display(54)).foregroundStyle(.white).lineLimit(1).minimumScaleFactor(0.6)
                if let s = feed.sub, !s.isEmpty { Text(s).font(.system(size: 21, weight: .medium)).foregroundStyle(.white.opacity(0.78)).lineLimit(1) }
            }
            Spacer(minLength: 20)
            TimelineView(.everyMinute) { c in
                HStack(spacing: 24) {
                    if let r = feed.round, !r.isEmpty { Text(r).font(Theme.display(30)).foregroundStyle(.white.opacity(0.85)) }
                    Text(c.date, style: .time).font(Theme.display(30)).foregroundStyle(.white)
                    HStack(spacing: 9) {
                        if !feed.locked { Circle().fill(Theme.redDot).frame(width: 12, height: 12) }
                        Text(feed.locked ? "FINAL" : "LIVE").font(.system(size: 22, weight: .heavy)).tracking(2)
                    }
                    .foregroundStyle(Theme.onFlag).padding(.horizontal, 14).padding(.vertical, 9).background(Theme.flag, in: .rect(cornerRadius: 6))
                }
            }
        }
        .padding(.horizontal, 46).frame(height: 134)
        .background(LinearGradient(colors: [club, club.mix(.black, 0.18)], startPoint: .top, endPoint: .bottom))
        .overlay(alignment: .bottom) { club.mix(.white, 0.22).frame(height: 4) }
    }

    // the bottom bar: who presents it, the ticker, what's next, a dot for each page
    private var footer: some View {
        HStack(spacing: 26) {
            if let s = feed.title_sponsor {
                HStack(spacing: 18) {
                    Text("PRESENTED BY").font(.system(size: 18, weight: .semibold)).tracking(2.6).foregroundStyle(Theme.dim)
                    SponsorTile(sponsor: s, height: 54, fontSize: 27)
                }
            }
            Ticker(text: feed.ticker).frame(maxWidth: .infinity)
            if pages.count > 1 {
                Text("Next: \(Self.name(pages[(index + 1) % pages.count]))").font(.system(size: 21)).foregroundStyle(Theme.dim).lineLimit(1)
                if pages.count <= 12 {
                    HStack(spacing: 9) {
                        ForEach(pages.indices, id: \.self) { i in
                            Capsule().fill(i == index ? Color.white : Color.white.opacity(0.25)).frame(width: i == index ? 38 : 12, height: 12)
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 46).frame(height: 84)
        .background(Color.black.opacity(0.45))
        .overlay(alignment: .top) { Theme.rule.frame(height: 1) }
    }

    /// what a page is called ("Next: Hole 7 camera")
    static func name(_ p: Page) -> String {
        switch p.k {
        case "lb": return p.matches != nil ? "Matches" : p.title ?? "Leaderboard"
        case "cam": return p.hole == 0 ? "Clubhouse camera" : "Hole \(p.hole ?? 0) camera"
        case "sponsor": return p.name ?? "Our sponsor"
        case "sponsors": return "Sponsors"
        case "phone": return "Live scores on your phone"
        case "contests": return "Contests"
        case "skins": return "Skins"
        case "fund": return "Fundraising"
        case "schedule": return "Today"
        default: return ""
        }
    }

    private var flashBanner: some View {
        VStack {
            Spacer()
            Text(feed.flash).font(.system(size: 44, weight: .bold)).foregroundStyle(Theme.onFlag).multilineTextAlignment(.center)
                .padding(.horizontal, 40).padding(.vertical, 22).frame(maxWidth: .infinity).background(Theme.flag)
        }
    }
}

/// the background: a dark tint of the club's colour, brightest top right (or plain black)
struct Backdrop: View {
    let club: Color
    var plain = false
    var body: some View {
        ZStack {
            Color(hex: "040706")
            if !plain {
                RadialGradient(colors: [club.opacity(0.62), club.opacity(0.22), .clear], center: UnitPoint(x: 0.85, y: 0), startRadius: 0, endRadius: 1700)
            }
        }
        .ignoresSafeArea()
    }
}

/// one page of the board
struct PageView: View {
    let page: Page
    let club: Color
    var body: some View {
        switch page.k {
        case "lb": if page.matches != nil { MatchesPage(page: page, club: club) } else { LeaderboardPage(page: page, club: club) }
        case "cam": CameraPage(page: page, club: club)
        case "sponsor": SponsorPage(sponsor: Sponsor(name: page.name ?? "", line: page.line, logo: page.logo ?? ""))
        case "sponsors": SponsorsPage(list: page.list ?? [])
        case "phone": PhonePage(url: page.url ?? "", text: page.text ?? "Live scores on your phone")
        case "contests": ContestsPage(page: page, club: club)
        case "skins": SkinsPage(page: page, club: club)
        case "fund": FundPage(page: page)
        case "schedule": SchedulePage(page: page)
        default: Text(page.text ?? "").font(.system(size: 40)).foregroundStyle(Theme.dim).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// a page's own title line: LEADERBOARD  FLIGHT A · NET            1 / 3
struct TitleLine<Right: View>: View {
    var title: String
    var kicker: String = ""
    @ViewBuilder var right: Right
    var body: some View {
        HStack(alignment: .lastTextBaseline, spacing: 26) {
            Text(title.uppercased()).font(Theme.display(78)).foregroundStyle(Theme.txt).lineLimit(1)
            if !kicker.isEmpty { Text(kicker.uppercased()).font(Theme.display(26)).tracking(3).foregroundStyle(Theme.dim).lineLimit(1) }
            Spacer(minLength: 10)
            right
        }
    }
}
extension TitleLine where Right == EmptyView {
    init(title: String, kicker: String = "") { self.init(title: title, kicker: kicker) { EmptyView() } }
}

/// a dark card on the board
struct BoardCard<Content: View>: View {
    var head: String = ""
    var side: String = ""
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !head.isEmpty || !side.isEmpty {
                HStack { Text(head.uppercased()); Spacer(); Text(side.uppercased()) }
                    .font(.system(size: 19, weight: .semibold)).tracking(2.6).foregroundStyle(Theme.dim)
            }
            content
        }
        .padding(.horizontal, 26).padding(.vertical, 22)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white.opacity(0.065), in: .rect(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(Theme.rule))
    }
}

/// a name and a number on one line, under a hairline
struct MiniRow: View {
    var name: String
    var value: String
    var color: Color = Theme.txt
    var body: some View {
        HStack { Text(name).font(.system(size: 26)).lineLimit(1); Spacer(); Text(value).font(Theme.display(32)).foregroundStyle(color) }
            .foregroundStyle(Theme.txt).padding(.vertical, 6)
            .overlay(alignment: .top) { Theme.rule.frame(height: 1) }
    }
}

/// big numbers side by side (aces, eagles, birdies)
struct Stats: View {
    var items: [(String, Int)]
    var size: CGFloat = 64
    var body: some View {
        HStack {
            ForEach(Array(items.enumerated()), id: \.offset) { i, x in
                if i > 0 { Spacer() }
                VStack(spacing: 2) {
                    Text("\(x.1)").font(Theme.display(size)).foregroundStyle(Theme.txt)
                    Text(x.0.uppercased()).font(.system(size: 17, weight: .medium)).tracking(1.8).foregroundStyle(Theme.dim)
                }
            }
        }
    }
}

struct LeaderboardPage: View {
    let page: Page
    let club: Color
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            TitleLine(title: page.title ?? "Leaderboard", kicker: page.sub ?? "") {
                if let s = page.sponsor { HStack(spacing: 14) { Text("PRESENTED BY").font(Theme.display(26)).tracking(3).foregroundStyle(Theme.dim); SponsorMark(sponsor: s, height: 58) } }
                else if (page.pages ?? 1) > 1 { Text("\(page.page ?? 1) / \(page.pages ?? 1)").font(Theme.display(26)).tracking(3).foregroundStyle(Theme.dim) }
            }
            HStack(alignment: .top, spacing: 38) {
                VStack(spacing: 6) {
                    HStack(spacing: 18) {
                        Text("POS").frame(width: 96, alignment: .leading)
                        Text(page.title == "Individuals" ? "PLAYER" : "TEAM").frame(maxWidth: .infinity, alignment: .leading)
                        Text(page.points == true ? "POINTS" : "TO PAR").frame(width: 142, alignment: .trailing)
                        Text("THRU").frame(width: 104, alignment: .trailing)
                    }
                    .font(.system(size: 19, weight: .semibold)).tracking(2.6).foregroundStyle(Theme.dim).padding(.horizontal, 22)
                    ForEach(Array((page.rows ?? []).enumerated()), id: \.offset) { i, r in row(r, i) }
                    Spacer(minLength: 0)
                }
                if let rail = page.rail { RailView(rail: rail).frame(width: 500) }
            }
            .padding(.top, 22)
        }
        .padding(.horizontal, 46).padding(.top, 30).padding(.bottom, 26)
    }
    private func row(_ r: Row, _ i: Int) -> some View {
        let lead = r.lead == true
        return HStack(spacing: 18) {
            Text(r.pos).font(Theme.display(44)).foregroundStyle(lead ? Theme.flag : Theme.dim).frame(width: 96, alignment: .leading)
            VStack(alignment: .leading, spacing: 1) {
                Text(r.name).font(.system(size: 37, weight: .bold)).foregroundStyle(Theme.txt).lineLimit(1)
                if !r.sub.isEmpty { Text(r.sub).font(.system(size: 19)).foregroundStyle(Theme.dim).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(r.score).font(Theme.display(50)).foregroundStyle(lead && r.under ? .white : r.under ? Theme.red : Theme.txt)
                .frame(minWidth: 116).padding(.vertical, 5).background(lead && r.under ? Theme.red : .clear, in: .rect(cornerRadius: 10))
                .frame(width: 142, alignment: .trailing)
            Text(r.thru).font(Theme.display(40)).foregroundStyle(Theme.txt.opacity(0.85)).frame(width: 104, alignment: .trailing)
        }
        .padding(.horizontal, 22).frame(maxHeight: 104)
        .background {
            if lead { LinearGradient(colors: [club.mix(.white, 0.1), club.opacity(0.35)], startPoint: .leading, endPoint: .trailing) }
            else { Color.white.opacity(i % 2 == 1 ? 0.075 : 0.045) }
        }
        .overlay(alignment: .leading) { if lead { Theme.flag.frame(width: 9) } }
        .clipShape(.rect(cornerRadius: 12))
    }
}

/// the leaderboard's side column: the field's numbers and the contests' leaders
struct RailView: View {
    let rail: Rail
    var body: some View {
        VStack(spacing: 20) {
            BoardCard(head: "The field today") { Stats(items: [("Aces", rail.aces), ("Eagles", rail.eagles), ("Birdies", rail.birdies)]) }
            ForEach(rail.contests, id: \.self) { c in
                BoardCard(head: c.label, side: "Hole \(c.hole)") {
                    Text(c.name).font(Theme.display(46)).foregroundStyle(Theme.txt).lineLimit(1)
                    Text(c.dist).font(Theme.display(42)).foregroundStyle(Theme.flag)
                }
            }
            Spacer(minLength: 0)
        }
    }
}

/// match play: the cup score as the headline, then wide match bars coloured by who's up
struct MatchesPage: View {
    let page: Page
    let club: Color
    var body: some View {
        VStack(spacing: 20) {
            if let c = page.cup { cupLine(c) }
            else { TitleLine(title: "Matches", kicker: page.sub ?? "") }
            let list = page.matches ?? []
            let rows = max(1, (list.count + 1) / 2)
            GeometryReader { g in
                let h = min(116, (g.size.height - CGFloat(rows - 1) * 14) / CGFloat(rows))
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 30), GridItem(.flexible(), spacing: 30)], spacing: 14) {
                    ForEach(Array(list.enumerated()), id: \.offset) { _, m in bar(m).frame(height: h) }
                }
            }
        }
        .padding(.horizontal, 46).padding(.top, 26).padding(.bottom, 26)
    }
    private func cupLine(_ c: Cup) -> some View {
        HStack(spacing: 36) {
            HStack(spacing: 26) { Text(c.a.uppercased()).font(Theme.display(58)); Text(c.A).font(Theme.display(118)) }
                .foregroundStyle(Theme.cupA).frame(maxWidth: .infinity, alignment: .trailing)
            VStack(spacing: 12) {
                ZStack {
                    GeometryReader { g in
                        HStack(spacing: 0) { Theme.cupABar.frame(width: g.size.width * c.share); Theme.cupBBar }
                            .clipShape(Capsule())
                    }
                    .frame(width: 540, height: 22)
                    Color.white.frame(width: 4, height: 42)
                }
                Text(c.note).font(.system(size: 22)).foregroundStyle(Theme.dim)
            }
            HStack(spacing: 26) { Text(c.B).font(Theme.display(118)); Text(c.b.uppercased()).font(Theme.display(58)) }
                .foregroundStyle(Theme.cupB).frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 38).padding(.vertical, 14)
        .background(Color.white.opacity(0.065), in: .rect(cornerRadius: 20))
    }
    private func bar(_ m: Match) -> some View {
        HStack(spacing: 0) {
            Text(m.a).font(.system(size: 32, weight: m.lo == "a" ? .semibold : .heavy)).foregroundStyle(m.lo == "a" ? Theme.dim : Theme.txt)
                .lineLimit(1).padding(.horizontal, 22).frame(maxWidth: .infinity, alignment: .leading)
            VStack(spacing: 4) {
                Text(m.text).font(Theme.display(48))
                Text(m.small.uppercased()).font(.system(size: 16, weight: .semibold)).tracking(1.4).opacity(0.85)
            }
            .foregroundStyle(m.col == "ld" ? Theme.onFlag : .white)
            .frame(width: 172).frame(maxHeight: .infinity)
            .background(m.col == "A" ? Theme.cupABar : m.col == "B" ? Theme.cupBBar : m.col == "ld" ? Theme.flag : Color.white.opacity(0.12))
            .overlay { if m.done { Rectangle().stroke(.white, lineWidth: 5) } }
            Text(m.b).font(.system(size: 32, weight: m.lo == "b" ? .semibold : .heavy)).foregroundStyle(m.lo == "b" ? Theme.dim : Theme.txt)
                .lineLimit(1).padding(.horizontal, 22).frame(maxWidth: .infinity, alignment: .trailing)
        }
        .background(Color.white.opacity(0.075)).clipShape(.rect(cornerRadius: 14))
    }
}

/// a camera full screen: the picture, a lower third in the club's colour, the hole's contests floating at the right
struct CameraPage: View {
    let page: Page
    let club: Color
    @State private var player = AVPlayer()
    @State private var playing = false
    private var title: String { (page.label ?? "").isEmpty ? (page.hole == 0 ? "Clubhouse" : "Hole \(page.hole ?? 0)") : page.label! }
    private var facts: String {
        if let f = page.facts, !f.isEmpty { return f }
        if !(page.pro ?? "").isEmpty { return "From \(page.pro!)’s iPhone" }
        return (page.par ?? 0) > 0 ? "\((page.yards ?? 0) > 0 ? "\(page.yards!) yds · " : "")Par \(page.par!)" : ""
    }
    var body: some View {
        ZStack {
            VideoPlayer(player: player).disabled(true).allowsHitTesting(false)
            if !playing { comingUp }
            LinearGradient(stops: [.init(color: .black.opacity(0.35), location: 0), .init(color: .clear, location: 0.22), .init(color: .clear, location: 0.55), .init(color: .black.opacity(0.55), location: 1)], startPoint: .top, endPoint: .bottom)
                .allowsHitTesting(false)
            VStack(alignment: .leading, spacing: 14) {
                Text("\((page.pro ?? "").isEmpty ? "LIVE" : "LIVE FROM THE PRO") · \(page.hole == 0 ? "CLUBHOUSE" : "HOLE \(page.hole ?? 0)")")
                    .font(.system(size: 21, weight: .heavy)).tracking(2.4).foregroundStyle(.white)
                    .padding(.horizontal, 16).padding(.vertical, 9).background(Theme.redDot, in: .rect(cornerRadius: 6))
                if let s = page.sponsor {
                    HStack(spacing: 12) { Text("CAM BY").font(.system(size: 19, weight: .semibold)).tracking(2); SponsorMark(sponsor: s, height: 38) }
                        .foregroundStyle(.white).padding(.horizontal, 14).padding(.vertical, 8).background(.black.opacity(0.6), in: .rect(cornerRadius: 6))
                }
                Spacer()
                lowerThird
            }
            .padding(.horizontal, 46).padding(.top, 30).padding(.bottom, 46)
            .frame(maxWidth: .infinity, alignment: .leading)
            if (page.contests ?? []).count > 0 || page.stats != nil { side }
        }
        .background(.black)
        // a phone that just went live isn't on Cloudflare for 10–30 seconds (the playlist answers 404) and a camera can
        // drop out: until it plays, and whenever it fails, try again every few seconds
        .task(id: page.url) {
            guard let u = URL(string: page.url ?? "") else { return }
            player.isMuted = true
            while !Task.isCancelled {
                if player.currentItem == nil || player.currentItem?.status == .failed {
                    let item = AVPlayerItem(url: u)
                    item.configuredTimeOffsetFromLive = CMTime(seconds: 3, preferredTimescale: 600)  // sit close to live
                    item.automaticallyPreservesTimeOffsetFromLive = true
                    player.replaceCurrentItem(with: item)
                    player.play()
                }
                playing = player.timeControlStatus == .playing
                try? await Task.sleep(for: .seconds(playing ? 4 : 1))
            }
        }
        .onDisappear { player.pause(); player.replaceCurrentItem(with: nil) }
    }
    private var comingUp: some View {
        ZStack {
            RadialGradient(colors: [club.mix(.white, 0.06), club.mix(.black, 0.6)], center: .center, startRadius: 0, endRadius: 1100)
            VStack(spacing: 22) {
                Circle().fill(Theme.redDot).frame(width: 30, height: 30)
                Text("COMING UP LIVE").font(Theme.display(116)).foregroundStyle(.white)
                Text("\(title) · the picture starts in a few seconds".uppercased()).font(.system(size: 26, weight: .semibold)).tracking(2).foregroundStyle(.white.opacity(0.8))
            }
        }
    }
    private var lowerThird: some View {
        HStack(spacing: 0) {
            HStack(spacing: 0) {
                Theme.flag.frame(width: 12)
                VStack(alignment: .leading, spacing: 6) {
                    Text(title.uppercased()).font(Theme.display(86)).foregroundStyle(.white).lineLimit(1).minimumScaleFactor(0.5)
                    if !facts.isEmpty { Text(facts).font(.system(size: 26)).foregroundStyle(.white.opacity(0.88)) }
                }
                .padding(.horizontal, 38).padding(.vertical, 20)
            }
            .background(club)
            if let hs = page.hole_sponsor {
                VStack(alignment: .leading, spacing: 6) {
                    Text("PRESENTED BY").font(.system(size: 18, weight: .bold)).tracking(2.6).opacity(0.6)
                    SponsorMark(sponsor: hs, height: 60, ink: Theme.ink)
                }
                .foregroundStyle(Theme.ink).padding(.horizontal, 34).frame(maxHeight: .infinity).background(.white)
            } else if (page.contests ?? []).isEmpty, let l = page.leader, !l.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("LEADER").font(.system(size: 18, weight: .bold)).tracking(2.6).opacity(0.6)
                    Text(l.uppercased()).font(Theme.display(46))
                }
                .foregroundStyle(Theme.ink).padding(.horizontal, 34).frame(maxHeight: .infinity).background(.white)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .shadow(color: .black.opacity(0.45), radius: 30, y: 18)
        .frame(maxWidth: 1200, alignment: .leading)
    }
    private var side: some View {
        HStack {
            Spacer()
            VStack(spacing: 18) {
                ForEach(page.contests ?? [], id: \.self) { c in
                    FloatCard(head: c.label, side: "Hole \(c.hole)") {
                        if let f = c.top.first {
                            HStack(alignment: .firstTextBaseline, spacing: 14) {
                                Text(f.name).font(Theme.display(54)).foregroundStyle(Theme.txt).lineLimit(1)
                                Text(f.dist).font(Theme.display(54)).foregroundStyle(Theme.flag)
                            }
                        } else { Text("No one yet").font(Theme.display(46)).foregroundStyle(Theme.dim) }
                        let note = [c.prize, c.sponsor].filter { !$0.isEmpty }.joined(separator: " · ")
                        if !note.isEmpty { Text(note).font(.system(size: 21)).foregroundStyle(Theme.dim) }
                        ForEach(Array(c.top.dropFirst().enumerated()), id: \.offset) { i, e in MiniRow(name: "\(i + 2) · \(e.name)", value: e.dist) }
                    }
                }
                if let st = page.stats {
                    FloatCard(head: "This hole today") { Stats(items: [("Aces", st.aces), ("Birdies", st.birdies), ("Pars", st.pars), ("Over", st.over)], size: 54) }
                }
                Spacer()
            }
            .frame(width: 500)
        }
        .padding(.horizontal, 46).padding(.top, 30).padding(.bottom, 46)
    }
}

/// a card floating over a camera picture
struct FloatCard<Content: View>: View {
    var head: String
    var side: String = ""
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack { Text(head.uppercased()); Spacer(); Text(side.uppercased()) }.font(.system(size: 19, weight: .semibold)).tracking(2.6).foregroundStyle(Theme.dim)
            content
        }
        .padding(.horizontal, 26).padding(.vertical, 22)
        .background(.ultraThinMaterial.opacity(0.5), in: .rect(cornerRadius: 18))
        .background(Color(hex: "060c0a").opacity(0.74), in: .rect(cornerRadius: 18))
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(.white.opacity(0.14)))
        .environment(\.colorScheme, .dark)
    }
}

/// contests: a card each, the leader's name and distance big
struct ContestsPage: View {
    let page: Page
    let club: Color
    var body: some View {
        let cards = page.cards ?? [], cols = cards.count <= 4 ? max(1, cards.count) : (cards.count + 1) / 2
        VStack(alignment: .leading, spacing: 24) {
            TitleLine(title: "Contests", kicker: "On the board now") {
                if page.own == true { Text("POINTS ONLY, NO WAGERING").font(Theme.display(26)).tracking(3).foregroundStyle(Theme.dim) }
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 30), count: cols), spacing: 30) {
                ForEach(cards, id: \.self) { c in card(c, short: cards.count > 4) }
            }
            Spacer(minLength: 0)
            if page.own == true { Text("Enter yours on the contest hole in the Flagcast app").font(.system(size: 23)).foregroundStyle(Theme.dim) }
        }
        .padding(.horizontal, 46).padding(.top, 30).padding(.bottom, 26)
    }
    private func card(_ c: Contest, short: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(c.label.uppercased()).font(Theme.display(42)).lineLimit(1)
                Spacer()
                Text("Hole \(c.hole)\(c.par > 0 ? " · par \(c.par)" : "")").font(.system(size: 22, weight: .semibold)).opacity(0.85)
            }
            .foregroundStyle(.white).padding(.horizontal, 26).padding(.vertical, 18)
            .background(LinearGradient(colors: [club.mix(.white, 0.12), club], startPoint: .topLeading, endPoint: .bottomTrailing))
            .overlay(alignment: .bottom) { Theme.flag.frame(height: 6) }
            VStack(alignment: .leading, spacing: 4) {
                if let f = c.top.first {
                    Text("LEADER").font(.system(size: 19, weight: .semibold)).tracking(2.6).foregroundStyle(Theme.dim)
                    Text(f.name).font(Theme.display(short ? 46 : 58)).foregroundStyle(Theme.txt).lineLimit(1)
                    Text(f.dist).font(Theme.display(short ? 60 : 80)).foregroundStyle(Theme.flag)
                } else { Text("No one on the board yet").font(Theme.display(42)).foregroundStyle(Theme.dim) }
                VStack(spacing: 0) { ForEach(Array(c.top.dropFirst().enumerated()), id: \.offset) { i, e in MiniRow(name: "\(i + 2) · \(e.name)", value: e.dist) } }.padding(.top, 18)
                let note = [c.prize, c.sponsor].filter { !$0.isEmpty }.joined(separator: " · ")
                if !note.isEmpty { Text(note).font(.system(size: 21)).foregroundStyle(Theme.dim).padding(.top, 8) }
            }
            .padding(26)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white.opacity(0.065)).clipShape(.rect(cornerRadius: 20))
        .overlay(RoundedRectangle(cornerRadius: 20).stroke(Theme.rule))
    }
}

/// skins: the holes as a scorecard, the carry and most skins beside them
struct SkinsPage: View {
    let page: Page
    let club: Color
    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            TitleLine(title: "Skins", kicker: "Gross")
            HStack(alignment: .top, spacing: 38) {
                let holes = page.holes ?? []
                Grid(horizontalSpacing: 15, verticalSpacing: 15) {
                    ForEach(0..<max(1, (holes.count + 8) / 9), id: \.self) { r in
                        GridRow { ForEach(holes.dropFirst(r * 9).prefix(9), id: \.self) { h in cell(h) } }
                    }
                }
                VStack(spacing: 20) {
                    if (page.carry ?? 1) > 1 {
                        BoardCard(head: "Carrying over") {
                            Text("\(page.carry ?? 1)").font(Theme.display(134)).foregroundStyle(Theme.flag)
                            Text("skins on the next win").font(.system(size: 29)).foregroundStyle(Theme.txt)
                        }
                    }
                    BoardCard(head: "Most skins") {
                        if (page.most ?? []).isEmpty { Text("No skins won yet").font(.system(size: 26)).foregroundStyle(Theme.txt) }
                        ForEach(page.most ?? [], id: \.self) { m in MiniRow(name: m.name, value: "\(m.n)") }
                    }
                    Spacer(minLength: 0)
                }
                .frame(width: 480)
            }
        }
        .padding(.horizontal, 46).padding(.top, 30).padding(.bottom, 26)
    }
    private func cell(_ h: SkinHole) -> some View {
        VStack(spacing: 8) {
            Text("\(h.n)").font(Theme.display(50)).foregroundStyle(h.state == "won" || h.state == "tied" ? Theme.txt : Theme.dim)
            Text(h.text).font(.system(size: 19, weight: h.state == "won" ? .bold : .regular)).foregroundStyle(h.state == "won" ? Theme.txt : Theme.dim)
                .multilineTextAlignment(.center).lineLimit(3).minimumScaleFactor(0.7)
        }
        .padding(8).frame(maxWidth: .infinity, maxHeight: .infinity)
        .background {
            if h.state == "won" { club.mix(.white, 0.1) }
            else if h.state == "open" { RoundedRectangle(cornerRadius: 14).strokeBorder(.white.opacity(0.16), style: StrokeStyle(lineWidth: 1.5, dash: [6, 5])) }
            else { Color.white.opacity(0.045) }
        }
        .overlay(alignment: .bottom) { if h.state == "won" { Theme.flag.frame(height: 8) } }
        .overlay(alignment: .topTrailing) { if h.state == "tied" { Text("↷").font(.system(size: 26)).foregroundStyle(Theme.flag).padding(8) } }
        .clipShape(.rect(cornerRadius: 14))
    }
}

struct FundPage: View {
    let page: Page
    var body: some View {
        VStack(spacing: 24) {
            Text((page.label ?? "Raised today").uppercased()).font(Theme.display(32)).tracking(4).foregroundStyle(Theme.dim)
            Text(page.amount ?? "").font(Theme.display(250)).foregroundStyle(Theme.flag)
            if let t = page.text, !t.isEmpty {
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Capsule().fill(.white.opacity(0.1))
                        Capsule().fill(LinearGradient(colors: [Theme.flag, Color(hex: "f2d97a")], startPoint: .leading, endPoint: .trailing)).frame(width: g.size.width * CGFloat(page.pct ?? 0) / 100)
                    }
                }
                .frame(width: 1340, height: 42)
                Text(t).font(.system(size: 36)).foregroundStyle(Theme.txt)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct SchedulePage: View {
    let page: Page
    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            TitleLine(title: "Today").padding(.bottom, 10)
            ForEach(page.items ?? [], id: \.self) { x in
                HStack(spacing: 38) {
                    Text(x.time).font(Theme.display(50)).foregroundStyle(Theme.flag).frame(width: 270, alignment: .leading)
                    Text(x.what).font(.system(size: 46, weight: .bold)).foregroundStyle(Theme.txt).lineLimit(1)
                    Spacer()
                }
                .padding(.horizontal, 38).frame(maxHeight: 116)
                .background(Color.white.opacity(0.075), in: .rect(cornerRadius: 15))
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 46).padding(.top, 30).padding(.bottom, 26)
    }
}

struct SponsorMark: View {
    let sponsor: Sponsor
    var height: CGFloat
    var ink: Color = Theme.txt
    var body: some View {
        if let u = URL(string: sponsor.logo), !sponsor.logo.isEmpty {
            AsyncImage(url: u) { $0.resizable().scaledToFit() } placeholder: { Text(sponsor.name).font(.system(size: height * 0.5, weight: .bold)).foregroundStyle(ink) }
                .frame(maxWidth: height * 3.2, maxHeight: height).accessibilityLabel(sponsor.name)
        } else {
            Text(sponsor.name.uppercased()).font(Theme.display(height * 0.62)).foregroundStyle(ink).lineLimit(1)
        }
    }
}

/// a sponsor on a white tile, so real logos look their best
struct SponsorTile: View {
    let sponsor: Sponsor
    var height: CGFloat
    var fontSize: CGFloat
    var body: some View {
        Group {
            if !sponsor.logo.isEmpty { SponsorMark(sponsor: sponsor, height: height * 0.78, ink: Theme.ink) }
            else { Text(sponsor.name.uppercased()).font(Theme.display(fontSize)).foregroundStyle(Theme.ink).lineLimit(1) }
        }
        .padding(.horizontal, 20).frame(height: height).background(.white, in: .rect(cornerRadius: 8))
    }
}

struct SponsorPage: View {
    let sponsor: Sponsor
    var body: some View {
        VStack(spacing: 38) {
            Text("THANK YOU TO OUR SPONSOR").font(Theme.display(30)).tracking(4).foregroundStyle(Theme.dim)
            Group {
                if !sponsor.logo.isEmpty { SponsorMark(sponsor: sponsor, height: 330, ink: Theme.ink) }
                else { Text(sponsor.name.uppercased()).font(Theme.display(134)).foregroundStyle(Theme.ink).lineLimit(1).minimumScaleFactor(0.4) }
            }
            .padding(.horizontal, 96).padding(.vertical, 58).background(.white, in: .rect(cornerRadius: 28))
            if let l = sponsor.line, !l.isEmpty { Text(l).font(.system(size: 42)).foregroundStyle(Theme.txt).multilineTextAlignment(.center) }
        }
        .padding(80).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// a wall of white tiles, the title sponsor across the top
struct SponsorsPage: View {
    let list: [Sponsor]
    var body: some View {
        let titles = list.filter { $0.title == true }, rest = list.filter { $0.title != true }
        let cols = rest.count <= 4 ? min(4, max(2, rest.count)) : rest.count <= 8 ? 4 : 5
        VStack(alignment: .leading, spacing: 26) {
            TitleLine(title: "Thank you to our sponsors")
            ForEach(titles, id: \.self) { s in tile(s, big: true).frame(maxHeight: 300) }
            if !rest.isEmpty {
                Grid(horizontalSpacing: 26, verticalSpacing: 26) {
                    ForEach(0..<((rest.count + cols - 1) / cols), id: \.self) { r in
                        GridRow {
                            ForEach(Array(rest.dropFirst(r * cols).prefix(cols)), id: \.self) { s in tile(s, big: false) }
                            ForEach(0..<(cols - min(cols, rest.count - r * cols)), id: \.self) { _ in Color.clear }
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 46).padding(.top, 30).padding(.bottom, 26)
    }
    private func tile(_ s: Sponsor, big: Bool) -> some View {
        ZStack(alignment: .bottom) {
            Group {
                if !s.logo.isEmpty { SponsorMark(sponsor: s, height: big ? 190 : 110, ink: Theme.ink) }
                else { Text(s.name.uppercased()).font(Theme.display(big ? 100 : 50)).foregroundStyle(Theme.ink).lineLimit(2).multilineTextAlignment(.center).minimumScaleFactor(0.5) }
            }
            .padding(.horizontal, 20).padding(.bottom, 30).frame(maxWidth: .infinity, maxHeight: .infinity)
            if let sp = s.spot, !sp.isEmpty { Text(sp.uppercased()).font(.system(size: 18, weight: .semibold)).tracking(2.6).foregroundStyle(Color(hex: "777777")).padding(.bottom, 16) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(.white, in: .rect(cornerRadius: 20))
    }
}

/// "Live scores on your phone": a QR code to the tournament's live page
struct PhonePage: View {
    let url: String
    let text: String
    var body: some View {
        HStack(spacing: 80) {
            if let img = QR.image(url) {
                Image(uiImage: img).interpolation(.none).resizable().frame(width: 530, height: 530)
                    .padding(24).background(.white, in: .rect(cornerRadius: 24)).accessibilityLabel("QR code for \(url)")
            }
            VStack(alignment: .leading, spacing: 28) {
                Text(text.uppercased()).font(Theme.display(116)).foregroundStyle(Theme.txt).lineLimit(3)
                Text("Point your phone’s camera at the code. No app needed: the leaderboard, par 3 cameras and replays.")
                    .font(.system(size: 38)).foregroundStyle(Theme.dim)
                Text(url.replacingOccurrences(of: "https://", with: "")).font(Theme.display(46)).foregroundStyle(Theme.flag)
            }
        }
        .padding(.horizontal, 80).frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

enum QR {
    static func image(_ s: String) -> UIImage? {
        let f = CIFilter.qrCodeGenerator(); f.message = Data(s.utf8); f.correctionLevel = "M"
        guard let out = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 12, y: 12)), let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}

/// hole in one, a message or a sponsor moment, over everything until it times out
struct TakeView: View {
    let take: Take
    let club: Color
    var body: some View {
        ZStack {
            Color(hex: "040706")
            RadialGradient(colors: [club.mix(.white, 0.08), club.opacity(0.25), .clear], center: UnitPoint(x: 0.5, y: 0.45), startRadius: 0, endRadius: 1300)
            VStack(spacing: 30) {
                if take.kind == "ace" { Text("HOLE IN ONE!").font(Theme.display(230)).foregroundStyle(Theme.flag) }
                else { Text("ANNOUNCEMENT").font(Theme.display(32)).tracking(9).foregroundStyle(Theme.flag) }
                if !take.text.isEmpty { Text(take.text).font(.system(size: take.kind == "ace" ? 60 : 110, weight: .heavy)).foregroundStyle(Theme.txt).multilineTextAlignment(.center).minimumScaleFactor(0.5) }
            }
            .padding(100)
        }
        .ignoresSafeArea()
    }
}

/// the ticker along the bottom: scrolls when it doesn't fit
struct Ticker: View {
    let text: String
    @State private var width: CGFloat = 0
    var body: some View {
        GeometryReader { g in
            TimelineView(.animation) { t in
                let speed = 90.0, span = Double(width + g.size.width)
                let x = width <= g.size.width - 40 ? 0 : g.size.width - CGFloat(t.date.timeIntervalSinceReferenceDate * speed).truncatingRemainder(dividingBy: CGFloat(span))
                Text(text).font(.system(size: 26, weight: .medium)).foregroundStyle(Theme.txt.opacity(0.9)).fixedSize()
                    .background(GeometryReader { tg in Color.clear.onAppear { width = tg.size.width } })
                    .offset(x: x).frame(maxHeight: .infinity)
            }
        }
        .clipped()
    }
}
