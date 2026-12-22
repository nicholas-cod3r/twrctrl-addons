// Builds airports/lhbp/lhbp.anav (the navigation file of the game) from the data of the Hungarian
// AIP, which was read from the charts (AD 2-LHBP, AMDT 007/2026) and the text of AD 2.12 - 2.21.
//
//   node tools/lhbp/build-anav.mjs            writes airports/lhbp/lhbp.anav
//   node tools/lhbp/build-anav.mjs --check    only checks the data (every fix used is defined, ...)
//
// What is read from the AIP and what is computed is marked at each part below. The format is the
// one of the game's LSZH.anav (version 1).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'airports', 'lhbp', 'lhbp.anav');

// ---- geometry ----
const R_NM = 3440.065; // the earth's radius in nautical miles
const rad = d => (d * Math.PI) / 180;
const deg = r => (r * 180) / Math.PI;
const round = (n, digits) => Math.round(n * 10 ** digits) / 10 ** digits;

// "N47 28 42.7" / "E019 10 20.8" / "472655.34N" -> decimal degrees
const dms = text => {
  const m = String(text).trim().match(/^([NSEW])\s*(\d+)\s+(\d+)\s+([\d.]+)$/);
  if (!m) throw new Error('bad coordinate: ' + text);
  const value = +m[2] + +m[3] / 60 + +m[4] / 3600;
  return m[1] === 'S' || m[1] === 'W' ? -value : value;
};
const pos = (lat, lon) => ({ lat: round(lat, 6), lon: round(lon, 6) });
const at = (n, e) => pos(dms(n), dms(e));

const bearing = (a, b) => {
  const f1 = rad(a.lat);
  const f2 = rad(b.lat);
  const dl = rad(b.lon - a.lon);
  const y = Math.sin(dl) * Math.cos(f2);
  const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return (deg(Math.atan2(y, x)) + 360) % 360;
};
const distanceNm = (a, b) => {
  const f1 = rad(a.lat);
  const f2 = rad(b.lat);
  const h =
    Math.sin((f2 - f1) / 2) ** 2 +
    Math.cos(f1) * Math.cos(f2) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.sqrt(h));
};
const project = (from, bearingDeg, nm) => {
  const f1 = rad(from.lat);
  const l1 = rad(from.lon);
  const t = rad(bearingDeg);
  const d = nm / R_NM;
  const f2 = Math.asin(Math.sin(f1) * Math.cos(d) + Math.cos(f1) * Math.sin(d) * Math.cos(t));
  const l2 =
    l1 +
    Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(f1), Math.cos(d) - Math.sin(f1) * Math.sin(f2));
  return pos(deg(f2), deg(l2));
};
const M_PER_NM = 1852;

// ---- runways: AIP AD 2.12 (thresholds), the chart headers (elevations), AD 2.19 (ILS) ----
const MAG_VAR_E = 5; // AD 2.2: 5 degrees E (2020)
const RUNWAYS = {
  '13R': { pair: '31L', thr: at('N47 26 55.34', 'E019 13 14.73'), elevFt: 448, lengthM: 3009, mag: 127 },
  '31L': { pair: '13R', thr: at('N47 25 49.71', 'E019 15 00.89'), elevFt: 448, lengthM: 3009, mag: 307 },
  '13L': { pair: '31R', thr: at('N47 26 43.52', 'E019 15 27.18'), elevFt: 496, lengthM: 3707, mag: 127 },
  '31R': { pair: '13L', thr: at('N47 25 22.62', 'E019 17 37.88'), elevFt: 416, lengthM: 3707, mag: 307 }
};
const TDZ_FROM_THR_M = 400; // the AIP does not publish the touchdown zone; like LSZH's, about 400 m in
const GLIDE_SLOPE_DEG = 3; // AD 2.19, all four ILS
const TCH_FT = 50; // RDH 15 m (AD 2.19), RDH 50 ft on the charts
const DME_OFFSET_NM = 0.2; // the ILS DME is about 0.2 NM behind the threshold (charts' tables)

