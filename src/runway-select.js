// Runway setup: a direction selector on the Select Airport screen, per airport
window.twrAddons.register('runway-select', 'Runway setup selector', () => {
  const { el, migrateKey, readJson, loadAirportFile, reportOnce, inMenu } = window.twrAddons;
  const { readStorage, saveStorage, saveJson, storageKeys } = window.twrAddons;

  const KEY = 'twrAddons:runway-select:dir:'; // + ICAO
  const LAST = 'twrAddons:runway-select:lastStart';
  const NO_WIND_LIMIT_KT = 999;
  const RESTORE_POLL_MS = 300;

  // settings saved by earlier versions
  for (const old of storageKeys().filter(k => k.startsWith('rwyDir:'))) {
    migrateKey(old, KEY + old.slice('rwyDir:'.length));
  }
  migrateKey('rwyLastStart', LAST);

  const getChoice = icao => readStorage(KEY + icao) || 'Auto';
  let active = true;

  const union = (...lists) => [...new Set(lists.flatMap(l => [].concat(l || [])))];

  // runway direction from the designators: 01L, 01R -> 01
  const heading = list =>
    [
      ...new Set(
        union(...list.flatMap(c => [c.arr, c.dep])).map(r => String(r).replace(/[LRC]$/, ''))
      )
    ].join('/');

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

  const stripAlt = config => ({
    ...config,
    depAlt: [],
    ...(config.variants && { variants: config.variants.map(v => ({ ...v, depAlt: [] })) })
  });
  const sameRunways = (a, b) =>
    ['arr', 'dep'].every(k => union(a[k]).sort().join() === union(b[k]).sort().join());

  // a config with an alternate departure runway gets two buttons: without it, and as filed
  const split = (option, siblings) => {
    const config = option.list[0];
    if (!config.depAlt?.length) return [option];
    const kind = union(config.dep, config.depAlt).length > 2 ? 'TRIPLE' : 'DUAL';
    const filed = { ...option, label: option.label + ' · ' + kind + ' DEP' };
    const single = union(config.arr, config.dep).length === 1 ? ' · SINGLE' : '';
    const strict = {
      id: option.id + ':noalt',
      label: option.label + single,
      list: option.list.map(stripAlt)
    };
    // skip the strict button if the file already has a config with exactly these runways
    const duplicate = siblings.some(
      x => x !== option && !x.list[0].depAlt?.length && sameRunways(x.list[0], config)
    );
    return duplicate ? [filed] : [strict, filed];
  };

  // selectable options, all taken from the .anav file: each config, followed by its variants
  const options = configs =>
    [...new Set(configs.map(c => c.name))].flatMap(name => {
      // drop `when` so a time-of-day config (e.g. LSZH) can be picked at any time
      const list = configs.filter(c => c.name === name).map(({ when, ...c }) => c);
      const variants = list.flatMap(c => (c.variants || []).map(v => merge(c, v)));
      const all = [
        { id: name, label: name + ' ' + heading(list), list },
        ...variants.map(v => ({ id: v.name, label: v.name + ' ' + heading([v]), list: [v] }))
      ];
      return all.flatMap(option => split(option, all));
    });

  // where aircraft can arrive and depart; the main departure runway comes first
  const usage = config =>
    'ARR ' + union(config.arr).join(' ') + ' · DEP ' + union(config.dep, config.depAlt).join(' ');

  const originalFetch = window.airportFetch;
  const info = document.getElementById('startInfo');
  const actions = document.getElementById('startGo')?.parentElement;
  if (
    typeof originalFetch !== 'function' ||
    typeof window.listAirports !== 'function' ||
    !info ||
    !actions
  ) {
    console.warn('runway-select: unexpected game structure, selector not started');
    return;
  }

  // ---- wind that suits the chosen runway ----
  // The game rolls the wind direction from windRose ([{dir, w}]) of the airport's climate file
  // (.aenv with a weather part, or .awxr), one per month. With a runway chosen, only the
  // directions that give a headwind (within MAX_OFF degrees of the runway) are kept.
  const MAX_OFF = 60;
  const configsByIcao = new Map(); // ICAO -> configs, set when the .anav is read
  const angleDifference = (a, b) => {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  };

  // runway headings (degrees) of the chosen setup's arrival runways, or null for Auto
  const chosenHeadings = icao => {
    const configs = configsByIcao.get(icao);
    const picked = configs && options(configs).find(o => o.id === getChoice(icao));
    const headings =
      picked &&
      union(picked.list[0].arr)
        .map(r => parseInt(r, 10) * 10)
        .filter(n => n > 0);
    return headings?.length ? headings : null;
  };

  const fitRose = (rose, headings) => {
    const kept = rose.filter(r => headings.some(h => angleDifference(+r.dir, h) <= MAX_OFF));
    return kept.length ? kept : headings.map(h => ({ dir: h, w: 1 }));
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
          const headings = active && chosenHeadings(icao);
          return headings ? fitRose(rose, headings) : rose;
        }
      });
    }
    return data;
  };

  // The game takes its runway configs from ops.configs in the .anav file.
  // It is replaced by a getter, so the choice applies even to data the game has cached.
  const patchAnav = data => {
    const ops = data?.format === 'anav' && data.ops;
    if (!ops || !Array.isArray(ops.configs)) return data;
    const configs = ops.configs;
    if (data.icao) configsByIcao.set(String(data.icao).toUpperCase(), configs);
    const limits = ops.windLimits;
    const list = options(configs);
    const forced = () => (active && list.find(o => o.id === getChoice(data.icao))?.list) || [];
    Object.defineProperty(ops, 'configs', {
      enumerable: true,
      get: () => (forced().length ? forced() : configs)
    });
    // otherwise a tailwind would make the game switch to another direction
    Object.defineProperty(ops, 'windLimits', {
      enumerable: true,
      get: () =>
        forced().length ? { tailKt: NO_WIND_LIMIT_KT, crossKt: NO_WIND_LIMIT_KT } : limits
    });
    return data;
  };

  const patchedFetch = async (dir, name) => {
    const response = await originalFetch(dir, name);
    const kind = String(name)
      .match(/\.(anav|aenv|awxr)$/i)?.[1]
      .toLowerCase();
    if (!kind || !response.ok) return response;
    const apply =
      kind === 'anav'
        ? patchAnav
        : data => patchWeather(data, String(data?.icao || name.slice(0, 4)).toUpperCase());
    // a stand-in for the Response with the parts the game uses (ok, status, text(), json())
    return {
      ok: response.ok,
      status: response.status,
      text: () => response.text(),
      json: async () => {
        const data = await response.json();
        try {
          return apply(data);
        } catch (e) {
          // a bug in the patch must not stop the game from loading the airport: it gets the
          // file as it is, only without the runway choice
          reportOnce('runway-select', e);
          return data;
        }
      }
    };
  };
  window.airportFetch = patchedFetch;

  // ---- configs of the selected airport ----
  const cache = new Map(); // ICAO -> Promise<configs>
  const loadConfigs = icao => {
    if (!cache.has(icao)) {
      cache.set(
        icao,
        (async () => {
          const response = await loadAirportFile(icao, 'anav', originalFetch);
          if (!response) return [];
          const configs = (await response.json()).ops?.configs || [];
          configsByIcao.set(icao, configs);
          return configs;
        })().catch(e => {
          cache.delete(icao);
          console.warn('runway-select: airport data could not be loaded', e);
          return [];
        })
      );
    }
    return cache.get(icao);
  };

  // ---- selector above the START button ----
  const box = document.createElement('div');
  box.style.cssText = `
    display:none;margin:6px 0;padding:8px 10px;border:1px solid rgba(255,255,255,.08);
    border-radius:4px;font-size:12px;font-weight:bold;letter-spacing:.08em`;
  actions.before(box);

  const render = (icao, configs) => {
    const choices = options(configs);
    box.style.display = choices.length ? '' : 'none';
    if (!choices.length) {
      box.replaceChildren();
      return;
    }

    const picked = choices.find(o => o.id === getChoice(icao));
    const row = el('div', 'display:flex;flex-wrap:wrap;align-items:center;gap:6px', '');
    row.append(el('span', 'width:100%', 'RUNWAY (' + icao + ')'));
    for (const choice of [{ id: 'Auto', label: 'Auto' }, ...choices]) {
      const selected = choice.id === (picked?.id || 'Auto');
      const button = el(
        'button',
        `
        cursor:pointer;padding:3px 8px;border-radius:3px;border:1px solid #4fd1a0;font:inherit;
        ${selected ? 'background:#4fd1a0;color:#000' : 'background:transparent;color:#4fd1a0'}`,
        choice.label.toUpperCase(),
        { type: 'button' }
      );
      button.onclick = () => {
        saveStorage(KEY + icao, choice.id);
        render(icao, configs);
      };
      row.append(button);
    }

    box.replaceChildren(
      row,
      el(
        'div',
        'margin-top:6px;font-weight:normal;opacity:.7',
        picked ? usage(picked.list[0]) : 'by wind and time of day'
      )
    );
  };

  let current = null;
  const update = async () => {
    // the airport info panel starts with "ICAO/IATA name"
    const icao = info.classList.contains('empty')
      ? null
      : info.textContent.trim().match(/^[A-Z]{4}/)?.[0] || null;
    if (icao === current) return;
    current = icao;
    box.style.display = 'none';
    if (!icao) return;
    const configs = await loadConfigs(icao);
    if (active && current === icao) render(icao, configs);
  };
  const runUpdate = () => update().catch(e => reportOnce('runway-select', e));
  const watcher = new MutationObserver(runUpdate);
  watcher.observe(info, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class']
  });
  runUpdate();

  // ---- remember the last started setup: airport and sliders ----
  // (the runway choice is already stored per airport)
  const SLIDERS = ['startTraf', 'startDur', 'startWx'];
  const startButtons = ['startGo', 'startSandbox']
    .map(id => document.getElementById(id))
    .filter(Boolean);

  const save = () => {
    const sliders = Object.fromEntries(SLIDERS.map(id => [id, document.getElementById(id)?.value]));
    saveJson(LAST, { icao: current, sliders });
  };
  startButtons.forEach(b => b.addEventListener('click', save, true));

  // restore once, as soon as the airport list is visible
  // (if the game is already running, there is nothing to restore: it gives up)
  const savedStart = readJson(LAST, null);
  const RESTORE_GIVE_UP_MS = 10000;
  const startedAt = Date.now();
  let seenMenu = false;
  let restoreTimer = null;
  const restore = () => {
    if (inMenu()) {
      seenMenu = true;
    } else if (seenMenu || Date.now() - startedAt > RESTORE_GIVE_UP_MS) {
      clearInterval(restoreTimer);
      return;
    }
    const items = [...document.querySelectorAll('#startAirports .start-ap')];
    if (!items.length || items[0].offsetParent === null) return;
    clearInterval(restoreTimer);
    for (const id of SLIDERS) {
      const input = document.getElementById(id);
      const value = savedStart.sliders?.[id];
      if (!input || value === undefined || value === null) continue;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    items.find(b => b.textContent.trim().startsWith(savedStart.icao))?.click();
  };
  if (savedStart) restoreTimer = setInterval(restore, RESTORE_POLL_MS);

  return () => {
    clearInterval(restoreTimer);
    startButtons.forEach(b => b.removeEventListener('click', save, true));
    active = false;
    watcher.disconnect();
    if (window.airportFetch === patchedFetch) window.airportFetch = originalFetch;
    box.remove();
  };
});
