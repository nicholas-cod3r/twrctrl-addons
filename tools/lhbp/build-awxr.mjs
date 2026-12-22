// Builds airports/lhbp/lhbp.awxr, the climate the game draws its weather from, out of the METAR
// reports of LHBP.
//
//   node tools/lhbp/build-awxr.mjs <metar.csv>
//
// The reports are not kept in the repository. They come from the archive of the Iowa Environmental
// Mesonet (station LHBP, 2021-2025, format "onlycomma", UTC, with the raw report in the column
// "metar"): https://mesonet.agron.iastate.edu/request/download.phtml?network=HU__ASOS
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const input = process.argv[2];
if (!input) throw new Error('usage: node tools/lhbp/build-awxr.mjs <metar.csv>');
const out = fileURLToPath(new URL('../../airports/lhbp/lhbp.awxr', import.meta.url));

// ---- the reports ----
const WX = /^(\+|-|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)*)$/;
const temp = t => Number(t.replace('M', '-'));

function parse(line) {
  const cells = line.split(',');
  const valid = cells[1];
  const raw = cells[cells.length - 1];
  if (!valid || !raw) return null;
  // the trend and the remarks are about another time
  const words = raw.split(/\s+(?:NOSIG|BECMG|TEMPO|RMK)\b/)[0].split(/\s+/);
  const r = { month: Number(valid.slice(5, 7)), hour: Number(valid.slice(11, 13)), wx: [], clouds: [] };
  for (const w of words.slice(2)) {
    let m;
    if ((m = /^(\d{3}|VRB|\/{3})(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$/.exec(w))) {
      const unit = m[4] === 'MPS' ? 1.944 : 1;
      r.spd = Math.round(Number(m[2]) * unit);
      r.gust = m[3] ? Math.round(Number(m[3]) * unit) : null;
      r.vrb = m[1] === 'VRB';
      r.dir = /^\d/.test(m[1]) ? Number(m[1]) : null;
    } else if (/^\d{3}V\d{3}$/.test(w)) r.dirVar = true;
    else if (w === 'CAVOK') r.vis = 9999;
    else if (/^\d{4}$/.test(w) && r.vis == null) r.vis = Number(w);
    else if ((m = /^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/{3})/.exec(w))) {
      r.clouds.push({ cover: m[1], base: m[2] === '///' ? null : Number(m[2]) });
    } else if ((m = /^(M?\d{2})\/(M?\d{2})$/.exec(w))) {
      r.temp = temp(m[1]);
      r.dew = temp(m[2]);
    } else if ((m = /^Q(\d{4})$/.exec(w))) r.qnh = Number(m[1]);
    else if (w && (m = WX.exec(w)) && (m[2] || m[3])) r.wx.push(w);
  }
  if (r.spd == null || r.vis == null || r.temp == null || r.qnh == null) return null;
  if (r.spd >= 1 && !r.vrb && r.dir == null) return null;
  return r;
}

// ---- the kinds of weather, by the names the game knows; the first that fits counts ----
const COVER = ['FEW', 'SCT', 'BKN', 'OVC', 'VV'];
const has = (r, code) => r.wx.some(w => !w.startsWith('VC') && w.includes(code));
const ceiling = r => {
  const c = r.clouds.filter(x => x.base != null && ['BKN', 'OVC', 'VV'].includes(x.cover));
  return c.length ? Math.min(...c.map(x => x.base)) : null;
};
const cover = r => r.clouds.reduce((max, c) => (COVER.indexOf(c.cover) > COVER.indexOf(max) ? c.cover : max), null);
const isPrecip = w => /DZ|RA|SN|SG|PL|GR|GS/.test(w) && !w.startsWith('VC');
function kind(r) {
  const windy = Math.max(r.spd, r.gust ?? 0);
  if (has(r, 'TS')) return 'thunder';
  if (has(r, 'SHSN')) return 'snow_showers';
  if (has(r, 'SN') && r.spd >= 20) return 'gale_snow';
  if (has(r, 'RA') && r.spd >= 20) return 'gale_rain';
  if (has(r, 'SH') && r.wx.some(isPrecip)) return 'showers';
  if (r.wx.some(isPrecip)) return 'continuous_rain';
  if (r.vis <= 5000 && (has(r, 'FG') || has(r, 'BR') || r.vis < 1500)) return 'fog_mist';
  if (r.spd >= 17 || windy >= 25) return 'windy_broken';
  if ((ceiling(r) ?? 999) < 15 || cover(r) === 'VV') return 'low_stratus';
  if (['BKN', 'OVC'].includes(cover(r))) return 'broken_cloud';
  return 'clear';
}

// ---- statistics ----
const round = (v, d = 3) => Number(v.toFixed(d));
const mean = a => a.reduce((s, v) => s + v, 0) / (a.length || 1);
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const range = (values, lo, hi) => {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? [quantile(s, lo), quantile(s, hi)] : null;
};
// a list of the given length with the values in their real shares (the game picks one evenly)
const sample = (values, n) => {
  const s = [...values].sort();
  return Array.from({ length: Math.min(n, s.length) }, (_, i) => s[Math.floor(((i + 0.5) * s.length) / n)] ?? s[s.length - 1]);
};
const SPEED_BANDS = [
  [1, 3],
  [4, 6],
  [7, 9],
  [10, 12],
  [13, 16],
  [17, 21],
  [22, 27],
  [28, 40]
];
// mm/h by the intensity sign of the report
const rate = r => {
  const w = r.wx.find(isPrecip);
  if (!w) return 0;
  return w.startsWith('-') ? 0.3 : w.startsWith('+') ? 4 : 1.5;
};