// ---- waypoints printed on the charts (as printed: N/E degrees minutes seconds) ----
const PRINTED = {
  // STAR entries and exits (SID/STAR charts)
  ANEXA: ['N47 51 17.0', 'E018 29 10.0'],
  ARFOX: ['N47 58 28.0', 'E018 34 27.0'],
  BETED: ['N48 08 00.0', 'E020 14 00.0'],
  EDEMU: ['N48 10 28.0', 'E019 48 29.0'],
  EBAMO: ['N46 49 56.0', 'E019 35 33.0'],
  KEZAL: ['N47 09 13.0', 'E020 13 53.0'],
  ULZAK: ['N46 59 39.0', 'E018 34 01.0'],
  VAJDI: ['N47 22 32.0', 'E018 17 09.0'],
  BADOV: ['N48 01 16.0', 'E018 48 57.0'],
  LITKU: ['N48 13 49.9', 'E019 35 54.7'],
  WITRI: ['N48 08 54.0', 'E020 07 12.0'],
  VETIK: ['N47 21 10.0', 'E020 13 57.0'],
  GILEP: ['N47 29 00.2', 'E018 15 31.6'],
  DUZLA: ['N46 57 25.0', 'E018 43 49.0'],
  FAHAZ: ['N46 53 19.0', 'E019 02 55.0'],
  GAZDA: ['N46 48 19.0', 'E019 23 49.0'],
  // STAR waypoints RWY 31L/31R
  BP840: ['N47 41 21.2', 'E018 38 39.2'],
  BP841: ['N47 36 07.3', 'E018 47 15.8'],
  BP842: ['N47 31 08.7', 'E018 55 24.6'],
  BP843: ['N47 26 07.3', 'E019 03 35.7'],
  BP844: ['N47 20 27.8', 'E019 12 45.7'],
  BP834: ['N47 11 28.8', 'E019 00 47.8'],
  BP835: ['N47 04 27.0', 'E019 12 14.2'],
  BP836: ['N47 00 33.7', 'E019 18 30.9'],
  BP837: ['N46 56 31.3', 'E019 25 00.7'],
  BP870: ['N47 49 25.3', 'E018 49 25.2'],
  BP871: ['N47 42 01.1', 'E019 01 34.2'],
  BP872: ['N47 35 26.6', 'E019 12 16.8'],
  BP883: ['N47 38 03.1', 'E019 27 27.6'],
  BP884: ['N47 33 13.0', 'E019 35 26.0'],
  BP885: ['N47 28 00.7', 'E019 43 58.5'],
  BP874: ['N47 26 43.3', 'E019 26 22.7'],
  ATICO: ['N47 13 22.3', 'E019 24 10.5'],
  NICRA: ['N47 21 22.3', 'E019 34 57.8'],
  // shared by both STAR charts
  JOZEP: ['N47 11 21.0', 'E018 44 25.0'],
  LAHOR: ['N47 49 54.0', 'E019 43 41.0'],
  LUCLA: ['N47 41 46.3', 'E019 32 32.0'],
  ULPAX: ['N47 31 32.2', 'E019 18 36.7'],
  ZURFA: ['N47 23 52.0', 'E019 50 45.0'],
  OCRIT: ['N47 20 06.1', 'E019 56 43.4'],
  // STAR waypoints RWY 13L/13R
  BP736: ['N47 35 46.6', 'E018 32 21.4'],
  BP735: ['N47 27 16.6', 'E018 48 20.1'],
  BP734: ['N47 22 25.0', 'E018 54 15.7'],
  BP733: ['N47 18 21.5', 'E019 00 52.4'],
  BP723: ['N47 15 17.9', 'E018 53 39.8'],
  BP743: ['N47 23 31.2', 'E019 07 47.7'],
  BP744: ['N47 27 32.0', 'E019 01 17.2'],
  BP741: ['N47 06 15.0', 'E019 35 29.9'],
  BP742: ['N47 12 55.1', 'E019 24 50.0'],
  BP772: ['N47 20 56.6', 'E019 35 38.9'],
  BP774: ['N47 35 33.5', 'E019 12 05.7'],
  BP783: ['N47 36 40.9', 'E019 25 35.7'],
  BP784: ['N47 40 42.5', 'E019 19 05.3'],
  BP785: ['N47 45 40.0', 'E019 10 49.0'],
  BP786: ['N47 52 54.4', 'E018 59 12.9'],
  ECMAN: ['N47 32 31.5', 'E018 53 09.4'],
  CATUZ: ['N47 40 33.0', 'E019 03 58.1'],
  // SID waypoints
  BP801: ['N47 28 42.7', 'E019 10 20.8'],
  BP802: ['N47 39 12.3', 'E018 57 28.0'],
  BP803: ['N47 48 09.1', 'E019 09 51.5'],
  BP811: ['N47 42 13.3', 'E019 19 13.2'],
  BP812: ['N47 49 02.9', 'E019 28 45.9'],
  BP813: ['N48 04 53.5', 'E019 33 19.2'],
  BP821: ['N47 20 11.1', 'E018 59 18.5'],
  BP822: ['N47 05 59.8', 'E018 49 37.6'],
  PUCOG: ['N47 24 56.2', 'E018 35 30.8'],
  BP701: ['N47 23 17.9', 'E019 23 03.8'],
  BP702: ['N47 35 17.0', 'E019 43 06.7'],
  BP703: ['N47 47 18.5', 'E019 23 45.5'],
  BP704: ['N47 58 05.1', 'E019 06 12.7'],
  BP705: ['N47 56 17.6', 'E019 36 01.7'],
  BP711: ['N47 21 58.6', 'E019 21 15.0'],
  BP712: ['N47 11 25.5', 'E019 00 58.3'],
  // navaids
  TPS: ['N47 29 35.7', 'E019 26 46.4'] // TAPIOSAP VOR/DME 115.90
};

