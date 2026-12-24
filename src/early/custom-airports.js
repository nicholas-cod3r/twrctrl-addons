// Custom airports: puts airports of our own into the game's Select Airport list.
//
// It is in src/early/, so it runs at document-start: the game asks for its list of airports once,
// while it starts, which is before the other add-ons are there. The game's own functions are not
// defined yet at this time, so the requests are changed one level below them, in window.fetch:
//   /api/airports/index.json   gets the custom airports added to its list
//   /api/airports/<id>/<file>  of a custom airport is answered from our own files, and where
//                              there is none, with 404
// An airport whose listing.json, .atfc or .awxr cannot be read (the server is not there) is left
// out: there is nothing to show in its place.
//
// Our own files are in <base>/<id>/: listing.json (name, position, preview card, and "own": the
// extensions of the files that are ours) and the files themselves (<id>.anav, <id>.aprt,
// <id>.atfc, <id>.awxr).
// <base> follows the build: a release reads the GitHub Pages of the add-ons, a dev build the local
// server (npm run dev), so what is in airports/ on the disk is what gets tested.
// An airport is only there if it is switched on (Addons window, Airports tab); the ids are in
// localStorage 'twrAddons:custom-airports:enabled'. With none, nothing is changed.
(() => {
  const ENABLED_KEY = 'twrAddons:custom-airports:enabled';
  const RELEASE_BASE = 'https://nicholas-cod3r.github.io/twrctrl-addons/airports/';
  const DEV_BASE = 'http://127.0.0.1:8766/airports/';
  const API = '/api/airports/';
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

  // only one copy may be at work (e.g. the released one and a dev build): a dev build takes over
  // from a release, whichever of the two starts first. The build replaces the token, as in
  // common.js.
  const KIND = '__BUILD__'.startsWith('__') ? 'dev' : '__BUILD__';
  const previous = window.__twrCustomAirports;
  if (previous) {
    if (KIND !== 'dev' || previous.kind === 'dev') return;
    previous.stop?.();
  }

  const base = KIND === 'dev' ? DEV_BASE : RELEASE_BASE;
  let enabled = [];
  try {
    const saved = JSON.parse(localStorage.getItem(ENABLED_KEY));
    if (Array.isArray(saved)) enabled = CLONES.map(c => c.id).filter(id => saved.includes(id));
  } catch (e) {
    console.warn('custom-airports: storage', e);
  }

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
  const isOwn = async (clone, file) => {
    const ext = String(file).split('.').pop().toLowerCase();
    const listing = await ownJson(clone, 'listing.json');
    return Boolean(listing?.own?.includes(ext));
  };

  // ---- the list: the index of the game, plus the custom airports (null if a file is missing) ----
  const entryOf = async clone => {
    const listing = await ownJson(clone, 'listing.json');
    const atfc = await ownJson(clone, clone.id + '.atfc');
    const weather = await ownJson(clone, clone.id + '.awxr');
    if (!listing?.preview || !atfc || !weather) return null;
    return {
      id: clone.id,
      dir: clone.id,
      icao: clone.icao,
      name: listing.name || clone.name,
      lat: listing.lat ?? clone.lat,
      lon: listing.lon ?? clone.lon,
      preview: listing.preview,
      atfc,
      weather
    };
  };

  const addToIndex = async (response, data) => {
    const airports = data?.airports;
    if (!Array.isArray(airports)) return response;
    const unlisted = active.filter(c => !airports.some(a => sameText(a.id, c.id)));
    const entries = await Promise.all(unlisted.map(entryOf));
    info.loaded = unlisted.filter((c, i) => entries[i]).map(c => c.id);
    info.failed = unlisted.filter((c, i) => !entries[i]).map(c => c.id);
    if (info.failed.length) {
      console.warn('custom-airports: no files at ' + base + ', airports left out');
    }
    if (!info.loaded.length) return response;
    return jsonResponse(response, { ...data, airports: [...airports, ...entries.filter(Boolean)] });
  };

  // ---- the files: our own, or none ----
  const cloneFile = async (clone, file) => {
    // the game looks for the layout under several names (airport.aprt, layout.aprt, field.aprt),
    // and for the climate under the ICAO code in either case
    const ext = /\.(aprt|awxr)$/i.exec(file)?.[1];
    const own = ext ? clone.id + '.' + ext.toLowerCase() : file;
    const text = (await isOwn(clone, own)) ? await ownText(clone, own) : null;
    if (!text) return new Response('', { status: 404 });
    return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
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
          return await logged(url, init, () => cloneFile(clone, file));
        }
      }
    } catch (e) {
      // a bug here must not stop the game: it gets its own answer
      console.warn('custom-airports:', e);
    }
    return originalFetch.call(this, input, init);
  };
})();
