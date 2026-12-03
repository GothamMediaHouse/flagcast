// The course map keeps each green's outline (for the green view), and a Manager that saves the map without them
// doesn't lose them. Run against a local server: node test/greenserver.test.mjs http://127.0.0.1:8787
import assert from 'node:assert/strict';
import { localFrame } from '../public/golf/gps.js';

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
let n = 0; const ok = (name) => console.log(`ok ${++n} - ${name}`);
const post = async (path, body) => { const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j; };
const state = async (id) => (await fetch(`${BASE}/golf/api/${id}/state`)).json();

const F = localFrame([40, -73]), P = (x, y) => F.back([x, y]);
const gr = [...Array(16)].map((_, i) => P(15 * Math.cos((i / 16) * 2 * Math.PI), 15 * Math.sin((i / 16) * 2 * Math.PI)));
const { id, key } = await post('/golf/api/new', { name: 'Green view test', pass: 'local' });
await post(`/golf/api/${id}/desk`, { key, op: 'map', map: { src: 'osm', holes: { 1: { tee: P(0, -150), f: P(0, -15), m: P(0, 0), b: P(0, 15), gr, hz: [] }, 2: { m: P(300, 0), gr: [[1, 2], 'x', [999, 0]] } } } });
let s = await state(id);
assert.equal(s.map.holes[1].gr.length, 16);
assert.deepEqual(s.map.holes[1].gr[0], gr[0].map((v) => Math.round(v * 1e6) / 1e6));
assert.equal(s.map.holes[2].gr, undefined, 'fewer than three good points: no outline');
ok('the map keeps a green’s outline (and drops one that isn’t an outline)');

// the Mac Manager saves the map without outlines (it doesn't know them): the outline stays while the green hasn't moved
await post(`/golf/api/${id}/desk`, { key, op: 'map', map: { holes: { 1: { tee: P(0, -150), f: P(0, -14), m: P(1, 1), b: P(0, 15), hz: [] } } } });
s = await state(id);
assert.equal(s.map.holes[1].gr?.length, 16);
await post(`/golf/api/${id}/desk`, { key, op: 'map', map: { holes: { 1: { tee: P(0, -150), m: P(200, 300), hz: [] } } } });
s = await state(id);
assert.equal(s.map.holes[1].gr, undefined, 'the green moved: the old outline goes');
ok('saving the map without outlines keeps them, unless the green moved');