// ---- the final approaches (ILS charts): the fixes not printed with a coordinate are computed ----
// IAFs of each runway (the STARs end in them), the intermediate fix (IF) and the final approach
// point (FAP, the glide path intercept) with their distance from the ILS DME, and the missed
// approach fix (MATF), 3.9 NM beyond the threshold.
const FINALS = {
  '13L': { iafs: ['CATUZ', 'ECMAN'], ifFix: 'BP765', ifDme: 15.3, ifAlt: 4000, fapDme: 9.5, fapAlt: 3500, matf: 'BP763' },
  '13R': { iafs: ['CATUZ', 'ECMAN'], ifFix: 'BP755', ifDme: 14.0, ifAlt: 4000, fapDme: 9.6, fapAlt: 3500, matf: 'BP753' },
  '31R': { iafs: ['NICRA', 'ATICO'], ifFix: 'BP865', ifDme: 11.6, ifAlt: 3000, fapDme: 6.6, fapAlt: 2500, matf: 'BP863' },
  '31L': { iafs: ['NICRA', 'ATICO'], ifFix: 'BP855', ifDme: 13.2, ifAlt: 3000, fapDme: 6.5, fapAlt: 2500, matf: 'BP863' }
};
const FAP_NAMES = { '13L': 'FAP13L', '13R': 'FAP13R', '31R': 'FAP31R', '31L': 'FAP31L' };
const MISSED_HOLD_FIX = 'TPS';
const MISSED_TURN_SPEED_KT = 185; // "turning speed max 185 KIAS" on the ILS charts
const MISSED_ALT_FT = 3000;
const DH_FT = 200;

