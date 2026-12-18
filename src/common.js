// Shared helpers of the other scripts, has to run before them
(() => {
  const isAircraft = a => a && typeof a === 'object' && typeof a.cs === 'string' &&
    typeof a.hdg === 'number' && 'pts' in a && 'cum' in a;

  // arrival / departure: the rows of the SCHEDULE window tell us
  const flows = new Map();      // callsign -> 'arr' | 'dep'
  const readFlows = () => {
    for (const r of document.querySelectorAll('.sched-row[data-cs][data-flow]')) {
      flows.set(r.dataset.cs, r.dataset.flow.toLowerCase());
    }
  };

  const el = (tag, css, text) => {
    const node = document.createElement(tag);
    node.style.cssText = css;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // drags a box by its handle; a press without movement counts as a click.
  // onMove gets the new top left corner of the box and its rectangle from the start of the drag
  const draggable = (handle, box, onMove, onClick) => {
    let drag = null;
    handle.style.touchAction = 'none';
    handle.onpointerdown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = box.getBoundingClientRect();
      drag = { rect, dx: e.clientX - rect.left, dy: e.clientY - rect.top, sx: e.clientX, sy: e.clientY, moved: false };
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove = e => {
      if (!drag || !handle.hasPointerCapture(e.pointerId)) return;
      e.stopPropagation();
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4) drag.moved = true;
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
  // departure separation uses; a turbofan without a cruise speed counts as the fastest group there too)
  const speedCategory = t => t.engine === 'Turbofan'
    ? (t.vCrz > 0 && t.vCrz < 200 ? '2' : '3')
    : (t.vCrz >= 250 ? '2' : t.vCrz >= 195 ? '1' : '0');

  // the game's own screens: the start menu, and the debrief at the end of a session. The add-ons that
  // float over the game are hidden there, and come back when the next session starts.
  const inMenu = () => document.body.classList.contains('menu-open');
  const inDebrief = () => {
    const d = document.getElementById('debrief');
    return !!d && !d.hidden && getComputedStyle(d).display !== 'none';
  };

  window.twrAddons = { isAircraft, flows, readFlows, el, draggable, migrateKey, speedCategory, inMenu, inDebrief };
})();
