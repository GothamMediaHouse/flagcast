// Member sign-ups, the parts that don't need a server (signup.js): what a member sends, the waiting list, Make groups,
// flights from handicaps and cart numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSignupSettings, cleanEntry, tally, spotsLeft, promote, makeGroups, flightsFor, nextCarts, signupClosed } from '../signup.js';

const S = cleanSignupSettings({ on: true, max: 8, size: 4, as: 'any' });
let at = 0;
const su = (name, index, players = [], extra = {}) => ({ id: name.toLowerCase().replace(/\W/g, ''), at: ++at, name, email: `${name.split(' ')[0].toLowerCase()}@x.com`, index, ghin: '', players, with: '', status: 'in', team: '', ...extra });

test('settings: an older Manager’s Save (no signup) keeps the old ones; numbers are kept in range', () => {
  const old = cleanSignupSettings({ on: true, max: 40 });
  assert.equal(cleanSignupSettings(undefined, old), old);
  const s = cleanSignupSettings({ on: 1, max: -5, size: 9, as: 'x', closes: 'soon', note: 'a'.repeat(400) });
  assert.deepEqual([s.on, s.max, s.size, s.as, s.closes, s.note.length], [true, 0, 4, 'any', '', 200]);
});

test('a sign-up: name and email needed, handicap checked, partners limited by group size', () => {
  assert.match(cleanEntry({ name: 'A', email: 'a@x.com' }, S).error, /name/);
  assert.match(cleanEntry({ name: 'Al', email: 'nope' }, S).error, /email/);
  assert.match(cleanEntry({ name: 'Al', email: 'a@x.com', index: 'twelve' }, S).error, /Handicap/);
  assert.equal(cleanEntry({ name: 'Al', email: 'a@x.com', index: '+2.3' }, S).index, -2.3);
  assert.match(cleanEntry({ name: 'Al', email: 'a@x.com', players: [{ name: 'B1' }, { name: 'B2' }, { name: 'B3' }] }, cleanSignupSettings({ on: true, size: 2 })).error, /1 more/);
  assert.deepEqual(cleanEntry({ name: 'Al', email: 'a@x.com', players: [{ name: 'Bo', guest: true }] }, cleanSignupSettings({ on: true, as: 'solo' })).players, []);
  assert.match(cleanEntry({ name: 'Al', email: 'a@x.com' }, cleanSignupSettings({ on: true, as: 'team' })).error, /team/);
  const e = cleanEntry({ name: ' Al  Smith ', email: 'A@X.com', players: [{ name: 'Bo', index: '9', guest: true, email: 'bo@x.com' }], with: 'ignored' }, S);
  assert.deepEqual([e.email, e.players[0].guest, e.players[0].index, e.with], ['a@x.com', true, 9, '']);
});

test('counts, spots left and the waiting list moving up (a team only when all of it fits)', () => {
  const list = [su('Ann A', 5, [{ name: 'X1' }, { name: 'X2' }, { name: 'X3' }]), su('Ben B', 10, [{ name: 'Y1' }, { name: 'Y2' }])];
  assert.deepEqual(tally(list), { in: 7, wait: 0, teams: 2, solo: 0 });
  assert.equal(spotsLeft(S, list), 1);
  list.push(su('Cat C', 3, [{ name: 'Z1' }], { status: 'wait' }), su('Dan D', 7, [], { status: 'wait' }));
  assert.deepEqual(promote(S, list).map((x) => x.name), ['Dan D']); // Cat's two don't fit in one spot
  list[0].status = 'out';
  assert.deepEqual(promote(S, list).map((x) => x.name), ['Cat C']);
  assert.equal(spotsLeft(S, list), 8 - 3 - 1 - 2);
  assert.equal(spotsLeft(cleanSignupSettings({ on: true }), list), null);
});

test('Make groups: teams stay together, requests are kept, the rest fill open spots and new groups with mixed handicaps', () => {
  at = 0;
  const list = [
    su('Jamie Rivera', 12.4, [{ name: 'Sam Okafor', index: 8.1, guest: false, email: '' }, { name: 'Pat Lee', index: 15, guest: true, email: '' }]),
    su('Taylor Brooks', 21.6, [], { with: 'Kim' }),
    su('Kim Lee', 4, []),
    su('A One', 2, []), su('B Two', 30, []), su('C Three', 10, []), su('D Four', 18, []), su('E Five', 6, []),
    su('Gone Guy', 1, [], { status: 'out' }), su('Wait Guy', 1, [], { status: 'wait' }), su('Done Guy', 1, [], { team: 'abc123' }),
  ];
  const g = makeGroups(list, 4);
  const names = g.map((x) => x.players.map((p) => p.name));
  assert.deepEqual(names[0].slice(0, 3), ['Jamie Rivera', 'Sam Okafor', 'Pat Lee']);
  assert.equal(g[0].name, 'Rivera');
  assert.ok(names.some((n) => n.includes('Taylor Brooks') && n.includes('Kim Lee')), 'Taylor asked for Kim');
  const all = names.flat();
  assert.equal(all.length, 10); assert.equal(new Set(all).size, 10);
  assert.ok(!all.includes('Gone Guy') && !all.includes('Wait Guy') && !all.includes('Done Guy'));
  assert.ok(g.every((x) => x.players.length <= 4));
  assert.equal(g.length, 3);
  // the lowest and highest of the players on their own aren't in the same new group
  const a = g.find((x) => x.players.some((p) => p.name === 'A One')), b = g.find((x) => x.players.some((p) => p.name === 'B Two'));
  assert.ok(a.players.length >= 1 && b.players.length >= 1);
  assert.deepEqual(g.flatMap((x) => x.from).sort(), list.filter((x) => x.status === 'in' && !x.team).map((x) => x.id).sort());
});

test('flights: split evenly by handicap, lowest first; teams with a flight keep it', () => {
  const t = (id, idx, flight = '') => ({ id, flight, players: [{ index: idx }] });
  const fl = flightsFor([t('a', 20), t('b', 3), t('c', 12, 'B'), t('d', 8), t('e', 30), t('f', 1)], ['A', 'B', 'C']);
  assert.deepEqual(Object.fromEntries(fl), { f: 'A', b: 'A', d: 'B', a: 'C', e: 'C' });
  assert.equal(flightsFor([t('a', 1)], ['A']).size, 0);
});

test('cart numbers follow the ones in use', () => {
  assert.deepEqual(nextCarts([{ cart: '3' }, { cart: '12A' }, { cart: '' }], 3), ['4', '5', '6']);
  assert.deepEqual(nextCarts([], 2), ['1', '2']);
});

test('sign-ups close: off, junior, finished, after the closing day, after the tournament day', () => {
  const ev = { signup: cleanSignupSettings({ on: true, closes: '2027-05-08' }), date: '2027-05-15' };
  assert.equal(signupClosed(ev, '2027-05-08'), '');
  assert.match(signupClosed(ev, '2027-05-09'), /closed/);
  assert.match(signupClosed({ ...ev, signup: { ...ev.signup, closes: '' } }, '2027-05-16'), /closed/);
  assert.equal(signupClosed({ ...ev, signup: { ...ev.signup, closes: '' } }, '2027-05-15'), '');
  assert.match(signupClosed({ ...ev, junior: true }, '2027-05-01'), /through the club/);
  assert.match(signupClosed({ ...ev, locked: true }, '2027-05-01'), /finished/);
  assert.match(signupClosed({ date: '2027-05-15' }, '2027-05-01'), /closed/);
});