// ---- SIDs (SID charts of the four runways) ----
const SID_CLIMB_PCT = 5.5; // "Min 5.5% PDG up to 10000 (31) / 7000 (13)"
const SID_AFTER_PCT = 3.3; // after the published gradient (the game's usual climb)
const SID_MAX_KT_AT_FIRST = 230;
const FL140 = 'FL140';
const SOUTH = fix => [{ type: 'CF', fix: 'BP821', course: 200 }, ...fix];
const NORTH_030 = tail => [{ type: 'CF', fix: 'BP811', course: 30 }, ...tail];
const exitFix = (fix, min) => ({ fix, ...(min ? { alt: { min } } : {}) });
// route after the first fix, by exit; "030" = over BP811 on course 030, "802" = direct to BP802
const ROUTES_31 = {
  VETIK: { first: NORTH_030([{ fix: 'BP812' }, exitFix('VETIK')]), alt: [{ fix: 'BP802' }, { fix: 'BP803' }, { fix: 'BP812' }, exitFix('VETIK')] },
  WITRI: { first: NORTH_030([{ fix: 'BP812' }, exitFix('WITRI')]), alt: [{ fix: 'BP802' }, { fix: 'BP803' }, exitFix('WITRI')] },
  LITKU: { first: NORTH_030([{ fix: 'BP812' }, { fix: 'BP813' }, exitFix('LITKU', FL140)]), alt: [{ fix: 'BP802' }, { fix: 'BP803' }, { fix: 'BP813' }, exitFix('LITKU', FL140)] },
  BADOV: { alt: [{ fix: 'BP802' }, { fix: 'BP803' }, exitFix('BADOV', FL140)] },
  GILEP: { first: SOUTH([{ fix: 'PUCOG' }, exitFix('GILEP')]) },
  DUZLA: { first: SOUTH([{ fix: 'BP822' }, exitFix('DUZLA')]) },
  FAHAZ: { first: SOUTH([{ fix: 'BP822' }, exitFix('FAHAZ')]) },
  GAZDA: { first: SOUTH([{ fix: 'BP822' }, exitFix('GAZDA')]) }
};
// SID designators: [exit, which route ('first' | 'alt'), designator] per runway
const SIDS_31 = {
  '31L': { first: 'BP801', course: 307, names: [['VETIK', 'first', 'VETIK2L'], ['VETIK', 'alt', 'VETIK2G'], ['WITRI', 'first', 'WITRI2X'], ['WITRI', 'alt', 'WITRI2L'], ['LITKU', 'first', 'LITKU2X'], ['LITKU', 'alt', 'LITKU2L'], ['BADOV', 'alt', 'BADOV2L'], ['GILEP', 'first', 'GILEP2L'], ['DUZLA', 'first', 'DUZLA2L'], ['FAHAZ', 'first', 'FAHAZ2L'], ['GAZDA', 'first', 'GAZDA2L']] },
  '31R': { first: 'BP801', course: 295, names: [['VETIK', 'first', 'VETIK2R'], ['VETIK', 'alt', 'VETIK2V'], ['WITRI', 'first', 'WITRI2A'], ['WITRI', 'alt', 'WITRI2R'], ['LITKU', 'first', 'LITKU2A'], ['LITKU', 'alt', 'LITKU2R'], ['BADOV', 'alt', 'BADOV2R'], ['GILEP', 'first', 'GILEP2R'], ['DUZLA', 'first', 'DUZLA2R'], ['FAHAZ', 'first', 'FAHAZ2R'], ['GAZDA', 'first', 'GAZDA2R']] }
};
const ROUTES_13 = {
  VETIK: [{ fix: 'BP702' }, exitFix('VETIK')],
  WITRI: [{ fix: 'BP702' }, { fix: 'BP703' }, { fix: 'BP705' }, exitFix('WITRI')],
  LITKU: [{ fix: 'BP702' }, { fix: 'BP703' }, { fix: 'BP705' }, exitFix('LITKU', FL140)],
  BADOV: [{ fix: 'BP702' }, { fix: 'BP703' }, { fix: 'BP704' }, exitFix('BADOV', FL140)],
  GILEP: [{ fix: 'BP712' }, { fix: 'PUCOG' }, exitFix('GILEP')],
  DUZLA: [{ fix: 'BP712' }, exitFix('DUZLA')],
  FAHAZ: [{ fix: 'BP712' }, exitFix('FAHAZ')],
  GAZDA: [{ fix: 'BP712' }, exitFix('GAZDA')]
};
const SIDS_13 = {
  '13L': { first: 'BP701', course: 114, suffix: 'B' },
  '13R': { first: 'BP711', course: 127, suffix: 'J' }
};
const SID_EXITS = ['VETIK', 'WITRI', 'LITKU', 'BADOV', 'GILEP', 'DUZLA', 'FAHAZ', 'GAZDA'];

