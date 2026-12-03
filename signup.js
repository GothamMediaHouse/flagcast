// Member sign-ups: members put themselves (and their team) down for a tournament from its sign-up page (/g/<id>/join),
// so the club doesn't have to type everyone in. They're in straight away until the field is full, then on a waiting
// list (someone dropping out moves the first who fits up). The club makes groups from them on Teams: teams that signed
// up together stay together, players on their own go with who they asked for and then into mixed-handicap groups,
// flights are worked out from handicaps, and each group gets a cart number (so the cart cards are ready to print).
//
//   ev.signup = { on, closes: 'YYYY-MM-DD' (last day, '' = until the tournament), max: players (0 = no limit),
//                 as: 'any'|'solo'|'team', size: players a group (2-4), ghin: ask for GHIN, guests: partners may be guests, note }
//   a sign-up (storage j:<id>) = { id, at, name, email, index, ghin, players: [{ name, index, guest, email }], with,
//                 status: 'in'|'wait'|'out', token (their change/cancel link), team (the team it went to), n (emails) }
// No Worker-only imports: test/signup.test.mjs runs it in Node.
import { cleanEmail } from './mail.js';

const clip = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const hi = (v) => { if (v === null || v === undefined || v === '') return null; const n = Number(String(v).replace(/^\+/, '-')); return Number.isFinite(n) && n >= -10 && n <= 54 ? Math.round(n * 10) / 10 : null; };
export const SIGNUP_MAX = 400; // sign-ups a tournament keeps (players on their own and teams)
export const SIGNUP_MAILS = 6; // emails to one sign-up in all

// the club's settings (Setup → Sign-ups); a Manager from before sign-ups doesn't send them, so the old ones stay
export function cleanSignupSettings(s, old) {
  if (s === undefined || s === null || typeof s !== 'object') return old || { on: false, closes: '', max: 0, as: 'any', size: 4, ghin: false, guests: true, note: '' };
  return {
    on: !!s.on, closes: /^\d{4}-\d{2}-\d{2}$/.test(s.closes || '') ? s.closes : '',
    max: Math.max(0, Math.min(800, Math.round(Number(s.max) || 0))),
    as: ['solo', 'team'].includes(s.as) ? s.as : 'any',
    size: Math.max(2, Math.min(4, Math.round(Number(s.size) || 4))),
    ghin: !!s.ghin, guests: s.guests !== false, note: clip(s.note, 200),
  };
}

// open now? → '' when it is, else why not (what the sign-up page says)
export function signupClosed(ev, today) {
  const s = ev.signup;
  if (!s || !s.on) return 'Sign-ups for this tournament are closed. Ask the club.';
  if (ev.junior) return 'Sign-ups for this event are through the club.';
  if (ev.locked) return 'This tournament has finished.';
  const last = s.closes || (ev.rounds || []).map((r) => r && r.date).filter(Boolean).sort()[0] || ev.date || '';
  if (last && today > last) return 'Sign-ups for this tournament have closed.';
  return '';
}

// what a member sends → a clean sign-up, or { error }
export function cleanEntry(b, s) {
  const name = clip(b.name, 50), email = cleanEmail(b.email);
  if (name.length < 2) return { error: 'Type your name.' };
  if (!email) return { error: 'Type your email address, so we can send you a copy.' };
  const index = hi(b.index);
  if (b.index !== undefined && b.index !== '' && b.index !== null && index === null) return { error: 'Your Handicap Index is a number like 12.4 (+2 for a plus handicap).' };
  const room = (s.size || 4) - 1;
  let players = s.as === 'solo' ? [] : (Array.isArray(b.players) ? b.players : []).slice(0, 3).map((p) => ({
    name: clip(p?.name, 50), index: hi(p?.index), guest: s.guests !== false && !!p?.guest, email: cleanEmail(p?.email),
  })).filter((p) => p.name.length >= 2);
  if (players.length > room) return { error: `A group is ${s.size} players, so you can add ${room} more.` };
  if (s.as === 'team' && !players.length) return { error: 'Add the players in your team.' };
  return { name, email, index, ghin: s.ghin ? String(b.ghin || '').replace(/\D/g, '').slice(0, 11) : '', players, with: players.length ? '' : clip(b.with, 80) };
}

export const headcount = (x) => 1 + (x.players || []).length;
// how many players are in, and on the waiting list
export function tally(list) {
  const t = { in: 0, wait: 0, teams: 0, solo: 0 };
  for (const x of list) {
    if (x.status === 'in') { t.in += headcount(x); if (x.players.length) t.teams++; else t.solo++; }
    else if (x.status === 'wait') t.wait += headcount(x);
  }
  return t;
}
// spots left (null = no limit)
export const spotsLeft = (s, list) => (s && s.max ? Math.max(0, s.max - tally(list).in) : null);

// who on the waiting list fits now (oldest first; a team only when all of it fits) → the ones moved up
export function promote(s, list) {
  if (!s) return [];
  let left = spotsLeft(s, list); const up = [];
  for (const x of [...list].filter((y) => y.status === 'wait').sort((a, b) => a.at - b.at)) {
    if (left !== null && headcount(x) > left) continue;
    x.status = 'in'; up.push(x); if (left !== null) left -= headcount(x);
  }
  return up;
}

