// Ball tracer (public/golf/tracer.js): the ball's flight, the tee camera's perspective, finding the ball in frames and
// working out the rest of its flight. The frames here are made up: a still course picture with camera noise, a golfer
// swinging next to the ball, and a ball flown with known speed, launch and curve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fly, carryOf, camera, flight, fitShot, tracePts, drawnShot, ShotTracker, traceFromShot, headAt, traceWindow, flightTime } from '../public/golf/tracer.js';

test('a golf ball flies like a launch monitor says', () => {
  const drive = carryOf(71.5, 11), iron = carryOf(54, 17), wedge = carryOf(40, 26);
  assert.ok(drive > 240 && drive < 275, `160 mph drive carries ${drive}`);
  assert.ok(iron > 160 && iron < 195, `7-iron carries ${iron}`);
  assert.ok(wedge > 95 && wedge < 135, `wedge carries ${wedge}`);
  const f = fly(71.5, 11); const top = Math.max(...f.map((q) => q.z)) * 3;
  assert.ok(top > 75 && top < 125, `drive apex ${top} ft`); assert.ok(f[f.length - 1].land);
  assert.ok(f[f.length - 1].t > 5 && f[f.length - 1].t < 8, 'about 6 seconds in the air');
});

const cal = { tee: [0.5, 0.86], spot: [0.53, 0.53], yds: 220, back: 6, h: 2.3 };
test('the tee camera: yards on the ground and points in the picture agree', () => {
  const cam = camera(cal);
  const [x, y] = cam.at(0, 0, 0); assert.ok(Math.abs(x - 0.5) < 1e-9 && Math.abs(y - 0.86) < 1e-9, 'the tee');
  const [x2, y2] = cam.at(220, 0, 0); assert.ok(Math.abs(x2 - 0.53) < 1e-9 && Math.abs(y2 - 0.53) < 1e-9, 'the spot');
  for (const [s, l] of [[50, 3], [180, -12], [300, 20]]) { const p = cam.at(s, l, 0), g = cam.ground(p[0], p[1]); assert.ok(Math.abs(g.s - s) < 1e-6 && Math.abs(g.l - l) < 1e-6); }
  assert.ok(cam.ground(0.5, cam.horizon - 0.01) === null, 'above the horizon is not ground');
  assert.equal(camera({ tee: [0.5, 0.5], spot: [0.5, 0.7], yds: 100 }), null, 'a spot below the tee is refused');
  // a ball in the air is higher in the picture than the ground under it
  assert.ok(cam.at(100, 0, 20)[1] < cam.at(100, 0, 0)[1]);
});

// frames like the switcher's: the picture around and above the tee, 640 wide
function frames(truth, { fps = 60, secs = 2.4, hitAt = 0.6, noise = 4, W = 640 } = {}) {
  const fx = 0.18, fw = 0.64, fh = 0.9, H = Math.round(W * (fh / fw) * 9 / 16);
  const cam = camera(cal), fl = flight(cam, truth, 1 / fps);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const bg = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) bg[y * W + x] = y < H * 0.45 ? 190 + 20 * Math.sin(x / 37) * Math.cos(y / 23) : 80 + 30 * Math.sin(x / 9 + y / 13) * Math.sin(y / 7);
  const out = [], tee = [(0.5 - fx) * W / fw, 0.86 * H / fh];
  for (let i = 0; i < secs * fps; i++) {
    const t = i / fps, f = new Uint8Array(W * H), img = bg.slice();
    // the golfer: a big dark shape left of the ball, swinging through the tee about the hit
    const sw = Math.max(-1, Math.min(1, (t - hitAt) * 3)), gx = tee[0] - 60 + sw * 40, gy = tee[1] - 110;
    for (let y = Math.max(0, gy | 0); y < Math.min(H, gy + 120); y++) for (let x = Math.max(0, (gx - 30) | 0); x < Math.min(W, gx + 30); x++) img[y * W + x] = 40;
    // the club head through the ball
    for (let y = tee[1] - 6; y < tee[1] + 6; y++) for (let x = tee[0] - 40 + sw * 50 - 8; x < tee[0] - 40 + sw * 50 + 8; x++) if (x >= 0 && x < W && y >= 0 && y < H) img[(y | 0) * W + (x | 0)] = 230;
    const k = Math.round((t - hitAt) * fps);
    const q = k < 0 ? fl[0] : fl[Math.min(fl.length - 1, k)];
    if (k < 0 || q) {
      const px = (q.x - fx) * W / fw, py = q.y * H / fh, d = cam.back + q.s;
      const r = Math.max(0.5, 3.2 * 6 / d), bright = 255 * Math.min(1, r);
      for (let y = Math.floor(py - r - 1); y <= py + r + 1; y++) for (let x = Math.floor(px - r - 1); x <= px + r + 1; x++) {
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const cover = Math.max(0, Math.min(1, r + 0.5 - Math.hypot(x - px, y - py)));
        img[y * W + x] = img[y * W + x] * (1 - cover) + bright * cover + (1 - Math.min(1, r)) * 0;
      }
    }
    for (let j = 0; j < f.length; j++) f[j] = Math.max(0, Math.min(255, img[j] + (rnd() - 0.5) * 2 * noise));
    out.push({ f, t });
  }
  return { out, W, H, tee, frame: { x: fx, y: 0, sx: fw / W, sy: fh / H } };
}