// ---- STARs (STAR charts), the speed limits and the altitudes as printed in their tables ----
const s250 = fix => ({ fix, spd: { max: 250 } });
const s230 = fix => ({ fix, spd: { max: 230 } });
const above = (fix, min) => ({ fix, alt: { min } });
const plain = (...fixes) => fixes.map(fix => ({ fix }));
const STARS_31 = {
  ANEXA2H: { entry: 'ANEXA', limit: 'ATICO', legs: [...plain('ANEXA', 'BP840', 'BP841', 'BP842', 'BP843', 'BP844'), above('ATICO', 4000)] },
  VAJDI2H: { entry: 'VAJDI', limit: 'ATICO', legs: [...plain('VAJDI', 'JOZEP'), s250('BP834'), s230('BP844'), above('ATICO', 4000)] },
  ULZAK2H: { entry: 'ULZAK', limit: 'ATICO', legs: [...plain('ULZAK', 'JOZEP'), s250('BP834'), s230('BP844'), above('ATICO', 4000)] },
  EBAMO2H: { entry: 'EBAMO', limit: 'ATICO', legs: [...plain('EBAMO', 'BP837', 'BP836', 'BP835'), s250('BP834'), s230('BP844'), above('ATICO', 4000)] },
  KEZAL2H: { entry: 'KEZAL', limit: 'NICRA', legs: [...plain('KEZAL', 'OCRIT', 'ZURFA', 'BP885', 'BP884'), s250('BP883'), s230('ULPAX'), ...plain('BP874'), above('NICRA', 4000)] },
  BETED2H: { entry: 'BETED', limit: 'NICRA', legs: [...plain('BETED', 'LAHOR', 'LUCLA', 'BP883'), s230('ULPAX'), ...plain('BP874'), above('NICRA', 4000)] },
  EDEMU2H: { entry: 'EDEMU', limit: 'NICRA', legs: [...plain('EDEMU', 'LAHOR', 'LUCLA', 'BP883'), s230('ULPAX'), ...plain('BP874'), above('NICRA', 4000)] },
  ARFOX2H: { entry: 'ARFOX', limit: 'NICRA', legs: [...plain('ARFOX', 'BP870', 'BP871', 'BP872', 'ULPAX', 'BP874'), above('NICRA', 4000)] }
};
const STARS_13 = {
  ANEXA2T: { entry: 'ANEXA', limit: 'ECMAN', legs: [...plain('ANEXA', 'BP736', 'BP735', 'BP734'), s250('BP733'), s230('BP743'), ...plain('BP744'), above('ECMAN', 5000)] },
  VAJDI2T: { entry: 'VAJDI', limit: 'ECMAN', legs: [...plain('VAJDI', 'JOZEP', 'BP723'), s250('BP733'), s230('BP743'), ...plain('BP744'), above('ECMAN', 5000)] },
  ULZAK2T: { entry: 'ULZAK', limit: 'ECMAN', legs: [...plain('ULZAK', 'JOZEP', 'BP723'), s250('BP733'), s230('BP743'), ...plain('BP744'), above('ECMAN', 5000)] },
  EBAMO2T: { entry: 'EBAMO', limit: 'ECMAN', legs: [...plain('EBAMO', 'BP741', 'BP742', 'BP743', 'BP744'), above('ECMAN', 5000)] },
  KEZAL2T: { entry: 'KEZAL', limit: 'CATUZ', legs: [...plain('KEZAL', 'OCRIT', 'ZURFA', 'BP772', 'ULPAX', 'BP774'), above('CATUZ', 5000)] },
  BETED2T: { entry: 'BETED', limit: 'CATUZ', legs: [...plain('BETED', 'LAHOR', 'LUCLA', 'BP783'), s230('ULPAX'), ...plain('BP774'), above('CATUZ', 5000)] },
  EDEMU2T: { entry: 'EDEMU', limit: 'CATUZ', legs: [...plain('EDEMU', 'LAHOR', 'LUCLA', 'BP783'), s230('ULPAX'), ...plain('BP774'), above('CATUZ', 5000)] },
  ARFOX2T: { entry: 'ARFOX', limit: 'CATUZ', legs: [...plain('ARFOX', 'BP786', 'BP785', 'BP784'), s250('BP783'), s230('ULPAX'), ...plain('BP774'), above('CATUZ', 5000)] }
};

// ---- holds (holding chart AD 2-LHBP-HLDG, ILS charts for the TPS VOR/DME) ----
const HOLDS = {
  TPS: { kind: 'iaf', inbound: 246, turn: 'L', legMin: 1, minAlt: 3000 },
  JOZEP: { kind: 'star', inbound: 100, turn: 'R', legMin: 1, minAlt: 10000 },
  LAHOR: { kind: 'star', inbound: 230, turn: 'L', legMin: 1, minAlt: 10000 },
  ZURFA: { kind: 'star', inbound: 310, turn: 'L', legMin: 1, minAlt: 6000 }
};

