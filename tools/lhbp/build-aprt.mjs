// Builds airports/lhbp/lhbp.aprt (the ground layout of the game: taxi graph, gates, runways) from
// OpenStreetMap (tools/lhbp/data/osm-aeroway.json, (c) OpenStreetMap contributors, ODbL) and the
// runway thresholds of the AIP.
//
//   node tools/lhbp/build-aprt.mjs
//
// The format is the one of the game's LSZH.aprt (version 2), whose editor is not available: only
// what the game needs to run is made (the graph with straight segments, gates, the runway
// markers). The curves between the taxiways (fillets) and the jet bridges are left out.
// The gates come from the OSM stands; their zones are the aprons they lie on, their sizes are an
// estimate. Both have to be checked against the AIP parking charts (AD 2-LHBP-PDC).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OSM = join(HERE, 'data', 'osm-aeroway.json');
const AIP_STANDS = join(HERE, 'data', 'aip-stands.json');
const OSM_LANDSIDE = join(HERE, 'data', 'osm-landside.json'); // service roads around the control tower (highway ways, not in the aeroway query)
const OSM_T1 = join(HERE, 'data', 'osm-terminal1.json'); // relation 8557242: the main building of Terminal 1 (a multipolygon, not in the aeroway query)
const OUT = join(HERE, '..', '..', 'airports', 'lhbp', 'lhbp.aprt');

// ---- projection: meters east (x) and north (y) of the aerodrome reference point ----
const LAT0 = 47 + 26 / 60 + 12 / 3600; // AD 2.2: N47 26 12
const LON0 = 19 + 15 / 60 + 40 / 3600; // E019 15 40
const M_PER_DEG = 111320;
const COS0 = Math.cos((LAT0 * Math.PI) / 180);
const toXY = (lat, lon) => ({ x: (lon - LON0) * COS0 * M_PER_DEG, y: (lat - LAT0) * M_PER_DEG });
const r3 = n => Math.round(n * 1000) / 1000;

// the thresholds of the AIP (AD 2.12)
const dms = (d, m, s) => d + m / 60 + s / 3600;
const THR = {
  '13R': toXY(dms(47, 26, 55.34), dms(19, 13, 14.73)),
  '31L': toXY(dms(47, 25, 49.71), dms(19, 15, 0.89)),
  '13L': toXY(dms(47, 26, 43.52), dms(19, 15, 27.18)),
  '31R': toXY(dms(47, 25, 22.62), dms(19, 17, 37.88))
};
const RUNWAYS = [
  { name: '31L-13R', a: '31L', b: '13R' },
  { name: '31R-13L', a: '31R', b: '13L' }
];
const THRESHOLD_SETBACK_M = 8; // the threshold (runway end node) lies this far inside the end of the runway
const TDZ_M = 400; // the touchdown marker, like the LSZH's
const RUNWAY_OUTLINE_HALF_WIDTH = 30;

// ---- tolerances of the network building (meters) ----
const MERGE_M = 0.8; // nodes closer than this are one node
const SNAP_TAXI_M = 10; // a free end of a taxiway within this of another taxiway joins it
const SNAP_RUNWAY_M = 45; // ... of a runway centerline (the OSM taxiways may stop at the edge)
const TOUCH_M = 1.5; // a vertex this close to another line is a junction
const STAND_MAX_M = 220; // a stand farther from every taxiway is left out
const STAND_REUSE_NODE_M = 3;
const STAND_MERGE_M = 32; // gates closer than this are one
const STAND_AIP_CLEAR_M = 16; // and this close to another AIP stand it is left out
const RUNWAY_PAVEMENT_WIDTH = 50;
const RUNWAY_BAND_BACK_M = 16; // ... and this far back under the runway, so no dark corners are left beside it
const RUNWAY_BAND_M = 6; // a strip of taxiway-coloured paving across each runway end, beyond the white outline
const RUNWAY_OVERRUN_M = 66; // the frame reaches this far beyond each runway end (the dark pad is 60 m long after the band)
const RUNWAY_FRAME_WIDTH = 68; // the darker grey frame around the runway (the pavement is 50 m wide)
// Where the STOP bars (and the dotted hold lines of Y and Z) are on the ADC chart (AD 2-LHBP-ADC-1):
// read off the picture and converted to local metres with a fit on the four runway thresholds
// (data/adc-holds.json, taxiway name -> [x, y]). Each is snapped to the taxiway of that name.
const ADC_HOLDS = join(HERE, 'data', 'adc-holds.json');
const HOLD_MARK_HALF_M = 24; // and reaches this far to each side of the taxiway centre line
// Gates are the stands of the Terminal 2 piers and walls that have a boarding bridge (PDC-2).
// The cargo stands C1-C4 are stands: there is no building, though they are pushed back too.
const GATE_STANDS = new Set(['31', '32', '33', '34', '35', '36', '37', '38', '39', '39L', '39R', '42', '43', '44', '45']);
// Where the lane of a stand opens, read off the parking charts (PDC-2): the taxiway and the way the
// stand faces away from the building. The directions are those of the chart picture (the runways
// are horizontal in it) in local metres: up, down, left, right.
const UP = { x: 0.6753, y: 0.7377 };
const DOWN = { x: -0.6753, y: -0.7377 };
const LEFT = { x: -0.7377, y: 0.6753 };
const RIGHT = { x: 0.7377, y: -0.6753 };
const ACCESS = {};
const access = (refs, tw, dir, out) => refs.split(' ').forEach(r => (ACCESS[r] = { tw, dir, out }));
access('R220 R221 R222 R223 R224 R225 R226 R227', /^W\d$/, RIGHT);
// R210-R212 are no pushback stands: the aircraft comes in from H2 and leaves towards W
access('R210 R211 R212 R212A', /^H2$/, RIGHT, { tw: /^W\d$/, dir: LEFT });
access('37 38 39 39L 39R', /^H[12]$/, UP);
access('31 32 33 34 35 36', /^U$/, DOWN);
access('42', /^H2$/, LEFT);
// the chart draws the lead-in line of 43 as a diagonal from the corner of H2: it comes from the north
access('43', /^H2$/, { x: 0, y: 1 });
access('44 45', /^S$/, UP);
access('R270 R271 R272 R273 R274 R275 R276 R277', /^P3$/, UP);
// R278 and R279 face P5: the aircraft taxis straight out onto it, no pushback
access('R278 R279', /^P3$/, UP, { tw: /^P5$/, dir: DOWN });
// The directions below are bearings read off the dashed lead-in lines of the charts (PDC-1, PDC-3):
// the direction from the stand to the taxiway that its lead-in joins (the aircraft comes in on the
// opposite one, nose first).
const toward = bearing => ({ x: Math.sin((bearing * Math.PI) / 180), y: Math.cos((bearing * Math.PI) / 180) });
// Apron AG: G192 and G184 are entered from the lane M10 like G191 and G183 (nose 27 and 206)
// G180 is the straight continuation of the north leg of M10 (the chart draws the lead-in line on it)
access('G180', /^M10$/, toward(28));
access('G192', /^M10$/, toward(207));
access('G184', /^M10$/, toward(26));
// Apron AA and AL: the lead-in lines are slanted, parallel to each other (nose 350 and 69)
access('A1 A2 A3 A4', /^M20$/, toward(168));
access('L1 L2 L3', /^M30$/, toward(249));
// Apron 1: the lead-ins of R101, R102, R103 and R105 are slanted too (nose 291), not square to G
access('R101 R102 R103 R105', /^G$/, toward(111));
// PDC-1, R115-R117A: the lead-ins of R115 and R117 are parallel and run from the stand to G (bearing 209); that of R116 goes
// the same way down to the foot of the R115 line (262), so the two make a V on G; the dotted line of R117A goes to B1 (142)
access('R115 R117', /^G$/, toward(209));
// R114 is right beside R113 and opens square onto G, like R113 (bearing 233)
access('R114', /^G$/, toward(233));
// R110 is parallel to R111-R114 (nose 54 on the chart, PDC-1): its lead-in runs from the stand to G the other way (bearing 234)
access('R110', /^G$/, toward(233.6));
access('R116', /^G$/, toward(262));
access('R117A', /^B1$/, toward(142));
// Cargo apron (PDC-4): C1, C2 are at its left edge and C3, C4 at its right edge, the lane E runs
// down the middle: the aircraft comes in from it, nose to the edge, and is pushed back onto it.
access('C1 C2', /^E$/, RIGHT);
access('C3 C4', /^E$/, LEFT);
// The outline of the cargo apron (OSM has no polygon for it), read off the ADC chart: metres from
// the point between the four stands, x to the right and y up in the picture of the chart. The
// south edge is lower than on the chart: it takes in the extension of the lane E (CARGO_LANE_EXTRA_M).
// (The chart's apron ends at y = -96.)
const CARGO_CENTRE = { x: 1270, y: -1030 };
// Facings that the game does not offer by itself, as a pushBreak on the lead-in: ref -> { dir, at }
// (the compass facing the aircraft can stop in, the distance of the break from the taxiway).
// The west edge of Apron 1 (the straight edge of the OSM apron): the ERASE strip below cuts the pavement of the
// stands off along it, and the stands that are too close to it are pulled in so the tug stays on the apron
const WEST_EDGE = [
  [-2891.4, 874.7],
  [-2707.0, 503.0],
  [-2711.8, 483.1],
  [-2707.0, 459.5],
  [-2714.3, 327.0],
  [-2715.7, 246.0]
];
const EDGE_CLEAR_M = 14; // the aircraft's nose gear and the tug in front of it
const distToWestEdge = p => {
  let best = Infinity;
  for (let i = 0; i + 1 < WEST_EDGE.length; i++) {
    const [ux, uy] = WEST_EDGE[i];
    const [vx, vy] = WEST_EDGE[i + 1];
    const t = Math.max(
      0,
      Math.min(
        1,
        ((p.x - ux) * (vx - ux) + (p.y - uy) * (vy - uy)) / ((vx - ux) ** 2 + (vy - uy) ** 2)
      )
    );
    best = Math.min(best, Math.hypot(p.x - ux - t * (vx - ux), p.y - uy - t * (vy - uy)));
  }
  return best;
};
// R101-R105 (nose 291) get S through a pushBreak: without one the game offers only N and NW there. (A pushBreak SE, 156 deg from the nose, is not offered; S, 111 deg, is.)
const PUSH_BREAKS = { 43: { dir: 'NE', at: 25 }, R101: { dir: 'S', at: 25 }, R102: { dir: 'S', at: 25 }, R103: { dir: 'S', at: 25 }, R104: { dir: 'S', at: 25 }, R105: { dir: 'S', at: 25 }, G180: { dir: 'NW', at: 25 } };
// The small stands of Apron 1 beside A1 (PDC-1: G160-G162, G170-G172) are entered with a hook, not straight
// from the taxiway: the aircraft stops with its nose towards A1 and its tail on the apron (not with its
// body across A1), and leaves straight out onto A1 (they are no pushback stands).
// G170-G172: the dashed loop of the chart, traced off the picture (crop of PDC-1 at 2x, x right and y down in
// pixels): dot = the stand point; out = the end of its dashed axis on the taxiway side (the way out); from = where the lower line leaves A1; line = the end of that straight
// line; arc = the loop round the far end, ending at the point where it joins the axis of the stand.
// A pixel is 0.1658 m, the chart's up and right are UP and RIGHT (the runways are horizontal in it).
const PDC_M_PER_PX = 0.1658;
const HOOK_STANDS = {
  G170: {
    dot: [208, 147],
    out: [140, 140],
    from: [140, 240],
    line: [392, 265],
    arc: [[410, 238], [413, 200], [402, 164], [375, 138], [335, 122], [295, 126], [265, 140], [244, 148]]
  },
  G171: {
    dot: [486, 378],
    out: [385, 443],
    from: [440, 523],
    line: [666, 382],
    arc: [[665, 350], [645, 320], [605, 298], [565, 294], [530, 308], [510, 332], [504, 366]]
  },
  G172: {
    dot: [757, 472],
    out: [683, 520],
    from: [760, 590],
    line: [945, 480],
    arc: [[958, 452], [950, 420], [920, 392], [880, 377], [840, 380], [807, 405], [795, 432], [790, 450]]
  },
  // R116 (PDC-1, crop of the chart at (0, 100) enlarged 1.6x): comes in from B1 on the big loop round the top of its apron
  // (the chart arrow of the user), stops nose WSW and leaves straight out to G along its dashed line (no pushback)
  R116: {
    scale: 0.2072,
    startOn: 'B1',
    dot: [355, 228],
    out: [35, 622],
    from: [775, 425],
    line: [806, 358],
    arc: [[808, 300], [798, 250], [775, 208], [740, 172], [690, 150], [640, 133], [580, 126], [520, 125], [470, 130], [425, 145], [395, 170], [372, 200]]
  }
};
// Lead-ins that curve, traced off PDC-2 (pixels of a crop of the chart, x right and y down, anchored on the
// point of 39R; the runways are horizontal in it). 39 and 39R leave H1 together, where H1 turns into H2, and
// part after the trunk: 39R bends down to the pier, 39 goes round an S to its diagonal.
const CHART_39R = { x: -181.3, y: -393.1, px: 375, py: 406, m: 0.442 };
const from39 = ([px, py]) => {
  const dx = (px - CHART_39R.px) * CHART_39R.m;
  const up = (CHART_39R.py - py) * CHART_39R.m;
  return [CHART_39R.x + dx * RIGHT.x + up * UP.x, CHART_39R.y + dx * RIGHT.y + up * UP.y];
};
const TRUNK_39 = [[278, 135], [295, 134.6], [308, 135.5], [322, 139], [338, 146], [351, 155], [363, 165]];
const LEAD_CURVES = {
  39: [...TRUNK_39, [375, 177], [386, 192], [393.5, 207], [398, 226], [402, 247], [407.5, 266], [415, 282], [425, 294], [440, 309]].map(from39),
  '39R': [...TRUNK_39, [369, 174], [373, 185], [374.7, 198], [375, 214]].map(from39)
};
const LEAD_TW = /^H1$/;
// The other branch of the Y (on the satellite picture; PDC-2 does not draw it): an arc from H2 that runs into
// the trunk at the point after `at`. A bezier, from the node of H2 where its straight part begins.
const LEAD_H2 = { at: 5, pts: [[325, 89], [325, 125], [339, 145], TRUNK_39[6]] };
const h2Arc = () => {
  const [a, b, c, d] = LEAD_H2.pts.map(from39);
  return Array.from({ length: 7 }, (_, i) => {
    const t = (i + 1) / 8;
    return [0, 1].map(k => (1 - t) ** 3 * a[k] + 3 * (1 - t) ** 2 * t * b[k] + 3 * (1 - t) * t * t * c[k] + t ** 3 * d[k]);
  });
};
const leadNodes = new Map(); // the lead-ins of the Y share their nodes
let leadBranchesMade = false;
const leadNode = ([x, y]) => {
  const key = x.toFixed(1) + ' ' + y.toFixed(1);
  if (!leadNodes.has(key)) leadNodes.set(key, addNode(x, y));
  return leadNodes.get(key);
};
const BACK_LANE = { stands: ['G160', 'G161', 'G162'], tail: 20, joinAhead: 24 };
// G152-G155 (PDC-1) are not entered from the lane G straight: a dashed lane leaves G west of the end of the island
// of G and runs west with the lines of G152 and G153 (to the north-west) and of G154 and G155 (to the south-west)
// branching off it. Read off the picture (crop of the chart at (60, 80), enlarged 1.5x, pixels, y down) and
// anchored on the stand points of the AIP that the chart shows exactly (G150, G151, G152, G154, G160, G161).
const LANE15 = {
  anchor: { x: -2640.2, y: 560.5 },
  join: [690, 405],
  pts: { C152: [638, 452], C154: [552, 527], C153: [465, 603], BEND: [408, 655] },
  routes: { G152: ['C152'], G154: ['C152', 'C154'], G153: ['C152', 'C154', 'C153'], G155: ['C152', 'C154', 'C153', 'BEND'] }
};
// stands where the aircraft starts up and taxis out on its own power (START, no pushback)
const TAXI_OUT = new Set(['R210', 'R211', 'R212', 'R278', 'R279', 'G160', 'G161', 'G162', 'G170', 'G171', 'G172', 'R116']);
// stands of the AIP that are left out on purpose
// (R280 is not on the satellite pictures; R278A is a slanted stand for big aircraft over R278 and R279)
const LEFT_OUT = new Set(['45A', 'R280']);
const CARGO_APRON = [
  [-167, 93],
  [159, 93],
  [159, 60],
  [189, 60],
  [189, -140],
  [-167, -140]
];
// Lane E goes on this far past its end. An aircraft is offered a facing only if the line behind its stop
// has room for it (30 m of lane left no facing at C2 and C4, 85 m gave them all).
const CARGO_LANE_EXTRA_M = 100;
const CARGO_LANE_END_M = 20; // OSM lanes that end this close to a cargo stand run up to the stand
const PAVED_WIDTH = { A: 24, B: 34, C: 42, D: 52, E: 64 }; // the apron under a stand, by size
const LANE_CLEAR_M = 14; // another stand nearer to a stand's lane than this is in its way
const LANE_BLOCKED_COST_M = 60; // each stand in the way counts as this many metres of lane
const TAXIWAY_WIDTH = 23;

const osm = JSON.parse(readFileSync(OSM, 'utf8'));
const tagsOf = e => e.tags || {};

// ---- the network: nodes and lines (a line is a list of node ids) ----
const nodes = new Map();
const lines = [];
let counter = 0;
const newId = prefix => prefix + (++counter).toString(36).padStart(5, '0');
const addNode = (x, y) => {
  const id = newId('n_');
  nodes.set(id, { id, x, y });
  return id;
};
const osmNode = new Map();
const nodeOfOsm = (osmId, x, y) => {
  if (!osmNode.has(osmId)) osmNode.set(osmId, addNode(x, y));
  return osmNode.get(osmId);
};

for (const rwy of RUNWAYS) {
  const a = THR[rwy.a];
  const b = THR[rwy.b];
  lines.push({ kind: 'runway', name: rwy.name, ids: [addNode(a.x, a.y), addNode(b.x, b.y)] });
}
// OSM ways that are not on the ground chart: the short curved stubs by the stands R210-R212 (the
// aircraft leave there on the apron, no taxiway is marked)
// (and the four short stubs at the southern A1 by the apron of the hangars: unused lines, two of them a little triangle)
const DROP_OSM_WAYS = new Set([1231373342, 1231373343, 1232122719, 1232122720, 1232122723, 1232122724]);
let unnamed = 0;
for (const way of osm.elements) {
  const t = tagsOf(way);
  if (way.type !== 'way' || !['taxiway', 'taxilane'].includes(t.aeroway) || t.area === 'yes') continue;
  if (!way.geometry || way.geometry.length < 2 || DROP_OSM_WAYS.has(way.id)) continue;
  const ids = way.nodes.map((osmId, i) => {
    const p = toXY(way.geometry[i].lat, way.geometry[i].lon);
    return nodeOfOsm(osmId, p.x, p.y);
  });
  const name = (t.ref || t.name || '').replace(/[^\w-]/g, '').slice(0, 6) || 'LINK-' + ++unnamed;
  lines.push({ kind: 'taxiway', name, ids, osmId: way.id, lane: t.aeroway === 'taxilane' });
}

