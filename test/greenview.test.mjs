// The green view (public/golf/gps.js greenGeom / pinPoint) and the green outlines the course map keeps
// (public/golf/osm.js). Run: node --test test/greenview.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { greenGeom, pinPoint, yds, localFrame } from '../public/golf/gps.js';
import { buildMap, greensOf, greenFor, keepGreens, outline, GREEN_PTS, inside } from '../public/golf/osm.js';

// a round green 30 m across at (40, -73), the tee 150 m south of it
const g = [40, -73], F = localFrame(g), P = (x, y) => F.back([x, y]);
const ring = (r, n = 24, cx = 0, cy = 0) => [...Array(n)].map((_, i) => P(cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)));
const hole = { tee: P(0, -150), f: P(0, -15), m: g, b: P(0, 15), gr: ring(15), hz: [{ id: 'a', k: 'bunker', n: 'Greenside bunker', p: P(-20, -5), c: null }] };
const near = (a, b, m = 0.6) => assert.ok(F.to(a).every((v, i) => Math.abs(v - F.to(b)[i]) < m), `${F.to(a)} ≈ ${F.to(b)}`);

test('front, middle and back where your line crosses the green', () => {
  const x = greenGeom(hole, P(0, -150), null);
  near(x.f, P(0, -15)); near(x.c, g); near(x.b, P(0, 15));
  assert.ok(Math.abs(x.yd.f - 135 * 1.0936133) <= 1 && Math.abs(x.yd.b - 165 * 1.0936133) <= 1);
  assert.ok(Math.abs(x.deep - 30 * 1.0936133) <= 1);
  assert.equal(x.yd.pin, null);
  assert.equal(x.hz[0].name, 'Greenside bunker');
});

test('coming in from the side measures across the green, not the map’s front and back', () => {
  const x = greenGeom(hole, P(-150, 0), null);
  near(x.f, P(-15, 0)); near(x.b, P(15, 0));
});

test('the pin sheet puts the flag on the green', () => {
  near(pinPoint(hole, { d: 'M', s: 'C' }), g);
  near(pinPoint(hole, { d: 'F', s: 'C', on: 5 }), P(0, -15 + 5 / 1.0936133));
  near(pinPoint(hole, { d: 'B', s: 'C' }), P(0, 7.5));                // a quarter in from the back
  const bl = F.to(pinPoint(hole, { d: 'M', s: 'L', off: 4 }));         // 4 paces in from the left edge
  assert.ok(Math.abs(bl[0] - (-15 + 4 / 1.0936133)) < 0.6 && Math.abs(bl[1]) < 0.6);
  const r = F.to(pinPoint(hole, { d: 'M', s: 'R' }));                  // halfway out to the right edge
  assert.ok(Math.abs(r[0] - 7.5) < 0.6);
  for (const p of [{ d: 'B', s: 'L', on: 99, off: 1 }, { d: 'F', s: 'R', off: 99 }]) assert.ok(inside(pinPoint(hole, p), hole.gr), 'always on the green');
  const x = greenGeom(hole, P(0, -150), { d: 'B', s: 'L', on: 22, off: 4 });
  assert.equal(x.yd.pin, Math.round(yds(P(0, -150), x.pin)));
  assert.ok(x.yd.pin > x.yd.f && x.yd.pin < x.yd.b);
});

test('no outline: the map’s front and back, and a flag between them', () => {
  const { gr, ...h } = hole;
  const x = greenGeom(h, null, { d: 'F', s: 'L' });
  assert.equal(x.gr, null); near(x.f, h.f); near(x.b, h.b);
  const p = F.to(x.pin); assert.ok(p[1] < 0 && p[0] < 0, 'front left');
  assert.ok(x.yd.pin > x.yd.f && x.yd.pin < x.yd.b);
});

// OpenStreetMap as it answers: a hole line and its green
const el = (tags, pts) => ({ tags, geometry: pts.map(([lat, lon]) => ({ lat, lon })) });
const greenWay = el({ golf: 'green' }, [...ring(15, 60), ring(15, 60)[0]]);
const osm = [el({ golf: 'hole', ref: '1' }, [P(0, -150), P(0, 0)]), greenWay, el({ golf: 'green' }, [...ring(10, 20, 400, 400), ring(10, 20, 400, 400)[0]])];

test('Fill In the Holes keeps the green’s outline, simplified', () => {
  const m = buildMap(osm, g).holes[1];
  assert.ok(m.gr.length >= 8 && m.gr.length <= GREEN_PTS);
  assert.ok(inside(m.m, m.gr));
  assert.equal(outline([[0, 0], [1, 1]], (p) => p).length, 0);
});

test('a map made before outlines were kept: each hole gets the green its middle is on', () => {
  const greens = greensOf(osm);
  assert.equal(greens.length, 2);
  const got = greenFor({ m: g }, greens); assert.ok(got && inside(g, got));
  assert.equal(greenFor({ m: P(200, 200) }, greens), null, 'no green near: stays drawn');
  assert.ok(greenFor({ m: P(0, 25) }, greens), 'a middle a little off the green still finds it');
});

test('a Manager that saves the map without outlines doesn’t lose them', () => {
  const old = { holes: { 1: { m: g, gr: hole.gr }, 2: { m: P(500, 0), gr: ring(10, 12, 500, 0) } } };
  const got = keepGreens({ holes: { 1: { m: P(2, 3) }, 2: { m: P(800, 0) }, 3: { m: g } } }, old);
  assert.deepEqual(got.holes[1].gr, hole.gr, 'same green');
  assert.equal(got.holes[2].gr, undefined, 'moved to another green');
  assert.equal(got.holes[3].gr, undefined, 'a hole that had none');
  const kept = keepGreens({ holes: { 1: { m: g, gr: ring(5) } } }, old);
  assert.equal(kept.holes[1].gr.length, 24, 'a new outline wins');
});
