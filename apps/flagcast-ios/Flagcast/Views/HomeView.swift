import SwiftUI

/// The app's home: scan the cart card (or type the codes), go back into a recent tournament, or sign in as a
/// golf pro or marshal. Matches public/golf/app/.
struct HomeView: View {
    @Environment(Router.self) private var router
    @State private var eventCode = ""
    @State private var cartCode = ""
    @State private var joinError: String?
    @State private var joining = false
    @State private var proEvent = ""
    @State private var pin = ""
    @State private var proError: String?
    @State private var signingIn = false
    @State private var scanning = false
    @State private var recents: [Recent] = []
    @State private var pros: [ProSignIn] = []
    @State private var serverSheet = false
    @State private var settings = false
    @State private var typing = false
    @State private var proOpen = false
    @State private var demoError: String?
    @State private var opening = false
    @State private var newRound = false
    @AppStorage("demoId") private var demoId = ""
    @State private var editing = false
    @State private var confirmAll = false
    /// the round the golfer tapped Leave on, waiting for the OK
    @State private var leaving: Recent?
    @FocusState private var focus: Field?
    enum Field { case event, cart, proEvent, pin }

    var body: some View {
        let live = current
        ScrollView {
            VStack(spacing: 0) {
                // the top: your round when you're in one, else the course photo with the big Scan button
                if let r = live { roundHero(r) } else { welcomeHero }
                VStack(spacing: 12) {
                    if typing { codesCard }
                    if live == nil {
                        Text("No cart card?").fcLabel().frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
                        // side by side, so the first page fits on one screen
                        HStack(alignment: .top, spacing: 10) {
                            choiceTile("flag.fill", "Start a round", "Any course, your own group", yellow: false) { newRound = true }
                            choiceTile("play.fill", opening ? "Opening…" : "Try a demo", demoError ?? "Watch a live sample tournament", yellow: true) { Task { await openDemo() } }
                                .disabled(opening)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                    } else {
                        moreCard
                    }
                    if !others.isEmpty || !pros.isEmpty { recentCard }
                    proCard
                    footer
                }
                .padding(.horizontal, 16)
                .padding(.top, 16)
                .padding(.bottom, 32)
                .frame(maxWidth: 520)
            }
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        // first page: the photo starts at the very top, behind the clock, logo and gear (no band above it)
        .ignoresSafeArea(.container, edges: live == nil ? .top : [])
        .background { VStack(spacing: 0) { Color.fcGreen.frame(height: 300); Color.fcPaper }.ignoresSafeArea() }
        // first page: the photo runs up behind the logo and gear (no band); during a round the bar goes green when the page scrolls
        .toolbarBackground(Color.fcGreen, for: .navigationBar)
        .toolbarBackground(live == nil ? Visibility.hidden : .automatic, for: .navigationBar)
        // first page: no bar at all; the logo and gear sit in the photo (iOS 26 would squeeze the logo into a 44pt circle)
        .toolbar(live == nil ? .hidden : .visible, for: .navigationBar)
        .toolbarColorScheme(.dark, for: .navigationBar)
        .onAppear { recents = Recents.all(); pros = ProSignIns.all() }
        .sheet(isPresented: $scanning) {
            ScannerSheet { text in
                guard let r = Codes.route(text) else { return false }
                scanning = false
                router.go(r)
                return true
            }
        }
        .sheet(isPresented: $newRound) {
            NewRoundView { id, code in
                newRound = false
                recents = Recents.all()
                router.go(.score(id: id, code: code))
            }
        }
        .sheet(isPresented: $serverSheet) { ServerSheet() }
        .confirmationDialog("Leave \(leaving?.name ?? "this tournament")?", isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }),
                            titleVisibility: .visible) {
            Button("Leave", role: .destructive) { if let r = leaving { forget(r.id) }; leaving = nil }
        } message: { Text("It comes off this phone. Your scores stay with the tournament, and your cart card brings it back.") }
        .sheet(isPresented: $settings, onDismiss: { recents = Recents.all() }) { PlayerSettingsView() }
        .toolbar {
            // during a round: the club's logo (or Flagcast's); the first page draws its own in the photo
            PillItem(placement: .topBarLeading) {
                if let r = current { BrandMark(brand: Cache.load(r.id)?.brand ?? Brand(), height: 18) }
            }
            PillItem(placement: .topBarTrailing) {
                Button { settings = true } label: { chip(Image(systemName: "gearshape.fill").font(.system(size: 17, weight: .semibold)).frame(width: 22, height: 22)) }.tint(.white).accessibilityLabel("Settings")
            }
            // the PIN pad has no return key: put the form's button above the keyboard
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                if focus == .proEvent || focus == .pin {
                    Button("Sign in") { Task { await signIn() } }.fontWeight(.semibold)
                } else {
                    Button("Open") { Task { await join() } }.fontWeight(.semibold)
                }
            }
        }
    }

    /// the round this phone last scored in, if it's still on, goes in its own card; the rest are listed below it
    private var current: Recent? {
        guard let r = recents.first(where: { !$0.code.isEmpty }), Recents.isCurrent(Cache.load(r.id)) else { return nil }
        return r
    }
    private var others: [Recent] {
        let first = current?.id
        return recents.filter { $0.id != first }
    }

    private func forget(_ id: String) {
        withAnimation(.snappy) {
            Recents.forget(id); recents = Recents.all()
            if others.isEmpty && pros.isEmpty { editing = false }
        }
    }

    /// a dark glass pill behind the logo and gear so they read over the photo (sized to the logo, not iOS 26's round bubble)
    private func chip(_ content: some View) -> some View {
        content.padding(.horizontal, 12).frame(minWidth: 44, minHeight: 44)
            .background(.ultraThinMaterial, in: Capsule())
            .background(Color.fcScrim.opacity(0.35), in: Capsule())
            .overlay(Capsule().stroke(Color.white.opacity(0.16)))
            .environment(\.colorScheme, .dark)
    }

    /// the status bar's height, since the first page runs under it
    private static var topInset: CGFloat {
        let w = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.isKeyWindow }
        return w?.safeAreaInsets.top ?? 54
    }

    /// First open (or no round today): a real course photo, the promise, and one big yellow button.
    private var welcomeHero: some View {
        VStack(alignment: .leading, spacing: 0) {
            // the Flagcast wordmark centred under the clock, masthead style, and the gear on the right (this page has no bar)
            ZStack {
                Image("Logo").resizable().scaledToFit().frame(width: 129, height: 48)
                    .shadow(color: .black.opacity(0.55), radius: 6, y: 2)
                    .accessibilityLabel("Flagcast").accessibilityAddTraits(.isHeader)
                HStack {
                    Spacer()
                    Button { settings = true } label: {
                        Image(systemName: "gearshape.fill").font(.system(size: 18, weight: .semibold)).foregroundStyle(.white)
                            .frame(width: 44, height: 44)
                            .background(.ultraThinMaterial, in: Circle())
                            .background(Color.fcScrim.opacity(0.35), in: Circle())
                            .overlay(Circle().stroke(Color.white.opacity(0.16)))
                            .environment(\.colorScheme, .dark)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Settings")
                }
            }
            .padding(.top, Self.topInset + 4)
            Spacer(minLength: 24)
            Text(Date.now.formatted(.dateTime.weekday(.wide).day().month(.wide)))
                .font(.caption.weight(.semibold)).tracking(1.4).textCase(.uppercase).foregroundStyle(Color.fcFlag)
                .shadow(color: .black.opacity(0.6), radius: 4)
            Text("Your round,\nlive.").font(FCType.display(50)).textCase(.uppercase).foregroundStyle(.white).lineSpacing(-8).padding(.top, 6)
            Text("Scores, GPS, the leaderboard and the par 3 cameras, on your phone.")
                .font(.callout).foregroundStyle(Color(UIColor(hex: 0xd4e1d8))).padding(.top, 8)
                .fixedSize(horizontal: false, vertical: true)
            scanButton("Scan your cart card").padding(.top, 18)
            typeLink.padding(.top, 10)
        }
        .padding(.horizontal, 20).padding(.bottom, 18)
        .frame(maxWidth: 520, alignment: .leading)
        // taller by about the clock and logo row, since the page now starts at the top of the screen
        .frame(maxWidth: .infinity, minHeight: 580, alignment: .bottom)
        .background {
            // the photo fills the top and fades into Flagcast green under the words
            GeometryReader { g in
                ZStack(alignment: .top) {
                    Color.fcGreen
                    Image("CourseHero").resizable().scaledToFill()
                        .frame(width: g.size.width, height: g.size.height * 0.78)
                        .clipped()
                    LinearGradient(stops: [.init(color: Color.fcScrim.opacity(0.4), location: 0), .init(color: .clear, location: 0.18),
                                           .init(color: .clear, location: 0.32), .init(color: Color.fcGreen.opacity(0.88), location: 0.55),
                                           .init(color: Color.fcGreen, location: 0.74)],
                                   startPoint: .top, endPoint: .bottom)
                }
            }
            .ignoresSafeArea(edges: .top)
            .accessibilityHidden(true)
        }
    }

    /// During a round: the club's photo, the tournament, where you are, and Back to your round.
    private func roundHero(_ r: Recent) -> some View {
        let s = Cache.load(r.id)
        let base = "golf:\(r.id):\(r.code)"
        let team: String? = Store.get("\(base):team", String?.none)
        let hole: Int? = Store.get("\(base):hole", Int?.none)
        let ln = s.flatMap { s in team.flatMap { t in Core.leaderboard(s, s.scores).first { $0.teamId == t } } }
        let stab = s?.format.isStableford ?? false
        return VStack(alignment: .leading, spacing: 0) {
            Spacer(minLength: 0)
            HStack {
                Label("Live now · your round", systemImage: "circle.fill").labelStyle(DotLabel())
                    .font(.system(size: 11, weight: .bold)).tracking(1.3).textCase(.uppercase).foregroundStyle(Color.fcFlag)
                Spacer()
                // done with it, or not playing: take it off this phone (scores stay with the tournament)
                Button { leaving = r } label: {
                    Label("Leave", systemImage: "xmark").font(.footnote.weight(.semibold))
                        .padding(.horizontal, 12).frame(height: 30)
                        .background(Color.black.opacity(0.35), in: Capsule())
                        .foregroundStyle(.white)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Leave \(r.name)")
                .accessibilityHint("Takes it off this phone. Scores stay with the tournament.")
            }
            Text(r.name).font(FCType.display(40)).textCase(.uppercase).foregroundStyle(.white).lineLimit(2).minimumScaleFactor(0.6).padding(.top, 4)
            HStack(spacing: 8) {
                glassStat("On", hole.map { "Hole \($0)" } ?? "Hole 1")
                if let ln, ln.played > 0 {
                    glassStat("Place", ln.pos.isEmpty ? "—" : ln.pos)
                    glassStat(stab ? "Points" : "Score", Core.fmtPar(ln.score, stab).replacingOccurrences(of: " pts", with: ""),
                              tint: !stab && ln.score < 0 ? Color(UIColor(hex: 0xff8a7e)) : .white)
                } else {
                    glassStat("Cart", r.code)
                }
            }
            .padding(.top, 14)
            Button { router.go(.score(id: r.id, code: r.code)) } label: {
                Label("Back to your round", systemImage: "chevron.right").labelStyle(TrailingIcon())
                    .font(.title3.weight(.bold)).frame(maxWidth: .infinity, minHeight: 60)
                    .foregroundStyle(Color.fcOnFlag)
                    .background(Color.fcFlag, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
            .buttonStyle(.plain)
            .padding(.top, 14)
            .contextMenu { Button("Remove", systemImage: "trash", role: .destructive) { forget(r.id) } }
        }
        .padding(.horizontal, 20).padding(.bottom, 20)
        .frame(maxWidth: 520, alignment: .leading)
        .frame(maxWidth: .infinity, minHeight: 420, alignment: .bottom)
        .background {
            ResumePhoto(state: s) { Color.clear }
                .overlay(LinearGradient(stops: [.init(color: Color.fcScrim.opacity(0.55), location: 0), .init(color: .clear, location: 0.28),
                                                .init(color: Color.fcScrim.opacity(0.2), location: 0.45), .init(color: Color.fcScrim.opacity(0.94), location: 1)],
                                        startPoint: .top, endPoint: .bottom))
                .ignoresSafeArea(edges: .top)
        }
    }

    private func glassStat(_ label: String, _ value: String, tint: Color = .white) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(label).font(.system(size: 10, weight: .semibold)).tracking(1).textCase(.uppercase).foregroundStyle(Color.fcOnGreenMuted)
            Text(value).font(FCType.display(30)).textCase(.uppercase).foregroundStyle(tint).lineLimit(1).minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(Color.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Color.white.opacity(0.18)))
    }

    private func scanButton(_ title: String) -> some View {
        Button { scanning = true } label: {
            Label(title, systemImage: "qrcode.viewfinder")
                .font(.title3.weight(.bold)).frame(maxWidth: .infinity, minHeight: 60)
                .foregroundStyle(Color.fcOnFlag)
                .background(Color.fcFlag, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityHint("Scan the QR code on your cart card")
    }

    private var typeLink: some View {
        Button(typing ? "Hide the codes" : "or type the codes") { withAnimation(.snappy) { typing.toggle() }; if typing { focus = .event } }
            .font(.subheadline.weight(.semibold)).foregroundStyle(.white.opacity(0.9)).frame(maxWidth: .infinity)
    }

    /// the tournament and cart codes, typed (opened from "or type the codes")
    private var codesCard: some View {
        VStack(spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                codeField("Tournament code", "ABCD2345", $eventCode, 8, .event)
                codeField("Cart code", "Optional", $cartCode, 6, .cart)
            }
            Button { Task { await join() } } label: { if joining { ProgressView() } else { Text("Open") } }
                .buttonStyle(.fcDark).disabled(joining)
            if let joinError { Text(joinError).font(.subheadline).foregroundStyle(Color.fcRed).accessibilityAddTraits(.isStaticText) }
        }
        .fcCard(padding: 16)
        .transition(.opacity)
    }

    /// a half-width card: icon on top, title, a line
    private func choiceTile(_ icon: String, _ title: String, _ sub: String, yellow: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                Image(systemName: icon).font(.system(size: 16, weight: .bold))
                    .frame(width: 38, height: 38)
                    .background(yellow ? Color.fcFlag : Color.fcGreen, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                    .foregroundStyle(yellow ? Color.fcOnFlag : Color.fcFlag)
                    .padding(.bottom, 12)
                Text(title).font(.headline).foregroundStyle(Color.fcInk).lineLimit(1).minimumScaleFactor(0.8)
                Text(sub).font(.footnote).foregroundStyle(Color.fcMuted).lineLimit(3).fixedSize(horizontal: false, vertical: true).padding(.top, 2)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(14)
            .background(Color.fcCard, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .shadow(color: Color.fcScrim.opacity(0.08), radius: 8, y: 3)
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    /// During a round: the other ways in, as one short list.
    private var moreCard: some View {
        VStack(spacing: 0) {
            listRow("qrcode.viewfinder", "Scan a different cart") { scanning = true }
            Divider().overlay(Color.fcLine)
            listRow("keyboard", typing ? "Hide the codes" : "Type the codes") { withAnimation(.snappy) { typing.toggle() }; if typing { focus = .event } }
            Divider().overlay(Color.fcLine)
            listRow("flag.fill", "Start a round") { newRound = true }
        }
        .padding(.horizontal, 14)
        .background(Color.fcCard, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .shadow(color: Color.fcScrim.opacity(0.08), radius: 8, y: 3)
    }

    private func listRow(_ icon: String, _ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).foregroundStyle(Color.fcGreen2).frame(width: 22)
                Text(title).font(.body.weight(.semibold)).foregroundStyle(Color.fcInk)
                Spacer()
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.fcMuted)
            }
            .frame(minHeight: 48).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func openDemo() async {
        demoError = nil
        opening = true; defer { opening = false }
        do {
            let d = try await API.demo()
            demoId = d.id
            let s = try await API.state(d.id)
            Recents.remember(id: d.id, name: s.name, code: d.code)
            router.go(.score(id: d.id, code: d.code))
        } catch {
            demoError = (error as? APIError)?.message ?? "That didn’t work. Try again."
        }
    }

    private var line: some View { Rectangle().fill(Color.fcLine).frame(height: 1) }

    private func codeField(_ label: String, _ placeholder: String, _ text: Binding<String>, _ max: Int, _ f: Field, secure: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.footnote).foregroundStyle(Color.fcMuted)
            Group {
                if secure { SecureField(placeholder, text: text).keyboardType(.numberPad) }
                else { TextField(placeholder, text: text).textInputAutocapitalization(.characters) }
            }
            .font(.title3.monospaced().weight(.medium))
            .autocorrectionDisabled()
            .focused($focus, equals: f)
            .submitLabel(f == .event ? .next : .go)
            .onSubmit {
                switch f {
                case .event: focus = .cart
                case .cart: Task { await join() }
                case .proEvent: focus = .pin
                case .pin: Task { await signIn() }
                }
            }
            .onChange(of: text.wrappedValue) { _, v in if v.count > max { text.wrappedValue = String(v.prefix(max)) } }
            .padding(12)
            .background(Color.fcPaper, in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.fcLine, lineWidth: 1.5))
            .accessibilityLabel(label)
        }
        .frame(maxWidth: .infinity)
    }

    private var recentCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Your tournaments").fcLabel()
                Spacer()
                Button(editing ? "Done" : "Edit") { withAnimation(.snappy) { editing.toggle() } }
                    .font(.subheadline.weight(.semibold)).tint(Color.fcPrimary)
                    .accessibilityHint(editing ? "" : "Remove old tournaments from this phone")
            }
            ForEach(pros) { p in
                let title = recents.first { $0.id == p.event }?.name ?? Cache.load(p.event)?.name ?? p.name
                recentRow(title: title, detail: p.role == "pro" ? "Golf pro" : "Marshal", icon: "person.badge.key",
                          removeLabel: "Sign out", onRemove: { withAnimation(.snappy) { ProSignIns.remove(p.id); pros = ProSignIns.all(); if others.isEmpty && pros.isEmpty { editing = false } } }) {
                    router.go(.pro(id: p.event))
                }
                .contextMenu { Button("Sign out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { ProSignIns.remove(p.id); pros = ProSignIns.all() } }
            }
            ForEach(others.prefix(editing ? 10 : 6)) { r in
                recentRow(title: r.name, detail: r.code.isEmpty ? "Leaderboard" : "Cart \(r.code)", icon: r.code.isEmpty ? "list.number" : "flag",
                          removeLabel: "Remove", onRemove: { forget(r.id) }) {
                    router.go(r.code.isEmpty ? .live(id: r.id) : .score(id: r.id, code: r.code))
                }
                .contextMenu { Button("Remove", systemImage: "trash", role: .destructive) { forget(r.id) } }
            }
            if editing {
                if others.count > 1 {
                    Button("Remove all", role: .destructive) { confirmAll = true }
                        .font(.body.weight(.semibold)).frame(maxWidth: .infinity).padding(.top, 4)
                }
                Text("This only forgets them on this phone. Scores stay with the tournament, and your cart card brings it back. Tournaments you haven’t opened in 30 days clear by themselves.")
                    .font(.footnote).foregroundStyle(Color.fcMuted)
            }
        }
        .fcCard(padding: 18)
        .confirmationDialog("Remove all your tournaments from this phone?", isPresented: $confirmAll, titleVisibility: .visible) {
            Button("Remove all", role: .destructive) {
                withAnimation(.snappy) {
                    let keep = current
                    Recents.forgetAll()
                    if let keep { Recents.remember(id: keep.id, name: keep.name, code: keep.code) }
                    recents = Recents.all()
                    if others.isEmpty && pros.isEmpty { editing = false }
                }
            }
        } message: { Text("Scores stay with each tournament.") }
    }

    private func recentRow(title: String, detail: String, icon: String, removeLabel: String, onRemove: @escaping () -> Void,
                           action: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            if editing {
                Button(action: onRemove) {
                    Image(systemName: "minus.circle.fill").font(.title2).symbolRenderingMode(.palette)
                        .foregroundStyle(.white, Color.fcRed)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(removeLabel) \(title)")
                .transition(.move(edge: .leading).combined(with: .opacity))
            }
            Button(action: action) {
                HStack(spacing: 12) {
                    Image(systemName: icon).foregroundStyle(Color.fcGreen2).frame(width: 24)
                    Text(title).font(.body.weight(.semibold)).foregroundStyle(Color.fcInk).lineLimit(1)
                    Spacer()
                    Text(detail).fcLabel()
                    if !editing { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.fcMuted) }
                }
                .padding(.horizontal, 12).frame(minHeight: 52)
                .background(Color.fcPaper, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.fcLine))
            }
            .buttonStyle(.plain)
            .disabled(editing)
        }
    }

    private var proCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { withAnimation(.snappy) { proOpen.toggle() } } label: {
                HStack(spacing: 4) {
                    Text("Golf pro or marshal?").foregroundStyle(Color.fcMuted)
                    Text(proOpen ? "Hide" : "Sign in with PIN").fontWeight(.semibold).foregroundStyle(Color.fcPrimary)
                }
                .font(.subheadline)
                .frame(maxWidth: .infinity, minHeight: 40)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if proOpen {
                VStack(spacing: 12) {
                    Text("Sign in with the PIN the tournament desk gave you.").font(.footnote).foregroundStyle(Color.fcMuted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    HStack(alignment: .top, spacing: 10) {
                        codeField("Tournament code", "", $proEvent, 8, .proEvent)
                        codeField("PIN", "", $pin, 8, .pin, secure: true)
                    }
                    Button { Task { await signIn() } } label: { if signingIn { ProgressView().tint(Color.fcOnGreen) } else { Text("Sign in") } }
                        .buttonStyle(.fcDark).disabled(signingIn)
                    if let proError { Text(proError).font(.subheadline).foregroundStyle(Color.fcRed) }
                }
                .fcCard(padding: 16)
            }
        }
    }

    private var footer: some View {
        VStack(spacing: 10) {
            // during a round the demo is a small link (it has its own row otherwise)
            if current != nil {
                Button { Task { await openDemo() } } label: {
                    if opening { ProgressView() } else { Label("Try a demo", systemImage: "play.fill") }
                }
                .font(.subheadline.weight(.semibold)).tint(Color.fcPrimary).disabled(opening)
                .accessibilityHint("Opens a sample tournament on a sample cart")
                if let demoError { Text(demoError).font(.footnote).foregroundStyle(Color.fcRed) }
            }
            Link("flagcast.app", destination: Server.production)
                .font(.footnote).foregroundStyle(Color.fcMuted)
                #if DEBUG
                .onLongPressGesture { serverSheet = true }
                #endif
        }
        .padding(.top, 6)
    }

    private func join() async {
        joinError = nil
        guard let id = Codes.eventId(eventCode) else { joinError = "The tournament code is 8 letters and numbers."; return }
        let code = cartCode.trimmingCharacters(in: .whitespaces)
        if !code.isEmpty && Codes.cart(code) == nil { joinError = "The cart code is 6 letters and numbers."; return }
        joining = true; defer { joining = false }
        do {
            let s = try await API.state(id)
            Recents.remember(id: id, name: s.name, code: Codes.cart(code) ?? "")
            focus = nil
            router.go(code.isEmpty ? .live(id: id) : .score(id: id, code: Codes.cart(code)!))
        } catch let e as APIError where e.status == 404 {
            joinError = "We couldn’t find that tournament. Check the code on your cart card."
        } catch {
            joinError = (error as? APIError)?.message ?? "That didn’t work. Try again."
        }
    }

    private func signIn() async {
        proError = nil
        guard let id = Codes.eventId(proEvent) else { proError = "The tournament code is 8 letters and numbers."; return }
        let p = pin.trimmingCharacters(in: .whitespaces)
        signingIn = true; defer { signingIn = false }
        do {
            let r = try await API.post(id, "pro", ["pin": p, "op": "hello"])
            PinStore.save(p, for: id)
            ProSignIns.save(ProSignIn(id: id, event: id, name: (r["name"] as? String) ?? "Golf pro", role: (r["role"] as? String) ?? "pro"))
            pin = ""; focus = nil
            router.go(.pro(id: id))
        } catch {
            proError = (error as? APIError)?.message ?? "That didn’t work. Try again."
        }
    }
}

