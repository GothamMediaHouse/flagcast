// Casual rounds (round.js): anyone starts a round for their own group in the player app, no club or sign-in.
//   npx wrangler dev        then   node test/casualround.test.mjs http://127.0.0.1:8787
import assert from 'node:assert/strict';
import { cleanRound } from '../round.js';
import { tidyPlan, CASUAL_DAYS, DAY } from '../privacy.js';

const [BASE] = process.argv.slice(2);
if (!BASE) { console.log('usage: node test/casualround.test.mjs <local server>'); process.exit(1); }
let n = 0; const ok = (name) => console.log(`ok ${++n} - ${name}`);
const post = async (path, body, ip) => { const r = await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(ip ? { 'CF-Connecting-IP': ip } : {}) }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const state = async (id) => (await fetch(`${BASE}/golf/api/${id}/state`)).json();

// checking what the phone sends
assert.match(cleanRound({ players: [], course: { name: 'X' } }).error, /at least one player/);
assert.match(cleanRound({ players: [1, 2, 3, 4, 5].map((i) => ({ name: `P${i}` })), course: { name: 'X' } }).error, /up to 4/);
assert.match(cleanRound({ players: [{ name: 'Matt' }], course: {} }).error, /Find your course/);
assert.match(cleanRound({ players: [{ name: 'Matt' }], course: { name: 'X', pars: [4, 4] } }).error, /par is 3, 4, 5 or 6/);
let c = cleanRound({ players: [{ name: ' Matt ', index: '12.34' }, { name: '' }, { name: 'Dave', index: 99 }], course: { name: 'Home course' }, nine: 'back', show: 'gross' });
assert.deepEqual(c.players, [{ name: 'Matt', index: 12.3 }, { name: 'Dave', index: null }]);
assert.equal(c.nine, 'back'); assert.equal(c.show, 'gross'); assert.equal(c.course.card.holes.length, 18); assert.equal(c.course.card.holes.reduce((a, h) => a + h.par, 0), 72);
ok('the round the phone sends is checked and tidied');

// the 30-day tidy
const ev = { casual: true, date: '2026-01-01', created: 0 };
const day = Date.UTC(2026, 0, 1);
assert.equal(tidyPlan(ev, day + (CASUAL_DAYS - 1) * DAY).expired, false);
assert.equal(tidyPlan(ev, day + (CASUAL_DAYS + 1) * DAY).expired, true);
assert.equal(tidyPlan({ ...ev, casual: false }, day + (CASUAL_DAYS + 1) * DAY).expired, false);
ok(`a casual round is wiped ${CASUAL_DAYS} days after it (tournaments stay 2 years)`);

// a course typed in: no lookup, no map
const pars = [4, 4, 3, 5, 4, 4, 3, 4, 5, 4, 4, 3, 5, 4, 4, 3, 4, 5];
let r = await post('/golf/api/round', { course: { name: 'Muni Links', pars }, show: 'net', players: [{ name: 'Matt', index: 12.4 }, { name: 'Dave' }, { name: 'Chris', index: -1.2 }] }, '10.0.0.1');
assert.equal(r.status, 200, JSON.stringify(r.j));
assert.match(r.j.id, /^[a-z0-9]{8}$/); assert.match(r.j.code, /^[A-HJ-NP-Z2-9]{6}$/); assert.ok(r.j.key && r.j.team); assert.equal(r.j.name, 'Muni Links');
let s = await state(r.j.id);
assert.equal(s.name, 'Muni Links'); assert.equal(s.club, ''); assert.equal(s.format.type, 'stroke'); assert.equal(s.format.show, 'net');
assert.equal(s.teams.length, 1); assert.deepEqual(s.teams[0].players.map((p) => [p.name, p.hcp]), [['Matt', 12], ['Dave', 0], ['Chris', -1]]);
assert.deepEqual(s.course.holes.map((h) => h.par), pars); assert.equal(s.casual, true);
assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(s.date)); assert.ok(!s.key, 'the desk key stays secret');
ok('a typed-in course makes a round: one group, stroke play, today, no club');

const cart = await post(`/golf/api/${r.j.id}/cart`, { code: r.j.code });
assert.deepEqual(cart.j.teams, [r.j.team]);
const p0 = s.teams[0].players[0].id;
r = await post(`/golf/api/${r.j.id}/score`, { code: r.j.code, team: r.j.team, list: [{ p: p0, h: 1, v: 5, at: Date.now() }] });
assert.equal(r.status, 200); ok('the round’s code opens its scorecard and scores');

