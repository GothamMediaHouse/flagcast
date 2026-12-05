import Foundation
import Observation

/// What the TV is doing: showing a code until the club adds it in the Manager, then asking Flagcast what to show
/// (the tournament of the day, as pages, or the club's idle screen). The token stays in UserDefaults, so it's added once.
@MainActor @Observable
final class TVStore {
    enum Screen { case starting, pairing, idle, live }
    var screen: Screen = .starting
    var hello: Hello?
    var now: Now?
    var problem: String?
    var offline = false
    /// "Watch a demo" on the code screen: the live Demo tournament until Menu is pressed (or the club adds this TV)
    var demo = false

    private let tokenKey = "flagcast.tv.token"
    private var token: String? {
        get { UserDefaults.standard.string(forKey: tokenKey) }
        set { UserDefaults.standard.set(newValue, forKey: tokenKey) }
    }
    private var loop: Task<Void, Never>?

    func start() {
        loop?.cancel()
        loop = Task { await run() }
    }

    private static var today: String {
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        return f.string(from: Date())
    }

    private func run() async {
        while !Task.isCancelled {
            if let t = token { await check(t) } else if demo { await showDemo() } else { await pair() }
        }
    }

    /// a short line over everything for a few seconds ("This TV left 1867 Golf Club")
    var note: String?
    /// "Press OK for TV options" for the first seconds a club's screen shows
    var hint = false
    private var hinted = false

    // ---- TV options: Reload screen, Pair a new code ----
    func reload() { now = nil; offline = false; screen = .starting; start() }
    /// "Pair a new code": the TV leaves its club (and the Manager's TV list), then shows a new code
    func leave() async {
        guard let t = token else { return }
        let club = now?.club.name ?? ""
        do { let _: Left = try await Server.post("leave", ["token": t]) }
        catch let e as ServerError where e.status != 0 && e.status < 500 { /* not connected any more: nothing to undo */ }
        catch { flash("Can’t reach Flagcast. Check the Apple TV’s internet and try again."); return }
        token = nil; now = nil; hello = nil; problem = nil; screen = .pairing
        flash(club.isEmpty ? "This TV is ready for a new club" : "This TV left \(club)")
        start()
    }
    private func flash(_ s: String) {
        note = s
        Task { try? await Task.sleep(for: .seconds(6)); if note == s { note = nil } }
    }
    private func showHint() {
        guard !hinted else { return }; hinted = true; hint = true
        Task { try? await Task.sleep(for: .seconds(10)); hint = false }
    }

    func watchDemo() { demo = true; problem = nil; screen = .starting; start() }
    func stopDemo() { guard demo else { return }; demo = false; now = nil; offline = false; screen = .pairing; start() }

    // ---- "Watch a demo" ----
    private func showDemo() async {
        do {
            let n: Now = try await Server.post("demo", ["look": 2])
            guard demo else { return }
            now = n; offline = false
            screen = n.feed != nil ? .live : .pairing
        } catch {
            guard demo else { return }
            if now == nil { demo = false; screen = .pairing; problem = (error as? ServerError)?.errorDescription ?? "Can’t reach Flagcast. Check the Apple TV’s internet."; return }
            offline = true
        }
        // the code is still good while the demo plays: if the club adds this TV meanwhile, show the club's screens
        if let h = hello, Date().timeIntervalSince1970 * 1000 < h.exp,
           let w: Wait = try? await Server.post("wait", ["code": h.code, "pair": h.pair]), let t = w.token {
            token = t; hello = nil; demo = false; screen = .starting; return
        }
        await sleep(10)
    }

    // ---- not connected ----
    private func pair() async {
        if screen != .pairing { screen = .pairing }
        if hello == nil || Date().timeIntervalSince1970 * 1000 > (hello?.exp ?? 0) - 15000 {
            do { hello = try await Server.post("hello", ["kind": "appletv"]); problem = nil }
            catch { problem = (error as? ServerError)?.errorDescription ?? "Can’t reach Flagcast. Check the Apple TV’s internet."; await sleep(15); return }
        }
        guard let h = hello else { return }
        do {
            let w: Wait = try await Server.post("wait", ["code": h.code, "pair": h.pair])
            if let t = w.token { token = t; hello = nil; screen = .starting; return }
        } catch let e as ServerError where e.status == 410 { hello = nil; return }
        catch { problem = "Can’t reach Flagcast. Check the Apple TV’s internet." }
        await sleep(3)
    }

    // ---- connected ----
    private func check(_ t: String) async {
        do {
            let n: Now = try await Server.post("now", ["token": t, "today": Self.today, "feed": 2])
            now = n; offline = false; problem = nil
            screen = n.event != nil && n.feed != nil ? .live : .idle
            showHint()
            await sleep(n.event != nil ? 10 : max(30, n.check ?? 60))  // fresh scores every 10 seconds on the day
        } catch let e as ServerError where e.status == 401 {
            token = nil; now = nil; screen = .pairing   // removed in the Manager: show a new code
        } catch {
            offline = true; await sleep(15)
        }
    }

    private func sleep(_ s: Double) async { try? await Task.sleep(for: .seconds(s)) }
}
