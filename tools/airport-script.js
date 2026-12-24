// Template of the userscript of one airport (build.ps1 fills it in from airports/<id>/). It only
// leaves the data of the airport where the add-ons look for it (src/early/custom-airports.js), so
// the order of the two scripts does not matter.
(() => {
  const pack = {
    format: 1, // of this object: the add-ons leave out an airport with one they do not know
    kind: '__BUILD__',
    version: '__VERSION__',
    listing: __LISTING__,
    files: {
__FILES__
    }
  };
  window.__twrAirportPacks = window.__twrAirportPacks || {};
  // a dev build takes over from a release, whichever of the two starts first
  if (window.__twrAirportPacks['__ID__']?.kind === 'dev' && pack.kind !== 'dev') return;
  window.__twrAirportPacks['__ID__'] = pack;
})();