// GB (PDC-1) is not in OSM. On the chart B1 does not turn at G/A1 but crosses them in a straight line and goes on as GB,
// down the passage between the island of the taxilane G and the hangar island, to the southern A1 (OSM has B1 turn into
// G in a hand-traced curve, and the passage is part of one long slit in the apron). So the curve at the end of B1 is cut
// off, B1 runs straight on to the crossing X, and GB goes on from X along the same straight line to the bend W, then
// square to G (18 m wide) to the southern A1. The turns into G and A1 are the corner arcs (OSM has the one to A1).
const GB = { x: { x: -2423.9, y: 32.7 }, bend: { x: -2486.1, y: 23.1 }, to: { x: -2540.2, y: -17.1 }, width: 18 };
{
  const b1 = lines.find(l => l.kind === 'taxiway' && l.name === 'B1' && [l.ids[0], l.ids.at(-1)].some(id => Math.hypot(nodes.get(id).x + 2435, nodes.get(id).y - 47.5) < 1));
  if (!b1) throw new Error('B1 end at G/A1 not found');
  if (Math.hypot(nodes.get(b1.ids.at(-1)).x + 2435, nodes.get(b1.ids.at(-1)).y - 47.5) < 1) b1.ids.reverse();
  while (nodes.get(b1.ids[0]).x < -2369.5) b1.ids.shift(); // the hand-traced curve into G, west of where B1 is straight
  b1.ids.unshift(addNode(GB.x.x, GB.x.y));
  // the crossing is a junction of B1/GB and the A1/G line: X goes into that line
  let best = null;
  for (const line of lines) {
    if (line.kind !== 'taxiway' || line.name !== 'A1') continue;
    for (let i = 0; i + 1 < line.ids.length; i++) {
      const a = nodes.get(line.ids[i]);
      const b = nodes.get(line.ids[i + 1]);
      const t = Math.max(0, Math.min(1, ((GB.x.x - a.x) * (b.x - a.x) + (GB.x.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2)));
      const d = Math.hypot(a.x + t * (b.x - a.x) - GB.x.x, a.y + t * (b.y - a.y) - GB.x.y);
      if (!best || d < best.d) best = { d, line, i, t, a, b };
    }
  }
  if (!best || best.d > 3) throw new Error('A1 at the crossing of B1 and GB not found');
  Object.assign(nodes.get(b1.ids[0]), { x: best.a.x + best.t * (best.b.x - best.a.x), y: best.a.y + best.t * (best.b.y - best.a.y) });
  best.line.ids.splice(best.i + 1, 0, b1.ids[0]);
  // OSM lets A1 run 18 m past the crossing, up to the start of G; the game takes the taxiways by name, so G must reach the
  // crossing itself, else G is not next to B1 and GB (a route G, B1 is refused). The stub goes from A1 to G.
  {
    const a1 = best.line;
    const atJ0 = id => Math.hypot(P0(id).x + 2435, P0(id).y - 47.5) < 1;
    const P0 = id => nodes.get(id);
    if (atJ0(a1.ids[0])) a1.ids.reverse();
    const g = lines.find(l => l.kind === 'taxiway' && l.name === 'G' && (atJ0(l.ids[0]) || atJ0(l.ids.at(-1))));
    if (!g || !atJ0(a1.ids.at(-1))) throw new Error('A1 or G at their junction not found');
    if (atJ0(g.ids.at(-1))) g.ids.reverse();
    const k = a1.ids.indexOf(b1.ids[0]);
    const stub = a1.ids.slice(k + 1, -1); // between the crossing and J0
    a1.ids = a1.ids.slice(0, k + 1);
    g.ids = [b1.ids[0], ...stub, ...g.ids];
  }
  lines.push({ kind: 'taxiway', name: 'GB', ids: [b1.ids[0], addNode(GB.bend.x, GB.bend.y), addNode(GB.to.x, GB.to.y)], lane: false, width: GB.width });
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const P = id => nodes.get(id);
const dedupe = line => {
  line.ids = line.ids.filter((id, i) => i === 0 || id !== line.ids[i - 1]);
};
const replaceNode = (from, to) => {
  for (const line of lines) {
    if (!line.ids.includes(from)) continue;
    line.ids = line.ids.map(id => (id === from ? to : id));
    dedupe(line);
  }
  nodes.delete(from);
};

// merge nodes that lie on top of each other
{
  const cell = 2;
  const grid = new Map();
  for (const n of [...nodes.values()]) {
    const cx = Math.floor(n.x / cell);
    const cy = Math.floor(n.y / cell);
    let target = null;
    for (let dx = -1; dx <= 1 && !target; dx++) {
      for (let dy = -1; dy <= 1 && !target; dy++) {
        for (const other of grid.get(cx + dx + ',' + (cy + dy)) || []) {
          if (dist(n, other) <= MERGE_M) {
            target = other;
            break;
          }
        }
      }
    }
    if (target) replaceNode(n.id, target.id);
    else {
      const key = cx + ',' + cy;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(n);
    }
  }
}

// the closest point of a segment
const onSegment = (p, a, b) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const q = { x: a.x + t * dx, y: a.y + t * dy };
  return { t, q, d: dist(p, q) };
};

// the closest line segment to a point; skip(line) excludes lines
const nearestSegment = (p, skip = () => false) => {
  let best = null;
  lines.forEach((line, li) => {
    if (skip(line, li)) return;
    for (let i = 0; i + 1 < line.ids.length; i++) {
      const hit = onSegment(p, P(line.ids[i]), P(line.ids[i + 1]));
      if (!best || hit.d < best.d) best = { ...hit, li, seg: i };
    }
  });
  return best;
};

// a node at a point of a line: the vertex there, or a new node in the segment
const nodeAt = (hit, vertexM) => {
  const line = lines[hit.li];
  const a = line.ids[hit.seg];
  const b = line.ids[hit.seg + 1];
  if (dist(hit.q, P(a)) <= vertexM) return a;
  if (dist(hit.q, P(b)) <= vertexM) return b;
  const id = addNode(hit.q.x, hit.q.y);
  line.ids.splice(hit.seg + 1, 0, id);
  return id;
};

// free ends of the lines join the line they touch
const usage = () => {
  const count = new Map();
  for (const line of lines) for (const id of line.ids) count.set(id, (count.get(id) || 0) + 1);
  return count;
};
let joined = 0;
for (let round = 0; round < 6; round++) {
  let changed = false;
  const count = usage();
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (line.kind === 'runway') continue;
    for (const end of [0, line.ids.length - 1]) {
      const id = line.ids[end];
      if (!nodes.has(id) || count.get(id) !== 1) continue;
      const p = P(id);
      const hit = nearestSegment(p, (other, oi) => oi === li);
      if (!hit) continue;
      const tol = lines[hit.li].kind === 'runway' ? SNAP_RUNWAY_M : SNAP_TAXI_M;
      if (hit.d > tol) continue;
      const target = nodeAt(hit, 1.5);
      if (target === id) continue;
      replaceNode(id, target);
      changed = true;
      joined++;
      break;
    }
  }
  if (!changed) break;
}

// crossings without a shared node, and vertices that touch another line
const cross = (p1, p2, p3, p4) => {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
  if (Math.abs(d) < 1e-9) return null;
  const t = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
  const u = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;
  if (t <= 0.001 || t >= 0.999 || u <= 0.001 || u >= 0.999) return null;
  return { t, u, x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) };
};
let crossings = 0;
{
  const inserts = []; // { li, seg, t, id }
  for (let a = 0; a < lines.length; a++) {
    for (let b = a + 1; b < lines.length; b++) {
      const A = lines[a];
      const B = lines[b];
      for (let i = 0; i + 1 < A.ids.length; i++) {
        const a1 = P(A.ids[i]);
        const a2 = P(A.ids[i + 1]);
        for (let j = 0; j + 1 < B.ids.length; j++) {
          const b1 = P(B.ids[j]);
          const b2 = P(B.ids[j + 1]);
          if (Math.max(a1.x, a2.x) < Math.min(b1.x, b2.x) || Math.max(b1.x, b2.x) < Math.min(a1.x, a2.x)) continue;
          if (Math.max(a1.y, a2.y) < Math.min(b1.y, b2.y) || Math.max(b1.y, b2.y) < Math.min(a1.y, a2.y)) continue;
          const c = cross(a1, a2, b1, b2);
          if (!c) continue;
          const id = addNode(c.x, c.y);
          inserts.push({ li: a, seg: i, t: c.t, id }, { li: b, seg: j, t: c.u, id });
          crossings++;
        }
      }
    }
  }
  inserts.sort((p, q) => q.seg - p.seg || q.t - p.t);
  for (const ins of inserts) lines[ins.li].ids.splice(ins.seg + 1, 0, ins.id);
}
// (the inserts of one segment must go in from the last to the first, which the sort does)
let touches = 0;
for (let li = 0; li < lines.length; li++) {
  const line = lines[li];
  if (line.kind === 'runway') continue;
  for (let k = 1; k + 1 < line.ids.length; k++) {
    const id = line.ids[k];
    const hit = nearestSegment(P(id), (other, oi) => oi === li);
    if (!hit || hit.d > TOUCH_M) continue;
    const other = lines[hit.li];
    if (other.ids.includes(id)) continue;
    const a = other.ids[hit.seg];
    const b = other.ids[hit.seg + 1];
    // the vertex of the lesser line (a named taxiway beats a lane, a lane an unnamed link) moves onto
    // the other, so the better line keeps its shape
    const rank = l => (l.name.startsWith('LINK-') ? 0 : l.lane ? 1 : 2);
    const toOther = line.kind !== 'runway' && rank(line) <= rank(other);
    if (toOther) {
      if (dist(hit.q, P(a)) <= MERGE_M) replaceNode(id, a);
      else if (dist(hit.q, P(b)) <= MERGE_M) replaceNode(id, b);
      else {
        Object.assign(P(id), { x: hit.q.x, y: hit.q.y });
        other.ids.splice(hit.seg + 1, 0, id);
      }
    } else if (dist(hit.q, P(a)) <= MERGE_M) replaceNode(a, id);
    else if (dist(hit.q, P(b)) <= MERGE_M) replaceNode(b, id);
    else other.ids.splice(hit.seg + 1, 0, id);
    touches++;
  }
}
for (const line of lines) dedupe(line);

// Corner arcs: OSM has the painted turning curves between two taxiways that meet at an angle as
// unnamed taxiways. They are not taxiways but fillets (the game's own kind for them): an unnamed line
// is one when the named taxiways at its two ends meet each other close to it.
let corners = 0;
{
  const named = line => line.kind === 'taxiway' && !line.lane && !line.name.startsWith('LINK-');
  const namedAt = new Map(); // node id -> named lines through it
  lines.forEach((line, li) => {
    if (!named(line)) return;
    for (const id of line.ids) {
      if (!namedAt.has(id)) namedAt.set(id, new Set());
      namedAt.get(id).add(li);
    }
  });
  const drop = new Set();
  lines.forEach((line, li) => {
    if (line.kind !== 'taxiway' || !line.name.startsWith('LINK-') || line.lane) return;
    const ends = [line.ids[0], line.ids.at(-1)];
    const mid = P(line.ids[Math.floor(line.ids.length / 2)]);
    const sets = ends.map(id => [...(namedAt.get(id) || [])]);
    if (!sets[0].length || !sets[1].length) return;
    for (const la of sets[0]) {
      for (const lb of sets[1]) {
        if (la === lb || lines[la].name === lines[lb].name) continue;
        const shared = lines[la].ids.find(id => lines[lb].ids.includes(id));
        if (shared && dist(P(shared), mid) < 80) {
          drop.add(li);
          return;
        }
      }
    }
  });
  corners = drop.size;
  for (const li of drop) lines[li].kind = 'fillet';
}
// OSM names the curved way from the junction of B2, B3 and T to the junction of A2 and A3 "T", but T is only the straight
// way from B3 down to A2: the curve is the continuation of B2 (so that the route B2, A3 is possible without T)
for (const line of lines) if (line.osmId === 200764220) line.name = 'B2';
// The curve from P4 towards A7 ends 4 m past the point where OSM starts A8, so the route P4, A7
// was refused: A7 takes over the first piece of A8, up to where P4 joins
{
  const a7 = lines.find(l => l.kind === 'taxiway' && l.name === 'A7');
  const a8 = lines.find(l => l.kind === 'taxiway' && l.name === 'A8');
  const joint = a8.ids[0];
  if (a7.ids[0] === joint) a7.ids.unshift(a8.ids[1]);
  else if (a7.ids.at(-1) === joint) a7.ids.push(a8.ids[1]);
  else throw new Error('A7 and A8 no longer meet');
  a8.ids.shift();
}

const SMOOTH_TOL_M = 0.9;
const STRAIGHT_TOL_M = 2; // a line within this of its chord is straight // a point further than this from the straight line is kept
const SHARP_RAD = 0.9; // a corner sharper than this (about 50 degrees) stays a corner
const CUT_M = 6; // a corner is rounded off this far along each side, at most
const rdp = pts => {
  if (pts.length < 3) return pts;
  const a = pts[0];
  const b = pts.at(-1);
  let far = -1;
  let fd = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    const d = onSegment(pts[i], a, b).d;
    if (d > fd) {
      fd = d;
      far = i;
    }
  }
  if (fd <= SMOOTH_TOL_M) return [a, b];
  return [...rdp(pts.slice(0, far + 1)).slice(0, -1), ...rdp(pts.slice(far))];
};
const turn = (a, b, c) => {
  const t = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) - Math.atan2(c.y - b.y, c.x - b.x));
  return Math.min(t, 2 * Math.PI - t);
};
const round = pts => {
  for (let pass = 0; pass < 2; pass++) {
    const out = [pts[0]];
    for (let i = 1; i + 1 < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const c = pts[i + 1];
      if (turn(a, b, c) > SHARP_RAD) {
        out.push(b);
        continue;
      }
      const k1 = Math.min(0.25, CUT_M / (dist(a, b) || 1));
      const k2 = Math.min(0.25, CUT_M / (dist(b, c) || 1));
      out.push({ x: b.x + (a.x - b.x) * k1, y: b.y + (a.y - b.y) * k1 }, { x: b.x + (c.x - b.x) * k2, y: b.y + (c.y - b.y) * k2 });
    }
    out.push(pts.at(-1));
    pts = out;
  }
  return pts;
};


// ---- straight lines: OSM lines wiggle by a metre or so, and the nodes where other lines join sit on
// the wiggles. Each line is cut down to the points where it really bends; the joined nodes between
// them are moved onto the straight piece (by a metre at most) and the rest are dropped. ----
{
  const isArcLine = line => line.kind === 'fillet' || (line.kind === 'taxiway' && !line.lane && line.name.startsWith('LINK-'));
  const use = new Map();
  for (const line of lines) for (const id of new Set(line.ids)) use.set(id, (use.get(id) || 0) + 1);
  for (const line of lines) {
    if (line.kind === 'runway' || isArcLine(line) || line.ids.length < 3) continue;
    const ids = line.ids;
    const keep = new Set([0, ids.length - 1]);
    const split = (lo, hi) => {
      let far = -1;
      let fd = 0;
      for (let i = lo + 1; i < hi; i++) {
        const d = onSegment(P(ids[i]), P(ids[lo]), P(ids[hi])).d;
        if (d > fd) {
          fd = d;
          far = i;
        }
      }
      if (fd > STRAIGHT_TOL_M) {
        keep.add(far);
        split(lo, far);
        split(far, hi);
      }
    };
    split(0, ids.length - 1);
    const keys = [...keep].sort((x, y) => x - y);
    const result = [ids[keys[0]]];
    for (let k = 0; k + 1 < keys.length; k++) {
      const a = P(ids[keys[k]]);
      const b = P(ids[keys[k + 1]]);
      for (let i = keys[k] + 1; i < keys[k + 1]; i++) {
        if (use.get(ids[i]) < 2) {
          nodes.delete(ids[i]);
          continue;
        }
        const q = onSegment(P(ids[i]), a, b).q;
        Object.assign(P(ids[i]), { x: q.x, y: q.y });
        result.push(ids[i]);
      }
      result.push(ids[keys[k + 1]]);
    }
    line.ids = result;
  }
}

// ---- clean arcs: the corner arcs of OSM (and the two arcs of a Y junction) are painted curves that
// meet the taxiways at an angle, so the centre lines kink where they join. Each is replaced by a true
// circular arc that is tangent to the two lines it connects: the radius from where the OSM arc meets
// them, the tangent points on the lines. ----
let arcsCleaned = 0;
{
  const isArc = line => line.kind === 'fillet' || (line.kind === 'taxiway' && !line.lane && line.name.startsWith('LINK-'));
  const through = (id, except) => lines.filter(l => l !== except && l.kind !== 'runway' && !isArc(l) && l.ids.includes(id));
  // the direction of a line at one of its nodes
  const dirAt = (line, id) => {
    const i = line.ids.indexOf(id);
    const a = P(line.ids[Math.max(0, i - 1)]);
    const b = P(line.ids[Math.min(line.ids.length - 1, i + 1)]);
    const l = dist(a, b) || 1;
    return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
  };
  const skipped = {};
  let cur = null;
  const skip = k => {
    (skipped[k] ||= []).push(cur.name + '@' + Math.round(P(cur.ids[0]).x) + ',' + Math.round(P(cur.ids[0]).y));
  };
  for (const arc of lines.filter(isArc)) {
    cur = arc;
    if (arc.ids.length < 4){ skip(1); continue; }
    const ends = [arc.ids[0], arc.ids.at(-1)];
    const side = ends.map((id, k) => {
      const e = P(id);
      const q = P(arc.ids[k === 0 ? 1 : arc.ids.length - 2]);
      const l = dist(e, q) || 1;
      const away = { x: (q.x - e.x) / l, y: (q.y - e.y) / l };
      let best = null;
      for (const line of through(id, arc)) {
        const d = dirAt(line, id);
        const fit = Math.abs(d.x * away.x + d.y * away.y);
        if (!best || fit > best.fit) best = { line, d, fit };
      }
      return best && { ...best, e };
    });
    if (!side[0] || !side[1] || side[0].line === side[1].line){ skip(2); continue; }
    // where the two lines meet
    const [s0, s1] = side;
    const den = s0.d.x * s1.d.y - s0.d.y * s1.d.x;
    if (Math.abs(den) < 0.05){ skip(3); continue; }
    const m = ((s1.e.x - s0.e.x) * s1.d.y - (s1.e.y - s0.e.y) * s1.d.x) / den;
    const X = { x: s0.e.x + s0.d.x * m, y: s0.e.y + s0.d.y * m };
    const rays = side.map(s => {
      const sign = (s.e.x - X.x) * s.d.x + (s.e.y - X.y) * s.d.y >= 0 ? 1 : -1;
      return { x: s.d.x * sign, y: s.d.y * sign, t: dist(s.e, X) };
    });
    const dot = rays[0].x * rays[1].x + rays[0].y * rays[1].y;
    const alpha = Math.acos(Math.max(-1, Math.min(1, dot)));
    if (alpha < 0.35 || alpha > 2.9 || Math.abs(rays[0].t - rays[1].t) > 30 || Math.max(rays[0].t, rays[1].t) > 160){ skip(4); continue; }
    const t = (rays[0].t + rays[1].t) / 2;
    const R = t * Math.tan(alpha / 2);
    if (R < 4 || R > 250){ skip(5); continue; }
    const bis = { x: rays[0].x + rays[1].x, y: rays[0].y + rays[1].y };
    const bl = Math.hypot(bis.x, bis.y) || 1;
    const c = { x: X.x + (bis.x / bl) * (R / Math.sin(alpha / 2)), y: X.y + (bis.y / bl) * (R / Math.sin(alpha / 2)) };
    const T = rays.map(r => ({ x: X.x + r.x * t, y: X.y + r.y * t }));
    // the OSM arc must lie near the new one (else it is not a plain corner)
    const osm = arc.ids.slice(1, -1).map(P);
    const off = Math.max(...osm.map(q => Math.abs(dist(q, c) - R)));
    if (off > 6){ skip(6); continue; }
    const a0 = Math.atan2(T[0].y - c.y, T[0].x - c.x);
    let sweep = Math.atan2(T[1].y - c.y, T[1].x - c.x) - a0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const steps = Math.max(5, Math.ceil((Math.abs(sweep) * R) / 2.5));
    const pts = Array.from({ length: steps + 1 }, (_, i) => ({ x: c.x + R * Math.cos(a0 + (sweep * i) / steps), y: c.y + R * Math.sin(a0 + (sweep * i) / steps) }));
    // join the ends to the lines at the tangent points
    const joinIds = side.map((s, k) => {
      const hit = nearestSegment(T[k], (l, li) => l !== s.line);
      if (hit.d > 0.8) console.log(`arc ${arc.name}: tangent point ${k} is ${hit.d.toFixed(1)} m off ${s.line.name} at ${Math.round(T[k].x)},${Math.round(T[k].y)}`);
      return nodeAt(hit, 0.5);
    });
    const ids = [joinIds[0], ...pts.slice(1, -1).map(q => addNode(q.x, q.y)), joinIds[1]];
    const old = arc.ids.slice(1, -1);
    arc.ids = ids;
    // the old points go, unless another line uses them
    const used = new Set(lines.flatMap(l => l.ids));
    for (const id of old) if (!used.has(id)) nodes.delete(id);
    arc.clean = true;
    arcsCleaned++;
  }
  if (process.argv.includes('--arcs')) console.log(JSON.stringify(skipped));
  console.log(`clean arcs: ${arcsCleaned} of ${lines.filter(isArc).length}`);
}