function regime(id, list, meanSpd, total) {
  const windy = list.filter(r => r.spd >= 1);
  const ceil = list.map(r => ceiling(r) ?? r.clouds.find(c => c.base != null)?.base).filter(v => v != null);
  const entry = {
    id,
    weight: round(list.length / total, 4),
    windSpdMult: round(mean(windy.map(r => r.spd)) / meanSpd || 1, 2),
    visM: range(list.map(r => r.vis), 0.15, 0.85),
    precipRate: range(list.map(rate), 0.15, 0.85),
    ceilingFtHundreds: range(ceil, 0.15, 0.85) || [30, 60],
    clouds: sample(list.map(r => cover(r) || 'NSC'), 10),
    wx: sample(
      list.map(r => r.wx.find(isPrecip) || r.wx[0] || ''),
      10
    )
  };
  return entry;
}

function month(list) {
  const calm = list.filter(r => r.spd < 1);
  const vrb = list.filter(r => r.spd >= 1 && r.vrb);
  const steady = list.filter(r => r.spd >= 1 && !r.vrb);
  const moving = [...vrb, ...steady];
  const meanSpd = mean(moving.map(r => r.spd));

  const rose = new Map();
  for (const r of steady) {
    const dir = (Math.round(r.dir / 10) * 10) % 360 || 360;
    rose.set(dir, (rose.get(dir) || 0) + 1);
  }
  const bands = SPEED_BANDS.map(([min, max]) => ({
    min,
    max,
    w: round(steady.filter(r => r.spd >= min && r.spd <= max).length / steady.length, 4)
  })).filter(b => b.w > 0);

  const gustMin = 12;
  const strong = steady.filter(r => r.spd >= gustMin);
  const gusty = strong.filter(r => r.gust != null);
  const add = range(
    gusty.map(r => r.gust - r.spd),
    0.15,
    0.85
  );

  const kinds = new Map();
  for (const r of list) {
    const id = kind(r);
    if (!kinds.has(id)) kinds.set(id, []);
    kinds.get(id).push(r);
  }
  // kinds that are hardly ever there have too few reports to describe them
  const ids = [...kinds.keys()].filter(id => kinds.get(id).length >= list.length * 0.002);
  const regimes = ids.map(id => regime(id, kinds.get(id), meanSpd, list.length)).sort((a, b) => b.weight - a.weight);

  const byHour = {};
  for (let h = 0; h < 24; h++) {
    const at = list.filter(r => r.hour === h);
    byHour[h] = Object.fromEntries(
      ids.map(id => [id, round(at.filter(r => kind(r) === id).length / at.length / (kinds.get(id).length / list.length), 2)])
    );
  }

  const temps = range(
    list.map(r => r.temp),
    0.02,
    0.98
  );
  const [dewMin, dewMax] = range(
    list.map(r => Math.max(0, r.temp - r.dew)),
    0.1,
    0.9
  );
  const [qnhMin, qnhMax] = range(
    list.map(r => r.qnh),
    0.03,
    0.97
  );
  return {
    calmChance: round(calm.length / list.length),
    // the game rolls this one only when it is not calm
    vrbChance: round(vrb.length / moving.length),
    windRose: [...rose].sort((a, b) => a[0] - b[0]).map(([dir, n]) => ({ dir, w: round(n / steady.length, 4) })),
    speedBands: bands,
    gust: { minSpdKt: gustMin, chance: round(gusty.length / strong.length), addKt: add || [6, 12] },
    dirVarChance: round(steady.filter(r => r.dirVar).length / steady.filter(r => r.spd >= 3).length),
    tempC: { min: temps[0], max: temps[1], mean: round(mean(list.map(r => r.temp)), 1) },
    dewSpreadC: { min: dewMin, max: dewMax },
    qnh: { min: qnhMin, max: qnhMax },
    regimes,
    diurnal: { regimeBiasByHourUtc: byHour }
  };
}

const reports = readFileSync(input, 'utf8').split(/\r?\n/).slice(1).map(parse).filter(Boolean);
const months = {};
for (let m = 1; m <= 12; m++) months[m] = month(reports.filter(r => r.month === m));

writeFileSync(
  out,
  JSON.stringify({
    format: 'awxr',
    version: 1,
    icao: 'LHBP',
    _notes: `${reports.length} METAR reports of LHBP, 2021-2025 (Iowa Environmental Mesonet); no winds aloft`,
    months
  }) + '\n'
);

// a summary to check the result against what is known of the place
console.log(`${reports.length} reports -> ${out}`);
for (const [m, v] of Object.entries(months)) {
  const nw = v.windRose.filter(d => d.dir >= 270 && d.dir <= 360).reduce((s, d) => s + d.w, 0);
  const se = v.windRose.filter(d => d.dir >= 90 && d.dir <= 180).reduce((s, d) => s + d.w, 0);
  console.log(
    `${m.padStart(2)}: calm ${v.calmChance} vrb ${v.vrbChance} W-N ${nw.toFixed(2)} E-S ${se.toFixed(2)} ` +
      `temp ${v.tempC.mean} | ${v.regimes.map(r => `${r.id} ${(r.weight * 100).toFixed(0)}`).join(', ')}`
  );
}
