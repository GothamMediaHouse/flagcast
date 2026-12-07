// Ball tracer for tee box cameras: find the ball in a replay, work out its flight, and draw the line over the video.
//
// A tee camera stands a few yards behind the tee, looking down the line to the green. Flagcast staff set it up once per
// hole (the switcher's Ball tracer set-up): where the ball sits on the tee in the picture, one spot down the fairway and
// its yards from the tee, how far behind the tee the camera is and how high. From those two points on the ground the
// picture's perspective is known (a flat course and a level camera), so a point on the ground in the picture is a
// distance in yards, and a ball in the air at a known distance and height is a point in the picture.
//
// Finding the ball (ShotTracker): the camera sees the ball clearly for the first second or so, then it's too small
// against the sky. Each frame is compared with the one before; small spots that changed, starting near the tee and
// rising away from it, are a ball leaving the club. Working out the flight (fitShot): a golf ball's flight (speed,
// launch angle, its spin's lift and the air's drag) is tried against what the camera saw, and the best one is flown to
// the ground: that's the rest of the line and the carry, marked "est." because the camera didn't see it land.
// When the ball isn't found, staff draw it (drawnShot): pause on the hit, tap where it landed.
//
// A trace is what the server stores on a replay (golf.js op 'trace') and every screen draws:
//   { at: ms (wall clock of the hit), t: s (the hit, counted from the replay's start), pts: [[s after the hit, x, y], …]
//     (x, y from 0 to 1 across the picture), seen: s (how much of it the camera saw), yds: carry (0 = not known),
//     how: 'auto' | 'drawn', name: who hit it (optional) }
// The iPhone app draws the same thing (apps/flagcast-ios CameraView.swift TracerOverlay).

const G = 9.81, YD = 1.0936; // m/s², yards in a metre
// a golf ball: ½ρA/m, drag and lift (a steady spin), set so a 160 mph drive at 11° carries about 255 yards and a
// 120 mph 7-iron at 17° about 180, as launch monitors show
const K = (0.5 * 1.225 * 0.001432) / 0.04593, CD = 0.24, CL = 0.19;
export const AR = 16 / 9;

/** a ball's flight in the vertical plane: speed (m/s), launch (degrees) → [{ t, s (yards down the line), z (yards up) }] every dt until it lands */
export function fly(v, deg, dt = 1 / 60, upTo = 15) {
  const r = deg * Math.PI / 180; let vs = v * Math.cos(r), vz = v * Math.sin(r), s = 0, z = 0, t = 0;
  const out = [{ t: 0, s: 0, z: 0 }], h = 1 / 240;
  let next = dt;
  while (t < upTo) {
    const sp = Math.hypot(vs, vz);
    vs += -K * sp * (CD * vs + CL * vz) * h; vz += (-G + K * sp * (CL * vs - CD * vz)) * h;
    const ps = s, pz = z; s += vs * h; z += vz * h; t += h;
    if (z < 0) { const f = pz / (pz - z); out.push({ t: t - h + f * h, s: (ps + f * (s - ps)) * YD, z: 0, land: true }); break; }
    if (t >= next - 1e-9) { out.push({ t, s: s * YD, z: z * YD }); next += dt; }
  }
  return out;
}
export const carryOf = (v, deg) => { const f = fly(v, deg, 0.5); return f[f.length - 1].s; };

/**
 * The camera, from its set-up: cal = { tee: [x, y], spot: [x, y], yds, back = 6, h = 2.3, ar = 16/9 }
 * (h is the lens height in yards: 2.3 = 7 ft on a short pole). → { ground(x, y), at(s, l, z), ok } or null
 */
