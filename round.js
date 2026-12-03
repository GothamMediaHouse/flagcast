// Casual rounds: anyone with the player app (iPhone, Android or flagcast.app/golf/app) starts a round for their own
// group on any course. No club, no sign-in and no tournament credit: one group of up to 4 on one cart code, stroke play
// (net or gross) on the leaderboard, and the usual GPS, scorecard and side games (points only). The Flagcast logo shows,
// since there's no club. The daily tidy wipes a casual round CASUAL_DAYS after its day (privacy.js).
//   POST /golf/api/round { course, nine: '' | 'front' | 'back', show: 'net' | 'gross', players: [{ name, index }] }
//     course: { id, tee, city?, state? }  a course from GET /golf/api/courses (tee = its place in that course's tees)
//          or { name, pars: [18 numbers], at?: [lat, lng] } a course typed in (no lookup). at: where the phone was, so
//             the hole map can come from a club's map or OpenStreetMap
// The hole map (for GPS): the course list's, else a Flagcast club's map of the same course (checked by a person), else
// OpenStreetMap's. A round that starts with none keeps trying in the background (golf.js casualMap).
//     → { id, key, code, team, name, note }   key: this phone's desk key for the round (kept on the phone)
import { clubCourse } from './clubcourse.js';

export const ROUND_LIMIT = { hour: 6, day: 20 }; // new rounds from one network
export const ROUND_PLAYERS = 4;
// stroke index for a typed-in course (the usual order: the hardest holes spread over both nines)
const HCP = [7, 3, 11, 15, 1, 9, 17, 5, 13, 8, 16, 2, 4, 12, 10, 18, 6, 14];
const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// what the phone sent, checked → { players, nine, show, course } or { error }
export function cleanRound(b) {
  b = b && typeof b === 'object' ? b : {};
  const players = (Array.isArray(b.players) ? b.players : []).map((p) => {
    const name = clip(p?.name, 40);
    const x = p?.index === '' || p?.index === null || p?.index === undefined ? null : Number(p.index);
    const index = Number.isFinite(x) && x >= -10 && x <= 54 ? Math.round(x * 10) / 10 : null;
    return { name, index };
  }).filter((p) => p.name);
  if (!players.length) return { error: 'Add at least one player.' };
  if (players.length > ROUND_PLAYERS) return { error: `A round is for one group of up to ${ROUND_PLAYERS}.` };
  const nine = ['front', 'back'].includes(b.nine) ? b.nine : '';
  const show = b.show === 'gross' ? 'gross' : 'net';
  const c = b.course && typeof b.course === 'object' ? b.course : {};
  let course;
  if (c.id !== undefined && c.id !== null && c.id !== '') {
    const id = String(c.id);
    if (!/^(fc-[a-z0-9-]{1,40}|[A-Za-z0-9_-]{1,32})$/.test(id)) return { error: 'Pick the course from the list.' };
    course = { id, tee: Number.isInteger(c.tee) && c.tee >= 0 && c.tee < 40 ? c.tee : null, city: clip(c.city, 60), state: clip(c.state, 30) };
  } else {
    const name = clip(c.name, 80);
    if (!name) return { error: 'Find your course, or type its name.' };
    const pars = Array.isArray(c.pars) ? c.pars.slice(0, 18).map(Number) : [];
    if (pars.length && (pars.length !== 18 || pars.some((p) => !Number.isInteger(p) || p < 3 || p > 6))) return { error: 'Each hole’s par is 3, 4, 5 or 6.' };
    const par = pars.length ? pars : [4, 5, 4, 3, 4, 4, 3, 5, 4, 4, 3, 4, 5, 4, 4, 3, 4, 5];
    const at = Array.isArray(c.at) && c.at.length === 2 && c.at.every((x) => Number.isFinite(Number(x))) && Math.abs(c.at[0]) <= 90 && Math.abs(c.at[1]) <= 180 && (c.at[0] || c.at[1])
      ? { lat: Math.round(Number(c.at[0]) * 1e6) / 1e6, lng: Math.round(Number(c.at[1]) * 1e6) / 1e6 } : null;
    course = { card: { name, at, holes: par.map((p, i) => ({ n: i + 1, par: p, yds: 0, hcp: HCP[i] })), tees: [] } };
  }
  return { players, nine, show, course };
}

export async function newRound(request, env, find = clubCourse) {
  if (request.method !== 'POST') return json({ error: 'Use POST' }, 405);
  const { clubs, allowed } = await import('./clubs.js'); // (loaded here so the tests can check cleanRound in Node)
  let b; try { b = await request.json(); } catch { return json({ error: 'Bad request' }, 400); }
  const r = cleanRound(b);
  if (r.error) return json({ error: r.error }, 400);
  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (ip && !((await allowed(env, `round-h:${ip}`, ROUND_LIMIT.hour, 60)) && (await allowed(env, `round-d:${ip}`, ROUND_LIMIT.day, 1440)))) {
    return json({ error: 'That’s a lot of new rounds from this network. Try again later, or carry on with the one you started.' }, 429);
  }
  let card, map = null, note = '', lib = null, from = '';
  if (r.course.card) card = r.course.card;
  else {
    try { const got = await find(env, { id: r.course.id, tee: r.course.tee }); card = got.card; map = got.map; note = got.note; from = got.from || ''; }
    catch (e) { return json({ error: `${e.message || 'The course lookup didn’t work.'} You can type the course in instead.`, typeIn: true }, 502); }
    // a course from the lookup goes in the Flagcast course list (scorecard only), so the next round there needs no lookup
    if (!r.course.id.startsWith('fc-')) lib = { city: r.course.city, state: r.course.state };
    if (card.nine && !r.nine) r.nine = 'front'; // a 9-hole course: its card fills holes 1–9
  }
  const res = await clubs(new Request(request.url, { method: 'POST', body: JSON.stringify({ card, map, from, lib, players: r.players, nine: r.nine, show: r.show }) }), env, 'round');
  const j = await res.json().catch(() => ({}));
  return json(res.ok ? { ...j, note } : j, res.status);
}