// A2 and A3 are one straight line from the 31L threshold on (ADC and satellite images), but the OSM node where T
// joins A2 lies about 1 m beside it and makes a bend in the strip: it is put on the line through its neighbours
{
  const near = (x, y) => [...nodes.values()].find(n => Math.hypot(n.x - x, n.y - y) < 2);
  const a = near(-754.5, -591.4);
  const b = near(-630.0, -454.1);
  const k = near(-634.9, -457.8);
  if (a && b && k && a !== b && a !== k && b !== k) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = ((k.x - a.x) * dx + (k.y - a.y) * dy) / (dx * dx + dy * dy);
    console.log(
      `A2/A3 bend: node moved ${Math.hypot(a.x + t * dx - k.x, a.y + t * dy - k.y).toFixed(2)} m onto the line`
    );
    k.x = a.x + t * dx;
    k.y = a.y + t * dy;
  } else console.log('A2/A3 bend: nodes not found');
}

// ---- missing fillets: OSM has the painted turning curves only at some junctions. Where taxiways
// meet at an angle and no arc joins two neighbouring branches, one is made: a circular arc tangent
// to both, FILLET_R_M in radius (shorter where the branches are short). ----
let arcsMade = 0;
const NO_FILLET = [['Q', 'R']];
// where B3 forks into its two branches the bend is made by the branches themselves: a fillet there only shows as a second line
const NO_FILLET_AT = [{ x: -722, y: -374 }];
{
  const FILLET_R_M = 40;
  const isArc = line => line.kind === 'fillet' || (line.kind === 'taxiway' && !line.lane && line.name.startsWith('LINK-'));
  const main = lines.filter(l => l.kind === 'taxiway' && !l.lane && !isArc(l));
  const arcs = lines.filter(l => isArc(l) && l.ids.length > 2);
  // the branches at each node: for a line, the way along it from the node
  const at = new Map();
  for (const line of main) {
    line.ids.forEach((id, i) => {
      for (const step of [-1, 1]) {
        if (!line.ids[i + step]) continue;
        // walk along the line for up to 30 m for a steady direction
        let reach = 0;
        let prev = P(id);
        let to = prev;
        for (let k = i + step; line.ids[k] && reach < 30; k += step) {
          to = P(line.ids[k]);
          reach += dist(prev, to);
          prev = to;
        }
        let whole = 0;
        let p2 = P(id);
        for (let k = i + step; line.ids[k]; k += step) {
          whole += dist(p2, P(line.ids[k]));
          p2 = P(line.ids[k]);
        }
        const from = P(id);
        const l = dist(from, to);
        if (l < 1) continue;
        // a line that bends away within its first metres has its own fillet drawn in (the F by the B3)
        let near = from;
        let walked = 0;
        for (let k = i + step; line.ids[k] && walked < 10; k += step) {
          walked += dist(near, P(line.ids[k]));
          near = P(line.ids[k]);
        }
        const ln = dist(from, near) || 1;
        const bend = Math.acos(Math.max(-1, Math.min(1, ((near.x - from.x) * (to.x - from.x) + (near.y - from.y) * (to.y - from.y)) / (ln * l))));
        if (!at.has(id)) at.set(id, []);
        at.get(id).push({ line, dir: { x: (to.x - from.x) / l, y: (to.y - from.y) / l }, reach: whole, curved: bend > 0.17 });
      }
    });
  }
  for (const [jid, branches] of at) {
    if (branches.length < 3 || new Set(branches.map(b => b.line)).size < 2) continue;
    const J = P(jid);
    if (NO_FILLET_AT.some(q => dist(q, J) < 6)) continue;
    // GB (PDC-1): the corner between G and GB is sharp (62 degrees) but has its own arc on the chart, and the arcs by GB are
    // smaller than the 40 m of the others
    const gbRadius = [GB.x, GB.to].find(q => dist(q, J) < 3) && (dist(GB.x, J) < 3 ? 14 : 12);
    for (const b of branches) b.ang = Math.atan2(b.dir.y, b.dir.x);
    branches.sort((a, b) => a.ang - b.ang);
    for (let i = 0; i < branches.length; i++) {
      const b1 = branches[i];
      const b2 = branches[(i + 1) % branches.length];
      if (b1.line === b2.line || b1.curved || b2.curved) continue;
      // the charts and the satellite pictures show no turn between R and Q
      if (NO_FILLET.some(([x, y]) => (b1.line.name === x && b2.line.name === y) || (b1.line.name === y && b2.line.name === x))) continue;
      let alpha = b2.ang - b1.ang;
      if (alpha <= 0) alpha += 2 * Math.PI;
      if (alpha < (gbRadius ? 1.0 : 1.2) || alpha > 2.7) continue; // not a sharp turn back
      // an arc of OSM already joins these two near here
      const served = arcs.some(a => {
        const e0 = a.ids[0];
        const e1 = a.ids.at(-1);
        const ends = (l1, l2) => l1.ids.includes(e0) && l2.ids.includes(e1);
        // and it must lie in this corner: its ends are on the rays of these two branches (an arc between the same two
        // lines at the other side of the junction does not serve this one)
        const onRay = (e, b) => {
          const v = { x: P(e).x - J.x, y: P(e).y - J.y };
          const l = Math.hypot(v.x, v.y);
          return l > 1 && (v.x * b.dir.x + v.y * b.dir.y) / l > Math.cos(0.6);
        };
        const inCorner = (onRay(e0, b1) && onRay(e1, b2)) || (onRay(e0, b2) && onRay(e1, b1));
        return (ends(b1.line, b2.line) || ends(b2.line, b1.line)) && dist(P(e0), J) < 110 && dist(P(e1), J) < 110 && inCorner;
      });
      if (served) continue;
      // (at X the line A1 ends 18 m up the road at the start of G: its arc is a small one, tangent on that stretch)
      let t = Math.min((gbRadius || FILLET_R_M) / Math.tan(alpha / 2), gbRadius ? Infinity : 0.8 * Math.min(b1.reach, b2.reach));
      // the branches must be straight as far as the tangent points, else the arc would not meet them:
      // the arc gets smaller until it does
      let R;
      let c;
      let T;
      for (let tries = 0; tries < 14; tries++) {
        R = t * Math.tan(alpha / 2);
        const bis = { x: b1.dir.x + b2.dir.x, y: b1.dir.y + b2.dir.y };
        const bl = Math.hypot(bis.x, bis.y) || 1;
        const rad = R / Math.sin(alpha / 2);
        c = { x: J.x + (bis.x / bl) * rad, y: J.y + (bis.y / bl) * rad };
        T = [b1, b2].map(b => ({ x: J.x + b.dir.x * t, y: J.y + b.dir.y * t }));
        if ([b1, b2].every((b, k) => nearestSegment(T[k], l => l !== b.line).d <= 0.5)) break;
        t *= 0.85;
      }
      if (R < (gbRadius ? 8 : 12)) {
        console.log(`no fillet at ${Math.round(J.x)},${Math.round(J.y)} between ${b1.line.name} and ${b2.line.name}: the branches bend too early (R ${R.toFixed(0)})`);
        continue;
      }
      const a0 = Math.atan2(T[0].y - c.y, T[0].x - c.x);
      let sweep = Math.atan2(T[1].y - c.y, T[1].x - c.x) - a0;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      while (sweep < -Math.PI) sweep += 2 * Math.PI;
      const steps = Math.max(5, Math.ceil((Math.abs(sweep) * R) / 2.5));
      const pts = Array.from({ length: steps + 1 }, (_, k) => ({ x: c.x + R * Math.cos(a0 + (sweep * k) / steps), y: c.y + R * Math.sin(a0 + (sweep * k) / steps) }));
      const joins = [b1, b2].map((b, k) => {
        const hit = nearestSegment(T[k], l => l !== b.line);
        if (hit.d > 0.8) console.log(`gen fillet ${arcsMade + 1}: tangent point ${k} is ${hit.d.toFixed(1)} m off ${b.line.name} at ${Math.round(T[k].x)},${Math.round(T[k].y)} (t ${t.toFixed(0)} R ${R.toFixed(0)})`);
        return nodeAt(hit, 0.5);
      });
      lines.push({ kind: 'fillet', name: 'LINK-g' + ++arcsMade, ids: [joins[0], ...pts.slice(1, -1).map(q => addNode(q.x, q.y)), joins[1]], clean: true });
    }
  }
  console.log(`fillets made: ${arcsMade}`);

  // The side road of a T junction (the B4 onto B5/N, the M onto B4) has no straight way into the
  // through taxiway on the chart: only the two arcs, which meet on it a little way out. So the
  // line starts where the arcs meet, and the piece between that and the junction is cut off.
  let trimmed = 0;
  const allArcs = lines.filter(l => isArc(l) && l.ids.length > 2);
  for (const [jid, branches] of at) {
    if (branches.length < 3) continue;
    for (const side of branches) {
      const ends = [side.line.ids[0], side.line.ids.at(-1)];
      if (!ends.includes(jid) || side.line.ids.length < 3) continue;
      // a branch that goes straight on (within 40 degrees) makes this a through road
      const through = branches.some(o => o !== side && o.line !== side.line && -(o.dir.x * side.dir.x + o.dir.y * side.dir.y) > Math.cos(0.7));
      if (through) continue;
      const line = side.line;
      const forward = line.ids[0] === jid;
      const order = forward ? line.ids : [...line.ids].reverse();
      // the way along the line to each node
      const along = new Map();
      let sum = 0;
      order.forEach((id, i) => {
        if (i) sum += dist(P(order[i - 1]), P(id));
        along.set(id, sum);
      });
      const hits = [];
      for (const a of allArcs) {
        for (const e of [a.ids[0], a.ids.at(-1)]) {
          if (e !== jid && along.has(e) && along.get(e) < 110) hits.push({ id: e, d: along.get(e) });
        }
      }
      hits.sort((x, y) => x.d - y.d);
      const pair = hits.find((h, i) => hits[i + 1] && hits[i + 1].d - h.d < 4 && hits[i + 1].id !== h.id);
      if (!pair) continue;
      const k = hits.indexOf(pair);
      const tip = hits[k + 1].id; // the farther of the two
      for (const h of hits) if (h.id !== tip && Math.abs(h.d - hits[k + 1].d) < 4) replaceNode(h.id, tip);
      const cut = order.indexOf(tip);
      const rest = order.slice(cut);
      if (rest.length < 2) continue;
      line.ids = forward ? rest : rest.reverse();
      trimmed++;
    }
  }
  console.log(`T junctions trimmed: ${trimmed}`);
}

// ---- the connectivity report ----
const components = () => {
  const parent = new Map([...nodes.keys()].map(id => [id, id]));
  const find = id => (parent.get(id) === id ? id : (parent.set(id, find(parent.get(id))), parent.get(id)));
  for (const line of lines) {
    for (let i = 1; i < line.ids.length; i++) parent.set(find(line.ids[i]), find(line.ids[0]));
  }
  const sizes = new Map();
  for (const id of nodes.keys()) sizes.set(find(id), (sizes.get(find(id)) || 0) + 1);
  return { find, sizes };
};
const comp = components();
const main = comp.find(lines[0].ids[0]);

// ---- the runway markers: the touchdown nodes 400 m in from each threshold ----
const runwayEnds = [];
const touchdowns = [];
// H1 crosses W1/W2 in a staggered cross: H1 comes in 8 m south of where it leaves. On the chart each arm of
// H1 splits into two arcs, one to each side of W, both leaving the arm at the same point and tangent to it.
// OSM has the arms hooked and only two of the four arcs, and runs H1 straight through the middle: all of that
// is dropped here and the crossing is built from the straight parts of the arms and of W.
{
  const T_M = 20; // from where an arm meets W to where its two arcs leave it
  const unit = (a, b) => {
    const l = dist(a, b);
    return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
  };
  const byOsm = id => lines.find(l => l.osmId === id);
  const armL = byOsm(200768575);
  const armR = byOsm(1064502099);
  const wLine = byOsm(200768576);
  const hub = armL && armL.ids[armL.ids.length - 1];
  if (!armL || !armR || !wLine || !hub || armR.ids[0] !== hub) throw new Error('H1-W1 crossing: the OSM lines are not as expected');
  // the straight parts: the arm on the west side ends at its first two nodes' line, the other starts at its last two
  const pl0 = P(armL.ids[0]);
  const pl1 = P(armL.ids[1]);
  const pr0 = P(armR.ids[armR.ids.length - 2]);
  const pr1 = P(armR.ids[armR.ids.length - 1]);
  const pw0 = P(wLine.ids[0]);
  const pw1 = P(wLine.ids[1]);
  const dl = unit(pl0, pl1); // along the west arm towards W
  const dr = unit(pr1, pr0); // along the east arm towards W
  const w = unit(pw0, pw1);
  const cross = (o, d, o2, d2) => {
    // the point o + a d that lies on the line o2 + b d2
    const det = d.x * -d2.y - d.y * -d2.x;
    const a = ((o2.x - o.x) * -d2.y - (o2.y - o.y) * -d2.x) / det;
    return { x: o.x + a * d.x, y: o.y + a * d.y };
  };
  const KL = cross(pl0, dl, pw0, w);
  const KR = cross(pr1, dr, pw0, w);
  // drop what OSM has there: the two arcs, the hooks of the arms, the chord through the middle
  for (let k = lines.length - 1; k >= 0; k--) {
    if (lines[k].kind === 'fillet' && lines[k].ids.some(id => Math.hypot(P(id).x + 221, P(id).y + 205) < 45)) lines.splice(k, 1);
  }
  const arms = [
    { K: KL, away: { x: -dl.x, y: -dl.y }, line: armL, atEnd: true },
    { K: KR, away: { x: -dr.x, y: -dr.y }, line: armR, atEnd: false }
  ];
  for (const arm of arms) {
    const tip = { x: arm.K.x + arm.away.x * T_M, y: arm.K.y + arm.away.y * T_M };
    const tipId = addNode(tip.x, tip.y);
    if (arm.atEnd) arm.line.ids = [arm.line.ids[0], tipId]; // west arm: its first node is far out, nothing in between
    else arm.line.ids = [tipId, ...arm.line.ids.slice(-2)]; // east arm: its last two nodes lie on the straight part
    arm.tipId = tipId;
    arm.tip = tip;
    for (const side of [1, -1]) {
      const b = { x: w.x * side, y: w.y * side };
      const alpha = Math.acos(arm.away.x * b.x + arm.away.y * b.y);
      const R = T_M * Math.tan(alpha / 2);
      const bis = { x: arm.away.x + b.x, y: arm.away.y + b.y };
      const bl = Math.hypot(bis.x, bis.y);
      const rad = R / Math.sin(alpha / 2);
      const c = { x: arm.K.x + (bis.x / bl) * rad, y: arm.K.y + (bis.y / bl) * rad };
      const onW = { x: arm.K.x + b.x * T_M, y: arm.K.y + b.y * T_M };
      const a0 = Math.atan2(tip.y - c.y, tip.x - c.x);
      let sweep = Math.atan2(onW.y - c.y, onW.x - c.x) - a0;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      while (sweep < -Math.PI) sweep += 2 * Math.PI;
      const steps = Math.max(5, Math.ceil((Math.abs(sweep) * R) / 2.5));
      const mid = [];
      for (let k = 1; k < steps; k++) mid.push(addNode(c.x + R * Math.cos(a0 + (sweep * k) / steps), c.y + R * Math.sin(a0 + (sweep * k) / steps)));
      const hit = nearestSegment(onW, l => l.kind === 'fillet' || l === arm.line);
      if (!hit || hit.d > 0.3) console.log('H1-W1 arc: the end on W is ' + (hit ? hit.d.toFixed(2) : '?') + ' m off W');
      const endId = nodeAt(hit, 0.15);
      lines.push({ kind: 'fillet', name: 'LINK-g' + ++arcsMade, ids: [tipId, ...mid, endId], clean: true });
    }
  }
  // H1 itself goes through the crossing as an S: from the tip of the west arm, tangent to it, through the crossing of W1 and W2
  // (the middle of the two tips) and on to the tip of the east arm, tangent to that. The route H1, H1 (and H1 to W1 or W2 at the
  // crossing) needs it.
  {
    const [aw, ae] = arms;
    const crossId = [...nodes.keys()].find(id => lines.some(l => l.kind === 'taxiway' && /^W[12]$/.test(l.name) && l.ids.includes(id)) && dist(P(id), { x: (aw.tip.x + ae.tip.x) / 2, y: (aw.tip.y + ae.tip.y) / 2 }) < 1);
    if (!crossId) throw new Error('H1-W1 crossing: no crossing node of W1 and W2 in the middle of the arms');
    const X = P(crossId);
    // an arc from a, leaving it in the direction d, through b: its points every 2.5 m (a and b left out)
    const arcThrough = (a, d, b) => {
      const c = { x: b.x - a.x, y: b.y - a.y };
      const len = Math.hypot(c.x, c.y);
      const delta = Math.atan2(d.x * c.y - d.y * c.x, d.x * c.x + d.y * c.y); // signed: chord to the left of d when positive
      const R = len / (2 * Math.abs(Math.sin(delta)));
      const side = Math.sign(delta);
      const ctr = { x: a.x - side * d.y * R, y: a.y + side * d.x * R };
      const a0 = Math.atan2(a.y - ctr.y, a.x - ctr.x);
      const sweep = side * 2 * Math.abs(delta);
      const steps = Math.max(4, Math.ceil((Math.abs(sweep) * R) / 2.5));
      const pts = [];
      for (let k = 1; k < steps; k++) pts.push({ x: ctr.x + R * Math.cos(a0 + (sweep * k) / steps), y: ctr.y + R * Math.sin(a0 + (sweep * k) / steps) });
      return { pts, R, turn: Math.abs(sweep) };
    };
    const dW = unit(P(armL.ids[0]), aw.tip); // along the west arm, towards the crossing
    const first = arcThrough(aw.tip, dW, X);
    // the same from the east tip, back towards the crossing (the direction there is the reverse of the way H1 runs)
    const second = arcThrough(ae.tip, { x: -dW.x, y: -dW.y }, X);
    const ids = [aw.tipId, ...first.pts.map(q => addNode(q.x, q.y)), crossId, ...second.pts.reverse().map(q => addNode(q.x, q.y)), ae.tipId];
    lines.push({ kind: 'taxiway', name: 'H1', ids, clean: true });
    console.log(`H1 through the crossing: two arcs R ${first.R.toFixed(1)} and ${second.R.toFixed(1)} m, turning ${((first.turn * 180) / Math.PI).toFixed(0)} deg each`);
  }
  console.log('H1-W1 crossing rebuilt: arms meet W at ' + KL.x.toFixed(1) + ',' + KL.y.toFixed(1) + ' and ' + KR.x.toFixed(1) + ',' + KR.y.toFixed(1));
}

