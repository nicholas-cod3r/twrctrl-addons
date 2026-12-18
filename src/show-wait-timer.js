// Show a big runway wait timer
(() => {
  window.__waitTimerStop?.();

  const { draggable, migrateKey } = window.twrAddons;

  const POS = 'twrAddons:wait-timer:pos';
  migrateKey('wakeBoxPos', POS);   // saved by earlier versions

  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:2147483647;' +
    'padding:2px 6px;background:rgba(0,0,0,.3);color:#ffd400;border-radius:6px;' +
    'font:bold 36px/1.2 monospace;text-align:right;white-space:pre;' +
    'text-shadow:0 0 4px #000,0 0 2px #000;cursor:move;user-select:none;touch-action:none';
  // restore the saved position
  Object.assign(box.style, JSON.parse(localStorage.getItem(POS) || '{}'));
  box.textContent = '-:--';
  const inMenu = () => document.body.classList.contains('menu-open');
  box.style.display = inMenu() ? 'none' : '';
  document.body.appendChild(box);

  // drag with the mouse, anchored to the centre and bottom of the box
  draggable(box, box, (left, top, start) => {
    const half = box.offsetWidth / 2;
    const x = Math.max(half, Math.min(innerWidth - half, left + start.width / 2));
    const bottom = Math.max(0, Math.min(innerHeight - box.offsetHeight, innerHeight - top - start.height));
    const pos = { left: x + 'px', bottom: bottom + 'px' };
    localStorage.setItem(POS, JSON.stringify(pos));
    Object.assign(box.style, pos);
  });

  const origKeys = Object.keys;
  let timers = null;
  Object.keys = function (o) {
    const keys = origKeys(o);
    if (keys.length && keys.every(k => typeof o[k]?.remainS === 'number' && typeof o[k].tag === 'string')) {
      timers = o;
      Object.keys = origKeys;
    }
    return keys;
  };

  // The "ACTV ARR / DEP / MIX" state of the runways lives in a hidden Map
  const origGet = Map.prototype.get;
  let modes = null;
  Map.prototype.get = function (k) {
    const v = origGet.call(this, k);
    if (typeof k === 'string' && (v === 'ARR' || v === 'DEP' || v === 'MIXED')) modes = this;
    return v;
  };

  const mmss = s => {
    const n = Math.max(0, Math.ceil(s - 1e-9));
    return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
  };

  const line = (rwy, tag, time) => {
    const row = document.createElement('div');
    const label = document.createElement('span');
    label.style.cssText = 'font-size:16px;margin-right:8px';
    label.textContent = rwy + ' ' + tag;
    row.append(label, time);
    return row;
  };

  const id = setInterval(() => {
    box.style.display = inMenu() ? 'none' : '';
    // runways used only for arrivals are not shown
    const rwys = (timers ? origKeys(timers) : [])
      .filter(k => !modes || origGet.call(modes, k) !== 'ARR');
    if (!rwys.length) return box.replaceChildren('-:--');
    box.replaceChildren(...rwys.map(k => line(k, timers[k].tag, mmss(timers[k].remainS))));
  }, 200);

  window.__waitTimerStop = () => {
    clearInterval(id);
    Object.keys = origKeys;
    Map.prototype.get = origGet;
    box.remove();
  };
})();
