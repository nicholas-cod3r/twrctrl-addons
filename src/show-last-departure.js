// Show the last departure of each runway: callsign, type, speed and wake category, SID and the
// time since the take-off roll began. A new take-off replaces it, it goes away after 5 minutes or with its X.
// Also puts the wait until the next possible take-off on the strip of each taxiing departure.
// The two are separate add-ons (the Addons window switches them on and off one by one), but they share
// everything else: the game's aircraft list, the aircraft types, the take-off detection. That part runs
// while at least one of them is on.
const startCore = () => {
  const on = { box: false, wait: false };
  const { isAircraft, el, draggable, speedCategory, inMenu, inDebrief } = window.twrAddons;

  const POS = 'twrAddons:last-departure:pos';
  const SHOW_S = 300;           // simulation seconds
  const GROUP_S = 15;           // the timers this close to the shortest one of a runway are shown as the fastest group

  // the rows use the strip's own parts (.cs .ty .wk .rp), so they look like on the strip
  const css = el('style', '', '.twr-ld .strip{cursor:inherit;font-size:clamp(var(--tmin),calc(10px*var(--ts) + var(--ta)),var(--tmax))}' +
    '.twr-ld .strip-body{display:flex;align-items:center;gap:.6em}' +
    '.twr-ld .strip-body>*{flex-shrink:0;box-sizing:border-box}' +
    '.twr-ld .cs{width:7em}.twr-ld .ty{width:5.8em;text-align:center}' +
    // the runway first, then the callsign...; the columns have a fixed width, so they line up in every row
    '.twr-ld .rp{display:contents}.twr-ld .rp b{display:inline-block;text-align:center;box-sizing:border-box}' +
    '.twr-ld .rp b:first-child{width:7.5em;flex-shrink:0}.twr-ld .rp b:last-child{order:-1;width:3.4em;flex-shrink:0}' +
    '.twr-ld .ty[data-spd]::after{content:attr(data-spd);display:inline-block;margin-left:4px;padding:0 4px;' +
    'border-radius:3px;background:#ffd400;color:#000;font-weight:bold}' +
    '.twr-ld .twr-t{min-width:3em;text-align:right;font-variant-numeric:tabular-nums}' +
    '.twr-ld .twr-x{cursor:pointer;padding:0 .3em;opacity:.7}.twr-ld .twr-x:hover{opacity:1;color:#ff6a6a}' +
    // the wait of a departing aircraft on its own strip
    // (inside the status line, on the right: a third line would make the strip taller)
    '.strip .twr-wait{margin-left:auto;flex-shrink:0;align-self:center;display:flex;align-items:center;justify-content:center;' +
    'height:17px;box-sizing:border-box;padding:0 7px;border-radius:9px;' +
    'background:rgba(255,92,92,.2);color:#ff6a6a;font-weight:bold;line-height:1;white-space:nowrap;' +
    'font-variant-numeric:tabular-nums}' +
    '.strip .twr-wait.go{width:17px;height:17px;min-width:0;padding:0;border-radius:50%;box-sizing:border-box;background:#2ecc71}' +
    '.strip .twr-wait.best{background:rgba(255,179,71,.18);color:#ffb347}');
  document.head.appendChild(css);

  const DEFAULT_POS = { left: '50%', bottom: '10px' };
  // one panel: the rows below each other, one X for all of them
  const box = el('div', 'position:fixed;transform:translateX(-50%);z-index:2147483647;' +
    'padding:3px 8px;background:rgba(0,0,0,.45);color:var(--text);border-radius:4px;white-space:nowrap;' +
    'cursor:move;user-select:none;touch-action:none;display:none;align-items:center;gap:.6em');
  box.className = 'twr-ld';
  box.title = 'Drag to move, double click to put it back to its place';
  Object.assign(box.style, DEFAULT_POS, JSON.parse(localStorage.getItem(POS) || '{}'));
  const rowsBox = el('div', 'display:flex;flex-direction:column');
  const close = el('span', '', '✕');
  close.className = 'twr-x';
  close.title = 'Hide';
  close.onpointerdown = e => e.stopPropagation();   // not a drag of the box
  close.onclick = e => { e.stopPropagation(); last.clear(); render(lastT); };
  box.append(rowsBox, close);
  box.ondblclick = () => {
    localStorage.removeItem(POS);
    Object.assign(box.style, DEFAULT_POS);
  };
  document.body.appendChild(box);

  // drag with the mouse, anchored to the centre and bottom of the box
  draggable(box, box, (left, top, start) => {
    const half = box.offsetWidth / 2;
    const x = Math.max(half, Math.min(innerWidth - half, left + start.width / 2));
    const bottom = Math.max(0, Math.min(innerHeight - box.offsetHeight, innerHeight - top - start.height));
    const pos = { left: x + 'px', bottom: bottom + 'px' };
    localStorage.setItem(POS, JSON.stringify(pos));
    Object.assign(box.style, pos);
  });

  // ---- aircraft types ----
  const TYPES = new Map();      // the game's type name -> { icao, wake, spd }
  let libTimer = null;
  const loadTypes = async () => {
    if (typeof window.loadAircraftLibrary !== 'function') {
      libTimer = setTimeout(loadTypes, 500);
      return;
    }
    try {
      for (const [name, t] of Object.entries(await window.loadAircraftLibrary())) {
        TYPES.set(name, { icao: t.icao || t.codes?.[0] || name, wake: t.wake || '', spd: speedCategory(t) });
      }
    } catch (e) {
      console.warn('show-last-departure: the aircraft type list could not be loaded', e);
    }
  };
  loadTypes();

  // ---- the game's aircraft list ----
  // The game loops over it all the time: for a moment we watch the loops and collect the lists of
  // aircraft. The game's own is the one where a strip's data-i is the index of its aircraft
  // (the others are copies, sorted differently).
  let listRef = null;
  let searching = false;
  const cands = new Set();      // weak references
  let seen = new WeakSet();     // renewed at each search, or a list missed once would never be collected again
  const proto = Array.prototype;
  const iterator = proto[Symbol.iterator];
  function watched() {
    if (!seen.has(this) && this.length && isAircraft(this[0])) {
      seen.add(this);
      cands.add(new WeakRef(this));
    }
    return iterator.call(this);
  }
  const unwatch = () => {
    if (proto[Symbol.iterator] === watched) proto[Symbol.iterator] = iterator;
  };
  const search = () => {
    if (searching) return;
    searching = true;
    listRef = null;
    cands.clear();
    seen = new WeakSet();
    proto[Symbol.iterator] = watched;
    setTimeout(() => {
      unwatch();
      const strips = [...document.querySelectorAll('.strip[data-cs]')];
      let best = null;
      for (const ref of cands) {
        const list = ref.deref();
        if (!list || (best && list.length <= best.length)) continue;
        if (strips.length && strips.every(s => String(list[+s.dataset.i]?.cs).toUpperCase() === s.dataset.cs)) best = list;
      }
      if (best) listRef = new WeakRef(best);
      cands.clear();
      setTimeout(() => { searching = false; }, best ? 0 : 1000);
    }, 2000);
  };

  // ---- departure separation: how long the next aircraft has to wait ----
  // A port of the game's own rule (the one that gives the penalty). Counted from the brake release of the
  // previous departure on the runway pair: 2 min; +1 min for each speed group the follower is faster
  // (or 1 min if it is 2+ groups slower); 1 min if the two SIDs part by 45 degrees or more; and the
  // wake time (Super 3 min, Heavy ahead of Medium/Light 2 min, Medium ahead of Light 2 min) if it is longer.
  const opposite = r => {
    const m = /^(\d\d)([LRC]?)$/.exec(r);
    if (!m) return r;
    return String((+m[1] + 18) % 36 || 36).padStart(2, '0') + ({ L: 'R', R: 'L', C: 'C', '': '' })[m[2]];
  };
  const pairKey = r => [r, opposite(r)].sort().join('|');

  // the SIDs come from the airport's navigation file, the same one the game reads
  let anav = null, anavIcao = null;
  const loadAnav = async () => {
    const icao = document.title.match(/^[A-Z]{4}\b/)?.[0];   // not the "TWRC" of the menu title
    if (!icao || icao === anavIcao) return;
    anavIcao = icao;
    anav = null;
    try {
      const airport = (await window.listAirports()).find(a => String(a.icao).toUpperCase() === icao);
      for (const file of [icao.toLowerCase() + '.anav', icao + '.anav']) {
        const res = await window.airportFetch(airport.dir, file);
        if (!res.ok) continue;
        const data = await res.json();
        if (data?.format === 'anav' && anavIcao === icao) anav = makeNav(data);
        break;
      }
    } catch (e) {
      console.warn('show-last-departure: the SID data could not be loaded, the wait ignores diverging SIDs', e);
    }
  };

  // the direction of a SID: where it leaves the runway (first) and where it goes after that (second)
  const makeNav = data => {
    const rwys = data.runways || {}, wps = data.waypoints || {}, sids = data.sids || {};
    const origin = Object.values(rwys).find(r => r?.thr)?.thr;
    if (!origin) return null;
    const kLat = 111320, kLon = 111320 * Math.cos(origin.lat * Math.PI / 180);
    const xy = p => [(p.lon - origin.lon) * kLon, -(p.lat - origin.lat) * kLat];
    const start = rwy => rwys[rwy]?.thr ? xy(rwys[rwy].thr) : null;
    const fix = f => wps[f] ? xy(wps[f]) : null;
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    const magVar = isFinite(+data.rules?.magVarW) ? +data.rules.magVarW : 12;
    const course = c => { const r = (c - magVar) * Math.PI / 180; return Math.atan2(-Math.cos(r), Math.sin(r)); };
    const towards = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);

    const first = (id, rwy) => {
      const legs = sids[id]?.legs || [];
      if (legs[0]?.type === 'CA' && isFinite(+legs[0].course)) return course(+legs[0].course);
      const a = start(rwy), leg = legs.find(l => l.fix && fix(l.fix));
      return a && leg ? towards(a, fix(leg.fix)) : null;
    };
    const second = (id, rwy) => {
      const legs = sids[id]?.legs || [], r = start(rwy);
      if (legs.length < 2 || !r) return null;
      let a = r;
      if (legs[0].type === 'CA') {
        const d = first(id, rwy);
        if (d == null) return null;
        a = [r[0] + Math.cos(d) * 3704, r[1] + Math.sin(d) * 3704];   // 2 NM along the first leg
      } else if (legs[0].fix && fix(legs[0].fix)) {
        a = fix(legs[0].fix);
      }
      let i = 1;
      while (i < legs.length - 1 && legs[i].type === 'CA' && isFinite(+legs[i].course) && isFinite(+legs[0].course) &&
        Math.abs(wrap((+legs[i].course - +legs[0].course) * Math.PI / 180)) <= 10 * Math.PI / 180) i++;
      const leg = legs[i];
      if (leg.fix && fix(leg.fix)) return towards(a, fix(leg.fix));
      return isFinite(+leg.course) ? course(+leg.course) : null;
    };

    const cache = new Map();
    const angles = (id, rwy) => {
      if (!id) return null;
      const key = id + '|' + rwy;
      if (!cache.has(key)) cache.set(key, { f: first(id, rwy), s: second(id, rwy) });
      return cache.get(key);
    };
    // do the two SIDs part by 45 degrees or more?
    return {
      diverge: (p, n) => {
        const a = angles(p.sid, p.rwy), b = angles(n.sid, n.rwy);
        if (a?.f == null || b?.f == null) return false;
        const limit = Math.PI / 4;
        const e = Math.abs(wrap(a.f - b.f));
        return e >= limit || (e < limit && Math.abs(wrap((a.s ?? a.f) - (b.s ?? b.f))) >= limit);
      }
    };
  };

  // seconds the follower has to wait after the previous departure's brake release
  const needS = (p, n) => {
    const tp = TYPES.get(p.type), tn = TYPES.get(n.type);
    const wp = String(tp?.wake || 'M').toUpperCase(), wn = String(tn?.wake || 'M').toUpperCase();
    const faster = (+tn?.spd || 0) - (+tp?.spd || 0);
    let s, why;
    if (anav?.diverge(p, n)) { s = 60; why = 'SIDs diverge by 45° or more (' + (p.sid || '-') + ' / ' + (n.sid || '-') + ')'; }
    else if (faster > 0) { s = 120 + 60 * faster; why = 'Faster speed group: +' + faster + ' (2 min + ' + faster + ' min)'; }
    else if (faster <= -2) { s = 60; why = 'Slower by 2+ speed groups'; }
    else { s = 120; why = 'Base separation (2 min)'; }
    const wake = wp === 'J' && wn !== 'J' ? 180 : wp === 'H' && (wn === 'M' || wn === 'L') ? 120 : wp === 'M' && wn === 'L' ? 120 : 0;
    const names = { J: 'Super', H: 'Heavy', M: 'Medium', L: 'Light' };
    if (wake > 0 && wake >= s) { s = wake; why = 'Wake turbulence: ' + names[wp] + ' → ' + names[wn] + ' (' + wake / 60 + ' min)'; }
    return { s, why };
  };

  // ---- take-offs ----
  const known = new WeakMap();  // aircraft -> { rolling, rwy, sid }
  const last = new Map();       // runway -> { cs, type, spd, wake, sid, t0 }
  const rows = new Map();       // runway -> { row, time }
  const rolls = new Map();      // runway pair -> { cs, type, sid, rwy, t0 }; stays when the box is closed
  let lastT = 0;

  const takeoff = (a, rwy, sid, t) => {
    rolls.set(pairKey(rwy), { cs: a.cs, type: a.type, sid, rwy, t0: t });
    const type = TYPES.get(a.type);
    last.set(rwy, {
      cs: a.cs, type: type?.icao ?? a.type, spd: type?.spd ?? '?', wake: type?.wake ?? '?', sid: sid ?? '-', t0: t
    });
    rows.get(rwy)?.row.remove();
    rows.delete(rwy);
  };

  // The game creates the aircraft's takeoff object at the clearance, and sets its rolling flag when the
  // brakes are released: this is when it starts the wake timer and measures the departure interval,
  // so our clock starts there too (not at the clearance, not at the lift-off).
  const scan = (list, t) => {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (!a || typeof a !== 'object') continue;
      const rolling = !!a.takeoff?.rolling && !a.airborne;
      let k = known.get(a);
      // an aircraft first seen in the middle of its roll is not shown: we do not know when it began
      if (!k) known.set(a, k = { rolling, rwy: null, sid: null });
      if (a.depRwy) { k.rwy = a.depRwy; k.sid = a.sid?.id ?? k.sid; }
      // rollT: the seconds since the brake release, so a late look does not shift the clock
      if (rolling && !k.rolling && k.rwy) takeoff(a, k.rwy, k.sid, t - Math.min(a.takeoff.rollT || 0, 10));
      k.rolling = rolling;
    }
  };

  const mmss = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

  const makeRow = (rwy, d) => {
    const row = el('div', 'display:flex;align-items:center;gap:.8em');
    row.className = 'strip';
    const body = el('div', '');
    body.className = 'strip-body';
    const ty = el('span', '', d.type);
    ty.className = 'ty';
    ty.dataset.spd = d.spd;
    const wk = el('span', '', d.wake);
    wk.className = d.wake === 'H' || d.wake === 'J' ? 'wk alert' : 'wk';   // the strip's own red for heavy/super
    const rp = el('span', '');
    rp.className = 'rp';
    rp.append(el('b', '', d.sid), el('b', '', rwy));
    const cs = el('span', '', d.cs);
    cs.className = 'cs';
    body.append(cs, ty, wk, rp);
    const time = el('span', '', '');
    time.className = 'twr-t';
    row.append(body, time);
    return { row, time };
  };

  const render = t => {
    for (const [rwy, d] of last) if (t - d.t0 >= SHOW_S) last.delete(rwy);
    for (const [rwy, r] of rows) if (!last.has(rwy)) { r.row.remove(); rows.delete(rwy); }
    for (const [rwy, d] of [...last].sort(([a], [b]) => a.localeCompare(b))) {
      let r = rows.get(rwy);
      if (!r) rows.set(rwy, r = makeRow(rwy, d));
      rowsBox.appendChild(r.row);   // keeps the order, does not rebuild the row
      r.time.textContent = mmss(Math.max(0, t - d.t0));
    }
    box.style.display = on.box && last.size && !inMenu() && !inDebrief() ? 'flex' : 'none';
  };

  // The strips of the departures that are taxiing or waiting: how long until they could take off if they
  // were the next one (a green mark when they can go now). The game rebuilds its strips all the time, so the
  // marks are put back as soon as the page changes (before it is painted again), or they would blink.
  const waits = new Map();      // callsign -> { text, title, go }
  const showWaits = () => {
    for (const s of document.querySelectorAll('.strip[data-cs]')) {
      const w = waits.get(s.dataset.cs);
      let span = s.querySelector('.twr-wait');
      if (!w) { span?.remove(); continue; }
      if (!span) {
        span = el('span', '');
        span.className = 'twr-wait';
        (s.querySelector('.st') || s.querySelector('.strip-body'))?.appendChild(span);
      }
      if (span.textContent !== w.text) span.textContent = w.text;
      if (span.title !== w.title) span.title = w.title;
      if (span.classList.contains('go') !== w.go) span.classList.toggle('go', w.go);
      if (span.classList.contains('best') !== w.best) span.classList.toggle('best', w.best);
    }
  };
  const watcher = new MutationObserver(showWaits);
  watcher.observe(document.body, { childList: true, subtree: true });

  const markWaits = (list, t) => {
    waits.clear();
    // The aircraft cleared for take-off that have not started the roll yet: when they do, they are the new
    // last departure, so the others cannot be green meanwhile. Their roll has not begun, so the whole
    // interval is still ahead of the others (it starts to run down when the roll begins).
    const pending = new Map();      // runway pair -> aircraft
    for (const a of list) {
      if (!a || typeof a !== 'object' || !a.depRwy || a.takeoff?.rolling || a.airborne || a.gone) continue;
      // cleared, in the game's own terms: the take-off object exists, or it is cleared while still taxiing / lining up
      if (!(a.takeoff || a.lineup?.thenTakeoff || a.pendingRwyOp?.op === 'takeoff' || a.toClearEnd != null)) continue;
      const key = pairKey(String(a.depRwy));
      if (!pending.has(key)) pending.set(key, []);
      pending.get(key).push(a);
    }
    for (const s of document.querySelectorAll('.strip[data-cs]')) {
      const a = list[+s.dataset.i];
      // only for the ones taxiing or holding (stripTaxi: the game's own flag for the strips of the TAXI column):
      // not at the gate, not while ready to taxi, starting up or pushing back, and not the cleared ones (CLRD)
      const waiting = a && String(a.cs).toUpperCase() === s.dataset.cs && a.depRwy && !a.airborne && !a.takeoff?.rolling &&
        a.stripTaxi && !s.classList.contains('clr');
      if (!waiting) continue;
      const rwy = String(a.depRwy), key = pairKey(rwy);
      const me = { type: a.type, sid: a.sid?.id, rwy };
      const prev = rolls.get(key);
      let rem = 0, title = 'Can take off now';
      if (prev) {
        const need = needS(prev, me);
        rem = prev.t0 + need.s - t;
        if (rem > 0) title = need.s + ' s after ' + prev.cs + ' took off\n' + need.why;
      }
      for (const c of pending.get(key) || []) {
        if (c === a) continue;
        const need = needS({ type: c.type, sid: c.sid?.id, rwy: String(c.depRwy) }, me);
        if (need.s > rem) { rem = need.s; title = need.s + ' s after ' + c.cs + ' starts its take-off roll\n' + need.why; }
      }
      waits.set(s.dataset.cs, {
        text: rem > 0 ? mmss(Math.ceil(rem)) : '',
        title,
        go: rem <= 0, best: false, rem, pair: key
      });
    }
    // the fastest group of each runway: the timers within GROUP_S of the shortest one get a stronger look
    const shortest = new Map();
    for (const w of waits.values()) if (!w.go) shortest.set(w.pair, Math.min(shortest.get(w.pair) ?? Infinity, w.rem));
    for (const w of waits.values()) w.best = !w.go && w.rem <= shortest.get(w.pair) + GROUP_S;
    showWaits();
  };

  const tick = () => {
    if (inDebrief()) { last.clear(); rolls.clear(); }     // the session is over
    if (on.wait) loadAnav();
    if (box.nextSibling) document.body.appendChild(box);
    // __simMon.t moves in steps of about a second, the part not yet added is in acc
    const mon = window.__simMon;
    if (typeof mon?.t !== 'number') return;
    const t = mon.t + (mon.acc || 0);
    if (t < lastT - 1) {            // a new game
      last.clear();
      rolls.clear();
      listRef = null;
    }
    lastT = t;
    let list = listRef?.deref();
    if (list) {
      // the game may have replaced its list: if no strip matches it any more, it is not the game's list, look again
      const strips = document.querySelectorAll('.strip[data-cs]');
      if (strips.length && ![...strips].some(s => String(list[+s.dataset.i]?.cs).toUpperCase() === s.dataset.cs)) {
        listRef = null;
        list = null;
      }
    }
    if (list) { scan(list, t); if (on.wait) markWaits(list, t); }
    else search();
    render(t);
  };
  const timer = setInterval(tick, 200);

  // switches one of the two parts on or off
  const set = (part, value) => {
    on[part] = value;
    if (!on.wait) { waits.clear(); showWaits(); }       // the marks on the strips go away at once
    render(lastT);
  };

  const stop = () => {
    clearInterval(timer);
    watcher.disconnect();
    clearTimeout(libTimer);
    unwatch();
    box.remove();
    css.remove();
    for (const w of document.querySelectorAll('.twr-wait')) w.remove();
  };

  return { set, stop };
};

let core = null;      // runs while at least one of the two add-ons is on
let users = 0;
const use = part => {
  if (!core) core = startCore();
  core.set(part, true);
  users++;
  return () => {
    core.set(part, false);
    if (--users === 0) { core.stop(); core = null; }
  };
};
window.twrAddons.register('last-departure', 'Last departure', () => use('box'));
window.twrAddons.register('strip-wait', 'Departure wait on the strip', () => use('wait'));