/// Debug builds only: point the app at a local copy of the site.
struct ServerSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var text = UserDefaults.standard.string(forKey: Server.overrideKey) ?? ""
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("http://localhost:8787", text: $text).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                } header: { Text("Server") } footer: { Text("Empty uses \(Server.production.absoluteString). Debug builds only.") }
            }
            .navigationTitle("Server").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let t = text.trimmingCharacters(in: .whitespaces)
                        if t.isEmpty { UserDefaults.standard.removeObject(forKey: Server.overrideKey) } else { UserDefaults.standard.set(t, forKey: Server.overrideKey) }
                        dismiss()
                    }
                }
            }
        }
    }
}

/// The resume card's photo: the club's cover photo, else the course from above, with a dark fade for the words.
private struct ResumePhoto<Content: View>: View {
    var state: EventState?
    @ViewBuilder var content: Content
    @State private var photo: UIImage?
    var body: some View {
        ZStack(alignment: .bottomLeading) {
            LinearGradient(colors: [Color.fcGreen2, Color.fcGreen], startPoint: .topLeading, endPoint: .bottomTrailing)
                .overlay { if let photo { Image(uiImage: photo).resizable().aspectRatio(contentMode: .fill) } }
                .clipped()
            LinearGradient(colors: [Color.fcScrim.opacity(0.15), Color.fcScrim.opacity(0.85)], startPoint: .top, endPoint: .bottom)
            content
        }
        .frame(maxWidth: .infinity)
        .clipped()
        .task(id: state?.id ?? "") {
            guard let state else { return }
            if let p = await ClubPhoto.load(state.photos.coverURL) { photo = p } else { photo = await CoursePhoto.course(state) }
        }
    }
}

/// A small dot before the words ("● LIVE NOW").
struct DotLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) { configuration.icon.font(.system(size: 6)); configuration.title }
    }
}

/// A toolbar item that draws its own pill: on iOS 26 the system's round glass bubble is turned off, so the
/// Flagcast logo isn't squeezed into a circle.
struct PillItem<Content: View>: ToolbarContent {
    let placement: ToolbarItemPlacement
    @ViewBuilder let content: () -> Content
    var body: some ToolbarContent {
        if #available(iOS 26.0, *) {
            ToolbarItem(placement: placement) { content() }.sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: placement) { content() }
        }
    }
}