export function camera(cal) {
  if (!cal || !Array.isArray(cal.tee) || !Array.isArray(cal.spot)) return null;
  const ar = cal.ar || AR, X = (x) => (x - 0.5) * ar, back = Math.max(1, Number(cal.back) || 6), hgt = Math.max(0.5, Number(cal.h) || 2.3);
  const d1 = back, d2 = back + Math.max(5, Number(cal.yds) || 0);
  const [xt, yt] = cal.tee, [xp, yp] = cal.spot;
  if (!(yt > yp + 0.01)) return null; // the spot down the fairway is higher in the picture than the tee
  const F = (yt - yp) / (1 / d1 - 1 / d2), yh = yt - F / d1, f = F / hgt;
  const lineX = (y) => X(xt) + (X(xp) - X(xt)) * (y - yt) / (yp - yt);
  // a ball s yards down the line from the tee, l yards to the right of it, z yards up → [x, y] in the picture
  const at = (s, l, z) => { const d = back + s, yg = yh + F / d; return [(lineX(yg) + f * l / d) / ar + 0.5, yh + f * (hgt - z) / d]; };
  // a point on the ground in the picture → { s, l } yards (null above the horizon)
  const ground = (x, y) => { if (y <= yh + 1e-4) return null; const d = F / (y - yh); return { s: d - back, l: (X(x) - lineX(y)) * d / f }; };
  return { at, ground, horizon: yh, back, h: hgt, F, f, ar };
}

/** one flight in the picture: speed, launch, aim (tan of the angle off the line, right +) and curve (yd/s² sideways) */
export function flight(cam, p, dt = 0.05) {
  const path = fly(p.v, p.deg, dt);
  return path.map((q) => { const l = q.s * (p.aim || 0) + 0.5 * (p.curve || 0) * q.t * q.t; const [x, y] = cam.at(q.s, l, q.z); return { t: q.t, x, y, s: q.s, l, z: q.z }; });
}

/** a trace's points from a flight */
export function tracePts(cam, p) {
  const fl = flight(cam, p, 0.05);
  // short steps where the line moves fast (the start), then every 0.15 s
  const keep = fl.filter((q, i) => i === fl.length - 1 || q.t < 0.6 || i % 3 === 0).slice(0, 110);
  return { pts: keep.map((q) => [+q.t.toFixed(3), +q.x.toFixed(4), +q.y.toFixed(4)]), yds: Math.round(fl[fl.length - 1].s), land: fl[fl.length - 1] };
}

/**
 * Fit a flight to what the camera saw: obs = [{ t (s after the first sighting), x, y }] (0–1 picture), first sighting
 * comes `lag` s or less after the hit. prior: { yds } (the hole's length on a par 3) → { v, deg, aim, curve, t0, cost }
 */
