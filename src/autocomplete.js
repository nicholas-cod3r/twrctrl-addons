// "31L A" instead of "31L A7 A6 A5 A4 A3 A2": where a letter has no taxiway of its own, only
// numbered pieces (A1, A2, ...), the pieces that the shortest way to the destination runs along are
// offered in the command line, in a fainter color, and Tab writes them in. After a piece (P3) the
// ones that follow it on the way (P2 P1) are offered the same way, and after any taxiway the
// numbered pieces that come next.
// Where the way crosses a runway, "-31L" (the runway is in use) or "CROSS 31L" is written between.
window.twrAddons.register('autocomplete', 'Command autocomplete', () => {
  const { findIcao, loadAirportFile, guard, commandLine, plainKey, el } = window.twrAddons;
  const { strips, aircraftOfStrip, createListWatcher } = window.twrAddons;

  const RELOAD_MS = 3000;
  const MAX_TURN_COS = Math.cos((100 * Math.PI) / 180); // an aircraft cannot turn sharper
  // How much a metre costs on a taxiway that was not typed: before the typed ones are reached
  // they should be taken only if there is no other way; after that the way still stays on them
  // (on Alpha) unless that is a long way round.
  const OTHER_COST_BEFORE = 4;
  const OTHER_COST_AFTER = 2;
  // the lines into and out of the stands are no way through the apron
  const STAND_COST = 20;
  const MIN_PIECE_LENGTH = 10; // a shorter stretch of a piece is only a junction
  const HOLD_REACH = 400; // the holding points of a runway end are this close to its threshold
  const WATCH_MS = 500;
  const RUNWAY_MARGIN = 100; // a way passing this close beyond the end of a runway crosses it too

  // ---- the game's aircraft ----
  // Only the objects of the game's own list are used: it makes copies of them too, and those stay
  // where the aircraft was.
  const watcher = createListWatcher();

  // a strip's data-i is the index of its aircraft in the game's list;
  // shorter lists can hold the same aircraft, the longest one is the game's own
  const findAircraft = (lists, strip) => {
    let found;
    let size = 0;
    for (const list of lists) {
      const aircraft = aircraftOfStrip(list, strip);
      if (list.length > size && aircraft) {
        found = aircraft;
        size = list.length;
      }
    }
    return found;
  };

  const watchList = () => {
    watcher.unwatch();
    const lists = watcher.lists();
    if (strips().some(strip => !findAircraft(lists, strip))) watcher.watch();
  };
  const watchTimer = setInterval(guard('autocomplete', watchList), WATCH_MS);

  // ---- the ACTV marks of the map ----
  // The game writes the name of a runway end on the map, and "(ACTV ...)" under it if the runway
  // is in use. It draws these into a canvas of its own that is not on the page, and only when the
  // map changes, so the calls of every canvas are watched and the last state is kept.
  const marked = new Map(); // '31L' -> is it marked
  let runwayLabel = null; // the runway name drawn last: { end, x }
  const canvasProto = CanvasRenderingContext2D.prototype;
  const originalFillText = canvasProto.fillText;
  let watching = true;
  const watchedFillText = function (...args) {
    originalFillText.apply(this, args);
    if (!watching) return;
    const [text, x] = args;
    if (/^\d\d[LRC]?$/.test(text)) {
      runwayLabel = { end: text, x };
      marked.set(text, false);
    } else if (runwayLabel?.x === x && String(text).startsWith('(ACTV')) {
      marked.set(runwayLabel.end, true);
    }
  };
  canvasProto.fillText = watchedFillText;

  // ---- the airport ----
  // in the coordinates of the airport file
  let shift = { x: 0, y: 0 };
  let legs = []; // the straight pieces of the paths, each in both directions
  let from = new Map(); // node id -> the legs that start there
  let taxiwayNames = new Set(); // the names of the taxiways
  let letters = new Set(); // those that only have numbered pieces
  let holds = new Map(); // '31L' -> [[x, y], ...]
  let stands = new Map(); // 'G150' -> [x, y]
  let runways = []; // { ends: ['31L', '13R'], points: [[x, y], [x, y]] }
  let loadedIcao = null;

  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  // the point of a leg closest to p: its distance, and how far along the leg it is (0..1)
  const project = (p, { a, b, length }) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length ** 2));
    return { t, off: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) };
  };

  // the legs running closest by the point (both directions)
  const legsAt = p => {
    const found = legs.map(leg => ({ leg, ...project(p, leg) }));
    const best = Math.min(...found.map(f => f.off));
    return found.filter(f => f.off < best + 1);
  };

  // does the line turn sharper anywhere than a taxiway could?
  const isHooked = points =>
    points.slice(2).some((c, i) => {
      const [a, b] = [points[i], points[i + 1]];
      const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
      return dot < MAX_TURN_COS * distance(a, b) * distance(b, c);
    });

  const build = data => {
    const at = id => [data.nodes[id].x, data.nodes[id].y];
    const list = [];
    const nodes = new Map();
    const taxiways = new Set();
    for (const path of data.paths) {
      if (path.kind === 'runway') continue;
      const name = path.kind === 'taxiway' && path.name ? path.name.toUpperCase() : null;
      const lead = path.kind === 'leadin' || path.kind === 'leadout';
      if (name) taxiways.add(name);
      // some stands are entered round a loop, sharper than an aircraft turns on a taxiway
      const hook = lead && isHooked(path.nodeIds.filter(id => data.nodes[id]).map(at));
      for (let i = 1; i < path.nodeIds.length; i++) {
        const ends = [path.nodeIds[i - 1], path.nodeIds[i]];
        if (!ends.every(id => data.nodes[id])) continue;
        // a lead-out only leaves its stand: coming in along it would be from the wrong side.
        // A lead-in goes both ways, backwards it is the pushback
        const ways = path.kind === 'leadout' ? [ends] : [ends, [ends[1], ends[0]]];
        for (const [u, v] of ways) {
          const a = at(u);
          const b = at(v);
          const length = distance(a, b);
          if (!length) continue;
          const leg = { index: list.length, v, a, b, length, name, lead, hook };
          leg.dir = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
          list[list.length] = leg;
          if (!nodes.has(u)) nodes.set(u, []);
          nodes.get(u)[nodes.get(u).length] = leg;
        }
      }
    }
    legs = list;
    from = nodes;
    taxiwayNames = taxiways;
    letters = new Set();
    for (const name of taxiwayNames) {
      const match = name.match(/^([A-Z]{1,2})\d+$/);
      if (match && !taxiwayNames.has(match[1])) letters.add(match[1]);
    }
    stands = new Map(
      (data.gates || [])
        .filter(gate => data.nodes[gate.nodeId])
        .map(gate => [String(gate.label).toUpperCase(), at(gate.nodeId)])
    );
    const pairs = new Map(); // '31L-13R' -> its runway ends
    for (const end of data.runwayEnds || []) {
      if (!data.nodes[end.nodeId]) continue;
      if (!pairs.has(end.rwy)) pairs.set(end.rwy, []);
      pairs.get(end.rwy)[pairs.get(end.rwy).length] = end;
    }
    runways = [...pairs.values()]
      .filter(pair => pair.length === 2)
      .map(pair => ({
        ends: pair.map(e => String(e.end).toUpperCase()),
        points: pair.map(e => at(e.nodeId))
      }));
    holds = new Map();
    const marks = (data.polygons || []).filter(p => p.surface === 'markHold' && p.rwy);
    for (const end of data.runwayEnds || []) {
      if (!data.nodes[end.nodeId]) continue;
      const threshold = at(end.nodeId);
      const points = marks
        .filter(mark => mark.rwy === end.rwy)
        .map(mark => {
          const [first, last] = [mark.pts[0], mark.pts.at(-1)];
          return [(first.x + last.x) / 2, (first.y + last.y) / 2];
        })
        .sort((a, b) => distance(a, threshold) - distance(b, threshold));
      // the ones near the threshold, else the nearest one
      const near = points.filter((p, i) => !i || distance(p, threshold) < HOLD_REACH);
      if (near.length) holds.set(String(end.end).toUpperCase(), near);
    }
  };

  const loadAirport = async () => {
    const icao = findIcao();
    if (!icao || icao === loadedIcao) return;
    loadedIcao = icao;
    marked.clear();
    try {
      const response = await loadAirportFile(icao, 'aprt');
      if (!response) throw new Error('the airport file is not there');
      const data = await response.json();
      // what the game's coordinates of the aircraft are shifted by
      shift = window.airportProjectToPack(data, icao).metaObj.shift;
      build(data);
    } catch (e) {
      console.warn('autocomplete: the airport could not be loaded', e);
    }
  };
  loadAirport();
  const timer = setInterval(loadAirport, RELOAD_MS);

  // ---- the shortest way ----
  // a binary heap of [cost, item], the cheapest first
  const heapAdd = (heap, entry) => {
    let i = heap.length;
    while (i && heap[(i - 1) >> 1][0] > entry[0]) {
      heap[i] = heap[(i - 1) >> 1];
      i = (i - 1) >> 1;
    }
    heap[i] = entry;
  };
  const heapTake = heap => {
    const top = heap[0];
    const last = heap.pop();
    let i = 0;
    while (2 * i + 1 < heap.length) {
      let child = 2 * i + 1;
      if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++;
      if (heap[child][0] >= last[0]) break;
      heap[i] = heap[child];
      i = child;
    }
    if (heap.length) heap[i] = last;
    return top;
  };

  // is the taxiway the word of the command? (a letter stands for all its pieces)
  const isWord = (name, word) =>
    name === word || (letters.has(word) && name?.replace(/\d+$/, '') === word);

  // the legs of the shortest way from the aircraft to one of the goal points, along the taxiways
  // of `via` in this order; null if there is none
  const route = (aircraft, goals, via) => {
    const start = [aircraft.x + shift.x, -(aircraft.y + shift.y)];
    const heading = [Math.cos(aircraft.hdg), -Math.sin(aircraft.hdg)];
    const ends = new Map(); // leg index -> how far along it the goal is
    for (const goal of goals) {
      for (const { leg, t } of legsAt(goal)) ends.set(leg.index, t);
    }
    const heap = [];
    const done = new Set();
    // step: a leg of the way, met: how many words of `via` it has been along
    const reach = (leg, met, length, cost, previous) => {
      const now = met < via.length && isWord(leg.name, via[met]) ? met + 1 : met;
      const other = leg.name && !via.some(word => isWord(leg.name, word));
      const weight = now < via.length ? OTHER_COST_BEFORE : OTHER_COST_AFTER;
      const total = cost + length * (leg.lead ? STAND_COST : other ? weight : 1);
      const step = { leg, met: now, length, previous };
      const end = ends.get(leg.index);
      if (end !== undefined && now === via.length) {
        heapAdd(heap, [total - length * (1 - end), { ...step, arrived: true, end }]);
      }
      heapAdd(heap, [total, step]);
    };
    const near = legsAt(start);
    const ahead = near.filter(
      ({ leg }) => leg.dir[0] * heading[0] + leg.dir[1] * heading[1] >= MAX_TURN_COS
    );
    for (const { leg, t } of ahead.length ? ahead : near) {
      reach(leg, 0, leg.length * (1 - t), 0, null);
    }
    while (heap.length) {
      const [cost, step] = heapTake(heap);
      if (step.arrived) {
        const way = [];
        for (let s = step; s; s = s.previous) way.unshift(s);
        return way;
      }
      const key = step.leg.index + ':' + step.met;
      if (done.has(key)) continue;
      done.add(key);
      for (const next of from.get(step.leg.v) || []) {
        const turn = step.leg.dir[0] * next.dir[0] + step.leg.dir[1] * next.dir[1];
        // a hooked stand is entered and followed as it is drawn, only not straight back
        const hooked = next.hook && turn > -0.99;
        if (turn >= MAX_TURN_COS || hooked) reach(next, step.met, next.length, cost, step);
      }
    }
    return null;
  };

  // ---- the command ----
  // the aircraft of the callsign, which may be typed in part if only one strip starts with it
  const aircraftOf = word => {
    const all = strips();
    const starting = all.filter(strip => strip.dataset.cs.startsWith(word));
    const strip =
      all.find(one => one.dataset.cs === word) ||
      (starting.every(one => one.dataset.cs === starting[0]?.dataset.cs) && starting[0]);
    return strip ? findAircraft(watcher.lists(), strip) : null;
  };

  // which side of the runway the point is (-1 or 1); 0 on its line or far beyond its ends
  const side = ([x, y], { points: [a, b] }) => {
    const length = distance(a, b);
    const dx = (b[0] - a[0]) / length;
    const dy = (b[1] - a[1]) / length;
    const along = (x - a[0]) * dx + (y - a[1]) * dy;
    if (along < -RUNWAY_MARGIN || along > length + RUNWAY_MARGIN) return 0;
    const off = (x - a[0]) * dy - (y - a[1]) * dx;
    return Math.abs(off) < 1 ? 0 : Math.sign(off);
  };

  // what a way runs along, in order: { name } of a taxiway (a stretch that is only a junction
  // does not count; `last` is the index of its last leg), and { runway, point } where it crosses
  const stretchesOf = way => {
    const stretches = [];
    const sides = new Map(); // runway -> the side the way was last on
    for (const [index, { leg, length }] of way.entries()) {
      if (leg.name) {
        const last = stretches.at(-1);
        if (last?.name === leg.name) {
          last.length += length;
          last.last = index;
        } else {
          stretches[stretches.length] = { name: leg.name, length, last: index };
        }
      }
      for (const runway of runways) {
        const before = side(leg.a, runway) || sides.get(runway);
        const now = side(leg.b, runway);
        if (before && now && before !== now) {
          stretches[stretches.length] = { runway, point: leg.b };
        }
        if (now || before) sides.set(runway, now || before);
      }
    }
    return stretches.filter(s => s.runway || s.length > MIN_PIECE_LENGTH);
  };

  // the runway ends named by the ATIS or marked ACTV on the map
  const endsInUse = () => {
    const atis = document.getElementById('wxAtisText')?.textContent || '';
    const named = atis.match(/RWYS?\s+\d\d[LRC]?(\s*(,|AND|\/)\s*\d\d[LRC]?)*/g) || [];
    const used = new Set(named.flatMap(text => text.match(/\d\d[LRC]?/g)));
    for (const [end, active] of marked) {
      if (active) used.add(end);
    }
    return used;
  };

  // the words for crossing a runway: hold short of it if it is in use
  const crossing = ({ runway, point }) => {
    const gap = i => distance(runway.points[i], point);
    const end = runway.ends[gap(0) <= gap(1) ? 0 : 1];
    const used = endsInUse();
    return runway.ends.some(one => used.has(one)) ? ['-' + end] : ['CROSS', end];
  };

  // where the command goes: { points, path: the index of the first taxiway word }
  const destination = words => {
    if (holds.has(words[1])) return { points: holds.get(words[1]), path: 2 };
    if (words[1] === 'GATE' || words[1] === 'STAND') {
      const label = words[2];
      const point = stands.get(label) || stands.get('G' + label);
      if (point) return { points: [point], path: 3 };
    }
    return null;
  };

  // the points of a way up to the end of its leg `last`, in the coordinates of the game. It
  // starts where the game's own line of the typed command ends: where the way reaches the last of
  // the `typed` taxiways, or at the aircraft if there is none.
  const pointsOf = (aircraft, way, typed, last) => {
    const toGame = ([x, y]) => [x - shift.x, -y - shift.y];
    const first = typed ? way.findIndex(step => step.met >= typed) : 0;
    const points = [first > 0 ? toGame(way[first].leg.a) : [aircraft.x, aircraft.y]];
    for (const { leg, arrived, end } of way.slice(Math.max(first, 0), last + 1)) {
      const t = arrived ? end : 1;
      points[points.length] = toGame([
        leg.a[0] + (leg.b[0] - leg.a[0]) * t,
        leg.a[1] + (leg.b[1] - leg.a[1]) * t
      ]);
    }
    return points;
  };

  // the pieces for the letter at words[at]: { words, cs, points (the way to their end) }, null if
  // they cannot be told. Without a letter: the pieces that come next, whatever their letter is
  const expand = (words, at, letter) => {
    const goal = destination(words);
    const aircraft = aircraftOf(words[0]);
    if (!goal || !aircraft || at < goal.path || (letter && !letters.has(letter))) return null;
    // words that are no taxiway (holds short, unfinished ones) do not bind the way
    const via = words.slice(goal.path).filter(word => taxiwayNames.has(word) || letters.has(word));
    const way = route(aircraft, goal.points, via);
    if (!way) return null;
    // only what follows the taxiway typed before directly: skipping one in between would give
    // a command that does not hold together
    const stretches = stretchesOf(way);
    const previous = words.slice(goal.path, at).findLast(word => via.includes(word));
    let first = letter ? stretches.findIndex(s => isWord(s.name, letter)) : -1;
    if (previous) {
      const last = stretches.findLastIndex(s => isWord(s.name, previous));
      if (last < 0) return null;
      first = last + 1;
    } else if (!letter) {
      return null;
    } else if (stretches[first - 1]?.runway) {
      first--;
    }
    if (first < 0) return null;
    const family =
      letter ||
      stretches
        .slice(first)
        .find(s => s.name)
        ?.name.replace(/\d+$/, '');
    if (!letters.has(family)) return null;
    // a runway crossing typed already, after that taxiway, is not written again
    const typed = words.slice(previous ? words.lastIndexOf(previous, at - 1) + 1 : goal.path, at);
    const result = [];
    let crossings = [];
    let last = previous;
    let lastLeg = 0;
    for (const stretch of stretches.slice(first)) {
      if (stretch.runway) {
        const done = stretch.runway.ends.some(
          end => typed.includes(end) || typed.includes('-' + end)
        );
        if (!done) crossings = crossing(stretch);
      } else if (!isWord(stretch.name, family)) {
        break;
      } else {
        // a crossing is only written with what follows it
        for (const word of crossings) result[result.length] = word;
        if (stretch.name !== last) result[result.length] = stretch.name;
        crossings = [];
        last = stretch.name;
        lastLeg = stretch.last;
      }
    }
    if (!result.length) return null;
    return {
      words: result,
      letter: family,
      cs: aircraft.cs,
      points: pointsOf(
        aircraft,
        way,
        words.slice(goal.path, at).filter(word => via.includes(word)).length,
        lastLeg
      )
    };
  };

  // ---- the command line ----
  // the letter written out last: how many words stand before it, and the words put in its place
  let written = null;

  // a word typed after the written pieces tells better where they have to end
  const adjust = input => {
    if (!written) return;
    const words = input.value.trim().toUpperCase().split(/\s+/);
    const { at, letter, names } = written;
    if (names.some((name, i) => words[at + i] !== name)) {
      written = null;
      return;
    }
    const after = words.slice(at + names.length);
    if (!after.length) return;
    const short = [...words.slice(0, at), letter, ...after];
    const better = expand(short, at, letter)?.words;
    if (!better || better.join(' ') === names.join(' ')) return;
    const space = /\s$/.test(input.value) ? ' ' : '';
    input.value = [...words.slice(0, at), ...better, ...after].join(' ') + space;
    written = { at, letter, names: better };
  };

  // what can be added after the line as it is now: { add, at, letter, words, cs, points }, else
  // null
  const suggest = input => {
    const { value } = input;
    if (input.selectionStart !== value.length) return null; // only at the end of the line
    const words = value.trim().toUpperCase().split(/\s+/);
    const word = words.at(-1);
    const spaced = /\s$/.test(value);
    // a letter being typed: its pieces, the first of which starts with what was typed
    if (!spaced && letters.has(word)) {
      const found = expand(words, words.length - 1, word);
      if (!found) return null;
      const add = found.words.join(' ').slice(word.length);
      return { ...found, at: words.length - 1, add };
    }
    // after a taxiway: what comes next, first the further pieces of the same letter
    const at = words.length;
    const piece = word.match(/^([A-Z]{1,2})\d+$/)?.[1];
    const after = ['CROSS', '-'].some(start => word.startsWith(start)) || /^\d/.test(word);
    if (!after && !taxiwayNames.has(word)) return null;
    let found = letters.has(piece) && expand([...words, piece], at, piece);
    if (!found) {
      // asked again with the letter, so the way stays on it as if it had been typed
      const next = expand(words, at);
      found = next && expand([...words, next.letter], at, next.letter);
    }
    if (!found) return null;
    return { ...found, at, add: (spaced ? '' : ' ') + found.words.join(' ') };
  };

  // ---- the offer ----
  // drawn after the typed text in the game's mirror of the command line, in the game's own class
  // for faint text
  const mirror = document.getElementById('cmdMirror');
  const ghost = el('span', '', '', { className: 'ghost' });
  let offered = null; // the line the offer is for, and the added text
  let computedFor = null; // the line the offer was last looked for

  // near the end of the field the offer would not be seen: that much room is left empty on the
  // right of the input, so the line scrolls to the left, and the mirror with it
  const makeRoom = input => {
    const width = ghost.isConnected ? Math.min(ghost.offsetWidth, input.offsetWidth * 0.8) : 0;
    const overflows = width && mirror.scrollWidth > mirror.clientWidth;
    if (!overflows && !input.style.paddingRight) return;
    input.style.paddingRight = overflows ? `${Math.ceil(width)}px` : '';
    input.scrollLeft = input.scrollWidth;
    mirror.scrollLeft = input.scrollLeft;
  };

  const compute = input => {
    computedFor = input.value;
    const found = suggest(input);
    offered = found && {
      value: input.value,
      add: found.add,
      cs: found.cs,
      points: found.points
    };
  };
  const showOffer = () => {
    const input = commandLine();
    if (!input || !mirror) return;
    // the game may change the line without an input event (a pick from its list)
    if (input.value !== computedFor) compute(input);
    if (offered?.value !== input.value) {
      ghost.remove();
    } else {
      if (ghost.textContent !== offered.add) ghost.textContent = offered.add;
      if (mirror.lastChild !== ghost) mirror.append(ghost);
    }
    // the taxi route add-on draws the way of the offer on the map
    window.twrAddons.taxiPreview = offered?.value === input.value ? offered : null;
    makeRoom(input);
  };
  // the game writes the mirror anew, also without anything being typed
  const mirrorWatcher = new MutationObserver(guard('autocomplete', showOffer));
  if (mirror) mirrorWatcher.observe(mirror, { childList: true });

  const offer = input => {
    compute(input);
    showOffer();
  };
  // the aircraft moves on while the line stays the same
  const refreshTimer = setInterval(
    guard('autocomplete', () => {
      if (offered) offer(commandLine());
    }),
    WATCH_MS
  );

  // in the capture phase on window: the game then reads the line already corrected
  const onInput = guard('autocomplete', e => {
    const input = commandLine();
    if (e.target !== input) return;
    if (!/^delete/.test(e.inputType || '')) adjust(input);
    offer(input);
  });

  // Tab takes the offer; without one it is left to the game
  const onKeyDown = guard('autocomplete', e => {
    const input = commandLine();
    if (e.target !== input || !plainKey(e, 'Tab') || offered?.value !== input.value) return;
    const found = suggest(input); // anew: the aircraft may have moved on since
    if (!found) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    input.value += found.add;
    written = { at: found.at, letter: found.letter, names: found.words };
    offered = null;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  window.addEventListener('input', onInput, true);
  window.addEventListener('keydown', onKeyDown, true);

  return () => {
    clearInterval(timer);
    clearInterval(watchTimer);
    clearInterval(refreshTimer);
    watcher.unwatch();
    mirrorWatcher.disconnect();
    watching = false;
    // if something else wrapped it after us, ours stays as a harmless pass-through
    if (canvasProto.fillText === watchedFillText) canvasProto.fillText = originalFillText;
    ghost.remove();
    window.twrAddons.taxiPreview = null;
    commandLine()?.style.removeProperty('padding-right');
    window.removeEventListener('input', onInput, true);
    window.removeEventListener('keydown', onKeyDown, true);
  };
});
