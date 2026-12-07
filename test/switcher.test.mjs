// The switcher (public/golf/switcher): Flagcast staff and camera crew cut cameras and turn graphics on for the TVs that
// follow it and the stream at home. Only through the club directory (signed in, Can go live or staff); a desk link can't.
//   node test/switcher.test.mjs [http://127.0.0.1:8787]   (npm test runs it against a local server)
import assert from 'node:assert/strict';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const post = async (path, body) => { const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const club = (op, b) => post(`/golf/api/club/${op}`, b);
const admin = async (op, b = {}) => { const r = await club('admin', { pass: 'local', op, ...b }); assert.equal(r.status, 200, JSON.stringify(r.j)); return r.j; };
const signIn = async (email) => { const s = await club('start', { email }); const v = await club('verify', { email, code: s.j.devCode }); assert.ok(v.j.token, JSON.stringify(v.j)); return v.j.token; };
const state = async (id) => (await fetch(`${BASE}/golf/api/${id}/state`)).json();
let n = 0; const ok = (name) => console.log(`ok ${++n} - ${name}`);

const t = Date.now(), crew = `crew-${t}@example.com`;
const A = (await admin('create', { name: `Switch Club ${t}`, email: `sa-${t}@example.com`, credits: -1 })).made.club;
const B = (await admin('create', { name: `Other Switch ${t}`, email: `sb-${t}@example.com`, credits: -1 })).made.club;
const ev = (await admin('event', { club: A, name: 'Member-Guest' })).made, other = (await admin('event', { club: B, name: 'Club Champs' })).made;
// two club TVs on the tournament
const setup = (await post(`/golf/api/${ev.id}/desk`, { key: ev.key, op: 'get' })).j;
assert.equal((await post(`/golf/api/${ev.id}/desk`, { key: ev.key, op: 'save', setup: { ...setup, displays: [{ id: 'bar', name: 'Clubhouse bar', playlist: [] }, { id: 'patio', name: 'Patio', playlist: [] }] } })).status, 200);
const tok = await signIn(crew);

assert.equal((await club('switchers', { token: tok })).status, 403);
assert.equal((await club('switch', { token: tok, id: ev.id, op: 'program', src: { k: 'cam', hole: 3 } })).status, 403);
assert.equal((await club('switchers', {})).status, 401);
ok('someone signed in who isn’t staff or camera crew can’t switch');

await admin('golive-set', { email: crew, where: 'club', club: A, name: 'Sam' });
let r = await club('switchers', { token: tok });
assert.equal(r.status, 200); assert.deepEqual(r.j.events.map((e) => e.id), [ev.id]); assert.equal(r.j.events[0].key, undefined, 'no desk key'); assert.equal(r.j.staff, false);
ok('camera crew see their club’s tournaments, without the desk key');

r = await club('switch', { token: tok, id: ev.id, op: 'program', pv: { k: 'cam', hole: 7 } });
assert.equal(r.status, 200, JSON.stringify(r.j)); assert.deepEqual(r.j.program.pv, { k: 'cam', hole: 7 }); assert.equal(r.j.program.src, null);
r = await club('switch', { token: tok, id: ev.id, op: 'program', src: { k: 'cam', hole: 3 }, pv: { k: 'lb' }, mix: 0 });
assert.deepEqual(r.j.program.src, { k: 'cam', hole: 3 }); assert.deepEqual(r.j.program.pv, { k: 'lb' }); assert.equal(r.j.program.mix, 0); assert.equal(r.j.program.by, 'Sam');
assert.ok(r.j.program.cut > 0);
let s = await state(ev.id); assert.deepEqual(s.live.program.src, { k: 'cam', hole: 3 }); assert.deepEqual(s.live.program.gfx.bug, true);
assert.equal((await club('switch', { token: tok, id: ev.id, op: 'program', src: { k: 'cam', hole: 40 } })).status, 400);
assert.equal((await club('switch', { token: tok, id: ev.id, op: 'program', src: { k: 'fund' } })).status, 400);
ok('preview, then a cut to hole 3 on air (by Sam); a hole that isn’t there or a page it can’t air is refused');

r = await club('switch', { token: tok, id: ev.id, op: 'program', follow: ['bar', 'nope', 'bar'], home: true, mix: 250,
  gfx: { clock: false, tick: true, ctp: 3, l3: { name: 'Jamie Fox', sub: 'Group 4 · −3', res: '2', rl: 'Birdie', team: 'x', junk: 1 } } });
const p = r.j.program;
assert.deepEqual(p.follow, ['bar']); assert.equal(p.home, true); assert.equal(p.mix, 500, 'only cut, ½ s or 1 s');
assert.equal(p.gfx.clock, false); assert.equal(p.gfx.tick, true); assert.equal(p.gfx.ctp, 3); assert.equal(p.gfx.bug, true);
assert.equal(p.gfx.l3.name, 'Jamie Fox'); assert.equal(p.gfx.l3.rl, 'Birdie'); assert.equal(p.gfx.l3.junk, undefined);
r = await club('switch', { token: tok, id: ev.id, op: 'program', gfx: { l3: null } }); assert.equal(r.j.program.gfx.l3, null); assert.equal(r.j.program.gfx.tick, true);
ok('the TVs that follow (only real ones), the stream at home, and graphics on and off');

r = await club('switch', { token: tok, id: ev.id, op: 'take', kind: 'msg', text: 'Lunch on the patio' });
assert.equal(r.status, 200, JSON.stringify(r.j)); s = await state(ev.id); assert.equal(s.live.take.kind, 'msg'); assert.ok(s.live.program, 'the program stays');
assert.equal((await club('switch', { token: tok, id: ev.id, op: 'lock' })).status, 400, 'nothing else from the desk');
assert.equal((await club('switch', { token: tok, id: other.id, op: 'program', src: { k: 'lb' } })).status, 403, 'not another club’s');
ok('a take-over goes through; other desk changes and other clubs’ tournaments don’t');

assert.notEqual((await post(`/golf/api/${ev.id}/switch`, { key: ev.key, op: 'program', src: { k: 'lb' } })).status, 200, 'not routed from the web');
r = await post(`/golf/api/${ev.id}/desk`, { key: ev.key, op: 'program', src: { k: 'lb' } });
s = await state(ev.id); assert.deepEqual(s.live.program.src, { k: 'cam', hole: 3 }, 'a desk link can’t run the switcher');
ok('a desk link can’t reach the switcher');

r = await club('switch', { token: tok, id: ev.id, op: 'program', off: true }); assert.equal(r.j.program, null);
s = await state(ev.id); assert.equal(s.live.program, null);
ok('Back to the playlists ends the program');

// a club TV paired at another of the club's tournaments isn't one of this one's screens until the switcher opens it
const club2 = (await admin('create', { name: `TV Club ${t}`, email: `tc-${t}@example.com`, credits: -1 })).made.club;
const ev2 = (await admin('event', { club: club2, name: 'Pro-Am' })).made, ev3 = (await admin('event', { club: club2, name: 'Twilight' })).made;
const hi = (await post('/golf/api/tv/hello', { kind: 'androidtv' })).j;
assert.equal((await post('/golf/api/tv/add', { id: ev3.id, key: ev3.key, code: hi.code, name: 'Halfway house' })).status, 200);
assert.ok(!((await state(ev2.id)).displays || []).some((d) => d.name === 'Halfway house'));
await admin('golive-set', { email: crew, where: 'club', club: club2, name: 'Sam' });
r = await club('switch', { token: tok, id: ev2.id, op: 'join' }); assert.equal(r.status, 200, JSON.stringify(r.j)); assert.equal(r.j.added, 1);
assert.ok((await state(ev2.id)).displays.some((d) => d.name === 'Halfway house' && d.tv));
ok('opening the switcher makes the club’s TVs this tournament’s screens');

// Flagcast staff: every tournament, even one that's over, any club
const boss = `boss-${t}@example.com`, btok = await signIn(boss);
await admin('staff-add', { email: boss });
const past = (await admin('event', { club: B, name: 'Last spring' })).made;
const pset = (await post(`/golf/api/${past.id}/desk`, { key: past.key, op: 'get' })).j;
await post(`/golf/api/${past.id}/desk`, { key: past.key, op: 'save', setup: { ...pset, date: '2025-04-12', rounds: [{ date: '2025-04-12' }] } });
r = await club('switchers', { token: btok }); assert.equal(r.j.staff, true);
const ids = r.j.events.map((e) => e.id); assert.ok(ids.includes(past.id) && ids.includes(ev.id) && ids.includes(other.id)); assert.ok(r.j.events.every((e) => !e.key));
r = await club('switch', { token: btok, id: past.id, op: 'program', src: { k: 'lb' } }); assert.equal(r.status, 200, JSON.stringify(r.j));
ok('Flagcast staff can switch any tournament, even one that’s over');

// the ball tracer: a tee camera's set-up, the line on a replay, and straight onto the TVs
await post('/golf/api/club/admin', { pass: 'local', op: 'cams', id: ev.id, cams: { 6: 'https://cams.example/tee6.m3u8' } });
r = await club('switch', { token: btok, id: ev.id, op: 'tracer', hole: 6, cal: { tee: [0.5, 0.86], spot: [0.53, 0.53], yds: 220, back: 7 }, phones: false });
assert.equal(r.status, 200, JSON.stringify(r.j));
s = await state(ev.id);
assert.deepEqual(s.tracer.holes[6], { tee: [0.5, 0.86], spot: [0.53, 0.53], yds: 220, back: 7, h: 2.3 }); assert.equal(s.tracer.phones, false); assert.equal(s.tracer.on, true);
assert.equal((await club('switch', { token: btok, id: ev.id, op: 'tracer', hole: 6, cal: { tee: [0.5, 0.5], spot: [0.5, 0.8], yds: 100 } })).status, 400, 'the spot has to be further up the picture than the tee');
assert.equal((await post(`/golf/api/${ev.id}/desk`, { key: ev.key, op: 'tracer', on: false })).status, 400, 'not from a desk link');
ok('a tee camera’s set-up, staff only');

r = await club('switch', { token: btok, id: ev.id, op: 'replay', hole: 6, back: 10, label: 'Tee shot' });
assert.equal(r.status, 200, JSON.stringify(r.j));
let rep = (await state(ev.id)).replays[0];
const line = { at: rep.at - 4000, t: 6, seen: 1.2, yds: 262, name: 'Jamie Fox', pts: [[0, 0.5, 0.86], [0.5, 0.51, 0.6], [6.1, 0.55, 0.55]] };
r = await club('switch', { token: btok, id: ev.id, op: 'trace', replay: rep.id, trace: line });
assert.equal(r.status, 200, JSON.stringify(r.j)); s = await state(ev.id); rep = s.replays[0];
assert.equal(rep.trace.yds, 262); assert.equal(rep.trace.name, 'Jamie Fox'); assert.ok(rep.trace.by); assert.equal(rep.trace.how, 'auto'); assert.equal(rep.trace.pts.length, 3);
assert.equal(s.live.take.kind, 'replay'); assert.equal(s.live.take.replay, rep.id); assert.equal(s.live.take.secs, 13, 'from before the hit to just after it lands');
r = await club('switch', { token: btok, id: ev.id, op: 'trace', replay: rep.id, trace: { ...line, yds: 999 } });
assert.equal(r.j.already, true); assert.equal((await state(ev.id)).replays[0].trace.yds, 262, 'a second switcher doesn’t overwrite it');
r = await club('switch', { token: btok, id: ev.id, op: 'trace', replay: rep.id, redo: true, trace: { ...line, how: 'drawn', yds: 240 } });
assert.equal((await state(ev.id)).replays[0].trace.yds, 240, 'Fix it: drawn again');
assert.equal((await club('switch', { token: btok, id: ev.id, op: 'trace', replay: rep.id, redo: true, trace: { ...line, pts: [[1, 0, 0], [0.5, 1, 1]] } })).status, 400, 'a line going back in time');
assert.equal((await club('switch', { token: btok, id: ev.id, op: 'trace', replay: rep.id, redo: true, trace: { ...line, at: rep.at + 3600e3 } })).j.trace?.at, undefined);
assert.equal((await state(ev.id)).replays[0].trace.at, 0, 'a hit long after the replay isn’t kept');
ok('the ball’s line on a replay, straight onto the TVs, once');

await club('switch', { token: btok, id: ev.id, op: 'replay', hole: 6, back: 10, label: 'Another' });
const rep2 = (await state(ev.id)).replays[0];
await club('switch', { token: btok, id: ev.id, op: 'trace', replay: rep2.id, fail: true });
assert.equal((await state(ev.id)).replays[0].traceFail, true);
ok('a replay where the ball wasn’t found says so');

await admin('golive-remove', { email: crew });
assert.equal((await club('switch', { token: tok, id: ev.id, op: 'program', src: { k: 'lb' } })).status, 403);
ok('taking Can go live away stops the switcher at once');
