// LHBP traffic (phase 3): builds the operators of airports/lhbp/lhbp.atfc from data/traffic-model.mjs and the
// review table tools/lhbp/traffic-plan.html.
//   node tools/lhbp/build-traffic.mjs            the review table only
//   node tools/lhbp/build-traffic.mjs --write    also airports/lhbp/lhbp.atfc
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AIRLINES, ROUTES, EXTRA, DAYS_PER_MONTH, MONTHLY_TOTAL } from './data/traffic-model.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', '..', 'airports', 'lhbp');

const r1 = v => Math.round(v * 10) / 10;
const rank = monthly => (monthly >= 60 ? 1 : monthly >= 30 ? 2 : monthly >= 15 ? 3 : monthly >= 8 ? 4 : 5);

// ---- operators from the route table ----
const ops = new Map(); // key -> { airline, routes: Map<iata, monthly> }
for (const [iata, city, monthly, shares] of ROUTES) {
  for (const [key, share] of Object.entries(shares)) {
    if (!ops.has(key)) ops.set(key, { key, airline: AIRLINES[key], routes: new Map() });
    ops.get(key).routes.set(iata, { city, monthly: monthly * share, shared: Object.keys(shares).length > 1 });
  }
}
const operators = [];
for (const o of ops.values()) {
  const a = o.airline;
  const monthly = [...o.routes.values()].reduce((s, r) => s + r.monthly, 0);
  const weight = r1(Math.max(monthly / DAYS_PER_MONTH, 0.1));
  const routes = [...o.routes.entries()].sort((x, y) => y[1].monthly - x[1].monthly).map(([iata, r]) => ({ iata, ...r, rank: rank(r.monthly) }));
  operators.push({
    kind: 'passenger',
    key: o.key,
    name: a.name,
    prefix: a.prefix,
    spoken: a.spoken,
    pattern: a.pattern,
    zones: a.zones,
    fleet: a.fleet,
    note: a.note || '',
    weight,
    routes
  });
}
for (const e of EXTRA) {
  operators.push({
    kind: e.kind,
    key: e.prefix,
    name: e.name,
    prefix: e.prefix,
    spoken: e.spoken,
    pattern: e.pattern,
    zones: e.zones,
    fleet: e.fleet,
    note: (e.note ? e.note + '; ' : '') + 'estimate',
    weight: e.weight,
    routes: e.routes.map(s => {
      const [iata, rk] = s.split(' ');
      return { iata, city: '', monthly: 0, rank: Number(rk) };
    })
  });
}
operators.sort((x, y) => y.weight - x.weight);
const max = w => (w >= 12 ? 3 : w >= 3 ? 2 : 1);

const paxDay = operators.filter(o => o.kind === 'passenger').reduce((s, o) => s + o.weight, 0);
const extraDay = operators.filter(o => o.kind !== 'passenger').reduce((s, o) => s + o.weight, 0);
console.log(`operators ${operators.length}, passenger departures a day ${r1(paxDay)} (${MONTHLY_TOTAL}/${DAYS_PER_MONTH} = ${r1(MONTHLY_TOTAL / DAYS_PER_MONTH)}), cargo+business ${r1(extraDay)}`);

// ---- the atfc ----
const atfc = {
  format: 'atfc',
  version: 1,
  icao: 'LHBP',
  blockedCountries: ['RU', 'BY'],
  _notes: [
    'LHBP traffic, cross-section of the winter 2026/27 timetable. Departures per month and routes: flightconnections.com, December 2026 (5,123 departures a month). Airline split on shared routes, fleet mixes, cargo and business jets are estimates. weight = departures a day.'
  ],
  operators: operators.map(o => {
    const op = {
      name: o.name,
      shortName: o.name,
      spokenCallsign: o.spoken,
      csPrefix: o.prefix,
      callsign: { pattern: o.pattern },
      routes: o.routes.map(r => `${r.iata} ${r.rank}`),
      weight: o.weight,
      zones: o.zones,
      fleet: o.fleet.map(([type, weight]) => ({ type, weight })),
      max: max(o.weight)
    };
    if (o.kind === 'business') {
      // private aircraft: no routes, the stands of traffic type Private (as the LSZH file does)
      delete op.routes;
      op.stands = ['Private'];
    }
    return op;
  })
};
if (process.argv.includes('--write')) {
  writeFileSync(join(OUT, 'lhbp.atfc'), JSON.stringify(atfc));
  console.log(`lhbp.atfc written: ${atfc.operators.length} operators`);
}

// ---- the review table ----
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const sumFleet = f => f.reduce((s, [, w]) => s + w, 0);
const fleetText = f => f.map(([t, w]) => `${esc(t)} ${Math.round((w / sumFleet(f)) * 100)}%`).join('<br>');
const KIND = { passenger: 'utas', cargo: 'teher', business: 'üzleti' };
const share = w => ((w / (paxDay + extraDay)) * 100).toFixed(1);

