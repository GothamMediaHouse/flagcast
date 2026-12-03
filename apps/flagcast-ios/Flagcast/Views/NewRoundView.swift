import SwiftUI
import CoreImage.CIFilterBuiltins

/// Start a round: a casual round for the golfer's own group on any course, with no club or cart card (round.js on
/// the server, public/golf/app/round/ on the web). Find the course (or type it in with its pars), pick tees and holes,
/// add up to 4 players with an optional handicap index, and tee off. It plays in the usual scorecard, leaderboard,
/// GPS and side games screens.
struct NewRoundView: View {
    /// called with the new round's tournament id and cart code once it's made
    var started: (String, String) -> Void
    @Environment(\.dismiss) private var dismiss

    struct Found: Identifiable, Hashable { var id: String; var name: String; var city: String; var state: String }
    struct Tee: Identifiable, Hashable { var id: Int; var name: String; var women: Bool; var yards: Int }
    struct PlayerRow: Identifiable, Codable, Hashable { var id = UUID(); var name = ""; var index = "" }

    @State private var query = ""
    @State private var results: [Found] = []
    @State private var searchNote: String?
    @State private var searching = false
    @State private var course: Found?
    @State private var tees: [Tee] = []
    @State private var tee: Int?
    @State private var teesNote: String?
    @State private var typing = false
    @State private var typedName = ""
    @State private var pars = [4, 5, 4, 3, 4, 4, 3, 5, 4, 4, 3, 4, 5, 4, 4, 3, 4, 5]
    @State private var nine = ""
    @State private var show = "net"
    @State private var players: [PlayerRow] = NewRoundView.savedPlayers()
    @State private var error: String?
    @State private var starting = false
    @FocusState private var searchFocus: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    label("Course")
                    courseCard
                    if course != nil && !typing {
                        label("Tees")
                        if let teesNote { Text(teesNote).font(.subheadline).foregroundStyle(Color.fcMuted) }
                        else if tees.isEmpty { ProgressView().padding(.vertical, 6) }
                        else {
                            FlowLayout(spacing: 8) {
                                ForEach(tees) { t in Chip(title: t.name + (t.women ? " (W)" : "") + (t.yards > 0 ? "  \(t.yards.formatted())" : ""), on: tee == t.id) { tee = t.id } }
                            }
                        }
                    }
                    label("Holes")
                    HStack(spacing: 8) {
                        Chip(title: "18 holes", on: nine == "") { nine = "" }
                        Chip(title: "Front 9", on: nine == "front") { nine = "front" }
                        Chip(title: "Back 9", on: nine == "back") { nine = "back" }
                    }
                    label("Who’s playing")
                    playersCard
                    Text("Handicap index is optional. With it, the leaderboard shows net scores and the side games can give strokes.")
                        .font(.footnote).foregroundStyle(Color.fcMuted).padding(.horizontal, 4)
                    label("Leaderboard")
                    HStack(spacing: 8) {
                        Chip(title: "Net", on: show == "net") { show = "net" }
                        Chip(title: "Gross", on: show == "gross") { show = "gross" }
                    }
                    Text("Pick side games (skins, Wolf, Nassau, Stableford and more, for points) on the Games tab once you’re playing.")
                        .font(.footnote).foregroundStyle(Color.fcMuted).padding(.horizontal, 4).padding(.top, 2)
                    if let error { Text(error).font(.subheadline.weight(.semibold)).foregroundStyle(Color.fcRed).padding(.top, 8) }
                }
                .padding(16)
                .frame(maxWidth: 560)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Color.fcPaper)
            .safeAreaInset(edge: .bottom) {
                Button { Task { await start() } } label: {
                    if starting { HStack(spacing: 10) { ProgressView().tint(Color.fcOnGreen); Text("Setting up your round…") } } else { Text("Tee off") }
                }
                .buttonStyle(.fcDark).disabled(starting)
                .padding(.horizontal, 16).padding(.vertical, 10)
                .frame(maxWidth: 560).frame(maxWidth: .infinity)
                .background(Color.fcPaper)
            }
            .navigationTitle("New round").navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Color.fcGreen, for: .navigationBar).toolbarBackground(.visible, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.tint(Color.fcFlag) } }
            .task(id: query) { await search() }
        }
    }

    private func label(_ t: String) -> some View { Text(t).fcLabel().padding(.horizontal, 4).padding(.top, 12) }

    // ---- the course ----
    @ViewBuilder private var courseCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            if typing {
                TextField("Course name", text: $typedName).textFieldStyle(.roundedBorder).font(.body)
                Text("Tap a hole to change its par. If you’re at the course, allow location when asked, so GPS can find the holes.").font(.footnote).foregroundStyle(Color.fcMuted)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 5), count: 9), spacing: 5) {
                    ForEach(0..<18, id: \.self) { i in
                        Button { pars[i] = pars[i] >= 5 ? 3 : pars[i] + 1 } label: {
                            VStack(spacing: 0) {
                                Text("\(i + 1)").font(.system(size: 10)).foregroundStyle(Color.fcMuted)
                                Text("\(pars[i])").font(.headline)
                            }
                            .frame(maxWidth: .infinity).padding(.vertical, 5)
                            .background(Color.fcPaper, in: RoundedRectangle(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.fcLine, lineWidth: 1.5))
                        }
                        .buttonStyle(.plain).accessibilityLabel("Hole \(i + 1), par \(pars[i])")
                    }
                }
                Button("Find it in the list instead") { typing = false }.font(.subheadline.weight(.semibold)).tint(Color.fcPrimary)
            } else if let c = course {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(c.name).font(.headline)
                        Text([c.city, c.state].filter { !$0.isEmpty }.joined(separator: ", ")).font(.subheadline).foregroundStyle(Color.fcMuted)
                    }
                    Spacer()
                    Button("Change") { course = nil; tees = []; tee = nil; searchFocus = true }.font(.subheadline.weight(.semibold)).tint(Color.fcPrimary)
                }
            } else {
                TextField("Course name or town", text: $query).textFieldStyle(.roundedBorder).font(.body)
                    .autocorrectionDisabled().submitLabel(.search).focused($searchFocus)
                if searching { ProgressView() }
                if let searchNote { Text(searchNote).font(.subheadline).foregroundStyle(Color.fcMuted) }
                ForEach(results) { c in
                    Button { Task { await pick(c) } } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(c.name).font(.body.weight(.semibold)).foregroundStyle(Color.fcInk).multilineTextAlignment(.leading)
                            Text([c.city, c.state].filter { !$0.isEmpty }.joined(separator: ", ")).font(.footnote).foregroundStyle(Color.fcMuted)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(11)
                        .background(Color.fcPaper, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                }
                Button("Can’t find it? Type it in") { typedName = typedName.isEmpty ? query : typedName; typing = true }
                    .font(.subheadline.weight(.semibold)).tint(Color.fcPrimary)
            }
        }
        .fcCard(padding: 14)
    }

    private func search() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard q.count >= 3 else { results = []; searchNote = nil; return }
        try? await Task.sleep(for: .milliseconds(450)) // wait for the typing to stop (a new letter cancels this)
        if Task.isCancelled { return }
        searching = true; defer { searching = false }
        do {
            let list = try await API.courses(q)
            if Task.isCancelled { return }
            results = list.prefix(8).compactMap { j in
                let id = (j["id"] as? String) ?? (j["id"] as? Int).map(String.init) ?? ""
                return id.isEmpty ? nil : Found(id: id, name: (j["name"] as? String) ?? "Course", city: (j["city"] as? String) ?? "", state: (j["state"] as? String) ?? "")
            }
            searchNote = results.isEmpty ? "No course by that name. Try the town, or type it in." : nil
        } catch {
            if Task.isCancelled { return }
            results = []; searchNote = ((error as? APIError)?.message ?? "The course lookup didn’t answer.") + " You can type it in instead."
        }
    }

    private func pick(_ c: Found) async {
        course = c; tees = []; tee = nil; teesNote = nil
        do {
            let j = try await API.course(c.id)
            guard course == c else { return }
            let list = ((j["tees"] as? [[String: Any]]) ?? []).enumerated().compactMap { i, t -> Tee? in
                guard ((t["holes"] as? [Any]) ?? []).count >= 9 else { return nil }
                return Tee(id: i, name: (t["name"] as? String) ?? "Tees", women: (t["women"] as? Bool) ?? false, yards: (t["yards"] as? Int) ?? 0)
            }
            if list.isEmpty { teesNote = "This course has no scorecard in the lookup. Type it in instead."; return }
            // the men's tees nearest 6,400 yards to start (most golfers' tees), as the server picks for a club
            let men = list.filter { !$0.women }
            tee = (men.isEmpty ? list : men).min { abs(($0.yards > 0 ? $0.yards : 6400) - 6400) < abs(($1.yards > 0 ? $1.yards : 6400) - 6400) }?.id
            tees = list
        } catch {
            teesNote = ((error as? APIError)?.message ?? "The course lookup didn’t answer.") + " You can type it in instead."
        }
    }

    // ---- players: up to 4, remembered on this phone for the next round ----
    private var playersCard: some View {
        VStack(spacing: 8) {
            ForEach($players) { $p in
                HStack(spacing: 8) {
                    TextField(players.first?.id == p.id ? "Your name" : "Player name", text: $p.name).textFieldStyle(.roundedBorder)
                        .textContentType(players.first?.id == p.id ? .givenName : nil)
                    TextField("HCP", text: $p.index).textFieldStyle(.roundedBorder).keyboardType(.numbersAndPunctuation).frame(width: 74)
                        .accessibilityLabel("Handicap index")
                    if players.count > 1 {
                        Button { withAnimation(.snappy) { players.removeAll { $0.id == p.id } } } label: {
                            Image(systemName: "xmark").font(.footnote.weight(.bold)).foregroundStyle(Color.fcMuted)
                                .frame(width: 32, height: 32).background(Color.fcMuted.opacity(0.12), in: Circle())
                        }
                        .buttonStyle(.plain).accessibilityLabel("Remove \(p.name.isEmpty ? "player" : p.name)")
                    }
                }
            }
            if players.count < 4 {
                Button { withAnimation(.snappy) { players.append(PlayerRow()) } } label: { Label("Add a player", systemImage: "plus") }
                    .font(.subheadline.weight(.semibold)).tint(Color.fcPrimary).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .fcCard(padding: 14)
    }

    private static let playersKey = "flagcast.roundPlayers"
    private static func savedPlayers() -> [PlayerRow] {
        guard let d = UserDefaults.standard.data(forKey: playersKey), let list = try? JSONDecoder().decode([PlayerRow].self, from: d), !list.isEmpty else { return [PlayerRow()] }
        return Array(list.prefix(4))
    }

    // ---- tee off ----
    private func start() async {
        error = nil
        let list = players.map { (name: $0.name.trimmingCharacters(in: .whitespaces), index: $0.index.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "+", with: "-")) }.filter { !$0.name.isEmpty }
        guard !list.isEmpty else { error = "Add at least one player."; return }
        if list.contains(where: { !$0.index.isEmpty && Double($0.index) == nil }) { error = "A handicap index is a number, like 12.4."; return }
        var c: [String: Any]
        if typing {
            let name = typedName.trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty else { error = "Type the course name."; return }
            c = ["name": name, "pars": pars]
            // where the phone is, so the round can find a map of the course for GPS (turns hole GPS on, as the golfer will want)
            starting = true
            let loc = Locator.shared
            if loc.fix == nil { loc.start() }
            for _ in 0..<16 where loc.fix == nil && loc.error == nil { try? await Task.sleep(for: .milliseconds(500)) }
            if let f = loc.fix { c["at"] = [f.at.lat, f.at.lng] }
        } else if let course, let tee {
            c = ["id": course.id, "tee": tee, "city": course.city, "state": course.state]
        } else {
            error = course == nil ? "Find your course, or type it in." : "Wait for the tees, or type the course in."; return
        }
        starting = true; defer { starting = false }
        do {
            let r = try await API.newRound(["course": c, "nine": nine, "show": show,
                                            "players": list.map { p -> [String: Any] in ["name": p.name, "index": Double(p.index).map { $0 as Any } ?? NSNull()] }])
            if let d = try? JSONEncoder().encode(players.filter { !$0.name.trimmingCharacters(in: .whitespaces).isEmpty }) { UserDefaults.standard.set(d, forKey: Self.playersKey) }
            if !r.key.isEmpty { UserDefaults.standard.set(r.key, forKey: "flagcast.roundKey.\(r.id)") } // this phone started it
            Recents.remember(id: r.id, name: r.name, code: r.code)
            started(r.id, r.code)
        } catch {
            self.error = (error as? APIError)?.message ?? "That didn’t work. Try again."
        }
    }
}

