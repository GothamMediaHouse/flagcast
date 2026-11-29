// The feed the native Flagcast TV apps draw (tv.js serves it): the board's pages as data. No Cloudflare imports, so tests run it in Node.
import { leaderboard, board, indivBoard, showsTotal, multiRound, roundName, roundDay, fmtPar, FORMATS, formatName, matches, cup, fmtPts, individuals, hasIndividuals, contestLeader, fmtDist, camTitle, holeStats, skins } from './public/golf/core.js';

const abs = (origin, u) => (!u ? '' : /^https:\/\//.test(u) ? u : u.startsWith('/') ? origin + u : '');
const isHLS = (u) => /^https:\/\/.+\.m3u8(\?|$)/.test(u || '');

/**
 * What a native TV app draws: the same pages the board shows (board/index.html), as data, for one screen.
 * Pages: lb (a leaderboard page), cam (a par 3 camera, HLS only), sponsor, sponsors, phone (QR for live scores).
 * look 2 (apps from 29 Nov 2026 send feed: 2): the board's new look, so every TV matches. Leaderboard rows say which is the
 * leader, a leaderboard page carries its side column (rail), a matches page its cup and matches, a camera its hole's
 * contests and numbers, and the board's other pages come too (contests, skins, fund, schedule). Older apps get look 1.
 */
export function tvFeed(S, screenId, origin = 'https://flagcast.app', look = 1) {
  const now = Date.now(), stab = S.format?.type === 'stableford', rows = S.screens?.rows || 10, secsDefault = S.screens?.seconds || 12;
  const sponsorOf = (x) => ({ name: x.name, line: x.line || '', logo: x.logo ? `${origin}/golf/api/tv/sponsor/${S.id}/${x.id}` : '' });
  const spot = (k, hole) => (S.sponsors || []).filter((x) => x.spot === k && (!hole || (x.holes || []).includes(hole)));
  const mode = stab ? 'Points' : S.format?.show === 'gross' ? 'Gross' : 'Net';
  const cams = { ...(S.cams || {}), ...(S.live?.cams || {}) };
  const tot = showsTotal(S);
  const rsub = (l) => (l.rounds || []).map((r, i) => (r ? `R${i + 1} ${fmtPar(r.score, stab).replace(' pts', '')}` : '')).filter(Boolean).join(' · ');
  const lbPages = (fl, secs) => {
    const lb = board(S, S.scores || {}, { flight: fl || null });
    if (!lb.length) return [];
    const pages = Math.min(4, Math.max(1, Math.ceil(lb.length / rows))), lsp = spot('leaderboard')[0];
    return Array.from({ length: pages }, (_, p) => ({
      k: 'lb', secs: secs || secsDefault, title: 'Leaderboard',
      sub: `${fl ? `Flight ${fl}` : formatName(S)} · ${multiRound(S) ? `${roundName(S)} · ` : ''}${mode}${tot ? ' · Total' : ''}${S.locked ? ' · Final results' : ''}`,
      page: p + 1, pages, sponsor: lsp ? sponsorOf(lsp) : null, points: stab,
      // multi-day: each round's score under the name ("R1 −7 · R2 −4"); the score is the total
      rows: lb.slice(p * rows, p * rows + rows).map((l) => ({ pos: String(l.pos), name: l.name, sub: tot ? rsub(l) : l.sub && l.sub !== l.name ? l.sub : '',
        score: l.played ? fmtPar(l.score, stab).replace(' pts', '') : '—', under: !stab && !!l.played && l.score < 0, thru: String(l.thru || '').replace('Starts ', '#'),
        ...(look >= 2 ? { lead: p === 0 && !!l.played && /^T?1$/.test(String(l.pos)) } : {}) })),
      ...(look >= 2 && S.screens?.side !== false ? { rail: rail() } : {}),
    }));
  };
  // the leaderboard's side column: the field's aces, eagles and birdies, and the contests' leaders
  let railMemo = null;
  const rail = () => {
    if (railMemo) return railMemo;
    let aces = 0, eagles = 0, birdies = 0;
    for (const h of S.course?.holes || []) { const st = holeStats(S, S.scores || {}, h.n); aces += st.aces.length; eagles += st.eagle; birdies += st.birdie; }
    const contests = (S.contests || []).map((c) => ({ c, l: contestLeader(c, true)[0] })).filter((x) => x.l).slice(0, 2)
      .map(({ c, l }) => ({ label: c.kind === 'ld' ? 'Long drive' : 'Closest to the pin', hole: c.hole, name: l.name, dist: fmtDist(c, l.dist) }));
    return (railMemo = { aces, eagles: eagles - aces, birdies, contests });
  };
  // match play and Individuals go to the TV apps as leaderboard pages too, so every TV app can draw them as they are:
  // a match is a row (its number, "Fox / Lee v Park / Ortiz", "2 UP", thru) and the cup score goes in the subtitle
  const tname = (id) => { const t = (S.teams || []).find((x) => x.id === id); return t ? t.name || (t.players || []).map((p) => String(p.name || '').split(' ').pop()).join(' / ') : ''; };
  const matchPages = (secs) => {
    const list = matches(S, S.scores || {}); if (!list.length) return [];
    const c = cup(S, S.scores || {}, list), per = look >= 2 ? 16 : rows, pages = Math.min(4, Math.ceil(list.length / per)), lsp = spot('leaderboard')[0];
    return Array.from({ length: pages }, (_, p) => ({
      k: 'lb', secs: secs || secsDefault, title: 'Matches',
      sub: `${formatName(S)}${c.on ? ` · ${c.a} ${fmtPts(c.A)}, ${c.b} ${fmtPts(c.B)}` : ''}${S.locked ? ' · Final results' : ''}`,
      page: p + 1, pages, sponsor: lsp ? sponsorOf(lsp) : null, points: false,
      rows: list.slice(p * per, p * per + per).map((r, i) => {
        const w = r.winner || r.leader, a = tname(r.a), b = tname(r.b);
        return { pos: String(p * per + i + 1), name: `${a} v ${b}`, sub: w ? `${w === 'A' ? a : b} ${r.done ? 'won' : 'leads'}` : r.done ? 'Halved' : '',
          score: r.done ? (r.halved ? '½' : r.text) : r.started ? r.text : '—', under: false, thru: r.done ? 'F' : r.started ? String(r.thru) : String(r.thru).replace('Starts ', '#') };
      }),
      // look 2: the cup as the headline, and each match as a bar coloured by who's up (A red, B blue, ld the leader's yellow)
      ...(look >= 2 ? {
        cup: c.on ? { a: c.a, b: c.b, A: fmtPts(c.A), B: fmtPts(c.B), share: (c.nowA + (c.total - c.nowA - c.nowB) / 2) / Math.max(1, c.total),
          note: `${fmtPts(c.toWin)} to win${c.left ? ` · if it ended now: ${c.a} ${fmtPts(c.nowA)}, ${c.b} ${fmtPts(c.nowB)}` : ' · Final'}` } : null,
        matches: list.slice(p * 16, p * 16 + 16).map((r) => {
          const w = r.winner || r.leader, T = (id) => (S.teams || []).find((t) => t.id === id);
          const col = !w ? '' : c.on ? (T(w === 'A' ? r.a : r.b)?.side || w) : 'ld';
          return { a: tname(r.a), b: tname(r.b), text: r.done ? (r.halved ? '½' : r.text) : r.started ? r.text : '—',
            small: r.done ? (r.halved ? 'halved' : 'final') : r.started ? `thru ${r.thru}` : String(r.thru === '—' ? 'not started' : r.thru).toLowerCase(),
            col, done: !!r.done, lo: w === 'A' ? 'b' : w === 'B' ? 'a' : '' };
        }),
      } : {}),
    }));
  };
  const indivPages = (fl, secs) => {
    if (!S.format?.indiv || !hasIndividuals(S)) return [];
    const lb = indivBoard(S, S.scores || {}, { flight: fl || null }); if (!lb.length) return [];
    const pages = Math.min(4, Math.max(1, Math.ceil(lb.length / rows)));
    return Array.from({ length: pages }, (_, p) => ({
      k: 'lb', secs: secs || secsDefault, title: 'Individuals', sub: `${fl ? `Flight ${fl}` : 'Every player'} · ${mode}${S.locked ? ' · Final results' : ''}`,
      page: p + 1, pages, sponsor: null, points: stab,
      rows: lb.slice(p * rows, p * rows + rows).map((l) => ({ pos: String(l.pos), name: l.name, sub: l.sub && l.sub !== l.name ? l.sub : '',
        score: l.played ? fmtPar(l.score, stab).replace(' pts', '') : '—', under: !stab && !!l.played && l.score < 0, thru: String(l.thru || '').replace('Starts ', '#'),
        ...(look >= 2 ? { lead: p === 0 && !!l.played && /^T?1$/.test(String(l.pos)) } : {}) })),
    }));
  };
  // a camera page: hole 0 is the clubhouse. label is what the camera is ("Hole 7 · Closest to the pin", "Clubhouse"),
  // pro is who's sending from an iPhone (Go live), leader is a contest's leader on that hole ("Reyes / Fox · 4 ft 2 in")
  const camPage = (n, secs) => {
    const h = n === 0 ? { n: 0, par: 0 } : (S.course?.holes || []).find((x) => x.n === n); if (!h) return [];
    const u = cams[n]; const cs = spot('cam', n)[0];
    const ct = (S.contests || []).find((c) => c.hole === n && n), lead = ct ? contestLeader(ct, true)[0] : null;
    return isHLS(u) ? [{ k: 'cam', secs: secs || Math.round(secsDefault * 1.5), hole: n, par: h.par, yards: h.yards || h.yds || 0, url: u, sponsor: cs ? sponsorOf(cs) : null,
      label: camTitle(S, n), pro: S.golive?.[n] ? String(S.golive[n].by || 'the pro') : '', leader: lead ? `${lead.name} · ${fmtDist(ct, lead.dist)}` : '',
      ...(look >= 2 && n ? holeExtras(h) : {}) }] : [];
  };
  // look 2: a hole's camera page floats its contests and numbers over the picture; its hole sponsor sits in the lower third
  const holeExtras = (h) => {
    const st = holeStats(S, S.scores || {}, h.n), hs = spot('hole', h.n)[0] || (S.sponsors || []).find((x) => !x.spot && (x.holes || []).includes(h.n));
    return {
      facts: [h.yds || h.yards ? `${h.yds || h.yards} yds` : '', `Par ${h.par}`, h.hcp ? `SI ${h.hcp}` : '', st.avg ? `Avg ${st.avg.toFixed(2)}` : ''].filter(Boolean).join(' · '),
      stats: { aces: st.aces.length, birdies: st.birdie + st.eagle - st.aces.length, pars: st.par0, over: st.bogey + st.worse },
      contests: (S.contests || []).filter((c) => c.hole === h.n).map(contestCard),
      hole_sponsor: hs ? sponsorOf(hs) : null,
    };
  };
  const contestCard = (c) => {
    const l = contestLeader(c, true).slice(0, 3), h = (S.course?.holes || [])[c.hole - 1];
    return { label: c.kind === 'ld' ? 'Longest drive' : 'Closest to the pin', hole: c.hole, par: h?.par || 0,
      top: l.map((e) => ({ name: e.name, dist: fmtDist(c, e.dist) })), prize: c.prize ? `Winner gets ${c.prize.toLocaleString()} points` : '', sponsor: c.sponsor || '' };
  };
  const SPOTS = { title: 'Title sponsor', leaderboard: 'Leaderboard', cam: 'Par 3 cameras', contest: 'Contests', turn: 'The turn', ace: 'Hole in one' };
  const spotName = (x) => (x.spot === 'hole' && (x.holes || []).length ? `Hole ${x.holes.join(', ')}` : SPOTS[x.spot] || '');
  const morePage = (k, secs) => {
    if (look < 2) return [];
    secs = secs || secsDefault;
    if (k === 'contests') return (S.contests || []).length ? [{ k, secs, cards: S.contests.map(contestCard), own: S.contests.some((c) => c.self) }] : [];
    if (k === 'skins') {
      if (!S.screens?.skins) return [];
      const sk = skins(S, S.scores || {}).slice(0, (S.course?.holes || []).length || 18); if (!sk.length) return [];
      let pot = 1; for (const x of sk) { if (x.won) pot = 1; else if (x.tied) pot++; }
      const most = {}; for (const x of sk) if (x.won) most[x.won.name] = (most[x.won.name] || 0) + (x.worth || 1);
      return [{ k, secs, holes: sk.map((x) => ({ n: x.hole, state: x.won ? 'won' : x.tied ? 'tied' : 'open', text: x.won ? `${x.won.name}${x.worth > 1 ? ` · ${x.worth} skins` : ''}` : x.tied ? 'Tied, carries' : 'Playing' })),
        carry: pot, most: Object.entries(most).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => ({ name, n })) }];
    }
    if (k === 'fund') { const f = S.fund; if (!f?.on) return []; const pct = f.goal ? Math.min(100, Math.round(f.raised / f.goal * 100)) : 0;
      return [{ k, secs, label: f.label || 'Raised today', amount: `$${Math.round(f.raised || 0).toLocaleString()}`, pct, text: f.goal ? `${pct}% of our $${Math.round(f.goal).toLocaleString()} goal${f.give ? ` · Give at ${String(f.give).replace(/^https:\/\//, '')}` : ''}` : '' }]; }
    if (k === 'schedule') return (S.schedule || []).length ? [{ k, secs, items: S.schedule.map((x) => ({ time: String(x.time || ''), what: String(x.what || '') })) }] : [];
    return [];
  };
  const page = (it) => {
    const secs = it.secs;
    if (it.k === 'matches' || (it.k === 'lb' && S.format?.type === 'match')) return matchPages(secs);
    if (it.k === 'indiv') return indivPages(it.fl, secs);
    if (it.k === 'lb') return lbPages(it.fl, secs);
    if (it.k === 'cam' || it.k === 'p3') return camPage(it.k === 'cam' && it.hole === 0 ? 0 : it.hole || (S.course?.holes || []).find((h) => h.par === 3 && isHLS(cams[h.n]))?.n, secs);
    if (it.k === 'sponsor') { const x = (S.sponsors || []).find((y) => y.id === it.sponsor); return x ? [{ k: 'sponsor', secs: secs || secsDefault, ...sponsorOf(x) }] : []; }
    if (it.k === 'sponsors') return (S.sponsors || []).length ? [{ k: 'sponsors', secs: secs || secsDefault,
      list: (look >= 2 ? [...spot('title'), ...S.sponsors.filter((x) => x.spot !== 'title')] : S.sponsors).slice(0, 12).map((x) => ({ ...sponsorOf(x), ...(look >= 2 ? { spot: spotName(x), title: x.spot === 'title' } : {}) })) }] : [];
    return morePage(it.k, secs);
  };
  const phone = { k: 'phone', secs: 12, url: `${origin.startsWith('https:') ? origin : 'https://flagcast.app'}/g/${S.id}`, text: 'Live scores on your phone' };

  let pages = [];
  const f = S.live?.force?.[screenId];
  if (f && !(f.until && now >= f.until)) pages = page({ ...f, secs: 3600 });
  if (!pages.length) {
    const d = (S.displays || []).find((x) => x.id === screenId);
    if (d?.playlist?.length) pages = d.playlist.flatMap(page);
    if (!pages.length) { // the board's usual pages
      if (S.format?.type === 'match') pages.push(...matchPages());
      else for (const fl of (S.flights || []).length > 1 ? S.flights : [null]) pages.push(...lbPages(fl));
      for (const fl of (S.flights || []).length > 1 ? S.flights : [null]) pages.push(...indivPages(fl));
      for (const h of (S.course?.holes || []).filter((x) => x.par === 3)) pages.push(...camPage(h.n));
      if (look >= 2 && (S.contests || []).some((c) => c.kind === 'ld' || !isHLS(cams[c.hole]))) pages.push(...morePage('contests'));
      pages.push(...morePage('skins'), ...morePage('fund'));
      if ((S.sponsors || []).length) pages.push(page({ k: 'sponsors' })[0]);
      for (const x of spot('slide')) pages.push({ k: 'sponsor', secs: secsDefault, ...sponsorOf(x) });
    }
    const at = pages.map((x) => x.k).lastIndexOf('lb') + 1;
    if (at) pages.splice(at, 0, phone);
  }
  if (!pages.length) pages = [{ k: 'empty', secs: 30, text: 'Scores will show here once the first group is out.' }];

  const take = S.live?.take && now < (S.live.take.at || 0) + (S.live.take.secs || 25) * 1000 && S.live.take.kind !== 'replay'
    ? { kind: S.live.take.kind, text: S.live.take.text || '', until: S.live.take.at + S.live.take.secs * 1000 } : null;
  const brand = S.brand || {};
  return {
    v: S.v || 0, title: S.screens?.title || S.name || 'Leaderboard', ticker: S.screens?.ticker || '', flash: S.flash?.text || '',
    logo: abs(origin, brand.logo), accent: brand.accent || '', flagcast: !!brand.demo, title_sponsor: spot('title')[0] ? sponsorOf(spot('title')[0]) : null,
    locked: !!S.locked, take, pages,
    // look 2: the top bar's colour (the club's, darkened for white text; Flagcast green otherwise), the line under the
    // title, the round, and the background (club colour or plain black)
    ...(look >= 2 ? { color: clubColour(brand.accent) || '#1c4a37', sub: [S.club, S.screens?.title && S.screens.title !== S.name ? S.name : '', formatName(S)].filter(Boolean).join(' · '),
      round: multiRound(S) ? `${roundName(S)}${roundDay(S) ? ` · ${roundDay(S)}` : ''}` : '', bg: S.screens?.bg === 'black' ? 'black' : 'club' } : {}),
  };
}

/** the club's colour for a top bar, darkened until white text on it reads easily (contrast 4.5:1 or more); '' when there's none */
export function clubColour(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim()); if (!m) return '';
  let [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  const lum = () => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
  for (let k = 0; k < 20 && 1.05 / (lum() + 0.05) < 4.5; k++) [r, g, b] = [r, g, b].map((v) => Math.round(v * 0.88));
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