for (const [name, truth, prior, fps = 60] of [
  ['a drive, a little fade', { v: 70, deg: 12, aim: 0.02, curve: 1.5 }, {}],
  ['a par 3 iron, pulled', { v: 52, deg: 18, aim: -0.04, curve: 0 }, { yds: 175 }],
  ['a big high drive', { v: 77, deg: 14, aim: 0, curve: -1 }, {}],
  ['a low drive on a 30 fps camera', { v: 62, deg: 10 }, {}, 30],
  ['a par 3 iron on a 30 fps camera', { v: 52, deg: 18, aim: -0.04 }, { yds: 175 }, 30],
]) {
  test(`finds the ball and works out the flight: ${name}`, () => {
    const cam = camera(cal), real = tracePts(cam, truth);
    const { out, W, H, tee, frame } = frames(truth, { fps, noise: 6 });
    const tk = new ShotTracker(W, H, tee); tk.fps = fps;
    for (const { f, t } of out) tk.push(f, t);
    const shots = tk.done();
    assert.equal(shots.length, 1, `one shot found (${shots.length})`);
    const tr = traceFromShot(cal, shots[0], frame, prior);
    assert.ok(tr, 'a trace');
    assert.ok(Math.abs(tr.hit - 0.6) < 0.04, `the hit at 0.6 s, found ${tr.hit.toFixed(3)}`);
    assert.ok(tr.seen > 0.3, `seen for ${tr.seen} s`);
    assert.ok(Math.abs(tr.yds - real.yds) / real.yds < 0.12, `carry ${tr.yds} yds, really ${real.yds}`);
    // lands about where it really did in the picture
    const a = tr.pts[tr.pts.length - 1], b = real.pts[real.pts.length - 1];
    assert.ok(Math.hypot(a[1] - b[1], a[2] - b[2]) < 0.07, `lands at ${a.slice(1)} vs ${b.slice(1)}`);
  });
}

test('a practice swing and a still picture find no ball', () => {
  const { out, W, H, tee } = frames({ v: 70, deg: 12 }, { hitAt: 99 });
  const tk = new ShotTracker(W, H, tee); for (const { f, t } of out) tk.push(f, t);
  assert.equal(tk.done().length, 0);
});

test('staff draw it: tap where it landed', () => {
  const cam = camera(cal), land = cam.at(240, 8, 0), p = drawnShot(cam, land);
  assert.ok(p); const { yds, pts } = tracePts(cam, p);
  assert.ok(Math.abs(yds - 240) <= 2, `carry ${yds}`);
  const e = pts[pts.length - 1]; assert.ok(Math.hypot(e[1] - land[0], e[2] - land[1]) < 0.01, 'lands on the tap');
  assert.equal(drawnShot(cam, [0.5, cam.horizon - 0.05]), null, 'not in the sky');
});

test('playing a traced replay: the line grows, then the replay window', () => {
  const tr = { at: 1_000_000, pts: [[0, 0.5, 0.86], [0.5, 0.5, 0.5], [1, 0.52, 0.6]] };
  assert.deepEqual([headAt(tr, -1).i, headAt(tr, 0.25).i, headAt(tr, 2).landed], [0, 1, true]);
  assert.ok(Math.abs(headAt(tr, 0.25).y - 0.68) < 1e-9);
  const w = traceWindow({ id: 'r', at: 5, back: 25, trace: tr });
  assert.equal(w.at - w.back * 1000, tr.at - 3000, 'starts 3 s before the hit');
  assert.equal(flightTime(tr), 1);
});
