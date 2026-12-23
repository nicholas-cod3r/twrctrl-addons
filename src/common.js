// Shared helpers of the other scripts, has to run before them.
// The build starts the scripts of src/ once the page is loaded (only src/early/ runs before), so
// document.body and the game's own page exist.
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

  let dead = false; // set when a newer copy takes over (shutdown), loops of this copy end then

  // ---- errors ----
  // What an add-on does on its own (a timer, an observer, a hook) must not break the game, so its
  // errors are caught. They are not swallowed: each different message is written to the console
  // once, so a bug shows up without flooding it (a frame callback runs 60 times a second).
  const reported = new Set();
  const reportOnce = (label, error) => {
    const key = label + ': ' + (error?.message ?? error);
    if (reported.has(key)) return;
    reported.add(key);
    console.warn(label + ':', error);
  };

  // fn that reports what it throws instead of throwing it (at most two arguments are passed on)
  const guard = (label, fn) =>
    function (first, second) {
      try {
        return fn.call(this, first, second);
      } catch (e) {
        reportOnce(label, e);
        return undefined;
      }
    };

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
   * @param {object} [props]  properties of the element: className, title, type, ...
   */
  const el = (tag, css, text, props) => {
    const node = document.createElement(tag);
    node.style.cssText = css;
    if (text !== undefined) node.textContent = text;
    if (props) Object.assign(node, props);
    return node;
  };

  const Z_TOP = 2147483647; // above everything of the game

  // the strips of the game's windows (they have the callsign in data-cs)
  const strips = () => [...document.querySelectorAll('.strip[data-cs]')];
  const commandLine = () => document.getElementById('cmd');

  // a key without modifiers; e.code is the physical key, e.g. 'F8'
  const plainKey = (e, code) =>
    e.code === code && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;

  // the yellow badge after the aircraft type on a strip (the speed category in data-spd)
  const speedBadgeCss = selector => `
    ${selector}::after {
      content: attr(data-spd);
      display: inline-block;
      margin-left: 4px;
      padding: 0 4px;
      border-radius: 3px;
      background: #ffd400;
      color: #000;
      font-weight: bold;
    }`;

  /**
   * Drags a box by its handle; a press without movement counts as a click.
   * onMove gets the new top left corner of the box and its rectangle from the start of the drag.
   * @param {HTMLElement} handle
   * @param {HTMLElement} box
   * @param {(left: number, top: number, startRect: DOMRect) => void} onMove
   * @param {() => void} [onClick]  a press without movement
   * @param {() => void} [onDrop]   the end of a drag that moved the box
   */
  const draggable = (handle, box, onMove, onClick, onDrop) => {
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
      if (drag?.moved) onDrop?.();
      else if (drag) onClick?.();
      drag = null;
    };
  };

  /**
   * Adds a stylesheet to the page. Remove the returned element to take it off again.
   * @param {string} css
   * @returns {HTMLStyleElement}
   */
  const addStyle = css => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    return style;
  };

  // is the element on the screen (not hidden by the hidden attribute or by display: none)?
  const isShown = element =>
    !!element && !element.hidden && getComputedStyle(element).display !== 'none';

  // ---- localStorage ----
  // The storage may be blocked (or full): then even reading it throws. Nothing here does, a
  // setting that cannot be read is as if it had not been saved, and one that cannot be saved
  // only lasts until the page is reloaded.
  const readStorage = key => {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      reportOnce('storage', e);
      return null;
    }
  };
  const saveStorage = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      reportOnce('storage', e);
    }
  };
  const removeStorage = key => {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      reportOnce('storage', e);
    }
  };
  const storageKeys = () => {
    try {
      return Object.keys(localStorage);
    } catch (e) {
      reportOnce('storage', e);
      return [];
    }
  };
  const saveJson = (key, value) => saveStorage(key, JSON.stringify(value));

  /**
   * A value saved as JSON in localStorage; the fallback if there is none or it cannot be read.
   * @param {string} key
   * @param {*} fallback
   */
  const readJson = (key, fallback) => {
    const text = readStorage(key);
    if (text === null) return fallback;
    try {
      return JSON.parse(text);
    } catch {
      return fallback; // saved by hand or by another version: as if there were nothing
    }
  };

  // a setting saved under an old key is moved to the new one
  const migrateKey = (from, to) => {
    const value = readStorage(from);
    if (value === null) return;
    if (readStorage(to) === null) saveStorage(to, value);
    removeStorage(from);
  };

  // ---- the game's data ----

  // speed category from the game's own type data: engine and cruise speed (the same as the game's
  // departure separation uses; a turbofan without a cruise speed counts as the fastest group
  // there too)
  const speedCategory = type => {
    if (type.engine === 'Turbofan') return type.vCrz > 0 && type.vCrz < 200 ? '2' : '3';
    if (type.vCrz >= 250) return '2';
    if (type.vCrz >= 195) return '1';
    return '0';
  };

  // the aircraft a strip belongs to: a strip's data-i is the index of its aircraft in the game's
  // list, undefined if that is not the strip's aircraft (the list is not the game's own, or it
  // has changed since)
  const aircraftOfStrip = (list, strip) => {
    const aircraft = list[+strip.dataset.i];
    return aircraft && String(aircraft.cs).toUpperCase() === strip.dataset.cs
      ? aircraft
      : undefined;
  };

  // ICAO code of the airport being played, from the page title ("EDDF - TWRCTRL"); nothing in the
  // menu (its title starts with the "TWRC" of the game's name)
  const findIcao = () => document.title.match(/^[A-Z]{4}\b/)?.[0];

  /**
   * Loads a file of the airport (e.g. ext 'anav' or 'aprt') the way the game does. The file name
   * is the ICAO code in lower or in upper case.
   * @param {string} icao
   * @param {string} ext
   * @param {Function} [fetchFile]  the game's airportFetch by default
   * @returns {Promise<Response|null>}  null if the airport or the file is not there
   */
  const loadAirportFile = async (icao, ext, fetchFile = window.airportFetch) => {
    const airport = (await window.listAirports()).find(a => String(a.icao).toUpperCase() === icao);
    if (!airport) return null;
    for (const name of [icao.toLowerCase(), icao]) {
      const response = await fetchFile(airport.dir, name + '.' + ext);
      if (response.ok) return response;
    }
    return null;
  };

  // the game's own screens: the start menu, and the debrief at the end of a session. The add-ons
  // that float over the game are hidden there, and come back when the next session starts.
  const inMenu = () => document.body.classList.contains('menu-open');
  const inDebrief = () => isShown(document.getElementById('debrief'));

  // ---- shared hooks ----
  // Several add-ons watch the game through Array.prototype.push, Array.prototype[Symbol.iterator]
  // and the canvas' rotate(). They used to wrap these one on top of the other, and each took its
  // wrapper off only while it was the outermost one: switched off in the wrong order, a wrapper
  // stayed on for good. Now there is one wrapper for all the subscribers of a function, put on
  // when the first one comes and taken off when the last one leaves.
  const createSharedPatch = (target, key, makeWrapper) => {
    const subscribers = new Set();
    const wasOwn = Object.prototype.hasOwnProperty.call(target, key);
    let original = null;
    let wrapper = null;
    return subscriber => {
      subscribers.add(subscriber);
      if (!wrapper) {
        original = target[key];
        wrapper = makeWrapper(original, subscribers);
        target[key] = wrapper;
      }
      return () => {
        subscribers.delete(subscriber);
        // if somebody else wrapped it after us, ours stays as a harmless pass-through
        if (subscribers.size || target[key] !== wrapper) return;
        if (wasOwn) target[key] = original;
        else delete target[key];
        wrapper = null;
      };
    };
  };

  // A subscriber must not break what the game is doing, so what it throws is reported (once), not
  // passed on. No spread of the arguments in here: that loops over an array, and so calls the
  // iterator hook again.
  const callAll = (subscribers, first, second) => {
    for (const subscriber of subscribers) {
      try {
        subscriber(first, second);
      } catch (e) {
        reportOnce('hook', e);
      }
    }
  };

  // hookPush(fn) calls fn(array, items) after each array.push(...items); returns the unsubscribe
  const hookPush = createSharedPatch(
    Array.prototype,
    'push',
    (original, subscribers) =>
      function (...items) {
        const result = original.apply(this, items);
        callAll(subscribers, this, items);
        return result;
      }
  );

  // hookIterator(fn) calls fn(array) before each loop over an array (for...of, spread, ...); the
  // subscribers must not loop over arrays themselves, that would call them again; returns the
  // unsubscribe
  const hookIterator = createSharedPatch(
    Array.prototype,
    Symbol.iterator,
    (original, subscribers) =>
      function () {
        callAll(subscribers, this);
        return original.call(this);
      }
  );

  // hookRotate(ctx, { before, after }) calls before(angle, ctx) and after(angle, ctx) around each
  // ctx.rotate(angle); returns the unsubscribe
  const rotatePatches = new WeakMap();
  const hookRotate = (ctx, handlers) => {
    if (!rotatePatches.has(ctx)) {
      rotatePatches.set(
        ctx,
        createSharedPatch(
          ctx,
          'rotate',
          (original, subscribers) =>
            function (angle) {
              for (const { before } of subscribers) before?.(angle, this);
              original.call(this, angle);
              for (const { after } of subscribers) after?.(angle, this);
            }
        )
      );
    }
    return rotatePatches.get(ctx)(handlers);
  };

  // ---- the game's aircraft ----
  // Collects the aircraft objects that the game pushes into its lists, calls onNew(aircraft) for
  // each new one. The objects are held weakly: the game makes many short-lived copies.
  //   live()   the aircraft that are still there (a new array)
  //   prune()  forgets the ones that are gone
  //   stop()   ends the collecting
  const trackAircraft = onNew => {
    const seen = new WeakSet();
    const refs = new Set();
    const stop = hookPush((list, items) => {
      if (!items.some(isAircraft)) return;
      for (const aircraft of list) {
        if (!isAircraft(aircraft) || seen.has(aircraft)) continue;
        seen.add(aircraft);
        refs.add(new WeakRef(aircraft));
        onNew?.(aircraft);
      }
    });
    const prune = () => {
      for (const ref of refs) if (!ref.deref()) refs.delete(ref);
    };
    // Arrays are filled with list[list.length] = x, not with push(): push is hooked (by this very
    // function too), and a list built here must not go through those hooks.
    const live = () => {
      const aircraft = [];
      for (const ref of refs) {
        const one = ref.deref();
        if (one) aircraft[aircraft.length] = one;
        else refs.delete(ref);
      }
      return aircraft;
    };
    return { live, prune, stop };
  };

  // Finds the lists of aircraft that the game loops over (its own list and copies of it) by
  // watching the array loops for a while:
  //   watch(), unwatch()  start and end the watching
  //   lists()             the lists found so far (a new array)
  //   reset()             forgets them, so a list found before can be found again
  const createListWatcher = () => {
    const candidates = new Set(); // weak references
    let seen = new WeakSet();
    // no for...of over an array in here: it would call this very function again
    const collect = list => {
      if (!seen.has(list) && list.length && isAircraft(list[0])) {
        seen.add(list);
        candidates.add(new WeakRef(list));
      }
    };
    let stopWatching = null;
    const watch = () => {
      stopWatching ??= hookIterator(collect);
    };
    const unwatch = () => {
      stopWatching?.();
      stopWatching = null;
    };
    const reset = () => {
      candidates.clear();
      seen = new WeakSet();
    };
    const lists = () => {
      const found = [];
      for (const ref of candidates) {
        const list = ref.deref();
        if (list) found[found.length] = list;
        else candidates.delete(ref);
      }
      return found;
    };
    return { watch, unwatch, reset, lists };
  };

  // The game's aircraft types, one Map for all the add-ons: the game's type name -> { icao, codes,
  // wake, spd }. Filled by loadAircraftTypes(), which tries again until the game has the list.
  const aircraftTypes = new Map();
  const TYPES_WAIT_MS = 500; // the game has not defined the loader yet
  const TYPES_RETRY_MS = 5000; // the loader failed or gave nothing
  let typesLoading = null;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const loadAircraftTypes = () => {
    typesLoading ??= (async () => {
      while (!dead) {
        if (typeof window.loadAircraftLibrary !== 'function') {
          await pause(TYPES_WAIT_MS);
          continue;
        }
        try {
          for (const [name, type] of Object.entries(await window.loadAircraftLibrary())) {
            aircraftTypes.set(name, {
              icao: type.icao || type.codes?.[0] || name,
              codes: type.codes || [],
              wake: type.wake || '',
              spd: speedCategory(type)
            });
          }
          if (aircraftTypes.size) break;
        } catch (e) {
          reportOnce('aircraft types', e);
        }
        await pause(TYPES_RETRY_MS);
      }
      return aircraftTypes;
    })();
    return typesLoading;
  };

  // ---- features ----
  // each add-on registers itself here, the Options window switches them on and off
  // The build replaces the token with the version of the bundle (the source files show 'dev')
  const VERSION = '__VERSION__'.startsWith('__') ? 'dev' : '__VERSION__';
  const OPTIONS = 'twrAddons:options'; // { "<feature id>": false, ... }, only the switched off ones

  const readOff = () => {
    const saved = readJson(OPTIONS, null);
    return saved && typeof saved === 'object' ? saved : {};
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
    saveJson(OPTIONS, off); // if that fails, the choice only lasts until the next reload
    if (feature) {
      if (on) startFeature(feature);
      else stopFeature(feature);
    }
    notify();
  };

  // a newer copy takes over: everything of this one is stopped
  const shutdown = () => {
    dead = true;
    listeners.clear();
    for (const feature of features.splice(0)) stopFeature(feature);
  };

  // The API the other scripts of the bundle use (window.twrAddons):
  //   isAircraft(x), speedCategory(type)  the game's aircraft objects and type data
  //   aircraftOfStrip(list, strip)        the aircraft of a strip in the game's list
  //   findIcao(), loadAirportFile(...)    the airport being played and its files
  //   flows, readFlows()                  callsign -> 'arr' | 'dep', from the SCHEDULE window
  //   el, addStyle, draggable, Z_TOP      small DOM helpers
  //   strips(), commandLine(), plainKey(e, code), speedBadgeCss(selector)   the game's page
  //   isShown(element)                    on the screen, not hidden
  //   readStorage, saveStorage, removeStorage, storageKeys, readJson, saveJson, migrateKey
  //                                       localStorage that does not throw if it is blocked
  //   reportOnce(label, error), guard(label, fn)   report an error (once), call that does not throw
  //   inMenu(), inDebrief()               the game's own screens
  //   hookPush, hookIterator, hookRotate  watch Array push / array loops / canvas rotate; the
  //                                       subscription returns the function that ends it
  //   trackAircraft(onNew), createListWatcher()   the game's aircraft and its lists of them
  //   aircraftTypes, loadAircraftTypes()  the game's type data, loaded once for all
  //   register(id, label, start)          add an add-on; start() returns the function that stops it
  //   features, isEnabled, setEnabled, onChange   what the Options window shows and switches
  //   version, kind, shutdown             this copy of the add-ons
  //   taxiPreview                         { cs, points, crossings }: the way autocomplete
  //                                       offers, taxi-route draws it. A crossing of a runway:
  //                                       { points, stop: { at, dir } | null (not held short) }
  const api = {
    isAircraft,
    aircraftOfStrip,
    findIcao,
    loadAirportFile,
    flows,
    readFlows,
    el,
    addStyle,
    draggable,
    Z_TOP,
    strips,
    commandLine,
    plainKey,
    speedBadgeCss,
    isShown,
    readStorage,
    saveStorage,
    removeStorage,
    storageKeys,
    readJson,
    saveJson,
    migrateKey,
    reportOnce,
    guard,
    speedCategory,
    inMenu,
    inDebrief,
    hookPush,
    hookIterator,
    hookRotate,
    trackAircraft,
    createListWatcher,
    aircraftTypes,
    loadAircraftTypes,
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
