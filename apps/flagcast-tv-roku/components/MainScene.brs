' Flagcast TV for Roku. Not connected: ask flagcast.app for a code (hello) and wait for the club to type it in the
' Manager (wait). Connected (the token is kept in the registry): ask what to show (now) every 10 seconds on a tournament
' day, every minute otherwise, and draw the board's pages one after another, each for its seconds.

sub init()
    m.reg = CreateObject("roRegistrySection", "flagcast")
    m.pairing = invalid
    m.demo = false
    m.feedKey = ""
    m.pages = []
    m.idx = 0
    m.shown = 0
    m.video = invalid
    m.top.findNode("tick").observeField("fire", "onTick")
    m.top.findNode("tick").control = "start"
    m.top.findNode("again").observeField("fire", "nextStep")
    m.top.findNode("menuTimer").observeField("fire", "closeMenu")
    m.top.findNode("hintTimer").observeField("fire", "hideHint")
    m.top.findNode("noteTimer").observeField("fire", "hideNote")
    m.menu = ""
    m.pick = 0
    m.last = invalid
    m.hinted = false
    m.top.setFocus(true)
    nextStep()
end sub

' ---- talking to flagcast.app ----
sub call(op as String, body as Object)
    a = CreateObject("roSGNode", "Api")
    a.op = op
    a.body = body
    a.observeField("result", "onResult")
    m.api = a
    a.control = "RUN"
end sub

sub later(secs as Integer)
    t = m.top.findNode("again")
    t.control = "stop"
    t.duration = secs
    t.control = "start"
end sub

function today() as String
    d = CreateObject("roDateTime")
    d.ToLocalTime()
    return d.GetYear().ToStr() + "-" + pad(d.GetMonth()) + "-" + pad(d.GetDayOfMonth())
end function

function pad(n as Integer) as String
    if n < 10 then return "0" + n.ToStr()
    return n.ToStr()
end function

function token() as String
    if m.reg.Exists("token") then return m.reg.Read("token")
    return ""
end function

' what to do next: connected → now; else a code (hello) or keep waiting for it (wait)
sub nextStep()
    if token() <> ""
        call("now", { token: token(), today: today(), feed: 2 })
    else if m.demo
        call("demo", { look: 2 })
    else if m.pairing = invalid
        call("hello", { kind: "roku" })
    else
        call("wait", { code: m.pairing.code, pair: m.pairing.pair })
    end if
end sub

sub onResult()
    a = m.api
    op = a.op
    j = a.result
    s = a.status
    m.top.findNode("offline").visible = (s = 0)
    if op = "hello"
        if s = 200 and j.code <> invalid
            m.pairing = j
            showPair(j.code, "")
            later(3)
        else
            msg = "Can’t reach Flagcast. Check the Roku’s internet."
            if j.error <> invalid then msg = j.error
            showPair("······", msg)
            later(15)
        end if
    else if op = "wait"
        if s = 200 and j.token <> invalid
            m.reg.Write("token", j.token)
            m.reg.Flush()
            m.pairing = invalid
            nextStep()
        else
            if s = 410 then m.pairing = invalid
            later(3)
        end if
    else if op = "demo"
        if not m.demo then return
        if s = 200 and j.feed <> invalid
            showBoard(j.feed)
            m.top.findNode("demoTag").visible = true
            later(10)
        else if m.top.findNode("board").visible
            later(15)
        else
            m.demo = false
            msg = "The demo isn’t available right now."
            if j.error <> invalid then msg = j.error
            if m.pairing <> invalid then showPair(m.pairing.code, msg)
            later(3)
        end if
    else if op = "now"
        if token() = ""
            ' this TV just left its club (Pair a new code): the answer is old
            nextStep()
        else if s = 401
            closeMenu()
            m.last = invalid
            m.reg.Delete("token")
            m.reg.Flush()
            m.pairing = invalid
            stopVideo()
            nextStep()
        else if s = 200 and j.tv <> invalid
            m.last = j
            showHint()
            if j.event <> invalid and j.feed <> invalid
                showBoard(j.feed)
                later(10)
            else
                showIdle(j)
                later(60)
            end if
        else
            later(15)
        end if
    end if
end sub

sub only(id as String)
    for each g in ["pair", "idle", "board"]
        m.top.findNode(g).visible = (g = id)
    end for
    if id <> "board" then m.top.findNode("demoTag").visible = false
    if id <> "board" then stopVideo()
end sub

' ---- not connected ----
sub showPair(code as String, note as String)
    only("pair")
    spaced = ""
    for i = 0 to Len(code) - 1
        spaced = spaced + Mid(code, i + 1, 1)
        if i < Len(code) - 1 then spaced = spaced + " "
    end for
    m.top.findNode("code").text = spaced
    if note = "" then note = "The code changes every 10 minutes."
    m.top.findNode("pairNote").text = note
end sub