// F meets B3 at a right angle (a T junction): on the chart F ends on B3 with two quarter arcs, one each way, that touch F's
// line at the same point. OSM has them as two bent ways of F (one a flat bump, and B3 with a 17 degree kink by the east
// one): B3 is made straight through the junction, and F ends where the arcs meet, with a circular arc to each side.
{
  const near = (id, x, y, r = 1) => dist(P(id), { x, y }) < r;
  const f = lines.find(l => l.kind === 'taxiway' && l.name === 'F' && l.ids.some(id => near(id, -589.161, -289.48)) && l.ids.some(id => near(id, -640.276, -286.998)));
  const arm = lines.find(l => l.kind === 'taxiway' && l.name === 'F' && l !== f && l.ids.some(id => near(id, -594.632, -238.473)));
  const b3 = lines.find(l => l.kind === 'taxiway' && l.name === 'B3' && l.ids.some(id => near(id, -640.276, -286.998)) && l.ids.some(id => near(id, -593.127, -235.42)));
  if (f && arm && b3) {
    const T_M = 35; // the arcs touch B3 and F this far from the crossing
    const unit = (p, q) => {
      const l = dist(p, q);
      return { x: (q.x - p.x) / l, y: (q.y - p.y) / l };
    };
    const fa = P(f.ids.find(id => near(id, -557.795, -318.341)));
    const fb = P(f.ids.find(id => near(id, -589.161, -289.48)));
    const dF = unit(fa, fb);
    const b3a = P(b3.ids.find(id => near(id, -593.127, -235.42)));
    const b3b = P(b3.ids.find(id => near(id, -640.276, -286.998)));
    const e = unit(b3a, b3b);
    // K: where F's line meets B3's
    const det = dF.x * -e.y - dF.y * -e.x;
    const sK = ((b3a.x - fa.x) * -e.y - (b3a.y - fa.y) * -e.x) / det;
    const K = { x: fa.x + dF.x * sK, y: fa.y + dF.y * sK };
    const u1 = { x: -dF.x, y: -dF.y };
    const joinF = { x: K.x + u1.x * T_M, y: K.y + u1.y * T_M };
    const jF = addNode(joinF.x, joinF.y);
    // F stops at the point where the arcs meet, and B3 goes straight through (its bent end vertices are dropped)
    f.ids = [...f.ids.slice(0, f.ids.findIndex(id => near(id, -589.161, -289.48)) + 1), jF];
    lines.splice(lines.indexOf(arm), 1);
    const arcs = [];
    for (const side of [1, -1]) {
      const u2 = { x: e.x * side, y: e.y * side };
      const cosA = u1.x * u2.x + u1.y * u2.y;
      const alpha = Math.acos(Math.max(-1, Math.min(1, cosA)));
      const R = T_M * Math.tan(alpha / 2);
      const bis = { x: u1.x + u2.x, y: u1.y + u2.y };
      const bl = Math.hypot(bis.x, bis.y);
      const c = { x: K.x + (bis.x / bl) * (R / Math.sin(alpha / 2)), y: K.y + (bis.y / bl) * (R / Math.sin(alpha / 2)) };
      const tB = { x: K.x + u2.x * T_M, y: K.y + u2.y * T_M };
      arcs.push({ side, R, c, tB });
    }
    // the B3 vertices within a few metres of the new tangent points go: the arcs end on new vertices of a straight B3
    b3.ids = b3.ids.filter(id => !(near(id, -594.632, -238.473, 1) || arcs.some(a => dist(P(id), a.tB) < 3 && dist(P(id), b3a) < 400 && dist(P(id), b3b) < 400 && !near(id, -216.082, 177.047, 1))));
    for (const { side, R, c, tB } of arcs) {
      const hit = nearestSegment(tB, l => l !== b3);
      const end = nodeAt(hit, 0.5);
      const a0 = Math.atan2(joinF.y - c.y, joinF.x - c.x);
      let sweep = Math.atan2(tB.y - c.y, tB.x - c.x) - a0;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      while (sweep < -Math.PI) sweep += 2 * Math.PI;
      const steps = Math.max(5, Math.ceil((Math.abs(sweep) * R) / 2.5));
      const mid = [];
      for (let k = 1; k < steps; k++) mid.push(addNode(c.x + R * Math.cos(a0 + (sweep * k) / steps), c.y + R * Math.sin(a0 + (sweep * k) / steps)));
      lines.push({ kind: 'fillet', name: 'LINK-fb' + side, ids: [jF, ...mid, end], clean: true });
      console.log(`F-B3: arc R ${R.toFixed(1)} m, ${((Math.abs(sweep) * 180) / Math.PI).toFixed(0)} deg, B3 vertex ${hit.d.toFixed(2)} m off its line`);
    }
  } else console.log('F-B3 junction: lines not found');
}

// L leaves Z with a straight stub of 25 m that ends in a 29 degree kink on the straight part of L (the fillet from A7 ends on that
// kink): the chart has an arc there, tangent to L and to Z. The kink and the stub's end on Z are the tangent points, so only
// the stub is replaced by the circular arc between them.
{
  const near = (id, x, y) => dist(P(id), { x, y }) < 0.2;
  const l = lines.find(q => q.kind === 'taxiway' && q.name === 'L' && q.ids.some(id => near(id, 280.504, 143.651)) && q.ids.some(id => near(id, 305.024, 150.492)));
  if (l) {
    const i1 = l.ids.findIndex(id => near(id, 280.504, 143.651));
    const i2 = l.ids.findIndex(id => near(id, 305.024, 150.492));
    if (Math.abs(i1 - i2) === 1) {
      const T1 = P(l.ids[i1]);
      const T2 = P(l.ids[i2]);
      const before = P(l.ids[i1 + (i1 > i2 ? 1 : -1)]); // the next vertex along the straight part of L
      const d1 = { x: (T1.x - before.x) / dist(T1, before), y: (T1.y - before.y) / dist(T1, before) }; // along L towards Z
      // Z at T2: along the line between its two neighbouring nodes, pointing west (the stub meets Z from the west side of T2, and
      // the arc must end on the east side of the corner K)
      const zl = lines.find(q => q.name === 'Z' && q.ids.includes(l.ids[i2]));
      const zi = zl.ids.indexOf(l.ids[i2]);
      const zA = P(zl.ids[Math.max(0, zi - 1)]);
      const zB = P(zl.ids[Math.min(zl.ids.length - 1, zi + 1)]);
      const zd = { x: (zB.x - zA.x) / dist(zA, zB), y: (zB.y - zA.y) / dist(zA, zB) };
      const dz = zd.x < 0 ? zd : { x: -zd.x, y: -zd.y };
      // the corner K of the two lines: T1 + a d1 = T2 + b dz
      const det = d1.x * -dz.y - d1.y * -dz.x;
      const a = ((T2.x - T1.x) * -dz.y - (T2.y - T1.y) * -dz.x) / det;
      const K = { x: T1.x + d1.x * a, y: T1.y + d1.y * a };
      const t1 = dist(K, T1);
      const u1 = { x: -d1.x, y: -d1.y };
      const u2 = { x: -dz.x, y: -dz.y };
      // T1 is fixed (the fillet from A7 ends there), so both tangent lengths are t1: the node on Z slides 0.4 m along Z
      const t2 = t1;
      Object.assign(nodes.get(l.ids[i2]), { x: K.x + u2.x * t2, y: K.y + u2.y * t2 });
      const T2n = P(l.ids[i2]);
      const alpha = Math.acos(u1.x * u2.x + u1.y * u2.y);
      const R = t1 * Math.tan(alpha / 2);
      const bis = { x: u1.x + u2.x, y: u1.y + u2.y };
      const bl = Math.hypot(bis.x, bis.y);
      const c = { x: K.x + (bis.x / bl) * (R / Math.sin(alpha / 2)), y: K.y + (bis.y / bl) * (R / Math.sin(alpha / 2)) };
      const a0 = Math.atan2(T1.y - c.y, T1.x - c.x);
      let sweep = Math.atan2(T2n.y - c.y, T2n.x - c.x) - a0;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      while (sweep < -Math.PI) sweep += 2 * Math.PI;
      const steps = Math.max(5, Math.ceil((Math.abs(sweep) * R) / 2.5));
      const mid = [];
      for (let k = 1; k < steps; k++) mid.push(addNode(c.x + R * Math.cos(a0 + (sweep * k) / steps), c.y + R * Math.sin(a0 + (sweep * k) / steps)));
      // order along the line: T1 ... mid ... T2 or the reverse
      l.ids.splice(Math.min(i1, i2) + 1, 0, ...(i1 < i2 ? mid : mid.reverse()));
      console.log(`L-Z arc: R ${R.toFixed(1)} m, ${((Math.abs(sweep) * 180) / Math.PI).toFixed(0)} deg, tangent lengths ${t1.toFixed(1)} and ${t2.toFixed(1)} m`);
    } else console.log('L-Z arc: the stub is not one segment');
  } else console.log('L-Z arc: line not found');
}

// The runways are straight: the vertices where taxiways join them (OSM ends of the taxiways, up to 1.6 m off the centre line
// near the 13R end) are put on the straight line between the two ends, else the centre line and both edges of the runway bend.
{
  let moved = 0;
  let worst = 0;
  for (const line of lines) {
    if (line.kind !== 'runway') continue;
    const a = P(line.ids[0]);
    const b = P(line.ids.at(-1));
    const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    for (const id of line.ids.slice(1, -1)) {
      const q = P(id);
      const t = ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / len2;
      const x = a.x + t * (b.x - a.x);
      const y = a.y + t * (b.y - a.y);
      const d = dist(q, { x, y });
      if (d < 0.001) continue;
      nodes.get(id).x = x;
      nodes.get(id).y = y;
      moved++;
      worst = Math.max(worst, d);
    }
  }
  console.log(`runways straightened: ${moved} vertices moved, at most ${worst.toFixed(2)} m`);
}

const pathId = new Map();
const makePathId = line => 'path_' + (line.osmId ? line.osmId.toString(36) : newId('').slice(-5)) + (line.kind[0] || 'x');
lines.forEach(line => pathId.set(line, makePathId(line)));
for (const [i, rwy] of RUNWAYS.entries()) {
  const line = lines[i];
  const first = P(line.ids[0]);
  const last = P(line.ids.at(-1));
  const length = dist(first, last);
  const along = m => ({ x: first.x + ((last.x - first.x) * m) / length, y: first.y + ((last.y - first.y) * m) / length });
  const tdA = addNode(along(TDZ_M).x, along(TDZ_M).y);
  const tdB = addNode(along(length - TDZ_M).x, along(length - TDZ_M).y);
  const place = (id, p) => {
    // keep the node ids of the line in order along the runway
    const pos = line.ids.findIndex(other => dist(first, P(other)) > dist(first, p));
    line.ids.splice(pos < 0 ? line.ids.length : pos, 0, id);
  };
  place(tdA, P(tdA));
  place(tdB, P(tdB));
  // The game draws the threshold markings from the runway end node; in its own airports that node lies 5-8 m inside
  // the end of the runway (the outline), so the zebra stops short of the white line. The end nodes are such nodes on
  // the runway path, THRESHOLD_SETBACK_M from its ends.
  const thrA = addNode(along(THRESHOLD_SETBACK_M).x, along(THRESHOLD_SETBACK_M).y);
  const thrB = addNode(along(length - THRESHOLD_SETBACK_M).x, along(length - THRESHOLD_SETBACK_M).y);
  place(thrA, P(thrA));
  place(thrB, P(thrB));
  runwayEnds.push(
    { id: 're_' + rwy.a, pathId: pathId.get(line), nodeId: thrA, rwy: rwy.name, end: rwy.a.replace(/^/, '') },
    { id: 're_' + rwy.b, pathId: pathId.get(line), nodeId: thrB, rwy: rwy.name, end: rwy.b }
  );
  touchdowns.push(
    { id: 'td_' + rwy.a, pathId: pathId.get(line), nodeId: tdA, rwy: rwy.name, end: rwy.a },
    { id: 'td_' + rwy.b, pathId: pathId.get(line), nodeId: tdB, rwy: rwy.name, end: rwy.b }
  );
}

// ---- stands and gates ----
const aprons = osm.elements
  .filter(e => e.type === 'way' && tagsOf(e).aeroway === 'apron' && e.geometry)
  .filter(e => !/holding|engine/i.test((tagsOf(e).ref || '') + (tagsOf(e).name || '')))
  .map(e => ({
    zone: (tagsOf(e).ref || tagsOf(e).name || 'APRON').toUpperCase(),
    pts: e.geometry.map(p => toXY(p.lat, p.lon))
  }));
const inside = (p, poly) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (poly[i].y > p.y !== poly[j].y > p.y && p.x < ((poly[j].x - poly[i].x) * (p.y - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c;
  }
  return c;
};
const centroid = pts => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });
const zoneOf = p => {
  const hit = aprons.find(a => inside(p, a.pts));
  if (hit) return hit.zone;
  let best = null;
  for (const a of aprons) {
    const d = dist(p, centroid(a.pts));
    if (!best || d < best.d) best = { d, zone: a.zone };
  }
  return best ? best.zone : 'APRON';
};

// The stands come from the AIP parking charts (data/aip-stands.json: the INS coordinates of every
// stand). OSM has gate points of the terminal (A12, B9...), but they are not stands: some are in
// places where no aircraft can stand, so they are not used.
const stands = [];
const aipStands = JSON.parse(readFileSync(AIP_STANDS, 'utf8')).stands;
const aipRefs = new Set(aipStands.map(a => a.ref));
const aip = [];
for (const a of aipStands) {
  // 36L and 36R are other ways of using the space of stand 36: only 36 is a stand of its own.
  // 39R is not one of these: it is a place of its own at the pier, with its own boarding bridge.
  const base = a.ref.match(/^(.*\d)[LR]$/)?.[1];
  if (base && aipRefs.has(base) && a.ref !== '39R') continue;
  if (LEFT_OUT.has(a.ref)) continue;
  aip.push({ ...toXY(a.lat, a.lon), ref: a.ref, gate: GATE_STANDS.has(a.ref), zone: a.zone, size: a.size, paveSize: a.paveSize, traffic: a.traffic });
}
const kept = [];
for (const s of stands) if (!kept.some(k => dist(k, s) <= STAND_MERGE_M)) kept.push(s);
// a stand is dropped where another stand is (36L and 36R are not, they are left out above)
for (const s of aip) {
  // R114 stands right next to R113 on the chart (PDC-1), so it is kept although the AIP puts it that close
  if (s.ref === 'R114' || !kept.some(k => dist(k, s) <= STAND_AIP_CLEAR_M)) kept.push(s);
}

const gates = [];
const leadPaths = [];
const usedLabels = new Set();
let skipped = 0;
// The lane of a stand must not run through other stands: an aircraft parked there would be behind
// the pushback. So the stand is not joined at the nearest point of the network, but where the
// lane is short and clear of the other stands.
const laneBlockers = (s, q) => {
  const dx = q.x - s.x;
  const dy = q.y - s.y;
  const len2 = dx * dx + dy * dy || 1;
  let count = 0;
  for (const o of kept) {
    if (o === s) continue;
    const t = Math.max(0, Math.min(1, ((o.x - s.x) * dx + (o.y - s.y) * dy) / len2));
    if (Math.hypot(o.x - (s.x + t * dx), o.y - (s.y + t * dy)) < LANE_CLEAR_M) count++;
  }
  return count;
};
// the point where the lane of a stand meets the taxiway the chart gives it: straight ahead of the
// stand, or else the nearest point of that taxiway
const accessSegment = (s, rule = ACCESS[s.ref]) => {
  if (!rule) return null;
  let ahead = null;
  let near = null;
  lines.forEach((line, li) => {
    if (line.kind !== 'taxiway' || line.lane || !rule.tw.test(line.name)) return;
    for (let i = 0; i + 1 < line.ids.length; i++) {
      const a = P(line.ids[i]);
      const b = P(line.ids[i + 1]);
      const hit = onSegment(s, a, b);
      if (!near || hit.d < near.d) near = { ...hit, li, seg: i };
      // the ray from the stand along its direction against this segment
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const den = rule.dir.x * ey - rule.dir.y * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = ((a.x - s.x) * ey - (a.y - s.y) * ex) / den;
      const u = ((a.x - s.x) * rule.dir.y - (a.y - s.y) * rule.dir.x) / den;
      if (t <= 0 || t > 260 || u < 0 || u > 1) continue;
      if (!ahead || t < ahead.d) {
        ahead = { t: u, q: { x: a.x + u * ex, y: a.y + u * ey }, d: t, li, seg: i };
      }
    }
  });
  const hit = ahead || near;
  if (!hit) console.warn(`stand ${s.ref}: no taxiway for its lane`);
  return hit;
};
const bestSegment = s => {
  let best = null;
  lines.forEach((line, li) => {
    if (line.kind === 'runway' || line.kind === 'fillet') return;
    for (let i = 0; i + 1 < line.ids.length; i++) {
      const hit = onSegment(s, P(line.ids[i]), P(line.ids[i + 1]));
      if (hit.d > STAND_MAX_M || (best && hit.d >= best.score)) continue;
      const score = hit.d + LANE_BLOCKED_COST_M * laneBlockers(s, hit.q);
      if (!best || score < best.score) best = { ...hit, li, seg: i, score };
    }
  });
  return best;
};

