// Runway direction selector on the Select Airport screen, per airport
window.twrAddons.register('runway-select', 'Runway direction selector', () => {
  const { el, migrateKey } = window.twrAddons;

  const KEY = 'twrAddons:runway-select:dir:';          // + ICAO
  const LAST = 'twrAddons:runway-select:lastStart';

  // settings saved by earlier versions
  for (const old of Object.keys(localStorage).filter(k => k.startsWith('rwyDir:'))) {
    migrateKey(old, KEY + old.slice('rwyDir:'.length));
  }
  migrateKey('rwyLastStart', LAST);

  const getChoice = icao => localStorage.getItem(KEY + icao) || 'Auto';
  let active = true;

  // runway direction from the designators: 01L, 01R -> 01
  const heading = list => [...new Set(list.flatMap(c => [].concat(c.arr || [], c.dep || []))
    .map(r => String(r).replace(/[LRC]$/, '')))].join('/');

  // a variant overrides its config the same way the game merges them
  const merge = (config, variant) => {
    const { when, variants, ...base } = config;
    const ownDep = variant.dep?.length || variant.depAlt?.length;
    return {
      ...base,
      name: config.name + ' ' + variant.name,
      arr: variant.arr?.length ? variant.arr : config.arr,
      dep: variant.dep?.length ? variant.dep : config.dep,
      depAlt: (ownDep ? variant.depAlt : config.depAlt) || []
    };
  };

  const stripAlt = c => ({
    ...c,
    depAlt: [],
    ...(c.variants && { variants: c.variants.map(v => ({ ...v, depAlt: [] })) })
  });
  const union = (...lists) => [...new Set(lists.flatMap(l => [].concat(l || [])))];
  const sameRunways = (a, b) => ['arr', 'dep'].every(k => union(a[k]).sort().join() === union(b[k]).sort().join());

  // a config with an alternate departure runway gets two buttons: without it, and as filed
  const split = (o, all) => {
    const c = o.list[0];
    if (!c.depAlt?.length) return [o];
    const filed = { ...o, label: o.label + ' · ' + (union(c.dep, c.depAlt).length > 2 ? 'TRIPLE' : 'DUAL') + ' DEP' };
    const strict = {
      id: o.id + ':noalt',
      label: o.label + (union(c.arr, c.dep).length === 1 ? ' · SINGLE' : ''),
      list: o.list.map(stripAlt)
    };
    // skip the strict button if the file already has a config with exactly these runways
    const duplicate = all.some(x => x !== o && !x.list[0].depAlt?.length && sameRunways(x.list[0], c));
    return duplicate ? [filed] : [strict, filed];
  };

  // selectable options, all taken from the .anav file: each config, followed by its variants
  const options = configs => [...new Set(configs.map(c => c.name))].flatMap(name => {
    // drop `when` so a time-of-day config (e.g. LSZH) can be picked at any time
    const list = configs.filter(c => c.name === name).map(({ when, ...c }) => c);
    const variants = list.flatMap(c => (c.variants || []).map(v => merge(c, v)));
    const all = [
      { id: name, label: name + ' ' + heading(list), list },
      ...variants.map(v => ({ id: v.name, label: v.name + ' ' + heading([v]), list: [v] }))
    ];
    return all.flatMap(o => split(o, all));
  });

  // where aircraft can arrive and depart; the main departure runway comes first
  const usage = c => 'ARR ' + union(c.arr).join(' ') + ' · DEP ' + union(c.dep, c.depAlt).join(' ');

  const origFetch = window.airportFetch;
  const info = document.getElementById('startInfo');
  const actions = document.getElementById('startGo')?.parentElement;
  if (typeof origFetch !== 'function' || typeof window.listAirports !== 'function' || !info || !actions) {
    console.warn('runway-select: unexpected game structure, selector not started');
    return;
  }

  // The game takes its runway configs from ops.configs in the .anav file.
  // It is replaced by a getter, so the choice applies even to data the game has cached.
  const patch = data => {
    const ops = data?.format === 'anav' && data.ops;
    if (!ops || !Array.isArray(ops.configs)) return data;
    const configs = ops.configs;
    if (data.icao) known.set(String(data.icao).toUpperCase(), configs);
    const limits = ops.windLimits;
    const list = options(configs);
    const forced = () => (active && list.find(o => o.id === getChoice(data.icao))?.list) || [];
    Object.defineProperty(ops, 'configs', {
      enumerable: true,
      get: () => forced().length ? forced() : configs
    });
    // otherwise a tailwind would make the game switch to another direction
    Object.defineProperty(ops, 'windLimits', {
      enumerable: true,
      get: () => forced().length ? { tailKt: 999, crossKt: 999 } : limits
    });
    return data;
  };

  // ---- wind that suits the chosen runway ----
  // The game rolls the wind direction from windRose ([{dir, w}]) of the airport's climate file
  // (.aenv with a weather part, or .awxr), one per month. With a runway chosen, only the directions that give
  // a headwind (within MAX_OFF degrees of the runway) are kept.
  const MAX_OFF = 60;
  const known = new Map();                                 // ICAO -> configs, set when the .anav is read
  const diff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  // runway headings (degrees) of the chosen setup's arrival runways, or null for Auto
  const chosenHeadings = icao => {
    const configs = known.get(icao);
    const picked = configs && options(configs).find(o => o.id === getChoice(icao));
    const nums = picked && union(picked.list[0].arr).map(r => parseInt(r, 10) * 10).filter(n => n > 0);
    return nums?.length ? nums : null;
  };

  const fitRose = (rose, heads) => {
    const kept = rose.filter(r => heads.some(h => diff(+r.dir, h) <= MAX_OFF));
    return kept.length ? kept : heads.map(h => ({ dir: h, w: 1 }));
  };

  const patchWeather = (data, icao) => {
    const weather = data?.format === 'aenv' ? data.weather : data;
    const months = weather?.format === 'awxr' && weather.months;
    if (!months || typeof months !== 'object') return data;
    for (const month of Object.values(months)) {
      const rose = month?.windRose;
      if (!Array.isArray(rose) || !rose.length) continue;
      Object.defineProperty(month, 'windRose', {
        enumerable: true,
        get: () => {
          const heads = active && chosenHeadings(icao);
          return heads ? fitRose(rose, heads) : rose;
        }
      });
    }
    return data;
  };

  const patchedFetch = async (dir, name) => {
    const res = await origFetch(dir, name);
    const kind = String(name).match(/\.(anav|aenv|awxr)$/i)?.[1].toLowerCase();
    if (!kind || !res.ok) return res;
    const apply = kind === 'anav' ? patch : data => patchWeather(data, String(data?.icao || name.slice(0, 4)).toUpperCase());
    return { ok: res.ok, status: res.status, text: () => res.text(), json: async () => apply(await res.json()) };
  };
  window.airportFetch = patchedFetch;

  // ---- configs of the selected airport ----
  const cache = new Map();        // ICAO -> Promise<configs>
  const loadConfigs = icao => {
    if (!cache.has(icao)) {
      cache.set(icao, (async () => {
        const airport = (await window.listAirports()).find(a => String(a.icao).toUpperCase() === icao);
        if (!airport) return [];
        for (const file of [icao + '.anav', icao.toLowerCase() + '.anav']) {
          const res = await origFetch(airport.dir, file);
          if (res.ok) {
            const configs = (await res.json()).ops?.configs || [];
            known.set(icao, configs);
            return configs;
          }
        }
        return [];
      })().catch(e => {
        cache.delete(icao);
        console.warn('runway-select: airport data could not be loaded', e);
        return [];
      }));
    }
    return cache.get(icao);
  };

  // ---- selector above the START button ----
  const box = document.createElement('div');
  box.style.cssText = 'display:none;margin:6px 0;padding:8px 10px;border:1px solid rgba(255,255,255,.08);' +
    'border-radius:4px;font-size:12px;font-weight:bold;letter-spacing:.08em';
  actions.before(box);

  const render = (icao, configs) => {
    const opts = options(configs);
    box.style.display = opts.length ? '' : 'none';
    if (!opts.length) return box.replaceChildren();

    const picked = opts.find(o => o.id === getChoice(icao));
    const row = el('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:6px', '');
    row.append(el('span', 'width:100%', 'RUNWAY (' + icao + ')'));
    for (const o of [{ id: 'Auto', label: 'Auto' }, ...opts]) {
      const on = o.id === (picked?.id || 'Auto');
      const b = el('button', 'cursor:pointer;padding:3px 8px;border-radius:3px;border:1px solid #4fd1a0;font:inherit;' +
        (on ? 'background:#4fd1a0;color:#000' : 'background:transparent;color:#4fd1a0'),
        o.label.toUpperCase());
      b.type = 'button';
      b.onclick = () => {
        localStorage.setItem(KEY + icao, o.id);
        render(icao, configs);
      };
      row.append(b);
    }

    box.replaceChildren(row, el('div', 'margin-top:6px;font-weight:normal;opacity:.7',
      picked ? usage(picked.list[0]) : 'by wind and time of day'));
  };

  let current = null;
  const update = async () => {
    // the airport info panel starts with "ICAO/IATA name"
    const icao = info.classList.contains('empty') ? null : info.textContent.trim().match(/^[A-Z]{4}/)?.[0] || null;
    if (icao === current) return;
    current = icao;
    box.style.display = 'none';
    if (!icao) return;
    const configs = await loadConfigs(icao);
    if (active && current === icao) render(icao, configs);
  };
  const watcher = new MutationObserver(update);
  watcher.observe(info, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  update();

  // ---- remember the last started setup: airport and sliders ----
  // (the runway choice is already stored per airport)
  const SLIDERS = ['startTraf', 'startDur', 'startWx'];
  const startButtons = ['startGo', 'startSandbox'].map(id => document.getElementById(id)).filter(Boolean);

  const save = () => {
    const sliders = Object.fromEntries(SLIDERS.map(id => [id, document.getElementById(id)?.value]));
    localStorage.setItem(LAST, JSON.stringify({ icao: current, sliders }));
  };
  startButtons.forEach(b => b.addEventListener('click', save, true));

  // restore once, as soon as the airport list is visible
  let last = null;
  try { last = JSON.parse(localStorage.getItem(LAST)); } catch (e) {}
  const restore = () => {
    const items = [...document.querySelectorAll('#startAirports .start-ap')];
    if (!items.length || items[0].offsetParent === null) return;
    clearInterval(restoreTimer);
    for (const id of SLIDERS) {
      const input = document.getElementById(id);
      if (!input || last.sliders?.[id] == null) continue;
      input.value = last.sliders[id];
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    items.find(b => b.textContent.trim().startsWith(last.icao))?.click();
  };
  const restoreTimer = last ? setInterval(restore, 300) : null;

  return () => {
    clearInterval(restoreTimer);
    startButtons.forEach(b => b.removeEventListener('click', save, true));
    active = false;
    watcher.disconnect();
    if (window.airportFetch === patchedFetch) window.airportFetch = origFetch;
    box.remove();
  };
});
