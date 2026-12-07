// Flagcast (golf): live scoring for golf tournaments. One Durable Object per tournament holds the
// setup and every score, and pushes each change to the open pages over a WebSocket. The scoring math lives in
// public/golf/core.js and runs in the pages, so this file only checks who may change what and stores it.
//
//   POST /golf/api/new                    { token, name } or { pass, name } → { id, key }   (club accounts: see clubs.js)
//   GET  /golf/api/<id>/state              the public state (setup without codes, scores, contests…)
//   GET  /golf/api/<id>/ws                 WebSocket: { t: 'state', s } on connect and after every change
//   POST /golf/api/<id>/cart               { code } → { teams: [ids] }   which teams a cart's QR code scores for
//   POST /golf/api/<id>/score              { code, team, list: [{ p, h, v, at }] }   p = player id or 'T'
//   POST /golf/api/<id>/desk               { key, op, … }   the tournament desk (see desk() below)
//   POST /golf/api/<id>/pro                { pin, op, … }   a golf pro or marshal with a PIN from the Manager (see pro() below)
//   POST /golf/api/<id>/where              { code, team, at?: [lat, lng], acc, hole, hide? }   a group's spot, from a scorecard with GPS on
//                                          → { groups }   where the other groups are, for the golfers' course map
//   POST /golf/api/<id>/live               { code, team, token, env, player? } | { code, team, token, end: true }   the lock screen live view (liveact.js)
//   GET  /golf/api/<id>/photo/<slot>       a photo the club added: cover, h<n> (a hole), s-<sponsor id> (a banner)
//   POST /golf/api/<id>/enter              { code, team, contest, player, dist, at?: [lat, lng], acc? }   a golfer's own long drive / closest to the pin
//                                          (only when the contest lets golfers enter; at = where the phone is, for a GPS drive from the tee)
//   POST /golf/api/<id>/hit                { list: [{ s: sponsorId, k: 'view'|'tap'|'secs', n }] }   sponsor counts for the report
//   GET  /golf/api/demo                    → { id, name, code, team }   "Try a demo": the newest Demo tournament and its sample cart
//   POST /golf/api/round                   { course, nine, show, players } → { id, key, code, team }   a casual round (round.js)
//   POST /golf/api/<id>/join               a member's sign-up (signup.js): { op: 'add', name, email, index, ghin, players, with } → { status, token }
//                                          | { op: 'get'|'change'|'cancel', token, … } their own sign-up | { op: 'resend', email } their link again
//
// Pages: /g/<id> live page · /g/<id>/join sign-up page · /g/<id>/board screens · /g/<id>/desk#<key> desk · /g/<id>/map#<key> course map · /g/<id>/s/<code> cart · /g/<id>/cards QR cards
import { DurableObject } from 'cloudflare:workers';
import { defaultHoles, courseHcp, leaderboard, contestNeedsOk, teamBall, CLIP_BACK, paceGoal, paceOrder, dateNow } from './public/golf/core.js';
import { trackingOn, cleanPin, yds, holeMap, mapped } from './public/golf/gps.js';
import { fetchGolf, buildMap, greensOf, greenFor, keepGreens, centre } from './public/golf/osm.js';
import { boxAround } from './clubcourse.js';
import { demoGroups, demoPace } from './demogroups.js';
import { same, pinProblem, mergeTeams, stamp, keepMatch, PIN_WAIT, PIN_TRIES_IP, PIN_TRIES_ALL } from './setup.js';
import { clubs, sendBatch } from './clubs.js';
import { EMAILS, mailHtml, mailText, cleanEmail } from './mail.js';
import { clubCourse } from './clubcourse.js';
import { resultsRows, ghinRows } from './report.js';
import { tidyPlan, stripPersonal, dropOldReplays, dropTeamClips, pruneInvites, findPerson, forgetPerson, juniorFlags } from './privacy.js';
import { camPlaylist } from './stream.js';
import { tv } from './tv.js';
import { newRound } from './round.js';
import { liveCard, cardKey, livePayload, sendLive, TOKEN, LIVE_MAX, LIVE_HOURS } from './liveact.js';
import { brandFor, logoOf, cleanLogo, decodeLogo, cleanPhoto, photoLinks, PHOTO_SLOT } from './brand.js';
import { cleanSignupSettings, signupClosed, cleanEntry as cleanSignup, tally, spotsLeft, promote, forDesk, forMember, headcount, makeGroups, flightsFor, nextCarts, SIGNUP_MAX, SIGNUP_MAILS } from './signup.js';

