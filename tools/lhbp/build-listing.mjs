// Builds airports/lhbp/listing.json (the entry of the game's airport list: name, position and the
// preview card of the Select Airport screen) from the generated lhbp.aprt / lhbp.anav.
//
//   node tools/lhbp/build-listing.mjs
//
// The traffic (lhbp.atfc) comes from tools/lhbp/build-traffic.mjs --write.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'airports', 'lhbp');
const aprt = JSON.parse(readFileSync(join(DIR, 'lhbp.aprt'), 'utf8'));
const r1 = n => Math.round(n * 10) / 10;

// ---- the preview card: its coordinates are meters from the top left (y down), padded ----
const PAD = 300;
const nodes = Object.values(aprt.nodes);
const minX = Math.min(...nodes.map(n => n.x));
const maxY = Math.max(...nodes.map(n => n.y));
const px = x => r1(x - minX + PAD);
const py = y => r1(maxY - y + PAD);
const ring = pts => [...pts, pts[0]].map(p => [px(p.x), py(p.y)]);

const rwyOutlines = [];
const summaryRunways = [];
for (const poly of aprt.polygons.filter(p => p.surface === 'runwayOutline')) {
  const t = (poly.rot * Math.PI) / 180;
  // the rectangle is long along north (local y), turned counterclockwise by rot
  const corner = (u, v) => ({
    x: poly.cx + u * Math.cos(t) - v * Math.sin(t),
    y: poly.cy + u * Math.sin(t) + v * Math.cos(t)
  });
  rwyOutlines.push({
    rwy: poly.rwy,
    ring: ring([corner(-poly.hw, -poly.hh), corner(poly.hw, -poly.hh), corner(poly.hw, poly.hh), corner(-poly.hw, poly.hh)])
  });
  const [endA, endB] = poly.rwy.split('-');
  const ends = Object.fromEntries(aprt.runwayEnds.filter(e => e.rwy === poly.rwy).map(e => [e.end, aprt.nodes[e.nodeId]]));
  const a = ends[endA];
  const b = ends[endB];
  const brg = (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI;
  summaryRunways.push({
    a: [px(a.x), py(a.y)],
    b: [px(b.x), py(b.y)],
    name: poly.rwy,
    endA,
    endB,
    lenM: Math.hypot(b.x - a.x, b.y - a.y),
    widthM: poly.hw * 2,
    brgA: (brg + 360) % 360,
    brgB: (brg + 180) % 360
  });
}

// ---- the paved area: the game draws ONE outline of everything that is paved (the runways and the
// taxiways, aprons together) as a 'pavement' polygon, and the islands in it as 'empties'. Our
// pavement is a lot of overlapping strips, so their union is traced from a grid: every strip and
// runway is filled into the cells, the edge between a filled and an empty cell is followed into
// closed loops, and the loops are simplified. ----
const CELL = 1.5; // m, the size of a cell of the grid
const SIMPLIFY = 0.5; // m, the tolerance of the simplification of the traced loops
const MIN_AREA = 100; // m2, smaller pieces are dropped
const MIN_ISLAND = 400; // m2, smaller islands are filled

const pavedRings = [...aprt.polygons.filter(p => p.surface === 'pavement').map(p => ring(p.pts)), ...rwyOutlines.map(r => r.ring)];
const allPts = pavedRings.flat();
const gx0 = Math.floor(Math.min(...allPts.map(p => p[0])) / CELL) - 8;
const gy0 = Math.floor(Math.min(...allPts.map(p => p[1])) / CELL) - 8;
const gw = Math.ceil(Math.max(...allPts.map(p => p[0])) / CELL) + 8 - gx0;
const gh = Math.ceil(Math.max(...allPts.map(p => p[1])) / CELL) + 8 - gy0;
const grid = new Uint8Array(gw * gh);
const fillRing = (pts, value) => {
  const ys = pts.map(p => p[1]);
  const rowA = Math.max(0, Math.floor(Math.min(...ys) / CELL) - gy0 - 1);
  const rowB = Math.min(gh - 1, Math.ceil(Math.max(...ys) / CELL) - gy0 + 1);
  for (let row = rowA; row <= rowB; row++) {
    const yc = (gy0 + row + 0.5) * CELL; // the center of the row
    const xs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      if (ay <= yc !== by <= yc) xs.push(ax + ((yc - ay) * (bx - ax)) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.max(0, Math.ceil(xs[i] / CELL - 0.5) - gx0);
      const to = Math.min(gw, Math.ceil(xs[i + 1] / CELL - 0.5) - gx0);
      for (let c = from; c < to; c++) grid[row * gw + c] = value;
    }
  }
};
for (const pts of pavedRings) fillRing(pts, 1);
// the notches between the strips of the stands (the apron edge is a row of teeth) are closed: dilate by a disc,
// erode by the same disc, so a gap narrower than twice the radius is filled and a straight edge stays where it is
const CLOSE_M = 7;
const BLUR_M = 10; // m, the radius of the blur the outline is taken from
const dilate = src => {
  const r = Math.round(CLOSE_M / CELL);
  const out = new Uint8Array(gw * gh);
  for (let row = 0; row < gh; row++) {
    for (let c = 0; c < gw; ) {
      if (!src[row * gw + c]) {
        c++;
        continue;
      }
      let end = c;
      while (end < gw && src[row * gw + end]) end++;
      for (let dy = -r; dy <= r; dy++) {
        const rr = row + dy;
        if (rr < 0 || rr >= gh) continue;
        const hw = Math.floor(Math.sqrt(r * r - dy * dy));
        out.fill(1, rr * gw + Math.max(0, c - hw), rr * gw + Math.min(gw, end + hw));
      }
      c = end;
    }
  }
  return out;
};
{
  const grown = dilate(grid);
  const inverse = grown.map(v => 1 - v);
  const shrunk = dilate(inverse); // the cells within the disc of something that is not filled
  for (let i = 0; i < grid.length; i++) grid[i] = shrunk[i] ? 0 : 1;
}
// the empty polygons of the file cut the pavement out again (the grass between P2, Q and R...)
for (const p of aprt.polygons.filter(q => q.surface === 'empty' && q.exclude?.includes('pavement'))) fillRing(ring(p.pts), 0);
// the outline: the grid is blurred a little and the line where it crosses one half is followed
// (marching squares), so the edges are smooth lines and not stairs of cells. The line is traced with
// the filled side on its right, so a paved area comes out clockwise on the screen and an island
// counterclockwise.
// a box blur, twice in each direction (about a Gauss): the teeth of the aprons, where the strips of the
// stands stick out, are smoothed to a line; a taxiway is far wider than the blur and keeps its edges
const BLUR_CELLS = Math.round(BLUR_M / CELL);
const boxBlur = (src, horizontal) => {
  const out = new Float32Array(gw * gh);
  const n = horizontal ? gw : gh;
  const lines = horizontal ? gh : gw;
  const at = (l, i) => (horizontal ? l * gw + i : i * gw + l);
  for (let l = 0; l < lines; l++) {
    let sum = 0;
    for (let i = 0; i < Math.min(n, BLUR_CELLS); i++) sum += src[at(l, i)];
    for (let i = 0; i < n; i++) {
      if (i + BLUR_CELLS < n) sum += src[at(l, i + BLUR_CELLS)];
      if (i - BLUR_CELLS - 1 >= 0) sum -= src[at(l, i - BLUR_CELLS - 1)];
      out[at(l, i)] = sum / (2 * BLUR_CELLS + 1);
    }
  }
  return out;
};
let blurred = Float32Array.from(grid);
for (const horizontal of [true, false, true, false]) blurred = boxBlur(blurred, horizontal);
const val = (c, row) => (c >= 0 && row >= 0 && c < gw && row < gh ? blurred[row * gw + c] : 0);
// the point where the line crosses the edge between the samples (c, row) and (c + 1, row) ('h') or (c, row + 1) ('v')
const crossing = (kind, c, row) => {
  const a = val(c, row);
  const b = kind === 'h' ? val(c + 1, row) : val(c, row + 1);
  const t = (0.5 - a) / (b - a);
  return { key: kind + c + ',' + row, x: (gx0 + c + 0.5 + (kind === 'h' ? t : 0)) * CELL, y: (gy0 + row + 0.5 + (kind === 'v' ? t : 0)) * CELL };
};
const segments = new Map(); // key of the start -> { from, to }
const addSegment = (p, q, inside, corner) => {
  // the corner that the segment cuts off must lie on its right if it is filled, on its left if not
  const side = (q.x - p.x) * (corner.y - p.y) - (q.y - p.y) * (corner.x - p.x);
  const ok = inside ? side > 0 : side < 0;
  const seg = ok ? { from: p, to: q } : { from: q, to: p };
  segments.set(seg.from.key, seg);
};
for (let row = -1; row < gh; row++) {
  for (let c = -1; c < gw; c++) {
    const v = [val(c, row), val(c + 1, row), val(c + 1, row + 1), val(c, row + 1)]; // tl, tr, br, bl
    const on = v.map(x => x >= 0.5);
    const n = on.filter(Boolean).length;
    if (n === 0 || n === 4) continue;
    const T = () => crossing('h', c, row);
    const B = () => crossing('h', c, row + 1);
    const L = () => crossing('v', c, row);
    const R = () => crossing('v', c + 1, row);
    const at = [{ x: (gx0 + c + 0.5) * CELL, y: (gy0 + row + 0.5) * CELL }, { x: (gx0 + c + 1.5) * CELL, y: (gy0 + row + 0.5) * CELL }, { x: (gx0 + c + 1.5) * CELL, y: (gy0 + row + 1.5) * CELL }, { x: (gx0 + c + 0.5) * CELL, y: (gy0 + row + 1.5) * CELL }];
    // each corner is cut off by the two edges that meet in it: tl by T and L, tr by T and R, br by R and B, bl by B and L
    const cut = [
      [T, L],
      [T, R],
      [R, B],
      [B, L]
    ];
    if (n === 1 || n === 3) {
      const odd = on.findIndex(x => x === (n === 1));
      addSegment(cut[odd][0](), cut[odd][1](), on[odd], at[odd]);
    } else if (on[0] === on[2]) {
      // a saddle: the centre decides which corners are joined
      const centre = (v[0] + v[1] + v[2] + v[3]) / 4 >= 0.5;
      for (const k of [0, 1, 2, 3]) if (on[k] !== centre) addSegment(cut[k][0](), cut[k][1](), on[k], at[k]);
    } else if (on[0] === on[1]) addSegment(L(), R(), on[3], at[3]); // top two against bottom two
    else addSegment(T(), B(), on[0], at[0]); // left two against right two
  }
}
const loops = [];
while (segments.size) {
  const [startKey, first] = segments.entries().next().value;
  const loop = [];
  let seg = first;
  while (seg) {
    loop.push([seg.from.x, seg.from.y]);
    segments.delete(seg.from.key);
    seg = segments.get(seg.to.key);
  }
  if (loop.length >= 3) loops.push(loop);
  void startKey;
}
const areaOf = pts => pts.reduce((s, p, i) => s + (p[0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * p[1]), 0) / 2;
const dist = (p, a, b) => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
  return Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len;
};
const rdp = (pts, tol) => {
  if (pts.length < 3) return pts;
  let far = 0;
  let farD = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = dist(pts[i], pts[0], pts.at(-1));
    if (d > farD) [far, farD] = [i, d];
  }
  if (farD <= tol) return [pts[0], pts.at(-1)];
  return [...rdp(pts.slice(0, far + 1), tol).slice(0, -1), ...rdp(pts.slice(far), tol)];
};
// a closed loop: cut at its first point and at the point farthest from it
const simplifyLoop = (pts, tol) => {
  let far = 0;
  let farD = 0;
  pts.forEach((p, i) => {
    const d = Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]);
    if (d > farD) [far, farD] = [i, d];
  });
  const a = rdp(pts.slice(0, far + 1), tol);
  const b = rdp([...pts.slice(far), pts[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
};
const pavementPolys = [];
const islands = [];
for (const loop of loops) {
  const pts = simplifyLoop(loop, SIMPLIFY);
  const area = areaOf(pts);
  if (pts.length < 3) continue;
  const closed = [...pts, pts[0]].map(p => [r1(p[0]), r1(p[1])]);
  // clockwise on the screen (y down) is the outline of a paved area, counterclockwise an island
  if (area >= MIN_AREA) pavementPolys.push({ surface: 'pavement', ring: closed });
  else if (area <= -MIN_ISLAND) islands.push({ exclude: 'pavement', ring: closed });
}
console.log(`pavement: ${loops.length} loops -> ${pavementPolys.length} areas, ${islands.length} islands, ${pavementPolys.reduce((s, p) => s + p.ring.length, 0)} points`);

const gates = aprt.gates;
const preview = {
  icao: aprt.icao,
  name: aprt.name,
  elevation: aprt.elevation,
  polygons: [...pavementPolys, ...aprt.polygons.filter(p => p.surface === 'building').map(p => ({ surface: 'building', ring: ring(p.pts) }))],
  runwayOutlines: rwyOutlines,
  empties: islands,
  terrain: [],
  jetwayRings: [],
  stands: gates.map(g => [px(aprt.nodes[g.nodeId].x), py(aprt.nodes[g.nodeId].y)]),
  summary: {
    runways: summaryRunways,
    aprons: 0,
    gates: gates.filter(g => g.kind === 'gate').length,
    stands: gates.filter(g => g.kind === 'stand').length,
    taxiways: aprt.paths.filter(p => p.kind === 'taxiway').length
  }
};

const listing = {
  id: 'lhbp',
  icao: 'LHBP',
  name: aprt.name,
  lat: 47.436667,
  lon: 19.261111,
  // the files of the airport that are our own (the others come from the copy of LSZH)
  own: ['anav', 'aprt', 'atfc', 'awxr'],
  preview
};
writeFileSync(join(DIR, 'listing.json'), JSON.stringify(listing));

console.log(`listing.json: ${rwyOutlines.length} runway outlines, ${preview.stands.length} stands, ${preview.polygons.filter(p => p.surface === 'building').length} buildings`);
