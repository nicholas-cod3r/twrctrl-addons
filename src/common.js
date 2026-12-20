// Shared helpers of the other scripts, has to run before them
(() => {
  // ---- only one copy of the add-ons may run ----
  // (e.g. the released one and a dev build in Violentmonkey)
  // The build replaces the token with 'dev' or 'release' (the source files count as dev). A dev
  // build takes over from whatever runs; a release gives way to a dev build, but replaces an older
  // release. When this copy gives way, the build does not run the other scripts of the bundle
  // (window.__twrAddonsYield).
  const KIND = '__BUILD__'.startsWith('__') ? 'dev' : '__BUILD__';
  const previous = window.twrAddons;
  const yielded = !!previous?.shutdown && KIND !== 'dev' && previous.kind === 'dev';
  window.__twrAddonsYield = yielded;
  if (yielded) return;
  previous?.shutdown?.();

  // The versions before the Options window had no such check: each script of them stopped its own
  // earlier copy through one of these. We stop them, now and a moment later (in case they start
  // after us).
  const LEGACY = [
    '__arrivalColorStop',
    '__taxiRouteStop',
    '__speedCatStop',
    '__showAckStop',
    '__waitTimerStop',
    '__lastDepStop',
    '__scoreStop',
    '__runwaySelectStop',
    '__clockSecondsStop',
    '__speedHotkeyStop'
  ];
  const LEGACY_RECHECK_MS = 1000;
  const DRAG_THRESHOLD_PX = 4;

  const stopLegacy = () => {
    let found = false;
    for (const name of LEGACY) {
      const stop = window[name];
      if (typeof stop !== 'function') continue;
      found = true;
      window[name] = undefined; // a stop must not run twice: it would take our hooks off too
      try {
        stop();
      } catch (e) {
        console.error(name + ':', e);
      }
    }
    return found;
  };
  stopLegacy();

  const isAircraft = a =>
    a &&
    typeof a === 'object' &&
    typeof a.cs === 'string' &&
    typeof a.hdg === 'number' &&
    'pts' in a &&
    'cum' in a;

  // arrival / departure: the rows of the SCHEDULE window tell us
  const flows = new Map(); // callsign -> 'arr' | 'dep'
  const readFlows = () => {
    for (const row of document.querySelectorAll('.sched-row[data-cs][data-flow]')) {
      flows.set(row.dataset.cs, row.dataset.flow.toLowerCase());
    }
  };

  /**
   * Creates an element.
   * @param {string} tag
   * @param {string} css   inline style (cssText)
   * @param {string} [text]
   */
  const el = (tag, css, text) => {
    const node = document.createElement(tag);
    node.style.cssText = css;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  /**
   * Drags a box by its handle; a press without movement counts as a click.
   * onMove gets the new top left corner of the box and its rectangle from the start of the drag.
   * @param {HTMLElement} handle
   * @param {HTMLElement} box
   * @param {(left: number, top: number, startRect: DOMRect) => void} onMove
   * @param {() => void} [onClick]
   */
  const draggable = (handle, box, onMove, onClick) => {
    let drag = null;
    handle.style.touchAction = 'none';
    handle.onpointerdown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = box.getBoundingClientRect();
      drag = {
        rect,
        dx: e.clientX - rect.left,
        dy: e.clientY - rect.top,
        sx: e.clientX,
        sy: e.clientY,
        moved: false
      };
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove = e => {
      if (!drag || !handle.hasPointerCapture(e.pointerId)) return;
      e.stopPropagation();
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > DRAG_THRESHOLD_PX) {
        drag.moved = true;
      }
      if (drag.moved) onMove(e.clientX - drag.dx, e.clientY - drag.dy, drag.rect);
    };
    handle.onpointerup = e => {
      e.stopPropagation();
      if (drag && !drag.moved) onClick?.();
      drag = null;
    };
  };

  // a setting saved under an old key is moved to the new one
  const migrateKey = (from, to) => {
    const value = localStorage.getItem(from);
    if (value === null) return;
    if (localStorage.getItem(to) === null) localStorage.setItem(to, value);
    localStorage.removeItem(from);
  };

  // speed category from the game's own type data: engine and cruise speed (the same as the game's
  // departure separation uses; a turbofan without a cruise speed counts as the fastest group
  // there too)
  const speedCategory = t =>
    t.engine === 'Turbofan'
      ? t.vCrz > 0 && t.vCrz < 200
        ? '2'
        : '3'
      : t.vCrz >= 250
        ? '2'
        : t.vCrz >= 195
          ? '1'
          : '0';

  // the game's own screens: the start menu, and the debrief at the end of a session. The add-ons
  // that float over the game are hidden there, and come back when the next session starts.
  const inMenu = () => document.body.classList.contains('menu-open');
  const inDebrief = () => {
    const debrief = document.getElementById('debrief');
    return !!debrief && !debrief.hidden && getComputedStyle(debrief).display !== 'none';
  };

  // ---- features ----
  // each add-on registers itself here, the Options window switches them on and off
  // The build replaces the token with the version of the bundle (the source files show 'dev')
  const VERSION = '__VERSION__'.startsWith('__') ? 'dev' : '__VERSION__';
  const OPTIONS = 'twrAddons:options'; // { "<feature id>": false, ... }, only the switched off ones

  const readOff = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(OPTIONS));
      return saved && typeof saved === 'object' ? saved : {};
    } catch {
      return {};
    }
  };
  const isEnabled = id => readOff()[id] !== false; // a feature without a saved choice is on

  const features = []; // { id, label, start, stop }
  const listeners = new Set();
  const onChange = fn => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  const notify = () =>
    listeners.forEach(fn => {
      try {
        fn();
      } catch (e) {
        console.error(e);
      }
    });

  const startFeature = feature => {
    if (feature.stop) return;
    try {
      feature.stop = feature.start() || (() => {});
    } catch (e) {
      console.error(feature.id + ':', e);
    }
  };
  const stopFeature = feature => {
    const stop = feature.stop;
    feature.stop = null;
    try {
      stop?.();
    } catch (e) {
      console.error(feature.id + ':', e);
    }
  };

  // start() runs the feature and returns the function that stops it again
  const register = (id, label, start) => {
    const old = features.findIndex(f => f.id === id);
    if (old >= 0) {
      stopFeature(features[old]);
      features.splice(old, 1);
    }
    const feature = { id, label, start, stop: null };
    features.push(feature);
    if (isEnabled(id)) startFeature(feature);
    notify();
  };

  const setEnabled = (id, on) => {
    const feature = features.find(f => f.id === id);
    const off = readOff();
    if (on) delete off[id];
    else off[id] = false;
    try {
      localStorage.setItem(OPTIONS, JSON.stringify(off));
    } catch {
      // storage may be full or blocked: the choice then only lasts until the next reload
    }
    if (feature) {
      if (on) startFeature(feature);
      else stopFeature(feature);
    }
    notify();
  };

  // a newer copy takes over: everything of this one is stopped
  let dead = false;
  const shutdown = () => {
    dead = true;
    listeners.clear();
    for (const feature of features.splice(0)) stopFeature(feature);
  };

  // The API the other scripts of the bundle use (window.twrAddons):
  //   isAircraft(x), speedCategory(type)  the game's aircraft objects and type data
  //   flows, readFlows()                  callsign -> 'arr' | 'dep', from the SCHEDULE window
  //   el, draggable, migrateKey           small DOM and storage helpers
  //   inMenu(), inDebrief()               the game's own screens
  //   register(id, label, start)          add an add-on; start() returns the function that stops it
  //   features, isEnabled, setEnabled, onChange   what the Options window shows and switches
  //   version, kind, shutdown             this copy of the add-ons
  const api = {
    isAircraft,
    flows,
    readFlows,
    el,
    draggable,
    migrateKey,
    speedCategory,
    inMenu,
    inDebrief,
    version: VERSION,
    kind: KIND,
    features,
    register,
    isEnabled,
    setEnabled,
    onChange,
    shutdown
  };
  window.twrAddons = api;

  // An old copy (from before this check) that started after us is stopped. It also took
  // window.twrAddons from us, and its stop took some of our hooks off (it cannot tell them from its
  // own): so we put the first back and start our own add-ons again.
  setTimeout(() => {
    if (dead || !stopLegacy()) return;
    window.twrAddons = api;
    for (const feature of features) {
      stopFeature(feature);
      if (isEnabled(feature.id)) startFeature(feature);
    }
    notify();
  }, LEGACY_RECHECK_MS);
})();
