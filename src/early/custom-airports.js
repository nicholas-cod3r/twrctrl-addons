// Custom airports: puts airports of our own into the game's Select Airport list.
//
// It is in src/early/, so it runs at document-start: the game asks for its list of airports once,
// while it starts, which is before the other add-ons are there. The game's own functions are not
// defined yet at this time, so the requests are changed one level below them, in window.fetch:
//   /api/airports/index.json   gets the custom airports added to its list
//   /api/airports/<id>/<file>  of a custom airport is answered from our own files, and where
//                              there is none, from the files of its source airport (renamed)
// An airport whose listing.json cannot be read (the server is not there) is left out: without its
// own files it would only be the source airport under another name.
//
// Our own files are in <base>/<id>/: listing.json (name, position, preview card, and "own": the
// extensions of the files that are ours) and the files themselves (<id>.anav, <id>.aprt,
// <id>.atfc, <id>.awxr).
// <base> is the address in localStorage 'twrAddons:custom-airports:base' (for development, a local
// server), by default the GitHub Pages of the add-ons.
// An airport is only there if it is switched on (Addons window, Airports tab); the ids are in
// localStorage 'twrAddons:custom-airports:enabled'. With none, nothing is changed.
(() => {
  const ENABLED_KEY = 'twrAddons:custom-airports:enabled';
  const BASE_KEY = 'twrAddons:custom-airports:base';
  const DEFAULT_BASE = 'https://nicholas-cod3r.github.io/twrctrl-addons/airports/';
  const API = '/api/airports/';
  const SOURCE = { id: 'lszh', icao: 'LSZH' };
  // the airports, and what is used where their listing.json says nothing
  const CLONES = [
    {
      id: 'lhbp',
      icao: 'LHBP',
      name: 'Budapest Liszt Ferenc',
      lat: 47.4369,
      lon: 19.2611
    }
  ];
  // the files whose content names the airport (.awxr and the .atfc, .anav, .aenv, .aprt files)
  const DATA_FILE = /\.(anav|aenv|aprt|atfc|awxr)$/i;

  // only one copy may be at work (e.g. the released one and a dev build): a dev build takes over
  // from a release, whichever of the two starts first. The build replaces the token, as in
  // common.js.
  const KIND = '__BUILD__'.startsWith('__') ? 'dev' : '__BUILD__';
  const previous = window.__twrCustomAirports;
  if (previous) {
    if (KIND !== 'dev' || previous.kind === 'dev') return;
    previous.stop?.();
  }

  let base = DEFAULT_BASE;
  let enabled = [];
  try {
    base = localStorage.getItem(BASE_KEY) || DEFAULT_BASE;
    const saved = JSON.parse(localStorage.getItem(ENABLED_KEY));
    if (Array.isArray(saved)) enabled = CLONES.map(c => c.id).filter(id => saved.includes(id));
  } catch (e) {
    console.warn('custom-airports: storage', e);
  }
  base = base.replace(/\/?$/, '/');

  let stopped = false; // set by stop(), when another copy takes over

  // for the Airports tab of the Addons window: what there is, what was switched on when the page
  // loaded, and what of that got into the game's list or could not
  const info = {
    airports: CLONES.map(({ id, icao, name }) => ({ id, icao, name })),
    enabled,
    loaded: [],
    failed: [],
    kind: KIND,
    // a copy that takes over: this one's fetch only passes the requests on from then on
    stop: () => {
      stopped = true;
    }
  };
  window.__twrCustomAirports = info;
  const active = CLONES.filter(c => enabled.includes(c.id));
  const originalFetch = window.fetch;
  if (!active.length || typeof originalFetch !== 'function') return;

  const sameText = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

  // a request to a copy of this URL with another path; a Request object keeps its other parts
  const withPath = (input, url, path) => {
    const next = new URL(url);
    next.pathname = path;
    return input instanceof Request ? new Request(next, input) : next.href;
  };

  const jsonResponse = (response, data) =>
    new Response(JSON.stringify(data), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    });

  // ---- our own files (null if there is none) ----
  const ownCache = new Map();
  const ownText = (clone, file) => {
    const key = clone.id + '/' + file;
    if (!ownCache.has(key)) {
      ownCache.set(
        key,
        originalFetch
          .call(window, base + key, { cache: 'no-store' })
          .then(r => (r.ok ? r.text() : null))
          .catch(() => null)
      );
    }
    return ownCache.get(key);
  };
  const ownJson = async (clone, file) => {
    const text = await ownText(clone, file);
    try {
      return text ? JSON.parse(text) : null;
    } catch (e) {
      console.warn('custom-airports: ' + file + ' is not valid', e);
      return null;
    }
  };
  const isThere = async clone => Boolean(await ownJson(clone, 'listing.json'));
  const isOwn = async (clone, file) => {
    const ext = String(file).split('.').pop().toLowerCase();
    const listing = await ownJson(clone, 'listing.json');
    return Boolean(listing?.own?.includes(ext));
  };

  // ---- the list: the index of the game, plus the custom airports ----
  const entryOf = async (source, clone) => {
    const listing = (await ownJson(clone, 'listing.json')) || {};
    const own = (await ownJson(clone, clone.id + '.atfc')) && listing.own?.includes('atfc');
    const atfc = own ? await ownJson(clone, clone.id + '.atfc') : null;
    const awxr = listing.own?.includes('awxr') ? await ownJson(clone, clone.id + '.awxr') : null;
    const name = listing.name || clone.name;
    return {
      ...source,
      id: clone.id,
      dir: clone.id,
      icao: clone.icao,
      name,
      lat: listing.lat ?? clone.lat,
      lon: listing.lon ?? clone.lon,
      preview: listing.preview || (source.preview && { ...source.preview, icao: clone.icao, name }),
      atfc: atfc || (source.atfc && { ...source.atfc, icao: clone.icao }),
      weather: awxr || (source.weather && { ...source.weather, icao: clone.icao })
    };
  };

  const addToIndex = async (response, data) => {
    const airports = data?.airports;
    if (!Array.isArray(airports)) return response;
    const source = airports.find(a => sameText(a.id, SOURCE.id) || sameText(a.icao, SOURCE.icao));
    if (!source) return response;
    const unlisted = active.filter(c => !airports.some(a => sameText(a.id, c.id)));
    const there = await Promise.all(unlisted.map(isThere));
    const missing = unlisted.filter((c, i) => there[i]);
    info.loaded = missing.map(c => c.id);
    info.failed = unlisted.filter(c => !missing.includes(c)).map(c => c.id);
    if (info.failed.length) {
      console.warn('custom-airports: no files at ' + base + ', airports left out');
    }
    if (!missing.length) return response;
    const entries = await Promise.all(missing.map(c => entryOf(source, c)));
    return jsonResponse(response, { ...data, airports: [...airports, ...entries] });
  };

  // ---- the files: our own, or the source airport's file with the ICAO code changed ----
  const rename = (data, clone) => {
    if (!data || typeof data !== 'object') return data;
    if (data.icao) data.icao = clone.icao;
    if (data.name) data.name = clone.name;
    for (const part of [data.weather, data.terrain]) {
      if (part && typeof part === 'object' && part.icao) part.icao = clone.icao;
    }
    return data;
  };

  const cloneFile = async (input, init, url, clone, file) => {
    // the game asks every directory for a bundle of all its files first; the source airport's
    // bundle names the source's files, so there is none: the game then asks for the files
    if (/^bundle\.json$/i.test(file)) return new Response('', { status: 404 });
    if (!(await isThere(clone))) return new Response('', { status: 404 });
    // the game looks for the layout under several names (airport.aprt, layout.aprt, field.aprt),
    // and for the climate under the ICAO code in either case
    const ext = /\.(aprt|awxr)$/i.exec(file)?.[1];
    const own = ext ? clone.id + '.' + ext.toLowerCase() : file;
    if (await isOwn(clone, own)) {
      const text = await ownText(clone, own);
      if (text) {
        return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
      }
    }
    // the .aenv holds the source airport's weather and ground, and it goes before the .awxr
    const noAenv = /\.aenv$/i.test(file) && (await isOwn(clone, 'awxr'));
    if (noAenv) return new Response('', { status: 404 });
    const sourceFile = file.replace(new RegExp('^' + clone.icao, 'i'), SOURCE.icao.toLowerCase());
    const response = await originalFetch.call(
      window,
      withPath(input, url, API + SOURCE.id + '/' + sourceFile),
      init
    );
    if (!response.ok || !DATA_FILE.test(file)) return response;
    return jsonResponse(response, rename(await response.json(), clone));
  };

  // the requests for the custom airports, to look at in the console: window.__twrCustomAirportsLog
  const log = [];
  window.__twrCustomAirportsLog = log;
  const logged = async (url, init, answer) => {
    const entry = { path: url.pathname, cache: init?.cache };
    log.push(entry);
    try {
      const response = await answer();
      entry.status = response.status;
      return response;
    } catch (e) {
      entry.error = String(e);
      throw e;
    }
  };

  window.fetch = async function (input, init) {
    if (stopped) return originalFetch.call(this, input, init);
    try {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin === location.origin && url.pathname.startsWith(API)) {
        const rest = url.pathname.slice(API.length);
        if (rest === 'index.json') {
          const response = await originalFetch.call(this, input, init);
          if (!response.ok) return response;
          return await addToIndex(response, await response.clone().json());
        }
        const clone = active.find(c => rest.toLowerCase().startsWith(c.id + '/'));
        if (clone) {
          const file = rest.slice(clone.id.length + 1);
          return await logged(url, init, () => cloneFile(input, init, url, clone, file));
        }
      }
    } catch (e) {
      // a bug here must not stop the game: it gets its own answer
      console.warn('custom-airports:', e);
    }
    return originalFetch.call(this, input, init);
  };
})();