// The lanes of the aprons AG and AL go on, on the charts (PDC-3), to where the lead-ins of some stands
// join them (G192, G184 on M10; L3 on M30); the OSM lines stop short of those points.
for (const { name, to } of [
  { name: 'M10', to: { x: -1777, y: -622 } },
  { name: 'M30', to: { x: -1330, y: -849 } }
]) {
  let best = null;
  for (const line of lines) {
    if (line.kind !== 'taxiway' || line.name !== name) continue;
    for (const atStart of [true, false]) {
      const d = dist(P(atStart ? line.ids[0] : line.ids.at(-1)), to);
      if (!best || d < best.d) best = { d, line, atStart };
    }
  }
  if (best && best.d < 80 && best.d > 3) {
    const id = addNode(to.x, to.y);
    if (best.atStart) best.line.ids.unshift(id);
    else best.line.ids.push(id);
    console.log(`${name} extended by ${best.d.toFixed(0)} m`);
  } else console.warn(`${name}: no end to extend`);
}
// The slanted lead-in lines of the stands A1-A4 are OSM lanes that run through the stand points (so
// the lead-in would be a metre long, without a direction): they are taken out, and the stands get
// a lead-in from the lane M20 (ACCESS) that is as long as the dashed line on the chart.
{
  const aStands = kept.filter(s => /^A[1-4]$/.test(s.ref || ''));
  let removed = 0;
  for (let k = lines.length - 1; k >= 0; k--) {
    const line = lines[k];
    if (line.kind !== 'taxiway' || !line.name.startsWith('LINK-')) continue;
    let near = false;
    for (let i = 0; i + 1 < line.ids.length && !near; i++) near = aStands.some(s => onSegment(s, P(line.ids[i]), P(line.ids[i + 1])).d < 3);
    if (near) {
      lines.splice(k, 1);
      removed++;
    }
  }
  console.log(`apron AA: ${removed} lanes through the stands removed`);
}

// The cargo stands: OSM has a curved lane to each of them that runs right up to the stand point
// (and past it), so the lead-in of the stand would be a few metres long and without a direction:
// the aircraft stood across the stand, and could not be pushed back. The lanes are taken out, the
// stands get a lead-in from the lane E like all the other stands (ACCESS), and the lane E is a
// longer at its end: the lead-ins of the two stands at that end are square to it, and the lane has
// room behind the place where the aircraft stops after the pushback.
{
  const cargo = kept.filter(s => /^C[1-4]$/.test(s.ref || ''));
  let removed = 0;
  for (let k = lines.length - 1; k >= 0; k--) {
    const line = lines[k];
    if (line.kind !== 'taxiway') continue;
    const ends = [line.ids[0], line.ids.at(-1)].map(P);
    if (cargo.some(s => ends.some(e => dist(e, s) <= CARGO_LANE_END_M))) {
      lines.splice(k, 1);
      removed++;
    }
  }
  const lane = lines.find(l => l.kind === 'taxiway' && l.name === 'E' && cargo.some(s => l.ids.some(id => dist(P(id), s) < 200)));
  if (lane && cargo.length) {
    const toStand = id => Math.min(...cargo.map(s => dist(P(id), s)));
    const atStart = toStand(lane.ids[0]) < toStand(lane.ids.at(-1));
    const end = atStart ? 0 : lane.ids.length - 1;
    const p = P(lane.ids[end]);
    const q = P(lane.ids[atStart ? 1 : end - 1]);
    const len = dist(p, q) || 1;
    const more = addNode(p.x + ((p.x - q.x) / len) * CARGO_LANE_EXTRA_M, p.y + ((p.y - q.y) / len) * CARGO_LANE_EXTRA_M);
    if (atStart) lane.ids.unshift(more);
    else lane.ids.push(more);
    // the extension is only there for the game (the line to push back onto); it has no pavement
    lane.tail = { x: p.x, y: p.y, atStart };
  }
  console.log(`cargo apron: ${removed} lanes to the stands removed${lane ? ', lane E extended' : ', LANE E NOT FOUND'}`);
}

// The corner where H1 turns into H2 is a hand-traced bend (OSM way 208797791) with a kink at its end.
// The charts draw one arc, 20 m in radius: it is tangent to the last stretch of H1 and the first of H2,
// the two end nodes slide along their lines to the tangent points.
{
  const R_M = 20;
  const bend = lines.find(l => l.osmId === 208797791);
  const h1 = lines.find(l => l.osmId === 1064502099);
  const h2 = lines.find(l => l.osmId === 1231342416);
  if (bend && h1 && h2) {
    const aId = h1.ids.at(-1);
    const bId = h2.ids[0];
    const unit = (p, q) => {
      const l = dist(p, q);
      return { x: (q.x - p.x) / l, y: (q.y - p.y) / l };
    };
    const dA = unit(P(h1.ids.at(-2)), P(aId)); // heading into the corner
    const dB = unit(P(bId), P(h2.ids[1])); // heading out of it
    // K: where the two lines cross
    const A = P(aId);
    const B = P(bId);
    const det = dA.x * -dB.y - dA.y * -dB.x;
    const sA = ((B.x - A.x) * -dB.y - (B.y - A.y) * -dB.x) / det;
    const K = { x: A.x + dA.x * sA, y: A.y + dA.y * sA };
    const turn = Math.acos(Math.max(-1, Math.min(1, dA.x * dB.x + dA.y * dB.y)));
    const T = R_M * Math.tan(turn / 2);
    const TA = { x: K.x - dA.x * T, y: K.y - dA.y * T };
    const TB = { x: K.x + dB.x * T, y: K.y + dB.y * T };
    const side = dA.x * dB.y - dA.y * dB.x > 0 ? 1 : -1; // 1: the turn is to the left
    const C = { x: TA.x - side * dA.y * R_M, y: TA.y + side * dA.x * R_M };
    const a0 = Math.atan2(TA.y - C.y, TA.x - C.x);
    const sweep = side * turn;
    const steps = Math.max(4, Math.ceil(Math.abs(sweep) / (4 * (Math.PI / 180))));
    const mid = [];
    for (let i = 1; i < steps; i++) mid.push(addNode(C.x + R_M * Math.cos(a0 + (sweep * i) / steps), C.y + R_M * Math.sin(a0 + (sweep * i) / steps)));
    nodes.get(aId).x = TA.x;
    nodes.get(aId).y = TA.y;
    nodes.get(bId).x = TB.x;
    nodes.get(bId).y = TB.y;
    bend.ids = [aId, ...mid, bId];
    bend.clean = true;
    console.log('H1-H2 corner arc radius ' + R_M + ' m, turn ' + Math.round((turn * 180) / Math.PI) + ' deg, end nodes moved ' + dist(A, TA).toFixed(1) + ' and ' + dist(B, TB).toFixed(1) + ' m');
  } else console.log('H1-H2 corner: lines not found');
}

const standPaving = [];
const loopPaving = [];
const convexHull = pts => {
  const sorted = [...pts].sort((p, q) => p.x - q.x || p.y - q.y);
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const build = list => {
    const h = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h.at(-2), h.at(-1), p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...build(sorted), ...build([...sorted].reverse())];
};
// The paving of a stand ends square at the point where its lead-in meets the taxiway; when the lead comes in
// at a slant the corner of that end pokes out past the far edge of the taxiway (small steps in the edge of
// the apron). The cut is the far edge of the taxiway strip: the paving does not go past it.
const cutOf = (hit, spot) => {
  const line = lines[hit.li];
  if (!line || line.kind !== 'taxiway') return null;
  const a = P(line.ids[hit.seg]);
  const b = P(line.ids[hit.seg + 1]);
  const l = dist(a, b) || 1;
  let nx = -(b.y - a.y) / l;
  let ny = (b.x - a.x) / l;
  if (nx * (spot.x - hit.q.x) + ny * (spot.y - hit.q.y) > 0) {
    nx = -nx;
    ny = -ny;
  }
  // n points away from the stand; the paving may reach hw - 0.3 m past the centre line of the taxiway
  const hw = (line.width ?? (line.lane ? 15 : TAXIWAY_WIDTH)) / 2;
  return { nx, ny, c: nx * hit.q.x + ny * hit.q.y + hw - 0.3 };
};
const lane15Node = new Map();
const lane15Ids = route => {
  const loc = ([cx, cy]) => {
    const px = cx / 1.5 + 60;
    const py = cy / 1.5 + 80;
    const m = 0.3315;
    return { x: LANE15.anchor.x + m * (px * RIGHT.x - py * UP.x), y: LANE15.anchor.y + m * (px * RIGHT.y - py * UP.y) };
  };
  if (!lane15Node.has('J')) {
    const hit = nearestSegment(loc(LANE15.join), line => line.kind !== 'taxiway' || line.name !== 'G');
    lane15Node.set('J', nodeAt(hit, STAND_REUSE_NODE_M));
    console.log(`lane of G152-G155 joins G ${hit.d.toFixed(1)} m from the traced point`);
  }
  return ['J', ...route].map(k => {
    if (!lane15Node.has(k)) {
      const q = loc(LANE15.pts[k]);
      lane15Node.set(k, addNode(q.x, q.y));
    }
    return lane15Node.get(k);
  });
};
for (const s of kept) {
  const route = LANE15.routes[s.ref];
  const routeIds = route && lane15Ids(route);
  const lead = LEAD_CURVES[s.ref];
  const hit = route
    ? null
    : lead
      ? nearestSegment({ x: lead[0][0], y: lead[0][1] }, line => line.kind !== 'taxiway' || !LEAD_TW.test(line.name))
      : accessSegment(s) || bestSegment(s);
  if (!hit && !route) {
    skipped++;
    continue;
  }
  const attach = route ? routeIds.at(-1) : nodeAt(hit, STAND_REUSE_NODE_M);
  // a stand with its own way out: the lead-out leaves somewhere else than the lead-in comes from
  const outHit = ACCESS[s.ref]?.out && accessSegment(s, ACCESS[s.ref].out);
  let attachOut = outHit ? nodeAt(outHit, STAND_REUSE_NODE_M) : attach;
  // a stand of Apron 1 close to the west edge: pulled in along its lead-in, so the nose and the tug stay on the apron
  if (s.zone === 'APRON 1' || zoneOf(s) === 'APRON 1') {
    const to = P(attach);
    const len = dist(s, to) || 1;
    for (let k = 0; k < 40 && distToWestEdge(s) < EDGE_CLEAR_M; k++) {
      s.x += (to.x - s.x) / len;
      s.y += (to.y - s.y) / len;
    }
  }
  const spot = s;
  const standNode = addNode(spot.x, spot.y);
  // like the game's own airport: a gate has the one lead path (the tug pushes back along it), a
  // stand has a lead-in and a lead-out (the aircraft leaves on its own power)
  const hook = HOOK_STANDS[s.ref];
  const backLane = BACK_LANE.stands.includes(s.ref);
  // (39R: the paving is straight up to where the bend begins; that of 39 is its diagonal, to the taxiway)
  const paveTo = s.ref === '39R' ? { x: lead.at(-1)[0], y: lead.at(-1)[1] } : P(attach);
  standPaving.push({ a: spot, b: paveTo, w: PAVED_WIDTH[s.paveSize || s.size || 'C'] || 42, cut: hit && !lead ? cutOf(hit, spot) : null, back: hook ? 36 : backLane ? BACK_LANE.tail + 4 : undefined });
  const pushBreak = PUSH_BREAKS[s.ref];
  if (hook || backLane) {
    // the nose is towards the taxiway: u points from the dot to the point where the lane meets it
    const at = P(attach);
    const l = dist(at, spot) || 1;
    const u = { x: (at.x - spot.x) / l, y: (at.y - spot.y) / l };
    const n = { x: -u.y, y: u.x };
    let ids;
    if (backLane) {
      const tail = BACK_LANE.tail;
      const behind = addNode(spot.x - tail * u.x, spot.y - tail * u.y);
      if (!BACK_LANE.join) {
        // J: where the lane leaves A1, on the line of the first stand a little way up the taxiway from it
        const hereLine = lines[hit.li];
        const first = { x: spot.x + BACK_LANE.joinAhead * n.x, y: spot.y + BACK_LANE.joinAhead * n.y };
        const jHit = nearestSegment(first, (line, li) => li !== hit.li || line.kind !== 'taxiway');
        BACK_LANE.join = nodeAt(jHit, STAND_REUSE_NODE_M);
        BACK_LANE.nodes = [BACK_LANE.join];
        console.log(`back lane of ${hereLine.name} joins at ${P(BACK_LANE.join).x.toFixed(1)}, ${P(BACK_LANE.join).y.toFixed(1)}`);
      }
      BACK_LANE.nodes.push(behind);
      ids = [...BACK_LANE.nodes];
      console.log(`back lane ${s.ref}: nose ${Math.round(((Math.atan2(u.x, u.y) * 180) / Math.PI + 360) % 360)}`);
    } else {
      // chart pixels -> local metres, anchored on the dot of this stand
      const loc = ([cx, cy]) => {
        const dx = (cx - hook.dot[0]) * (hook.scale ?? PDC_M_PER_PX);
        const up = -(cy - hook.dot[1]) * (hook.scale ?? PDC_M_PER_PX);
        return { x: spot.x + dx * RIGHT.x + up * UP.x, y: spot.y + dx * RIGHT.y + up * UP.y };
      };
      // a Catmull-Rom curve through the traced points of the loop
      const curve = pts => {
        const out = [];
        for (let i = 0; i + 1 < pts.length; i++) {
          const p0 = pts[Math.max(0, i - 1)];
          const p1 = pts[i];
          const p2 = pts[i + 1];
          const p3 = pts[Math.min(pts.length - 1, i + 2)];
          for (let k = 0; k < 4; k++) {
            const t = k / 4;
            const f = c => 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t * t + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t ** 3);
            out.push({ x: f('x'), y: f('y') });
          }
        }
        out.push(pts.at(-1));
        return out;
      };
      const start = loc(hook.from);
      const lineEnd = loc(hook.line);
      const arc = curve([lineEnd, ...hook.arc.map(loc)]);
      // the lane leaves A1 at the nearest point of the taxiway that the lead-in of the stand is on
      const startHit = nearestSegment(start, hook.startOn ? line => line.kind !== 'taxiway' || line.name !== hook.startOn : (line, li) => li !== hit.li);
      const startNode = nodeAt(startHit, STAND_REUSE_NODE_M);
      const loop = [lineEnd, ...arc.slice(1)];
      ids = [startNode, ...loop.map(p => addNode(p.x, p.y))];
      // the way out is straight along the dashed axis of the stand, to the taxiway
      attachOut = nodeAt(nearestSegment(loc(hook.out), (line, li) => li !== hit.li), STAND_REUSE_NODE_M);
      // paving under the whole loop (the island edge of the OSM data is closer than on the chart)
      const hull = [];
      for (const p of [start, ...loop, spot]) for (let k = 0; k < 16; k++) hull.push({ x: p.x + 9 * Math.cos((k * Math.PI) / 8), y: p.y + 9 * Math.sin((k * Math.PI) / 8) });
      loopPaving.push(convexHull(hull));
      console.log(`hook ${s.ref}: nose ${Math.round(((Math.atan2(u.x, u.y) * 180) / Math.PI + 360) % 360)}, joins ${lines[startHit.li].name} ${startHit.d.toFixed(1)} m from the traced start`);
    }
    leadPaths.push({ kind: 'leadin', ids: [...ids, standNode] });
  } else if (route) {
    leadPaths.push({ kind: 'leadin', ids: [...routeIds, standNode] });
  } else if (lead) {
    // A Y of lead-ins: the stem of each gate, and once the two branches to H1 and to H2. The game pushes
    // back along lead-ins only, to the first node with a taxi line on it, so the aircraft ends up on H1 or
    // on H2, far from the building. No taxi line and no pushBreak may sit where the branches meet: the
    // push would end there. (Two whole lead-ins of a gate with a shared trunk froze the game on load.)
    const split = LEAD_H2.at + 1;
    if (!leadBranchesMade) {
      leadBranchesMade = true;
      const [hx, hy] = from39(LEAD_H2.pts[0]);
      const fromH2 = nodeAt(nearestSegment({ x: hx, y: hy }, line => line.kind !== 'taxiway' || line.name !== 'H2'), STAND_REUSE_NODE_M);
      const toH2 = [fromH2, ...h2Arc().map(leadNode), leadNode(lead[split])];
      // The facing of each end is given: the game then offers it without its checks of the turns, which the S
      // of 39 fails for a heavy.
      leadPaths.push({ kind: 'leadin', ids: [attach, ...lead.slice(1, split + 1).map(leadNode)], pushBreakAt: attach, pushDir: 'SE' });
      leadPaths.push({ kind: 'leadin', ids: toH2, pushBreakAt: fromH2, pushDir: 'SW' });
      // the paving under the arc from H2
      for (let i = 0; i + 1 < toH2.length; i++) standPaving.push({ a: { ...P(toH2[i]) }, b: { ...P(toH2[i + 1]) }, w: 24, cut: null });
    }
    leadPaths.push({ kind: 'leadin', ids: [...lead.slice(split).map(leadNode), standNode] });
  } else if (pushBreak) {
    const a = P(attach);
    const t = Math.min(pushBreak.at / (dist(a, spot) || 1), 0.9);
    const mid = addNode(a.x + (spot.x - a.x) * t, a.y + (spot.y - a.y) * t);
    leadPaths.push({ kind: 'leadin', ids: [attach, mid, standNode], pushBreakAt: mid, pushDir: pushBreak.dir });
  } else {
    leadPaths.push({ kind: 'leadin', ids: [attach, standNode] });
  }
  if (!s.gate) leadPaths.push({ kind: 'leadout', ids: route ? [standNode, ...[...routeIds].reverse()] : [standNode, attachOut] });
  if (outHit) standPaving.push({ a: spot, b: P(attachOut), w: PAVED_WIDTH[s.paveSize || s.size || 'C'] || 42, cut: cutOf(outHit, spot) });
  let label = s.ref;
  for (let n = 2; usedLabels.has(label); n++) label = s.ref + '_' + n;
  usedLabels.add(label);
  gates.push({
    id: 'gate_' + label.toLowerCase().replace(/[^a-z0-9]/g, ''),
    nodeId: standNode,
    label,
    zone: s.zone || zoneOf(s),
    kind: s.gate ? 'gate' : 'stand',
    size: s.size || 'C',
    traffic: s.traffic || ['Passenger'],
    routes: ['schengen', 'nonschengen', 'domestic'],
    ...(TAXI_OUT.has(s.ref) ? { taxiOut: true, taxiOutSize: s.size || 'C' } : {})
  });
}

const straight = n => Array.from({ length: n - 1 }, () => ({ type: 'straight' }));