// ---- operations: Budapest Airport Environmental Protection Manual v13 (from 2026-05-14), chapter 2: day 06:00-22:00,
// night 22:00-06:00, and from 00:00 to 05:00 opposite direction on one runway (13L out, 31R in). Which way is used in
// a calm (31) and the wind variants are ours. One arrival runway each way: with two the game splits them about half
// and half (13L: 7 of 13 counted, and 10 of 17 with 13L marked lastResort). The 31 flow has its two departure runways
// in one list, so the game offers no separate "dual dep" choice; the 13 flow departs from 13L only. The rules by
// terminal and by aircraft class cannot be told to the game.
const WEST = { arr: ['31R'], dep: ['31L', '31R'] };
const EAST = { arr: ['13R'], dep: ['13L'] };
const se = runways => ({ name: '', when: { wind: { from: 90, to: 200, minKt: 8 } }, ...runways });
const OPS = {
  windLimits: { tailKt: 10, crossKt: 20 },
  dualArr: 'busy',
  longRunway: true,
  periods: {
    single: { clock: 'local', from: '0000', to: '0500' },
    day: { clock: 'local', from: '0600', to: '2200' },
    night: { clock: 'local', from: '2200', to: '0600' }
  },
  configs: [
    // the order of the menu buttons
    { name: 'Day', ...WEST, when: { period: 'day' }, variants: [se(EAST)] },
    // before Night: from 00:00 to 05:00 both apply
    { name: 'Night standard', arr: ['31R'], dep: ['13L'], when: { period: 'single' } },
    { name: 'Night', arr: ['31R'], dep: ['31L', '31R'], when: { period: 'night' }, variants: [se(EAST)] },
    // to choose by hand
    { name: 'Single', level: 'lastResort', arr: ['31R'], dep: ['31R'], when: { period: 'day' }, variants: [se({ arr: ['13L'], dep: ['13L'] })] }
  ]
};

// ---- building ----
const waypoints = {};
for (const [name, [n, e]] of Object.entries(PRINTED)) waypoints[name] = at(n, e);

const runways = {};
for (const [name, r] of Object.entries(RUNWAYS)) {
  const hdgTrue = bearing(r.thr, RUNWAYS[r.pair].thr);
  const finals = FINALS[name];
  const fromThr = nm => project(r.thr, (hdgTrue + 180) % 360, nm); // out along the approach
  const beyond = nm => project(r.thr, hdgTrue, nm); // out beyond the threshold

  // computed fixes of the approach
  waypoints[finals.ifFix] = fromThr(finals.ifDme - DME_OFFSET_NM);
  waypoints[FAP_NAMES[name]] = fromThr(finals.fapDme - DME_OFFSET_NM);
  if (!waypoints[finals.matf]) waypoints[finals.matf] = beyond(3.9);

  const left = name.endsWith('L');
  const side = left ? -1 : 1; // left of the runway heading is -90 degrees
  const lateral = (from, nm) => project(from, (hdgTrue + 90 * side + 360) % 360, nm);
  const lengthNm = r.lengthM / M_PER_NM;
  const finalPt = fromThr(3);
  const basePt = lateral(fromThr(2.7), 3.3);
  const downwindPt = lateral(project(r.thr, hdgTrue, lengthNm + 3.3), 2.5);

  const faf = FAP_NAMES[name];
  runways[name] = {
    pair: r.pair,
    thr: r.thr,
    tdz: project(r.thr, hdgTrue, TDZ_FROM_THR_M / M_PER_NM),
    hdgTrue: round(hdgTrue, 2),
    lengthM: r.lengthM,
    hdgMag: r.mag,
    elev: r.elevFt,
    gs: GLIDE_SLOPE_DEG,
    tch: TCH_FT,
    final: {
      if: finals.ifFix,
      faf,
      fixes: [finals.ifFix, faf],
      restrictions: {
        [finals.ifFix]: { alt: { min: finals.ifAlt, max: finals.ifAlt } },
        [faf]: { alt: { min: finals.fapAlt, max: finals.fapAlt } }
      },
      // the IAFs lead straight to the intermediate fix (the transition legs are not named)
      transitions: Object.fromEntries(finals.iafs.map(iaf => [iaf, { via: [] }])),
      extNm: 16,
      armNm: 5
    },
    minima: { type: 'ILS', dh: DH_FT, agl: true },
    missed: {
      legs: [
        { type: 'CF', fix: finals.matf, course: r.mag },
        { fix: MISSED_HOLD_FIX, alt: { min: MISSED_ALT_FT }, spd: { max: MISSED_TURN_SPEED_KT } }
      ],
      rcf: [],
      hold: MISSED_HOLD_FIX
    },
    departure: { agl: true, minTurnFt: 500 },
    pattern: {
      dir: left ? 'L' : 'R',
      base: basePt,
      downwind: downwindPt,
      final: finalPt
    }
  };
}