/// Invite your group to a casual round: a QR code of the round's scorecard link, and the share sheet.
struct InviteSheet: View {
    var name: String
    var url: URL
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(spacing: 18) {
                Text("They scan this or open the link to see the card and score on their own phone. Anyone with it can enter scores for this round.")
                    .font(.subheadline).foregroundStyle(Color.fcMuted).multilineTextAlignment(.center)
                if let img = Self.qr(url.absoluteString) {
                    Image(uiImage: img).interpolation(.none).resizable().scaledToFit().frame(width: 220, height: 220)
                        .padding(14).background(.white, in: RoundedRectangle(cornerRadius: 16))
                        .accessibilityLabel("QR code for this round")
                }
                ShareLink(item: url, subject: Text(name), message: Text("Score with us at \(name) on Flagcast")) {
                    Label("Share the link", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                }
                .buttonStyle(.fcPrimary)
                Spacer(minLength: 0)
            }
            .padding(20)
            .frame(maxWidth: 480)
            .navigationTitle("Invite your group").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.large])
    }

    static func qr(_ text: String) -> UIImage? {
        let f = CIFilter.qrCodeGenerator()
        f.message = Data(text.utf8); f.correctionLevel = "M"
        guard let out = f.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)),
              let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return UIImage(cgImage: cg)
    }
}
