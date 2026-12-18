// Show the last departure of each runway: callsign, type, speed and wake category, SID and the
// time since the take-off roll began. A new take-off replaces it, it goes away after 5 minutes or with its X.
(() => {
  window.__lastDepStop?.();

  const { isAircraft, el, draggable, speedCategory, inMenu, inDebrief } = window.twrAddons;

  const POS = 'twrAddons:last-departure:pos';
  const SHOW_S = 300;           // simulation seconds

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
    '.twr-ld .twr-x{cursor:pointer;padding:0 .3em;opacity:.7}.twr-ld .twr-x:hover{opacity:1;color:#ff6a6a}');
  document.head.appendChild(css);

  const DEFAULT_POS = { left: '50%', bottom: '70px' };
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
  const seen = new WeakSet();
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

  // ---- take-offs ----
  const known = new WeakMap();  // aircraft -> { rolling, rwy, sid }
  const last = new Map();       // runway -> { cs, type, spd, wake, sid, t0 }
  const rows = new Map();       // runway -> { row, time }
  let lastT = 0;

  const takeoff = (a, rwy, sid, t) => {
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
    wk.className = 'wk';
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
    box.style.display = last.size && !inMenu() && !inDebrief() ? 'flex' : 'none';
  };

  const tick = () => {
    if (inDebrief()) last.clear();     // the session is over
    if (box.nextSibling) document.body.appendChild(box);
    // __simMon.t moves in steps of about a second, the part not yet added is in acc
    const mon = window.__simMon;
    if (typeof mon?.t !== 'number') return;
    const t = mon.t + (mon.acc || 0);
    if (t < lastT - 1) {            // a new game
      last.clear();
      listRef = null;
    }
    lastT = t;
    const list = listRef?.deref();
    if (list) scan(list, t);
    else search();
    render(t);
  };
  const timer = setInterval(tick, 200);

  window.__lastDepStop = () => {
    clearInterval(timer);
    clearTimeout(libTimer);
    unwatch();
    box.remove();
    css.remove();
  };
})();
