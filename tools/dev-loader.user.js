// ==UserScript==
// @name         TWRCTRL addons (dev loader)
// @namespace    https://github.com/nicholas-cod3r/twrctrl-addons
// @version      1
// @description  Runs the latest dev build from the local server (npm run dev) on every page load
// @match        https://twrctrl.com/*
// @match        https://www.twrctrl.com/*
// @inject-into  page
// @run-at       document-start
// @grant        none
// ==/UserScript==

// Install it once, from http://127.0.0.1:8766/dev-loader.user.js, instead of the dev build itself.
(() => {
  const URL = 'http://127.0.0.1:8766/bundle.dev.user.js';
  try {
    // synchronous on purpose: the bundle has to run before the game asks for its airports
    const request = new XMLHttpRequest();
    request.open('GET', URL, false);
    request.send();
    if (request.status !== 200) throw new Error('HTTP ' + request.status);
    (0, eval)(request.responseText + '\n//# sourceURL=' + URL);
  } catch (e) {
    console.warn('dev loader: the add-ons are not loaded, is the dev server running?', e);
  }
})();