// what the club's list shows (no change link)
export const forDesk = ({ token, ...x }) => x;
// what the member's own page shows
export const forMember = (x) => ({ id: x.id, name: x.name, email: x.email, index: x.index, ghin: x.ghin, players: x.players, with: x.with, status: x.status, at: x.at, team: x.team || '' });

const last = (n) => String(n || '').trim().split(/\s+/).pop();
const avg = (g) => { const v = g.map((p) => p.index).filter((x) => x !== null && x !== undefined); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 99; };
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
// "Kim" or "Kim Lee" in someone's request matches Kim Lee
const asked = (want, name) => { const w = norm(want), n = norm(name); if (!w || !n) return false; return w.split(/ and |,|&| \/ /).map((x) => x.trim()).some((x) => x && (x === n || n.split(' ').includes(x) || (x.includes(' ') && n.includes(x)))); };

/**
 * Groups from the sign-ups that are in and not on a team yet. size: players a group.
 * Teams that signed up together stay together; players on their own join who they asked to play with (when there's room),
 * then fill the open spots and new groups, mixing handicaps (low, high, then the middle).
 * → [{ name, from: [sign-up ids], players: [{ name, index, guest, email, ghin }] }]
 */
export function makeGroups(list, size = 4) {
  const todo = list.filter((x) => x.status === 'in' && !x.team).sort((a, b) => a.at - b.at);
  const groups = [], solos = [];
  for (const x of todo) {
    const me = { name: x.name, index: x.index, guest: false, email: x.email, ghin: x.ghin || '' };
    if (x.players.length) groups.push({ from: [x.id], players: [me, ...x.players.map((p) => ({ ...p, ghin: '' }))], lead: x.name });
    else solos.push({ x, p: me });
  }
  // requests first: a player who asked for someone goes in their group when there's room, or two who asked start one
  const placed = new Set();
  for (const s of solos) {
    if (!s.x.with || placed.has(s)) continue;
    const g = groups.find((g) => g.players.length < size && g.players.some((p) => asked(s.x.with, p.name)));
    if (g) { g.players.push(s.p); g.from.push(s.x.id); placed.add(s); continue; }
    const mate = solos.find((o) => o !== s && !placed.has(o) && (asked(s.x.with, o.p.name) || asked(o.x.with, s.p.name)));
    if (mate) { groups.push({ from: [s.x.id, mate.x.id], players: [s.p, mate.p], lead: '' }); placed.add(s); placed.add(mate); }
  }
  // the rest, best handicaps first, dealt low-high so each group has a mix
  const rest = solos.filter((s) => !placed.has(s)).sort((a, b) => (a.p.index ?? 99) - (b.p.index ?? 99));
  const open = groups.filter((g) => g.players.length < size);
  const room = open.reduce((a, g) => a + size - g.players.length, 0);
  const fresh = Math.ceil(Math.max(0, rest.length - room) / size);
  for (let i = 0; i < fresh; i++) { const g = { from: [], players: [], lead: '' }; groups.push(g); open.push(g); }
  // deal from both ends: the open group with the most room (then the best average) takes the lowest, the next the highest…
  let lo = 0, hiI = rest.length - 1, flip = false;
  while (lo <= hiI) {
    const g = open.filter((o) => o.players.length < size).sort((a, b) => (a.players.length - b.players.length) || (flip ? avg(b.players) - avg(a.players) : avg(a.players) - avg(b.players)))[0];
    if (!g) break;
    const s = flip ? rest[hiI--] : rest[lo++];
    g.players.push(s.p); g.from.push(s.x.id); flip = !flip;
  }
  return groups.filter((g) => g.players.length).map((g) => ({
    name: clip(g.lead ? last(g.lead) : g.players.slice(0, 2).map((p) => last(p.name)).join(' / '), 60), from: g.from, players: g.players.map((p) => ({ ...p })),
  }));
}

// flights from handicaps: the field split evenly, lowest average Handicap Index in the first flight. Only teams with no
// flight get one, but every team counts towards where the lines fall. teams: [{ id, flight, players: [{ index, hcp }] }]
export function flightsFor(teams, flights) {
  const out = new Map();
  if (!flights || flights.length < 2) return out;
  const score = (t) => { const v = (t.players || []).map((p) => (p.index ?? p.hcp ?? null)).filter((x) => x !== null && x !== undefined); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 99; };
  const order = [...teams].sort((a, b) => score(a) - score(b));
  order.forEach((t, i) => { if (!t.flight) out.set(t.id, flights[Math.min(flights.length - 1, Math.floor(i * flights.length / order.length))]); });
  return out;
}

// the next cart numbers after the ones in use (numbers only; "12A" and names are left alone)
export function nextCarts(teams, n) {
  let top = Math.max(0, ...teams.map((t) => (/^\d+$/.test(t.cart || '') ? Number(t.cart) : 0)));
  const used = new Set(teams.map((t) => t.cart));
  const out = [];
  while (out.length < n) { top++; if (!used.has(String(top))) out.push(String(top)); }
  return out;
}
