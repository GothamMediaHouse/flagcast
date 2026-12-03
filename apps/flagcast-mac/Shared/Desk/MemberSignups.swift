import SwiftUI

// Member sign-ups (signup.js, the web desk's Teams → Member sign-ups): members sign themselves up for a tournament on
// its sign-up page (/g/<id>/join), on their own or as a team. They're in until the field is full, then on a waiting
// list. The club's settings save with the setup (DeskEvent.signup, Save); who signed up comes from desk op "signups",
// and Make groups (op "signupgroups") puts them on Teams with flights and cart numbers.
// Shared by the Mac Manager (Teams) and the iPhone and iPad Manager (Teams).

struct SignupSettings: Codable, Hashable {
    var on = false
    /// the last day to sign up (YYYY-MM-DD); '' = until the tournament
    var closes = ""
    /// most players (0 = no limit)
    var max = 0
    /// "any" (on their own or as a team), "solo", "team"
    var signUpAs = "any"
    /// players a group
    var size = 4
    var ghin = false, guests = true
    var note = ""
    enum CodingKeys: String, CodingKey { case on, closes, max, signUpAs = "as", size, ghin, guests, note }
    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        on = c.bool(.on, false); closes = c.str(.closes); max = c.int(.max, 0)
        let a = c.str(.signUpAs); signUpAs = ["solo", "team"].contains(a) ? a : "any"
        size = Swift.max(2, Swift.min(4, c.int(.size, 4))); ghin = c.bool(.ghin, false); guests = c.bool(.guests, true); note = c.str(.note)
    }
}

struct SignupPlayer: Decodable, Hashable {
    var name = "", index: Double? = nil, guest = false, email = ""
    enum CodingKeys: String, CodingKey { case name, index, guest, email }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = c.str(.name); index = c.num(.index); guest = c.bool(.guest, false); email = c.str(.email)
    }
}

/// one sign-up: a member on their own, or with their team
struct MemberSignup: Decodable, Hashable, Identifiable {
    var id = "", at: Double = 0, name = "", email = "", index: Double? = nil, ghin = ""
    var players: [SignupPlayer] = []
    var with = "", status = "in", team = ""
    enum CodingKeys: String, CodingKey { case id, at, name, email, index, ghin, players, with, status, team }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = c.str(.id); at = c.dbl(.at, 0); name = c.str(.name); email = c.str(.email); index = c.num(.index); ghin = c.str(.ghin)
        players = c.list(.players); with = c.str(.with); status = c.str(.status, "in"); team = c.str(.team)
    }
    var headcount: Int { 1 + players.count }
}

struct SignupTally: Decodable, Hashable {
    var playersIn = 0, wait = 0, teams = 0, solo = 0
    enum CodingKeys: String, CodingKey { case playersIn = "in", wait, teams, solo }
    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        playersIn = c.int(.playersIn, 0); wait = c.int(.wait, 0); teams = c.int(.teams, 0); solo = c.int(.solo, 0)
    }
}

/// the club's list (op "signups", and the answer to every change)
struct SignupList: Decodable, Hashable {
    var list: [MemberSignup] = [], tally = SignupTally(), left: Int? = nil
    enum CodingKeys: String, CodingKey { case list, tally, left }
    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        list = c.list(.list); tally = (try? c.decodeIfPresent(SignupTally.self, forKey: .tally)) ?? SignupTally(); left = c.num(.left).map { Int($0) }
    }
}

/// a group Make groups would add (op "signupgroups" { preview })
struct SignupGroup: Decodable, Hashable, Identifiable {
    var name = "", from: [String] = [], players: [SignupPlayer] = []
    var id: String { from.joined(separator: ",") + name }
    enum CodingKeys: String, CodingKey { case name, from, players }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = c.str(.name); from = (try? c.decodeIfPresent([String].self, forKey: .from)) ?? []; players = c.list(.players)
    }
}

enum Signups {
    static func decode<T: Decodable>(_ any: Any?, _ type: T.Type) -> T? {
        guard let any, let d = try? JSONSerialization.data(withJSONObject: any) else { return nil }
        return try? JSONDecoder().decode(T.self, from: d)
    }
    /// "12.4", "+2" for a plus handicap, "–" for none
    static func hi(_ v: Double?) -> String {
        guard let v else { return "–" }
        let s = v.truncatingRemainder(dividingBy: 1) == 0 ? String(Int(abs(v))) : String(format: "%.1f", abs(v))
        return v < 0 ? "+" + s : s
    }
    static func when(_ at: Double) -> String {
        let d = Date(timeIntervalSince1970: at / 1000), f = DateFormatter()
        f.dateFormat = Calendar.current.isDateInToday(d) ? "h:mm a" : "EEE d MMM"
        return f.string(from: d)
    }
}

