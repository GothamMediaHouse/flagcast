// Member sign-ups on the server: the sign-up page's API (add, change, cancel, the waiting list moving up, the emails),
// what stays private, and the club's side (the list, Make groups onto Teams with flights and cart numbers).
// Resend is a stand-in on this computer, so no real email goes out.
// Run against `npx wrangler dev` started with RESEND_API_KEY=test, RESEND_BASE=http://127.0.0.1:8797
//   node test/signupserver.test.mjs [http://127.0.0.1:8787] [8797]   (npm test does all of that)
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const MOCK_PORT = Number(process.argv[3] || 8797);
const got = [];
const mock = createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const list = JSON.parse(body || '[]'); got.push(...list);
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: list.map((_, i) => ({ id: `e${i}` })) }));
  });
});
await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));
const post = async (path, body, okOnly = true, ip = '') => {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(ip ? { 'CF-Connecting-IP': ip } : {}) }, body: JSON.stringify(body) });
  const j = await r.json(); if (okOnly && !r.ok) throw new Error(`${path} ${r.status} ${JSON.stringify(j)}`); return { ...j, http: r.status };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0; const ok = (name) => console.log(`ok ${++n} - ${name}`);
try {
  const { id, key } = await post('/golf/api/new', { name: 'Sign-up test', pass: 'local' });
  const desk = (op, b = {}, o) => post(`/golf/api/${id}/desk`, { key, op, ...b }, o);
  let ipN = 0; const join = (b, o) => post(`/golf/api/${id}/join`, b, o, `10.0.0.${++ipN}`);
  const state = async () => (await fetch(`${BASE}/golf/api/${id}/state`)).json();

  let r = await join({ op: 'add', name: 'Ann Adams', email: 'ann@x.com' }, false);
  assert.equal(r.http, 403); assert.match(r.error, /closed/);
  ok('sign-ups are off until the club turns them on');

  let cur = await desk('get');
  await desk('save', { setup: { ...cur, club: 'Lakeside GC', date: '2099-05-15', flights: ['A', 'B'], teams: [{ id: 'old1', name: 'Old', cart: '7', flight: '', players: [{ id: 'o1', name: 'Old Timer', hcp: 9 }] }],
    signup: { on: true, max: 5, size: 4, as: 'any', ghin: true, note: 'Entry $95, pay in the shop' } } });
  cur = await desk('get');
  assert.equal(cur.signup.max, 5);
  const { signup, ...noSignup } = cur;
  await desk('save', { setup: noSignup });
  assert.equal((await desk('get')).signup.on, true);
  ok('settings save, and an older Manager’s Save keeps them');

  r = await join({ op: 'add', name: 'Ann Adams', email: 'ANN@x.com', index: '12.4', ghin: '1234567', players: [{ name: 'Sam Okafor', index: 8.1, email: 'sam@x.com' }, { name: 'Pat Lee', index: 15, guest: true }] });
  assert.equal(r.status, 'in'); assert.match(r.token, /^[a-z0-9]{24}$/);
  const ann = r.token;
  await wait(300);
  assert.equal(got.length, 1); assert.equal(got[0].to[0], 'ann@x.com'); assert.match(got[0].subject, /signed up/); assert.match(got[0].html, new RegExp(`/g/${id}/join#t=${ann}`));
  assert.match(got[0].from, /^Lakeside GC via Flagcast/);
  ok('a team signs up: in, and an email from the club with their own change link');

  r = await join({ op: 'add', name: 'Ann Again', email: 'ann@x.com' }, false);
  assert.equal(r.http, 409);
  ok('the same email can’t sign up twice');

  r = await join({ op: 'add', name: 'Ben Brown', email: 'ben@x.com', index: 20, with: 'Ann' });
  assert.equal(r.status, 'in');
  const ben = r.token;
  r = await join({ op: 'add', name: 'Cat Cole', email: 'cat@x.com', players: [{ name: 'Cy Cole' }] });
  assert.equal(r.status, 'wait');
  r = await join({ op: 'add', name: 'Dee Dunn', email: 'dee@x.com', index: 3 });
  assert.equal(r.status, 'in');
  let pub = await state();
  assert.deepEqual(pub.signupN, { in: 5, wait: 2 });
  assert.equal(pub.signup.note, 'Entry $95, pay in the shop');
  const raw = JSON.stringify(pub);
  assert.ok(!raw.includes('x.com') && !raw.includes('Okafor') && !raw.includes(ann));
  ok('full: the next goes on the waiting list (one that fits still gets in); the public state has counts only');

  r = await join({ op: 'change', token: ben, name: 'Ben Brown', email: 'ben@x.com', players: [{ name: 'Bo' }] }, false);
  assert.equal(r.http, 409); assert.match(r.error, /full/);
  r = await join({ op: 'get', token: ben }); assert.equal(r.signup.with, 'Ann');
  got.length = 0;
  r = await join({ op: 'cancel', token: ben });
  assert.equal(r.signup.status, 'out');
  await wait(300);
  pub = await state();
  assert.deepEqual(pub.signupN, { in: 4, wait: 2 }); // Cat's two don't fit in one spot
  r = await join({ op: 'change', token: ann, name: 'Ann Adams', email: 'x', index: '12.4', ghin: '1234567', players: [{ name: 'Sam Okafor', index: 8.1 }] });
  assert.equal(r.signup.players.length, 1); assert.equal(r.signup.email, 'ann@x.com');
  await wait(300);
  pub = await state();
  assert.deepEqual(pub.signupN, { in: 5, wait: 0 });
  assert.ok(got.some((m) => m.to[0] === 'ben@x.com' && /cancelled/.test(m.subject)));
  assert.ok(got.some((m) => m.to[0] === 'cat@x.com' && /spot opened up/.test(m.subject)));
  ok('cancelling and making a team smaller move the waiting list up, with emails');

  let L = await desk('signups');
  assert.equal(L.list.length, 4); assert.ok(L.list.every((x) => !('token' in x)));
  assert.deepEqual(L.tally, { in: 5, wait: 0, teams: 2, solo: 1 });
  const pv = await desk('signupgroups', { preview: true });
  assert.equal((await desk('get')).teams.length, 1);
  r = await desk('signupgroups');
  assert.equal(r.added, pv.groups.length);
  cur = await desk('get');
  const added = cur.teams.filter((t) => t.id !== 'old1');
  assert.deepEqual(added.map((t) => t.cart).sort(), ['8', '9']);
  assert.ok(added.every((t) => ['A', 'B'].includes(t.flight) && /^[A-Z0-9]{6}$/.test(t.code)));
  const annT = added.find((t) => t.players.some((p) => p.name === 'Ann Adams'));
  const annP = annT.players.find((p) => p.name === 'Ann Adams');
  assert.equal(annP.email, 'ann@x.com'); assert.equal(annP.ghin, '1234567'); assert.equal(annP.index, 12.4);
  L = await desk('signups');
  assert.ok(L.list.filter((x) => x.status === 'in').every((x) => x.team));
  r = await desk('signupgroups', {}, false); assert.equal(r.http, 400);
  ok('Make groups puts everyone onto Teams with cart numbers, flights, codes, emails and GHIN, once');

  r = await join({ op: 'change', token: ann, name: 'Ann Adams', email: 'x' }, false);
  assert.equal(r.http, 409); assert.match(r.error, /group/);
  ok('once in a group, changes go through the club');

  // a stale desk Save (from before Make groups) doesn't lose the new teams
  await desk('save', { setup: { ...noSignup, v: noSignup.v } });
  assert.equal((await desk('get')).teams.length, 1 + added.length);
  ok('a Save from a desk opened before Make groups keeps the new teams');

  const dee = L.list.find((x) => x.name === 'Dee Dunn');
  await desk('signup', { id: dee.id, remove: true });
  assert.equal((await desk('signups')).list.length, 3);
  ok('the club can delete a sign-up');

  r = await join({ op: 'get', token: 'a'.repeat(24) }, false); assert.equal(r.http, 404);
  ok('a wrong link finds nothing');
  console.log(`\n${n} passed`);
} finally { mock.close(); }