export function fitShot(cam, obs, prior = {}) {
  if (!cam || obs.length < 3) return null;
  // the tracker sees the ball in the first frame or two after the hit
  // when the tee showed the ball leaving, the hit is within a frame of that; else the ball was seen in the first frame or two
  const fr = 1 / (prior.fps || 60), ar = cam.ar, span = obs[obs.length - 1].t + 0.35;
  const lo = prior.lag ? Math.max(0, prior.lag[0]) : 0, maxLag = prior.lag ? Math.min(0.25, Math.max(lo, prior.lag[1])) : Math.min(0.1, 1.5 * fr);
  // a drive, or the hole's length on a par 3: a gentle pull towards a usual shot, so a short noisy track still gives a sensible flight
  const want = prior.yds ? { deg: Math.min(28, Math.max(12, 32 - prior.yds * 0.08)), yds: prior.yds } : { deg: 12, yds: 250 };
  let best = null;
  const tryOne = (v, deg, lag) => {
    const path = fly(v, deg, 1 / 120, span + lag);
    const pos = (t) => { const i = Math.min(path.length - 1, Math.max(0, Math.round(t * 120))); return path[i]; };
    // up and down only depend on speed and launch; sideways is then a straight fit (aim and curve)
    let ey = 0; const rows = [];
    for (const o of obs) {
      const q = pos(o.t + lag); const [xg, y] = cam.at(q.s, 0, q.z);
      ey += (y - o.y) ** 2;
      const d = cam.back + q.s, k = cam.f / d / ar; // x moves k per yard sideways
      rows.push([k * q.s, k * 0.5 * (o.t + lag) ** 2, o.x - xg]);
    }
    // least squares for [aim, curve], with a little pull towards straight
    let a11 = 1e-3, a12 = 0, a22 = 0.02, b1 = 0, b2 = 0;
    for (const [p1, p2, r] of rows) { a11 += p1 * p1; a12 += p1 * p2; a22 += p2 * p2; b1 += p1 * r; b2 += p2 * r; }
    const det = a11 * a22 - a12 * a12; let aim = (b1 * a22 - b2 * a12) / det, curve = (a11 * b2 - a12 * b1) / det;
    aim = Math.max(-0.3, Math.min(0.3, aim)); curve = Math.max(-8, Math.min(8, curve));
    let ex = 0; for (const [p1, p2, r] of rows) ex += (r - p1 * aim - p2 * curve) ** 2;
    const n = obs.length, fitErr = (ex + ey) / n;
    const c = carryOf(v, deg), pull = 2e-6 * (((c - want.yds) / 60) ** 2 + ((deg - want.deg) / 10) ** 2);
    const cost = fitErr + pull;
    if (!best || cost < best.cost) best = { v, deg, aim, curve, t0: -lag, cost, fitErr };
  };
  for (let v = 20; v <= 85; v += 2.5) for (let deg = 3; deg <= 45; deg += 2) for (let lag = lo; lag <= maxLag + 1e-9; lag += 1 / 120) tryOne(v, deg, lag);
  const b0 = best;
  for (let v = b0.v - 2.5; v <= b0.v + 2.5; v += 0.5) for (let deg = b0.deg - 2; deg <= b0.deg + 2; deg += 0.5) for (const dl of [-1 / 120, 0, 1 / 120]) tryOne(v, deg, Math.max(0, -b0.t0 + dl));
  return best;
}

/** staff drew it: the hit and where it landed in the picture → a flight that lands there (null when the spot isn't on the ground) */
export function drawnShot(cam, land) {
  const g = cam && cam.ground(land[0], land[1]); if (!g || g.s < 20 || g.s > 420) return null;
  const deg = Math.min(26, Math.max(11, 30 - g.s * 0.07));
  let lo = 15, hi = 95; for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (carryOf(m, deg) < g.s) lo = m; else hi = m; }
  return { v: (lo + hi) / 2, deg, aim: g.l / g.s, curve: 0 };
}

// ---- finding the ball in the frames --------------------------------------------------------------------------------
/**
 * Online: push each frame (grey levels, w × h, the part of the picture around and above the tee) with its time in
 * seconds. tee = [px, py] in that frame. Shots it finds: [{ t: first sighting (s), pts: [{ t, x, y }] (pixels) }].
 */
