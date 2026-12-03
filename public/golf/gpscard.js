// The hole GPS on the scorecard: a yardage card (front / middle / back, hazards) and a full-screen course view.
// mount(slot) puts the one card into the page after each render; update(S, hole) changes what it shows.
import { esc } from '/golf/client.js';
import { trackingOn, holeMap, middle, mapped, origin, yardages, startGps, stopGps, gpsWanted, position, onGps, holeView, greenView, greenGeom, HZ_LABEL, pinOf, pinLabel, pinPaces, pinYards, GREEN_PATH, pinSpot } from '/golf/gps.js';

const css = `
.gps { margin-top: 12px; background: var(--green); color: var(--on-green); border-radius: 12px; padding: 12px 14px; }
.gps .top { display: flex; align-items: center; gap: 12px; }
.gps .mid { font: 800 2.6rem/1 var(--f-display); }
.gps .mid small { font: 600 .7rem var(--f-mono); letter-spacing: .1em; color: var(--on-green-muted); display: block; margin-top: 3px; text-transform: uppercase; }
.gps .fb { font-family: var(--f-mono); font-size: .82rem; color: var(--on-green-muted); line-height: 1.5; }
.gps .fb b { color: var(--on-green); }
.gps .go { margin-left: auto; display: grid; gap: 6px; }
.gps .go button { border: 0; border-radius: 8px; padding: 8px 12px; font-weight: 700; font-size: .88rem; }
.gps .go .cv { background: var(--flag); color: var(--on-flag); }
.gps .go .on { background: rgba(255,255,255,.12); color: var(--on-green); }
.gps .hzs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.gps .hzs span { font-size: .78rem; background: rgba(255,255,255,.1); border-radius: 999px; padding: 3px 9px; }
.gps .hzs b { font-family: var(--f-mono); }
.gps .pin { font-size: .8rem; font-weight: 700; color: var(--flag); margin-bottom: 6px; }
.gps .msg { font-size: .82rem; color: var(--on-green-muted); margin-top: 8px; }
.cview { position: fixed; inset: 0; z-index: 60; background: #0b1a12; color: #fff; display: flex; flex-direction: column; }
.cview canvas { flex: 1; width: 100%; min-height: 0; display: block; touch-action: manipulation; }
.cview .cv-bar { display: flex; align-items: center; gap: 10px; padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px; background: rgba(11,26,18,.92); }
.cview .cv-bar h3 { font: 800 1.6rem/1 var(--f-display); text-transform: uppercase; margin: 0; }
.cview .cv-bar small { color: #a9bdb0; font-family: var(--f-mono); font-size: .75rem; }
.cview .cv-bar button, .cview .cv-foot button { background: rgba(255,255,255,.12); color: #fff; border: 0; border-radius: 8px; padding: 8px 12px; font-weight: 700; }
.cview .yd { position: absolute; right: 12px; top: calc(70px + env(safe-area-inset-top, 0px)); background: rgba(11,26,18,.85); border-radius: 12px; padding: 10px 12px; text-align: right; font-family: var(--f-mono); font-size: .8rem; color: #a9bdb0; pointer-events: none; }
.cview .yd .m { font: 800 2.4rem/1 var(--f-display); color: #fff; }
.cview .yd b { color: #fff; }
.cview .cv-foot { display: flex; align-items: center; gap: 10px; padding: 10px 14px calc(10px + env(safe-area-inset-bottom, 0px)); background: rgba(11,26,18,.92); font-size: .86rem; color: #cfdcd3; }
.cview .cv-foot span { flex: 1; min-width: 0; }
.gps .go .gv { background: rgba(255,255,255,.12); color: var(--on-green); }
.gview .gv-box { position: absolute; left: 12px; right: 12px; bottom: calc(86px + env(safe-area-inset-bottom, 0px)); background: rgba(11,26,18,.9); border-radius: 16px; padding: 12px 16px; display: flex; align-items: center; justify-content: space-between; gap: 12px; pointer-events: none; }
.gview .gv-box .k { font: 800 .7rem var(--f-mono); letter-spacing: .12em; text-transform: uppercase; color: var(--flag); }
.gview .gv-box .v { font: 800 3.4rem/1 var(--f-display); }
.gview .gv-box .r { text-align: right; font-size: .82rem; color: #a9bdb0; line-height: 1.6; }
.gview .gv-box .r b { color: #fff; font-family: var(--f-mono); }
.gview .gv-chip { position: absolute; top: calc(70px + env(safe-area-inset-top, 0px)); background: rgba(11,26,18,.85); border-radius: 12px; padding: 7px 11px; font-size: .8rem; font-weight: 700; pointer-events: none; }
.gview .gv-draw { flex: 1; display: grid; place-items: center; padding: 20px; min-height: 0; }
.gview .gv-draw svg { width: min(86vw, 420px); height: auto; }
.gview .gv-draw p { color: #a9bdb0; text-align: center; font-size: .9rem; max-width: 300px; margin: 12px auto 0; }
`;

