// Show the last departure of each runway: callsign, type, speed and wake category, SID and the
// time since the take-off roll began. A new take-off replaces it, it goes away after 5 minutes or
// with its X.
// Also puts the wait until the next possible take-off on the strip of each taxiing departure.
// The two are separate add-ons (the Addons window switches them on and off one by one), but they
// share everything else: the game's aircraft list, the aircraft types, the take-off detection.
// That part runs while at least one of them is on.
//
// The file has three parts: the rules (departure separation, SID directions, who waits: plain
// functions of their arguments), the pieces of the screen, and startCore, which watches the game
// and puts the two together.

const { isAircraft, aircraftOfStrip, el, addStyle, draggable } = window.twrAddons;
const { readJson, speedCategory, findIcao, loadAirportFile, inMenu, inDebrief } = window.twrAddons;
const { hookIterator, guard, removeStorage, saveJson } = window.twrAddons;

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

// ---- the rules: departure separation ----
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
const WAKE_NAMES = { J: 'Super', H: 'Heavy', M: 'Medium', L: 'Light' };

const SID_DIVERGE_LIMIT = Math.PI / 4;
const STRAIGHT_LEG_TOLERANCE = (10 * Math.PI) / 180;
const SECOND_LEG_LOOKAHEAD_M = 3704; // 2 NM along the first leg
const M_PER_DEG_LAT = 111320;
const DEFAULT_MAG_VAR_W = 12;

// the opposite end of a runway: 01L -> 19R
const opposite = rwy => {
  const match = /^(\d\d)([LRC]?)$/.exec(rwy);
  if (!match) return rwy;
  const side = { L: 'R', R: 'L', C: 'C', '': '' }[match[2]];
  return String((+match[1] + 18) % 36 || 36).padStart(2, '0') + side;
};
// both ends of a runway count as one: a take-off on either blocks the other
const pairKey = rwy => [rwy, opposite(rwy)].sort().join('|');

const formatMinutesSeconds = s =>
  Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

const isNil = value => value === null || value === undefined;
const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const bearing = (from, to) => Math.atan2(to[1] - from[1], to[0] - from[0]);

// ---- the rules: the direction of a SID ----
// where it leaves the runway (first) and where it goes after that (second)

// nav: { sids, runwayStart(rwy), fixPosition(name), courseAngle(course) }, see createSidNavigator
const firstLegAngle = (nav, id, rwy) => {
  const legs = nav.sids[id]?.legs || [];
  if (legs[0]?.type === 'CA' && isFinite(+legs[0].course)) return nav.courseAngle(+legs[0].course);
  const from = nav.runwayStart(rwy);
  const leg = legs.find(l => l.fix && nav.fixPosition(l.fix));
  return from && leg ? bearing(from, nav.fixPosition(leg.fix)) : null;
};

// the legs after the first one that go on in the same direction do not count as a turn
const isStraightContinuation = (legs, i) =>
  legs[i].type === 'CA' &&
  isFinite(+legs[i].course) &&
  isFinite(+legs[0].course) &&
  Math.abs(wrapAngle(((+legs[i].course - +legs[0].course) * Math.PI) / 180)) <=
    STRAIGHT_LEG_TOLERANCE;

const secondLegAngle = (nav, id, rwy) => {
  const legs = nav.sids[id]?.legs || [];
  const runway = nav.runwayStart(rwy);
  if (legs.length < 2 || !runway) return null;
  let from = runway;
  if (legs[0].type === 'CA') {
    const direction = firstLegAngle(nav, id, rwy);
    if (isNil(direction)) return null;
    from = [
      runway[0] + Math.cos(direction) * SECOND_LEG_LOOKAHEAD_M,
      runway[1] + Math.sin(direction) * SECOND_LEG_LOOKAHEAD_M
    ];
  } else if (legs[0].fix && nav.fixPosition(legs[0].fix)) {
    from = nav.fixPosition(legs[0].fix);
  }
  let i = 1;
  while (i < legs.length - 1 && isStraightContinuation(legs, i)) i++;
  const leg = legs[i];
  if (leg.fix && nav.fixPosition(leg.fix)) return bearing(from, nav.fixPosition(leg.fix));
  return isFinite(+leg.course) ? nav.courseAngle(+leg.course) : null;
};

