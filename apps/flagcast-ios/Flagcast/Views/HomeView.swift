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
    /// the Try a demo card: the golfer closed it (X), or this phone has been in a real tournament. A small link stays.
    @AppStorage("demoCardHidden") private var demoHidden = false
    @AppStorage("demoId") private var demoId = ""
    @State private var editing = false
    @State private var confirmAll = false
    @FocusState private var focus: Field?
    enum Field { case event, cart, proEvent, pin }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                hero
                // the round you're playing comes first, then one big Scan button, then the smaller choices
                VStack(spacing: 12) {
                    if let r = current { resumeCard(r) }
                    playCard
                    HStack(alignment: .top, spacing: 10) {
                        roundCard
                        if showDemoCard { demoCard.transition(.opacity) }
                    }
                    if !others.isEmpty || !pros.isEmpty { recentCard }
                    proCard
                    footer
                }
                .padding(.horizontal, 16)
                .padding(.top, 14)
                .padding(.bottom, 32)
                .frame(maxWidth: 520)
            }
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background { VStack(spacing: 0) { Color.fcGreen.frame(height: 140); Color.fcPaper }.ignoresSafeArea() }
        .toolbarBackground(.hidden, for: .navigationBar)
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
        .sheet(isPresented: $settings, onDismiss: { recents = Recents.all() }) { PlayerSettingsView() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { settings = true } label: { Image(systemName: "gearshape.fill") }.tint(.white).accessibilityLabel("Settings")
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

    private var hero: some View {
        VStack(alignment: .leading, spacing: 4) {
            Image("Logo").resizable().scaledToFit().frame(height: 26).accessibilityLabel("Flagcast")
            Text(Date.now.formatted(.dateTime.weekday(.wide).day().month(.wide)))
                .font(.caption.weight(.semibold)).tracking(1.4).textCase(.uppercase).foregroundStyle(Color.fcFlag).padding(.top, 12)
            Text(greeting).font(FCType.display(36)).textCase(.uppercase).foregroundStyle(.white).lineLimit(1).minimumScaleFactor(0.7)
        }
        .padding(.top, 8).padding(.bottom, 18).padding(.horizontal, 20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.fcGreen)
    }

    private var greeting: String {
        let h = Calendar.current.component(.hour, from: .now)
        return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"
    }

    private var playCard: some View {
        VStack(spacing: 10) {
            Button { scanning = true } label: {
                HStack(spacing: 12) {
                    Image(systemName: "qrcode.viewfinder").font(.system(size: 18, weight: .bold))
                        .frame(width: 34, height: 34).background(Color.fcFlag, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                        .foregroundStyle(Color.fcOnFlag)
                    Text("Scan a cart card").font(.title3.weight(.semibold))
                }
                .frame(maxWidth: .infinity, minHeight: 60)
                .foregroundStyle(Color.fcOnGreen)
                .background(Color.fcGreen, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityHint("Scan the QR code on your cart card")
            if typing {
                VStack(spacing: 12) {
                    HStack(alignment: .top, spacing: 10) {
                        codeField("Tournament code", "ABCD2345", $eventCode, 8, .event)
                        codeField("Cart code", "Optional", $cartCode, 6, .cart)
                    }
                    Button { Task { await join() } } label: { if joining { ProgressView() } else { Text("Open") } }
                        .buttonStyle(.fcPlain).disabled(joining)
                    if let joinError { Text(joinError).font(.subheadline).foregroundStyle(Color.fcRed).accessibilityAddTraits(.isStaticText) }
                }
                .fcCard(padding: 16)
            } else {
                Button("Type the codes instead") { withAnimation(.snappy) { typing = true }; focus = .event }
                    .font(.subheadline.weight(.semibold)).tint(Color.fcPrimary).frame(maxWidth: .infinity)
            }
        }
    }

    /// a small square choice: icon, title, one line
    private func tile(_ icon: String, _ title: String, _ sub: String, yellow: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Image(systemName: icon).font(.system(size: 16, weight: .bold))
                .frame(width: 38, height: 38)
                .background(yellow ? Color.fcFlag : Color.fcGreen, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .foregroundStyle(yellow ? Color.fcOnFlag : Color.fcFlag)
            Text(title).font(.headline).foregroundStyle(Color.fcInk).padding(.top, 10)
            Text(sub).font(.footnote).foregroundStyle(Color.fcMuted).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .fcCard(padding: 14)
    }

    /// A casual round: any course, the golfer's own group, no club or cart card (NewRoundView)
    private var roundCard: some View {
        Button { newRound = true } label: { tile("flag.fill", "Start a round", "Any course, your own group", yellow: false) }
            .buttonStyle(.plain)
            .accessibilityHint("GPS, scores and side games, no club needed")
    }

    /// the big card shows until the golfer closes it or joins a real tournament (one that isn't the demo)
    private var showDemoCard: Bool { !demoHidden && !recents.contains { $0.id != demoId } }

    /// No cart card (or Apple's reviewer): open the live Demo tournament on its sample cart, no code or sign-in
    private var demoCard: some View {
        Button { Task { await openDemo() } } label: {
            tile("play.fill", "Try a demo", demoError ?? "A live sample event", yellow: true)
                .overlay { if opening { ProgressView() } }
        }
        .buttonStyle(.plain).disabled(opening)
        .overlay(alignment: .topTrailing) {
            Button { withAnimation(.snappy) { demoHidden = true } } label: {
                Image(systemName: "xmark").font(.caption2.weight(.bold)).foregroundStyle(Color.fcMuted)
                    .frame(width: 28, height: 28).background(Color.fcMuted.opacity(0.12), in: Circle())
            }
            .buttonStyle(.plain)
            .padding(8)
            .accessibilityLabel("Hide Try a demo")
        }
        .accessibilityHint("Opens a sample tournament on a sample cart")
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

    /// The round this phone is playing: the club's photo and logo, the hole you're on, your place and score, Continue.
    private func resumeCard(_ r: Recent) -> some View {
        let s = Cache.load(r.id)
        let base = "golf:\(r.id):\(r.code)"
        let team: String? = Store.get("\(base):team", String?.none)
        let hole: Int? = Store.get("\(base):hole", Int?.none)
        let ln = s.flatMap { s in team.flatMap { t in Core.leaderboard(s, s.scores).first { $0.teamId == t } } }
        let stab = s?.format.isStableford ?? false
        return Button { router.go(.score(id: r.id, code: r.code)) } label: {
            VStack(spacing: 0) {
                ResumePhoto(state: s) {
                    VStack(alignment: .leading, spacing: 2) {
                        if let s { BrandMark(brand: s.brand, height: 16) }
                        Spacer(minLength: 0)
                        Label("Live now · your round", systemImage: "circle.fill").labelStyle(DotLabel())
                            .font(.system(size: 10.5, weight: .bold)).tracking(1.2).textCase(.uppercase).foregroundStyle(Color.fcFlag)
                        Text(r.name).font(FCType.display(26)).textCase(.uppercase).foregroundStyle(.white).lineLimit(1).minimumScaleFactor(0.6)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                }
                .frame(height: 118)
                HStack(spacing: 14) {
                    if let hole { stat("On", "Hole \(hole)") }
                    if let ln, ln.played > 0 {
                        stat("Place", ln.pos.isEmpty ? "—" : ln.pos)
                        stat(stab ? "Points" : "Score", Core.fmtPar(ln.score, stab).replacingOccurrences(of: " pts", with: ""), red: !stab && ln.score < 0)
                    } else if hole == nil {
                        stat("Cart", r.code)
                    }
                    Spacer(minLength: 4)
                    Text("Continue").font(.headline).fixedSize()
                        .padding(.horizontal, 16).frame(height: 44)
                        .background(Color.fcGreen, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .foregroundStyle(Color.fcOnGreen)
                }
                .padding(.horizontal, 14).padding(.vertical, 12)
            }
            .background(Color.fcCard)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .shadow(color: Color.fcScrim.opacity(0.12), radius: 10, y: 4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Back to your round, \(r.name)")
        .contextMenu { Button("Remove", systemImage: "trash", role: .destructive) { forget(r.id) } }
    }

    private func stat(_ label: String, _ value: String, red: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(label).fcLabel()
            Text(value).font(FCType.display(26)).textCase(.uppercase).foregroundStyle(red ? Color.fcRed : Color.fcInk).lineLimit(1).fixedSize()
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
            // the demo is always one tap away, once its card is out of the way
            if !showDemoCard {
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