export function gpsCard({ onHole } = {}) {
  if (!document.getElementById('gps-css')) { const st = document.createElement('style'); st.id = 'gps-css'; st.textContent = css; document.head.appendChild(st); }
  const el = document.createElement('div'); el.className = 'gps';
  let S = null, hole = 1, err = '', view = null, ov = null, measure = null;
  onGps((f) => { err = f.error || ''; paint(); });
  if (gpsWanted()) startGps();

  function paint() {
    const h = holeMap(S, hole), pin = pinOf(S, hole);
    const pinLine = pin ? `<div class="pin">⚑ Pin ${esc(pinLabel(pin).toLowerCase())}${pinPaces(pin) ? ` · ${esc(pinPaces(pin))}` : ''}</div>` : '';
    el.hidden = !mapped(S) && !pin;
    if (!h || !middle(h)) { el.innerHTML = `${pinLine}<div class="msg" style="margin:0">${mapped(S) ? `Hole ${hole} isn’t on the course map yet.` : ''}</div>${pin ? '<div class="go" style="margin-top:8px"><button class="gv" data-gv>Green view</button></div>' : ''}`; if (ov) paintView(); if (gv) paintGreen(); return; }
    const me = position(), o = origin(h, me && me.at), on = gpsWanted();
    // with the green's outline: front, middle and back where your line crosses the green (as the green view shows them)
    const gg = greenGeom(h, o && o.at, pin), y0 = yardages(h, o && o.at), y = y0 && gg && gg.gr ? { ...y0, f: gg.yd.f, m: gg.yd.c, b: gg.yd.b } : y0;
    const far = me && !o?.me, toPin = gg && gg.yd.pin != null ? gg.yd.pin : pinYards(y, pin);
    el.innerHTML = `${pinLine}<div class="top">
        <div class="mid">${toPin != null ? toPin : y && y.m != null ? y.m : '—'}<small>${toPin != null ? (o?.me ? 'to the pin' : 'to the pin, from the tee') : o?.me ? 'to the middle' : 'middle, from the tee'}</small></div>
        <div class="fb">${y && y.f != null ? `Front <b>${y.f}</b><br>` : ''}${toPin != null && y && y.m != null ? `Middle <b>${y.m}</b><br>` : ''}${y && y.b != null ? `Back <b>${y.b}</b>` : ''}</div>
        <div class="go"><button class="cv" data-cv>Course view</button><button class="gv" data-gv>Green view</button>${on ? '' : '<button class="on" data-on>Use my GPS</button>'}</div></div>
      ${y && y.hz.length ? `<div class="hzs">${y.hz.slice(0, 6).map((z) => `<span>${esc(z.name)} <b>${z.reach}</b>${z.carry ? `–<b>${z.carry}</b>` : ''}</span>`).join('')}</div>` : ''}
      <div class="msg">${err ? esc(err) : !on ? `Yards from the tee. Turn on GPS for yards from where you are${trackingOn(S) ? ' (during the tournament the desk and the other groups see where your group is)' : ''}.` : !me ? 'Finding your spot…' : far ? `You’re not on hole ${hole} yet, so these are from the tee.` : `GPS to within ${me.acc} yds.${trackingOn(S) ? ' The desk and the other groups can see where your group is until the results are final.' : ''} <button data-off style="background:none;border:0;color:inherit;text-decoration:underline;padding:0;font-size:inherit">Turn off</button>`}</div>`;
    if (ov) paintView();
    if (gv) paintGreen();
  }

  // ---- the green view ----
  let gv = null, gview = null, gmeasure = null;
  function paintGreen() {
    const h = holeMap(S, hole), me = position(), pin = pinOf(S, hole), H = S.course.holes[hole - 1] || { par: 0 };
    gv.querySelector('h3').textContent = `Hole ${hole} · Green`;
    gv.querySelector('.cv-bar small').textContent = `Par ${H.par}${pin ? ` · Pin ${pinLabel(pin).toLowerCase()}` : ''}`;
    const mappedHole = !!(h && middle(h));
    gv.querySelector('canvas').hidden = !mappedHole; gv.querySelector('.gv-draw').hidden = mappedHole;
    gv.querySelector('.gv-box').hidden = !mappedHole; gv.querySelector('.gv-chip.l').hidden = !mappedHole;
    const paces = pin && pinPaces(pin);
    gv.querySelector('.gv-chip.r').hidden = !paces; gv.querySelector('.gv-chip.r').textContent = paces ? `⚑ ${paces}` : '';
    if (!mappedHole) {
      // no course map for this hole: the drawn green with today's pin, no yards
      const [px, py] = pinSpot(pin);
      gv.querySelector('.gv-draw').innerHTML = `<div><svg viewBox="-12 -12 174 164" aria-label="${pin ? `Pin ${esc(pinLabel(pin).toLowerCase())}` : 'The green'}">
        <path d="${GREEN_PATH}" fill="#3f9c5b" stroke="#2a6e3e" stroke-width="10" stroke-linejoin="round"/>
        ${pin ? `<ellipse cx="${px}" cy="${py}" rx="4" ry="2" fill="#0d2a18"/><line x1="${px}" y1="${py}" x2="${px}" y2="${py - 26}" stroke="#fff" stroke-width="1.6"/><path d="M${px} ${py - 26}l13 4-13 4z" fill="#e0453a"/>` : ''}
        <text x="75" y="10" fill="#fff" font-size="9" font-weight="700" text-anchor="middle" opacity=".7">BACK</text><text x="75" y="146" fill="#fff" font-size="9" font-weight="700" text-anchor="middle" opacity=".7">FRONT</text></svg>
        <p>${pin ? `Pin ${esc(pinLabel(pin).toLowerCase())}${paces ? ` · ${esc(paces)}` : ''}. ` : ''}Yards show once the course map has this hole.</p></div>`;
      gv.querySelector('.cv-foot span').textContent = '';
      return;
    }
    const geo = gview.draw(h, me && me.at, pin, S.map && S.map.src === 'osm'), o = origin(h, me && me.at);
    gv.querySelector('.gv-chip.l').textContent = o?.me ? `◉ From you · ±${me.acc} yds` : 'From the tee';
    const big = geo.yd.pin ?? geo.yd.c;
    const hz = geo.hz[0];
    gv.querySelector('.gv-box').innerHTML = `<div><div class="k">${geo.yd.pin != null ? 'To the pin' : 'To the middle'}</div><div class="v">${big ?? '—'}</div></div>
      <div class="r">${hz ? `${hz.carry ? 'Carry' : 'Reach'} ${esc(hz.name.toLowerCase())} <b>${hz.carry ?? hz.reach}</b><br>` : ''}${geo.yd.b != null ? `Over the green <b>${geo.yd.b}</b><br>` : ''}${geo.deep ? `Green is <b>${geo.deep}</b> yds deep` : ''}</div>`;
    gv.querySelector('.cv-foot span').textContent = gmeasure ? `${gmeasure.to} yds to that spot. Tap it again to clear.` : 'Tap the green to measure to any spot.';
  }
  function openGreen() {
    gv = document.createElement('div'); gv.className = 'cview gview';
    gv.innerHTML = `<div class="cv-bar"><button data-x aria-label="Close">✕</button><div style="flex:1"><h3></h3><small></small></div><button data-p aria-label="Previous hole">‹</button><button data-n aria-label="Next hole">›</button></div>
      <canvas aria-label="Satellite close-up of the green"></canvas><div class="gv-draw" hidden></div><div class="gv-chip l" style="left:12px"></div><div class="gv-chip r" style="right:12px" hidden></div><div class="gv-box"></div>
      <div class="cv-foot"><span></span>${gpsWanted() ? '' : '<button data-on>Use my GPS</button>'}<button data-x>Back to scorecard</button></div>`;
    document.body.appendChild(gv); document.body.style.overflow = 'hidden';
    gview = greenView(gv.querySelector('canvas'));
    gv.querySelector('canvas').addEventListener('measure', (e) => { gmeasure = e.detail; paintGreen(); });
    gv.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-x')) closeGreen();
      else if (b.hasAttribute('data-on')) { startGps(); b.remove(); }
      else if (b.hasAttribute('data-p') || b.hasAttribute('data-n')) { gmeasure = null; onHole && onHole(b.hasAttribute('data-n') ? 1 : -1); }
    });
    paintGreen();
  }
  function closeGreen() { if (!gv) return; gview.destroy(); gv.remove(); gv = null; gview = null; gmeasure = null; document.body.style.overflow = ''; }

  function paintView() {
    const h = holeMap(S, hole), me = position();
    const o = h ? origin(h, me && me.at) : null, y = h ? yardages(h, o && o.at) : null, H = S.course.holes[hole - 1];
    ov.querySelector('h3').textContent = `Hole ${hole}`;
    ov.querySelector('.cv-bar small').textContent = `Par ${H.par}${H.yds ? ` · ${H.yds} yds` : ''}`;
    const pin = pinOf(S, hole), gg = h && pin && o ? greenGeom(h, o.at, pin) : null, toPin = gg && gg.yd.pin != null ? gg.yd.pin : pinYards(y, pin);
    ov.querySelector('.yd').innerHTML = y && y.m != null ? `<div class="m">${toPin ?? y.m}</div>${toPin != null ? `to the pin (${esc(pinLabel(pin).toLowerCase())})` : o?.me ? 'to the middle' : 'from the tee'}${y.f != null || y.b != null ? `<br>${[y.f != null ? `Front <b>${y.f}</b>` : '', y.b != null ? `Back <b>${y.b}</b>` : ''].filter(Boolean).join(' · ')}` : ''}` : 'Not mapped yet';
    ov.querySelector('.cv-foot span').textContent = measure ? `${measure.to} yds there, then ${measure.left} to the middle. Tap it again to clear.` : 'Tap anywhere to measure: how far there, and what’s left to the green.';
    if (h && middle(h)) view.draw(h, me && me.at, S.map && S.map.src === 'osm'); else view.draw(null);
  }

  function open() {
    ov = document.createElement('div'); ov.className = 'cview';
    ov.innerHTML = `<div class="cv-bar"><button data-x aria-label="Close">✕</button><div style="flex:1"><h3></h3><small></small></div><button data-p aria-label="Previous hole">‹</button><button data-n aria-label="Next hole">›</button></div>
      <canvas aria-label="Satellite view of the hole"></canvas><div class="yd"></div><div class="cv-foot"><span></span>${gpsWanted() ? '' : '<button data-on>Use my GPS</button>'}</div>`;
    document.body.appendChild(ov); document.body.style.overflow = 'hidden';
    view = holeView(ov.querySelector('canvas'));
    ov.querySelector('canvas').addEventListener('measure', (e) => { measure = e.detail; paintView(); });
    ov.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-x')) close();
      if (b.hasAttribute('data-on')) { startGps(); b.remove(); }
      if (b.hasAttribute('data-p') || b.hasAttribute('data-n')) { measure = null; onHole && onHole(b.hasAttribute('data-n') ? 1 : -1); }
    });
    paintView();
  }
  function close() { if (!ov) return; view.destroy(); ov.remove(); ov = null; view = null; measure = null; document.body.style.overflow = ''; }

  el.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-cv')) open();
    if (b.hasAttribute('data-gv')) openGreen();
    if (b.hasAttribute('data-on')) { err = ''; startGps(); paint(); }
    if (b.hasAttribute('data-off')) { stopGps(); paint(); }
  });

  return {
    el,
    update(s, n) { const moved = n !== hole; S = s; hole = n; if (moved) { measure = null; gmeasure = null; } paint(); },
    mount(slot) { if (slot) slot.replaceWith(el); },
    close() { close(); closeGreen(); },
  };
}
export { HZ_LABEL };