// do two SIDs ({ first, second } angles) part by 45 degrees or more?
const sidsDiverge = (a, b) => {
  if (isNil(a?.first) || isNil(b?.first)) return false;
  const firstDiff = Math.abs(wrapAngle(a.first - b.first));
  if (firstDiff >= SID_DIVERGE_LIMIT) return true;
  const secondDiff = Math.abs(wrapAngle((a.second ?? a.first) - (b.second ?? b.first)));
  return secondDiff >= SID_DIVERGE_LIMIT;
};

// the SIDs of an airport (its .anav file, the one the game reads): { diverge(prev, next) } with
// prev and next as { sid, rwy }; null if the file has no runway to measure from
const createSidNavigator = data => {
  const runways = data.runways || {};
  const waypoints = data.waypoints || {};
  const origin = Object.values(runways).find(r => r?.thr)?.thr;
  if (!origin) return null;

  // positions in meters from the first runway threshold
  const metersPerDegLon = M_PER_DEG_LAT * Math.cos((origin.lat * Math.PI) / 180);
  const toMeters = p => [
    (p.lon - origin.lon) * metersPerDegLon,
    -(p.lat - origin.lat) * M_PER_DEG_LAT
  ];
  const magVar = isFinite(+data.rules?.magVarW) ? +data.rules.magVarW : DEFAULT_MAG_VAR_W;
  const nav = {
    sids: data.sids || {},
    runwayStart: rwy => (runways[rwy]?.thr ? toMeters(runways[rwy].thr) : null),
    fixPosition: name => (waypoints[name] ? toMeters(waypoints[name]) : null),
    courseAngle: course => {
      const radians = ((course - magVar) * Math.PI) / 180;
      return Math.atan2(-Math.cos(radians), Math.sin(radians));
    }
  };

  const cache = new Map();
  const anglesOf = (id, rwy) => {
    if (!id) return null;
    const key = id + '|' + rwy;
    if (!cache.has(key)) {
      cache.set(key, { first: firstLegAngle(nav, id, rwy), second: secondLegAngle(nav, id, rwy) });
    }
    return cache.get(key);
  };
  return {
    diverge: (prev, next) => sidsDiverge(anglesOf(prev.sid, prev.rwy), anglesOf(next.sid, next.rwy))
  };
};

// ---- the rules: how long the follower has to wait ----

// seconds from the speed groups and the SIDs, and the reason for it
const speedSeparation = (prev, next, faster, nav) => {
  if (nav?.diverge(prev, next)) {
    return {
      seconds: DIVERGING_SEPARATION_S,
      why: `SIDs diverge by 45° or more (${prev.sid || '-'} / ${next.sid || '-'})`
    };
  }
  if (faster > 0) {
    return {
      seconds: BASE_SEPARATION_S + PER_FASTER_GROUP_S * faster,
      why: `Faster speed group: +${faster} (2 min + ${faster} min)`
    };
  }
  if (faster <= -2) return { seconds: SLOWER_SEPARATION_S, why: 'Slower by 2+ speed groups' };
  return { seconds: BASE_SEPARATION_S, why: 'Base separation (2 min)' };
};

// seconds from the wake categories (J super, H heavy, M medium, L light)
const wakeSeparation = (prevWake, nextWake) => {
  if (prevWake === 'J' && nextWake !== 'J') return SUPER_WAKE_S;
  if (prevWake === 'H' && (nextWake === 'M' || nextWake === 'L')) return HEAVY_WAKE_S;
  if (prevWake === 'M' && nextWake === 'L') return HEAVY_WAKE_S;
  return 0;
};

