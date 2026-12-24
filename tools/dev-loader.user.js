// ==UserScript==
// @name         TWRCTRL addons (dev loader)
// @namespace    https://github.com/nicholas-cod3r/twrctrl-addons
// @version      2
// @description  Runs the latest dev build from the local server (npm run dev) on every page load
// @match        https://twrctrl.com/*
// @match        https://www.twrctrl.com/*
// @inject-into  page
// @run-at       document-start
// @grant        none
// ==/UserScript==

// Install it once, from http://127.0.0.1:8766/dev-loader.user.js, instead of the dev build itself.
(() => {
  const BASE = 'http://127.0.0.1:8766/';
  // the add-ons, then the airports (tools/serve.mjs --airports says which)
  for (const file of ['bundle.dev.user.js', 'airports.dev.js']) {
    const url = BASE + file;
    try {
      // synchronous on purpose: it has to run before the game asks for its airports
      const request = new XMLHttpRequest();
      request.open('GET', url, false);
      request.send();
      if (request.status !== 200) throw new Error('HTTP ' + request.status);
      (0, eval)(request.responseText + '\n//# sourceURL=' + url);
    } catch (e) {
      console.warn('dev loader: ' + file + ' is not loaded, is the dev server running?', e);
    }
  }
})();
