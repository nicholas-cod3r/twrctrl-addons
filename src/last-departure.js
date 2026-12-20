// Show the last departure of each runway: callsign, type, speed and wake category, SID and the
// time since the take-off roll began. A new take-off replaces it, it goes away after 5 minutes or
// with its X.
// Also puts the wait until the next possible take-off on the strip of each taxiing departure.
// The two are separate add-ons (the Addons window switches them on and off one by one), but they
// share everything else: the game's aircraft list, the aircraft types, the take-off detection.
// That part runs while at least one of them is on.
const startCore = () => {
  const enabledParts = { box: false, wait: false };
  const { isAircraft, el, draggable, speedCategory, inMenu, inDebrief } = window.twrAddons;

  const Z_TOP = 2147483647;
  const POS = 'twrAddons:last-departure:pos';
  const DEFAULT_POS = { left: '50%', bottom: '10px' };
  const SHOW_S = 300; // simulation seconds
  const GROUP_S = 15; // the timers this close to the shortest one of a runway are shown
  // as the fastest group
  const TICK_MS = 200;
  const LIBRARY_RETRY_MS = 500;
  const SEARCH_MS = 2000; // how long the game's loops are watched
  const SEARCH_RETRY_MS = 1000;
  const ROLL_BACKDATE_MAX_S = 10;

  // ---- state ----
  const aircraftTypes = new Map(); // the game's type name -> { icao, wake, spd }
  const knownAircraft = new WeakMap(); // aircraft -> { rolling, rwy, sid }
  const lastDepartures = new Map(); // runway -> { cs, type, spd, wake, sid, t0 }
  const rowsByRunway = new Map(); // runway -> { row, time }
  const rollsByPair = new Map(); // runway pair -> { cs, type, sid, rwy, t0 }; stays when the box
  // is closed
  const waits = new Map(); // callsign -> { text, title, go, best, rem, pair }
  let lastT = 0;
  let listRef = null;
  let sidNav = null;
  let sidNavIcao = null;

  // the rows use the strip's own parts (.cs .ty .wk .rp), so they look like on the strip
  const css = el(
    'style',
    '',
    `
    .twr-ld .strip {
      cursor: inherit;
      font-size: clamp(var(--tmin), calc(10px * var(--ts) + var(--ta)), var(--tmax));
    }
    .twr-ld .strip-body { display: flex; align-items: center; gap: .6em }
    .twr-ld .strip-body > * { flex-shrink: 0; box-sizing: border-box }
    .twr-ld .cs { width: 7em }
    .twr-ld .ty { width: 5.8em; text-align: center }

    /* the runway first, then the callsign...; the columns have a fixed width, so they line up */
    .twr-ld .rp { display: contents }
    .twr-ld .rp b { display: inline-block; text-align: center; box-sizing: border-box }
    .twr-ld .rp b:first-child { width: 7.5em; flex-shrink: 0 }
    .twr-ld .rp b:last-child { order: -1; width: 3.4em; flex-shrink: 0 }
    .twr-ld .ty[data-spd]::after {
      content: attr(data-spd);
      display: inline-block;
      margin-left: 4px;
      padding: 0 4px;
      border-radius: 3px;
      background: #ffd400;
      color: #000;
      font-weight: bold;
    }
    .twr-ld .twr-t { min-width: 3em; text-align: right; font-variant-numeric: tabular-nums }
    .twr-ld .twr-x { cursor: pointer; padding: 0 .3em; opacity: .7 }
    .twr-ld .twr-x:hover { opacity: 1; color: #ff6a6a }

    /* the wait of a departing aircraft on its own strip
       (inside the status line, on the right: a third line would make the strip taller) */
    .strip .twr-wait {
      margin-left: auto;
      flex-shrink: 0;
      align-self: center;
      display: flex;
      align-items: center;
      justify-content: center;
      height: 17px;
      box-sizing: border-box;
      padding: 0 7px;
      border-radius: 9px;
      background: rgba(255, 92, 92, .2);
      color: #ff6a6a;
      font-weight: bold;
      line-height: 1;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .strip .twr-wait.go {
      width: 17px;
      height: 17px;
      min-width: 0;
      padding: 0;
      border-radius: 50%;
      box-sizing: border-box;
      background: #2ecc71;
    }
    .strip .twr-wait.best { background: rgba(255, 179, 71, .18); color: #ffb347 }`
  );
  document.head.appendChild(css);

  // one panel: the rows below each other, one X for all of them
  const box = el(
    'div',
    `
    position:fixed;transform:translateX(-50%);z-index:${Z_TOP};
    padding:3px 8px;background:rgba(0,0,0,.45);color:var(--text);border-radius:4px;
    white-space:nowrap;cursor:move;user-select:none;touch-action:none;display:none;
    align-items:center;gap:.6em`
  );
  box.className = 'twr-ld';
  box.title = 'Drag to move, double click to put it back to its place';
  Object.assign(box.style, DEFAULT_POS, JSON.parse(localStorage.getItem(POS) || '{}'));
  const rowsBox = el('div', 'display:flex;flex-direction:column');
  const closeButton = el('span', '', '✕');
  closeButton.className = 'twr-x';
  closeButton.title = 'Hide';
  closeButton.onpointerdown = e => e.stopPropagation(); // not a drag of the box
  box.append(rowsBox, closeButton);
  box.ondblclick = () => {
    localStorage.removeItem(POS);
    Object.assign(box.style, DEFAULT_POS);
  };
  document.body.appendChild(box);

  // drag with the mouse, anchored to the centre and bottom of the box
  draggable(box, box, (left, top, start) => {
    const half = box.offsetWidth / 2;
    const x = Math.max(half, Math.min(innerWidth - half, left + start.width / 2));
    const bottom = Math.max(
      0,
      Math.min(innerHeight - box.offsetHeight, innerHeight - top - start.height)
    );
    const pos = { left: x + 'px', bottom: bottom + 'px' };
    localStorage.setItem(POS, JSON.stringify(pos));
    Object.assign(box.style, pos);
  });

  // ---- aircraft types ----
  let typesTimer = null;
  const loadTypes = async () => {
    if (typeof window.loadAircraftLibrary !== 'function') {
      typesTimer = setTimeout(loadTypes, LIBRARY_RETRY_MS);
      return;
    }
    try {
      for (const [name, type] of Object.entries(await window.loadAircraftLibrary())) {
        aircraftTypes.set(name, {
          icao: type.icao || type.codes?.[0] || name,
          wake: type.wake || '',
          spd: speedCategory(type)
        });
      }
    } catch (e) {
      console.warn('last-departure: the aircraft type list could not be loaded', e);
    }
  };
  loadTypes();

  // ---- the game's aircraft list ----
  // The game loops over it all the time: for a moment we watch the loops and collect the lists of
  // aircraft. The game's own is the one where a strip's data-i is the index of its aircraft
  // (the others are copies, sorted differently).
  let searching = false;
  const candidates = new Set(); // weak references
  let seen = new WeakSet(); // renewed at each search, or a list missed once would never be
  // collected again
  const proto = Array.prototype;
  const originalIterator = proto[Symbol.iterator];
  // no for...of over an array in here: it would call this very function again
  function watched() {
    if (!seen.has(this) && this.length && isAircraft(this[0])) {
      seen.add(this);
      candidates.add(new WeakRef(this));
    }
    return originalIterator.call(this);
  }
  const unwatch = () => {
    if (proto[Symbol.iterator] === watched) proto[Symbol.iterator] = originalIterator;
  };
  const search = () => {
    if (searching) return;
    searching = true;
    listRef = null;
    candidates.clear();
    seen = new WeakSet();
    proto[Symbol.iterator] = watched;
    setTimeout(() => {
      unwatch();
      const strips = [...document.querySelectorAll('.strip[data-cs]')];
      let best = null;
      for (const ref of candidates) {
        const list = ref.deref();
        if (!list || (best && list.length <= best.length)) continue;
        const matches = strips.every(
          s => String(list[+s.dataset.i]?.cs).toUpperCase() === s.dataset.cs
        );
        if (strips.length && matches) best = list;
      }
      if (best) listRef = new WeakRef(best);
      candidates.clear();
      setTimeout(
        () => {
          searching = false;
        },
        best ? 0 : SEARCH_RETRY_MS
      );
    }, SEARCH_MS);
  };

  // ---- departure separation: how long the next aircraft has to wait ----
  // A port of the game's own rule (the one that gives the penalty). Counted from the brake release
  // of the previous departure on the runway pair: 2 min; +1 min for each speed group the follower
  // is faster (or 1 min if it is 2+ groups slower); 1 min if the two SIDs part by 45 degrees or
  // more; and the wake time (Super 3 min, Heavy ahead of Medium/Light 2 min, Medium ahead of Light
  // 2 min) if it is longer.
  const BASE_SEPARATION_S = 120;
  const PER_FASTER_GROUP_S = 60;
  const SLOWER_SEPARATION_S = 60; // 2+ speed groups slower
  const DIVERGING_SEPARATION_S = 60;
  const SUPER_WAKE_S = 180;
  const HEAVY_WAKE_S = 120; // heavy ahead of medium / light, medium ahead of light
  const SID_DIVERGE_LIMIT = Math.PI / 4;
  const STRAIGHT_LEG_TOLERANCE = (10 * Math.PI) / 180;
  const SECOND_LEG_LOOKAHEAD_M = 3704; // 2 NM along the first leg
  const M_PER_DEG_LAT = 111320;
  const DEFAULT_MAG_VAR_W = 12;

  const opposite = rwy => {
    const match = /^(\d\d)([LRC]?)$/.exec(rwy);
    if (!match) return rwy;
    const side = { L: 'R', R: 'L', C: 'C', '': '' }[match[2]];
    return String((+match[1] + 18) % 36 || 36).padStart(2, '0') + side;
  };
  const pairKey = rwy => [rwy, opposite(rwy)].sort().join('|');

  // the direction of a SID: where it leaves the runway (first) and where it goes after that
  // (second)
  const makeNav = data => {
    const runways = data.runways || {};
    const waypoints = data.waypoints || {};
    const sids = data.sids || {};
    const origin = Object.values(runways).find(r => r?.thr)?.thr;
    if (!origin) return null;
    const metersPerDegLon = M_PER_DEG_LAT * Math.cos((origin.lat * Math.PI) / 180);
    const toMeters = p => [
      (p.lon - origin.lon) * metersPerDegLon,
      -(p.lat - origin.lat) * M_PER_DEG_LAT
    ];
    const runwayStart = rwy => (runways[rwy]?.thr ? toMeters(runways[rwy].thr) : null);
    const fixPosition = name => (waypoints[name] ? toMeters(waypoints[name]) : null);
    const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
    const magVar = isFinite(+data.rules?.magVarW) ? +data.rules.magVarW : DEFAULT_MAG_VAR_W;
    const courseAngle = course => {
      const radians = ((course - magVar) * Math.PI) / 180;
      return Math.atan2(-Math.cos(radians), Math.sin(radians));
    };
    const towards = (from, to) => Math.atan2(to[1] - from[1], to[0] - from[0]);

    const firstAngle = (id, rwy) => {
      const legs = sids[id]?.legs || [];
      if (legs[0]?.type === 'CA' && isFinite(+legs[0].course)) return courseAngle(+legs[0].course);
      const from = runwayStart(rwy);
      const leg = legs.find(l => l.fix && fixPosition(l.fix));
      return from && leg ? towards(from, fixPosition(leg.fix)) : null;
    };
    const secondAngle = (id, rwy) => {
      const legs = sids[id]?.legs || [];
      const runway = runwayStart(rwy);
      if (legs.length < 2 || !runway) return null;
      let from = runway;
      if (legs[0].type === 'CA') {
        const direction = firstAngle(id, rwy);
        if (direction === null || direction === undefined) return null;
        from = [
          runway[0] + Math.cos(direction) * SECOND_LEG_LOOKAHEAD_M,
          runway[1] + Math.sin(direction) * SECOND_LEG_LOOKAHEAD_M
        ];
      } else if (legs[0].fix && fixPosition(legs[0].fix)) {
        from = fixPosition(legs[0].fix);
      }
      let i = 1;
      while (
        i < legs.length - 1 &&
        legs[i].type === 'CA' &&
        isFinite(+legs[i].course) &&
        isFinite(+legs[0].course) &&
        Math.abs(wrapAngle(((+legs[i].course - +legs[0].course) * Math.PI) / 180)) <=
          STRAIGHT_LEG_TOLERANCE
      ) {
        i++;
      }
      const leg = legs[i];
      if (leg.fix && fixPosition(leg.fix)) return towards(from, fixPosition(leg.fix));
      return isFinite(+leg.course) ? courseAngle(+leg.course) : null;
    };

    const cache = new Map();
    const anglesOf = (id, rwy) => {
      if (!id) return null;
      const key = id + '|' + rwy;
      if (!cache.has(key))
        cache.set(key, { first: firstAngle(id, rwy), second: secondAngle(id, rwy) });
      return cache.get(key);
    };
    // do the two SIDs part by 45 degrees or more?
    return {
      diverge: (prev, next) => {
        const a = anglesOf(prev.sid, prev.rwy);
        const b = anglesOf(next.sid, next.rwy);
        if (a?.first === null || a?.first === undefined) return false;
        if (b?.first === null || b?.first === undefined) return false;
        const firstDiff = Math.abs(wrapAngle(a.first - b.first));
        return (
          firstDiff >= SID_DIVERGE_LIMIT ||
          (firstDiff < SID_DIVERGE_LIMIT &&
            Math.abs(wrapAngle((a.second ?? a.first) - (b.second ?? b.first))) >= SID_DIVERGE_LIMIT)
        );
      }
    };
  };

  // the SIDs come from the airport's navigation file, the same one the game reads
  const loadSidNav = async () => {
    const icao = document.title.match(/^[A-Z]{4}\b/)?.[0]; // not the "TWRC" of the menu title
    if (!icao || icao === sidNavIcao) return;
    sidNavIcao = icao;
    sidNav = null;
    try {
      const airport = (await window.listAirports()).find(
        a => String(a.icao).toUpperCase() === icao
      );
      for (const file of [icao.toLowerCase() + '.anav', icao + '.anav']) {
        const response = await window.airportFetch(airport.dir, file);
        if (!response.ok) continue;
        const data = await response.json();
        if (data?.format === 'anav' && sidNavIcao === icao) sidNav = makeNav(data);
        break;
      }
    } catch (e) {
      console.warn(
        'last-departure: the SID data could not be loaded, the wait ignores diverging SIDs',
        e
      );
    }
  };

  // seconds the follower has to wait after the previous departure's brake release
  const separationSeconds = (prev, next) => {
    const prevType = aircraftTypes.get(prev.type);
    const nextType = aircraftTypes.get(next.type);
    const prevWake = String(prevType?.wake || 'M').toUpperCase();
    const nextWake = String(nextType?.wake || 'M').toUpperCase();
    const faster = (+nextType?.spd || 0) - (+prevType?.spd || 0);
    let seconds;
    let why;
    if (sidNav?.diverge(prev, next)) {
      seconds = DIVERGING_SEPARATION_S;
      why = 'SIDs diverge by 45° or more (' + (prev.sid || '-') + ' / ' + (next.sid || '-') + ')';
    } else if (faster > 0) {
      seconds = BASE_SEPARATION_S + PER_FASTER_GROUP_S * faster;
      why = 'Faster speed group: +' + faster + ' (2 min + ' + faster + ' min)';
    } else if (faster <= -2) {
      seconds = SLOWER_SEPARATION_S;
      why = 'Slower by 2+ speed groups';
    } else {
      seconds = BASE_SEPARATION_S;
      why = 'Base separation (2 min)';
    }
    const wake =
      prevWake === 'J' && nextWake !== 'J'
        ? SUPER_WAKE_S
        : prevWake === 'H' && (nextWake === 'M' || nextWake === 'L')
          ? HEAVY_WAKE_S
          : prevWake === 'M' && nextWake === 'L'
            ? HEAVY_WAKE_S
            : 0;
    const names = { J: 'Super', H: 'Heavy', M: 'Medium', L: 'Light' };
    if (wake > 0 && wake >= seconds) {
      seconds = wake;
      why =
        'Wake turbulence: ' +
        names[prevWake] +
        ' → ' +
        names[nextWake] +
        ' (' +
        wake / 60 +
        ' min)';
    }
    return { seconds, why };
  };

  // ---- take-offs ----
  const recordTakeoff = (aircraft, rwy, sid, t) => {
    rollsByPair.set(pairKey(rwy), { cs: aircraft.cs, type: aircraft.type, sid, rwy, t0: t });
    const type = aircraftTypes.get(aircraft.type);
    lastDepartures.set(rwy, {
      cs: aircraft.cs,
      type: type?.icao ?? aircraft.type,
      spd: type?.spd ?? '?',
      wake: type?.wake ?? '?',
      sid: sid ?? '-',
      t0: t
    });
    rowsByRunway.get(rwy)?.row.remove();
    rowsByRunway.delete(rwy);
  };

  // The game creates the aircraft's takeoff object at the clearance, and sets its rolling flag when
  // the brakes are released: this is when it starts the wake timer and measures the departure
  // interval, so our clock starts there too (not at the clearance, not at the lift-off).
  const scan = (list, t) => {
    for (let i = 0; i < list.length; i++) {
      const aircraft = list[i];
      if (!aircraft || typeof aircraft !== 'object') continue;
      const rolling = !!aircraft.takeoff?.rolling && !aircraft.airborne;
      let known = knownAircraft.get(aircraft);
      // an aircraft first seen in the middle of its roll is not shown: we do not know when it began
      if (!known) {
        known = { rolling, rwy: null, sid: null };
        knownAircraft.set(aircraft, known);
      }
      if (aircraft.depRwy) {
        known.rwy = aircraft.depRwy;
        known.sid = aircraft.sid?.id ?? known.sid;
      }
      // rollT: the seconds since the brake release, so a late look does not shift the clock
      if (rolling && !known.rolling && known.rwy) {
        const rolled = Math.min(aircraft.takeoff.rollT || 0, ROLL_BACKDATE_MAX_S);
        recordTakeoff(aircraft, known.rwy, known.sid, t - rolled);
      }
      known.rolling = rolling;
    }
  };

  const formatMinutesSeconds = s =>
    Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

  const makeRow = (rwy, departure) => {
    const row = el('div', 'display:flex;align-items:center;gap:.8em');
    row.className = 'strip';
    const body = el('div', '');
    body.className = 'strip-body';
    const typeCell = el('span', '', departure.type);
    typeCell.className = 'ty';
    typeCell.dataset.spd = departure.spd;
    const wakeCell = el('span', '', departure.wake);
    // the strip's own red for heavy/super
    wakeCell.className = departure.wake === 'H' || departure.wake === 'J' ? 'wk alert' : 'wk';
    const runwayCell = el('span', '');
    runwayCell.className = 'rp';
    runwayCell.append(el('b', '', departure.sid), el('b', '', rwy));
    const callsignCell = el('span', '', departure.cs);
    callsignCell.className = 'cs';
    body.append(callsignCell, typeCell, wakeCell, runwayCell);
    const time = el('span', '', '');
    time.className = 'twr-t';
    row.append(body, time);
    return { row, time };
  };

  const render = t => {
    for (const [rwy, departure] of lastDepartures) {
      if (t - departure.t0 >= SHOW_S) lastDepartures.delete(rwy);
    }
    for (const [rwy, rowInfo] of rowsByRunway) {
      if (!lastDepartures.has(rwy)) {
        rowInfo.row.remove();
        rowsByRunway.delete(rwy);
      }
    }
    for (const [rwy, departure] of [...lastDepartures].sort(([a], [b]) => a.localeCompare(b))) {
      let rowInfo = rowsByRunway.get(rwy);
      if (!rowInfo) {
        rowInfo = makeRow(rwy, departure);
        rowsByRunway.set(rwy, rowInfo);
      }
      rowsBox.appendChild(rowInfo.row); // keeps the order, does not rebuild the row
      rowInfo.time.textContent = formatMinutesSeconds(Math.max(0, t - departure.t0));
    }
    const visible = enabledParts.box && lastDepartures.size && !inMenu() && !inDebrief();
    box.style.display = visible ? 'flex' : 'none';
  };

  closeButton.onclick = e => {
    e.stopPropagation();
    lastDepartures.clear();
    render(lastT);
  };

  // The strips of the departures that are taxiing or waiting: how long until they could take off if
  // they were the next one (a green mark when they can go now). The game rebuilds its strips all
  // the time, so the marks are put back as soon as the page changes (before it is painted again),
  // or they would blink.
  const showWaits = () => {
    for (const strip of document.querySelectorAll('.strip[data-cs]')) {
      const wait = waits.get(strip.dataset.cs);
      let span = strip.querySelector('.twr-wait');
      if (!wait) {
        span?.remove();
        continue;
      }
      if (!span) {
        span = el('span', '');
        span.className = 'twr-wait';
        (strip.querySelector('.st') || strip.querySelector('.strip-body'))?.appendChild(span);
      }
      if (span.textContent !== wait.text) span.textContent = wait.text;
      if (span.title !== wait.title) span.title = wait.title;
      if (span.classList.contains('go') !== wait.go) span.classList.toggle('go', wait.go);
      if (span.classList.contains('best') !== wait.best) span.classList.toggle('best', wait.best);
    }
  };
  const watcher = new MutationObserver(showWaits);
  watcher.observe(document.body, { childList: true, subtree: true });

  const markWaits = (list, t) => {
    waits.clear();
    // The aircraft cleared for take-off that have not started the roll yet: when they do, they are
    // the new last departure, so the others cannot be green meanwhile. Their roll has not begun,
    // so the whole interval is still ahead of the others (it starts to run down when the roll
    // begins).
    const pending = new Map(); // runway pair -> aircraft
    for (const aircraft of list) {
      if (
        !aircraft ||
        typeof aircraft !== 'object' ||
        !aircraft.depRwy ||
        aircraft.takeoff?.rolling ||
        aircraft.airborne ||
        aircraft.gone
      )
        continue;
      // cleared, in the game's own terms: the take-off object exists, or it is cleared while still
      // taxiing / lining up
      const cleared =
        aircraft.takeoff ||
        aircraft.lineup?.thenTakeoff ||
        aircraft.pendingRwyOp?.op === 'takeoff' ||
        (aircraft.toClearEnd !== null && aircraft.toClearEnd !== undefined);
      if (!cleared) continue;
      const key = pairKey(String(aircraft.depRwy));
      if (!pending.has(key)) pending.set(key, []);
      pending.get(key).push(aircraft);
    }
    for (const strip of document.querySelectorAll('.strip[data-cs]')) {
      const aircraft = list[+strip.dataset.i];
      // only for the ones taxiing or holding (stripTaxi: the game's own flag for the strips of the
      // TAXI column): not at the gate, not while ready to taxi, starting up or pushing back, and
      // not the cleared ones (CLRD)
      const waiting =
        aircraft &&
        String(aircraft.cs).toUpperCase() === strip.dataset.cs &&
        aircraft.depRwy &&
        !aircraft.airborne &&
        !aircraft.takeoff?.rolling &&
        aircraft.stripTaxi &&
        !strip.classList.contains('clr');
      if (!waiting) continue;
      const rwy = String(aircraft.depRwy);
      const key = pairKey(rwy);
      const follower = { type: aircraft.type, sid: aircraft.sid?.id, rwy };
      const previous = rollsByPair.get(key);
      let remaining = 0;
      let title = 'Can take off now';
      if (previous) {
        const need = separationSeconds(previous, follower);
        remaining = previous.t0 + need.seconds - t;
        if (remaining > 0) {
          title = need.seconds + ' s after ' + previous.cs + ' took off\n' + need.why;
        }
      }
      for (const other of pending.get(key) || []) {
        if (other === aircraft) continue;
        const need = separationSeconds(
          { type: other.type, sid: other.sid?.id, rwy: String(other.depRwy) },
          follower
        );
        if (need.seconds > remaining) {
          remaining = need.seconds;
          title = need.seconds + ' s after ' + other.cs + ' starts its take-off roll\n' + need.why;
        }
      }
      waits.set(strip.dataset.cs, {
        text: remaining > 0 ? formatMinutesSeconds(Math.ceil(remaining)) : '',
        title,
        go: remaining <= 0,
        best: false,
        rem: remaining,
        pair: key
      });
    }
    // the fastest group of each runway: the timers within GROUP_S of the shortest one get a
    // stronger look
    const shortest = new Map();
    for (const wait of waits.values()) {
      if (!wait.go)
        shortest.set(wait.pair, Math.min(shortest.get(wait.pair) ?? Infinity, wait.rem));
    }
    for (const wait of waits.values()) {
      wait.best = !wait.go && wait.rem <= shortest.get(wait.pair) + GROUP_S;
    }
    showWaits();
  };

  const tick = () => {
    if (inDebrief()) {
      // the session is over
      lastDepartures.clear();
      rollsByPair.clear();
    }
    if (enabledParts.wait) loadSidNav();
    if (box.nextSibling) document.body.appendChild(box);
    // __simMon.t moves in steps of about a second, the part not yet added is in acc
    const simMon = window.__simMon;
    if (typeof simMon?.t !== 'number') return;
    const t = simMon.t + (simMon.acc || 0);
    if (t < lastT - 1) {
      // a new game
      lastDepartures.clear();
      rollsByPair.clear();
      listRef = null;
    }
    lastT = t;
    let list = listRef?.deref();
    if (list) {
      // the game may have replaced its list: if no strip matches it any more, it is not the game's
      // list, look again
      const strips = document.querySelectorAll('.strip[data-cs]');
      const stale =
        strips.length &&
        ![...strips].some(s => String(list[+s.dataset.i]?.cs).toUpperCase() === s.dataset.cs);
      if (stale) {
        listRef = null;
        list = null;
      }
    }
    if (list) {
      scan(list, t);
      if (enabledParts.wait) markWaits(list, t);
    } else {
      search();
    }
    render(t);
  };
  const timer = setInterval(tick, TICK_MS);

  // switches one of the two parts on or off
  const setPartEnabled = (part, value) => {
    enabledParts[part] = value;
    if (!enabledParts.wait) {
      // the marks on the strips go away at once
      waits.clear();
      showWaits();
    }
    render(lastT);
  };

  const stop = () => {
    clearInterval(timer);
    watcher.disconnect();
    clearTimeout(typesTimer);
    unwatch();
    box.remove();
    css.remove();
    for (const wait of document.querySelectorAll('.twr-wait')) wait.remove();
  };

  return { setPartEnabled, stop };
};

let sharedCore = null; // runs while at least one of the two add-ons is on
let activeParts = 0;
const acquireCore = part => {
  if (!sharedCore) sharedCore = startCore();
  sharedCore.setPartEnabled(part, true);
  activeParts++;
  return () => {
    sharedCore.setPartEnabled(part, false);
    if (--activeParts === 0) {
      sharedCore.stop();
      sharedCore = null;
    }
  };
};
window.twrAddons.register('last-departure', 'Last departure', () => acquireCore('box'));
window.twrAddons.register('strip-wait', 'Departure wait on the strip', () => acquireCore('wait'));