// Seconds the follower has to wait after the previous departure's brake release, and why.
// prev and next: { type, sid, rwy }; types: the game's type name -> { wake, spd }; nav: the
// SID navigator (or null).
const separationSeconds = (prev, next, types, nav) => {
  const prevType = types.get(prev.type);
  const nextType = types.get(next.type);
  const prevWake = String(prevType?.wake || 'M').toUpperCase();
  const nextWake = String(nextType?.wake || 'M').toUpperCase();
  const faster = (+nextType?.spd || 0) - (+prevType?.spd || 0);
  let { seconds, why } = speedSeparation(prev, next, faster, nav);
  const wake = wakeSeparation(prevWake, nextWake);
  if (wake > 0 && wake >= seconds) {
    seconds = wake;
    why = `Wake turbulence: ${WAKE_NAMES[prevWake]} → ${WAKE_NAMES[nextWake]} (${wake / 60} min)`;
  }
  return { seconds, why };
};

// ---- the rules: who waits ----

// cleared, in the game's own terms: the take-off object exists, or it is cleared while still
// taxiing / lining up
const isCleared = aircraft =>
  aircraft.takeoff ||
  aircraft.lineup?.thenTakeoff ||
  aircraft.pendingRwyOp?.op === 'takeoff' ||
  !isNil(aircraft.toClearEnd);

// The aircraft cleared for take-off that have not started the roll yet, by runway pair. When
// they do, they are the new last departure, so the others cannot be green meanwhile. Their roll
// has not begun, so the whole interval is still ahead of the others (it starts to run down when
// the roll begins).
const collectPendingTakeoffs = list => {
  const pending = new Map(); // runway pair -> aircraft
  for (const aircraft of list) {
    const departing =
      aircraft &&
      typeof aircraft === 'object' &&
      aircraft.depRwy &&
      !aircraft.takeoff?.rolling &&
      !aircraft.airborne &&
      !aircraft.gone;
    if (!departing || !isCleared(aircraft)) continue;
    const key = pairKey(String(aircraft.depRwy));
    if (!pending.has(key)) pending.set(key, []);
    pending.get(key).push(aircraft);
  }
  return pending;
};

// Only for the ones taxiing or holding (stripTaxi: the game's own flag for the strips of the TAXI
// column): not at the gate, not while ready to taxi, starting up or pushing back, and not the
// cleared ones (CLRD).
const isWaitingOnStrip = (aircraft, strip) =>
  aircraft.depRwy &&
  !aircraft.airborne &&
  !aircraft.takeoff?.rolling &&
  aircraft.stripTaxi &&
  !strip.classList.contains('clr');

// How long the aircraft would have to wait if it took off next, and why: after the previous
// departure on its runway pair, and after the aircraft cleared for take-off before it.
// previous: { cs, type, sid, rwy, t0 } or undefined; pendingInPair: the aircraft of the pair
// that are cleared for take-off but have not started the roll
const waitForAircraft = ({ aircraft, previous, pendingInPair, t, types, nav }) => {
  const follower = { type: aircraft.type, sid: aircraft.sid?.id, rwy: String(aircraft.depRwy) };
  let remaining = 0;
  let title = 'Can take off now';
  if (previous) {
    const need = separationSeconds(previous, follower, types, nav);
    remaining = previous.t0 + need.seconds - t;
    if (remaining > 0) title = `${need.seconds} s after ${previous.cs} took off\n${need.why}`;
  }
  for (const other of pendingInPair) {
    if (other === aircraft) continue;
    const leader = { type: other.type, sid: other.sid?.id, rwy: String(other.depRwy) };
    const need = separationSeconds(leader, follower, types, nav);
    if (need.seconds > remaining) {
      remaining = need.seconds;
      title = `${need.seconds} s after ${other.cs} starts its take-off roll\n${need.why}`;
    }
  }
  return { remaining, title };
};

