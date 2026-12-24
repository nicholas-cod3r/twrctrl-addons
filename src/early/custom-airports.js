// Custom airports: puts airports of our own into the game's Select Airport list.
//
// It is in src/early/, so it runs at document-start: the game asks for its list of airports once,
// while it starts, which is before the other add-ons are there. The game's own functions are not
// defined yet at this time, so the requests are changed one level below them, in window.fetch:
//   /api/airports/index.json   gets the custom airports added to its list
//   /api/airports/<id>/<file>  of a custom airport is answered from its data, and where there is
//                              none, with 404
//
// The data is not here: every airport is a userscript of its own (tools/airport-script.js), which
// leaves it in window.__twrAirportPacks[id]: { format, kind, version, listing, files }, where
// listing is the airport's listing.json and files maps a file name (<id>.anav, <id>.aprt,
// <id>.atfc, <id>.awxr) to its content. It is read only when the game asks, so which of the
// scripts runs first does not matter. With no airport installed, nothing is changed.
(() => {
  const API = '/api/airports/';
  const FORMAT = 1; // of the airport packs

  // only one copy may be at work (e.g. the released one and a dev build): a dev build takes over
  // from a release, whichever of the two starts first. The build replaces the token, as in
  // common.js.
  const KIND = '__BUILD__'.startsWith('__') ? 'dev' : '__BUILD__';
  const previous = window.__twrCustomAirports;
  if (previous) {
    if (KIND !== 'dev' || previous.kind === 'dev') return;
    previous.stop?.();
  }

  let stopped = false; // set by stop(), when another copy takes over

  // why an airport cannot be shown, or null if it can
  const problemOf = pack => {
    if (pack?.format !== FORMAT) return 'needs a newer add-on';
    const { listing, files } = pack;
    const complete = listing?.preview && files?.[listing.id + '.atfc'];
    return complete && files[listing.id + '.awxr'] ? null : 'incomplete data';
  };
  const packs = () => Object.entries(window.__twrAirportPacks || {});
  const usable = () => packs().filter(([, pack]) => !problemOf(pack));

  window.__twrCustomAirports = {
    kind: KIND,
    // for the Airports tab of the Addons window: the airports installed
    list: () =>
      packs().map(([id, pack]) => ({
        id,
        icao: pack?.listing?.icao || id.toUpperCase(),
        version: pack?.version,
        problem: problemOf(pack)
      })),
    // a copy that takes over: this one's fetch only passes the requests on from then on
    stop: () => {
      stopped = true;
    }
  };

  const originalFetch = window.fetch;
  if (typeof originalFetch !== 'function') return;

  const sameText = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

  // ---- the list: the index of the game, plus the custom airports ----
  const entryOf = ([id, { listing, files }]) => ({
    id,
    dir: id,
    icao: listing.icao,
    name: listing.name,
    lat: listing.lat,
    lon: listing.lon,
    preview: listing.preview,
    atfc: files[id + '.atfc'],
    weather: files[id + '.awxr']
  });

  const addToIndex = async response => {
    const installed = usable();
    if (!installed.length) return response;
    const data = await response.clone().json();
    const airports = data?.airports;
    if (!Array.isArray(airports)) return response;
    const unlisted = installed.filter(([id]) => !airports.some(a => sameText(a.id, id)));
    return new Response(
      JSON.stringify({ ...data, airports: [...airports, ...unlisted.map(entryOf)] }),
      { status: response.status, statusText: response.statusText, headers: response.headers }
    );
  };

  // ---- the files: the pack's own, or none ----
  const fileResponse = (id, pack, file) => {
    // the game looks for the layout under several names (airport.aprt, layout.aprt, field.aprt),
    // and for the climate under the ICAO code in either case
    const ext = /\.(aprt|awxr)$/i.exec(file)?.[1];
    const name = ext ? id + '.' + ext.toLowerCase() : file;
    if (!Object.hasOwn(pack.files, name)) return new Response('', { status: 404 });
    return new Response(JSON.stringify(pack.files[name]), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  // the requests for the custom airports, to look at in the console: window.__twrCustomAirportsLog
  const log = [];
  window.__twrCustomAirportsLog = log;

  window.fetch = async function (input, init) {
    if (stopped) return originalFetch.call(this, input, init);
    try {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin === location.origin && url.pathname.startsWith(API)) {
        const rest = url.pathname.slice(API.length);
        if (rest === 'index.json') {
          const response = await originalFetch.call(this, input, init);
          return response.ok ? await addToIndex(response) : response;
        }
        const found = usable().find(([id]) => rest.toLowerCase().startsWith(id + '/'));
        if (found) {
          const [id, pack] = found;
          const response = fileResponse(id, pack, rest.slice(id.length + 1));
          log.push({ path: url.pathname, cache: init?.cache, status: response.status });
          return response;
        }
      }
    } catch (e) {
      // a bug here must not stop the game: it gets its own answer
      console.warn('custom-airports:', e);
    }
    return originalFetch.call(this, input, init);
  };
})();