/// Teams → Member sign-ups: the switch and settings (saved with Save), the sign-up link and poster, who signed up,
/// and Make groups. compact: the iPhone's narrow layout.
struct MemberSignupsPanel: View {
    @Bindable var doc: DeskDoc
    var compact = false
    @State private var data: SignupList?
    @State private var groups: [SignupGroup]?
    @State private var busy = false

    private var joinURL: URL { URL(string: "\(doc.base)/g/\(doc.id)/join")! }
    private var posterURL: URL { URL(string: "\(doc.base)/g/\(doc.id)/join#poster")! }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Member sign-ups").font(.system(size: 14, weight: .bold)).foregroundStyle(FC.ink)
                Spacer()
                Toggle("Let members sign up", isOn: $doc.ev.signup.on).toggleStyle(.switch).font(.system(size: 13, weight: .semibold)).fixedSize()
            }
            .padding(.horizontal, 16).padding(.vertical, 12)
            Divider().overlay(FC.hairline)
            VStack(alignment: .leading, spacing: 14) {
                Text("Members sign themselves up (on their own or as a team) from the tournament’s sign-up page, so you don’t have to type everyone in. They’re in straight away until the field is full, then on a waiting list. Make groups puts them on Teams with flights and cart numbers, ready for the cart cards and email invites.")
                    .font(.system(size: 13)).foregroundStyle(FC.muted).fixedSize(horizontal: false, vertical: true)
                if doc.ev.signup.on { settings; linkRow }
                list
            }
            .padding(16)
        }
        .background(FC.card)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(FC.line))
        .task(id: doc.id) { await reload() }
    }

    // ---- the settings (Save keeps them) ----
    private var closesOn: Binding<Bool> {
        Binding(get: { !doc.ev.signup.closes.isEmpty }, set: { on in
            doc.ev.signup.closes = on ? (doc.ev.date.isEmpty ? ISO8601DateFormatter.day.string(from: .now.addingTimeInterval(7 * 86_400)) : dayBefore(doc.ev.date, 7)) : ""
        })
    }
    private func dayBefore(_ d: String, _ n: Int) -> String {
        guard let x = ISO8601DateFormatter.day.date(from: d) else { return d }
        return ISO8601DateFormatter.day.string(from: x.addingTimeInterval(Double(-n) * 86_400))
    }
    private var closesDate: Binding<Date> {
        Binding(get: { ISO8601DateFormatter.day.date(from: doc.ev.signup.closes) ?? .now },
                set: { doc.ev.signup.closes = ISO8601DateFormatter.day.string(from: $0) })
    }
    @ViewBuilder private var settings: some View {
        let grid = compact ? [GridItem(.flexible())] : [GridItem(.flexible(), spacing: 18), GridItem(.flexible())]
        LazyVGrid(columns: grid, alignment: .leading, spacing: 12) {
            field("Sign-ups close") {
                HStack {
                    Toggle("On a set day", isOn: closesOn).fixedSize()
                    if !doc.ev.signup.closes.isEmpty { DatePicker("Last day", selection: closesDate, displayedComponents: .date).labelsHidden() }
                    else { Text("Up to the tournament").font(.system(size: 12)).foregroundStyle(FC.muted) }
                }
            }
            field("Most players (0 = no limit)") {
                TextField("No limit", value: $doc.ev.signup.max, format: .number).textFieldStyle(.roundedBorder).frame(maxWidth: 120)
            }
            field("Members sign up") {
                Picker("Members sign up", selection: $doc.ev.signup.signUpAs) {
                    Text("On their own or as a team").tag("any"); Text("On their own (the club makes the groups)").tag("solo"); Text("As a full or part team").tag("team")
                }.labelsHidden().fixedSize()
            }
            field("Players a group") {
                Picker("Players a group", selection: $doc.ev.signup.size) { Text("4").tag(4); Text("3").tag(3); Text("2").tag(2) }.labelsHidden().pickerStyle(.segmented).frame(maxWidth: 160)
            }
            field("Ask for") { Toggle("GHIN number (optional for them)", isOn: $doc.ev.signup.ghin) }
            field("Teams") { Toggle("Guests allowed in a team", isOn: $doc.ev.signup.guests) }
        }
        field("Note for players (entry fee, dress code…)") {
            TextField("Entry $95, pay in the pro shop", text: $doc.ev.signup.note).textFieldStyle(.roundedBorder)
        }
        if doc.dirty { Text("Save to put these on the sign-up page.").font(.system(size: 12, weight: .semibold)).foregroundStyle(FC.muted) }
    }
    private func field<C: View>(_ label: String, @ViewBuilder _ c: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.system(size: 12, weight: .semibold)).foregroundStyle(FC.muted)
            c()
        }
    }
    private var linkRow: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { linkText; Spacer(minLength: 8); linkButtons }
            VStack(alignment: .leading, spacing: 8) { linkText; HStack(spacing: 8) { linkButtons } }
        }
        .padding(10).background(FC.paper2).clipShape(RoundedRectangle(cornerRadius: 10))
    }
    private var linkText: some View {
        Text(joinURL.absoluteString.replacingOccurrences(of: "https://", with: "")).font(.system(size: 13, design: .monospaced)).textSelection(.enabled).lineLimit(2)
    }
    @ViewBuilder private var linkButtons: some View {
        ShareLink("Share link", item: joinURL)
        Link("Print QR poster", destination: posterURL)
        Link("Open the page", destination: joinURL)
    }

    // ---- who signed up ----
    @ViewBuilder private var list: some View {
        if let data, !data.list.isEmpty {
            let t = data.tally, todo = data.list.filter { $0.status == "in" && $0.team.isEmpty }.count
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: compact ? 2 : 4), spacing: 10) {
                number(doc.ev.signup.max > 0 ? "\(t.playersIn) of \(doc.ev.signup.max)" : "\(t.playersIn)", "players in" + (data.left.map { " · \($0) left" } ?? ""))
                number("\(t.teams)", "teams signed up"); number("\(t.solo)", "on their own"); number("\(t.wait)", "on the waiting list")
            }
            HStack(spacing: 8) {
                if doc.dirty { Text("Save your changes first.").font(.system(size: 13)).foregroundStyle(FC.muted) }
                else {
                    Button(todo > 0 ? "Make groups from \(todo) sign-up\(todo == 1 ? "" : "s")" : "Everyone who’s in is on Teams") { Task { await preview() } }
                        .buttonStyle(.borderedProminent).tint(FC.green).disabled(todo == 0 || busy)
                }
                Button("Refresh") { Task { await reload() } }.buttonStyle(.bordered)
            }
            if let groups { groupsBox(groups) }
            VStack(spacing: 0) {
                ForEach(data.list) { x in
                    row(x)
                    if x.id != data.list.last?.id { Divider().overlay(FC.hairline) }
                }
            }
            .background(FC.card).clipShape(RoundedRectangle(cornerRadius: 10)).overlay(RoundedRectangle(cornerRadius: 10).stroke(FC.line))
        } else if data != nil && doc.ev.signup.on {
            Text("Nobody has signed up yet. Share the link, or print the poster.").font(.system(size: 13)).foregroundStyle(FC.muted)
        }
    }
    private func number(_ v: String, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(v).font(FC.display(26)).foregroundStyle(FC.ink).lineLimit(1).minimumScaleFactor(0.6)
            Text(label).font(.system(size: 11)).foregroundStyle(FC.muted).lineLimit(1)
        }
        .padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
        .background(FC.paper2).clipShape(RoundedRectangle(cornerRadius: 10))
    }
    private func row(_ x: MemberSignup) -> some View {
        let onTeams = doc.ev.teams.contains { $0.id == x.team }
        let who = x.players.isEmpty ? (x.with.isEmpty ? "On their own" : "On their own · asked for \(x.with)")
            : "With " + x.players.map { $0.name + ($0.guest ? " (guest)" : "") }.joined(separator: ", ")
        return HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(x.name).font(.system(size: 14, weight: .semibold)).foregroundStyle(FC.ink)
                    tag(x, onTeams)
                }
                Text(who).font(.system(size: 13)).foregroundStyle(FC.ink).fixedSize(horizontal: false, vertical: true)
                Text(([x.email, x.ghin.isEmpty ? "" : "GHIN \(x.ghin)", "Index " + ([x.index] + x.players.map(\.index)).map(Signups.hi).joined(separator: " · "), Signups.when(x.at)]).filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.system(size: 12)).foregroundStyle(FC.muted).fixedSize(horizontal: false, vertical: true)
                if x.status == "out" && !x.team.isEmpty && onTeams {
                    Text("Cancelled after the groups were made: take them off Teams.").font(.system(size: 12, weight: .semibold)).foregroundStyle(FC.red)
                }
            }
            Spacer(minLength: 0)
            Menu {
                if x.status == "wait" { Button("Let in") { Task { await change(x, ["status": "in"]) } } }
                if x.status == "in" && x.team.isEmpty { Button("Move to the waiting list") { Task { await change(x, ["status": "wait"]) } } }
                if x.status != "out" && x.team.isEmpty { Button("Take off", role: .destructive) { Task { await change(x, ["status": "out"]) } } }
                if x.status == "out" { Button("Delete", role: .destructive) { Task { await change(x, ["remove": true]) } } }
            } label: { Image(systemName: "ellipsis.circle").font(.system(size: 17)) }
            .menuStyle(.button).buttonStyle(.borderless).fixedSize()
            .disabled(!x.team.isEmpty && x.status != "out")
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
    }
    @ViewBuilder private func tag(_ x: MemberSignup, _ onTeams: Bool) -> some View {
        let (t, fg, bg): (String, Color, Color) = x.status == "wait" ? ("WAITING LIST", Color(hex: 0x7a5a08), Color(hex: 0xfbeed0))
            : x.status == "out" ? ("CANCELLED", FC.muted, FC.paper2)
            : !x.team.isEmpty ? (onTeams ? "ON TEAMS" : "TEAM TAKEN OFF", onTeams ? Color(hex: 0x2f6b47) : FC.muted, onTeams ? Color(hex: 0xe3efe6) : FC.paper2)
            : ("IN", Color(hex: 0x7a5d00), Color(hex: 0xfbf1cc))
        Text(t).font(.system(size: 10, weight: .bold)).foregroundStyle(fg).padding(.horizontal, 7).padding(.vertical, 2).background(bg).clipShape(Capsule())
    }
    private func groupsBox(_ gs: [SignupGroup]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Add \(gs.count) group\(gs.count == 1 ? "" : "s") to Teams?").font(.system(size: 14, weight: .bold)).foregroundStyle(FC.ink)
            Text("Teams that signed up together stay together, open spots are filled, and players on their own go with who they asked for, then into groups with a mix of handicaps. Each group gets the next cart number and a flight from its handicaps\(doc.ev.flights.count > 1 ? " (\(doc.ev.flights.joined(separator: ", ")))" : ""). You can change anything on Teams afterwards.")
                .font(.system(size: 12)).foregroundStyle(FC.muted).fixedSize(horizontal: false, vertical: true)
            ForEach(gs) { g in
                (Text(g.name + "  ").bold() + Text(g.players.map { "\($0.name) \(Signups.hi($0.index))" }.joined(separator: ", ")))
                    .font(.system(size: 13)).foregroundStyle(FC.ink).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 10).padding(.vertical, 7).background(FC.paper2).clipShape(RoundedRectangle(cornerRadius: 8))
            }
            HStack(spacing: 8) {
                Button(busy ? "Adding…" : "Add \(gs.count) group\(gs.count == 1 ? "" : "s") to Teams") { Task { await addGroups() } }
                    .buttonStyle(.borderedProminent).tint(FC.green).disabled(busy)
                Button("Cancel") { groups = nil }.buttonStyle(.bordered)
            }
        }
        .padding(12).overlay(RoundedRectangle(cornerRadius: 10).stroke(FC.ink, lineWidth: 1.5))
    }

    // ---- the ops ----
    private func reload() async {
        if let r = try? await Net.desk(doc.id, doc.key, "signups"), let d = Signups.decode(r, SignupList.self) { data = d }
    }
    private func change(_ x: MemberSignup, _ extra: [String: Any]) async {
        var e = extra; e["id"] = x.id
        if let r = await doc.day("signup", e), let d = Signups.decode(r, SignupList.self) { data = d }
    }
    private func preview() async {
        if let r = await doc.day("signupgroups", ["preview": true]), let g = Signups.decode(r["groups"], [SignupGroup].self) { groups = g }
    }
    private func addGroups() async {
        busy = true; defer { busy = false }
        guard let r = await doc.day("signupgroups") else { return }
        if let d = Signups.decode(r, SignupList.self) { data = d }
        groups = nil
        await doc.load()
        let n = (r["added"] as? NSNumber)?.intValue ?? 0
        doc.flash("Added \(n) group\(n == 1 ? "" : "s") to Teams with cart numbers and flights. The cart cards are ready to print.")
    }
}