const sids = {};
const sidClimb = untilFt => [{ pct: SID_CLIMB_PCT, untilFt }, { pct: SID_AFTER_PCT }];
for (const [runway, def] of Object.entries(SIDS_31)) {
  for (const [exit, which, name] of def.names) {
    const first = { type: 'CF', fix: def.first, course: def.course, spd: { max: SID_MAX_KT_AT_FIRST } };
    const route = ROUTES_31[exit][which].map(leg => ({ ...leg }));
    sids[name] = { runway, exit, climb: sidClimb(10000), legs: [first, ...route] };
  }
}
for (const [runway, def] of Object.entries(SIDS_13)) {
  for (const exit of SID_EXITS) {
    const first = { type: 'CF', fix: def.first, course: def.course, spd: { max: SID_MAX_KT_AT_FIRST } };
    sids[exit + '2' + def.suffix] = {
      runway,
      exit,
      climb: sidClimb(7000),
      legs: [first, ...ROUTES_13[exit].map(leg => ({ ...leg }))]
    };
  }
}

const stars = {};
for (const [name, s] of Object.entries(STARS_31)) {
  stars[name] = { runway: ['31L', '31R'], entry: s.entry, clearanceLimit: s.limit, legs: s.legs };
}
for (const [name, s] of Object.entries(STARS_13)) {
  stars[name] = { runway: ['13L', '13R'], entry: s.entry, clearanceLimit: s.limit, legs: s.legs };
}

// holds: for each runway the TPS (missed approach) and the STAR fixes with a published holding
const holds = {};
for (const runway of Object.keys(RUNWAYS)) {
  const fixes = new Set(['TPS']);
  for (const s of Object.values(stars)) {
    if (!s.runway.includes(runway)) continue;
    for (const leg of s.legs) if (HOLDS[leg.fix]) fixes.add(leg.fix);
  }
  holds[runway] = Object.fromEntries([...fixes].map(f => [f, { ...HOLDS[f] }]));
}

// only the waypoints something uses
const used = new Set();
const useLegs = legs => legs.forEach(l => used.add(l.fix));
Object.values(sids).forEach(s => useLegs(s.legs));
Object.values(stars).forEach(s => useLegs(s.legs));
for (const r of Object.values(runways)) {
  r.final.fixes.forEach(f => used.add(f));
  Object.keys(r.final.transitions).forEach(f => used.add(f));
  useLegs(r.missed.legs);
}
Object.values(holds).forEach(h => Object.keys(h).forEach(f => used.add(f)));
const usedWaypoints = Object.fromEntries(
  Object.entries(waypoints)
    .filter(([name]) => used.has(name))
    .sort(([a], [b]) => a.localeCompare(b))
);