// a course from the Flagcast course list: its tees (handicaps from rating and slope) and its hole map
r = await post('/golf/api/round', { course: { id: 'fc-the-preserve-at-ironhorse', tee: 0 }, nine: 'back', players: [{ name: 'Matt', index: 10 }] }, '10.0.0.2');
assert.equal(r.status, 200, JSON.stringify(r.j));
s = await state(r.j.id);
assert.equal(s.name, 'The Preserve at Ironhorse'); assert.equal(s.format.nine, 'back'); assert.equal(s.teams[0].start, 10);
assert.ok(s.course.tees.length >= 1); assert.equal(s.teams[0].players[0].tee, s.course.tees[0].id); assert.ok(Number.isInteger(s.teams[0].players[0].hcp));
assert.ok(s.course.at); assert.ok(r.j.note, 'says what it found (the hole map comes from OpenStreetMap when it answers)');
ok('a course from the list brings its tees, handicaps and where it is; back nine starts on 10');

r = await post('/golf/api/round', { course: { id: 'not a course!' }, players: [{ name: 'Matt' }] }, '10.0.0.3');
assert.equal(r.status, 400); ok('a bad course id is turned away');

// GPS: a club's own hole map of the same course is used (it was checked by a person)
const t0 = Date.now(), cname = `Map Test Links ${t0}`;
const cl = await post('/golf/api/club/admin', { pass: '', op: 'create', name: `Map club ${t0}`, credits: -1 }, '10.0.0.4');
assert.equal(cl.status, 200, JSON.stringify(cl.j));
const clubId = cl.j.club?.id || cl.j.id || (cl.j.clubs || []).find((x) => x.name === `Map club ${t0}`)?.id;
assert.ok(clubId, 'club made: ' + JSON.stringify(cl.j).slice(0, 200));
const tn = await post('/golf/api/new', { pass: 'x', name: 'Club day', club: clubId }, '10.0.0.4');
assert.equal(tn.status, 200, JSON.stringify(tn.j));
const cur = (await post(`/golf/api/${tn.j.id}/desk`, { key: tn.j.key, op: 'get' })).j;
assert.equal((await post(`/golf/api/${tn.j.id}/desk`, { key: tn.j.key, op: 'save', setup: { ...cur, course: { ...cur.course, name: cname, at: { lat: 40.5, lng: -73.5 } } } })).status, 200);
const holes = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [i + 1, { tee: [40.5 + i * 1e-3, -73.5], m: [40.5 + i * 1e-3, -73.497] }]));
assert.equal((await post(`/golf/api/${tn.j.id}/desk`, { key: tn.j.key, op: 'map', map: { holes } })).status, 200);
await new Promise((ok) => setTimeout(ok, 500)); // the club keeps it in the background
r = await post('/golf/api/round', { course: { name: cname, at: [40.5005, -73.5005] }, players: [{ name: 'Matt' }] }, '10.0.0.5');
assert.equal(r.status, 200, JSON.stringify(r.j));
s = await state(r.j.id);
assert.equal(Object.keys(s.map?.holes || {}).length, 18, 'the club’s map'); assert.deepEqual(s.course.at, { lat: 40.5005, lng: -73.5005 });
r = await post('/golf/api/round', { course: { name: cname }, players: [{ name: 'Matt' }] }, '10.0.0.5');
s = await state(r.j.id); assert.equal(Object.keys(s.map?.holes || {}).length, 18);
ok('a club’s hole map of the same course (nearby, or by name) gives the round its GPS');
r = await post('/golf/api/round', { course: { name: `Nowhere ${t0}` }, players: [{ name: 'Matt' }] }, '10.0.0.5');
s = await state(r.j.id); assert.ok(!s.map || !Object.keys(s.map.holes || {}).length); assert.equal(s.course.at, null);
ok('no map anywhere: the round still starts');
const later = `Later Links ${t0}`;
r = await post('/golf/api/round', { course: { name: later }, players: [{ name: 'Matt' }] }, '10.0.0.6');
const lateId = r.j.id;
// the club maps that course after the round started (its Setup now has that course name)
const cur2 = (await post(`/golf/api/${tn.j.id}/desk`, { key: tn.j.key, op: 'get' })).j;
assert.equal((await post(`/golf/api/${tn.j.id}/desk`, { key: tn.j.key, op: 'save', setup: { ...cur2, course: { ...cur2.course, name: later } } })).status, 200);
await new Promise((ok) => setTimeout(ok, 500));
await state(lateId); await new Promise((ok) => setTimeout(ok, 800));
s = await state(lateId); assert.equal(Object.keys(s.map?.holes || {}).length, 18, 'filled in the background');
ok('a round that started with no map gets one in the background when a phone opens it');

// too many from one network
const ip = '10.0.0.9'; let last;
for (let i = 0; i < 7; i++) last = await post('/golf/api/round', { course: { name: `Course ${i}` }, players: [{ name: 'Matt' }] }, ip);
assert.equal(last.status, 429); assert.match(last.j.error, /a lot of new rounds/);
ok('one network can start 6 rounds an hour');
console.log(`\n${n} passed`);