// the fastest group of each runway: the timers within GROUP_S of the shortest one get a
// stronger look
const markFastestGroup = waits => {
  const shortest = new Map();
  for (const wait of waits.values()) {
    if (!wait.go) shortest.set(wait.pair, Math.min(shortest.get(wait.pair) ?? Infinity, wait.rem));
  }
  for (const wait of waits.values()) {
    wait.best = !wait.go && wait.rem <= shortest.get(wait.pair) + GROUP_S;
  }
};

// ---- the game's aircraft list: which of the collected lists is the game's own ----
// the longest one in which every strip finds its aircraft (the others are copies, sorted
// differently); candidates: weak references of lists
const pickGameList = (candidates, strips) => {
  let best = null;
  for (const ref of candidates) {
    const list = ref.deref();
    if (!list || (best && list.length <= best.length)) continue;
    if (strips.length && strips.every(strip => aircraftOfStrip(list, strip))) best = list;
  }
  return best;
};

// the game may have replaced its list: if no strip matches it any more, it is not the game's list
const isListStale = (list, strips) =>
  strips.length > 0 && ![...strips].some(strip => aircraftOfStrip(list, strip));

// ---- the pieces of the screen ----

// the rows use the strip's own parts (.cs .ty .wk .rp), so they look like on the strip
const STYLE = `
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
  .strip .twr-wait.best { background: rgba(255, 179, 71, .18); color: #ffb347 }`;

// one panel: the rows below each other, one X for all of them
const createBox = () => {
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
  Object.assign(box.style, DEFAULT_POS, readJson(POS, {}));
  const rowsBox = el('div', 'display:flex;flex-direction:column');
  const closeButton = el('span', '', '✕');
  closeButton.className = 'twr-x';
  closeButton.title = 'Hide';
  closeButton.onpointerdown = e => e.stopPropagation(); // not a drag of the box
  box.append(rowsBox, closeButton);
  box.ondblclick = () => {
    removeStorage(POS);
    Object.assign(box.style, DEFAULT_POS);
  };

  // drag with the mouse, anchored to the centre and bottom of the box
  const move = (left, top, start) => {
    const half = box.offsetWidth / 2;
    const x = Math.max(half, Math.min(innerWidth - half, left + start.width / 2));
    const bottom = Math.max(
      0,
      Math.min(innerHeight - box.offsetHeight, innerHeight - top - start.height)
    );
    Object.assign(box.style, { left: x + 'px', bottom: bottom + 'px' });
  };
  // the place is saved when the drag is over, not at every step of it
  const drop = () => saveJson(POS, { left: box.style.left, bottom: box.style.bottom });
  draggable(box, box, move, undefined, drop);
  return { box, rowsBox, closeButton };
};

// a row of the box, built from the strip's own parts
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

// the wait on a strip: only what changed is written, the game rebuilds the strips all the time
const showWaitOnStrip = (strip, wait) => {
  let span = strip.querySelector('.twr-wait');
  if (!span) {
    span = el('span', '');
    span.className = 'twr-wait';
    (strip.querySelector('.st') || strip.querySelector('.strip-body'))?.appendChild(span);
  }
  if (span.textContent !== wait.text) span.textContent = wait.text;
  if (span.title !== wait.title) span.title = wait.title;
  if (span.classList.contains('go') !== wait.go) span.classList.toggle('go', wait.go);
  if (span.classList.contains('best') !== wait.best) span.classList.toggle('best', wait.best);
};