export class ShotTracker {
  constructor(w, h, tee, o = {}) {
    this.w = w; this.h = h; this.tee = tee; this.prev = null; this.tracks = []; this.shots = [];
    this.thr = o.thr || 16; this.maxArea = o.maxArea || Math.max(40, (w * h) / 2500); this.start = o.start || Math.max(30, w * 0.22);
    this.mask = new Uint8Array(w * h); this.lab = new Int32Array(w * h); this.stack = new Int32Array(w * h);
  }
  // small spots that changed since the last frame: [{ x, y, a, br }] (br: got brighter)
  spots(cur) {
    const { w, h, prev, mask, lab, stack, thr } = this, out = [];
    let moved = 0;
    for (let i = 0; i < w * h; i++) { const d = cur[i] - prev[i]; mask[i] = d > thr ? 1 : d < -thr ? 2 : 0; if (mask[i]) moved++; }
    if (!moved) return null; // nothing changed: the same frame again (a camera or a player repeating one) or a still moment
    lab.fill(0); let id = 0;
    for (let i = 0; i < w * h; i++) {
      if (!mask[i] || lab[i]) continue;
      id++; let sp = 0, a = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; const kind = mask[i];
      stack[sp++] = i; lab[i] = id;
      while (sp) {
        const j = stack[--sp], x = j % w, y = (j / w) | 0; a++; sx += x; sy += y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (a > this.maxArea * 6) continue; // a big moving thing (the golfer): no need to fill all of it
        for (const k of [j - 1, j + 1, j - w, j + w]) {
          if (k < 0 || k >= w * h || lab[k] || mask[k] !== kind) continue;
          if ((k === j - 1 && x === 0) || (k === j + 1 && x === w - 1)) continue;
          lab[k] = id; stack[sp++] = k;
        }
      }
      if (a <= this.maxArea && x1 - x0 < 30 && y1 - y0 < 30) out.push({ x: sx / a, y: sy / a, a, br: kind === 1, big: false });
      else out.push({ x: sx / a, y: sy / a, a, big: true, box: [x0 - 3, y0 - 3, x1 + 3, y1 + 3] });
    }
    // spots next to a big moving thing are part of it (the club, an arm)
    const bigs = out.filter((s) => s.big);
    return out.filter((s) => !s.big && !bigs.some((b) => s.x >= b.box[0] && s.x <= b.box[2] && s.y >= b.box[1] && s.y <= b.box[3]));
  }
  push(cur, t) {
    if (!this.prev) {
      this.prev = cur.slice ? cur.slice() : new Uint8Array(cur); this.tracks = [];
      // is the ball on the tee brighter than the grass round it? (a white ball nearly always is) Then the spot where the
      // ball is now got brighter, and the spot it just left got darker
      const [tx, ty] = this.tee.map(Math.round), at = (x, y) => cur[Math.min(this.h - 1, Math.max(0, y)) * this.w + Math.min(this.w - 1, Math.max(0, x))];
      let a = 0, na = 0, b = 0, nb = 0;
      for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) { const r = Math.hypot(dx, dy); if (r <= 2) { a += at(tx + dx, ty + dy); na++; } else if (r >= 5) { b += at(tx + dx, ty + dy); nb++; } }
      this.sign = this.sign ?? a / na >= b / nb;
      return;
    }
    // how much the ball's spot on the tee changed: it empties at the hit
    const [qx, qy] = this.tee.map(Math.round); let tc = 0, tn = 0;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const x = qx + dx, y = qy + dy; if (x < 0 || y < 0 || x >= this.w || y >= this.h) continue; tc += Math.abs(cur[y * this.w + x] - this.prev[y * this.w + x]); tn++; }
    const spots = this.spots(cur); if (!spots) return;
    (this.teeLog = this.teeLog || []).push([t, tn ? tc / tn : 0]); if (this.teeLog.length > 400) this.teeLog.splice(0, 100);
    const fps = this.fps || 60, gap = Math.max(1, Math.round((t - (this.lastT ?? t - 1 / fps)) * fps));
    this.prev.set(cur); this.lastT = t;
    const [tx, ty] = this.tee, used = new Set();
    // carry on the balls already being followed (the club head can start one too: it's dropped when it doesn't rise
    // like a ball). Every track's best spots, then the closest pairs first, so two tracks don't fight over one spot.
    const pairs = [];
    for (const tr of this.tracks) {
      const n = tr.pts.length, last = tr.pts[n - 1], pv = n > 1 ? tr.pts[n - 2] : null;
      const steps = Math.max(1, Math.round((t - last.t) * fps)), dt = pv ? Math.max(1, Math.round((last.t - pv.t) * fps)) : 1;
      const vx = pv ? (last.x - pv.x) / dt : 0, vy = pv ? (last.y - pv.y) / dt : 0, sp = Math.hypot(vx, vy);
      // the ball slows down in the picture as it goes away: aim a bit short of where it was heading
      const px = last.x + vx * steps * 0.75, py = last.y + vy * steps * 0.75, gate = pv ? Math.max(4, sp * steps * 0.6 + 2.5) : this.start * Math.max(1, 60 / fps);
      const early = t - tr.pts[0].t < 0.4;
      for (const s of spots) {
        if (Math.hypot(s.x - last.x, s.y - last.y) < 1.2) continue; // where it was (the picture behind it showing again)
        if ((early || tr.miss < 2) && s.br !== tr.br) continue; // the ball stays brighter (or darker) than what's behind it; where it just was is the other way
        if (s.y > last.y + (pv ? 1.5 : -1)) continue; // still going up the picture in the first second
        const d = Math.hypot(s.x - px, s.y - py); if (d < gate) pairs.push([d / gate, tr, s]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const moved = new Set();
    for (const [, tr, s] of pairs) { if (moved.has(tr) || used.has(s)) continue; moved.add(tr); used.add(s); tr.pts.push({ t, x: s.x, y: s.y }); tr.miss = 0; tr.br = s.br; }
    for (const tr of this.tracks) {
      if (!moved.has(tr) && ++tr.miss > 4) tr.end = true;
      if (t - tr.pts[0].t > 2.2) tr.end = true;
    }
    for (const tr of this.tracks.filter((x) => x.end)) this.finish(tr);
    this.tracks = this.tracks.filter((x) => !x.end);
    // a new ball: a small spot just above the tee
    for (const s of spots) {
      if (used.has(s) || this.tracks.length >= 8 || s.br !== this.sign) continue;
      const dx = s.x - tx, dy = ty - s.y, d = Math.hypot(dx, dy);
      // a 30 fps camera (or a frame the browser skipped) first sees it further from the tee
      if (dy < 2 || d > Math.min(this.w * 0.4, this.start * Math.max(1, 60 / fps) * gap) || Math.abs(dx) > dy * 0.9 + 6) continue;
      this.tracks.push({ pts: [{ t, x: s.x, y: s.y }], miss: 0, br: s.br });
    }
  }
  finish(tr) {
    const p = tr.pts;
    if (p.length < 5) return;
    // a ball rises steadily and its steps get shorter as it goes away; a club or a bird doesn't
    const up = p.slice(1).every((q, i) => q.y <= p[i].y + 1.5);
    const rise = p[0].y - p[p.length - 1].y;
    const st = p.slice(1).map((q, i) => Math.hypot(q.x - p[i].x, q.y - p[i].y) / Math.max(1e-3, q.t - p[i].t));
    const slows = st.length < 3 || st[st.length - 1] <= st[0] * 1.15;
    if (!(up && rise > Math.max(6, this.h * 0.06) && slows)) return;
    // the hit: while the tee changed just before the ball was first seen (the club arriving, the ball leaving, the club
    // going through). The ball left between the frame before the first of those changes and the last one.
    const big = (this.teeLog || []).filter(([t, d]) => t <= p[0].t + 1e-6 && t > p[0].t - 0.2 && d > this.thr * 1.5);
    const fr = 1 / (this.fps || 60);
    this.shots.push({ t: p[0].t, pts: p, fps: this.fps || 60, hit: big.length ? [big[0][0] - fr, big[big.length - 1][0]] : null });
  }
  // one shot per swing: when tracks overlap, the ball is the one ahead (higher in the picture at the same moment; the
  // spot it just left trails a frame behind it), then the longest
  done() {
    for (const tr of this.tracks || []) this.finish(tr); this.tracks = [];
    const ahead = (a, b) => { const yb = new Map(b.pts.map((q) => [q.t.toFixed(4), q.y])); let n = 0, m = 0; for (const q of a.pts) { const y = yb.get(q.t.toFixed(4)); if (y == null) continue; m++; if (q.y < y - 0.5) n++; } return m ? n / m : 0; };
    const out = [];
    for (const sh of this.shots.sort((a, b) => b.pts.length - a.pts.length)) {
      const o = out.findIndex((x) => Math.abs(x.t - sh.t) < 1);
      if (o < 0) out.push(sh);
      else if (ahead(sh, out[o]) > 0.6) out[o] = sh;
    }
    this.shots = out.sort((a, b) => a.t - b.t); return this.shots;
  }
}

/** a shot the tracker found → a trace (at/t still to be set by the caller) */
export function traceFromShot(cal, shot, frame, prior) {
  const cam = camera(cal); if (!cam) return null;
  // pixels in the analysed frame → 0–1 across the whole picture
  prior = { ...prior, fps: shot.fps || prior.fps, lag: shot.hit ? [shot.t - shot.hit[1], shot.t - shot.hit[0]] : null };
  const obs = shot.pts.map((q) => ({ t: q.t - shot.t, x: frame.x + q.x * frame.sx, y: frame.y + q.y * frame.sy }));
  const fit = fitShot(cam, obs, prior); if (!fit) return null;
  const { pts, yds } = tracePts(cam, fit);
  return { pts, yds, seen: +(obs[obs.length - 1].t - fit.t0).toFixed(2), hit: shot.t + fit.t0, how: 'auto', fit };
}

// ---- drawing ---------------------------------------------------------------------------------------------------
/** where a trace's flight is s seconds after the hit: [x, y] and how much is drawn (0–1) */
export function headAt(tr, s) {
  const p = tr.pts; if (!p || !p.length) return null;
  if (s <= p[0][0]) return { i: 0, x: p[0][1], y: p[0][2], f: 0 };
  for (let i = 1; i < p.length; i++) if (s < p[i][0]) { const k = (s - p[i - 1][0]) / (p[i][0] - p[i - 1][0]); return { i, x: p[i - 1][1] + k * (p[i][1] - p[i - 1][1]), y: p[i - 1][2] + k * (p[i][2] - p[i - 1][2]), f: i / p.length }; }
  return { i: p.length, x: p[p.length - 1][1], y: p[p.length - 1][2], f: 1, landed: true };
}
export const flightTime = (tr) => (tr?.pts?.length ? tr.pts[tr.pts.length - 1][0] : 0);
/** a replay with a trace plays from just before the hit to just after the landing */
export function traceWindow(r) {
  if (!r?.trace?.at) return r;
  const end = r.trace.at + (flightTime(r.trace) + 2.5) * 1000;
  return { ...r, at: end, back: (end - r.trace.at) / 1000 + 3, url: r.url };
}

/** the part of an element a video's picture fills (object-fit contain or cover) → { x, y, w, h } */
export function pictureRect(video, box) {
  const vw = video.videoWidth || 16, vh = video.videoHeight || 9, bw = box.width, bh = box.height;
  const fit = getComputedStyle(video).objectFit, k = fit === 'cover' ? Math.max(bw / vw, bh / vh) : Math.min(bw / vw, bh / vh);
  const w = vw * k, h = vh * k; return { x: (bw - w) / 2, y: (bh - h) / 2, w, h };
}

/**
 * Draw a trace on a canvas laid over a video: s = seconds since the hit (from videoClock). staff: the part the camera
 * didn't see is dashed. The line stays drawn once the ball has landed, with a ring where it came down.
 */
export function drawTrace(cv, video, tr, s, { staff = false } = {}) {
  const dpr = window.devicePixelRatio || 1, box = cv.getBoundingClientRect();
  if (cv.width !== Math.round(box.width * dpr) || cv.height !== Math.round(box.height * dpr)) { cv.width = Math.round(box.width * dpr); cv.height = Math.round(box.height * dpr); }
  const g = cv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height);
  if (s == null || s < 0 || !tr?.pts?.length) return;
  const R = pictureRect(video, box); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const P = (x, y) => [R.x + x * R.w, R.y + y * R.h];
  const hd = headAt(tr, s), pts = tr.pts.slice(0, hd.i).map((q) => P(q[1], q[2]));
  if (!hd.landed) pts.push(P(hd.x, hd.y));
  if (pts.length < 2) return;
  const w0 = R.w * 0.013, w1 = R.w * 0.0028, n = tr.pts.length, seenAt = tr.seen || 0;
  // a ribbon that gets thinner as the ball goes away: glow, gold, then a white core
  const ribbon = (scale, from = 0, to = pts.length - 1) => {
    const L = [], Rr = [];
    for (let i = from; i <= to; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], c = pts[i];
      let dx = b[0] - a[0], dy = b[1] - a[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
      const w = (w0 + (w1 - w0) * Math.min(1, i / (n - 1))) * scale / 2;
      L.push([c[0] - dy * w, c[1] + dx * w]); Rr.push([c[0] + dy * w, c[1] - dx * w]);
    }
    g.beginPath(); L.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); Rr.reverse().forEach((p) => g.lineTo(...p)); g.closePath(); g.fill();
  };
  const seenI = staff && seenAt ? Math.max(1, tr.pts.findIndex((q) => q[0] > seenAt)) : -1;
  const solidTo = seenI > 0 ? Math.min(pts.length - 1, seenI) : pts.length - 1;
  g.save(); g.shadowColor = 'rgba(232,197,71,.9)'; g.shadowBlur = R.w * 0.012; g.fillStyle = 'rgba(232,197,71,.55)'; ribbon(1.8, 0, solidTo); g.restore();
  g.fillStyle = '#e8c547'; ribbon(1, 0, solidTo); g.fillStyle = '#fffbe6'; ribbon(0.38, 0, solidTo);
  if (seenI > 0 && pts.length - 1 > solidTo) { // staff: the worked-out part, dashed
    g.save(); g.strokeStyle = '#e8c547'; g.lineWidth = Math.max(2, w1 * 1.6); g.setLineDash([R.w * 0.008, R.w * 0.007]); g.lineCap = 'round';
    g.beginPath(); pts.slice(solidTo).forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.stroke(); g.restore();
  }
  const [hx, hy] = pts[pts.length - 1];
  if (hd.landed) {
    g.strokeStyle = '#e8c547'; g.lineWidth = R.w * 0.0028; g.beginPath(); g.ellipse(hx, hy, R.w * 0.02, R.w * 0.006, 0, 0, 7); g.stroke();
    g.globalAlpha = 0.5; g.lineWidth = R.w * 0.0018; g.beginPath(); g.ellipse(hx, hy, R.w * 0.038, R.w * 0.011, 0, 0, 7); g.stroke(); g.globalAlpha = 1;
  }
  g.fillStyle = '#fff'; g.strokeStyle = '#e8c547'; g.lineWidth = R.w * 0.002; g.beginPath(); g.arc(hx, hy, R.w * 0.0045, 0, 7); g.fill(); g.stroke();
}