// ---- probe: test gates in the open, with different shapes (node --probe) ----
// Why a gate cannot be pushed back is not documented; these gates T1..T8 are in clear space, far
// from every other stand, so what is left is the shape of the gate itself. Spawn an aircraft at
// each in the game's debug panel and see for which ones PSHBK offers a facing.
const pushBreaks = [];
if (process.argv.includes('--probe')) {
  const SITE_GAP_M = 160;
  const sites = [];
  const farFrom = (p, skipNode) => {
    for (const n of nodes.values()) if (n.id !== skipNode && dist(n, p) < 90) return false;
    return true;
  };
  lines.forEach((line, li) => {
    if (line.kind !== 'taxiway' || line.lane) return;
    for (let i = 0; i + 1 < line.ids.length; i++) {
      const a = P(line.ids[i]);
      const b = P(line.ids[i + 1]);
      const len = dist(a, b);
      if (len < 80) continue;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      for (const side of [1, -1]) {
        const n = { x: (-(b.y - a.y) / len) * side, y: ((b.x - a.x) / len) * side };
        const clear = [40, 80, 120, 150].every(m => {
          const p = { x: mid.x + n.x * m, y: mid.y + n.y * m };
          return nodes.size && [...nodes.values()].every(o => dist(o, p) > 70);
        });
        if (!clear || sites.some(s => dist(s.mid, mid) < SITE_GAP_M)) continue;
        sites.push({ li, seg: i, mid, n });
        break;
      }
    }
  });
  void farFrom;
  const VARIANTS = [
    { label: 'T1', lane: 100 },
    { label: 'T2', lane: 100, flag: 'short' },
    { label: 'T3', lane: 100, midNode: true },
    { label: 'T4', lane: 100, midNode: true, pushBreak: true },
    { label: 'T5', lane: 100, leadout: true },
    { label: 'T6', lane: 60 },
    { label: 'T7', lane: 130 },
    { label: 'T8', lane: 100, stand: true }
  ];
  VARIANTS.forEach((v, k) => {
    const site = sites[k];
    if (!site) return;
    const attach = nodeAt({ li: site.li, seg: site.seg, q: site.mid }, STAND_REUSE_NODE_M);
    const at = P(attach);
    const spot = { x: at.x + site.n.x * v.lane, y: at.y + site.n.y * v.lane };
    const gateNode = addNode(spot.x, spot.y);
    const ids = [attach];
    let midId = null;
    if (v.midNode) {
      midId = addNode(spot.x - site.n.x * 15, spot.y - site.n.y * 15);
      ids.push(midId);
    }
    ids.push(gateNode);
    leadPaths.push({ kind: 'leadin', ids, pushBreakAt: v.pushBreak ? midId : null, n: site.n });
    if (v.leadout || v.stand) leadPaths.push({ kind: 'leadout', ids: [gateNode, attach] });
    gates.push({
      id: 'gate_' + v.label.toLowerCase(),
      nodeId: gateNode,
      label: v.label,
      zone: 'PROBE',
      kind: v.stand ? 'stand' : 'gate',
      size: 'C',
      traffic: ['Passenger'],
      routes: ['schengen', 'nonschengen', 'domestic'],
      ...(v.flag ? { pushback: v.flag } : {})
    });
    console.log(`probe ${v.label}: ${JSON.stringify(v)} at ${Math.round(spot.x)},${Math.round(spot.y)}`);
  });
  if (sites.length < VARIANTS.length) console.log(`probe: only ${sites.length} clear sites`);
}

// ---- spurs: short unnamed lanes that lead nowhere (no stand, no other line at one end) are painted
// bits of apron in OSM, not taxiways; they would show as stubs on the map ----
{
  let removed = 0;
  for (let again = true; again; ) {
    again = false;
    const use = new Map();
    for (const line of lines) for (const id of new Set(line.ids)) use.set(id, (use.get(id) || 0) + 1);
    for (const lp of leadPaths) for (const id of lp.ids) use.set(id, (use.get(id) || 0) + 1);
    for (const g of gates) use.set(g.nodeId, (use.get(g.nodeId) || 0) + 1);
    for (let k = lines.length - 1; k >= 0; k--) {
      const line = lines[k];
      if (line.kind !== 'taxiway' || !line.name.startsWith('LINK-')) continue;
      let len = 0;
      for (let i = 0; i + 1 < line.ids.length; i++) len += dist(P(line.ids[i]), P(line.ids[i + 1]));
      const open = [line.ids[0], line.ids.at(-1)].some(id => use.get(id) < 2);
      if (!open || len > 45) continue;
      lines.splice(k, 1);
      removed++;
      again = true;
    }
  }
  console.log(`spurs removed: ${removed}`);
}

// M10 joins A1 in a wye (OSM ways 369560492 and 369560493, each traced by hand with a bend in it).
// The chart draws one clean arc on each side: replace the traced points by the arc that is tangent
// to the end of M10 and to A1, and move the A1 node to where the arc meets it.
{
  const deg = Math.PI / 180;
  const fillets = [
    { osmId: 369560492, side: 1, a1First: true }, // left of the heading of M10
    { osmId: 369560493, side: -1, a1First: false }
  ];
  for (const fl of fillets) {
    const line = lines.find(l => l.osmId === fl.osmId);
    if (!line) continue;
    const eId = fl.a1First ? line.ids.at(-1) : line.ids[0];
    const aId = fl.a1First ? line.ids[0] : line.ids.at(-1);
    const m10 = lines.find(l => l.osmId === 30118824);
    const E = P(eId);
    const prev = P(m10.ids.at(-1) === eId ? m10.ids.at(-2) : m10.ids[1]);
    const h = Math.atan2(E.x - prev.x, E.y - prev.y); // the heading of M10 into the wye
    const ln = { x: -Math.cos(h), y: Math.sin(h) }; // its left normal
    const A = P(aId);
    const a1 = lines.find(l => l.osmId === 11697169);
    const k = a1.ids.indexOf(aId);
    const B = P(a1.ids[k === 0 ? 1 : k - 1]);
    const len = dist(A, B);
    const u = { x: (B.x - A.x) / len, y: (B.y - A.y) / len };
    const n = { x: -u.y, y: u.x };
    const d0 = n.x * (E.x - A.x) + n.y * (E.y - A.y);
    const kk = fl.side * (n.x * ln.x + n.y * ln.y);
    const r = Math.max(...[d0 / (1 - kk), d0 / (-1 - kk)].filter(v => v > 0));
    const C = { x: E.x + fl.side * r * ln.x, y: E.y + fl.side * r * ln.y };
    const dC = n.x * (C.x - A.x) + n.y * (C.y - A.y);
    const T = { x: C.x - dC * n.x, y: C.y - dC * n.y };
    const a0 = Math.atan2(E.y - C.y, E.x - C.x);
    let sweep = Math.atan2(T.y - C.y, T.x - C.x) - a0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const steps = Math.max(4, Math.ceil(Math.abs(sweep) / (4 * deg)));
    const mid = [];
    for (let i = 1; i < steps; i++) {
      const a = a0 + (sweep * i) / steps;
      mid.push(addNode(C.x + r * Math.cos(a), C.y + r * Math.sin(a)));
    }
    nodes.get(aId).x = T.x;
    nodes.get(aId).y = T.y;
    line.ids = fl.a1First ? [aId, ...mid.reverse(), eId] : [eId, ...mid, aId];
    line.clean = true; // no smoothing: the arc is exact
    console.log('M10-A1 fillet radius ' + r.toFixed(1) + ' m, A1 node moved ' + dist(A, T).toFixed(1) + ' m');
  }
}

// ---- smooth lines: OSM has every taxiway as it was clicked, with jitter in the straight parts and
// corners in the arcs. Between the nodes that other lines or stand lanes join, a chain is thinned
// out (Douglas-Peucker) and its gentle corners are rounded (Chaikin), so straights are straight and
// arcs are arcs. The joined nodes stay where they are. ----
{
  const use = new Map();
  for (const line of lines) for (const id of new Set(line.ids)) use.set(id, (use.get(id) || 0) + 1);
  for (const lp of leadPaths) for (const id of lp.ids) use.set(id, (use.get(id) || 0) + 1);
  let before = 0;
  let after = 0;
  for (const line of lines) {
    if (line.kind === 'runway' || line.clean || line.ids.length < 3) continue;
    const ids = line.ids;
    const result = [ids[0]];
    let from = 0;
    for (let i = 1; i < ids.length; i++) {
      if (i !== ids.length - 1 && use.get(ids[i]) < 2) continue;
      // the chain ids[from..i]
      const chain = ids.slice(from, i + 1);
      before += chain.length;
      if (chain.length < 3) {
        result.push(...chain.slice(1));
        after += chain.length;
      } else {
        const pts = round(rdp(chain.map(id => ({ ...P(id) }))));
        for (const id of chain.slice(1, -1)) nodes.delete(id);
        for (const q of pts.slice(1, -1)) result.push(addNode(q.x, q.y));
        result.push(chain.at(-1));
        after += pts.length;
      }
      from = i;
    }
    line.ids = result;
  }
  console.log(`smoothing: ${before} chain points -> ${after}`);
}

// ---- real lines and arcs: after the smoothing a line is still a string of points. Here every chain
// between two joined nodes is cut into straight spans and circular arcs (the span types of the game's
// own files): the longest straight piece or arc that stays within FIT_TOL_M of the points. Only the
// nodes at the ends of the pieces stay; the points between them are dropped. ----
const FIT_TOL_M = 0.3;
const FIT_MAX_SWEEP = 1.75; // an arc this wide (rad) is split in two, like in the LSZH
// the signed offset of p from the chord a->b (positive on the left) and its place along it
const chordFrame = (a, b) => {
  const l = dist(a, b) || 1;
  return p => ({ along: ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l, off: ((p.y - a.y) * (b.x - a.x) - (p.x - a.x) * (b.y - a.y)) / l, l });
};
// the points that a piece must follow: the vertices and the middles of the segments between them
const fitProbe = (pts, i, j) => {
  const out = [];
  for (let m = i; m < j; m++) {
    if (m > i) out.push(pts[m]);
    out.push({ x: (pts[m].x + pts[m + 1].x) / 2, y: (pts[m].y + pts[m + 1].y) / 2 });
  }
  return out;
};
const lineFit = (pts, i, j) => {
  const f = chordFrame(pts[i], pts[j]);
  let worst = 0;
  for (const q of fitProbe(pts, i, j)) {
    const o = f(q);
    worst = Math.max(worst, Math.abs(o.off), o.along < 0 ? -o.along : 0, o.along > o.l ? o.along - o.l : 0);
  }
  return worst;
};
// the circle through the ends of the piece with the given bulge (tan of a quarter of the sweep)
const arcOf = (a, b, bulge) => {
  const c = dist(a, b);
  const theta = 4 * Math.atan(Math.abs(bulge));
  const R = c / (2 * Math.sin(theta / 2));
  const h = Math.sqrt(Math.max(0, R * R - (c / 2) * (c / 2))) * (theta > Math.PI ? -1 : 1);
  const u = { x: (b.x - a.x) / c, y: (b.y - a.y) / c };
  const left = { x: -u.y, y: u.x };
  const side = bulge > 0 ? 1 : -1; // the side the arc bulges to (left of a->b)
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return { R, theta, center: { x: mid.x - left.x * h * side, y: mid.y - left.y * h * side }, side };
};
const arcFit = (pts, i, j) => {
  const a = pts[i];
  const b = pts[j];
  if (dist(a, b) < 1) return null;
  const probes = fitProbe(pts, i, j);
  const f = chordFrame(a, b);
  const mean = probes.reduce((s, q) => s + f(q).off, 0) / probes.length;
  const sign = mean >= 0 ? 1 : -1;
  const dev = k => {
    const arc = arcOf(a, b, sign * k);
    let worst = 0;
    for (const q of probes) worst = Math.max(worst, Math.abs(dist(q, arc.center) - arc.R));
    return worst;
  };
  let lo = 1e-4;
  let hi = 0.9;
  for (let n = 0; n < 40; n++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (dev(m1) < dev(m2)) hi = m2;
    else lo = m1;
  }
  const k = (lo + hi) / 2;
  return { err: dev(k), bulge: sign * k };
};
// pieces of a chain of points: [{ i, j, arc?: bulge }]
const fitChain = pts => {
  const pieces = [];
  let i = 0;
  while (i + 1 < pts.length) {
    let jl = i + 1;
    while (jl + 1 < pts.length && lineFit(pts, i, jl + 1) <= FIT_TOL_M) jl++;
    let ja = i + 1;
    let best = null;
    for (let k = i + 3; k < pts.length; k++) {
      const r = arcFit(pts, i, k);
      if (!r || r.err > FIT_TOL_M) break;
      ja = k;
      best = r;
    }
    const lenTo = j => {
      let s = 0;
      for (let m = i; m < j; m++) s += dist(pts[m], pts[m + 1]);
      return s;
    };
    if (best && ja > jl && lenTo(ja) > lenTo(jl) + 1) {
      pieces.push({ i, j: ja, bulge: best.bulge });
      i = ja;
    } else {
      pieces.push({ i, j: jl });
      i = jl;
    }
  }
  return pieces;
};
// the points of an arc piece, for the pavement
const sampleArc = (a, b, bulge, step = 1.5) => {
  const arc = arcOf(a, b, bulge);
  const a0 = Math.atan2(a.y - arc.center.y, a.x - arc.center.x);
  const dir = arc.side > 0 ? -1 : 1; // bulging left: clockwise (negative sweep)
  const n = Math.max(2, Math.ceil((arc.R * arc.theta) / step));
  return Array.from({ length: n + 1 }, (_, k) => {
    if (k === 0) return { x: a.x, y: a.y };
    if (k === n) return { x: b.x, y: b.y };
    const t = a0 + (dir * arc.theta * k) / n;
    return { x: arc.center.x + Math.cos(t) * arc.R, y: arc.center.y + Math.sin(t) * arc.R };
  });
};
// a span of the file for the arc piece a->b
const arcSpan = (a, b, bulge) => {
  const arc = arcOf(a, b, bulge);
  const cw = arc.side > 0;
  const sgn = cw ? -1 : 1;
  return {
    type: 'arc',
    radius: r3(arc.R),
    cx: r3(arc.center.x),
    cy: r3(arc.center.y),
    ccw: !cw,
    bulge: sgn * Math.abs(bulge),
    sagitta: r3(sgn * arc.R * (1 - Math.cos(arc.theta / 2))),
    tangent: false
  };
};
const fitted = new Map(); // line -> { ids, spans, pts }
{
  const use = new Map();
  for (const line of lines) for (const id of new Set(line.ids)) use.set(id, (use.get(id) || 0) + 1);
  for (const lp of leadPaths) for (const id of lp.ids) use.set(id, (use.get(id) || 0) + 1);
  let before = 0;
  let nArcs = 0;
  let nLines = 0;
  for (const line of lines) {
    const ids = line.ids;
    if (line.kind === 'runway' || ids.length < 3) {
      fitted.set(line, { ids, spans: straight(ids.length), pts: ids.map(id => ({ ...P(id) })) });
      continue;
    }
    const outIds = [ids[0]];
    const spans = [];
    const outPts = [{ ...P(ids[0]) }];
    let from = 0;
    for (let i = 1; i < ids.length; i++) {
      if (i !== ids.length - 1 && use.get(ids[i]) < 2) continue;
      const chain = ids.slice(from, i + 1);
      before += chain.length;
      const pts = chain.map(id => ({ ...P(id) }));
      for (const piece of fitChain(pts)) {
        const a = pts[piece.i];
        const b = pts[piece.j];
        if (piece.bulge === undefined) {
          outIds.push(chain[piece.j]);
          spans.push({ type: 'straight' });
          outPts.push({ ...b });
          nLines++;
          continue;
        }
        // an arc that sweeps wide is two spans with a node on the circle between them
        const arc = arcOf(a, b, piece.bulge);
        const parts = arc.theta > FIT_MAX_SWEEP ? 2 : 1;
        let prev = a;
        for (let k = 1; k <= parts; k++) {
          let toId = chain[piece.j];
          let to = b;
          if (k < parts) {
            const t = Math.atan2(a.y - arc.center.y, a.x - arc.center.x) + ((arc.side > 0 ? -1 : 1) * arc.theta * k) / parts;
            to = { x: arc.center.x + Math.cos(t) * arc.R, y: arc.center.y + Math.sin(t) * arc.R };
            toId = addNode(to.x, to.y);
          }
          const sub = parts === 1 ? piece.bulge : Math.sign(piece.bulge) * Math.tan(arc.theta / parts / 4);
          spans.push(arcSpan(prev, to, sub));
          outIds.push(toId);
          outPts.push(...sampleArc(prev, to, sub).slice(1));
          prev = to;
          nArcs++;
        }
      }
      from = i;
    }
    // nodes that the line no longer uses are dropped with the final filter
    fitted.set(line, { ids: outIds, spans, pts: outPts });
  }
  console.log(`fit: ${before} chain points -> ${nLines} straight spans, ${nArcs} arc spans`);
}