const anav = {
  format: 'anav',
  version: 1,
  icao: 'LHBP',
  name: 'Budapest',
  airac: 'AMDT 007/2026',
  meta: {
    airac: 'AMDT 007/2026',
    effective: '2026-11-26',
    sources: [
      'AIP Hungary (HungaroControl), AD 2.LHBP, AMDT 007/2026: AD 2.12 runways, AD 2.13, AD 2.19 navaids and ILS, AD 2.21 runway use',
      'AD 2-LHBP charts of 27 NOV 2025 (AMDT 006/2025): SID 13L/13R/31L/31R, STAR 13L13R and 31L31R, ILS or LOC 13L/13R/31L/31R, HLDG',
      'Built by tools/lhbp/build-anav.mjs'
    ],
    notes:
      'Computed, not printed on the charts: the intermediate fixes (BP765, BP755, BP865, BP855) and the glide path intercept points (FAP13L, FAP13R, FAP31R, FAP31L) from their DME distance on the ILS charts, the missed approach fixes (BP763, BP753, BP863) 3.9 NM beyond the threshold, the touchdown zone points (400 m in) and the VFR circuits. The transitions from the IAFs to the intermediate fix have no named fixes. RWY 31L uses the missed approach fix of 31R (the chart says: climb straight ahead and expect radar vectors). The wind variants and the wind limits of ops are not from the AIP.'
  },
  rules: {
    maxSpeedBelowFL100: 250,
    transitionAltitude: 10000,
    transitionLevel: 'FL110',
    holdLegMin: 1,
    lostCommsSquawk: '7600',
    magVarW: -MAG_VAR_E
  },
  pattern: { altFt: 1200, agl: true, offsetNm: 3, finalNm: 3, climbNm: 3 },
  separation: { entryFixSec: 120, landingSec: 120, sharedFixSec: 60, minHorizNm: 3, wakeNm: 5, starNm: 5 },
  ops: { ...OPS, runways: {} },
  runways,
  holds,
  sids,
  stars,
  omni: {},
  waypoints: usedWaypoints
};

// ---- checks ----
const problems = [];
const need = (fix, where) => {
  if (!usedWaypoints[fix]) problems.push(`${where}: fix ${fix} is not defined`);
};
for (const [name, s] of Object.entries(sids)) {
  s.legs.forEach(l => need(l.fix, 'SID ' + name));
  need(s.exit, 'SID ' + name + ' exit');
  if (!runways[s.runway]) problems.push(`SID ${name}: unknown runway ${s.runway}`);
}
for (const [name, s] of Object.entries(stars)) {
  s.legs.forEach(l => need(l.fix, 'STAR ' + name));
  need(s.entry, 'STAR ' + name + ' entry');
  if (s.legs.at(-1).fix !== s.clearanceLimit) problems.push(`STAR ${name}: does not end in its clearance limit`);
  for (const r of s.runway) {
    if (!runways[r].final.transitions[s.clearanceLimit]) {
      problems.push(`STAR ${name}: ${s.clearanceLimit} is not an IAF of runway ${r}`);
    }
  }
}
for (const [name, r] of Object.entries(runways)) {
  r.final.fixes.forEach(f => need(f, 'final ' + name));
  if (!holds[name][r.missed.hold]) problems.push(`runway ${name}: no hold at ${r.missed.hold}`);
  if (runways[r.pair].pair !== name) problems.push(`runway ${name}: pair is not mutual`);
  const lengthNm = distanceNm(r.thr, runways[r.pair].thr);
  const diffM = Math.abs(lengthNm * M_PER_NM - r.lengthM);
  if (diffM > 60) problems.push(`runway ${name}: threshold distance is ${Math.round(lengthNm * M_PER_NM)} m, AIP says ${r.lengthM} m`);
}
for (const c of OPS.configs) {
  for (const list of [c, ...(c.variants || [])]) {
    for (const key of ['arr', 'dep', 'depAlt']) {
      for (const r of list[key] || []) if (!runways[r]) problems.push(`config ${c.name}: unknown runway ${r}`);
    }
  }
}

console.log(
  `runways ${Object.keys(runways).length}, SIDs ${Object.keys(sids).length}, STARs ${Object.keys(stars).length}, ` +
    `waypoints ${Object.keys(usedWaypoints).length}`
);
for (const [name, r] of Object.entries(runways)) {
  console.log(`  ${name}: true ${r.hdgTrue}, mag ${r.hdgMag}, ${r.lengthM} m, elev ${r.elev} ft`);
}
if (problems.length) {
  console.error('PROBLEMS:\n  ' + problems.join('\n  '));
  process.exit(1);
}
if (!process.argv.includes('--check')) {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(anav, null, 1) + '\n');
  console.log('written ' + OUT);
}