' ---- between tournaments: the club's logo (Flagcast's only when the club has none) and the next tournament ----
sub showIdle(j as Object)
    only("idle")
    c = j.club
    logo = m.top.findNode("idleLogo")
    if c.flagcast or c.logo = "" then logo.uri = "pkg:/images/wordmark.png" else logo.uri = absUrl(c.logo)
    if c.name <> "" then m.top.findNode("welcome").text = "WELCOME TO " + UCase(c.name) else m.top.findNode("welcome").text = "WELCOME"
    nl = m.top.findNode("nextLine")
    nl.color = colorOf(c.accent, "0xE8C547FF")
    if j.next <> invalid
        line = "Next tournament: " + j.next.name
        if j.next.date <> "" then line = line + " · " + j.next.date
        nl.text = line
        m.top.findNode("nextSmall").text = "Live scores show here on the day"
    else
        nl.text = ""
        m.top.findNode("nextSmall").text = ""
    end if
end sub

function absUrl(u as String) as String
    if Left(u, 8) = "https://" then return u
    return "https://flagcast.app" + u
end function

function colorOf(hex as Dynamic, fallback as String) as String
    if hex = invalid or Len(hex) < 6 then return fallback
    h = hex
    if Left(h, 1) = "#" then h = Mid(h, 2)
    if Len(h) <> 6 then return fallback
    return "0x" + UCase(h) + "FF"
end function

' ---- the board, in the web board's look (public/golf/board/) ----
' colours are "0xRRGGBBAA"; the server sends the club's colour already darkened for white text (feed.color)
function hexOf(c as Dynamic) as String
    if c = invalid then return ""
    h = c
    if Left(h, 1) = "#" then h = Mid(h, 2)
    if Len(h) <> 6 then return ""
    return UCase(h)
end function

' a colour part way to another (t from 0 to 1), with an alpha ("FF")
function mixHex(a as String, b as String, t as Float, alpha = "FF" as String) as String
    out = "0x"
    for i = 0 to 2
        x = Val(Mid(a, i * 2 + 1, 2), 16)
        y = Val(Mid(b, i * 2 + 1, 2), 16)
        v = Int(x + (y - x) * t + 0.5)
        hx = StrI(v, 16)
        if Len(hx) < 2 then hx = "0" + hx
        out = out + UCase(hx)
    end for
    return out + alpha
end function

sub showBoard(f as Object)
    only("board")
    m.feed = f
    m.accent = colorOf(f.accent, "0xE8C547FF")
    c = hexOf(f.color)
    if c = "" then c = hexOf(f.accent)
    if c = "" then c = "1C4A37"
    m.club = c
    m.clubCol = "0x" + c + "FF"
    m.top.findNode("topBar").color = m.clubCol
    m.top.findNode("topLine").color = mixHex(c, "FFFFFF", 0.22)
    plain = (f.bg <> invalid and f.bg = "black")
    if plain then m.top.findNode("boardBg").color = "0x050605FF" else m.top.findNode("boardBg").color = mixHex(c, "050908", 0.8)
    m.top.findNode("glow").visible = not plain
    m.top.findNode("glow").color = "0x" + c + "40"
    lg = m.top.findNode("logo")
    if f.flagcast or f.logo = "" then lg.uri = "pkg:/images/wordmark.png" else lg.uri = absUrl(f.logo)
    m.top.findNode("title").text = UCase(f.title)
    subt = ""
    if f.sub <> invalid then subt = f.sub
    m.top.findNode("sub").text = subt
    rnd = ""
    if f.round <> invalid then rnd = f.round
    m.top.findNode("round").text = rnd
    tag = m.top.findNode("liveTag")
    if f.locked then tag.text = "FINAL" else tag.text = "LIVE"
    m.top.findNode("liveDot").visible = not f.locked
    ts = f.title_sponsor
    m.top.findNode("pres").visible = (ts <> invalid)
    tickX = 46
    if ts <> invalid
        tickX = 530
        if ts.logo <> invalid and ts.logo <> ""
            m.top.findNode("presLogo").uri = ts.logo
            m.top.findNode("presName").text = ""
        else
            m.top.findNode("presLogo").uri = ""
            m.top.findNode("presName").text = UCase(ts.name)
        end if
    end if
    tk = m.top.findNode("ticker")
    tk.translation = [tickX, 1024]
    tk.maxWidth = 1430 - tickX
    tk.text = f.ticker
    m.top.findNode("flash").text = f.flash
    m.top.findNode("flash").visible = (f.flash <> "")
    m.top.findNode("flashBar").visible = (f.flash <> "")
    showTake(f.take)
    ' new pages: keep the page on screen if it's still there (scores refresh in place), else start again
    key = ""
    for each p in f.pages
        key = key + p.k + "|"
        if p.page <> invalid then key = key + p.page.ToStr()
        if p.hole <> invalid then key = key + "h" + p.hole.ToStr()
        key = key + ","
    end for
    m.pages = f.pages
    if m.pages.Count() = 0 then m.pages = [{ k: "empty", secs: 30, text: "Scores will show here once the first group is out." }]
    if key <> m.feedKey or m.idx >= m.pages.Count()
        m.feedKey = key
        m.idx = 0
        m.shown = 0
        drawPage(true)
    else
        drawPage(false)
    end if
end sub

sub showTake(t as Dynamic)
    g = m.top.findNode("take")
    if t = invalid then g.visible = false : return
    if t.kind = "ace" then m.top.findNode("takeHead").text = "HOLE IN ONE!" else m.top.findNode("takeHead").text = "ANNOUNCEMENT"
    if t.kind = "ace" then m.top.findNode("takeHead").font.size = 170 else m.top.findNode("takeHead").font.size = 40
    m.top.findNode("takeBg").color = mixHex(m.club, "040706", 0.6, "F8")
    m.top.findNode("takeText").text = t.text
    g.visible = true
end sub

sub onTick()
    if not m.top.findNode("board").visible or m.pages.Count() = 0 then return
    m.shown = m.shown + 1
    p = m.pages[m.idx]
    secs = 12
    if p.secs <> invalid then secs = p.secs
    if secs < 4 then secs = 4
    if m.shown >= secs
        m.idx = (m.idx + 1) mod m.pages.Count()
        m.shown = 0
        drawPage(true)
    end if
end sub

' a phone that just went live isn't on Cloudflare for 10–30 seconds (the playlist answers 404), and a camera can drop
' out: when the video fails or ends, try it again in 4 seconds
sub onVideoState()
    if m.video = invalid then return
    st = m.video.state
    if st = "error" or st = "finished"
        if m.retry = invalid
            m.retry = CreateObject("roSGNode", "Timer")
            m.retry.duration = 4
            m.retry.repeat = false
            m.retry.observeField("fire", "onVideoRetry")
        end if
        m.retry.control = "start"
    end if
end sub

sub onVideoRetry()
    if m.video = invalid then return
    m.video.control = "stop"
    m.video.control = "play"
end sub

sub stopVideo()
    if m.video <> invalid
        m.video.control = "stop"
        m.video = invalid
    end if
end sub

' what a page is called ("Next: Hole 7 camera")
function pageName(p as Object) as String
    if p.k = "lb"
        if p.matches <> invalid then return "Matches"
        if p.title <> invalid then return p.title
        return "Leaderboard"
    end if
    if p.k = "cam"
        if p.hole = 0 then return "Clubhouse camera"
        return "Hole " + p.hole.ToStr() + " camera"
    end if
    if p.k = "sponsor" and p.name <> invalid then return p.name
    names = { sponsors: "Sponsors", phone: "Live scores on your phone", contests: "Contests", skins: "Skins", fund: "Fundraising", schedule: "Today" }
    if names[p.k] <> invalid then return names[p.k]
    return ""
end function

' draw the current page in the stage (1920×858 under the top bar); fresh = a new page (else refresh scores in place)
sub drawPage(fresh as Boolean)
    p = m.pages[m.idx]
    nx = m.top.findNode("next")
    if m.pages.Count() > 1 then nx.text = "Next: " + pageName(m.pages[(m.idx + 1) mod m.pages.Count()]) else nx.text = ""
    if p.k = "cam" and not fresh then return ' don't restart the video every 10 seconds
    stage = m.top.findNode("stage")
    stopVideo()
    stage.removeChildrenIndex(stage.getChildCount(), 0)
    if p.k = "lb" and p.matches <> invalid
        drawMatches(stage, p)
    else if p.k = "lb"
        drawLeaderboard(stage, p)
    else if p.k = "cam"
        drawCamera(stage, p)
    else if p.k = "sponsor"
        addLabel(stage, "THANK YOU TO OUR SPONSOR", 0, 120, 1920, 30, "0xFFFFFF9E", true, "center")
        rectBox(stage, 460, 200, 1000, 440, "0xFFFFFFFF")
        addSponsor(stage, p, 520, 240, 880, 360, "0x1B1B1BFF")
        if p.line <> invalid and p.line <> "" then addLabel(stage, p.line, 100, 690, 1720, 40, "0xF4F6F2FF", false, "center")
    else if p.k = "sponsors"
        drawSponsors(stage, p)
    else if p.k = "phone"
        addLabel(stage, UCase(p.text), 0, 230, 1920, 96, "0xF4F6F2FF", true, "center")
        addLabel(stage, "Open this on your phone. No app needed: the leaderboard, par 3 cameras and replays.", 200, 400, 1520, 36, "0xFFFFFF9E", false, "center")
        addLabel(stage, Mid(p.url, 9), 0, 540, 1920, 72, "0xE8C547FF", true, "center")
    else if p.k = "contests"
        drawContests(stage, p)
    else if p.k = "skins"
        drawSkins(stage, p)
    else if p.k = "fund"
        lb = "RAISED TODAY"
        if p.label <> invalid then lb = UCase(p.label)
        addLabel(stage, lb, 0, 150, 1920, 34, "0xFFFFFF9E", true, "center")
        addLabel(stage, p.amount, 0, 220, 1920, 200, "0xE8C547FF", true, "center")
        if p.text <> invalid and p.text <> ""
            rectBox(stage, 290, 490, 1340, 42, "0xFFFFFF1A")
            pct = 0
            if p.pct <> invalid then pct = p.pct
            if pct > 0 then rectBox(stage, 290, 490, Int(1340 * pct / 100), 42, "0xE8C547FF")
            addLabel(stage, p.text, 0, 570, 1920, 36, "0xF4F6F2FF", false, "center")
        end if
    else if p.k = "schedule"
        title(stage, "TODAY", "", "")
        y = 150
        for each x in p.items
            rectBox(stage, 46, y, 1828, 96, "0xFFFFFF13")
            addLabel(stage, x.time, 84, y + 24, 260, 46, "0xE8C547FF", true)
            addLabel(stage, x.what, 380, y + 24, 1460, 44, "0xF4F6F2FF", true)
            y = y + 110
            if y > 760 then exit for
        end for
    else
        t = "Scores will show here once the first group is out."
        if p.text <> invalid then t = p.text
        addLabel(stage, t, 0, 400, 1920, 40, "0xFFFFFF9E", false, "center")
    end if
end sub

' a page's title line: LEADERBOARD  FLIGHT A · NET            1 / 3
sub title(stage as Object, t as String, kicker as String, right as String)
    l = addLabel(stage, UCase(t), 46, 26, 1300, 74, "0xF4F6F2FF", true)
    if kicker <> ""
        w = l.boundingRect().width
        if w = 0 then w = Len(t) * 40
        addLabel(stage, UCase(kicker), 46 + w + 28, 60, 1000, 24, "0xFFFFFF9E", true)
    end if
    if right <> "" then addLabel(stage, UCase(right), 1274, 60, 600, 24, "0xFFFFFF9E", true, "right")
end sub

sub rectBox(parent as Object, x as Integer, y as Integer, w as Integer, h as Integer, color as String)
    r = parent.createChild("Rectangle")
    r.translation = [x, y]
    r.width = w
    r.height = h
    r.color = color
end sub

sub drawLeaderboard(stage as Object, p as Object)
    right = ""
    if p.sponsor = invalid and p.pages > 1 then right = p.page.ToStr() + " / " + p.pages.ToStr()
    t = "LEADERBOARD"
    if p.title <> invalid then t = p.title
    title(stage, t, p.sub, right)
    if p.sponsor <> invalid
        addLabel(stage, "PRESENTED BY", 1214, 60, 260, 22, "0xFFFFFF9E", true, "right")
        addSponsor(stage, p.sponsor, 1494, 34, 380, 70)
    end if
    w = 1828
    if p.rail <> invalid then w = 1290
    xs = 46 + w
    head = "TO PAR"
    if p.points = true then head = "POINTS"
    addLabel(stage, "POS", 68, 128, 120, 19, "0xFFFFFF9E", true)
    addLabel(stage, "TEAM", 168, 128, 600, 19, "0xFFFFFF9E", true)
    addLabel(stage, head, xs - 290, 128, 160, 19, "0xFFFFFF9E", true, "right")
    addLabel(stage, "THRU", xs - 120, 128, 100, 19, "0xFFFFFF9E", true, "right")
    rows = p.rows
    h = 66
    if rows.Count() > 0 then h = Int(690 / rows.Count())
    if h > 104 then h = 104
    for i = 0 to rows.Count() - 1
        r = rows[i]
        y = 160 + i * h
        lead = (r.lead = true)
        if lead
            rectBox(stage, 46, y, w, h - 6, mixHex(m.club, "FFFFFF", 0.1))
            rectBox(stage, 46, y, 9, h - 6, "0xE8C547FF")
        else if i mod 2 = 1
            rectBox(stage, 46, y, w, h - 6, "0xFFFFFF13")
        else
            rectBox(stage, 46, y, w, h - 6, "0xFFFFFF0B")
        end if
        ty = y + Int((h - 6 - 44) / 2)
        pc = "0xFFFFFF9E"
        if lead then pc = "0xE8C547FF"
        addLabel(stage, r.pos, 68, ty, 100, 40, pc, true)
        if r.sub <> ""
            addLabel(stage, r.name, 168, ty - 10, w - 520, 36, "0xF4F6F2FF", true)
            addLabel(stage, r.sub, 168, ty + 30, w - 520, 18, "0xFFFFFF9E", false)
        else
            addLabel(stage, r.name, 168, ty, w - 520, 38, "0xF4F6F2FF", true)
        end if
        col = "0xF4F6F2FF"
        if r.under = true then col = "0xFF6B5EFF"
        if lead and r.under = true
            rectBox(stage, xs - 260, y + Int((h - 6 - 56) / 2), 130, 56, "0xFF6B5EFF")
            col = "0xFFFFFFFF"
        end if
        addLabel(stage, r.score, xs - 290, ty - 2, 160, 46, col, true, "right")
        addLabel(stage, r.thru, xs - 120, ty, 100, 38, "0xF4F6F2D8", true, "right")
    end for
    if p.rail <> invalid then drawRail(stage, p.rail, 1374, 120)
end sub

' a dark card with a small capital heading
sub card(stage as Object, x as Integer, y as Integer, w as Integer, h as Integer, head as String, side as String)
    rectBox(stage, x, y, w, h, "0xFFFFFF11")
    if head <> "" then addLabel(stage, UCase(head), x + 24, y + 18, w - 48, 18, "0xFFFFFF9E", true)
    if side <> "" then addLabel(stage, UCase(side), x + 24, y + 18, w - 48, 18, "0xFFFFFF9E", true, "right")
end sub

sub stats(stage as Object, x as Integer, y as Integer, w as Integer, items as Object, size as Integer)
    n = items.Count()
    cw = Int(w / n)
    for i = 0 to n - 1
        addLabel(stage, items[i][1].ToStr(), x + i * cw, y, cw, size, "0xF4F6F2FF", true, "center")
        addLabel(stage, UCase(items[i][0]), x + i * cw, y + size + 10, cw, 16, "0xFFFFFF9E", false, "center")
    end for
end sub

' the leaderboard's side column: the field's numbers and the contests' leaders
sub drawRail(stage as Object, rail as Object, x as Integer, y as Integer)
    card(stage, x, y, 500, 170, "The field today", "")
    stats(stage, x + 10, y + 56, 480, [["Aces", rail.aces], ["Eagles", rail.eagles], ["Birdies", rail.birdies]], 58)
    y = y + 190
    for each c in rail.contests
        card(stage, x, y, 500, 190, c.label, "Hole " + c.hole.ToStr())
        addLabel(stage, c.name, x + 24, y + 56, 452, 44, "0xF4F6F2FF", true)
        addLabel(stage, c.dist, x + 24, y + 112, 452, 42, "0xE8C547FF", true)
        y = y + 210
    end for
end sub

' match play: the cup score as the headline, then wide match bars coloured by who's up
sub drawMatches(stage as Object, p as Object)
    y = 26
    if p.cup <> invalid
        c = p.cup
        rectBox(stage, 46, 20, 1828, 150, "0xFFFFFF11")
        addLabel(stage, UCase(c.a) + "  " + c.A, 60, 50, 610, 90, "0xFF8A80FF", true, "right")
        rectBox(stage, 690, 78, 540, 22, "0x2F62C4FF")
        rectBox(stage, 690, 78, Int(540 * c.share), 22, "0xC8312BFF")
        rectBox(stage, 958, 66, 4, 46, "0xFFFFFFFF")
        addLabel(stage, c.note, 640, 120, 640, 20, "0xFFFFFF9E", false, "center")
        addLabel(stage, c.B + "  " + UCase(c.b), 1250, 50, 610, 90, "0x8FB4FFFF", true)
        y = 190
    else
        title(stage, "MATCHES", p.sub, "")
        y = 130
    end if
    list = p.matches
    rows = Int((list.Count() + 1) / 2)
    if rows < 1 then rows = 1
    h = Int((840 - y) / rows)
    if h > 116 then h = 116
    for i = 0 to list.Count() - 1
        mt = list[i]
        x = 46 + (i mod 2) * 929
        yy = y + Int(i / 2) * h
        bh = h - 12
        rectBox(stage, x, yy, 899, bh, "0xFFFFFF13")
        sc = "0xFFFFFF1F"
        ink = "0xFFFFFFFF"
        if mt.col = "A" then sc = "0xC8312BFF"
        if mt.col = "B" then sc = "0x2F62C4FF"
        if mt.col = "ld" then sc = "0xE8C547FF" : ink = "0x1A1A10FF"
        if mt.done then rectBox(stage, x + 359, yy, 180, bh, "0xFFFFFFFF")
        if mt.done then rectBox(stage, x + 364, yy + 5, 170, bh - 10, sc) else rectBox(stage, x + 359, yy, 180, bh, sc)
        addLabel(stage, mt.text, x + 359, yy + Int(bh / 2) - 34, 180, 44, ink, true, "center")
        addLabel(stage, UCase(mt.small), x + 359, yy + Int(bh / 2) + 12, 180, 15, ink, false, "center")
        ca = "0xF4F6F2FF"
        cb = "0xF4F6F2FF"
        if mt.lo = "a" then ca = "0xFFFFFF9E"
        if mt.lo = "b" then cb = "0xFFFFFF9E"
        addLabel(stage, mt.a, x + 20, yy + Int(bh / 2) - 18, 330, 30, ca, true)
        addLabel(stage, mt.b, x + 549, yy + Int(bh / 2) - 18, 330, 30, cb, true, "right")
    end for
end sub

' a camera full screen: the picture, a lower third in the club's colour, the hole's contests floating at the right
sub drawCamera(stage as Object, p as Object)
    v = stage.createChild("Video")
    v.width = 1920
    v.height = 858
    v.enableUI = false
    v.mute = true
    c = CreateObject("roSGNode", "ContentNode")
    c.url = p.url
    c.streamFormat = "hls"
    c.live = true
    v.content = c
    v.observeField("state", "onVideoState")
    v.control = "play"
    m.video = v
    tag = "LIVE · HOLE " + p.hole.ToStr()
    if p.hole = 0 then tag = "LIVE · CLUBHOUSE"
    if p.pro <> invalid and p.pro <> "" then tag = "LIVE FROM THE PRO · " + Mid(tag, 8)
    rectBox(stage, 46, 28, 30 + Len(tag) * 15, 50, "0xC8312BFF")
    addLabel(stage, tag, 62, 38, 900, 24, "0xFFFFFFFF", true)
    if p.sponsor <> invalid
        rectBox(stage, 46, 90, 400, 60, "0x00000099")
        addLabel(stage, "CAM BY", 60, 108, 120, 18, "0xFFFFFFFF", true)
        addSponsor(stage, p.sponsor, 170, 96, 260, 48)
    end if
    ' the lower third
    t = "HOLE " + p.hole.ToStr()
    if p.label <> invalid and p.label <> "" then t = UCase(p.label)
    facts = ""
    if p.facts <> invalid then facts = p.facts
    if facts = "" and p.par <> invalid and p.par > 0 then facts = "Par " + p.par.ToStr()
    lw = 120 + Len(t) * 40
    if lw > 1000 then lw = 1000
    if lw < 420 then lw = 420
    rectBox(stage, 46, 680, lw, 140, m.clubCol)
    rectBox(stage, 46, 680, 12, 140, "0xE8C547FF")
    addLabel(stage, t, 92, 694, lw - 70, 78, "0xFFFFFFFF", true)
    addLabel(stage, facts, 92, 778, lw - 70, 25, "0xFFFFFFE0", false)
    if p.hole_sponsor <> invalid
        rectBox(stage, 46 + lw, 680, 380, 140, "0xFFFFFFFF")
        addLabel(stage, "PRESENTED BY", 46 + lw + 30, 700, 320, 17, "0x1B1B1B99", true)
        addSponsor(stage, p.hole_sponsor, 46 + lw + 30, 730, 320, 70, "0x1B1B1BFF")
    else if (p.contests = invalid or p.contests.Count() = 0) and p.leader <> invalid and p.leader <> ""
        rectBox(stage, 46 + lw, 680, 560, 140, "0xFFFFFFFF")
        addLabel(stage, "LEADER", 46 + lw + 30, 700, 500, 17, "0x1B1B1B99", true)
        addLabel(stage, UCase(p.leader), 46 + lw + 30, 732, 500, 40, "0x1B1B1BFF", true)
    end if
    ' the floating side: the hole's contests and numbers
    y = 28
    if p.contests <> invalid
        for each ct in p.contests
            n = ct.top.Count()
            ch = 150 + (n - 1) * 46
            if n = 0 then ch = 130
            rectBox(stage, 1374, y, 500, ch, "0x060C0ABD")
            addLabel(stage, UCase(ct.label), 1398, y + 18, 452, 18, "0xFFFFFF9E", true)
            addLabel(stage, "HOLE " + ct.hole.ToStr(), 1398, y + 18, 452, 18, "0xFFFFFF9E", true, "right")
            if n > 0
                addLabel(stage, ct.top[0].name, 1398, y + 52, 300, 46, "0xF4F6F2FF", true)
                addLabel(stage, ct.top[0].dist, 1398, y + 52, 452, 46, "0xE8C547FF", true, "right")
                for i = 1 to n - 1
                    addLabel(stage, (i + 1).ToStr() + " · " + ct.top[i].name, 1398, y + 70 + i * 46, 340, 24, "0xF4F6F2FF", false)
                    addLabel(stage, ct.top[i].dist, 1398, y + 70 + i * 46, 452, 26, "0xF4F6F2FF", true, "right")
                end for
            else
                addLabel(stage, "No one yet", 1398, y + 56, 452, 40, "0xFFFFFF9E", true)
            end if
            y = y + ch + 18
        end for
    end if
    if p.stats <> invalid and y < 560
        rectBox(stage, 1374, y, 500, 160, "0x060C0ABD")
        addLabel(stage, "THIS HOLE TODAY", 1398, y + 18, 452, 18, "0xFFFFFF9E", true)
        stats(stage, 1384, y + 52, 480, [["Aces", p.stats.aces], ["Birdies", p.stats.birdies], ["Pars", p.stats.pars], ["Over", p.stats.over]], 50)
    end if
end sub

' contests: a card each, the leader's name and distance big
sub drawContests(stage as Object, p as Object)
    right = ""
    if p.own = true then right = "Points only, no wagering"
    title(stage, "CONTESTS", "On the board now", right)
    cards = p.cards
    n = cards.Count()
    if n = 0 then return
    cols = n
    if n > 4 then cols = Int((n + 1) / 2)
    rowsN = Int((n + cols - 1) / cols)
    gap = 30
    w = Int((1828 - (cols - 1) * gap) / cols)
    h = Int((680 - (rowsN - 1) * gap) / rowsN)
    for i = 0 to n - 1
        c = cards[i]
        x = 46 + (i mod cols) * (w + gap)
        y = 130 + Int(i / cols) * (h + gap)
        rectBox(stage, x, y, w, h, "0xFFFFFF11")
        rectBox(stage, x, y, w, 76, mixHex(m.club, "FFFFFF", 0.1))
        rectBox(stage, x, y + 76, w, 6, "0xE8C547FF")
        addLabel(stage, UCase(c.label), x + 24, y + 18, w - 48, 36, "0xFFFFFFFF", true)
        hl = "Hole " + c.hole.ToStr()
        if c.par > 0 then hl = hl + " · par " + c.par.ToStr()
        if w > 500 then addLabel(stage, hl, x + 24, y + 28, w - 48, 20, "0xFFFFFFD8", true, "right")
        if c.top.Count() > 0
            addLabel(stage, "LEADER", x + 24, y + 104, w - 48, 17, "0xFFFFFF9E", true)
            addLabel(stage, c.top[0].name, x + 24, y + 132, w - 48, 48, "0xF4F6F2FF", true)
            addLabel(stage, c.top[0].dist, x + 24, y + 192, w - 48, 66, "0xE8C547FF", true)
            for k = 1 to c.top.Count() - 1
                yy = y + 270 + (k - 1) * 46
                if yy + 40 < y + h
                    rectBox(stage, x + 24, yy, w - 48, 1, "0xFFFFFF18")
                    addLabel(stage, (k + 1).ToStr() + " · " + c.top[k].name, x + 24, yy + 8, w - 200, 24, "0xF4F6F2FF", false)
                    addLabel(stage, c.top[k].dist, x + 24, yy + 6, w - 48, 28, "0xF4F6F2FF", true, "right")
                end if
            end for
        else
            addLabel(stage, "No one on the board yet", x + 24, y + 120, w - 48, 34, "0xFFFFFF9E", true)
        end if
        note = c.prize
        if c.sponsor <> "" then if note <> "" then note = note + " · " + c.sponsor else note = c.sponsor
        if note <> "" and h > 420 then addLabel(stage, note, x + 24, y + h - 44, w - 48, 20, "0xFFFFFF9E", false)
    end for
end sub

' skins: the holes as a scorecard, the carry and most skins beside them
sub drawSkins(stage as Object, p as Object)
    title(stage, "SKINS", "Gross", "")
    holes = p.holes
    rowsN = Int((holes.Count() + 8) / 9)
    if rowsN < 1 then rowsN = 1
    cw = Int((1310 - 8 * 15) / 9)
    ch = Int((690 - (rowsN - 1) * 15) / rowsN)
    for i = 0 to holes.Count() - 1
        hh = holes[i]
        x = 46 + (i mod 9) * (cw + 15)
        y = 130 + Int(i / 9) * (ch + 15)
        nc = "0xFFFFFF9E"
        if hh.state = "won"
            rectBox(stage, x, y, cw, ch, mixHex(m.club, "FFFFFF", 0.1))
            rectBox(stage, x, y + ch - 8, cw, 8, "0xE8C547FF")
            nc = "0xF4F6F2FF"
        else if hh.state = "tied"
            rectBox(stage, x, y, cw, ch, "0xFFFFFF0B")
            addLabel(stage, "↷", x, y + 6, cw - 10, 26, "0xE8C547FF", true, "right")
            nc = "0xF4F6F2FF"
        else
            rectBox(stage, x, y, cw, ch, "0xFFFFFF06")
        end if
        addLabel(stage, hh.n.ToStr(), x, y + Int(ch / 2) - 50, cw, 50, nc, true, "center")
        tl = addLabel(stage, hh.text, x + 6, y + Int(ch / 2) + 10, cw - 12, 18, nc, hh.state = "won", "center")
        tl.wrap = true
        tl.maxLines = 3
    end for
    y = 130
    if p.carry <> invalid and p.carry > 1
        card(stage, 1394, y, 480, 250, "Carrying over", "")
        addLabel(stage, p.carry.ToStr(), 1418, y + 50, 440, 130, "0xE8C547FF", true)
        addLabel(stage, "skins on the next win", 1418, y + 196, 440, 28, "0xF4F6F2FF", false)
        y = y + 270
    end if
    card(stage, 1394, y, 480, 820 - y, "Most skins", "")
    if p.most = invalid or p.most.Count() = 0
        addLabel(stage, "No skins won yet", 1418, y + 58, 440, 26, "0xF4F6F2FF", false)
    else
        yy = y + 58
        for each s in p.most
            addLabel(stage, s.name, 1418, yy, 360, 26, "0xF4F6F2FF", false)
            addLabel(stage, s.n.ToStr(), 1418, yy - 2, 432, 30, "0xF4F6F2FF", true, "right")
            yy = yy + 48
        end for
    end if
end sub

' a wall of white tiles, the title sponsor across the top
sub drawSponsors(stage as Object, p as Object)
    title(stage, "THANK YOU TO OUR SPONSORS", "", "")
    titles = []
    rest = []
    for each s in p.list
        if s.title = true then titles.Push(s) else rest.Push(s)
    end for
    y = 130
    for each s in titles
        rectBox(stage, 46, y, 1828, 250, "0xFFFFFFFF")
        addSponsor(stage, s, 146, y + 30, 1628, 170, "0x1B1B1BFF")
        if s.spot <> invalid then addLabel(stage, UCase(s.spot), 46, y + 214, 1828, 17, "0x777777FF", true, "center")
        y = y + 276
        if y > 600 then exit for
    end for
    n = rest.Count()
    if n = 0 then return
    cols = 4
    if n <= 4 then cols = n
    if cols < 2 then cols = 2
    if n > 8 then cols = 5
    rowsN = Int((n + cols - 1) / cols)
    gap = 26
    w = Int((1828 - (cols - 1) * gap) / cols)
    h = Int((830 - y - (rowsN - 1) * gap) / rowsN)
    for i = 0 to n - 1
        s = rest[i]
        x = 46 + (i mod cols) * (w + gap)
        yy = y + Int(i / cols) * (h + gap)
        rectBox(stage, x, yy, w, h, "0xFFFFFFFF")
        addSponsor(stage, s, x + 20, yy + 16, w - 40, h - 56, "0x1B1B1BFF")
        if s.spot <> invalid then addLabel(stage, UCase(s.spot), x, yy + h - 34, w, 16, "0x777777FF", true, "center")
    end for
end sub

function addLabel(parent as Object, text as String, x as Integer, y as Integer, w as Integer, size as Integer, color as String, bold as Boolean, align = "left" as String) as Object
    l = parent.createChild("Label")
    l.horizAlign = align
    l.text = text
    l.translation = [x, y]
    l.width = w
    l.color = color
    f = CreateObject("roSGNode", "Font")
    if bold then f.uri = "font:BoldSystemFontFile" else f.uri = "font:SystemFontFile"
    f.size = size
    l.font = f
    return l
end function

sub addSponsor(parent as Object, s as Object, x as Integer, y as Integer, w as Integer, h as Integer, ink = "0xF4F6F2FF" as String)
    if s.logo <> invalid and s.logo <> ""
        po = parent.createChild("Poster")
        po.translation = [x, y]
        po.width = w
        po.height = h
        po.loadDisplayMode = "scaleToFit"
        po.uri = s.logo
    else
        size = Int(h * 0.42)
        if size > 110 then size = 110
        addLabel(parent, UCase(s.name), x, y + Int(h / 2) - Int(size / 2) - 4, w, size, ink, true, "center")
    end if
end sub

' OK on the code screen: "Watch a demo" (the live Demo tournament). Back leaves the demo for the code (a new one if
' it ran out). On a club's screen OK or ✱ opens TV options (Reload screen, Pair a new code, Close)
function onKeyEvent(key as String, press as Boolean) as Boolean
    if not press then return false
    if m.menu <> "" then return menuKey(key)
    if key = "OK" and token() = "" and not m.demo and m.top.findNode("pair").visible
        m.demo = true
        nextStep()
        return true
    end if
    if key = "back" and m.demo
        m.demo = false
        stopVideo()
        m.pairing = invalid
        nextStep()
        return true
    end if
    if (key = "OK" or key = "options") and token() <> "" and not m.demo
        openMenu("opts", 1)
        return true
    end if
    return false
end function

' ---- TV options ----
sub openMenu(which as String, at as Integer)
    m.menu = which
    m.pick = at
    m.top.findNode("veil").visible = true
    m.top.findNode("opts").visible = (which = "opts")
    m.top.findNode("sure").visible = (which = "sure")
    hideHint()
    club = ""
    name = "This TV"
    if m.last <> invalid
        if m.last.club <> invalid and m.last.club.name <> invalid then club = m.last.club.name
        if m.last.tv <> invalid and m.last.tv.name <> invalid then name = m.last.tv.name
    end if
    if which = "opts"
        m.top.findNode("optName").text = UCase(name)
        m.top.findNode("optClub").text = club
    else
        if club = "" then club = "its club"
        m.top.findNode("sureText").text = "This TV leaves " + club + " and comes off its TV list in the Manager. It will show a new code you can add to any club."
    end if
    paintMenu()
    stillThere()
end sub

sub closeMenu()
    m.menu = ""
    m.top.findNode("menuTimer").control = "stop"
    for each id in ["veil", "opts", "sure"]
        m.top.findNode(id).visible = false
    end for
end sub

' never left stuck open on a club TV
sub stillThere()
    t = m.top.findNode("menuTimer")
    t.control = "stop"
    t.control = "start"
end sub

sub paintMenu()
    if m.menu = "sure" then ids = ["s0", "s1"] else ids = ["o0", "o1", "o2"]
    for i = 0 to ids.Count() - 1
        sel = (i = m.pick)
        if sel then m.top.findNode(ids[i]).color = "0xE8C547FF" else m.top.findNode(ids[i]).color = "0x13261DFF"
        if sel then m.top.findNode(ids[i] + "t").color = "0x1A1A10FF" else m.top.findNode(ids[i] + "t").color = "0xDFE8E1FF"
    end for
end sub

function menuKey(key as String) as Boolean
    stillThere()
    if m.menu = "sure"
        n = 2
        prevKey = "left"
        nextKey = "right"
    else
        n = 3
        prevKey = "up"
        nextKey = "down"
    end if
    if key = prevKey
        m.pick = (m.pick + n - 1) mod n
    else if key = nextKey
        m.pick = (m.pick + 1) mod n
    else if key = "back" or key = "options"
        if m.menu = "sure" then openMenu("opts", 1) else closeMenu()
        return true
    else if key = "OK"
        if m.menu = "opts"
            if m.pick = 0
                closeMenu()
                nextStep()
            else if m.pick = 1
                openMenu("sure", 1)
            else
                closeMenu()
            end if
        else
            if m.pick = 0 then openMenu("opts", 1) else leaveClub()
        end if
        return true
    end if
    paintMenu()
    return true
end function

' "Pair a new code": this TV leaves its club (and the Manager's TV list), then shows a new code
sub leaveClub()
    closeMenu()
    a = CreateObject("roSGNode", "Api")
    a.op = "leave"
    a.body = { token: token() }
    a.observeField("result", "onLeft")
    m.leaveApi = a
    a.control = "RUN"
end sub

sub onLeft()
    s = m.leaveApi.status
    if s = 0 or s >= 500
        showNote("Can’t reach Flagcast. Check the Roku’s internet and try again.")
        return
    end if
    club = ""
    if m.last <> invalid and m.last.club <> invalid and m.last.club.name <> invalid then club = m.last.club.name
    m.reg.Delete("token")
    m.reg.Flush()
    m.pairing = invalid
    m.last = invalid
    stopVideo()
    m.top.findNode("again").control = "stop"
    if club = "" then showNote("✓ This TV is ready for a new club") else showNote("✓ This TV left " + club)
    nextStep()
end sub

sub showHint()
    if m.hinted then return
    m.hinted = true
    m.top.findNode("hint").visible = true
    m.top.findNode("hintTimer").control = "start"
end sub

sub hideHint()
    m.top.findNode("hint").visible = false
end sub

sub showNote(t as String)
    m.top.findNode("noteText").text = t
    m.top.findNode("note").visible = true
    nt = m.top.findNode("noteTimer")
    nt.control = "stop"
    nt.control = "start"
end sub

sub hideNote()
    m.top.findNode("note").visible = false
end sub