// ---- output ----
const paths = [];
// Apron lanes without a name of their own are free paths with a random name (as in LSZH): the map
// shows no label on them and no taxi route names them.
const freeName = n => {
  let h = 2166136261;
  for (const c of 'lhbp' + n) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h.toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
};
// Corner arcs that the ADC chart does not have: the junction of T, B2 and B3 (T) is drawn with straight lines only. The pavement
// of the arcs stays (the strips below are made from the same lines), only the paths are left out.
const NO_ARC_AT = [{ x: -725, y: -478, r: 45 }];
let arcsLeftOut = 0;
for (const line of lines) {
  const { ids, spans } = fitted.get(line);
  if (ids.length < 2) continue;
  if (line.kind === 'fillet' && NO_ARC_AT.some(c => [ids[0], ids.at(-1)].every(id => Math.hypot(P(id).x - c.x, P(id).y - c.y) <= c.r))) {
    arcsLeftOut++;
    continue;
  }
  const free = line.kind === 'fillet' || (line.kind === 'taxiway' && line.name.startsWith('LINK-'));
  paths.push({
    id: pathId.get(line),
    kind: line.kind === 'fillet' ? 'fillet' : free ? 'freepath' : line.kind,
    name: free ? freeName(line.name) : line.name,
    nodeIds: ids,
    spans,
    ...(line.kind === 'taxiway' && !free ? { width: line.width ?? (line.lane ? 15 : TAXIWAY_WIDTH) } : {}),
    // a runway names its two ends (the first and the last node of the line)
    ...(line.kind === 'runway' ? { endA: RUNWAYS[lines.indexOf(line)].a, endB: RUNWAYS[lines.indexOf(line)].b } : {})
  });
}
console.log(`arcs left out: ${arcsLeftOut}`);
// OSM calls both arms of the fork by the hangars A1. On the ADC only the northern one is A1 (it ends at G, at the
// crossing of GB); the southern one, which GB runs down to, has no name on the chart and is GA here. The names are
// changed only now: the steps above find these lines as A1.
{
  const near = (id, p) => Math.hypot(P(id).x - p.x, P(id).y - p.y) < 20;
  const a1 = paths.filter(p => p.name === 'A1');
  const north = a1.find(p => [p.nodeIds[0], p.nodeIds.at(-1)].some(id => near(id, GB.x)));
  const ends = north ? [north.nodeIds[0], north.nodeIds.at(-1)] : [];
  const main = a1.find(p => p !== north && ends.some(id => p.nodeIds.indexOf(id) > 0));
  if (!main) throw new Error('the fork of A1 by the hangars not found');
  const k = main.nodeIds.indexOf(ends.find(id => main.nodeIds.indexOf(id) > 0));
  const head = { nodeIds: main.nodeIds.slice(0, k + 1), spans: main.spans.slice(0, k) };
  const tail = { nodeIds: main.nodeIds.slice(k), spans: main.spans.slice(k) };
  const headIsWest = P(head.nodeIds[0]).x < P(tail.nodeIds.at(-1)).x;
  paths.push({ ...main, ...(headIsWest ? head : tail), id: 'path_ga0001', name: 'GA' });
  Object.assign(main, headIsWest ? tail : head);
}
// On the ADC T starts at the fork of B3, but OSM has the piece from there down to the junction with B2 as the end of B3
{
  const t = paths.find(p => p.name === 'T');
  const b3 = paths.filter(p => p.name === 'B3');
  const stem = b3.find(p => p.nodeIds.at(-1) === t.nodeIds[0]);
  const branch = b3.find(p => p !== stem && p.nodeIds.some(id => stem?.nodeIds.includes(id)));
  if (!branch) throw new Error('the fork of B3 above T not found');
  const k = stem.nodeIds.findLastIndex(id => branch.nodeIds.includes(id));
  t.nodeIds = [...stem.nodeIds.slice(k), ...t.nodeIds.slice(1)];
  t.spans = [...stem.spans.slice(k), ...t.spans];
  stem.nodeIds = stem.nodeIds.slice(0, k + 1);
  stem.spans = stem.spans.slice(0, k);
}
// The game leaves a runway only along a path that ends on a node of the runway (in its own airports the turn-offs are
// fillets ending there). Where B1, B2 and J4 meet 31L-13R, and where A1 and A2 leave its 13R end, the turns of OSM run
// on past their tangent point, or stop a few metres beside the runway, so the arrivals of 13R took a curve of their own,
// stayed on the runway, or could vacate to the left only as "A1".
{
  const JUNCTIONS = [
    { at: { x: -1754, y: 166 }, names: ['B1', 'B2', 'J4'], reach: 70 },
    { at: { x: -902, y: -612 }, names: ['A1', 'A2'], reach: 15 }
  ];
  const rwy = new Set(paths.filter(p => p.kind === 'runway').flatMap(p => p.nodeIds));
  const gap = (a, b) => Math.hypot(P(a).x - P(b).x, P(a).y - P(b).y);
  const turn = p => Object.assign(p, { kind: 'fillet', name: freeName('rwy-turn-' + p.id), width: undefined });
  for (const { at, names, reach } of JUNCTIONS) {
    const here = paths.filter(p => p.kind === 'taxiway' && names.includes(p.name) && p.nodeIds.some(id => dist(P(id), at) < reach));
    const onRunway = [...new Set(here.flatMap(p => p.nodeIds))].filter(id => rwy.has(id));
    let fixed = 0;
    for (const p of here) {
      // a turn (a short line) that runs through the runway: it ends at the runway, the longer side is kept
      const inner = p.nodeIds.findIndex((id, i) => rwy.has(id) && i > 0 && i < p.nodeIds.length - 1);
      if (inner > 0 && p.nodeIds.length <= 8 && !rwy.has(p.nodeIds[0])) {
        const head = inner >= p.nodeIds.length - 1 - inner;
        p.nodeIds = head ? p.nodeIds.slice(0, inner + 1) : p.nodeIds.slice(inner);
        p.spans = head ? p.spans.slice(0, inner) : p.spans.slice(inner);
        turn(p);
        fixed++;
        continue;
      }
      // a line that stops beside the runway: it is taken on to the nearest runway node
      if (p.nodeIds.some(id => rwy.has(id))) continue;
      for (const atStart of [true, false]) {
        const end = atStart ? p.nodeIds[0] : p.nodeIds.at(-1);
        const near = onRunway.reduce((m, id) => (gap(id, end) < gap(m, end) ? id : m), onRunway[0]);
        if (gap(near, end) > 6) continue;
        const spans = atStart ? p.spans.slice(0, 3) : p.spans.slice(-3);
        p.nodeIds = atStart ? [near, ...p.nodeIds] : [...p.nodeIds, near];
        p.spans = atStart ? [{ type: 'straight' }, ...p.spans] : [...p.spans, { type: 'straight' }];
        // a turn has an arc by its runway end; J4 and the stem of B2 keep their names
        if (p.name !== 'J4' && spans.some(sp => sp.type === 'arc')) turn(p);
        fixed++;
        break;
      }
    }
    console.log(`runway turns at ${names.join('/')}: ${fixed} fixed`);
  }
}
// The line-up follows the taxiway of the given name onto the runway: A2 (at the 31L end) and B2 ran straight to the
// centre line, so departures slowed down for a right-angled corner there. The piece between the branch of the arcs and
// the runway is an unnamed fillet instead (the game keeps off a steep fillet where there is an arc), which keeps the
// crossing over to the taxiway on the other side. Their arcs also ran a metre past their runway node and stepped back
// onto it: the last piece pointed backwards, so the game did not take them for a line-up.
{
  const rwy = new Set(paths.filter(p => p.kind === 'runway').flatMap(p => p.nodeIds));
  const at = (id, q) => dist(P(id), q) < 1;
  const CROSSINGS = [
    // END: where the two taxiways meet on the runway, BRANCH: where the (first) arc leaves the through taxiway
    { through: 'A2', over: 'A1', arcs: 1, END: { x: -832, y: -676.4 }, BRANCH: { x: -775.1, y: -614 } },
    { through: 'B2', over: 'B1', arcs: 2, END: { x: -1754.2, y: 166.3 }, BRANCH: { x: -1716.0, y: 207.7 } }
  ];
  for (const { through, over, arcs, END, BRANCH } of CROSSINGS) {
    const way = paths.find(p => p.name === through && at(p.nodeIds[0], END) && p.nodeIds.some(id => at(id, BRANCH)));
    const other = paths.find(p => p.name === over && at(p.nodeIds.at(-1), END));
    const node = other?.nodeIds.find(id => rwy.has(id) && at(id, END));
    if (!way || !node) throw new Error(`the crossing of ${through} and ${over} not found`);
    while (other.nodeIds.at(-1) !== node) {
      other.nodeIds.pop();
      other.spans.pop();
    }
    const k = way.nodeIds.findIndex(id => at(id, BRANCH));
    paths.push({
      id: 'path_cr' + through.toLowerCase(),
      kind: 'fillet',
      name: freeName('crossing-' + through),
      nodeIds: [node, way.nodeIds[k]],
      spans: straight(2)
    });
    way.nodeIds = way.nodeIds.slice(k);
    way.spans = way.spans.slice(k);

    // an arc may start or end on the runway: atStart tells which, the two vertices next to it are compared
    const stepsBack = (p, atStart) => {
      const ids = atStart ? [...p.nodeIds].reverse() : p.nodeIds;
      if (!rwy.has(ids.at(-1))) return false;
      const [before, past, end] = ids.slice(-3).map(P);
      return (past.x - before.x) * (end.x - past.x) + (past.y - before.y) * (end.y - past.y) < 0;
    };
    const near = paths.filter(p => p.kind === 'fillet' && p.nodeIds.length > 3 && p.nodeIds.some(id => way.nodeIds.includes(id)));
    let fixed = 0;
    for (const arc of near) {
      for (const atStart of [true, false]) {
        if (!stepsBack(arc, atStart)) continue;
        arc.nodeIds.splice(atStart ? 1 : -2, 1);
        arc.spans.splice(atStart ? 0 : -1, 1);
        fixed++;
      }
    }
    if (fixed !== arcs) throw new Error(`${through}: ${fixed} arcs step back, not ${arcs}`);
  }
}
leadPaths.forEach((lp, i) => {
  const id = 'path_l' + i.toString(36).padStart(4, '0');
  paths.push({ id, kind: lp.kind, name: 'L' + (i >> 1), nodeIds: lp.ids, spans: straight(lp.ids.length) });
  if (lp.pushBreakAt) {
    // facing: the way the tug pushes, away from the gate
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const bearing = lp.pushDir ? dirs.indexOf(lp.pushDir) * 45 : (Math.atan2(lp.n.x, lp.n.y) * 180) / Math.PI;
    const facing = (bearing + 360) % 360;
    pushBreaks.push({ dir: dirs[Math.round(facing / 45) % 8], dirBearing: r3(facing), id: 'pbk_' + id, nodeId: lp.pushBreakAt, pathId: id });
  }
});

const polygons = [];

// ---- pavement: the game draws the paved surface from polygons (surface pavement), not from the
// width of the taxiways, so every runway, taxiway and apron gets one ----
let pavements = 0;
const pavement = pts => {
  polygons.push({
    id: 'poly_p' + (++pavements).toString(36),
    shape: 'polygon',
    surface: 'pavement',
    name: '',
    pts: pts.map(p => ({ x: r3(p.x), y: r3(p.y) })),
    spans: straight(pts.length + 1).slice(0, pts.length - 1)
  });
};
// the apron under every stand and its lane (the OSM aprons do not cover all of them)
for (const { a, b, w, cut, back: backM = 14 } of standPaving) {
  const len = dist(a, b) || 1;
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const h = w / 2;
  const back = { x: a.x - ux * backM, y: a.y - uy * backM }; // the aircraft's tail
  let rect = [
    { x: back.x - uy * h, y: back.y + ux * h },
    { x: b.x - uy * h, y: b.y + ux * h },
    { x: b.x + uy * h, y: b.y - ux * h },
    { x: back.x + uy * h, y: back.y - ux * h }
  ];
  if (cut) {
    // keep the part with n.p <= c
    const f = q => cut.nx * q.x + cut.ny * q.y - cut.c;
    const out = [];
    rect.forEach((q, i) => {
      const r = rect[(i + 1) % rect.length];
      const fq = f(q);
      const fr = f(r);
      if (fq <= 0) out.push(q);
      if (fq <= 0 !== fr <= 0) {
        const t = fq / (fq - fr);
        out.push({ x: q.x + (r.x - q.x) * t, y: q.y + (r.y - q.y) * t });
      }
    });
    if (out.length >= 3) rect = out;
  }
  pavement(rect);
}
for (const hull of loopPaving) pavement(hull);
// A taxiway is one strip along its smoothed centre line: the offset points on both sides, mitred
// at the bends. (Rectangles per segment poke out at every kink of the OSM line.) At a sharp corner
// the strip is cut and the corner rounded off.
const strip = (pts, h) => {
  const n = pts.length;
  const dir = [];
  for (let i = 0; i + 1 < n; i++) {
    const l = dist(pts[i], pts[i + 1]) || 1;
    dir.push({ x: (pts[i + 1].x - pts[i].x) / l, y: (pts[i + 1].y - pts[i].y) / l });
  }
  const left = [];
  const right = [];
  for (let i = 0; i < n; i++) {
    const d0 = dir[Math.max(0, i - 1)];
    const d1 = dir[Math.min(dir.length - 1, i)];
    let mx = -(d0.y + d1.y);
    let my = d0.x + d1.x;
    const ml = Math.hypot(mx, my) || 1;
    mx /= ml;
    my /= ml;
    const k = h / Math.max(0.5, mx * -d1.y + my * d1.x);
    left.push({ x: pts[i].x + mx * k, y: pts[i].y + my * k });
    right.push({ x: pts[i].x - mx * k, y: pts[i].y - my * k });
  }
  pavement([...left, ...right.reverse()]);
};
for (const line of lines) {
  const h = (line.kind === 'runway' ? RUNWAY_PAVEMENT_WIDTH : (line.width ?? (line.lane ? 15 : TAXIWAY_WIDTH))) / 2;
  let pts = fitted.get(line).pts;
  if (line.tail) {
    // no pavement on the extension of the lane E past the cargo apron: from the point where it was
    // extended to its end
    const near = pts.reduce((m, q, i) => (dist(q, line.tail) < dist(pts[m], line.tail) ? i : m), 0);
    pts = line.tail.atStart ? pts.slice(near) : pts.slice(0, near + 1);
  }
  // the pieces between sharp corners
  let from = 0;
  for (let i = 1; i < pts.length; i++) {
    const sharp = i + 1 < pts.length && turn(pts[i - 1], pts[i], pts[i + 1]) > 0.6;
    if (!sharp && i + 1 < pts.length) continue;
    if (i - from >= 1) strip(pts.slice(from, i + 1), h);
    if (sharp) pavement(Array.from({ length: 8 }, (_, j) => ({ x: pts[i].x + Math.cos((j * Math.PI) / 4) * h, y: pts[i].y + Math.sin((j * Math.PI) / 4) * h })));
    from = i;
  }
}
for (const e of osm.elements) {
  if (e.type !== 'way' || tagsOf(e).aeroway !== 'apron' || !e.geometry || e.geometry.length < 4) continue;
  pavement(e.geometry.slice(0, -1).map(q => toXY(q.lat, q.lon)));
}
pavement(
  CARGO_APRON.map(([cx, cy]) => ({
    x: CARGO_CENTRE.x + cx * RIGHT.x + cy * UP.x,
    y: CARGO_CENTRE.y + cx * RIGHT.y + cy * UP.y
  }))
);
// Holes between the pavement pieces that are paved on the charts (the strips of the taxiways and fillets do not
// meet there): small patches that close them, each reaching a little into the pavement around it
for (const pts of [
  // the triangle between T and A2
  [
    [-735, -486],
    [-674, -486],
    [-733, -553]
  ],
  // the triangle west of T, between T and the link to B3
  [
    [-803, -409],
    [-743, -401],
    [-749, -456],
    [-762, -451]
  ],
  // the OSM edge of the hangar island has a 17 m jog in it (the apron edge there is one straight line on PDC-1): the
  // strip between the jog's two halves is paved, from the bend of GB to the corner of the jog, so the edge is straight
  [
    [-2502.5, 10.9],
    [-2499.5, 6.0],
    [-2478.5, -21.6],
    [-2436.2, -82.4],
    [-2422.6, -71.9],
    [-2487.1, 22.3]
  ],
  // the thin black strip between the stand paving and the edge of A1/G (OSM apron edge)
  [
    [-2445.1, 79.7],
    [-2419.0, 44.6],
    [-2415.6, 45.9],
    [-2443.2, 81.3]
  ],
  // two more thin ones along the edge of G (the hairline further up, the strip by the stands R114/R115)
  [
    [-2495.9, 148.3],
    [-2483.4, 131.3],
    [-2481.4, 131.6],
    [-2493.9, 148.5]
  ],
  [
    [-2534.6, 199.9],
    [-2520.4, 181.0],
    [-2519.4, 181.6],
    [-2533.6, 200.5]
  ],
  // the black wedge between the apron edge and the strip of B1, from the B1 fillet to the east end of the apron edge
  [
    [-2354, 55.4],
    [-2307.2, 64.0],
    [-2271.8, 68.9],
    [-2271.8, 67.5],
    [-2354, 54.8]
  ],
  // the edge of the OSM apron along G is 14.1 m from the line of G, the strip of G reaches 11.5 m: between them there is a
  // 2.6 m gap that only the paving of the stands crossing it covered, here and there. Filled all along, so the island of G
  // has the one straight edge of the apron (the inner edge of this strip is 8 m from the line, inside the strip of G)
  [
    [-2585.7, 268.2],
    [-2414.8, 43.9],
    [-2428.6, 52.3],
    [-2460.2, 94.8],
    [-2473.3, 112.3],
    [-2510.3, 162.2],
    [-2550.3, 215.9],
    [-2571.1, 243.9],
    [-2585.8, 263.6]
  ],
  // the NW end of the island of G: filled, the rounded end is cut out of it again (ERASE 'end of the island of G')
  [
    [-2620, 236.5],
    [-2620, 258],
    [-2597, 258],
    [-2597, 236.5]
  ],
  // the apron AG south of M10 (G180-G184...): the paved rectangles of the stands leave black slots
  // between them and a jagged south edge; one strip closes both (the edge is a straight line through the
  // outermost corners of the rectangles, the strip reaches 45 m up into the paving)
  [
    [-1989, -602],
    [-1829, -685],
    [-1808, -641],
    [-1969, -558]
  ],
  // the crossing of A6 and L: the triangle between A6, Z and the arc, and the lens inside the loop of the arc, are paved
  [
    [218, 145],
    [238, 145],
    [238, 161],
    [218, 161]
  ],
  [
    [253, 140.5],
    [270, 140.5],
    [270, 149],
    [253, 149]
  ],
  // the two triangles at P3 / P5 / P4: between the arcs of P3 and the P5 lane, and between P4 and its arc
  [
    [605, -423],
    [622, -423],
    [622, -408],
    [605, -408]
  ],
  [
    [744, -368],
    [760, -368],
    [760, -352],
    [744, -352]
  ],
  // the triangle between V, its arc and the edge of 31R
  [
    [1690.3, -851.8],
    [1719.7, -877.6],
    [1718, -880.5],
    [1704, -882.5],
    [1689, -887],
    [1687.5, -886],
    [1687.5, -868]
  ],
  // the two wedges next to the 31L threshold
  [
    [-832, -641.5],
    [-815, -641.5],
    [-815, -651],
    [-832, -651]
  ],
  [
    [-866, -681],
    [-857, -681],
    [-857, -694],
    [-866, -694]
  ],
  // the three-cornered bits of the dark frame that show where a taxiway strip meets the runway strip at the 13R, 31R and 13L ends
  // (each reaches a little into the taxiway strip below it), and a speck left at the 31L one
  [
    [-3043.8, 1311.5],
    [-3036.5, 1305.2],
    [-3036.5, 1303],
    [-3048.3, 1303],
    [-3049.4, 1304.35]
  ],
  [
    [2432, -1529.5],
    [2437.5, -1534.3],
    [2433.5, -1539.5],
    [2430, -1539.5],
    [2430, -1529.5]
  ],
  [
    [-276.2, 942.6],
    [-273.3, 945.9],
    [-269.8, 942.4],
    [-269.8, 940],
    [-276.2, 940]
  ],
  [
    [-865.4, -693.2],
    [-862.8, -693.2],
    [-862.8, -695.4],
    [-865.4, -695.4]
  ]
])
  pavement(pts.map(([x, y]) => ({ x, y })));

// Around each runway there is a darker grey frame (shoulders and, beyond the ends, a stopway / blast pad, as in OSM and
// in the game's own airports): one "nonmovement" rectangle, wider than the pavement, from RUNWAY_OVERRUN_M before one
// end to RUNWAY_OVERRUN_M beyond the other. The threshold markings (60 m wide) lie on it, not on the black.
for (let ri = 0; ri < RUNWAYS.length; ri++) {
  const ids = lines[ri].ids;
  const a = P(ids[0]);
  const b = P(ids.at(-1));
  const len = dist(a, b) || 1;
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const h = RUNWAY_FRAME_WIDTH / 2;
  const s0 = { x: a.x - ux * RUNWAY_OVERRUN_M, y: a.y - uy * RUNWAY_OVERRUN_M };
  const s1 = { x: b.x + ux * RUNWAY_OVERRUN_M, y: b.y + uy * RUNWAY_OVERRUN_M };
  const pts = [
    { x: s0.x - uy * h, y: s0.y + ux * h },
    { x: s1.x - uy * h, y: s1.y + ux * h },
    { x: s1.x + uy * h, y: s1.y - ux * h },
    { x: s0.x + uy * h, y: s0.y - ux * h }
  ].map(q => ({ x: r3(q.x), y: r3(q.y) }));
  // the strip across each end: straight edges, as wide as the frame
  for (const [e, sgn] of [
    [a, -1],
    [b, 1]
  ]) {
    const q0 = { x: e.x - sgn * ux * RUNWAY_BAND_BACK_M, y: e.y - sgn * uy * RUNWAY_BAND_BACK_M };
    const q1 = { x: e.x + sgn * ux * RUNWAY_BAND_M, y: e.y + sgn * uy * RUNWAY_BAND_M };
    pavement([
      { x: q0.x - uy * h, y: q0.y + ux * h },
      { x: q1.x - uy * h, y: q1.y + ux * h },
      { x: q1.x + uy * h, y: q1.y - ux * h },
      { x: q0.x + uy * h, y: q0.y - ux * h }
    ]);
  }
  polygons.push({
    id: 'poly_o' + (polygons.length + 1).toString(36),
    shape: 'polygon',
    surface: 'nonmovement',
    name: '',
    pts,
    spans: straight(pts.length + 1).slice(0, pts.length - 1)
  });
}