const opRows = operators
  .map(
    o => `<tr><td>${esc(o.name)}</td><td>${o.prefix}</td><td>${KIND[o.kind]}</td><td class=n>${o.weight.toFixed(1)}</td><td class=n>${share(o.weight)}%</td><td class=n>${o.routes.length || '–'}</td><td>${fleetText(o.fleet)}</td><td>${o.zones.join(', ')}</td><td class=n>${max(o.weight)}</td><td>${esc(o.note)}</td></tr>`
  )
  .join('\n');

const routeRows = ROUTES.map(([iata, city, monthly, shares]) => {
  const split = Object.entries(shares)
    .map(([k, s]) => `${esc(AIRLINES[k].name)}${Object.keys(shares).length > 1 ? ' ' + Math.round(s * 100) + '%' : ''}`)
    .join(', ');
  return `<tr><td>${iata}</td><td>${esc(city)}</td><td class=n>${monthly}</td><td class=n>${(monthly / DAYS_PER_MONTH).toFixed(1)}</td><td>${split}</td><td>${Object.keys(shares).length > 1 ? 'becslés' : 'egy társaság'}</td></tr>`;
}).join('\n');

const byType = new Map();
for (const o of operators) {
  const tot = sumFleet(o.fleet);
  for (const [t, w] of o.fleet) byType.set(t, (byType.get(t) || 0) + (o.weight * w) / tot);
}
const typeRows = [...byType.entries()]
  .sort((a, b) => b[1] - a[1])
  .map(([t, v]) => `<tr><td>${esc(t)}</td><td class=n>${v.toFixed(1)}</td><td class=n>${((v / (paxDay + extraDay)) * 100).toFixed(1)}%</td></tr>`)
  .join('\n');

const html = `<!DOCTYPE html>
<html lang="hu"><head><meta charset="utf-8"><title>LHBP tervezett forgalom</title>
<style>
body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#1a1a1a}
h1{font-size:22px}h2{margin-top:32px;font-size:17px}
table{border-collapse:collapse;margin:8px 0}
th,td{border:1px solid #ccc;padding:4px 8px;vertical-align:top;text-align:left}
th{background:#eee;position:sticky;top:0}td.n{text-align:right;white-space:nowrap}
tr:nth-child(even) td{background:#fafafa}
.k{max-width:900px}
</style></head><body>
<h1>LHBP – tervezett forgalom (2026/27 téli menetrend keresztmetszete)</h1>
<div class=k>
<p>Összes utasforgalmi indulás: <b>${MONTHLY_TOTAL} / hó ≈ ${(MONTHLY_TOTAL / DAYS_PER_MONTH).toFixed(0)} / nap</b> (flightconnections.com, 2026. december; az útvonalak havi számai pontosan ennyit adnak ki). Mellé jön becsülten ${r1(extraDay)} teher- és üzleti indulás naponta, így a játékban összesen kb. <b>${Math.round(paxDay + extraDay)} indulás / nap</b>.</p>
<p>A <b>weight</b> = indulás naponta; ebből számolja a játék, melyik társaság hányszor kerül sorra. A <b>max</b> = egyszerre hány gépe lehet a repülőtéren. Az útvonal-rang (1–5) a társaság adott járatának havi gyakorisága: 1 ≥ 60, 2 ≥ 30, 3 ≥ 15, 4 ≥ 8, 5 alatta.</p>
<p><b>Mi biztos és mi becslés:</b> az útvonalak listája és a havi indulásszám biztos. Ahol egy útvonalon több társaság repül, a köztük lévő felosztás <b>becslés</b> (a Wikipedia útvonallistái és a menetrendi hírek alapján). A flotta-összetétel, a teher- és az üzleti forgalom szintén becslés.</p>
</div>

<h2>1. Társaságok (${operators.length})</h2>
<table><tr><th>Társaság</th><th>Hívójel</th><th>Fajta</th><th>Indulás/nap</th><th>Arány</th><th>Útvonal</th><th>Flotta</th><th>Állóhely-zónák</th><th>max</th><th>Megjegyzés</th></tr>
${opRows}
</table>

<h2>2. Útvonalak (${ROUTES.length})</h2>
<table><tr><th>IATA</th><th>Város</th><th>Indulás/hó</th><th>Indulás/nap</th><th>Társaságok</th><th>Felosztás</th></tr>
${routeRows}
</table>

<h2>3. Típusok (indulás naponta, a flotta-arányokból)</h2>
<table><tr><th>Típus</th><th>Indulás/nap</th><th>Arány</th></tr>
${typeRows}
</table>
</body></html>`;
writeFileSync(join(HERE, 'traffic-plan.html'), html);
console.log('traffic-plan.html written');