const ID = /^[a-z0-9]{8}$/;
export const CASUAL_MAP_WAIT = 10 * 60000, CASUAL_MAP_TRIES = 6; // a hole map for a tournament without one, tried again in the background (autoMap)
export const GREEN_TRIES = 3; // the green outlines for a map made before they were kept (autoMap), asked of OpenStreetMap this many times
const CODE = /^[A-HJ-NP-Z2-9]{6}$/;
const rand = (n, abc) => { const b = crypto.getRandomValues(new Uint8Array(n)); return [...b].map((x) => abc[x % abc.length]).join(''); };
const newId = () => rand(8, 'abcdefghijkmnpqrstuvwxyz23456789');
export const newCode = () => rand(6, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
// the Flagcast phone app runs its pages from the phone itself, so the API answers those origins too
const APP_ORIGINS = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost', 'ionic://localhost']);
const cors = (request, r) => {
  const o = request.headers.get('Origin');
  if (!o || !APP_ORIGINS.has(o) || r.status === 101) return r;
  const h = new Headers(r.headers); h.set('Access-Control-Allow-Origin', o); h.set('Vary', 'Origin');
  return new Response(r.body, { status: r.status, headers: h });
};
const preflight = (request) => new Response(null, { status: 204, headers: {
  'Access-Control-Allow-Origin': APP_ORIGINS.has(request.headers.get('Origin')) ? request.headers.get('Origin') : 'null',
  'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } });

const PAGES = { '': '/golf/live/', board: '/golf/board/', desk: '/golf/desk/', cards: '/golf/cards/', map: '/golf/map/', notice: '/golf/notice/', join: '/golf/join/' };

// which live inputs are Flagcast's cameras, remembered for a while so playlist reloads (every 2 s per viewer) don't
// all go to the directory
const camOK = new Map();
async function isCam(env, uid) {
  const c = camOK.get(uid); if (c && Date.now() - c.at < (c.ok ? 600e3 : 30e3)) return c.ok;
  const r = await env.CLUBS.get(env.CLUBS.idFromName('directory')).fetch(new Request('https://clubs/streamok', { method: 'POST', body: JSON.stringify({ uid }) }));
  const ok = !!(await r.json().catch(() => ({}))).ok;
  if (camOK.size > 500) camOK.clear();
  camOK.set(uid, { ok, at: Date.now() }); return ok;
}

// Admin's "create" (a new club) and "setcourse" (a club's course) with a course picked: { course: { id, tee } }. The worker
// looks it up (the directory can't reach the course lookup itself) and sends the directory the finished scorecard and
// hole map; a card or map sent by the app itself is never kept. The answer says what was filled in (courseNote).
export async function adminWithCourse(request, env, find = clubCourse) {
  const text = await request.text();
  let b; try { b = JSON.parse(text); } catch { return clubs(new Request(request.url, { method: 'POST', headers: request.headers, body: text }), env, 'admin'); }
  delete b.card; delete b.map;
  let note = '';
  if ((b.op === 'create' || b.op === 'setcourse') && b.course && b.course.id) {
    // only for Flagcast staff: check who's asking before using a lookup
    const ok = await clubs(new Request(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify({ ...b, op: 'staffcheck' }) }), env, 'admin');
    if (!ok.ok) return ok;
    try { const got = await find(env, b.course); b.card = got.card; b.map = got.map; note = got.note; }
    catch (e) {
      if (b.op === 'setcourse') return json({ error: e.message || 'The course lookup didn’t work.' }, 502);
      note = `The club is set up, but its course wasn’t added: ${e.message || 'the lookup didn’t work.'}`;
    }
  }
  delete b.course;
  const r = await clubs(new Request(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(b) }), env, 'admin');
  if (!note || !r.ok) return r;
  const j = await r.json().catch(() => null);
  return j ? json({ ...j, courseNote: note }) : r;
}

export async function golf(request, env) {
  const url = new URL(request.url);
  let m;
  if (request.method === 'OPTIONS' && url.pathname.startsWith('/golf/api/')) return preflight(request);
  // "Try a demo" in the player and TV apps: the live Demo tournament and its sample cart, no code or sign-in
  if (url.pathname === '/golf/api/demo' && (request.method === 'GET' || request.method === 'HEAD')) {
    const none = () => cors(request, json({ error: 'The demo isn’t available right now. Try again later.' }, 404));
    const r = await env.CLUBS.get(env.CLUBS.idFromName('directory')).fetch(new Request('https://clubs/demo-find', { method: 'POST', body: '{}' }));
    const { id } = await r.json().catch(() => ({}));
    if (!id) return none();
    const t = await env.GOLF.get(env.GOLF.idFromName(id)).fetch(new Request(`https://golf/golf/api/${id}/try`, { method: 'POST', body: '{}' }));
    if (!t.ok) return none();
    return cors(request, json(await t.json()));
  }
  // making a tournament and the club accounts go through the club directory (clubs.js)
  if (url.pathname === '/golf/api/new') return cors(request, await clubs(request, env, 'new'));
  // a casual round from the player app: any course, one group, no club (round.js)
  if (url.pathname === '/golf/api/round') return cors(request, await newRound(request, env));
  // Admin adding a club with its course: look the course up (scorecard, tees, hole map) here, then the directory keeps it
  if (url.pathname === '/golf/api/club/admin' && request.method === 'POST') return cors(request, await adminWithCourse(request, env));
  if ((m = url.pathname.match(/^\/golf\/api\/club\/(start|verify|login|apple|google|config|setpass|me|request|invite|uninvite|hide|signout|admin|brand|cameras|camera|switchers|switch)$/))) return cors(request, await clubs(request, env, m[1]));
  // a club's logo, for the Manager apps and Admin (its tournaments serve their own at /golf/api/<id>/logo)
  if ((m = url.pathname.match(/^\/golf\/api\/club\/logo\/([a-z0-9]{4,10})$/)) && request.method === 'GET') {
    const r = await env.CLUBS.get(env.CLUBS.idFromName('directory')).fetch(new Request(`https://clubs/logo-get`, { method: 'POST', body: JSON.stringify({ club: m[1] }) }));
    const j = await r.json().catch(() => ({})); const l = decodeLogo(j.logo);
    if (!l) return json({ error: 'This club has no logo yet.' }, 404);
    return new Response(l.bytes, { headers: { 'Content-Type': l.type, 'Cache-Control': 'public, max-age=86400', 'Access-Control-Allow-Origin': '*',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" } });
  }
  // Sign in with Google from the Manager apps: Google posts the ID token here (form, with its double-submit CSRF
  // cookie), and the app's sign-in sheet gets the Flagcast session back on flagcastmanager://signin
  // Sign in with Apple on the web, Mac and Windows (Apple's JS, form_post): Apple posts the ID token here with the state
  // the sign-in page made (and kept in a cookie, so nobody else's page can post a sign-in in). The apps get the session
  // on flagcastmanager://signin; the website on /golf/#signin=… (the fragment never reaches a server)
  if (url.pathname === '/golf/api/club/apple-web' && request.method === 'POST') {
    const f = await request.formData().catch(() => null);
    const state = String(f?.get('state') || ''), cookie = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)fc_apple_state=([^;]+)/)?.[1];
    const mode = state.split('.')[1] || 'web';
    const back = (q) => mode === 'app' ? Response.redirect(`flagcastmanager://signin?${q}`, 302)
      : new Response(null, { status: 302, headers: { Location: `/golf/${mode === 'admin' ? 'admin/' : ''}#${q.replace(/^token=/, 'signin=')}`, 'Set-Cookie': 'fc_apple_state=; Path=/golf/; Max-Age=0; Secure; SameSite=None' } });
    if (!f || !cookie || !state || state !== decodeURIComponent(cookie)) return back('error=' + encodeURIComponent('That Apple sign-in didn’t work. Try again.'));
    const r = await clubs(new Request(request.url, { method: 'POST', body: JSON.stringify({ identityToken: f.get('id_token') }) }), env, 'apple');
    const j = await r.json().catch(() => ({}));
    return back(j.token ? `token=${encodeURIComponent(j.token)}` : `error=${encodeURIComponent(j.error || 'That Apple sign-in didn’t work.')}`);
  }
  if (url.pathname === '/golf/api/club/google-app' && request.method === 'POST') {
    const f = await request.formData().catch(() => null);
    const cookies = request.headers.get('Cookie') || '';
    const cookie = cookies.match(/(?:^|;\s*)g_csrf_token=([^;]+)/)?.[1];
    // where the sign-in page said to send the session: the apps (the default), the website or Admin
    const mode = cookies.match(/(?:^|;\s*)fc_google_mode=(app|web|admin)(?:;|$)/)?.[1] || 'app';
    const back = (q) => mode === 'app' ? Response.redirect(`flagcastmanager://signin?${q}`, 302)
      : new Response(null, { status: 302, headers: { Location: `/golf/${mode === 'admin' ? 'admin/' : ''}#${q.replace(/^token=/, 'signin=')}`, 'Set-Cookie': 'fc_google_mode=; Path=/golf/; Max-Age=0; Secure; SameSite=None' } });
    if (!f || !cookie || f.get('g_csrf_token') !== cookie) return back('error=' + encodeURIComponent('That Google sign-in didn’t work. Try again.'));
    const r = await clubs(new Request(request.url, { method: 'POST', body: JSON.stringify({ idToken: f.get('credential') }) }), env, 'google');
    const j = await r.json().catch(() => ({}));
    return back(j.token ? `token=${encodeURIComponent(j.token)}` : `error=${encodeURIComponent(j.error || 'That Google sign-in didn’t work.')}`);
  }
  // the Flagcast TV apps and the TV page (tv.js)
  if (url.pathname.startsWith('/golf/api/tv/')) return cors(request, await tv(request, env));
  // NDI cameras on Cloudflare Stream: Flagcast's own HLS for them, with a rewind window and replay clips (stream.js).
  // Only for live inputs Flagcast made (the directory's streams table), so this can't relay anyone else's video.
  if ((m = url.pathname.match(/^\/golf\/api\/cam\/([0-9a-f]{32})\/(video|[va][0-9]{1,12})\.m3u8$/))) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Use GET' }, 405);
    if (!(await isCam(env, m[1]))) return json({ error: 'There is no Flagcast camera at this address.' }, 404);
    return camPlaylist(fetch, m[1], m[2], url.searchParams);
  }
  // the photos a club added for its golfers (brand.js): GET only
  if ((m = url.pathname.match(/^\/golf\/api\/([a-z0-9]{8})\/photo\/([a-z0-9-]{1,14})$/)) && (request.method === 'GET' || request.method === 'HEAD')) {
    return cors(request, await env.GOLF.get(env.GOLF.idFromName(m[1])).fetch(request));
  }
  if ((m = url.pathname.match(/^\/golf\/api\/([a-z0-9]{8})\/(state|ws|cart|score|desk|pro|hit|where|live|logo|enter|clip|join)$/))) {
    const stub = env.GOLF.get(env.GOLF.idFromName(m[1]));
    return cors(request, await stub.fetch(request));
  }
  if ((m = url.pathname.match(/^\/g\/([a-z0-9]{8})(?:\/(board|desk|cards|map|notice|join|s\/[A-HJ-NP-Z2-9]{6}))?\/?$/)) && request.method === 'GET') {
    const page = m[2]?.startsWith('s/') ? '/golf/score/' : PAGES[m[2] || ''];
    const r = await env.ASSETS.fetch(new Request(new URL(page, url), request));
    const h = new Headers(r.headers); h.set('Cache-Control', 'no-cache'); h.set('X-Robots-Tag', 'noindex'); h.set('Referrer-Policy', 'no-referrer');
    return new Response(r.body, { status: r.status, headers: h });
  }
  return null;
}

const clip = (s, n) => String(s ?? '').slice(0, n);
// "Try a demo": a Demo tournament's last cart is the one the button opens (see score() and op 'try')
const TRY_RESET = 3 * 3600000;
const tryTeam = (ev) => [...(ev.teams || [])].reverse().find((t) => t.code) || null;
const isTryTeam = (ev, team) => !!ev.demo && tryTeam(ev)?.id === team.id;
// sponsor spots: title (everywhere), leaderboard, hole (scorecard + the hole's page), cam (bug on a par 3 camera),
// contest (closest to the pin / long drive on its holes), turn (card after the 9th), ace (hole-in-one take-over), slide (big-screen slide)
export const SPOTS = ['title', 'leaderboard', 'hole', 'cam', 'contest', 'turn', 'ace', 'slide'];
// what a screen's playlist can hold
// (cam = one hole's camera, full frame)
// what the switcher can put on air: a camera (hole 0 = the clubhouse) or a full-screen board
const PROGRAM_KINDS = ['cam', 'lb', 'contests', 'skins', 'sponsors'];
function programSrc(x, ev) {
  if (!x || !PROGRAM_KINDS.includes(x.k)) return null;
  if (x.k !== 'cam') return { k: x.k };
  const n = Number(x.hole);
  return Number.isInteger(n) && n >= 0 && n <= 18 && (n === 0 || ev.course.holes[n - 1]) ? { k: 'cam', hole: n } : null;
}
// what the switcher may do besides the program: take over every screen (ace, announcement, sponsor), replays, and the
// ball tracer on tee cameras (its set-up, and the line it found on a replay). Only staff: no desk link or PIN can.
const SWITCH_OPS = new Set(['take', 'replay', 'tracer', 'trace']);
// the ball tracer (public/golf/tracer.js): ev.tracer = { on, dist, auto, phones, holes: { [hole]: cal } }, a cal being
// { tee: [x, y], spot: [x, y], yds, back, h } (x, y from 0 to 1 across the camera's picture). A replay's trace:
// { at, t, pts: [[s, x, y]], seen, yds, how, name, by } (tracer.js says what each is)
export const TRACER_DEFAULT = { on: true, dist: true, auto: true, phones: true, holes: {} };
const fin = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const xy = (p) => (Array.isArray(p) && fin(p[0], 0, 1) != null && fin(p[1], 0, 1) != null ? [+(+p[0]).toFixed(4), +(+p[1]).toFixed(4)] : null);
export function cleanCal(c) {
  const tee = xy(c?.tee), spot = xy(c?.spot), yds = fin(c?.yds, 20, 600);
  if (!tee || !spot || yds == null || spot[1] >= tee[1] - 0.01) return null;
  return { tee, spot, yds: Math.round(yds), back: fin(c.back, 1, 40) ?? 6, h: fin(c.h, 0.5, 10) ?? 2.3 };
}
export function cleanTrace(tr, r, by) {
  if (!tr || !Array.isArray(tr.pts)) return null;
  const pts = [];
  for (const p of tr.pts.slice(0, 120)) {
    const t = fin(p?.[0], 0, 15), x = fin(p?.[1], -0.5, 1.5), y = fin(p?.[2], -0.5, 1.5);
    if (t == null || x == null || y == null || (pts.length && t < pts[pts.length - 1][0])) return null;
    pts.push([+t.toFixed(3), +x.toFixed(4), +y.toFixed(4)]);
  }
  if (pts.length < 2) return null;
  // the hit: within the replay (its clip starts back seconds before it was marked, and runs a few seconds after)
  const at = fin(tr.at, r.at - (r.back + 15) * 1000, r.at + 20000);
  return { at: at == null ? 0 : Math.round(at), t: fin(tr.t, 0, 300) ?? 0, pts, seen: fin(tr.seen, 0, 15) ?? 0, yds: Math.round(fin(tr.yds, 0, 450) ?? 0),
    how: tr.how === 'drawn' ? 'drawn' : 'auto', name: clip(tr.name, 60), by: clip(by, 40) };
}
const flightSecs = (tr) => (tr && tr.pts.length ? tr.pts[tr.pts.length - 1][0] : 0);
// how long a replay takes over the screens: a traced one from 3 s before the hit to just after it lands
const replaySecs = (r, secs) => num(secs, 8, 120, r.trace?.at ? Math.ceil(flightSecs(r.trace)) + 6 : r.url ? 30 : r.back + 5);
export const PAGE_KINDS = ['lb', 'matches', 'indiv', 'p3', 'cam', 'contests', 'skins', 'fund', 'sponsors', 'sponsor', 'schedule'];
// changes made on the day (desk or a pro's PIN); marshals post contest results and save replays
const INVITE_MAX = 4, INVITE_TOTAL = 1500; // emails per player (the first and 3 resends), and per tournament
const DAY_OPS = new Set(['privacy', 'fix', 'ctp', 'contest', 'check', 'flash', 'nudge', 'screen', 'take', 'lock', 'fund', 'stats', 'replay', 'scene', 'map', 'groups', 'pinsheet', 'report', 'team', 'move', 'notes', 'golive', 'camshow', 'pace', 'tvset']);
// marshals post contest results and replays of shots at their hole
const MARSHAL_OPS = new Set(['ctp', 'check', 'replay']);
// a replay with no clip link replays the hole's live camera from this many seconds before it was marked
export const REPLAY_BACK = 25;
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
// what golfers see of the other groups on the course (POST …/where): name, hole and spot, no codes. Hidden
// groups and spots older than 15 minutes are left out; your own group is marked me (even when hidden).
export const GOLFER_SPOT_MINS = 15;
// the notes golfers can send another group from the course map: ready-made only, so nothing rude gets typed.
// The desk can turn them off (day op 'notes'). Index in this list is what a phone sends.
export const GOLFER_NOTES = ['Nice round! 👏', 'Want to play through?', 'See you at the turn', 'We found a ball. Is it yours?'];
export const GOLFER_NOTE_GAP = 60000; // one note a minute from each group
export function golferGroups(ev, wh, mine, now = Date.now()) {
  const name = (t) => t.name || t.players.map((p) => String(p.name || '').split(' ').slice(-1)[0]).join(' / ');
  return ev.teams.filter((t) => { const w = wh[t.id]; return w && w.at && (t.id === mine || (!w.hide && now - w.t <= GOLFER_SPOT_MINS * 60000)); })
    .map((t) => ({ team: t.id, name: name(t), hole: wh[t.id].hole || 0, at: wh[t.id].at, acc: wh[t.id].acc || 0, t: wh[t.id].t, since: wh[t.id].since || wh[t.id].t, ...(t.id === mine ? { me: true } : {}) }))
    .concat(ev.demo ? sampleGroups(ev, wh, mine, now).map(({ start, ...g }) => g) : []);
}
// a Demo tournament: sample groups walk the course (demogroups.js) so the maps aren't empty. Teams with a real
// phone on the map (and your own) are left to that phone.
export function sampleGroups(ev, wh, mine, now = Date.now()) {
  const real = new Set(ev.teams.filter((t) => t.id === mine || (wh[t.id] && now - wh[t.id].t <= GOLFER_SPOT_MINS * 60000)).map((t) => t.id));
  return demoGroups(ev, now, real);
}

// the course map for hole GPS: per hole the tee, the front, middle and back of the green, and hazards
// (p = where you reach it, c = what carries it). Points are [lat, lng]. Shared by every tournament at the club.
const pt = (a) => (Array.isArray(a) && a.length === 2 && Math.abs(a[0]) <= 90 && Math.abs(a[1]) <= 180 && Number.isFinite(+a[0]) && Number.isFinite(+a[1])
  ? [Math.round(+a[0] * 1e6) / 1e6, Math.round(+a[1] * 1e6) / 1e6] : null);
export const HAZARDS = ['bunker', 'water', 'trees', 'layup', 'other'];
export function cleanMap(m) {
  const holes = {};
  for (let n = 1; n <= 18; n++) {
    const h = m?.holes?.[n] || m?.holes?.[String(n)]; if (!h) continue;
    const o = { tee: pt(h.tee), f: pt(h.f), m: pt(h.m), b: pt(h.b),
      // the hole's line between the tee and the green (doglegs): where the flyover and course view turn
      line: (Array.isArray(h.line) ? h.line : []).slice(0, 12).map(pt).filter(Boolean),
      // the green's outline (OpenStreetMap), for the green view: kept only with three or more good points
      ...((g) => (g.length >= 3 ? { gr: g } : {}))((Array.isArray(h.gr) ? h.gr : []).slice(0, 32).map(pt).filter(Boolean)),
      hz: (Array.isArray(h.hz) ? h.hz : []).slice(0, 12).map((z) => ({ id: clip(z.id, 8) || rand(5, 'abcdefghijkmnpqrstuvwxyz23456789'),
        k: HAZARDS.includes(z.k) ? z.k : 'other', n: clip(z.n, 40), p: pt(z.p), c: pt(z.c) })).filter((z) => z.p) };
    if (o.tee || o.f || o.m || o.b || o.hz.length) holes[n] = o;
  }
  return { holes, src: m?.src === 'osm' ? 'osm' : '' }; // osm: made from OpenStreetMap (credit shown with it)
}


// the setup as the desk sends it, tidied so nothing odd gets stored
// a Manager saves the whole setup, and one that loaded it before a club TV joined doesn't know that TV: keep the club's
// TVs (removing one is done from the club's TV list, tv.js), and keep them marked as TVs whatever the app sends back
function keepTVs(s, before) {
  const tvs = (before || []).filter((d) => d.tv);
  // only the club directory adds a club TV (tvjoin): one the server doesn't have was removed since the app loaded it
  s.displays = s.displays.filter((d) => !d.tv || tvs.some((t) => t.id === d.id));
  for (const d of s.displays) if (tvs.some((t) => t.id === d.id)) d.tv = true;
  for (const t of tvs) if (!s.displays.some((d) => d.id === t.id) && s.displays.length < 20) s.displays.push(t);
}

// one TV or LED wall at the club and what it plays (a board page opened with ?screen=<id>)
function cleanDisplay(d) {
  d = d && typeof d === 'object' ? d : {};
  return {
    id: /^[a-z0-9]{3,12}$/.test(d.id || '') ? d.id : rand(5, 'abcdefghijkmnpqrstuvwxyz23456789'), name: clip(d.name, 40),
    where: clip(d.where, 40), group: clip(d.group, 24), // where it hangs ("Clubhouse bar") and a group to send to together ("Clubhouse")
    ...(d.tv ? { tv: true } : {}), // one of the club's TVs (the Flagcast TV app, tv.js): it joins each tournament by itself
    playlist: (Array.isArray(d.playlist) ? d.playlist : []).slice(0, 30).filter((x) => x && PAGE_KINDS.includes(x.k)).map((x) => ({
      k: x.k, fl: clip(x.fl, 12), hole: num(x.hole, 0, 18, 0), sponsor: clip(x.sponsor, 12), secs: num(x.secs, 4, 300, 12) })),
  };
}

function cleanSetup(s, old) {
  const holes = Array.from({ length: 18 }, (_, i) => {
    const h = (s.course?.holes || [])[i] || old.course.holes[i] || {};
    return { n: i + 1, par: num(h.par, 3, 6, 4), yds: num(h.yds, 0, 999, 0), hcp: num(h.hcp, 1, 18, i + 1) };
  });
  // tees for handicaps: slope and course rating (par only when it differs from the card)
  const tees = (Array.isArray(s.course?.tees) ? s.course.tees : (old.course?.tees || [])).slice(0, 8).map((x) => ({
    id: /^[a-z0-9]{2,12}$/.test(x.id || '') ? x.id : rand(5, 'abcdefghijkmnpqrstuvwxyz23456789'), name: clip(x.name, 30),
    slope: num(x.slope, 55, 155, 113), rating: Math.round(num(x.rating, 50, 90, 72) * 10) / 10, par: num(x.par, 0, 80, 0) || 0,
  })).filter((x) => x.name);
  const par = holes.reduce((a, h) => a + h.par, 0);
  const codes = new Map((old.teams || []).map((t) => [t.id, t.code]));
  // players' emails (for invites): a Manager from before invites doesn't send them, so a player sent without one keeps theirs
  const mails = new Map((old.teams || []).flatMap((t) => (t.players || []).map((p) => [p.id, p.email || ''])));
  const teams = (Array.isArray(s.teams) ? s.teams : []).slice(0, 200).map((t) => {
    const id = /^[a-z0-9]{4,12}$/.test(t.id || '') ? t.id : rand(6, 'abcdefghijkmnpqrstuvwxyz23456789');
    return {
      id, code: codes.get(id) || newCode(), name: clip(t.name, 60), flight: clip(t.flight, 12), start: num(t.start, 1, 18, 1),
      hcp: num(t.hcp, -10, 54, 0), cart: clip(t.cart, 12),
      side: ['A', 'B'].includes(t.side) ? t.side : '', // match play team cup: which side the team plays for
      players: (Array.isArray(t.players) ? t.players : []).slice(0, 4).map((p) => ({
        id: /^[a-z0-9]{2,12}$/.test(p.id || '') ? p.id : rand(5, 'abcdefghijkmnpqrstuvwxyz23456789'),
        name: clip(p.name, 50), hcp: num(p.hcp, -10, 54, 0), guest: !!p.guest,
        // GHIN number and Handicap Index: with a tee, the course handicap is worked out from them
        ghin: String(p.ghin || '').replace(/\D/g, '').slice(0, 11),
        index: p.index === null || p.index === '' || p.index === undefined || !Number.isFinite(Number(p.index)) ? null : Math.round(num(p.index, -10, 54, 0) * 10) / 10,
        tee: clip(p.tee, 12),
        email: p.email === undefined ? mails.get(p.id) || '' : cleanEmail(p.email),
      })).map((p) => {
        if (p.index == null) return p;
        const tee = tees.find((x) => x.id === p.tee) || tees[0];
        if (!tee) return p;
        return { ...p, tee: tee.id, hcp: courseHcp(p.index, tee, par) };
      }),
    };
  });
  const f = s.format || {};
  const rounds = cleanRounds(s, old);
  return {
    name: clip(s.name, 80), club: clip(s.club, 80), date: rounds.length ? rounds[0].date : clip(s.date, 20),
    // multi-day: each round's date (core.js roundCount); boardBy: the leaderboard adds the rounds up ('total') or not ('round')
    rounds, boardBy: (s.boardBy === undefined ? old.boardBy : s.boardBy) === 'round' ? 'round' : 'total',
    course: { name: clip(s.course?.name, 80), holes, tees,
      // where the course is (from Find the course), so the course map opens on it
      at: (() => { const a = s.course?.at || old.course?.at; const lat = Number(a?.lat), lng = Number(a?.lng);
        return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng) ? { lat, lng } : null; })() },
    format: { type: ['bestball', 'shamble', 'stroke', 'scramble', 'stableford', 'match'].includes(f.type) ? f.type : 'bestball',
      count: num(f.count, 1, 4, 1), allowance: num(f.allowance, 0, 100, 100), show: f.show === 'gross' ? 'gross' : 'net',
      nine: ['front', 'back'].includes(f.nine) ? f.nine : '', // '' = all 18 holes
      // match play: singles, four-ball (best ball a side) or scramble (one ball a side); cup = two sides playing for points
      match: ['singles', 'fourball', 'scramble'].includes(f.match) ? f.match : 'fourball',
      cup: { on: !!f.cup?.on, a: clip(f.cup?.a, 20) || 'Reds', b: clip(f.cup?.b, 20) || 'Blues' },
      // a leaderboard of every player on their own (club championships): shown next to the team board
      indiv: !!f.indiv },
    // match play pairings: team a v team b (each team once)
    matches: (() => {
      const ids = new Set(teams.map((t) => t.id)), used = new Set();
      return (Array.isArray(s.matches) ? s.matches : []).slice(0, 100).map((m) => ({
        id: /^[a-z0-9]{3,12}$/.test(m?.id || '') ? m.id : rand(5, 'abcdefghijkmnpqrstuvwxyz23456789'), a: String(m?.a || ''), b: String(m?.b || '') }))
        .filter((m) => m.a !== m.b && ids.has(m.a) && ids.has(m.b) && !used.has(m.a) && !used.has(m.b) && used.add(m.a) && used.add(m.b));
    })(),
    signup: cleanSignupSettings(s.signup, old.signup), // member sign-ups (signup.js); an older Manager's Save keeps them
    sideGames: s.sideGames !== false, // each cart's own side games on the scorecard, for points only (no money)
    flights: (Array.isArray(s.flights) ? s.flights : []).slice(0, 12).map((x) => clip(x, 12)).filter(Boolean),
    teams,
    screens: { title: clip(s.screens?.title, 80), ticker: clip(s.screens?.ticker, 300), seconds: num(s.screens?.seconds, 5, 60, 12),
      skins: !!s.screens?.skins, rows: num(s.screens?.rows, 5, 20, 10),
      // the TV board's look: the leaderboard's side column (moving up, the field, contest leaders), and the background
      side: s.screens?.side !== false, bg: s.screens?.bg === 'black' ? 'black' : 'club' },
    cams: Object.fromEntries(Object.entries(s.cams || {}).filter(([h, u]) => Number.isInteger(Number(h)) && Number(h) >= 0 && Number(h) <= 18 && /^https:\/\//.test(u || '')).map(([h, u]) => [Number(h), clip(u, 500)])),
    // spot: where the sponsor shows (see SPOTS). holes: which holes, for hole, camera and contest spots
    sponsors: (Array.isArray(s.sponsors) ? s.sponsors : []).slice(0, 60).map((x) => {
      const holes = (Array.isArray(x.holes) ? x.holes : []).map(Number).filter((h) => h >= 1 && h <= 18);
      return {
        id: clip(x.id, 12) || rand(5, 'abcdefghijkmnpqrstuvwxyz23456789'), name: clip(x.name, 60), line: clip(x.line, 120),
        spot: SPOTS.includes(x.spot) ? x.spot : (holes.length ? 'hole' : 'slide'), holes,
        logo: typeof x.logo === 'string' && x.logo.startsWith('data:image/') && x.logo.length < 200000 ? x.logo : '',
        url: /^https:\/\//.test(x.url || '') ? clip(x.url, 300) : '', offer: clip(x.offer, 200),
      };
    }),
    schedule: (Array.isArray(s.schedule) ? s.schedule : []).slice(0, 20).map((x) => ({ time: clip(x.time, 20), what: clip(x.what, 80) })).filter((x) => x.what),
    // golf pros and marshals sign in to the phone app with these. Never sent to the public pages
    pins: (Array.isArray(s.pins) ? s.pins : []).slice(0, 20).map((x) => ({
      id: /^[a-z0-9]{3,12}$/.test(x.id || '') ? x.id : rand(5, 'abcdefghijkmnpqrstuvwxyz23456789'),
      name: clip(x.name, 40), role: x.role === 'marshal' ? 'marshal' : 'pro', pin: String(x.pin || '').replace(/\D/g, '').slice(0, 8),
    })).filter((x) => x.name && x.pin.length >= 4),
    // each TV or LED wall at the club and what it plays (a board page opened with ?screen=<id>)
    displays: (Array.isArray(s.displays) ? s.displays : []).slice(0, 20).map(cleanDisplay),
    fund: { on: !!s.fund?.on, label: clip(s.fund?.label, 80), goal: num(s.fund?.goal, 0, 1e9, 0), raised: num(s.fund?.raised, 0, 1e9, 0), give: /^https:\/\//.test(s.fund?.give || '') ? clip(s.fund.give, 300) : '' },
    contests: (Array.isArray(s.contests) ? s.contests : []).slice(0, 30).map(cleanContest),
  };
}

// multi-day tournaments: [{ date }] for each round, two to four of them (none = a one-day tournament). Round 1's date is
// the tournament's date. A Manager from before multi-day doesn't send rounds: they stay, with round 1 on the date it sends.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function cleanRounds(s, old = {}) {
  const sent = Array.isArray(s.rounds);
  const list = (sent ? s.rounds : old.rounds || []).slice(0, 4).map((r) => ({ date: DAY.test(r?.date || '') ? r.date : '' }));
  if (list.length < 2) return [];
  if (!sent && DAY.test(s.date || '')) list[0].date = s.date;
  return list;
}
// the US date it is now (the day runs 04:00 to 04:00 UTC, so an evening on the west coast is still that day)
export const usToday = (now = Date.now()) => new Date(now - 4 * 3600000).toISOString().slice(0, 10);
// the round whose date is today (the first, when two rounds share a day), or -1
export const roundToday = (ev, now = Date.now()) => (ev.rounds || []).findIndex((r) => r.date === usToday(now));
// the date the club's TVs and lists go by: today's round, else the next one, else the last (core.js dateNow)
export const tvDate = (ev, now = Date.now()) => dateNow(ev, usToday(now));

// a long drive or closest to the pin contest. self: golfers enter their own results on the contest hole (default on).
// check: which golfer entries wait for a pro's OK before they count on the TVs: 'top' (any that would make the top 3,
// the default), 'all' or 'none' (trust golfers). prize: points for the winner, 0 = none (points only, never money).
// An entry: { name, dist, ok, by, team?, player?, gps?, at?, okBy? }. dist is yards (long drive) or feet (closest);
// ok false = waiting for a check (phones show it with a clock, TVs leave it off); gps = yards from the tee the phone measured.
export function cleanContest(c) {
  c = c || {};
  return {
    id: clip(c.id, 12) || rand(5, 'abcdefghijkmnpqrstuvwxyz23456789'), kind: c.kind === 'ld' ? 'ld' : 'ctp', hole: num(c.hole, 1, 18, 1),
    label: clip(c.label, 60), sponsor: clip(c.sponsor, 60),
    self: c.self !== false, check: ['all', 'none'].includes(c.check) ? c.check : 'top', prize: Math.round(num(c.prize, 0, 100000, 0)),
    entries: (Array.isArray(c.entries) ? c.entries : []).slice(0, 200).map(cleanEntry).filter((e) => e.name),
  };
}
const cleanEntry = (e) => {
  e = e || {};
  const out = { name: clip(e.name, 50).trim(), dist: Math.round(num(e.dist, 0, 999, 0) * 100) / 100, ok: e.ok !== false, by: clip(e.by, 40) };
  if (e.team) out.team = clip(e.team, 12);
  if (e.player) out.player = clip(e.player, 12);
  if (Number(e.gps) > 0) out.gps = Math.round(num(e.gps, 0, 999, 0));
  if (Number(e.at) > 0) out.at = Number(e.at);
  if (e.okBy) out.okBy = clip(e.okBy, 40);
  return out;
};
// the same player: by player id when both have one, else by name
const samePlayer = (a, b) => (a.player && b.player ? a.player === b.player : a.name.toLowerCase() === b.name.toLowerCase());
// a golfer's distance must look like golf: a long drive of 50 to 450 yards, a closest to the pin under 200 feet
export const contestRange = (c) => (c.kind === 'ld' ? [50, 450] : [0.01, 200]);
// every contest change (golfer entries, checks, fixes) for the desk; never in the public state
const contestLog = (ev, x) => { ev.clog = [...(ev.clog || []), { at: Date.now(), ...x }].slice(-300); };

export class GolfEvent extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async load() {
    if (!this.ev) this.ev = await this.ctx.storage.get('event');
    return this.ev;
  }
  async scores() {
    if (!this.sc) {
      this.sc = {};
      for (const [k, v] of await this.ctx.storage.list({ prefix: 's:' })) this.sc[k.slice(2)] = v;
    }
    return this.sc;
  }

  // ---- multi-day: the rounds not being played, kept under 'past' (core.js roundOf) ----
  async pastData() {
    if (!this.pa) this.pa = (await this.ctx.storage.get('past')) || {};
    return this.pa;
  }
  // play round n now: this round's scores, format, handicaps, lock and clocks are put away, and round n's come back
  // (a round not played yet starts empty, with the format the last one had). Group spots go: they were today's.
  async switchRound(n) {
    const ev = this.ev, cur = Math.max(0, ev.round || 0);
    if (n === cur) return;
    const sc = await this.scores(), past = await this.pastData(), pc = await this.paceData();
    past[cur] = { format: ev.format, locked: !!ev.locked, scores: sc, pace: pc,
      hcps: Object.fromEntries(ev.teams.map((t) => [t.id, { T: t.hcp, ...Object.fromEntries(t.players.map((p) => [p.id, p.hcp])) }])) };
    const nx = past[n] || {}; delete past[n];
    const keys = Object.keys(sc).map((id) => `s:${id}`);
    for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
    this.sc = { ...(nx.scores || {}) };
    for (const [id, v] of Object.entries(this.sc)) await this.ctx.storage.put(`s:${id}`, v);
    this.pc = { ...(nx.pace || {}) }; await this.ctx.storage.put('pace', this.pc);
    if (nx.format) ev.format = nx.format;
    ev.locked = !!nx.locked; ev.round = n;
    await this.ctx.storage.put('past', past);
    if (Object.keys(await this.spots()).length) await this.wipeSpots();
  }
  // on the morning of a round's date, the tournament moves on to it by itself (once: the desk can still go back a round)
  async autoRound() {
    const ev = this.ev; if ((ev.rounds || []).length < 2) return false;
    const r = roundToday(ev);
    if (r <= (ev.autoRound || 0)) return false;
    ev.autoRound = r;
    if (r > (ev.round || 0)) await this.switchRound(r);
    await this.ctx.storage.put('event', ev);
    return true;
  }

  // what anyone can see: the setup without the cart codes or the desk key
  async publicState() {
    const ev = await this.load(), sc = await this.scores();
    const { key, pins, log, clog, logo, clubBrand, demo, photos, removed, invites, autoRound, ...rest } = ev; // logos and photos go by address, not in the state

    const teams = ev.teams.map(({ code, sv, ...t }) => ({ ...t, players: t.players.map(({ ghin, email, ...p }) => p) })); // GHIN numbers and emails stay with the desk
    const online = Object.fromEntries((ev.displays || []).map((d) => [d.id, this.ctx.getWebSockets(`d:${d.id}`).length]));
    const scores = {}, lastAt = {};
    for (const t of ev.teams) {
      const s = sc[t.id]; if (!s) continue;
      scores[t.id] = Object.fromEntries(Object.entries(s).map(([p, arr]) => [p, arr.map((x) => (x ? x.v : null))]));
      // when each cart last entered a score (the Manager's "Day of" check and Admin's event-day view)
      const at = Math.max(0, ...Object.values(s).flatMap((arr) => arr.map((x) => (x ? x.at || 0 : 0))));
      if (at) lastAt[t.id] = at;
    }
    // the round and hole clocks (core.js paceOf); a Demo tournament's made-up teams get clocks to match their scores
    const real = await this.paceData();
    // (not the "Try a demo" cart: its clock starts when the scorecard opens, see the scorecard's myPace)
    const pace = demo ? { ...demoPace(ev, scores, Date.now(), new Set([...Object.keys(real), tryTeam(ev)?.id])), ...real } : real;
    // multi-day: the other rounds' scores (values only), formats, handicaps and locks
    const past = {};
    if ((ev.rounds || []).length > 1) for (const [i, p] of Object.entries(await this.pastData())) {
      if (Number(i) >= ev.rounds.length) continue;
      past[i] = { format: p.format, locked: !!p.locked, hcps: p.hcps || {},
        scores: Object.fromEntries(Object.entries(p.scores || {}).map(([t, s]) => [t, Object.fromEntries(Object.entries(s).map(([k, arr]) => [k, arr.map((x) => (x ? x.v : null))]))])) };
    }
    // a junior event turns things off for golfers (privacy.js juniorFlags)
    return { ...rest, ...juniorFlags(ev), round: ev.round || 0, past, teams, scores, lastAt, online, pace, paceGoal: paceGoal(ev), brand: brandFor(ev), photos: photoLinks(ev) };
  }

  // ---- pace of play: ev.pace in the public state (see core.js paceOf), kept under its own key ----
  async paceData() {
    if (!this.pc) this.pc = (await this.ctx.storage.get('pace')) || {};
    return this.pc;
  }
  // a cart's first score on each hole is when the group finished it. The round starts when the GPS first puts the group
  // on its first hole (see where), or with no GPS, one hole's worth of the goal before its first score. Later changes
  // to a score don't move the time, and the desk's fixes (often a whole card after the round) aren't counted.
  async paceScored(team, holes, now, start = 0) {
    if (!holes.length) return false;
    const pc = await this.paceData(), p = pc[team.id] = pc[team.id] || { d: {} }, ev = this.ev;
    const per = paceGoal(ev) * 60000 / 18, first = paceOrder(ev, team)[0];
    let changed = false;
    for (const h of holes) if (!p.d[h]) { p.d[h] = now; changed = true; }
    if (!changed) return false;
    // "Try a demo": the phone says when its scorecard opened (within the 3 hours a demo round lasts)
    const st = Number(start) || 0;
    if (!p.s) p.s = isTryTeam(ev, team) && st <= now && now - st < TRY_RESET ? st : now - per;
    // GPS on the first tee long before the shotgun: the round started no more than two holes' worth before its first score
    if (p.d[first] && p.d[first] - p.s > 2 * per) p.s = p.d[first] - per;
    await this.ctx.storage.put('pace', pc);
    return true;
  }

  // A tournament or casual round with no hole map (the course had none, or OpenStreetMap didn't answer): try again in
  // the background when a phone opens it, every CASUAL_MAP_WAIT, up to CASUAL_MAP_TRIES times. A club's map of the same
  // course first (clubs.js course-map), else OpenStreetMap around the course. With no spot for the course, a group's
  // first GPS spot stands in for it (casual rounds only: a tournament's groups may be anywhere before it starts).
  // A map made before green outlines were kept gets them the same way (GREEN_TRIES times), for the green view.
  async autoMap(osm = fetchGolf) {
    const ev = this.ev, now = Date.now();
    if (!ev || ev.locked || this.mapBusy) return false;
    if (mapped(ev)) return this.addGreens(osm);
    if ((ev.mapTries || 0) >= CASUAL_MAP_TRIES || now - (ev.mapTry || 0) < CASUAL_MAP_WAIT) return false;
    let at = ev.course?.at;
    if (!at && ev.casual) { const w = Object.values(await this.spots()).find((x) => x && x.at); if (w) at = { lat: w.at[0], lng: w.at[1] }; }
    if (!at && !(ev.casual && ev.course?.name)) return false;
    this.mapBusy = true;
    try {
      ev.mapTry = now; ev.mapTries = (ev.mapTries || 0) + 1;
      let map = null, by = 'Club course map';
      if (this.env.CLUBS) {
        const r = await this.env.CLUBS.get(this.env.CLUBS.idFromName('directory')).fetch(new Request('https://clubs/course-map', { method: 'POST', body: JSON.stringify({ name: ev.course?.name || '', at }) })).catch(() => null);
        map = (await r?.json().catch(() => ({})))?.map || null;
      }
      if (!map && at) {
        try { const got = buildMap(await osm(boxAround(at)), [at.lat, at.lng]); if (got.found.length) { map = { holes: got.holes, src: 'osm' }; by = 'OpenStreetMap'; } } catch {}
      }
      if (map) {
        ev.map = { ...cleanMap(map), at: now, by };
        if (!ev.course.at && at) ev.course.at = at;
        if (!ev.casual) this.clubKeeps();
      }
      await this.ctx.storage.put('event', ev);
      if (map) await this.broadcast();
      return !!map;
    } finally { this.mapBusy = false; }
  }
  casualMap(osm) { return this.autoMap(osm); }

  // the green outlines for a map that has none: OpenStreetMap's greens around the course, each hole given the one its
  // middle sits on. Holes OpenStreetMap hasn't drawn a green for keep the drawn green.
  async addGreens(osm = fetchGolf) {
    const ev = this.ev, now = Date.now(), holes = Object.values(ev.map?.holes || {});
    if (!holes.some((h) => (h.m || h.f) && !h.gr)) return false;
    if ((ev.grTries || 0) >= GREEN_TRIES || now - (ev.grTry || 0) < CASUAL_MAP_WAIT) return false;
    const m0 = holes.map((h) => h.m || h.f).filter(Boolean), at = ev.course?.at || (m0.length ? { lat: centre(m0)[0], lng: centre(m0)[1] } : null);
    if (!at) return false;
    this.mapBusy = true;
    try {
      ev.grTry = now; ev.grTries = (ev.grTries || 0) + 1;
      let greens = [];
      try { greens = greensOf(await osm(boxAround(at))); } catch {}
      let added = 0;
      for (const h of holes) { if (h.gr) continue; const g = greenFor(h, greens); if (g) { h.gr = cleanMap({ holes: { 1: { m: h.m || h.f, gr: g } } }).holes[1].gr; if (h.gr) added++; else delete h.gr; } }
      if (added) { ev.grTries = GREEN_TRIES; if (!ev.casual) this.clubKeeps(); } // found: done (holes it has no green for stay drawn)
      await this.ctx.storage.put('event', ev);
      if (added) await this.broadcast();
      return added > 0;
    } finally { this.mapBusy = false; }
  }
  // the club keeps the tournament's map, so its next tournament starts mapped
  clubKeeps() {
    const ev = this.ev;
    if (this.env.CLUBS) this.ctx.waitUntil(this.env.CLUBS.get(this.env.CLUBS.idFromName('directory')).fetch(new Request('https://clubs/course', { method: 'POST', body: JSON.stringify({ id: ev.id, key: ev.key, map: ev.map }) })).catch(() => {}));
  }

  async broadcast() {
    const s = JSON.stringify({ t: 'state', s: await this.publicState() });
    for (const w of this.ctx.getWebSockets()) { try { w.send(s); } catch {} }
    this.ctx.waitUntil(this.liveUpdate().catch(() => {}));
  }

  // ---- the golfers' lock screen live view (liveact.js): one Apple push token per phone, for its team ----
  async liveTokens() {
    if (!this.la) this.la = (await this.ctx.storage.get('la')) || {};
    return this.la;
  }
  async live(b) {
    const ev = this.ev, team = ev.teams.find((t) => t.id === b.team);
    if (!team || team.code !== String(b.code || '').toUpperCase()) return json({ error: 'Not your scorecard' }, 403);
    const token = String(b.token || '').toLowerCase();
    if (!TOKEN.test(token)) return json({ error: 'Bad token' }, 400);
    const la = await this.liveTokens(), now = Date.now();
    if (b.end) delete la[token];
    else {
      const was = la[token];
      la[token] = { team: team.id, env: b.env === 'dev' ? 'dev' : 'prod', player: String(b.player || '').slice(0, 12), at: now,
        last: was && was.team === team.id ? was.last : '', msgAt: was && was.team === team.id ? was.msgAt || 0 : 0 };
      const old = Object.entries(la).filter(([, x]) => now - x.at > LIVE_HOURS * 3600e3).map(([k]) => k);
      for (const k of old) delete la[k];
      const keys = Object.keys(la); if (keys.length > LIVE_MAX) for (const k of keys.sort((x, y) => la[x].at - la[y].at).slice(0, keys.length - LIVE_MAX)) delete la[k];
    }
    await this.ctx.storage.put('la', la);
    if (!b.end) this.ctx.waitUntil(this.liveUpdate().catch(() => {}));
    return json({ ok: true, card: b.end ? null : liveCard(ev, (await this.publicState()).scores, team.id, la[token].player, now) });
  }
  // after every change: each registered phone whose card changed gets it from Apple. One run at a time;
  // a change during a run makes it go round again.
  async liveUpdate() {
    if (this.laBusy) { this.laAgain = true; return; }
    if (!this.env.APNS_KEY || !this.env.APNS_KEY_ID) return;
    const la = await this.liveTokens(); if (!Object.keys(la).length) return;
    this.laBusy = true;
    try {
      do {
        this.laAgain = false;
        const ev = await this.load(); if (!ev) return;
        const { scores } = await this.publicState(), now = Date.now();
        const board = leaderboard(ev, scores);
        let dirty = false;
        await Promise.all(Object.entries(la).map(async ([token, x]) => {
          const card = liveCard(ev, scores, x.team, x.player, now, board);
          if (!card) { delete la[token]; dirty = true; return; }
          const key = cardKey(card); if (key === x.last) return;
          const loud = !!card.msg && card.msgAt > (x.msgAt || 0);
          const r = await sendLive(this.env, token, x.env, livePayload(card, { alert: loud, now, ...(ev.casual ? { dismiss: 1800 } : {}) }), loud || card.final ? 10 : 5);
          if (r === 'gone' || (r === 'ok' && card.final)) { delete la[token]; dirty = true; return; }
          if (r === 'ok') { x.last = key; if (loud) x.msgAt = card.msgAt; dirty = true; }
        }));
        if (dirty) await this.ctx.storage.put('la', la);
      } while (this.laAgain);
    } finally { this.laBusy = false; }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/init') {
      if (await this.load()) return json({ error: 'Taken' }, 409);
      const b = await request.json();
      // the club's course (scorecard, tees, where it is), when Admin's Add club or an earlier tournament set it
      const card = b.card && typeof b.card === 'object' && Array.isArray(b.card.holes) ? b.card : null;
      const s = cleanSetup({ name: b.name || 'Golf tournament', club: b.club || '', format: { type: 'bestball', count: 1, allowance: 85 }, flights: ['A', 'B'],
        screens: { seconds: 12, rows: 10 }, ...(card ? { course: card } : {}) }, { course: { holes: defaultHoles() }, teams: [] });
      this.ev = { ...s, id: url.searchParams.get('id'), key: rand(24, 'abcdefghijkmnpqrstuvwxyz23456789'), locked: false, aces: [], created: Date.now(), v: 1 };
      // a casual round (round.js): one group on one cart code, stroke play for each player, dated today, no club
      if (b.casual) {
        const c = b.casual, code = newCode();
        const r = cleanSetup({ name: this.ev.name, club: '', date: usToday(), format: { type: 'stroke', count: 1, allowance: 100, show: c.show, nine: c.nine },
          flights: [], screens: { seconds: 12, rows: 10 }, course: this.ev.course,
          teams: [{ name: '', start: c.nine === 'back' ? 10 : 1, players: (c.players || []).slice(0, 4).map((p) => ({ name: p.name, index: p.index, hcp: p.index == null ? 0 : Math.round(p.index) })) }] },
        { course: { holes: defaultHoles() }, teams: [] });
        for (const t of r.teams) t.code = code;
        Object.assign(this.ev, r, { casual: true });
      }
      if (b.map) this.ev.map = { ...cleanMap(b.map), at: Date.now(), by: 'Club course map' }; // the club's course, mapped at an earlier tournament
      await this.ctx.storage.put('event', this.ev);
      return json({ id: this.ev.id, key: this.ev.key, ...(this.ev.casual ? { code: this.ev.teams[0].code, team: this.ev.teams[0].id } : {}) });
    }
    const ev = await this.load();
    if (!ev) return json({ error: 'There is no tournament at this address.' }, 404);
    // a photo the club added (brand.js), with a long cache: its address changes when the photo does
    const pm = url.pathname.match(/\/photo\/([a-z0-9-]{1,14})$/);
    if (pm) {
      const ph = PHOTO_SLOT.test(pm[1]) && ev.photos?.[pm[1]] ? await this.ctx.storage.get(`p:${pm[1]}`) : null;
      if (!ph) return json({ error: 'There is no photo here.' }, 404);
      return new Response(ph.bytes, { headers: { 'Content-Type': ph.type, 'Cache-Control': 'public, max-age=31536000, immutable', 'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" } });
    }
    const op = url.pathname.split('/').pop();
    if (['state', 'ws', 'score', 'desk', 'where', 'pro', 'tvinfo'].includes(op) && await this.autoRound()) this.ctx.waitUntil(this.broadcast());
    if (['state', 'ws', 'where'].includes(op)) this.ctx.waitUntil(this.autoMap().catch(() => {}));
    if (op === 'state') return json(await this.publicState());
    // the logo golfers and the TVs see (the tournament's own, else its club's); none when it shows Flagcast's
    if (op === 'logo') {
      const l = logoOf(ev); if (!l) return json({ error: 'This tournament shows the Flagcast logo.' }, 404);
      return new Response(l.bytes, { headers: { 'Content-Type': l.type, 'Cache-Control': 'public, max-age=86400', 'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" } });
    }
    if (op === 'ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Use a WebSocket', { status: 426 });
      if (this.ctx.getWebSockets().length > 900) return new Response('Too many viewers', { status: 503 });
      const [client, server] = Object.values(new WebSocketPair());
      const disp = url.searchParams.get('screen') || '';
      this.ctx.acceptWebSocket(server, /^[a-z0-9]{3,12}$/.test(disp) ? [`d:${disp}`] : []);
      server.send(JSON.stringify({ t: 'state', s: await this.publicState() }));
      if (disp) this.ctx.waitUntil(this.broadcast()); // the Manager and pro phones see the screen come on
      return new Response(null, { status: 101, webSocket: client });
    }
    if (request.method !== 'POST') return json({ error: 'Use POST' }, 405);
    let b; try { b = await request.json(); } catch { return json({ error: 'Bad request' }, 400); }
    if (op === 'cart') {
      const code = String(b.code || '').toUpperCase();
      const teams = ev.teams.filter((t) => t.code === code).map((t) => t.id);
      if (!teams.length) return json({ error: 'That scorecard code isn’t in this tournament. Check the code on your cart card.' }, 404);
      return json({ teams });
    }
    if (op === 'score') return this.score(b);
    if (op === 'desk') {
      if (!b.key || !same(b.key, ev.key)) return json({ error: 'This desk link is not right. Open the link you were given when the tournament was made.' }, 403);
      return this.desk(b);
    }
    // the par 3 camera links: only from Flagcast Admin (clubs.js admin op 'cams'). Never routed from the web
    // (the worker only forwards state|ws|cart|score|desk|pro|hit|where|live|logo), so only the directory object reaches it.
    // the club's branding, from the club directory (clubs.js) when it changes or the tournament is made or moved,
    // and Admin's Demo switch (Flagcast's logo whatever the club has). Never routed from the web.
    if (op === 'brand') {
      if (b.club !== undefined) ev.clubBrand = { logo: b.club?.logo || '', accent: b.club?.accent || '', powered: !!b.club?.powered };
      if (b.demo !== undefined) ev.demo = !!b.demo;
      await this.ctx.storage.put('event', ev);
      await this.broadcast();
      return json({ ok: true, brand: brandFor(ev) });
    }
    // the switcher (public/golf/switcher): Flagcast staff and camera crew cut between cameras and put graphics on the
    // screens that follow it. Only from the club directory's 'switch' op, which checks who they are; never routed from the
    // web, so a desk link or a pro's PIN can't run it. { op: 'program', ... } (programOp), or a take-over / replay (dayOp)
    if (op === 'switch') {
      if (!b.key || !same(b.key, ev.key)) return json({ error: 'Not found' }, 404);
      const as = clip(b.as, 40) || 'Flagcast';
      if (!b.op || b.op === 'program') return this.programOp(b, as);
      if (!SWITCH_OPS.has(b.op)) return json({ error: 'Unknown change' }, 400);
      return this.dayOp(b, as);
    }
    // the club's TVs (tv.js through the club directory). Never routed from the web.
    // tvinfo: what a TV needs to pick today's tournament. tvjoin { tv: { id, name, where } }: the TV becomes one of this
    // tournament's screens (so the Manager's screen controls and playlists work for it). tvleave { tv: id }: it's gone
    if (op === 'tvinfo') return json({ name: ev.name, date: tvDate(ev), locked: !!ev.locked, created: ev.created || 0, last: Math.max(0, ...Object.values(await this.scores()).flatMap((p) => Object.values(p).flatMap((arr) => arr.map((x) => (x ? x.at || 0 : 0))))) });
    // tvjoin also takes { tvs: [...] } (every club TV at once, when a Manager opens this tournament) and { only: true }
    // (rename the TV where it already is, don't add it). It answers { added }: how many TVs are new here.
    if (op === 'tvjoin' || op === 'tvleave') {
      ev.displays = ev.displays || [];
      const list = op === 'tvleave' ? [b.tv] : Array.isArray(b.tvs) ? b.tvs.slice(0, 40) : [b.tv || {}];
      let changed = false, added = 0, full = false;
      for (const t of list) {
        const id = op === 'tvjoin' ? t?.id : t;
        if (!/^[a-z0-9]{3,12}$/.test(id || '')) return json({ error: 'Bad TV' }, 400);
        const have = ev.displays.find((d) => d.id === id);
        if (op === 'tvleave') { if (have) { ev.displays = ev.displays.filter((d) => d.id !== id); changed = true; } continue; }
        if (have) {
          const w = b.only ? clip(t.where || '', 40) : clip(t.where, 40) || have.where || '';
          if (!t.name || (have.name === clip(t.name, 40) && have.tv && (have.where || '') === w)) { if (!have.tv) { have.tv = true; changed = true; } continue; }
          have.name = clip(t.name, 40); have.tv = true; have.where = w; changed = true;
        } else if (!b.only) {
          if (ev.displays.length >= 20) { full = true; continue; }
          ev.displays.push({ id, name: clip(t.name, 40) || 'TV', where: clip(t.where, 40), group: '', tv: true, playlist: [] }); added++; changed = true;
        }
      }
      if (changed) {
        ev.v = (ev.v || 0) + 1;
        await this.ctx.storage.put('event', ev);
        await this.broadcast();
      }
      if (full && list.length === 1) return json({ error: 'This tournament already has 20 screens.' }, 409);
      return json({ ok: true, added });
    }
    // the club was deleted in Flagcast Admin (clubs.js admin op 'delete'): wipe everything. Never routed from the web.
    // the daily tidy (clubs.js tidy, from the worker's cron; never routed from the web): see privacy.js.
    // { spots: true } also wipes the map's group spots now (an archived tournament). → { expired }: time to wipe it all
    if (op === 'tidy') {
      const now = Number(b.now) || Date.now(), plan = tidyPlan(ev, now);
      if ((b.spots || !trackingOn(ev, now)) && Object.keys(await this.spots()).length) await this.wipeSpots();
      let changed = false;
      if (plan.personal) {
        changed = stripPersonal(ev) || changed;
        await this.ctx.storage.delete('pace'); this.pc = null; // the round and hole times
        await this.dropSignups(); // members' sign-ups (names, emails, GHIN)
        const pa = await this.pastData(); // and the other rounds' (multi-day)
        if (Object.values(pa).some((r) => r.pace)) { for (const r of Object.values(pa)) delete r.pace; await this.ctx.storage.put('past', pa); }
        ev.tidied = now; changed = true;
      }
      if (plan.replays) changed = dropOldReplays(ev, now) || changed;
      if (changed) { await this.ctx.storage.put('event', ev); await this.broadcast(); }
      return json({ ok: true, expired: plan.expired, personal: plan.personal });
    }
    // someone asked Flagcast to delete their information (clubs.js admin op 'forget'; never routed from the web):
    // { q: name or email, apply? } → { found: [...] }, and with apply their name, email and GHIN are gone
    if (op === 'forget') {
      const found = findPerson(ev, b.q);
      // and their sign-up (they signed up, or someone put them in their team)
      const q = String(b.q || '').trim().toLowerCase().replace(/\s+/g, ' '), hit = (n) => q.length >= 3 && String(n || '').trim().toLowerCase().replace(/\s+/g, ' ') === q;
      const sus = (await this.signups()).filter((x) => hit(x.name) || hit(x.email) || x.players.some((p) => hit(p.name) || hit(p.email)));
      for (const x of sus) found.push({ signup: x.id, name: x.name, email: !!x.email });
      if (b.apply && found.length) {
        forgetPerson(ev, b.q); await this.ctx.storage.put('event', ev);
        for (const x of sus) {
          if (hit(x.name) || hit(x.email)) await this.ctx.storage.delete(`j:${x.id}`);
          else { x.players = x.players.map((p) => (hit(p.name) || hit(p.email) ? { ...p, name: 'Removed player', email: '' } : p)); await this.ctx.storage.put(`j:${x.id}`, x); }
        }
        this.su = null; await this.countSignups();
        await this.broadcast();
      }
      return json({ name: ev.name, date: ev.date || '', found });
    }
    if (op === 'wipe') {
      for (const w of this.ctx.getWebSockets()) { try { w.close(1000, 'Deleted'); } catch {} }
      await this.ctx.storage.deleteAll(); this.ev = null; this.sc = null; this.pa = null; this.su = null;
      return json({ ok: true });
    }
    if (op === 'cams') {
      ev.cams = cleanSetup({ cams: b.cams || {} }, ev).cams;
      // a Demo tournament can show "Live from the pro" without a phone really sending: { live: { [hole]: name } }
      // marks those cameras as a pro's Go live feed (they stay on when it's taken off). Only for Demo tournaments.
      if (b.live && typeof b.live === 'object' && ev.demo) {
        for (const [h, g] of Object.entries(ev.golive || {})) if (g && g.sample) delete ev.golive[h];
        for (const [h, by] of Object.entries(b.live)) {
          const n = Number(h); if (!Number.isInteger(n) || n < 0 || n > 18 || !ev.cams[n] || !by) continue;
          (ev.golive ||= {})[n] = { by: clip(by, 40), at: Date.now(), had: true, sample: true };
        }
      }
      await this.ctx.storage.put('event', ev);
      await this.broadcast();
      return json({ ok: true, cams: ev.cams });
    }
    // "Try a demo" (GET /golf/api/demo, through the club directory's demo-find): this Demo tournament and its sample
    // cart's code. Only for a tournament marked Demo; never routed from the web.
    if (op === 'try') {
      const t = tryTeam(ev);
      if (!ev.demo || !t) return json({ error: 'The demo isn’t available right now.' }, 404);
      return json({ id: ev.id, name: ev.name, code: t.code, team: t.id });
    }
    if (op === 'pro') return this.pro(b, request.headers.get('CF-Connecting-IP') || '');
    if (op === 'hit') return this.hit(b, request.headers.get('CF-Connecting-IP') || '');
    if (op === 'where') return this.where(b);
    if (op === 'enter') return this.enter(b);
    if (op === 'clip') return this.clip(b);
    if (op === 'live') return this.live(b);
    if (op === 'join') return this.join(b, request.headers.get('CF-Connecting-IP') || '');
    return json({ error: 'Not found' }, 404);
  }

  // a cart sends scores: only for its own team, and not after the results are locked.
  // Each score carries the time it was typed, so a phone that was out of signal can send late without undoing newer fixes.
  async score(b) {
    const ev = this.ev, code = String(b.code || '').toUpperCase();
    const team = ev.teams.find((t) => t.id === b.team && (t.code === code || b.desk === ev.key));
    if (!team) return json({ error: 'This scorecard can’t enter scores for that team.' }, 403);
    if (ev.locked && b.desk !== ev.key) return json({ error: 'Scoring is closed. The results are final.' }, 423);
    const sc = await this.scores();
    // "Try a demo" scores on one sample cart of a Demo tournament (tryCart): they clear after 3 hours with no scoring,
    // and a 1 there is no hole-in-one take-over, so the demo a club is shown stays tidy
    const trial = isTryTeam(ev, team);
    const last = Math.max(0, ...Object.values(sc[team.id] || {}).flatMap((arr) => arr.map((x) => (x ? x.at || 0 : 0))));
    const mine = trial && last && Date.now() - last > TRY_RESET ? {} : (sc[team.id] || {});
    const ids = new Set(teamBall(ev) ? ['T'] : team.players.map((p) => p.id));
    const now = Date.now(); let changed = false; const aces = [], scored = new Set();
    for (const e of (Array.isArray(b.list) ? b.list : []).slice(0, 200)) {
      if (!ids.has(e.p)) continue;
      const h = Number(e.h); if (!(h >= 1 && h <= 18)) continue;
      const v = e.v === null ? null : Number(e.v);
      if (v !== null && !(Number.isInteger(v) && v >= 0 && v <= 15)) continue;
      const at = Math.min(Number(e.at) || now, now);
      const arr = mine[e.p] || Array(18).fill(null);
      const old = arr[h - 1];
      if (old && old.at > at) continue; // a newer change is already here
      arr[h - 1] = v === null ? null : { v, at };
      mine[e.p] = arr; changed = true;
      if (v !== null) scored.add(h);
      if (v === 1 && (!old || old.v !== 1) && !trial) {
        const p = team.players.find((x) => x.id === e.p);
        aces.push({ hole: h, name: p ? p.name : team.name, team: team.name, at: now });
      }
    }
    if (trial && mine !== sc[team.id] && sc[team.id]) { const pc = await this.paceData(); delete pc[team.id]; } // the demo cart starts again
    const paced = b.desk === ev.key ? false : await this.paceScored(team, [...scored], now, b.start);
    if (changed || paced || (trial && mine !== sc[team.id] && sc[team.id])) {
      sc[team.id] = mine;
      await this.ctx.storage.put(`s:${team.id}`, mine);
      if (aces.length) { ev.aces = [...(ev.aces || []), ...aces].slice(-20); await this.ctx.storage.put('event', ev); }
      await this.broadcast();
    }
    return json({ ok: true });
  }

  // the desk: { op: 'get' } (the full setup with codes, PINs and sponsor counts) | 'save' (setup) | 'clear' { team } | 'ace' { remove: at }
  // plus every day op (see dayOp): lock, contest, ctp, fund, flash, nudge, fix, screen, take, stats, pinsheet
  async desk(b) {
    const ev = this.ev;
    if (b.op === 'get') return json({ ...ev, photos: photoLinks(ev), stats: await this.getStats() });
    // a photo for golfers: { slot: 'cover' | 'h<n>' | 's-<sponsor id>', image: data: URI, or '' to take it off }
    if (b.op === 'photo') {
      const slot = String(b.slot || '');
      if (!PHOTO_SLOT.test(slot)) return json({ error: 'That photo spot isn’t right.' }, 400);
      ev.photos = { ...(ev.photos || {}) };
      if (b.image) {
        let ph; try { ph = cleanPhoto(b.image); } catch (e) { return json({ error: e.message }, e.status || 400); }
        await this.ctx.storage.put(`p:${slot}`, { type: ph.type, bytes: ph.bytes });
        ev.photos[slot] = ph.v;
      } else { delete ev.photos[slot]; await this.ctx.storage.delete(`p:${slot}`); }
      await this.ctx.storage.put('event', ev);
      await this.broadcast();
      return json({ ok: true, photos: photoLinks(ev) });
    }
    // as: the name of a camera person going live through the directory (clubs.js op 'camera', Can go live in Admin → Staff)
    if (DAY_OPS.has(b.op)) return this.dayOp(b, b.op === 'golive' && b.as ? clip(String(b.as).trim(), 40) || 'Desk' : 'Desk');
    if (b.op === 'invite') return this.invite(b);
    if (b.op === 'signups' || b.op === 'signup' || b.op === 'signupgroups') return this.signupDesk(b);
    if (b.op === 'save') {
      // the tournament's own logo (instead of the club's): '' takes it off; left out, it stays as it is
      let logo = ev.logo || '';
      if (b.setup?.logo !== undefined) { try { logo = cleanLogo(b.setup.logo); } catch (e) { return json({ error: e.message }, e.status || 400); } }
      // contest results only change through their own ops (golfers, marshals, the desk's results), so a Save made from an
      // older copy never wipes them; a Manager that doesn't know a contest setting yet keeps what's there
      if (b.setup && Array.isArray(b.setup.contests)) b.setup = { ...b.setup, contests: b.setup.contests.map((c) => {
        const was = (ev.contests || []).find((x) => x.id === c?.id);
        return was ? { self: was.self, check: was.check, prize: was.prize, ...c, entries: was.entries } : { ...c, entries: [] };
      }) };
      // a Manager from before match play doesn't send the pairings, the match settings or each team's cup side: keep them
      if (b.setup) b.setup = keepMatch(b.setup, ev);
      const s = cleanSetup(b.setup || {}, ev);
      if ((ev.round || 0) > 0 && s.rounds.length <= ev.round) return json({ error: `Round ${ev.round + 1} is being played. Go back to round 1 on the Overview before taking rounds off.` }, 400);
      keepTVs(s, ev.displays);
      const pp = pinProblem(s.pins, ev.pins || []); if (pp) return json({ error: pp }, 400);
      s.cams = ev.cams || {};
      s.logo = logo; // camera links are Flagcast staff's (op 'cams' from Admin): a desk key can't change them
      const v = (ev.v || 0) + 1, sc = await this.scores();
      s.teams = mergeTeams(ev.teams, s.teams, b.setup?.v, v, sc);
      const was = ev.teams;
      Object.assign(ev, s, { v });
      // teams that were removed: set aside with their scores for 30 days (desk op 'restore' brings one back)
      const keep = new Set(ev.teams.map((t) => t.id));
      ev.removed = (ev.removed || []).filter((r) => Date.now() - r.at < 30 * 86400000 && !keep.has(r.team.id));
      for (const t of was) if (!keep.has(t.id)) {
        ev.removed = [...ev.removed.filter((r) => r.team.id !== t.id), { team: t, at: Date.now() }].slice(-60);
        if (sc[t.id]) { await this.ctx.storage.put(`x:${t.id}`, sc[t.id]); delete sc[t.id]; await this.ctx.storage.delete(`s:${t.id}`); }
      }
      for (const id of Object.keys(sc)) if (!keep.has(id)) { delete sc[id]; await this.ctx.storage.delete(`s:${id}`); }
      // the club keeps the course from its latest Setup (with a course name), so its next tournament starts with it
      if (this.env.CLUBS && ev.course?.name) this.ctx.waitUntil(this.env.CLUBS.get(this.env.CLUBS.idFromName('directory')).fetch(new Request('https://clubs/course', { method: 'POST',
        body: JSON.stringify({ id: ev.id, key: ev.key, card: { name: ev.course.name, at: ev.course.at, holes: ev.course.holes, tees: ev.course.tees } }) })).catch(() => {}));
      for (const k of (await this.ctx.storage.list({ prefix: 'x:' })).keys()) if (!ev.removed.some((r) => `x:${r.team.id}` === k)) await this.ctx.storage.delete(k);
      pruneInvites(ev); // players taken off: their email address goes from the invite log too
      if (ev.signup?.on) this.ctx.waitUntil(this.moveUp()); // more spots: the waiting list moves up
      // banners of sponsors that were removed go too
      const sps = new Set(ev.sponsors.map((x) => `s-${x.id}`));
      for (const k of Object.keys(ev.photos || {})) if (k.startsWith('s-') && !sps.has(k)) { delete ev.photos[k]; await this.ctx.storage.delete(`p:${k}`); }
    } else if (b.op === 'restore') { // a team taken off by a Save (kept 30 days), back with its scores
      const r = (ev.removed || []).find((x) => x.team.id === b.team); if (!r) return json({ error: 'That team isn’t in the removed list any more.' }, 404);
      if (ev.teams.length >= 200) return json({ error: 'That’s the most teams a tournament can have.' }, 400);
      ev.v = (ev.v || 0) + 1;
      ev.teams = [...ev.teams, { ...r.team, sv: ev.v }];
      ev.removed = ev.removed.filter((x) => x !== r);
      const x = await this.ctx.storage.get(`x:${r.team.id}`);
      if (x) { const sc = await this.scores(); sc[r.team.id] = x; await this.ctx.storage.put(`s:${r.team.id}`, x); await this.ctx.storage.delete(`x:${r.team.id}`); }
    } else if (b.op === 'round') { // multi-day: play another round now ({ round: 0-based }); its scores come back
      const n = Number(b.round);
      if (!Number.isInteger(n) || n < 0 || n >= (ev.rounds || []).length) return json({ error: 'That round isn’t in this tournament.' }, 400);
      await this.switchRound(n);
    } else if (b.op === 'ace') ev.aces = (ev.aces || []).filter((a) => a.at !== b.remove);
    else if (b.op === 'clear') {
      const sc = await this.scores(); delete sc[b.team]; await this.ctx.storage.delete(`s:${b.team}`);
      const pc = await this.paceData(); if (pc[b.team]) { delete pc[b.team]; await this.ctx.storage.put('pace', pc); }
    } else return json({ error: 'Unknown change' }, 400);
    await this.ctx.storage.put('event', ev);
    await this.broadcast();
    return json(b.op === 'save' ? { ...ev, photos: photoLinks(ev) } : { ok: true });
  }

  // ---- player invites by email (optional): the club adds players' emails on the Teams tab and sends each one email with
  // their group, start and a link to their cart's scorecard. ev.invites[player id] = { to, at, n } (n = times sent).
  //   { op: 'invite', send: 'new' }               every player with an email who hasn't had one (or whose email changed since)
  //   { op: 'invite', send: [player ids] }        one or a few players again (Resend), at most INVITE_MAX times each
  //   { op: 'invite', test: 'me@club.com' }       a test copy (the first player's) to the club, marked Test
  //   { op: 'invite', preview: true }             → { html, subject } of the first player's email, sends nothing
  // → { sent, failed, invites }
  inviteMail(team, player) {
    const ev = this.ev, br = brandFor(ev), logo = logoOf(ev);
    // Gmail and Outlook don't show SVG: an SVG club logo shows the club's name instead
    const brand = br.demo ? { demo: true } : { logo: logo && logo.type !== 'image/svg+xml' ? `https://flagcast.app${br.logo}` : '', accent: br.accent, demo: false };
    return EMAILS.invite({ ev, team, player, brand });
  }
  async invite(b) {
    const ev = this.ev, inv = { ...(ev.invites || {}) }, now = Date.now();
    const all = ev.teams.flatMap((t) => t.players.map((p) => ({ t, p })));
    const sample = all.find((x) => x.p.email) || all[0];
    if (b.preview) {
      if (!sample) return json({ error: 'Add a team with players first.' }, 400);
      const m = this.inviteMail(sample.t, sample.p);
      return json({ subject: m.subject, html: mailHtml(m), text: mailText(m) });
    }
    if (ev.junior) return json({ error: 'Invite emails are off for junior events.' }, 403);
    if (!this.env.RESEND_API_KEY) return json({ error: 'Email isn’t set up on the server yet. Ask Flagcast.' }, 503);
    const from = (this.env.MAIL_FROM || 'Flagcast <signin@flagcast.app>').replace(/^.*<([^>]+)>.*$/, '$1');
    const name = String(ev.club || 'Flagcast').replace(/["<>\r\n,;\\]/g, '').trim().slice(0, 60);
    const sender = `${name}${name === 'Flagcast' ? '' : ' via Flagcast'} <${from}>`;
    if (b.test !== undefined) {
      const to = cleanEmail(b.test);
      if (!to) return json({ error: 'Type the email address to send the test to.' }, 400);
      if (!sample) return json({ error: 'Add a team with players first.' }, 400);
      const tests = (ev.inviteTests || []).filter((t) => now - t < 86400e3);
      if (tests.length >= 5) return json({ error: 'That’s 5 tests today. Try again tomorrow.' }, 429);
      const m = this.inviteMail(sample.t, sample.p); m.subject = `Test: ${m.subject}`;
      try { await sendBatch(this.env, [{ from: sender, to, m }]); } catch { return json({ error: 'The test didn’t send. Try again in a minute.' }, 502); }
      ev.inviteTests = [...tests, now]; await this.ctx.storage.put('event', ev);
      return json({ sent: 1, failed: 0, invites: inv });
    }
    let list;
    if (b.send === 'new') list = all.filter(({ p }) => p.email && (!inv[p.id] || inv[p.id].to !== p.email));
    else if (Array.isArray(b.send)) {
      const ids = new Set(b.send.slice(0, 20).map(String));
      list = all.filter(({ p }) => ids.has(p.id) && p.email);
      const over = list.find(({ p }) => inv[p.id] && inv[p.id].to === p.email && inv[p.id].n >= INVITE_MAX);
      if (over) return json({ error: `${over.p.name} has had ${INVITE_MAX} emails already.` }, 429);
    } else return json({ error: 'Say who to send to.' }, 400);
    if (!list.length) return json({ sent: 0, failed: 0, invites: inv });
    const total = Object.values(inv).reduce((a, x) => a + (x.n || 0), 0);
    if (total + list.length > INVITE_TOTAL) return json({ error: `A tournament can send ${INVITE_TOTAL} invites in all.` }, 429);
    let sent = 0, failed = 0;
    for (let i = 0; i < list.length; i += 100) { // Resend takes 100 emails a call
      const part = list.slice(i, i + 100);
      try {
        await sendBatch(this.env, part.map(({ t, p }) => ({ from: sender, to: p.email, m: this.inviteMail(t, p) })));
        for (const { p } of part) inv[p.id] = { to: p.email, at: now, n: (inv[p.id] && inv[p.id].to === p.email ? inv[p.id].n || 0 : 0) + 1 };
        sent += part.length;
      } catch { failed += part.length; }
    }
    ev.invites = inv;
    await this.ctx.storage.put('event', ev);
    return json({ sent, failed, invites: inv, ...(failed ? { error: `${failed} email${failed === 1 ? '' : 's'} didn’t send. Press Send again to try those.` } : {}) });
  }

  // ---- member sign-ups (signup.js): each one under its own key j:<id>; ev.signupN keeps the counts for the public state ----
  async signups() {
    if (!this.su) this.su = [...(await this.ctx.storage.list({ prefix: 'j:' })).values()];
    return this.su;
  }
  async putSignup(x) {
    const list = await this.signups(), i = list.findIndex((y) => y.id === x.id);
    if (i < 0) list.push(x); else list[i] = x;
    await this.ctx.storage.put(`j:${x.id}`, x);
  }
  // the counts golfers see on the sign-up page (players in, waiting) → changed?
  async countSignups() {
    const t = tally(await this.signups()), was = this.ev.signupN || {};
    if (was.in === t.in && was.wait === t.wait) return false;
    this.ev.signupN = { in: t.in, wait: t.wait };
    await this.ctx.storage.put('event', this.ev);
    return true;
  }
  async dropSignups() {
    const keys = [...(await this.ctx.storage.list({ prefix: 'j:' })).keys()];
    for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
    this.su = []; delete this.ev.signupN;
  }
  // the email a member gets from the club (nothing for a junior event, or when email isn't set up)
  async mailSignup(x, kind) {
    const ev = this.ev;
    if (ev.junior || !this.env.RESEND_API_KEY || (x.n || 0) >= SIGNUP_MAILS) return false;
    const from = (this.env.MAIL_FROM || 'Flagcast <signin@flagcast.app>').replace(/^.*<([^>]+)>.*$/, '$1');
    const name = String(ev.club || 'Flagcast').replace(/["<>\r\n,;\\]/g, '').trim().slice(0, 60);
    const br = brandFor(ev), logo = logoOf(ev);
    const brand = br.demo ? { demo: true } : { logo: logo && logo.type !== 'image/svg+xml' ? `https://flagcast.app${br.logo}` : '', accent: br.accent, demo: false };
    try {
      await sendBatch(this.env, [{ from: `${name}${name === 'Flagcast' ? '' : ' via Flagcast'} <${from}>`, to: x.email, m: EMAILS.signup({ ev, s: x, kind, brand }) }]);
      x.n = (x.n || 0) + 1; await this.ctx.storage.put(`j:${x.id}`, x);
      return true;
    } catch { return false; }
  }
  // spots opened up: the waiting list moves up, and each one that's in now gets an email
  async moveUp() {
    const up = promote(this.ev.signup, await this.signups());
    for (const x of up) { await this.ctx.storage.put(`j:${x.id}`, x); await this.mailSignup(x, 'up'); }
    if (await this.countSignups()) await this.broadcast();
    return up.length;
  }

  // a member on the sign-up page (no sign-in: their change link carries a token)
  async join(b, ip = '') {
    const ev = this.ev, s = ev.signup || {}, now = Date.now(), list = await this.signups();
    const mine = b.token ? list.find((x) => x.token && same(x.token, String(b.token))) : null;
    if (b.op === 'get') {
      if (!mine) return json({ error: 'That sign-up link isn’t right, or the sign-up was taken off. Ask the club.' }, 404);
      return json({ signup: forMember(mine) });
    }
    // too many from one network (8 an hour) or in all (120 an hour): a wait
    this.joinHits = (this.joinHits || []).filter((h) => now - h.t < 3600e3);
    if (['add', 'resend'].includes(b.op)) {
      if (this.joinHits.filter((h) => h.ip === ip).length >= 8 || this.joinHits.length >= 120) return json({ error: 'Lots of sign-ups right now. Try again in a little while.' }, 429);
      this.joinHits.push({ ip, t: now });
    }
    if (b.op === 'resend') { // lost the email: send the link again (the answer is the same either way)
      const e = String(b.email || '').trim().toLowerCase();
      const x = list.find((y) => y.email === e && y.status !== 'out');
      if (x) await this.mailSignup(x, x.status === 'wait' ? 'wait' : 'in');
      return json({ ok: true });
    }
    if (b.op === 'cancel') {
      if (!mine) return json({ error: 'That sign-up link isn’t right. Ask the club.' }, 404);
      if (mine.status !== 'out') { mine.status = 'out'; mine.outAt = now; await this.putSignup(mine); await this.mailSignup(mine, 'out'); await this.moveUp(); if (await this.countSignups()) await this.broadcast(); }
      return json({ signup: forMember(mine) });
    }
    const why = signupClosed(ev, usToday(now));
    if (why) return json({ error: why }, 403);
    const e = cleanSignup(b.op === 'change' && mine ? { ...b, email: mine.email } : b, s); // the email can't change (it's who signed up)
    if (e.error) return json({ error: e.error }, 400);
    if (b.op === 'change') {
      if (!mine) return json({ error: 'That sign-up link isn’t right. Ask the club.' }, 404);
      if (mine.team) return json({ error: 'The club has put you in a group already. To change anything, ask the club.' }, 409);
      if (mine.status === 'out') return json({ error: 'This sign-up was cancelled. Sign up again from the page.' }, 409);
      const more = headcount(e) - headcount(mine), left = spotsLeft(s, list);
      if (mine.status === 'in' && left !== null && more > left) return json({ error: left ? `There’s room for ${left} more player${left === 1 ? '' : 's'}.` : 'The field is full, so you can’t add players. Ask the club.' }, 409);
      Object.assign(mine, e, { changed: now }); await this.putSignup(mine);
      if (more < 0) await this.moveUp();
      if (await this.countSignups()) await this.broadcast();
      return json({ signup: forMember(mine) });
    }
    if (b.op !== 'add') return json({ error: 'Unknown change' }, 400);
    if (list.some((x) => x.email === e.email && x.status !== 'out')) return json({ error: 'That email is signed up already. Use the link in your email to change it, or press “Email me my link”.', have: true }, 409);
    if (list.length >= SIGNUP_MAX) return json({ error: 'This tournament has all the sign-ups it can take. Ask the club.' }, 409);
    if (s.max && headcount(e) > s.max) return json({ error: `The field is ${s.max} players.` }, 400);
    const left = spotsLeft(s, list);
    const x = { id: rand(8, 'abcdefghijkmnpqrstuvwxyz23456789'), at: now, ...e, status: left === null || headcount(e) <= left ? 'in' : 'wait', token: rand(24, 'abcdefghijkmnpqrstuvwxyz23456789'), team: '', n: 0 };
    await this.putSignup(x);
    await this.countSignups();
    this.ctx.waitUntil(this.mailSignup(x, x.status));
    await this.broadcast();
    return json({ status: x.status, token: x.token, signup: forMember(x) });
  }

  // the club's side (Teams → Sign-ups):
  //   { op: 'signups' }                          → { list, tally, settings }   everyone, newest first (no change links)
  //   { op: 'signup', id, status: 'in'|'wait'|'out' }   let someone in (even past the limit), wait-list or take them off
  //   { op: 'signup', id, remove: true }         delete it altogether
  //   { op: 'signupgroups', preview: true }      → { groups }   the groups Make groups would add, nothing changes
  //   { op: 'signupgroups' }                     the groups go onto Teams (flights by handicap, the next cart numbers)
  async signupDesk(b) {
    const ev = this.ev, list = await this.signups();
    const answer = async () => json({ list: [...list].sort((a, c) => c.at - a.at).map(forDesk), tally: tally(list), settings: ev.signup || cleanSignupSettings(undefined), left: spotsLeft(ev.signup, list) });
    if (b.op === 'signups') return answer();
    if (b.op === 'signup') {
      const x = list.find((y) => y.id === b.id); if (!x) return json({ error: 'That sign-up isn’t there any more.' }, 404);
      if (b.remove) { this.su = list.filter((y) => y !== x); await this.ctx.storage.delete(`j:${x.id}`); }
      else if (['in', 'wait', 'out'].includes(b.status) && b.status !== x.status) {
        const was = x.status; x.status = b.status; await this.putSignup(x);
        if (was === 'wait' && b.status === 'in') this.ctx.waitUntil(this.mailSignup(x, 'up'));
      }
      if (b.remove || b.status === 'out') await this.moveUp();
      if (await this.countSignups()) await this.broadcast();
      return answer();
    }
    const groups = makeGroups(list, ev.signup?.size || 4);
    if (b.preview) return json({ groups });
    if (!groups.length) return json({ error: 'Everyone who signed up is on Teams already.' }, 400);
    if (ev.teams.length + groups.length > 200) return json({ error: 'That’s more than the 200 teams a tournament can have.' }, 400);
    const carts = nextCarts(ev.teams, groups.length);
    const made = cleanSetup({ course: ev.course, teams: groups.map((g, i) => ({ name: g.name, cart: carts[i], start: 1,
      players: g.players.map((p) => ({ name: p.name, index: p.index, hcp: p.index === null || p.index === undefined ? 0 : Math.round(p.index), guest: p.guest, email: p.email, ghin: p.ghin })) })) }, ev).teams;
    const fl = flightsFor([...ev.teams, ...made], ev.flights);
    ev.v = (ev.v || 0) + 1;
    ev.teams = [...ev.teams, ...made.map((t) => ({ ...t, flight: fl.get(t.id) || t.flight, sv: ev.v }))];
    groups.forEach((g, i) => { for (const id of g.from) { const x = list.find((y) => y.id === id); if (x) x.team = made[i].id; } });
    for (const x of list.filter((y) => y.team && groups.some((g) => g.from.includes(y.id)))) await this.ctx.storage.put(`j:${x.id}`, x);
    await this.ctx.storage.put('event', ev);
    await this.broadcast();
    return json({ added: made.length, teams: made.map((t) => t.id), ...(await (await answer()).json()) });
  }

  // a golf pro or marshal signs in with the PIN the Manager gave them. Pros run the day; marshals post contest results.
  async pro(b, ip = '') {
    const ev = this.ev, now = Date.now();
    // wrong PINs: 8 from one network and 40 in all in 15 minutes, then a wait. Saved, so it holds when the tournament sleeps
    const pf = ((await this.ctx.storage.get('pinfails')) || []).filter((f) => now - f.t < PIN_WAIT);
    if (pf.filter((f) => f.ip === ip).length >= PIN_TRIES_IP || pf.length >= PIN_TRIES_ALL) return json({ error: 'Too many wrong PINs. Wait 15 minutes, or ask the tournament desk.' }, 429);
    const who = (ev.pins || []).find((x) => x.pin && same(x.pin, String(b.pin || '')));
    if (!who) { await this.ctx.storage.put('pinfails', [...pf, { t: now, ip }].slice(-200)); return json({ error: 'That PIN is not right.' }, 403); }
    if (b.op === 'hello') return json({ name: who.name, role: who.role });
    if (!(who.role === 'pro' ? DAY_OPS : MARSHAL_OPS).has(b.op)) return json({ error: 'Your PIN can’t make that change. Ask the golf pro.' }, 403);
    if (who.role !== 'pro') { delete b.screens; delete b.remove; } // marshals save replays; the pro puts them on the screens or removes them
    delete b.pin; // that was their PIN, not a pin position (a pro's pin sheet change sends it as spot)
    return this.dayOp(b, who.name);
  }

  // the switcher's program (ev.live.program, in the public state): what's on air on the screens that follow it.
  // { src: { k: 'cam', hole } | { k: 'lb' | 'contests' | 'skins' | 'sponsors' }, cut (when src last changed), pv (the
  // switcher's preview, so two people at the switcher see the same), gfx: { bug, clock, tick, ctp: hole, l3: { name, sub,
  // res, rl } | null }, follow: [screen ids], home (the stream at home follows it), mix (ms of the fade; 0 = cut), at, by }.
  // Every field is optional; { off: true } ends it (the screens go back to their playlists).
  async programOp(b, by) {
    const ev = this.ev, now = Date.now();
    ev.live = ev.live || { force: {}, take: null };
    if (b.off) ev.live.program = null;
    else {
      const p = ev.live.program || { src: null, cut: 0, pv: null, gfx: { bug: true, clock: true, tick: false, ctp: 0, l3: null }, follow: [], home: false, mix: 500 };
      if (b.src !== undefined) { const src = programSrc(b.src, ev); if (!src) return json({ error: 'Pick a camera' }, 400); p.src = src; p.cut = now; }
      if (b.pv !== undefined) p.pv = programSrc(b.pv, ev);
      if (b.gfx && typeof b.gfx === 'object') {
        const g = b.gfx;
        for (const k of ['bug', 'clock', 'tick']) if (g[k] !== undefined) p.gfx[k] = !!g[k];
        if (g.ctp !== undefined) p.gfx.ctp = num(g.ctp, 0, 18, 0);
        if (g.l3 !== undefined) p.gfx.l3 = g.l3 && String(g.l3.name || '').trim() ? { name: clip(g.l3.name, 60), sub: clip(g.l3.sub, 100), res: clip(g.l3.res, 6), rl: clip(g.l3.rl, 20), team: clip(g.l3.team, 12), player: clip(g.l3.player, 12), at: now } : null;
      }
      if (Array.isArray(b.follow)) { const ids = new Set((ev.displays || []).map((d) => d.id)); p.follow = [...new Set(b.follow.map(String))].filter((x) => ids.has(x)); }
      if (b.home !== undefined) p.home = !!b.home;
      if (b.mix !== undefined) p.mix = [0, 500, 1000].includes(Number(b.mix)) ? Number(b.mix) : 500;
      p.at = now; p.by = by;
      ev.live.program = p;
    }
    await this.ctx.storage.put('event', ev);
    await this.broadcast();
    return json({ ok: true, program: ev.live.program });
  }

  // changes made on the day, by the desk (Manager) or a pro's phone
  async dayOp(b, by) {
    const ev = this.ev, now = Date.now();
    ev.live = ev.live || { force: {}, take: null };
    // a timed send (Send now for 5 or 15 minutes) is over: the screen is back on its playlist
    for (const [id, f] of Object.entries(ev.live.force || {})) if (f && f.until && f.until <= now) delete ev.live.force[id];
    if (b.op === 'stats') return json({ stats: await this.getStats(), log: ev.log || [], clog: ev.clog || [] });
    if (b.op === 'report') { // the results and GHIN posting files (rows; the app makes the CSV)
      const S = await this.publicState();
      return json({ name: ev.name || 'Tournament', results: resultsRows(S), ghin: ghinRows(ev, S) });
    }
    if (b.op === 'team') { // fix a team on the day: its name and players ({ team, name?, players }), or a late group ({ team: 'new', ... })
      const isNew = b.team === 'new', old = isNew ? null : ev.teams.find((t) => t.id === b.team);
      if (!isNew && !old) return json({ error: 'No such team' }, 404);
      if (isNew && ev.teams.length >= 200) return json({ error: 'That’s the most teams a tournament can have.' }, 400);
      const was = new Map((old ? old.players : []).map((p) => [p.id, p]));
      const players = (Array.isArray(b.players) ? b.players : (old ? old.players : [])).slice(0, 4)
        .map((p) => ({ ...(was.get(p && p.id) || {}), ...p, ghin: (was.get(p && p.id) || {}).ghin || p.ghin })) // keep what the pro's phone doesn't send (GHIN numbers)
        .filter((p) => String(p.name || '').trim());
      if (!players.length) return json({ error: 'A team needs at least one player.' }, 400);
      const t = { ...(old || { start: num(b.start, 1, 18, 1), flight: clip(b.flight, 12) }), name: b.name !== undefined ? b.name : (old ? old.name : ''), players };
      const next = isNew ? [...ev.teams, t] : ev.teams.map((x) => (x.id === old.id ? t : x));
      const ids = new Set(ev.teams.map((x) => x.id));
      ev.v = (ev.v || 0) + 1;
      ev.teams = stamp(cleanSetup({ ...ev, teams: next }, ev).teams, ev.teams, isNew ? null : old.id, ev.v);
      if (isNew) { const nt = ev.teams.find((x) => !ids.has(x.id)); if (nt) nt.sv = ev.v; }
      const made = isNew ? ev.teams.find((x) => !ids.has(x.id)) : ev.teams.find((x) => x.id === old.id);
      await this.ctx.storage.put('event', ev);
      await this.broadcast();
      return json({ ok: true, team: made.id, code: made.code }); // the new cart's code, for the pro to hand out
    }
    if (b.op === 'move') { // move a player to another cart ({ player, to }); their scores go with them
      const from = ev.teams.find((t) => t.players.some((p) => p.id === b.player)), to = ev.teams.find((t) => t.id === b.to);
      if (!from || !to) return json({ error: 'No such player or team' }, 404);
      if (from.id === to.id) return json({ ok: true });
      if (to.players.length >= 4) return json({ error: 'That team already has four players.' }, 400);
      const p = from.players.find((x) => x.id === b.player);
      from.players = from.players.filter((x) => x.id !== p.id); to.players = [...to.players, p];
      ev.v = (ev.v || 0) + 1; from.sv = ev.v; to.sv = ev.v; // a Save made from an older copy keeps this move
      const sc = await this.scores();
      if (sc[from.id] && sc[from.id][p.id]) {
        sc[to.id] = sc[to.id] || {};
        if (!sc[to.id][p.id]) sc[to.id][p.id] = sc[from.id][p.id];
        delete sc[from.id][p.id];
        await this.ctx.storage.put(`s:${from.id}`, sc[from.id]); await this.ctx.storage.put(`s:${to.id}`, sc[to.id]);
      }
      await this.ctx.storage.put('event', ev);
      await this.broadcast();
      return json({ ok: true });
    }
    if (b.op === 'groups') {
      if (!trackingOn(ev)) {
        if (Object.keys(await this.spots()).length) await this.wipeSpots(); // the day is over: wipe them
        return json({ now, on: false, date: ev.date, locked: !!ev.locked, groups: [] });
      }
      const wh = await this.spots();
      const real = ev.teams.filter((t) => wh[t.id]).map((t) => ({ team: t.id, name: t.name || t.players.map((p) => p.name.split(' ').slice(-1)[0]).join(' / '), start: t.start, ...wh[t.id] }));
      return json({ now, on: true, groups: ev.demo ? real.concat(sampleGroups(ev, wh, null, now)) : real });
    }
    if (b.op === 'fix') {
      const team = ev.teams.find((t) => t.id === b.team); if (!team) return json({ error: 'No such team' }, 404);
      const sc = await this.scores(), h = Number(b.h);
      const before = ((sc[team.id] || {})[b.p] || [])[h - 1];
      const r = await this.score({ team: team.id, desk: ev.key, list: [{ p: b.p, h, v: b.v, at: now }] });
      if (r.status !== 200) return r;
      const pl = team.players.find((x) => x.id === b.p);
      ev.log = [...(ev.log || []), { at: now, by: clip(by, 40), team: team.name, player: pl ? pl.name : 'Team', h, from: before ? before.v : null, to: b.v === null ? null : Number(b.v) }].slice(-300);
      await this.ctx.storage.put('event', ev);
      return json({ ok: true });
    }
    if (b.op === 'ctp') { // a marshal or the pro at the hole: one result (checked), replacing that player's earlier one
      const c = ev.contests.find((x) => x.id === b.id); if (!c) return json({ error: 'No such contest' }, 404);
      const name = clip(b.name, 50).trim(); if (!name) return json({ error: 'Who was it?' }, 400);
      const was = c.entries.find((e) => e.name.toLowerCase() === name.toLowerCase());
      const e = cleanEntry({ ...(was || {}), name, dist: b.dist, ok: true, by: clip(by, 40), okBy: clip(by, 40), at: now });
      c.entries = [...c.entries.filter((x) => x !== was), e];
      contestLog(ev, { by: clip(by, 40), id: c.id, name, did: 'entered', dist: e.dist });
    } else if (b.op === 'contest') { // the desk's whole list of results (an entry that's there already keeps its check and who sent it)
      const c = ev.contests.find((x) => x.id === b.id); if (!c) return json({ error: 'No such contest' }, 404);
      c.entries = (Array.isArray(b.entries) ? b.entries : []).slice(0, 200).map((x) => {
        const n = cleanEntry(x), was = c.entries.find((e) => e.name.toLowerCase() === n.name.toLowerCase());
        if (was && was.dist === n.dist) return was;
        return cleanEntry({ ...(was || {}), ...n, ok: true, by: was ? was.by : clip(by, 40), okBy: clip(by, 40), at: now });
      }).filter((e) => e.name);
      contestLog(ev, { by: clip(by, 40), id: c.id, did: 'results' });
    } else if (b.op === 'check') { // a golfer's entry: OK it, change its distance (that OKs it too) or take it off
      const c = ev.contests.find((x) => x.id === b.id); if (!c) return json({ error: 'No such contest' }, 404);
      const name = clip(b.name, 50).trim().toLowerCase(), e = c.entries.find((x) => x.name.toLowerCase() === name);
      if (!e) return json({ error: 'That entry isn’t there any more.' }, 404);
      if (b.do === 'remove') c.entries = c.entries.filter((x) => x !== e);
      else if (b.do === 'change' || b.do === 'ok') {
        if (b.do === 'change') { const d = num(b.dist, 0, 999, 0); if (!(d > 0)) return json({ error: 'Type the distance.' }, 400); e.dist = Math.round(d * 100) / 100; }
        e.ok = true; e.okBy = clip(by, 40);
      } else return json({ error: 'OK, change or remove?' }, 400);
      contestLog(ev, { by: clip(by, 40), id: c.id, name: e.name, did: b.do, dist: e.dist });
    } else if (b.op === 'flash') {
      ev.flash = b.text ? { text: clip(b.text, 140), at: now } : null;
      if (b.text) ev.news = [...(ev.news || []), { text: clip(b.text, 140), at: now, by: clip(by, 40) }].slice(-30);
    } else if (b.op === 'pace') { // the pace of play goal, minutes for 18 holes ({ goal }; 0 or none = Flagcast's 4:15)
      const g = Number(b.goal);
      if (!g) delete ev.paceGoal; else if (g >= 120 && g <= 420) ev.paceGoal = Math.round(g); else return json({ error: 'Pick a goal between 2 and 7 hours.' }, 400);
    } else if (b.op === 'privacy') {
      // { junior: true|false }: a junior event (other groups off the golfers' course map, no Save your shot, no notes between
      // groups, no invite emails). { team, nocam: true|false }: a group that asked to stay off camera (no saved shots, theirs go).
      if (b.junior !== undefined) { if (b.junior) ev.junior = true; else delete ev.junior; }
      if (b.team !== undefined) {
        const t = ev.teams.find((x) => x.id === b.team); if (!t) return json({ error: 'No such team' }, 404);
        const set = new Set(ev.nocam || []); if (b.nocam) set.add(t.id); else set.delete(t.id);
        ev.nocam = [...set]; if (!ev.nocam.length) delete ev.nocam;
        if (b.nocam) dropTeamClips(ev, t.id);
      }
    } else if (b.op === 'notes') { // golfers' ready-made notes to other groups from the course map: on (default) or off
      if (b.off) ev.notesOff = true; else delete ev.notesOff;
    } else if (b.op === 'nudge') {
      // to one cart ({ team }), one golfer on it ({ team, player }: their phone if they picked their name, else the cart), or everyone ({ team: '*' })
      const all = b.team === '*', team = all ? null : ev.teams.find((t) => t.id === b.team); if (!all && !team) return json({ error: 'No such team' }, 404);
      const player = team && b.player ? team.players.find((p) => p.id === b.player) : null; if (b.player && !player) return json({ error: 'No such player' }, 404);
      ev.nudges = [...(ev.nudges || []), { team: all ? '*' : team.id, ...(player ? { player: player.id } : {}), text: clip(b.text || 'Please keep up the pace of play. Thank you!', 140), at: now }].slice(-50);
    } else if (b.op === 'screen') { // route a page to one screen, several (a list) or all ('*'), or send them back to their playlists (page: null)
      const all = (ev.displays || []).map((d) => d.id), want = Array.isArray(b.display) ? b.display : [b.display];
      // 'phones': every player's phone gets a banner pointing at this page (live leaderboard page and scorecards)
      if (want.includes('phones')) ev.live.phone = b.page && PAGE_KINDS.includes(b.page.k) ? { k: b.page.k, fl: clip(b.page.fl, 12), hole: num(b.page.hole, 0, 18, 0), sponsor: clip(b.page.sponsor, 12), text: clip(b.text, 140), at: now } : null;
      const ids = b.display === '*' ? all : want.filter((x) => all.includes(x));
      if (!ids.length && !want.includes('phones')) return json({ error: 'No such screen' }, 404);
      for (const id of ids) {
        // mins (optional): only for that long, then back to its playlist (the board watches `until` itself)
        const mins = num(b.mins, 0, 600, 0);
        if (b.page && PAGE_KINDS.includes(b.page.k)) ev.live.force[id] = { k: b.page.k, fl: clip(b.page.fl, 12), hole: num(b.page.hole, 0, 18, 0), sponsor: clip(b.page.sponsor, 12), at: now, ...(mins ? { until: now + mins * 60000 } : {}) };
        else delete ev.live.force[id];
      }
    } else if (b.op === 'golive') {
      // Go live from an iPhone at the hole (desk, Admin or a pro): { hole } → the hole's live input to send to, and the
      // hole's camera link points at it, so the TVs, the Cameras tab, the live page and replays play it like any
      // camera. { hole, stop: true } when the phone stops: the camera link comes off again (unless the hole had a
      // camera before), and screens and phones pointed at it go back.
      // hole 0 is the clubhouse (a phone on the patio or the putting green)
      const hole = Number(b.hole);
      if (!Number.isInteger(hole) || hole < 0 || (hole > 0 && !ev.course.holes[hole - 1])) return json({ error: 'Pick a hole' }, 400);
      ev.golive = ev.golive || {}; ev.cams = ev.cams || {};
      const was = ev.golive[hole];
      if (b.stop) {
        if (!was) return json({ ok: true });
        delete ev.golive[hole];
        if (!was.had) delete ev.cams[hole];
        if (ev.live.phone && ['cam', 'p3'].includes(ev.live.phone.k) && ev.live.phone.hole === hole) ev.live.phone = null;
        for (const [id, f] of Object.entries(ev.live.force || {})) if (f && f.k === 'cam' && f.hole === hole) delete ev.live.force[id];
      } else {
        if (!this.env.CLUBS) return json({ error: 'Live video isn’t switched on here.' }, 409);
        const r = await this.env.CLUBS.get(this.env.CLUBS.idFromName('directory')).fetch(new Request('https://clubs/golive', { method: 'POST', body: JSON.stringify({ id: ev.id, key: ev.key, hole, name: ev.name, by: clip(by, 40) }) }));
        const j = await r.json().catch(() => ({}));
        if (!r.ok) return json({ error: j.error || 'Flagcast couldn’t start the live video. Try again.' }, r.status || 502);
        // someone's camera is already sending on this hole: don't cut it off from another phone
        if (j.state === 'connected' && !b.take) return json({ error: `${hole ? `Hole ${hole}` : 'The clubhouse'}’s camera is already live${was ? ` from ${was.by}’s phone` : ''}. Stop that one first.`, live: true, by: was?.by || '' }, 409);
        ev.golive[hole] = { by: clip(by, 40), at: now, had: was ? !!was.had : !!ev.cams[hole] };
        ev.cams[hole] = j.playback;
        await this.ctx.storage.put('event', ev);
        await this.broadcast();
        return json({ ok: true, hole, playback: j.playback, srt: j.srt, rtmps: j.rtmps });
      }
    } else if (b.op === 'camshow') {
      // which cameras golfers see (the Cameras tab, the live page): { off: [holes, 0 = clubhouse] } hides those;
      // { clips: false } takes "Save your shot" off the scorecards. The TVs show whatever the desk routes to them.
      if (Array.isArray(b.off)) ev.camsOff = [...new Set(b.off.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 18))].sort((x, y) => x - y);
      if (b.clips !== undefined) ev.clipsOff = !b.clips;
    } else if (b.op === 'scene') { // saved routings: save what every screen shows now, put one back, or delete one
      ev.scenes = ev.scenes || [];
      if (b.save) {
        const name = clip(b.save, 40).trim(); if (!name) return json({ error: 'Name the scene' }, 400);
        const map = Object.fromEntries((ev.displays || []).map((d) => [d.id, ev.live.force[d.id] ? { ...ev.live.force[d.id], at: undefined, until: undefined } : null]));
        ev.scenes = [...ev.scenes.filter((s) => s.name.toLowerCase() !== name.toLowerCase()), { id: rand(6, 'abcdefghijkmnpqrstuvwxyz23456789'), name, map }].slice(-20);
      } else if (b.remove) ev.scenes = ev.scenes.filter((s) => s.id !== b.remove);
      else if (b.apply) {
        const sc = ev.scenes.find((s) => s.id === b.apply); if (!sc) return json({ error: 'That scene is gone' }, 404);
        for (const d of ev.displays || []) { const f = sc.map[d.id]; if (f) ev.live.force[d.id] = { ...f, at: now }; else delete ev.live.force[d.id]; }
        ev.live.scene = sc.id;
      } else return json({ error: 'Unknown change' }, 400);
    } else if (b.op === 'take') { // take over every screen: an ace, an announcement, a sponsor moment, or clear back to the playlists
      if (b.kind === 'clear') { ev.live = { force: {}, take: null }; }
      else if (b.kind === 'replay') {
        const r = (ev.replays || []).find((x) => x.id === b.replay); if (!r) return json({ error: 'That replay is gone' }, 404);
        ev.live.take = { kind: 'replay', replay: r.id, text: r.label, at: now, secs: replaySecs(r, b.secs) };
      } else if (['ace', 'msg', 'sponsor'].includes(b.kind)) ev.live.take = { kind: b.kind, text: clip(b.text, 140), sponsor: clip(b.sponsor, 12), at: now, secs: num(b.secs, 5, 120, 25) };
      else return json({ error: 'Unknown take-over' }, 400);
    } else if (b.op === 'replay') { // par 3 replays: a clip link (.mp4 or .m3u8), or a mark on the live camera to play back
      if (b.remove) ev.replays = (ev.replays || []).filter((r) => r.id !== b.remove);
      else {
        const hole = num(b.hole, 1, 18, 0);
        const h = ev.course.holes[hole - 1]; if (!h) return json({ error: 'Pick a hole' }, 400);
        const url = /^https:\/\//.test(b.url || '') ? clip(b.url, 500) : '';
        if (!url && !ev.cams[hole]) return json({ error: `Hole ${hole} has no camera. Paste a clip link instead.` }, 400);
        if (!url && !/\.m3u8(\?|$)/.test(ev.cams[hole])) return json({ error: `Hole ${hole}’s camera can’t be replayed from the live feed (it isn’t an HLS .m3u8 link). Paste a clip link instead.` }, 400);
        const r = { id: rand(6, 'abcdefghijkmnpqrstuvwxyz23456789'), hole, label: clip(b.label, 80), url, at: now, back: url ? 0 : num(b.back, 5, 120, REPLAY_BACK), by: clip(by, 40) };
        ev.replays = [r, ...(ev.replays || [])].slice(0, 60);
        if (b.screens) ev.live.take = { kind: 'replay', replay: r.id, text: r.label, at: now, secs: num(b.secs, 8, 120, url ? 30 : r.back + 5) };
      }
    } else if (b.op === 'tracer') { // the ball tracer's switches, and a tee camera's set-up ({ hole, cal }, cal null takes it off)
      const t = ev.tracer = { ...TRACER_DEFAULT, ...(ev.tracer || {}) }; t.holes = { ...(t.holes || {}) };
      for (const k of ['on', 'dist', 'auto', 'phones']) if (b[k] !== undefined) t[k] = !!b[k];
      if (b.hole !== undefined) {
        const n = num(b.hole, 0, 18, -1); if (n < 1 || !ev.course.holes[n - 1]) return json({ error: 'Pick a hole' }, 400);
        if (b.cal === null) delete t.holes[n];
        else { const c = cleanCal(b.cal); if (!c) return json({ error: 'Tap the ball on the tee, then a spot further down the fairway, and say how far it is.' }, 400); t.holes[n] = c; }
      }
    } else if (b.op === 'trace') { // the ball's line on a replay, from the switcher (found in the video, or drawn); { fail } when it wasn't found
      const r = (ev.replays || []).find((x) => x.id === b.replay); if (!r) return json({ error: 'That replay is gone' }, 404);
      if (r.trace && !b.redo) return json({ ok: true, trace: r.trace, already: true }); // another switcher got there first
      if (b.fail) { if (!r.trace) r.traceFail = true; }
      else {
        const tr = cleanTrace(b.trace, r, by); if (!tr) return json({ error: 'That line doesn’t look right. Draw it again.' }, 400);
        r.trace = tr; delete r.traceFail;
        // straight onto the screens after a fresh shot, when the switcher says so
        const t = { ...TRACER_DEFAULT, ...(ev.tracer || {}) };
        if (t.on && t.auto && !b.redo && !b.quiet && tr.at && now - tr.at < 120000) ev.live.take = { kind: 'replay', replay: r.id, text: r.label, at: now, secs: replaySecs(r) };
      }
    } else if (b.op === 'map') { // hole GPS: the whole course map, from the map page (desk link or a pro walking the course)
      ev.map = { ...keepGreens(cleanMap(b.map), ev.map), at: now, by: clip(by, 40) };
      ev.grTries = 0; ev.grTry = 0; // a new map: its greens can be looked for again
      this.clubKeeps(); // the club keeps it, so its next tournament starts mapped
    } else if (b.op === 'pinsheet') { // where the pins are today: one hole { hole, pin } (or spot; null takes it off), or every hole { all: { '<n>': pin } }
      const sheet = {};
      if (b.all && typeof b.all === 'object') {
        for (const [k, p] of Object.entries(b.all)) { const n = Number(k), c = cleanPin(p); if (Number.isInteger(n) && n >= 1 && n <= 18 && c) sheet[n] = c; }
      } else {
        const n = num(b.hole, 0, 18, 0); if (n < 1) return json({ error: 'Pick a hole' }, 400);
        Object.assign(sheet, ev.pinsheet || {});
        const c = cleanPin(b.spot !== undefined ? b.spot : b.pin);
        if (c) sheet[n] = c; else delete sheet[n];
      }
      ev.pinsheet = sheet;
    } else if (b.op === 'tvset') {
      // one TV, saved at once (the Managers' TV page has no Save): { display: { id, name, where, group, playlist } } changes
      // it, or adds it when it's new (a TV that shows its link, not a club TV: those join through the club's TV list,
      // tv.js, which also names them). { remove: id } takes a link TV off (a club TV is removed from the club's TVs)
      ev.displays = ev.displays || [];
      if (b.remove !== undefined) {
        const d = ev.displays.find((x) => x.id === b.remove);
        if (d && d.tv) return json({ error: 'This is one of the club’s TVs. Remove it from the club’s TVs.' }, 409);
        if (d) { ev.displays = ev.displays.filter((x) => x.id !== b.remove); delete ev.live.force[b.remove]; }
      } else {
        if (!b.display || typeof b.display !== 'object') return json({ error: 'Which TV?' }, 400);
        const d = cleanDisplay({ ...b.display, tv: false }), i = ev.displays.findIndex((x) => x.id === d.id);
        if (i >= 0) {
          const was = ev.displays[i];
          // a club TV keeps the name and place the club gave it (renaming one is done for every tournament, in tv.js)
          ev.displays[i] = was.tv ? { ...d, name: was.name, where: was.where || '', tv: true } : d;
        } else {
          if (!/^[a-z0-9]{3,12}$/.test(b.display.id || '')) return json({ error: 'Which TV?' }, 400);
          if (ev.displays.length >= 20) return json({ error: 'This tournament already has 20 screens.' }, 409);
          ev.displays.push(d);
        }
      }
      ev.v = (ev.v || 0) + 1;
    } else if (b.op === 'lock') {
      ev.locked = !!b.locked;
      if (ev.locked) await this.wipeSpots(); // results are final: group spots are wiped
    }
    else if (b.op === 'fund') ev.fund.raised = num(b.raised, 0, 1e9, ev.fund.raised);
    else return json({ error: 'Unknown change' }, 400);
    await this.ctx.storage.put('event', ev);
    await this.broadcast();
    return json({ ok: true });
  }

  // where each group is on the course: scorecards with GPS on send their spot. The desk, pros and Admin see every
  // group; golfers see the others' recent spots (golferGroups) unless a group hides.
  async spots() {
    // one load even when several phones report at once. Each group is its own key, written every time:
    // the object can be put to sleep between reports, so nothing is kept only in memory
    if (!this.wh) this.wh = this.whLoad || (this.whLoad = this.ctx.storage.list({ prefix: 'w:' }).then((m) => (this.wh = Object.fromEntries([...m].map(([k, v]) => [k.slice(2), v])))));
    return this.wh;
  }
  async wipeSpots() {
    const keys = [...(await this.ctx.storage.list({ prefix: 'w:' })).keys()];
    if (keys.length) await this.ctx.storage.delete(keys);
    this.wh = {}; this.whLoad = null;
  }
  // a scorecard sends its group's spot (at) and/or asks where the other groups are. Golfers see the other groups'
  // names, holes and spots (never their codes), only while the tournament is on, and only spots from the last
  // 15 minutes. A group can hide from the other golfers (hide: true); the desk and pros still see it for pace of play.
  async where(b) {
    const ev = this.ev, team = ev.teams.find((t) => t.id === b.team);
    if (!team || team.code !== String(b.code || '').toUpperCase()) return json({ error: 'Not your scorecard' }, 403);
    const at = b.at == null ? null : Array.isArray(b.at) && b.at.length === 2 ? b.at.map(Number) : [NaN];
    if (at && (!at.every(Number.isFinite) || Math.abs(at[0]) > 90 || Math.abs(at[1]) > 180)) return json({ error: 'Bad spot' }, 400);
    if (!trackingOn(ev)) return json({ error: 'Group tracking is only on during the tournament.', off: true, date: ev.date, locked: !!ev.locked, groups: [] }, 409);
    const wh = await this.spots(), now = Date.now(), was = wh[team.id];
    const hide = b.hide === undefined ? !!was?.hide : !!b.hide;
    // since: when the group got to this hole (how long it's been on it, for pace of play)
    if (at) { const hole = num(b.hole, 0, 18, 0); wh[team.id] = { at: at.map((x) => Math.round(x * 1e6) / 1e6), acc: num(b.acc, 0, 9999, 0), hole, t: now, since: was && was.hole === hole && was.since ? was.since : now, ...(hide ? { hide: true } : {}) }; }
    else if (was && hide !== !!was.hide) { wh[team.id] = { ...was }; if (hide) wh[team.id].hide = true; else delete wh[team.id].hide; }
    if (wh[team.id] !== was) await this.ctx.storage.put(`w:${team.id}`, wh[team.id]);
    if (at && wh[team.id].hole && (!was || was.hole !== wh[team.id].hole)) { // a new hole: the hole clock (and the round's start) for pace of play
      const pc = await this.paceData(), p = pc[team.id] = pc[team.id] || { d: {} }, hole = wh[team.id].hole;
      p.g = { h: hole, at: now };
      if (!p.s && hole === paceOrder(ev, team)[0]) p.s = now;
      await this.ctx.storage.put('pace', pc);
      await this.broadcast();
    }
    let sent;
    if (b.note != null) { // a ready-made note to another group (GOLFER_NOTES)
      const k = Number(b.note), text = GOLFER_NOTES[k], to = String(b.to || '');
      if (ev.notesOff || ev.junior) return json({ error: 'The tournament desk has turned off notes between groups.' }, 403);
      if (!Number.isInteger(k) || !text || to === team.id) return json({ error: 'Pick a note to send.' }, 400);
      const target = ev.teams.find((t) => t.id === to);
      if (!target && !(ev.demo && /^sample\d+$/.test(to))) return json({ error: 'No such group' }, 404);
      const last = (ev.nudges || []).filter((n) => n.fromTeam === team.id).pop();
      if (last && now - last.at < GOLFER_NOTE_GAP) return json({ error: 'You just sent a note. Try again in a minute.' }, 429);
      if (target) {
        const from = team.name || team.players.map((p) => String(p.name || '').split(' ').slice(-1)[0]).join(' / ');
        ev.nudges = [...(ev.nudges || []), { team: target.id, text, at: now, from: clip(from, 60), fromTeam: team.id }].slice(-50);
        await this.ctx.storage.put('event', ev);
        await this.broadcast();
      }
      sent = true;
    }
    // a junior event: golfers only see their own group (the desk and pros still see every group for pace of play)
    const groups = golferGroups(ev, wh, team.id, now).filter((g) => !ev.junior || g.me);
    return json({ ok: true, now, on: true, hide, groups, notes: ev.notesOff || ev.junior ? [] : GOLFER_NOTES, ...(ev.junior ? { everyoneOff: true } : {}), ...(sent ? { sent } : {}) });
  }

  // a golfer's own long drive or closest to the pin, from the cart's scorecard on the contest hole. One entry a player
  // a contest: sending again replaces it until a pro has checked it. Whether it waits for a check: see cleanContest.
  async enter(b) {
    const ev = this.ev, team = ev.teams.find((t) => t.id === b.team), now = Date.now();
    if (!team || team.code !== String(b.code || '').toUpperCase()) return json({ error: 'Not your scorecard' }, 403);
    if (ev.locked) return json({ error: 'The results are final.' }, 423);
    const c = (ev.contests || []).find((x) => x.id === b.contest);
    if (!c) return json({ error: 'That contest isn’t in this tournament any more.' }, 404);
    if (!c.self) return json({ error: 'A marshal or the golf pro enters the results for this one.' }, 403);
    const p = team.players.find((x) => x.id === b.player);
    if (!p) return json({ error: 'Pick who hit it.' }, 400);
    // a GPS drive: yards from the hole's tee (on the course map) to where the phone is
    let gps = 0;
    const at = Array.isArray(b.at) && b.at.length === 2 ? b.at.map(Number) : null;
    if (c.kind === 'ld' && at && at.every(Number.isFinite) && Math.abs(at[0]) <= 90 && Math.abs(at[1]) <= 180) {
      const tee = holeMap(ev, c.hole)?.tee;
      if (tee) gps = Math.round(yds(tee, at));
    }
    const dist = Number(b.dist) > 0 ? Number(b.dist) : gps, [lo, hi] = contestRange(c);
    if (!(dist >= lo && dist <= hi)) return json({ error: c.kind === 'ld' ? 'A long drive has to be between 50 and 450 yards.' : 'Closest to the pin has to be under 200 feet.' }, 400);
    const me = { name: p.name, player: p.id }, was = c.entries.find((e) => samePlayer(e, me));
    if (was && was.okBy) return json({ error: `${p.name}’s ${c.kind === 'ld' ? 'drive' : 'shot'} has been checked. Ask the golf pro to change it.` }, 409);
    // too many tries from one cart: 12 in all per contest
    const tries = (ev.clog || []).filter((x) => x.id === c.id && x.team === team.id && x.did === 'golfer').length;
    if (tries >= 12) return json({ error: 'That’s a lot of changes. Ask the golf pro.' }, 429);
    const others = c.entries.filter((e) => e !== was);
    const e = cleanEntry({ name: p.name, player: p.id, team: team.id, dist, by: 'golfer', at: now, ...(gps ? { gps } : {}) });
    e.ok = !contestNeedsOk(c, others, e);
    c.entries = [...others, e];
    contestLog(ev, { by: p.name, team: team.id, id: c.id, name: p.name, did: 'golfer', dist: e.dist, ...(gps ? { gps } : {}) });
    await this.ctx.storage.put('event', ev);
    await this.broadcast();
    return json({ ok: true, entry: e });
  }

  // "Save your shot" from a golfer's scorecard on a camera hole: a replay of the club's camera from CLIP_BACK seconds
  // before they tapped (like a marshal's replay mark). Only the club's cameras: golfers never send video.
  // One per group per hole (tapping again moves it to now), and not when the desk turned it off or hid the camera.
  async clip(b) {
    const ev = this.ev, team = ev.teams.find((t) => t.id === b.team), now = Date.now();
    if (!team || team.code !== String(b.code || '').toUpperCase()) return json({ error: 'Not your scorecard' }, 403);
    const hole = num(b.hole, 0, 18, 0), url = (ev.cams || {})[hole];
    if (!hole || !url || (ev.camsOff || []).includes(hole)) return json({ error: 'There’s no camera on this hole.' }, 404);
    if (ev.clipsOff || ev.junior) return json({ error: 'Saving shots is off for this tournament.' }, 403);
    if ((ev.nocam || []).includes(team.id)) return json({ error: 'Your group asked to stay off camera, so saving shots is off. Ask the tournament desk to change it.' }, 403);
    if (!/\.m3u8(\?|$)/.test(url)) return json({ error: 'This hole’s camera can’t save shots.' }, 400);
    const was = (ev.replays || []).find((r) => r.team === team.id && r.hole === hole && r.by === 'golfer');
    if (was && now - was.at < 20000) return json({ ok: true, replay: was }); // a double tap
    const r = { id: rand(6, 'abcdefghijkmnpqrstuvwxyz23456789'), hole, label: `${clip(team.name || team.players.map((p) => p.name.trim().split(/\s+/).pop()).join(' / '), 50)} · ${ev.course.holes[hole - 1]?.par === 3 || (ev.contests || []).some((c) => c.hole === hole) ? 'tee shot' : 'shot'}`,
      url: '', at: now, back: CLIP_BACK, by: 'golfer', team: team.id };
    // golfers' clips don't push out the desk's and marshals' replays: at most 40 of them
    const rest = (ev.replays || []).filter((x) => x !== was);
    const mine = rest.filter((x) => x.by === 'golfer').slice(0, 39).map((x) => x.id);
    ev.replays = [r, ...rest.filter((x) => x.by !== 'golfer' || mine.includes(x.id))].slice(0, 100);
    await this.ctx.storage.put('event', ev);
    await this.broadcast();
    return json({ ok: true, replay: r });
  }

  // sponsor counts for the report: app views and taps, and seconds on the big screens
  async getStats() {
    if (!this.st) this.st = (await this.ctx.storage.get('stats')) || {};
    return this.st;
  }
  async hit(b, ip = '') {
    const ev = this.ev, st = await this.getStats(), ids = new Set(ev.sponsors.map((x) => x.id)), now = Date.now();
    // one phone or screen sends a batch every little while: more than 40 batches in 10 minutes from one network are left out,
    // so nobody can pump up a sponsor's numbers in the report
    this.hits = this.hits && this.hits.size < 5000 ? this.hits : new Map();
    const h = this.hits.get(ip); if (h && now - h.t < 600000) { if (++h.n > 40 * Math.max(1, ev.displays?.length || 1)) return json({ ok: true }); } else this.hits.set(ip, { t: now, n: 1 });
    let n = 0;
    for (const e of (Array.isArray(b.list) ? b.list : []).slice(0, 50)) {
      if (!ids.has(e.s) || !['view', 'tap', 'secs'].includes(e.k)) continue;
      const row = st[e.s] || (st[e.s] = { view: 0, tap: 0, secs: 0 });
      row[e.k] += e.k === 'secs' ? num(e.n, 0, 600, 0) : 1; n++;
    }
    if (n) await this.ctx.storage.put('stats', st);
    return json({ ok: true });
  }

  async webSocketMessage() {}
  async webSocketClose(ws) { try { ws.close(); } catch {} }
  async webSocketError() {}
}