// Runway hold-short lines. The game finds where a taxiing aircraft stops before a runway from
// these marks (surface markHold, one across every taxiway that leads to a runway, with the name of
// the runway), so without them there is no "taxi to the hold" and the departure cannot start.
// flip: the runway is on the right of the stroke (from its first to its second point).
let holdMarks = 0;
const adcHolds = JSON.parse(readFileSync(ADC_HOLDS, 'utf8'));
const holdRunways = RUNWAYS.map((_, ri) => ({ a: P(lines[ri].ids[0]), b: P(lines[ri].ids.at(-1)) }));
const onRunwayOf = (ri, p) => {
  const { a, b } = holdRunways[ri];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return { x: a.x + t * dx, y: a.y + t * dy };
};
// One-way taxiways away from a runway (J4, Y, Z: from the runway, never to it) have a NO ENTRY sign where the STOP of the
// chart is. They still need the hold mark (the sign only steers the taxi routes, the arrivals stop by the mark); it is set
// a few metres to the runway side of the sign, so the two do not lie on each other.
const ONE_WAY_FROM_RUNWAY = new Set(['J4', 'Y', 'Z']);
const ONE_WAY_MARK_SHIFT_M = 4;
for (const [name, [hx, hy]] of Object.entries(adcHolds)) {
  // the nearest piece of the taxiway of this name
  let best = null;
  for (const line of lines) {
    if (line.kind !== 'taxiway' || line.lane || line.name !== name) continue;
    for (let k = 0; k + 1 < line.ids.length; k++) {
      const u = P(line.ids[k]);
      const v = P(line.ids[k + 1]);
      const dx = v.x - u.x;
      const dy = v.y - u.y;
      const t = Math.max(0, Math.min(1, ((hx - u.x) * dx + (hy - u.y) * dy) / (dx * dx + dy * dy || 1)));
      const at = { x: u.x + t * dx, y: u.y + t * dy };
      const d = dist(at, { x: hx, y: hy });
      if (!best || d < best.d) best = { d, at, dx, dy };
    }
  }
  if (!best) {
    console.warn(`hold ${name}: no taxiway of this name`);
    continue;
  }
  let { at } = best;
  const ri = RUNWAYS.map((_, i) => dist(at, onRunwayOf(i, at))).reduce((m, d, i, all) => (d < all[m] ? i : m), 0);
  const len = Math.hypot(best.dx, best.dy) || 1;
  if (ONE_WAY_FROM_RUNWAY.has(name)) {
    // along the line, the way that leads nearer to the runway
    const shift = k => ({ x: best.at.x + (k * best.dx) / len, y: best.at.y + (k * best.dy) / len });
    const [u, v] = [shift(ONE_WAY_MARK_SHIFT_M), shift(-ONE_WAY_MARK_SHIFT_M)];
    at = dist(u, onRunwayOf(ri, u)) < dist(v, onRunwayOf(ri, v)) ? u : v;
  }
  const nrm = { x: -best.dy / len, y: best.dx / len };
  const p0 = { x: at.x + nrm.x * HOLD_MARK_HALF_M, y: at.y + nrm.y * HOLD_MARK_HALF_M };
  const p1 = { x: at.x - nrm.x * HOLD_MARK_HALF_M, y: at.y - nrm.y * HOLD_MARK_HALF_M };
  const rc = onRunwayOf(ri, at);
  const cross = (p1.x - p0.x) * (rc.y - at.y) - (p1.y - p0.y) * (rc.x - at.x);
  console.log(`hold ${name}: runway ${RUNWAYS[ri].name}, ${dist(at, rc).toFixed(0)} m from the centre line, snap ${best.d.toFixed(1)} m`);
  polygons.push({
    id: 'poly_h' + (++holdMarks).toString(36),
    shape: 'stroke',
    surface: 'markHold',
    name: '',
    width: 0.3,
    closed: false,
    flip: cross < 0,
    dash: '',
    dashed: false,
    pts: [p0, p1].map(p => ({ x: r3(p.x), y: r3(p.y) })),
    spans: [{ type: 'straight' }],
    rwy: RUNWAYS[ri].name
  });
}

RUNWAYS.forEach((rwy, i) => {
  const a = THR[rwy.a];
  const b = THR[rwy.b];
  const bearing = (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI; // from north, clockwise
  polygons.push({
    id: 'poly_rwy' + i,
    shape: 'rect',
    surface: 'runwayOutline',
    name: '',
    cx: r3((a.x + b.x) / 2),
    cy: r3((a.y + b.y) / 2),
    hw: RUNWAY_OUTLINE_HALF_WIDTH,
    hh: r3(dist(a, b) / 2),
    rot: r3((360 - bearing + 360) % 360),
    rwy: rwy.name
  });
});
let buildings = 0;
for (const e of osm.elements) {
  const t = tagsOf(e);
  if (e.type !== 'way' || !['terminal', 'hangar'].includes(t.aeroway) || !e.geometry || e.geometry.length < 4) continue;
  const pts = e.geometry.slice(0, -1).map(q => {
    const p = toXY(q.lat, q.lon);
    return { x: r3(p.x), y: r3(p.y) };
  });
  polygons.push({ id: 'poly_b' + (++buildings).toString(36), shape: 'polygon', surface: 'building', name: '', pts, spans: straight(pts.length + 1).slice(0, pts.length - 1) });
}

// the main building of Terminal 1 is an OSM multipolygon: chain its outer ways into rings
{
  const rel = JSON.parse(readFileSync(OSM_T1, 'utf8')).elements[0];
  const key = q => q.lat + ',' + q.lon;
  const ways = rel.members.filter(m => m.type === 'way' && m.role === 'outer').map(m => m.geometry.slice());
  while (ways.length) {
    const ring = ways.pop();
    for (let again = true; again && key(ring[0]) !== key(ring[ring.length - 1]); ) {
      again = false;
      for (let i = 0; i < ways.length; i++) {
        const w = ways[i];
        const end = key(ring[ring.length - 1]);
        if (key(w[0]) === end) ring.push(...w.slice(1));
        else if (key(w[w.length - 1]) === end) ring.push(...w.slice(0, -1).reverse());
        else continue;
        ways.splice(i, 1);
        again = true;
        break;
      }
    }
    const pts = ring.slice(0, -1).map(q => {
      const p = toXY(q.lat, q.lon);
      return { x: r3(p.x), y: r3(p.y) };
    });
    if (pts.length < 3) continue;
    polygons.push({ id: 'poly_b' + (++buildings).toString(36), shape: 'polygon', surface: 'building', name: '', pts, spans: straight(pts.length + 1).slice(0, pts.length - 1) });
    console.log('Terminal 1 main building: ' + pts.length + ' points');
  }
}

// The control tower and the buildings by it: OSM has them 9-25 m off and the tower with one point only, so they are
// read off the ADC chart (the tower is a long hexagon with a point at both ends, along the north-east line).
const CHART_BUILDINGS = [
  { name: 'tower', pts: [[-300.1, 231.3], [-299.8, 218.2], [-315.4, 201.2], [-328.4, 200.3], [-328.7, 213.4], [-313.1, 230.3]] },
  { name: 'building by the tower', pts: [[-426.6, 324.7], [-402.9, 305.2], [-416.1, 290.5], [-439.4, 310.3]] },
  { name: 'fire station', pts: [[-390.2, 175.8], [-378.6, 165.3], [-415.6, 124.9], [-418.5, 127.6], [-438.4, 105.8], [-435.0, 102.7], [-444.4, 92.4], [-446.3, 94.1], [-461.4, 77.5], [-467.9, 83.4], [-452.4, 100.2], [-457.6, 105.0], [-446.5, 117.1], [-454.8, 124.6], [-437.4, 143.6], [-427.8, 134.8]] }
];
for (const b of CHART_BUILDINGS) {
  const pts = b.pts.map(([x, y]) => ({ x, y }));
  polygons.push({ id: 'poly_b' + (++buildings).toString(36), shape: 'polygon', surface: 'building', name: '', pts, spans: straight(pts.length + 1).slice(0, pts.length - 1) });
}

// The service roads round the tower: OSM centre lines, as non-movement strokes. They stop short of the
// taxiways (a road does not run over the pavement) and outside the part of the airport the charts show.
{
  const WINDOW = { x0: -480, x1: -190, y0: 60, y1: 375 };
  const ROAD_WIDTH = 6;
  const CLEAR_M = 15;
  const taxi = lines.filter(l => ['taxiway', 'fillet'].includes(l.kind));
  const nearTaxi = p => {
    for (const l of taxi) {
      for (let i = 0; i + 1 < l.ids.length; i++) if (onSegment(p, P(l.ids[i]), P(l.ids[i + 1])).d < CLEAR_M) return true;
    }
    return false;
  };
  const inWindow = p => p.x > WINDOW.x0 && p.x < WINDOW.x1 && p.y > WINDOW.y0 && p.y < WINDOW.y1;
  let roads = 0;
  for (const e of JSON.parse(readFileSync(OSM_LANDSIDE, 'utf8')).elements) {
    const way = e.geometry.map(q => toXY(q.lat, q.lon));
    let run = [];
    const flush = () => {
      if (run.length >= 2) {
        const pts = run.map(p => ({ x: r3(p.x), y: r3(p.y) }));
        polygons.push({ id: 'poly_r' + (++roads).toString(36), shape: 'stroke', surface: 'nonmovement', name: '', width: ROAD_WIDTH, closed: false, flip: false, dash: '', dashed: false, pts, spans: straight(pts.length) });
      }
      run = [];
    };
    for (let i = 0; i + 1 < way.length; i++) {
      const n = Math.max(1, Math.ceil(dist(way[i], way[i + 1]) / 2));
      for (let k = 0; k <= n; k++) {
        const p = { x: way[i].x + ((way[i + 1].x - way[i].x) * k) / n, y: way[i].y + ((way[i + 1].y - way[i].y) * k) / n };
        if (!inWindow(p) || nearTaxi(p)) flush();
        else if (!run.length || dist(run[run.length - 1], p) > 0.5) run.push(p);
      }
    }
    flush();
  }
  console.log('landside roads: ' + roads + ' strokes');
}

// Places where the OSM aprons are bigger than the paved area of the charts: 'empty' polygons that
// cut the pavement out again (the game's own files do it the same way).
const ERASE = [
  // the grass between P2, Q and R (the triangle the charts outline)
  { name: 'grass P2-Q-R', pts: [[10.9, -14.4], [121.2, -11.9], [67.9, -70.1]] },
  // the corner of Apron 2 that pokes out where U runs into A3/A4 (the chart has a STOP box there): the strip
  // outside the edge of the U pavement (11.5 m from its line), from the corner of the junction to where the
  // edge of the apron comes inside it, so the edge goes on straight from the corner
  { name: 'apron corner at U', pts: [[-502.7, -385.4], [-447.0, -437.6], [-449.05, -439.8], [-510.3, -393.6]] },
  // the NW end of the island of G (PDC-1): rounded, 7.85 m in radius (0.15 m inside the 8 m of the chart's end), between its
  // straight west edge and the SW edge of the strip of G; below it the island is cut as far as the patch above reaches
  { name: 'end of the island of G', pts: [[-2614.95, 246.3], [-2614.83, 247.69], [-2614.46, 249.03], [-2613.86, 250.29], [-2613.04, 251.43], [-2612.04, 252.4], [-2610.89, 253.18], [-2609.61, 253.74], [-2608.25, 254.06], [-2606.86, 254.15], [-2605.48, 253.98], [-2604.14, 253.57], [-2602.9, 252.93], [-2601.8, 252.09], [-2600.86, 251.06], [-2588.9, 235], [-2614.95, 235]] },
  // the west edge of the apron by G180 is the straight line of the OSM apron: its trace has a 8 m bump there that the
  // chart does not (PDC-3: the edge runs straight along the north leg of M10)
  { name: 'bump in the west edge by G180', pts: [[-1990.87, -598.47], [-1973.47, -563.67], [-1995, -563.67], [-1995, -598.47]] },
  // the NW corner of the hangar island: the ends of the fillets and the stand paving stick out below the straight edge of
  // GB (its south edge, 9 m from the line) and the south-west edge of A1/G (11.5 m); 0.15 m inside, so the strips stay whole
  { name: 'corner of the hangar island', pts: [[-2441, 20.78], [-2430.7, 22.4], [-2424.7, 14.56], [-2426, 6], [-2441, 6]] },
  // the island of G, west of it: the paving under the loops of G170-G172 (and the tails of their stands) reaches past
  // the edge of the island, which is a straight line (x = -2614.95) down to y = 156.25 and then runs on at
  // bearing 141.2 deg (the straight edge of the apron polygon). The strips cut what is beyond the edge off again, so the edge stays as it was.
  { name: 'west edge of the island of G, straight part', pts: [[-2614.95, 236], [-2589.95, 236], [-2589.95, 156.25], [-2614.95, 156.25]] },
  { name: 'west edge of the island of G, slanted part', pts: [[-2614.95, 156.25], [-2555.45, 82.2], [-2536, 97.9], [-2595.5, 171.9]] },
  // the west end of GB (18 m wide) where the fillet from A1 joins it: the strip of that fillet is 23 m wide, so its end
  // sticks out 2.5 m past both edges of GB: the black corner on the north side (its rounded corner, 2.7 m in radius, hangs 2.5 m
  // above the edge of GB, with a step between) is brought down to the edge of GB, and the nub on the south side is cut off
  { name: 'corner north of GB, west of the fillet', pts: [[-2451, 37.66], [-2449.24, 37.94], [-2448.21, 38.14], [-2447.33, 38.73], [-2446.75, 39.6], [-2446.54, 40.64], [-2446.54, 43.1], [-2451, 43.1]] },
  { name: 'nub south of GB, west of the fillet', pts: [[-2452, 19.23], [-2441, 20.93], [-2440, 20.75], [-2440, 17], [-2452, 17]] },
  // the west edge of Apron 1 is a straight line on the charts, but the apron under each stand reaches 14 m
  // behind the aircraft's tail, past the edge of the OSM apron: a 45 m strip outside the edge (shifted
  // 0.2 m in, so the edge itself stays) cuts the tails off
  { name: 'west edge of Apron 1', pts: [...WEST_EDGE.map(([x, y]) => [x + 0.2, y]), ...WEST_EDGE.map(([x, y]) => [x - 45, y]).reverse()] }
];
for (const e of ERASE) {
  const pts = e.pts.map(([x, y]) => ({ x, y }));
  polygons.push({ id: 'poly_e' + (polygons.length + 1).toString(36), shape: 'polygon', surface: 'empty', name: '', exclude: ['pavement'], pts, spans: straight(pts.length + 1).slice(0, pts.length - 1) });
}

const nodeObj = {};
for (const n of nodes.values()) nodeObj[n.id] = { id: n.id, x: r3(n.x), y: r3(n.y) };
// drop nodes no path uses
const usedNodes = new Set(paths.flatMap(p => p.nodeIds));
for (const id of Object.keys(nodeObj)) if (!usedNodes.has(id)) delete nodeObj[id];

// One-way taxiways, from the black NO ENTRY signs of the ADC chart (OSM also tags L as one-way, but the chart shows no sign
// on it: J4, Y and Z are). They are used from the runway towards the taxiway system only (the lines of OSM run that way:
// the first node is on the runway). The sign is on the taxiway where the STOP of the chart is (ADC_HOLDS): on a node of
// the line if one is within 12 m, else on a new node on the straight piece there. Tried in the game: the protectBearing is
// the heading that points at the traffic coming the wrong way: here along the line, away from the runway.
const noEntries = [];
for (const name of ONE_WAY_FROM_RUNWAY) {
  const path = paths.find(p => p.kind === 'taxiway' && p.name === name);
  const hold = adcHolds[name];
  if (!path || !hold) {
    console.warn('no entry: taxiway ' + name + ' or its hold not found');
    continue;
  }
  const H = { x: hold[0], y: hold[1] };
  // the nearest point of the line to the hold
  let best = null;
  for (let i = 0; i + 1 < path.nodeIds.length; i++) {
    const u = nodeObj[path.nodeIds[i]];
    const v = nodeObj[path.nodeIds[i + 1]];
    const dx = v.x - u.x;
    const dy = v.y - u.y;
    const t = Math.max(0, Math.min(1, ((H.x - u.x) * dx + (H.y - u.y) * dy) / (dx * dx + dy * dy || 1)));
    const q = { x: u.x + t * dx, y: u.y + t * dy };
    const d = dist(q, H);
    if (!best || d < best.d) best = { d, i, q };
  }
  let k = best.i;
  const near = [best.i, best.i + 1].reduce((m, c) => (dist(nodeObj[path.nodeIds[c]], best.q) < dist(nodeObj[path.nodeIds[m]], best.q) ? c : m));
  if (dist(nodeObj[path.nodeIds[near]], best.q) <= 12) k = near;
  else if (path.spans[best.i].type === 'straight') {
    const id = 'n_ne' + name.toLowerCase();
    nodeObj[id] = { id, x: r3(best.q.x), y: r3(best.q.y) };
    path.nodeIds.splice(best.i + 1, 0, id);
    path.spans.splice(best.i, 0, { type: 'straight' });
    k = best.i + 1;
  } else k = near;
  const at = nodeObj[path.nodeIds[k]];
  const next = nodeObj[path.nodeIds[k + 1]];
  const bearing = ((Math.atan2(next.x - at.x, next.y - at.y) * 180) / Math.PI + 360) % 360;
  console.log(`no entry on ${name}: node ${k} of ${path.nodeIds.length - 1}, ${dist(at, H).toFixed(1)} m from its hold point (${best.d.toFixed(1)} m off the line)`);
  noEntries.push({ id: 'ne_' + name.toLowerCase(), nodeId: at.id, protectBearing: r3(bearing), label: 'NO ENTRY' });
}
const aprt = {
  name: 'Budapest Liszt Ferenc International Airport',
  icao: 'LHBP',
  format: 'aprt',
  version: 2,
  elevation: 496,
  utcOffset: 1,
  dst: 'none',
  atisPressure: 'qnh',
  procedures: 'eu-procedures',
  startupApproval: true,
  exactJoins: true,
  experimental: true,
  origin: { lat: +LAT0.toFixed(6), lon: +LON0.toFixed(6) },
  worldRot: 0,
  nodes: nodeObj,
  paths,
  gates,
  jetways: [],
  polygons,
  runwayEnds,
  touchdowns,
  displacedThresholds: [],
  pushBreaks,
  holds: [],
  noEntries,
  pendingFillets: [],
  prelimJunctions: [],
  suppressAuto: []
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(aprt));

const sizes = [...comp.sizes.entries()].sort((a, b) => b[1] - a[1]);
const inMain = gates.filter(g => comp.find(paths.find(p => p.nodeIds.includes(g.nodeId)).nodeIds[0]) === main).length;
console.log(
  `lines ${lines.length} (joined ends ${joined}, crossings ${crossings}, touches ${touches}), nodes ${Object.keys(nodeObj).length}, paths ${paths.length}`
);
console.log(`components (node counts): ${sizes.slice(0, 8).map(s => s[1]).join(', ')}${sizes.length > 8 ? ', ...' : ''}`);
console.log(`hold-short marks ${holdMarks}`);
console.log(`stands ${kept.length}, gates written ${gates.length} (skipped ${skipped}), zones: ${[...new Set(gates.map(g => g.zone))].join(' | ')}`);
console.log(`written ${OUT} (${(JSON.stringify(aprt).length / 1024).toFixed(0)} KB)`);
void inMain;
