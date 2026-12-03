import Foundation
import Observation

/// One open tournament: its setup as the desk has it (edited in place, saved with ⌘S), and its live state
/// (scores, screens) from the shared WebSocket feed.
@MainActor @Observable
final class DeskDoc {
    let ref: EventRef
    var ev = DeskEvent()
    private var savedData = Data()
    var loading = false
    var saving = false
    var error: String?
    var notice: String?
    let feed: EventFeed
    /// the course picture for the page headers
    let picture = CoursePicture()

    init(ref: EventRef) {
        self.ref = ref
        feed = Feeds.feed(ref.id)
        feed.start()
    }
    var id: String { ref.id }
    var key: String { ref.key }
    var loaded: Bool { !savedData.isEmpty }
    /// Unsaved changes: the setup differs from what the server has.
    var dirty: Bool { loaded && ev.setupData != savedData }
    var live: EventState? { feed.state }

    func load() async {
        loading = true; defer { loading = false }
        do { set(try await Net.deskGet(id, key)); error = nil }
        catch { self.error = error.localizedDescription }
    }
    private func set(_ e: DeskEvent) { ev = e; savedData = e.setupData }

    func save() async {
        guard dirty, !saving else { return }
        saving = true; defer { saving = false }
        do { set(try await Net.deskSave(id, key, ev)); flash("Saved. The screens and scorecards have it now.") }
        catch { flash(error.localizedDescription) }
    }
    func revert() { if let e = try? JSONDecoder().decode(DeskEvent.self, from: savedData) { var x = ev; x.apply(setup: e); x.v = e.v; ev = x } }

    func setLocked(_ on: Bool) async {
        do { try await Net.desk(id, key, "lock", ["locked": on]); ev.locked = on; flash(on ? "Results locked. Scoring is closed." : "Results unlocked.") }
        catch { flash(error.localizedDescription) }
    }
    /// Multi-day: the carts score round i (0 = round 1) from now on; its scores come back (golf.js op "round").
    func playRound(_ i: Int) async {
        do { try await Net.desk(id, key, "round", ["round": i]); ev.round = i; flash("Round \(i + 1) is on. Cart phones now score round \(i + 1).") }
        catch { flash(error.localizedDescription) }
    }
    /// A change made on the day (it saves at once, no Save needed).
    @discardableResult
    func day(_ op: String, _ extra: [String: Any] = [:], done: String? = nil) async -> [String: Any]? {
        do {
            let r = try await Net.desk(id, key, op, extra)
            if let done { flash(done) }
            return r
        } catch { flash(error.localizedDescription); return nil }
    }
    /// One TV, saved at once (desk op "tvset"): the TV page has no Save. The copy "Unsaved changes" is measured against
    /// gets the same change, so other unsaved edits stay unsaved and this one doesn't count as one. A club TV's name and
    /// place are the club's (ClubTVs.edit); this sends what it shows. New link TVs are added this way too.
    @discardableResult
    func saveTV(_ d: Display) async -> Bool {
        guard let data = try? JSONEncoder().encode(d), let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        do {
            try await Net.desk(id, key, "tvset", ["display": dict])
            if let i = ev.displays.firstIndex(where: { $0.id == d.id }) { ev.displays[i] = d } else { ev.displays.append(d) }
            markSaved { s in if let i = s.displays.firstIndex(where: { $0.id == d.id }) { s.displays[i] = d } else { s.displays.append(d) } }
            return true
        } catch { flash(error.localizedDescription); return false }
    }
    /// Take a link TV off (a club TV is removed from the club's TVs: ClubTVs.remove).
    @discardableResult
    func removeTV(_ tvID: String) async -> Bool {
        do {
            try await Net.desk(id, key, "tvset", ["remove": tvID])
            ev.displays.removeAll { $0.id == tvID }
            markSaved { $0.displays.removeAll { $0.id == tvID } }
            return true
        } catch { flash(error.localizedDescription); return false }
    }
    private func markSaved(_ change: (inout DeskEvent) -> Void) {
        guard var s = try? JSONDecoder().decode(DeskEvent.self, from: savedData) else { return }
        change(&s)
        savedData = s.setupData
    }
    /// Reload the read-only parts (contest results, replays, scenes, report) without touching unsaved edits.
    func refreshDay() async {
        guard let fresh = try? await Net.deskGet(id, key) else { return }
        let keep = ev, wasDirty = dirty
        var e = fresh
        // unsaved edits stay, still marked as made from the copy loaded earlier (v), so Save keeps what changed since
        if wasDirty {
            e.apply(setup: keep); e.v = keep.v
            // club TVs that joined or were removed since (Club TVs): their cards show or go now, the edits stay
            for d in fresh.displays where d.tv && !e.displays.contains(where: { $0.id == d.id }) { e.displays.append(d) }
            e.displays.removeAll { d in d.tv && !fresh.displays.contains { $0.id == d.id } }
        }
        ev = e
        savedData = fresh.setupData
    }
    /// A photo golfers see (brand.js): "cover", "h<n>" for a hole, "s-<sponsor id>" for a banner. Saved at once.
    /// nil takes it off. The picture is shrunk to about 1600 px across as a JPEG first.
    func setPhoto(_ slot: String, _ data: Data?) async {
        var extra: [String: Any] = ["slot": slot, "image": ""]
        if let data {
            guard let uri = PhotoPrep.dataURI(data) else { flash("That file isn’t a photo this app can read. Try a JPEG."); return }
            extra["image"] = uri
        }
        photoBusy.insert(slot); defer { photoBusy.remove(slot) }
        guard let r = await day("photo", extra, done: data == nil ? "Photo removed." : "Photo added. Golfers see it now."),
              let p = r["photos"], let d = try? JSONSerialization.data(withJSONObject: p), let ph = try? JSONDecoder().decode(Photos.self, from: d) else { return }
        ev.photos = ph
    }
    var photoBusy: Set<String> = []

