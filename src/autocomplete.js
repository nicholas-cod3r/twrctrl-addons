// The rest of a taxi clearance, offered in the command line in a fainter color: once the
// destination is typed ("31L", "GATE R278"), the taxiways of a short and simple way there, and
// after a typed taxiway the ones that follow it. Tab writes them all in, Ctrl+→ only the next word.
// Where the way runs into a runway, "-31L" (the runway is in use) or "CROSS 31L" is written
// between, and the taxi route add-on marks the crossing on the map.
window.twrAddons.register('autocomplete', 'Command autocomplete', () => {
  const { findIcao, loadAirportFile, guard, commandLine, plainKey, el } = window.twrAddons;
  const { strips, aircraftOfStrip, createListWatcher } = window.twrAddons;

  const RELOAD_MS = 3000;
  // an aircraft does not turn sharper than the first angle; where there is no way like that, the
  // second one is tried (the game allows up to 160°)
  const TURN_LIMITS = [100, 150].map(degrees => Math.cos((degrees * Math.PI) / 180));
  // off the line of a stand it may turn sharper: some join the apron at more than a right angle
  const LEAD_TURN = Math.cos((120 * Math.PI) / 180);
  // the lines this much farther than the closest one are still under the aircraft where it starts.
  // One of these is taken instead where the aircraft faces that much closer along it
  const START_SPREAD = 3;
  const START_ANGLE = (20 * Math.PI) / 180;
  const AWAY_COST = 100000; // in metres: more than any way
  // turning off the runway the aircraft is still on both lines where they part, as long as they
  // are this close to each other; the game takes either of them
  const VACATE_SPREAD = 10;
  // what a metre costs on a taxiway that was not typed, before the typed ones are reached: they
  // should be taken only if there is no other way
  const OTHER_COST = 4;
  // what turning off to a taxiway of another letter costs, in metres: the way stays on one (on
  // Alpha) unless that is a long way round
  const CHANGE_COST = 150;
  const STAND_COST = 20; // the lines into and out of the stands are no way through the apron
  // the game wants even a few metres of a taxiway named; only a shorter stretch than this is
  // nothing but the point where two of them meet
  const MIN_PIECE_LENGTH = 1;
  const HOLD_REACH = 400; // a holding point sees its runway this far ahead
  // the holding points this much farther from the threshold than the nearest one are still for the
  // full length of the runway
  const HOLD_SPREAD = 100;
  const MARK_REACH = 8; // the game takes a holding point onto a line this close to it
  const ON_POINT = 2; // a leg running this close by a point of the map goes past it
  const ON_LINE = 0.5; // a node this close to a straight span of another path is a junction on it
  const HOLD_BEHIND = 15; // an aircraft stopped at a holding point may be this far beyond it
  const RUNWAY_HALF_WIDTH = 30; // an aircraft this close to the centre line is on the runway
  const EXIT_REACH = 100; // an exit starts this close to the centre line
  const WATCH_MS = 500;
  // the curves of the paths are cut into straight pieces: an arc at every so much of its angle,
  // a cubic curve into so many
  const ARC_STEP = Math.PI / 18;
  const CURVE_PIECES = 8;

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

  // ---- the runways in use ----
  // The game collects them into a Map of its own, '31L' -> 'ARR', 'DEP' or 'MIXED', anew all the
  // time, and writes "(ACTV ...)" on the airport map by it. It writes only the names that are in
  // view, so the Map itself is taken.
  let inUse = new Map();
  const mapProto = Map.prototype;
  const originalSet = mapProto.set;
  let watching = true;
  const watchedSet = function (key, value) {
    if (watching && (value === 'DEP' || value === 'ARR' || value === 'MIXED')) {
      if (/^\d\d[LRC]?$/.test(key)) inUse = this;
    }
    return originalSet.call(this, key, value);
  };
  mapProto.set = watchedSet;

  // ---- the airport ----
  // in the coordinates of the airport file
  let shift = { x: 0, y: 0 };
  let legs = []; // the straight pieces of the paths, in the directions they may be taken
  let from = new Map(); // node id -> the legs that start there
  let taxiwayNames = new Set(); // the names of the taxiways
  let letters = new Set(); // those that only have numbered pieces
  let holds = []; // the holding points: { point, dir (towards the runway), runway }
  let goals = new Map(); // '31L' -> its holding points
  let stands = new Map(); // 'G150' -> { point }
  let runways = []; // { ends: ['31L', '13R'], points: [a, b], a, b, length }

  let loadedIcao = null;

  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const between = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

  // the point of a leg closest to p: its distance, and how far along the leg it is (0..1)
  const project = (p, { a, b, length }) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length ** 2));
    return { t, off: Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) };
  };

  // the legs running closest by the point (both directions)
  const legsAt = (p, spread = 1) => {
    const found = legs.map(leg => ({ leg, ...project(p, leg) }));
    const best = Math.min(...found.map(f => f.off));
    return found.filter(f => f.off < best + spread);
  };

  const familyOf = name => name.replace(/\d+$/, ''); // A for A7

  // does the line turn sharper anywhere than a taxiway could?
  const isHooked = points =>
    points.slice(2).some((c, i) => {
      const [a, b] = [points[i], points[i + 1]];
      const turn = dot([b[0] - a[0], b[1] - a[1]], [c[0] - b[0], c[1] - b[1]]);
      return turn < TURN_LIMITS[0] * distance(a, b) * distance(b, c);
    });

  // the runway a holding point without a name faces: the first one straight ahead of it
  const runwayAhead = ({ point, dir }) => {
    let best = HOLD_REACH;
    let found;
    for (const runway of runways) {
      const along = [runway.b[0] - runway.a[0], runway.b[1] - runway.a[1]];
      const to = [runway.a[0] - point[0], runway.a[1] - point[1]];
      const cross = dir[0] * along[1] - dir[1] * along[0];
      if (!cross) continue;
      const far = (to[0] * along[1] - to[1] * along[0]) / cross; // from the point to the runway
      const where = (to[0] * dir[1] - to[1] * dir[0]) / cross; // 0..1 between its ends
      if (far > 0 && far < best && where > -0.05 && where < 1.05) {
        best = far;
        found = runway;
      }
    }
    return found;
  };

  // the points of a span of a path from p to q: a straight one, an arc (its bulge is the tangent
  // of a quarter of its angle, positive counterclockwise) or a cubic curve
  const spanPoints = (p, q, span) => {
    const cut = (count, pointAt) =>
      Array.from({ length: count + 1 }, (_, i) => {
        if (!i) return p;
        return i === count ? q : pointAt(i / count);
      });
    if (span?.type === 'arc' && span.bulge) {
      const k = (1 - span.bulge ** 2) / (4 * span.bulge);
      const x = (p[0] + q[0]) / 2 - (q[1] - p[1]) * k; // the centre
      const y = (p[1] + q[1]) / 2 + (q[0] - p[0]) * k;
      const radius = distance([x, y], p);
      const start = Math.atan2(p[1] - y, p[0] - x);
      const sweep = 4 * Math.atan(span.bulge);
      return cut(Math.ceil(Math.abs(sweep) / ARC_STEP), t => [
        x + radius * Math.cos(start + sweep * t),
        y + radius * Math.sin(start + sweep * t)
      ]);
    }
    if (span?.type === 'curve') {
      const { c1, c2 } = span;
      return cut(CURVE_PIECES, t => {
        const u = 1 - t;
        const weights = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3];
        const corners = [p, [c1.x, c1.y], [c2.x, c2.y], q];
        return [0, 1].map(j => weights.reduce((sum, weight, i) => sum + weight * corners[i][j], 0));
      });
    }
    return [p, q];
  };

  // node id -> how many steps along the lead-outs it is from a stand
  const stepsFromStands = data => {
    const next = new Map();
    const link = (u, v) => {
      if (!next.has(u)) next.set(u, []);
      next.get(u)[next.get(u).length] = v;
    };
    for (const path of data.paths) {
      if (path.kind !== 'leadout') continue;
      for (let i = 1; i < path.nodeIds.length; i++) {
        link(path.nodeIds[i - 1], path.nodeIds[i]);
        link(path.nodeIds[i], path.nodeIds[i - 1]);
      }
    }
    const steps = new Map((data.gates || []).map(gate => [gate.nodeId, 0]));
    const queue = [...steps.keys()];
    for (let i = 0; i < queue.length; i++) {
      for (const node of next.get(queue[i]) || []) {
        if (steps.has(node)) continue;
        steps.set(node, steps.get(queue[i]) + 1);
        queue[queue.length] = node;
      }
    }
    return steps;
  };

  // the nodes lying on the span from a to b, in order along it: the paths meet there too, also
  // where the node is not one of this path
  const nodesOn = (nodes, a, b) => {
    const span = { a, b, length: distance(a, b) };
    if (!(span.length > 2 * ON_LINE)) return [];
    const found = [];
    for (const [id, point] of nodes) {
      const { t, off } = project(point, span);
      const inside = Math.min(t, 1 - t) * span.length > ON_LINE;
      if (off < ON_LINE && inside) found[found.length] = { t, node: [id, point] };
    }
    return found.sort((one, other) => one.t - other.t).map(one => one.node);
  };

  // the straight pieces of a path: [[from id, from point], [to id, to point], back]. `back`: it
  // is a lead-out drawn towards its stand
  const piecesOf = (data, path, steps, nodes) => {
    const at = id => [data.nodes[id].x, data.nodes[id].y];
    const pieces = [];
    for (let i = 1; i < path.nodeIds.length; i++) {
      const [first, last] = [path.nodeIds[i - 1], path.nodeIds[i]];
      if (!data.nodes[first] || !data.nodes[last]) continue;
      const points = spanPoints(at(first), at(last), path.spans?.[i - 1]);
      const back = path.kind === 'leadout' && steps.get(last) < steps.get(first);
      const idOf = k => {
        if (!k) return first;
        return k === points.length - 1 ? last : `${path.id}/${i}/${k}`;
      };
      const chain = points.map((point, k) => [idOf(k), point]);
      if (points.length === 2) chain.splice(1, 0, ...nodesOn(nodes, ...points));
      for (let k = 1; k < chain.length; k++) {
        pieces[pieces.length] = [chain[k - 1], chain[k], back];
      }
    }
    return pieces;
  };

  // `pack`: what the game makes of the airport file, its marks in its own coordinates
  const build = (data, pack) => {
    const { points } = pack;
    const at = id => [data.nodes[id].x, data.nodes[id].y];
    // a mark of the game: where it is, and the direction it faces
    const markOf = p => {
      const bearing = (p.protectBearing * Math.PI) / 180;
      return {
        point: [p.x + shift.x, -(p.y + shift.y)],
        dir: [Math.cos(bearing), -Math.sin(bearing)]
      };
    };
    // the one-way marks: they may not be passed in the direction they face
    const closed = points.filter(p => p.kind === 'no_entry').map(markOf);
    const isClosed = leg =>
      closed.some(({ point, dir }) => {
        const { t, off } = project(point, leg);
        return off < ON_POINT && t < 0.999 && dot(leg.dir, dir) > 0;
      });

    const list = [];
    const nodes = new Map();
    const taxiways = new Set();
    const steps = stepsFromStands(data);
    const paths = data.paths.filter(path => path.kind !== 'runway');
    const used = [...new Set(paths.flatMap(path => path.nodeIds))]
      .filter(id => data.nodes[id])
      .map(id => [id, at(id)]);
    for (const path of paths) {
      const name = path.kind === 'taxiway' && path.name ? path.name.toUpperCase() : null;
      const lead = path.kind === 'leadin' || path.kind === 'leadout';
      if (name) taxiways.add(name);
      const pieces = piecesOf(data, path, steps, used);
      if (!pieces.length) continue;
      // some stands are entered round a loop, sharper than an aircraft turns on a taxiway
      const hook = lead && isHooked([pieces[0][0][1], ...pieces.map(piece => piece[1][1])]);
      for (const [start, stop, back] of pieces) {
        // a lead-out only leaves its stand: coming in along it would be from the wrong side.
        // A lead-in goes both ways, backwards it is the pushback
        const outward = back ? [stop, start] : [start, stop];
        const ways = path.kind === 'leadout' ? [outward] : [outward, [stop, start]];
        for (const [[u, a], [v, b]] of ways) {
          const length = distance(a, b);
          if (!length) continue;
          const leg = { index: list.length, v, a, b, length, name, lead, hook, holds: [] };
          leg.dir = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
          if (isClosed(leg)) continue;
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
        .map(gate => [String(gate.label).toUpperCase(), { point: at(gate.nodeId) }])
    );
    const pairs = new Map(); // '31L-13R' -> its runway ends
    for (const end of data.runwayEnds || []) {
      if (!data.nodes[end.nodeId]) continue;
      if (!pairs.has(end.rwy)) pairs.set(end.rwy, []);
      pairs.get(end.rwy)[pairs.get(end.rwy).length] = end;
    }
    runways = [...pairs.values()]
      .filter(pair => pair.length === 2)
      .map(pair => {
        const [a, b] = pair.map(e => at(e.nodeId));
        const ends = pair.map(e => String(e.end).toUpperCase());
        const length = distance(a, b);
        const across = [(a[1] - b[1]) / length, (b[0] - a[0]) / length]; // a unit sideways
        // half the width: by the outline the game draws, if there is one
        const ring = pack.runwayOutlines?.find(one => one.rwy === pair[0].rwy)?.ring;
        const offs = ring?.map(([x, y]) =>
          Math.abs(dot([x + shift.x - a[0], -(y + shift.y) - a[1]], across))
        );
        const half = offs ? Math.max(...offs) : RUNWAY_HALF_WIDTH;
        return { ends, points: [a, b], a, b, length, across, half };
      });

    holds = [];
    for (const p of points.filter(one => one.kind === 'hold')) {
      const hold = markOf(p);
      const names = p.rwy ? p.rwy.toUpperCase().split('-') : [];
      hold.runway =
        (names.length && runways.find(r => names.every(end => r.ends.includes(end)))) ||
        runwayAhead(hold);
      if (!hold.runway) {
        // some marks face away from the runway they guard
        hold.dir = [-hold.dir[0], -hold.dir[1]];
        hold.runway = runwayAhead(hold);
      }
      if (!hold.runway) continue;
      holds[holds.length] = hold;
      // the game bends the nearest line through the point: the legs of that line go past it
      for (const { leg, t, off } of legsAt(hold.point)) {
        if (off < MARK_REACH) leg.holds[leg.holds.length] = { hold, t };
      }
    }
    goals = new Map();
    for (const end of data.runwayEnds || []) {
      if (!data.nodes[end.nodeId]) continue;
      const name = String(end.end).toUpperCase();
      const threshold = at(end.nodeId);
      const sorted = holds
        .filter(hold => hold.runway.ends.includes(name))
        .sort((a, b) => distance(a.point, threshold) - distance(b.point, threshold));
      // the ones for the full length: the intersections further along are not offered
      const far = hold => distance(hold.point, threshold);
      const near = sorted.filter(hold => far(hold) <= far(sorted[0]) + HOLD_SPREAD);
      if (near.length) goals.set(name, near);
    }
  };

  const loadAirport = async () => {
    const icao = findIcao();
    if (!icao || icao === loadedIcao) return;
    loadedIcao = icao;
    try {
      const response = await loadAirportFile(icao, 'aprt');
      if (!response) throw new Error('the airport file is not there');
      const data = await response.json();
      const pack = window.airportProjectToPack(data, icao).metaObj;
      shift = pack.shift; // what the game's coordinates of the aircraft are shifted by
      build(data, pack);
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
    name === word || (letters.has(word) && !!name && familyOf(name) === word);
  const isTaxiway = word => taxiwayNames.has(word) || letters.has(word);

  const positionOf = aircraft => [aircraft.x + shift.x, -(aircraft.y + shift.y)];

  // the runway the aircraft is rolling on (not one it is crossing)
  const runwayUnder = (position, heading) =>
    runways.find(runway => {
      const { t, off } = project(position, runway);
      const along = dot(heading, [runway.b[0] - runway.a[0], runway.b[1] - runway.a[1]]);
      return off < RUNWAY_HALF_WIDTH && t > 0 && t < 1 && Math.abs(along) > 0.7 * runway.length;
    });

  // the first legs of the exit leading off the runway, ahead of the aircraft on it
  const exitLegs = (runway, exit, position, heading) => {
    const offCentre = p => project(p, runway).off;
    const found = legs.filter(
      leg =>
        isWord(leg.name, exit) &&
        offCentre(leg.a) < EXIT_REACH &&
        offCentre(leg.b) > offCentre(leg.a) + 0.01 && // away from it, if only just
        dot([leg.a[0] - position[0], leg.a[1] - position[1]], heading) > 0
    );
    const nearest = Math.min(...found.map(leg => distance(leg.a, position)));
    return found.filter(leg => distance(leg.a, position) < nearest + 1).map(leg => ({ leg, t: 0 }));
  };

  // the exit the game has planned for an aircraft that has landed: by its VACATE command, or the
  // one it picked itself
  const plannedExit = ({ landing, vacateVia }) => {
    const exit = landing?.cmdExit || landing?.exit;
    const name = landing ? !exit?.rwyEnd && (exit?.tag || exit?.name) : vacateVia;
    return name ? String(name).toUpperCase() : null;
  };

  // where the way leaves the runway: at the exit typed first, else at the planned one. The letter
  // of the planned one alone ("Y" for Y5) is what follows it, not another exit
  const offRunway = (aircraft, runway, typed, position, heading) => {
    const planned = plannedExit(aircraft);
    const letter = planned && planned !== typed && familyOf(planned) === typed;
    const own = typed && !letter ? exitLegs(runway, typed, position, heading) : [];
    return own.length || !planned ? own : exitLegs(runway, planned, position, heading);
  };

  // where the way starts: [{ leg, t, cost }]
  const startsOf = (aircraft, exit, turnCos) => {
    const position = positionOf(aircraft);
    const heading = [Math.cos(aircraft.hdg), -Math.sin(aircraft.hdg)];
    const runway = runwayUnder(position, heading);
    if (runway) return offRunway(aircraft, runway, exit, position, heading);
    const aheadOf = found => found.filter(({ leg }) => dot(leg.dir, heading) >= turnCos);
    if (aircraft.landing || aircraft.vacatedFrom) {
      const on = aheadOf(legsAt(position, VACATE_SPREAD));
      if (on.length) return on;
    }
    const closest = legsAt(position);
    const near = aheadOf(closest).length ? aheadOf(closest) : closest;
    // pushed back it may stand between the branches of the line of its stand, the one it faces
    // along a little farther than the other
    const angle = ({ leg }) => Math.acos(Math.max(-1, Math.min(1, dot(leg.dir, heading))));
    const least = found => Math.min(...found.map(angle));
    const wide = aheadOf(legsAt(position, START_SPREAD));
    if (!(least(wide) < least(near) - START_ANGLE)) return near;
    const facing = wide.filter(one => angle(one) <= least(wide) + START_ANGLE);
    // the closest ones are kept for where those lead nowhere
    return facing.concat(near.map(one => ({ ...one, cost: AWAY_COST })));
  };

  // the legs of the shortest way from the starts to one of the ends, along the taxiways of `via`
  // in this order; null if there is none
  const search = (starts, ends, via, turnCos) => {
    const heap = [];
    const done = new Set();
    // step: a leg of the way, met: how many words of `via` it has been along, family: the letter
    // of its last taxiway
    const reach = (leg, length, cost, previous) => {
      let met = previous?.met || 0;
      if (met < via.length && isWord(leg.name, via[met])) met++;
      const family = leg.name ? familyOf(leg.name) : previous?.family;
      const change = previous?.family && family !== previous.family ? CHANGE_COST : 0;
      const other = met < via.length && leg.name && !via.some(word => isWord(leg.name, word));
      const weight = leg.lead ? STAND_COST : other ? OTHER_COST : 1;
      const total = cost + change + length * weight;
      const step = { leg, met, family, length, previous };
      const end = ends.get(leg.index);
      // on the first leg the goal has to be ahead
      if (end !== undefined && met === via.length && end >= 1 - length / leg.length - 0.01) {
        heapAdd(heap, [total - length * weight * (1 - end), { ...step, arrived: true, end }]);
      }
      heapAdd(heap, [total, step]);
    };
    for (const { leg, t, cost = 0 } of starts) reach(leg, leg.length * (1 - t), cost, null);
    while (heap.length) {
      const [cost, step] = heapTake(heap);
      if (step.arrived) {
        const way = [];
        for (let s = step; s; s = s.previous) way.unshift(s);
        return way;
      }
      const key = step.leg.index + ':' + step.met + ':' + step.family;
      if (done.has(key)) continue;
      done.add(key);
      for (const next of from.get(step.leg.v) || []) {
        const turn = dot(step.leg.dir, next.dir);
        // a hooked stand is entered and followed as it is drawn, only not straight back
        const hooked = next.hook && turn > -0.99;
        const off = step.leg.lead && !next.lead;
        const limit = off ? Math.min(turnCos, LEAD_TURN) : turnCos;
        if (turn >= limit || hooked) reach(next, next.length, cost, step);
      }
    }
    return null;
  };

  // the way of the aircraft to the goal of the command along the typed taxiways
  const route = (aircraft, goal, via) => {
    const ends = new Map(); // leg index -> how far along it the goal is
    for (const { point, dir } of goal.points) {
      for (const { leg, t } of legsAt(point)) {
        // a holding point is reached from the taxiway side, facing the runway
        if (!dir || dot(leg.dir, dir) > 0) ends.set(leg.index, t);
      }
    }
    for (const turnCos of TURN_LIMITS) {
      const way = search(startsOf(aircraft, via[0], turnCos), ends, via, turnCos);
      if (way) return way;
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

  // at a gate the aircraft is pushed back first: a taxi way from there would be wrong
  const atGate = aircraft =>
    strips().some(
      strip =>
        strip.dataset.cs === aircraft.cs &&
        strip.querySelector('.strip-pos')?.textContent.startsWith('AT GATE')
    );

  // where the command goes: { points, path: the index of the first taxiway word }
  const destination = words => {
    if (goals.has(words[1])) return { points: goals.get(words[1]), path: 2 };
    if (words[1] === 'GATE' || words[1] === 'STAND') {
      const stand = stands.get(words[2]) || stands.get('G' + words[2]);
      if (stand) return { points: [stand], path: 3 };
    }
    return null;
  };

  // the runway ends named by the ATIS or counted as in use by the game
  const endsInUse = () => {
    const atis = document.getElementById('wxAtisText')?.textContent || '';
    const named = atis.match(/RWYS?\s+\d\d[LRC]?(\s*(,|AND|\/)\s*\d\d[LRC]?)*/g) || [];
    const used = new Set(named.flatMap(text => text.match(/\d\d[LRC]?/g)));
    for (const end of inUse.keys()) used.add(end);
    return used;
  };

  // the word for crossing a runway: hold short of it if it is in use
  const crossingWord = ({ runway, hold }) => {
    const gap = i => distance(runway.points[i], hold.point);
    const end = runway.ends[gap(0) <= gap(1) ? 0 : 1];
    const used = endsInUse();
    return runway.ends.some(one => used.has(one)) ? '-' + end : 'CROSS ' + end;
  };

  // the holding points a step of the way goes past, in order. Not the one the way ends at
  const holdsPassed = (way, index) => {
    const { leg, length, end = 1 } = way[index];
    const last = way.at(-1);
    const goal = between(last.leg.a, last.leg.b, last.end);
    // one at the start of a leg was passed on the leg before, except on the first one
    const begin = index ? Math.min(0.5, leg.length / 2) / leg.length : 1 - length / leg.length;
    const passed = leg.holds
      .filter(({ t }) => t >= begin && t <= end)
      .sort((a, b) => a.t - b.t)
      .map(({ hold }) => hold);
    if (!index) {
      // the aircraft may be stopped just beyond a holding point
      const position = between(leg.a, leg.b, begin);
      const behind = holds.filter(
        ({ point, dir }) =>
          distance(point, position) < HOLD_BEHIND &&
          dot([point[0] - position[0], point[1] - position[1]], leg.dir) < 0 &&
          Math.abs(dot(dir, leg.dir)) > 0.7
      );
      passed.unshift(...behind);
    }
    return passed.filter(hold => distance(hold.point, goal) > MARK_REACH);
  };

  // what a way runs along, in order: { name, last (the index of its last leg) } of a taxiway, and
  // { crossing } where it runs into a runway past a holding point. A stretch that is only a
  // junction does not count, unless it was typed.
  const stretchesOf = (way, via) => {
    const stretches = [];
    const inside = new Map(); // runway -> the crossing the way is in
    for (const [index, { leg, length }] of way.entries()) {
      for (const hold of holdsPassed(way, index)) {
        const inward = dot(leg.dir, hold.dir) > 0;
        const crossing = inside.get(hold.runway);
        if (inward && !crossing) {
          const entry = { runway: hold.runway, hold, index };
          inside.set(hold.runway, entry);
          stretches[stretches.length] = { crossing: entry };
        } else if (!inward && crossing) {
          crossing.leave = { index, point: hold.point };
          inside.delete(hold.runway);
        }
      }
      if (!leg.name) continue;
      const last = stretches.at(-1);
      if (last?.name === leg.name) {
        last.length += length;
        last.last = index;
      } else {
        stretches[stretches.length] = { name: leg.name, length, last: index };
      }
    }
    return stretches.filter(s => s.crossing || s.length > MIN_PIECE_LENGTH || via.includes(s.name));
  };

  // ---- the map ----
  const toGame = ([x, y]) => [x - shift.x, -y - shift.y];
  const endOf = ({ leg, arrived, end }) => (arrived ? between(leg.a, leg.b, end) : leg.b);

  // the points of the way in the coordinates of the game. It starts where the game's own line of
  // the typed command ends: at the leg `first`, or at the aircraft.
  const pointsOf = (aircraft, way, first) => {
    const points = [first ? toGame(way[first].leg.a) : [aircraft.x, aircraft.y]];
    // off a runway the way starts at the beginning of the exit, ahead of the aircraft
    if (!first && way[0].length === way[0].leg.length) points[1] = toGame(way[0].leg.a);
    for (let i = first; i < way.length; i++) points[points.length] = toGame(endOf(way[i]));
    return points;
  };

  // the part of the piece from p to q that is within the width of the runway, else null
  const withinWidth = ({ a, across, half }, p, q) => {
    const at = dot([p[0] - a[0], p[1] - a[1]], across);
    const change = dot([q[0] - p[0], q[1] - p[1]], across);
    if (!change) return Math.abs(at) < half ? [p, q] : null;
    const cuts = [(-half - at) / change, (half - at) / change];
    const start = Math.max(0, Math.min(...cuts));
    const stop = Math.min(1, Math.max(...cuts));
    return start < stop ? [between(p, q, start), between(p, q, stop)] : null;
  };

  // the line of a crossing: the way across the width of the runway, from the holding point on
  const crossingLine = (way, { runway, hold, index, leave }) => {
    const points = [];
    let previous = hold.point;
    for (let i = index; i < way.length; i++) {
      const next = i === leave?.index ? leave.point : endOf(way[i]);
      const part = withinWidth(runway, previous, next);
      if (part) {
        if (!points.length) points[0] = part[0];
        points[points.length] = part[1];
      } else if (points.length) break; // it is over the runway
      if (i === leave?.index) break;
      previous = next;
    }
    return points.map(toGame);
  };

  // what the way still needs after the first `at` words of the command, as a list of words
  // ("CROSS 31L" is one), and how it looks on the map. `letter`: a family typed in place of its
  // pieces. null if it cannot be told.
  const expand = (words, at, letter) => {
    const goal = destination(words.slice(0, at));
    const aircraft = aircraftOf(words[0]);
    if (!goal || !aircraft || atGate(aircraft)) return null;
    // words that are no taxiway (holds short, unfinished ones) do not bind the way
    const typed = words.slice(goal.path, at);
    const taxiways = typed.filter(isTaxiway);
    const via = letter ? [...taxiways, letter] : taxiways;
    const way = route(aircraft, goal, via);
    if (!way) return null;
    const stretches = stretchesOf(way, via);

    // only what follows the taxiway typed last
    const previous = taxiways.at(-1);
    const reached = taxiways.length ? way.findIndex(step => step.met >= taxiways.length) : 0;
    let first = 0;
    if (previous) {
      first = stretches.findIndex(s => s.last >= reached && isWord(s.name, previous)) + 1;
      if (!first) return null;
    }
    if (letter) {
      // the taxiway the aircraft is on need not be written
      const here = way[0].leg.name;
      while (stretches[first]?.name === here && !isWord(here, letter)) first++;
      if (!isWord(stretches[first]?.name, letter)) return null;
    }

    // A crossing is written once: the runway words typed already stand for the crossings of that
    // runway in order, wherever they are among the taxiways. One that is not typed is offered even
    // if it comes before the taxiway typed last: a holding point may be right where that begins
    const written = new Map(); // runway -> how many of its crossings the way has had
    const found = [];
    const crossings = [];
    let last = previous;
    for (const [i, { crossing, name }] of stretches.entries()) {
      if (crossing) {
        const { runway, hold, index } = crossing;
        const nth = written.get(runway) || 0;
        written.set(runway, nth + 1);
        const own = typed.filter(word => runway.ends.includes(word.replace('-', '')))[nth];
        const word = own || crossingWord(crossing);
        if (!own) found[found.length] = word;
        if (index < reached) continue;
        const [x, y] = way[index].leg.dir;
        crossings[crossings.length] = {
          points: crossingLine(way, crossing),
          stop: word.startsWith('-') ? { at: toGame(hold.point), dir: [x, -y] } : null
        };
      } else if (i >= first && name !== last) {
        found[found.length] = name;
        last = name;
      }
    }

    return {
      words: found,
      cs: aircraft.cs,
      points: pointsOf(aircraft, way, reached),
      crossings
    };
  };

  // the offer made of what was found: `typed` is the start of it that is in the line already,
  // `gap` comes before it. { add, next (only its first word), cs, points, crossings }
  const addition = (found, typed, gap = '') => {
    const text = found?.words.join(' ');
    if (!text?.startsWith(typed) || text === typed) return null;
    let end = 0; // of the first word that is not typed in full
    for (const word of found.words) {
      end += (end ? 1 : 0) + word.length;
      if (end > typed.length) break;
    }
    const { cs, points, crossings } = found;
    const add = gap + text.slice(typed.length);
    return { add, next: gap + text.slice(typed.length, end), cs, points, crossings };
  };

  // what can be added after the line as it is now, else null
  const suggest = input => {
    const { value } = input;
    if (input.selectionStart !== value.length) return null; // only at the end of the line
    const words = value.trim().toUpperCase().split(/\s+/);
    const goal = destination(words);
    if (!goal) return null;
    const spaced = /\s$/.test(value);
    const gap = spaced ? '' : ' ';
    const word = words.at(-1);
    const before = words.length - 1;
    // the destination alone: the whole way
    if (words.length === goal.path) return addition(expand(words, words.length), '', gap);
    // after "CROSS" the runway comes
    if (word === 'CROSS') return addition(expand(words, before), spaced ? 'CROSS ' : 'CROSS');
    // a hold short or a crossing that is complete
    const name = word.slice(1);
    const held =
      words.at(-2) === 'CROSS' ||
      (word.startsWith('-') && (taxiwayNames.has(name) || goals.has(name)));
    if (!spaced && !held) {
      // a word being typed: is it the start of what comes here?
      const completed = addition(expand(words, before), word);
      if (completed) return completed;
      // else a letter alone stands for the way along its pieces
      if (letters.has(word)) return addition(expand(words, before, word), word);
    }
    if (!held && !taxiwayNames.has(word)) return null;
    return addition(expand(words, words.length), '', gap);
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
    offered = found && { ...found, value: input.value };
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

  // in the capture phase on window, before the game changes the mirror
  const onInput = guard('autocomplete', e => {
    const input = commandLine();
    if (e.target === input) offer(input);
  });

  // Tab takes the whole offer, Ctrl+→ its next word; without an offer the keys are the game's
  const onKeyDown = guard('autocomplete', e => {
    const input = commandLine();
    if (e.target !== input || offered?.value !== input.value) return;
    const one = e.code === 'ArrowRight' && e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if (!one && !plainKey(e, 'Tab')) return;
    const found = suggest(input); // anew: the aircraft may have moved on since
    if (!found) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    input.value += one ? found.next : found.add;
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
    if (mapProto.set === watchedSet) mapProto.set = originalSet;
    ghost.remove();
    window.twrAddons.taxiPreview = null;
    commandLine()?.style.removeProperty('padding-right');
    window.removeEventListener('input', onInput, true);
    window.removeEventListener('keydown', onKeyDown, true);
  };
});