/** the wall-clock time (ms) of the frame a video is showing, from the stream's clock (null when it has none) */
export function videoClock(video) {
  const h = video._hls;
  if (h && h.playingDate) return h.playingDate.getTime();
  if (typeof video.getStartDate === 'function') { const d = video.getStartDate(), t0 = d && d.getTime(); if (t0 && Number.isFinite(t0)) return t0 + video.currentTime * 1000; }
  return null;
}
/** seconds since the hit for a replay playing in a video (null before it's known) */
export function sinceHit(video, r) {
  const tr = r?.trace; if (!tr) return null;
  const c = videoClock(video);
  if (c != null && tr.at) return (c - tr.at) / 1000;
  // a clip link: counted from its start
  return tr.t != null ? video.currentTime - tr.t : null;
}

/** keep a canvas over a video drawing a replay's trace while it plays; returns stop() */
export function follow(cv, video, r, opts = {}) {
  let on = true, last = null;
  // a clip that ends before the ball lands: the line carries on to the ground in real time
  const tick = () => {
    if (!on || !cv.isConnected) return;
    let s = sinceHit(video, r); const now = performance.now();
    if (video.ended && last) s = last[0] + (now - last[1]) / 1000; else if (s != null) last = [s, now];
    drawTrace(cv, video, r.trace, s, opts); opts.onTick && opts.onTick(s); requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => { on = false; const g = cv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); };
}