    // ---- email invites (golf.js invite()): optional; each player with an email gets one email with their group and scorecard link ----
    var inviteBusy = false
    /// "new" (everyone with an email who hasn't had one) or player ids (Resend)
    func sendInvites(_ who: Any) async {
        inviteBusy = true; defer { inviteBusy = false }
        guard let r = await day("invite", ["send": who]) else { return }
        if let inv = r["invites"], let d = try? JSONSerialization.data(withJSONObject: inv),
           let m = try? JSONDecoder().decode([String: Lenient<InviteMark>].self, from: d) { ev.invites = m.compactMapValues(\.value) }
        let sent = (r["sent"] as? NSNumber)?.intValue ?? 0
        flash((r["error"] as? String) ?? (sent > 0 ? "Sent \(sent) invite\(sent == 1 ? "" : "s")." : "Nobody new to send to."))
    }
    func sendTestInvite(to: String) async { await day("invite", ["test": to], done: "Test sent to \(to).") }
    /// the email as players get it (the first player with an email), as HTML
    func invitePreview() async -> String? { await day("invite", ["preview": true])?["html"] as? String }

    func flash(_ s: String) { notice = s; Task { try? await Task.sleep(for: .seconds(4)); if notice == s { notice = nil } } }

    // ---- links ----
    var base: String { Server.base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")) }
    var liveURL: URL { URL(string: "\(base)/g/\(id)")! }
    var boardURL: URL { URL(string: "\(base)/g/\(id)/board")! }
    var deskURL: URL { URL(string: "\(base)/g/\(id)/desk#\(key)")! }
    func cartURL(_ code: String) -> URL { URL(string: "\(base)/g/\(id)/s/\(code)")! }
}

extension DeskEvent {
    /// Take another copy's setup fields, keeping this one's read-only parts.
    mutating func apply(setup s: DeskEvent) {
        name = s.name; club = s.club; date = s.date; course = s.course; format = s.format; sideGames = s.sideGames; flights = s.flights
        teams = s.teams; screens = s.screens; cams = s.cams; sponsors = s.sponsors; schedule = s.schedule; pins = s.pins
        displays = s.displays; fund = s.fund; contests = s.contests; rounds = s.rounds; boardBy = s.boardBy; signup = s.signup
    }
}