// ---- the add-on: watches the game, puts the rules and the screen together ----
const startCore = () => {
  const enabledParts = { box: false, wait: false };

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

  const style = addStyle(STYLE);
  const { box, rowsBox, closeButton } = createBox();
  document.body.appendChild(box);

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
  // aircraft, then pickGameList tells which is the game's own.
  let searching = false;
  const candidates = new Set(); // weak references
  let seen = new WeakSet(); // renewed at each search, or a list missed once would never be
  // collected again
  // no for...of over an array in here: it would call this very function again
  const collect = list => {
    if (!seen.has(list) && list.length && isAircraft(list[0])) {
      seen.add(list);
      candidates.add(new WeakRef(list));
    }
  };
  let stopWatching = null;
  const watch = () => {
    stopWatching ??= hookIterator(collect);
  };
  const unwatch = () => {
    stopWatching?.();
    stopWatching = null;
  };
  const search = () => {
    if (searching) return;
    searching = true;
    listRef = null;
    candidates.clear();
    seen = new WeakSet();
    watch();
    setTimeout(() => {
      unwatch();
      const best = pickGameList(candidates, [...document.querySelectorAll('.strip[data-cs]')]);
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

  // the SIDs come from the airport's navigation file, the same one the game reads
  const loadSidNav = async () => {
    const icao = findIcao();
    if (!icao || icao === sidNavIcao) return;
    sidNavIcao = icao;
    sidNav = null;
    try {
      const response = await loadAirportFile(icao, 'anav');
      const data = await response?.json();
      if (data?.format === 'anav' && sidNavIcao === icao) sidNav = createSidNavigator(data);
    } catch (e) {
      console.warn(
        'last-departure: the SID data could not be loaded, the wait ignores diverging SIDs',
        e
      );
    }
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

  // ---- the box ----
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

  // ---- the waits on the strips ----
  // The strips of the departures that are taxiing or waiting: how long until they could take off if
  // they were the next one (a green mark when they can go now). The game rebuilds its strips all
  // the time, so the marks are put back as soon as the page changes (before it is painted again),
  // or they would blink.
  const showWaits = () => {
    for (const strip of document.querySelectorAll('.strip[data-cs]')) {
      const wait = waits.get(strip.dataset.cs);
      if (wait) showWaitOnStrip(strip, wait);
      else strip.querySelector('.twr-wait')?.remove();
    }
  };
  const watcher = new MutationObserver(guard('last-departure', showWaits));
  watcher.observe(document.body, { childList: true, subtree: true });

  const markWaits = (list, t) => {
    waits.clear();
    const pending = collectPendingTakeoffs(list);
    for (const strip of document.querySelectorAll('.strip[data-cs]')) {
      const aircraft = aircraftOfStrip(list, strip);
      if (!aircraft || !isWaitingOnStrip(aircraft, strip)) continue;
      const key = pairKey(String(aircraft.depRwy));
      const { remaining, title } = waitForAircraft({
        aircraft,
        previous: rollsByPair.get(key),
        pendingInPair: pending.get(key) || [],
        t,
        types: aircraftTypes,
        nav: sidNav
      });
      waits.set(strip.dataset.cs, {
        text: remaining > 0 ? formatMinutesSeconds(Math.ceil(remaining)) : '',
        title,
        go: remaining <= 0,
        best: false,
        rem: remaining,
        pair: key
      });
    }
    markFastestGroup(waits);
    showWaits();
  };

  // ---- the clock of the add-on ----
  const forgetDepartures = () => {
    lastDepartures.clear();
    rollsByPair.clear();
  };

  const tick = () => {
    if (inDebrief()) forgetDepartures(); // the session is over
    if (enabledParts.wait) loadSidNav();
    if (box.nextSibling) document.body.appendChild(box);
    // __simMon.t moves in steps of about a second, the part not yet added is in acc
    const simMon = window.__simMon;
    if (typeof simMon?.t !== 'number') return;
    const t = simMon.t + (simMon.acc || 0);
    if (t < lastT - 1) {
      // a new game
      forgetDepartures();
      listRef = null;
    }
    lastT = t;
    let list = listRef?.deref();
    if (list && isListStale(list, document.querySelectorAll('.strip[data-cs]'))) {
      listRef = null;
      list = null;
    }
    if (list) {
      scan(list, t);
      if (enabledParts.wait) markWaits(list, t);
    } else {
      search();
    }
    render(t);
  };
  const timer = setInterval(guard('last-departure', tick), TICK_MS);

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
    style.remove();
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