// ---- analysing a replay in the browser (the switcher does it) -------------------------------------------------------
/**
 * Play a replay clip off screen and look for the ball. clip = HLS link of the replay (the worker's ?from=&len= clip,
 * which carries the wall clock), cal = the hole's set-up. → [{ hit (ms wall clock), t (s into the clip), trace }]
 * Needs hls.js (window.Hls): its picture can be read back, Safari's own HLS can't.
 */
export async function analyse(clip, cal, prior = {}, onStep) {
  const Hls = window.Hls; if (!Hls || !Hls.isSupported()) throw new Error('This browser can’t look for the ball. Use Chrome, Edge or the Mac app.');
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.crossOrigin = 'anonymous';
  const h = new Hls({ maxBufferLength: 60 }); v._hls = h; h.loadSource(clip); h.attachMedia(v);
  try {
    await new Promise((res, rej) => { h.on(Hls.Events.MANIFEST_PARSED, () => res()); h.on(Hls.Events.ERROR, (_, d) => d.fatal && rej(new Error('The replay didn’t load.'))); setTimeout(() => rej(new Error('The replay didn’t load.')), 20000); });
    h.currentLevel = h.levels.length - 1; // the sharpest picture
    await new Promise((res) => (v.readyState >= 2 ? res() : v.addEventListener('loadeddata', res, { once: true })));
    const W = v.videoWidth, H = v.videoHeight;
    // the part of the picture to look in: around and above the tee, at most 720 px across
    const tx = cal.tee[0], ty = cal.tee[1];
    const fx = Math.max(0, tx - 0.32), fw = Math.min(1, tx + 0.32) - fx, fy = 0, fh = Math.min(1, ty + 0.04);
    const sc = Math.min(1, 720 / (fw * W)), cw = Math.round(fw * W * sc), ch = Math.round(fh * H * sc);
    const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch; const g = cv.getContext('2d', { willReadFrequently: true });
    const tk = new ShotTracker(cw, ch, [(tx - fx) * W * sc, (ty - fy) * H * sc]);
    const gray = new Uint8Array(cw * ch), clocks = [];
    v.playbackRate = 1;
    await new Promise((res) => {
      let lastT = -1;
      const frame = (now, meta) => {
        const t = meta ? meta.mediaTime : v.currentTime;
        if (t !== lastT) {
          lastT = t;
          if (!tk.prev) tk.lastT = null;
          g.drawImage(v, fx * W, fy * H, fw * W, fh * H, 0, 0, cw, ch);
          const px = g.getImageData(0, 0, cw, ch).data;
          for (let i = 0, j = 0; i < gray.length; i++, j += 4) gray[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
          tk.fps = 60; tk.push(gray, t);
          clocks.push([t, videoClock(v)]);
          onStep && onStep(v.duration ? t / v.duration : 0);
        }
        if (v.ended || (v.duration && t >= v.duration - 0.05)) return res();
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(frame); else requestAnimationFrame(frame);
      };
      v.addEventListener('ended', res, { once: true });
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(frame); else requestAnimationFrame(frame);
      v.play().catch(res);
    });
    const frame = { x: fx, y: fy, sx: 1 / (W * sc), sy: 1 / (H * sc) };
    const clockAt = (t) => { const c = clocks.find((q) => q[0] >= t && q[1] != null) || clocks.filter((q) => q[1] != null).pop(); return c ? c[1] + (t - c[0]) * 1000 : null; };
    return tk.done().map((shot) => { const tr = traceFromShot(cal, shot, frame, prior); if (!tr) return null; return { hit: clockAt(tr.hit), t: tr.hit, trace: tr }; }).filter(Boolean);
  } finally { h.destroy(); v.removeAttribute('src'); }
}
