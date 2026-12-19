// Penalties sidebar
window.twrAddons.register('penalties', 'Penalties sidebar', () => {
  const { el, draggable, flows, readFlows } = window.twrAddons;

  const VISIBLE = 5;   // how many rows are visible, the rest can be scrolled
  const KEEP = 200;    // how many rows we keep

  // a single sidebar: only the narrow tab when closed, tab and content when open
  const box = el('div', 'position:fixed;z-index:2147483647;display:flex;align-items:stretch;' +
    'font:12px/1.4 monospace;color:#cfe;background:rgba(10,15,14,.94);border:1px solid #3a6;' +
    'border-radius:6px;overflow:hidden');
  const tab = el('div', 'width:20px;display:flex;align-items:center;justify-content:flex-start;' +
    'box-sizing:border-box;padding:12px 0;writing-mode:vertical-rl;color:#fff;cursor:pointer;user-select:none;touch-action:none;white-space:nowrap');
  const panel = el('div', 'width:390px;display:none;overflow:hidden');
  // the list keeps its full width while the panel unfolds, so the text does not rewrap
  const list = el('div', 'width:390px;position:relative;overflow-y:auto;overscroll-behavior:contain');
  const empty = el('div', 'padding:6px 8px;opacity:.6', 'No penalties yet.');
  list.append(empty);
  // the game disables text selection and grabs the mouse: keep both away from the list
  list.style.cssText += ';user-select:text;-webkit-user-select:text;cursor:text';
  for (const type of ['pointerdown', 'mousedown', 'selectstart', 'contextmenu', 'copy']) {
    list.addEventListener(type, e => e.stopPropagation());
  }
  panel.append(list);
  box.append(tab, panel);

  let fresh = 0;   // rows received since it was last opened
  let open = false;

  // sidebar position: which edge it sticks to, how far from it, and how high
  let pos = null;
  const clamp = (v, max) => Math.max(0, Math.min(max, v));
  const place = () => {
    if (!pos) return;
    const right = pos.side === 'right';
    box.style.flexDirection = right ? 'row-reverse' : 'row';
    box.style.left = right ? 'auto' : pos.x + 'px';
    box.style.right = right ? pos.x + 'px' : 'auto';
    // must not hang off the bottom even when open
    box.style.top = clamp(pos.top, innerHeight - box.offsetHeight) + 'px';
  };

  const paintTab = () => {
    tab.textContent = fresh ? 'Penalties (' + fresh + ')' : 'Penalties';
    tab.style.background = fresh ? '#c22' : '#153';
  };

  // the list is exactly as tall as the first VISIBLE rows
  const fitList = () => {
    if (!open) return;
    const rows = list.children;
    list.style.maxHeight = rows.length > VISIBLE
      ? (rows[VISIBLE].offsetTop - rows[0].offsetTop) + 'px'
      : '';
  };

  let folding = null;   // the running close animation
  const toggle = () => {
    open = !open;
    folding?.cancel();
    folding = null;
    if (open) {
      panel.style.display = '';
      fresh = 0;
      fitList();
    }
    paintTab();
    place();
    if (open) {
      slide('normal');   // after place(), which needs the full height
    } else {
      folding = slide('reverse');
      folding.onfinish = () => {
        folding = null;
        panel.style.display = 'none';
        place();
      };
    }
  };

  const slide = direction => panel.animate(
    [{ width: '0px', height: '83px', opacity: 0 },   // 83px: the closed tab
     { width: '390px', height: panel.offsetHeight + 'px', opacity: 1 }],
    { duration: 120, easing: 'ease-out', direction });

  // arrival / departure of a callsign
  const flowTag = (cs, flow) => {
    if (!flow) readFlows();
    const tags = String(cs || '').split('/').map(c => flow || flows.get(c)).filter(Boolean);
    return [...new Set(tags)].map(t => t.toUpperCase()).join('/');
  };

  const add = (text, color, cs, flow) => {
    empty.remove();
    const row = el('div', 'padding:4px 8px;border-bottom:1px solid #264;word-break:break-word');
    row.append(el('span', 'opacity:.7;margin-right:6px', new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })));
    const tag = flowTag(cs, flow);
    if (tag) {
      const bg = tag === 'ARR' ? '#1d5f99' : tag === 'DEP' ? '#8a5a00' : '#555';
      row.append(el('span', 'padding:0 4px;margin-right:6px;border-radius:3px;color:#fff;background:' + bg, tag));
    }
    const body = el('span', '', text);
    if (color) body.style.color = color;
    row.append(body);
    list.prepend(row);
    while (list.children.length > KEEP) list.lastChild.remove();
    if (!open) fresh++;
    paintTab();
    fitList();
    place();
  };

  // ---- translating the game log entries ----
  const IDLE = {
    rwy: 'held short of runway for no reason',
    twy: 'held short of taxiway for no reason',
    gw: 'give way held over 5 min',
    stop: 'stopped for no reason',
    wait: 'waited for an instruction'
  };

  // only the items that do not show up in the live log
  const FLIGHT = {
    'dep.ob': 'late off-blocks',
    'dep.etd': 'late takeoff, taxi-out',
    'arr.eta': 'late touchdown',
    'arr.ob': 'late on-blocks, taxi-in',
    'side': 'taxi conflict, side'
  };

  const scoreText = text => {
    let m = text.match(/^(\S+) taxi route: route x([\d.]+).*?-([\d.]+).*?ideal (\d+) m/);
    if (m) {
      const xing = /rwy crossing/.test(text) ? ', unnecessary runway crossing' : '';
      return m[1] + ': taxi route longer than needed, +' + Math.round((m[2] - 1) * 100) + '% (ideal ' +
        m[4] + ' m)' + xing + ', −' + m[3];
    }
    m = text.match(/^(\S+) idle\.(\w+): .*?(\d+) s/);
    if (m && IDLE[m[2]]) return m[1] + ': ' + IDLE[m[2]] + ', ' + m[3] + ' s';
    return text;
  };

  const inspect = item => {
    if (!item || typeof item !== 'object') return;

    // live entry: taxi route, waiting, runway change, wind
    if (item.kind === 'score' && typeof item.text === 'string') {
      add(scoreText(item.text), /taxi route/.test(item.text) ? '#fc6' : '', item.cs || item.text.split(' ')[0]);
      console.log('show-score: ' + item.text);
      return;
    }

    // incident (e.g. separation, go-around, unanswered call)
    if (typeof item.kind === 'string' && 'owned' in item && 'why' in item) {
      if (!item.owned) return;   // not your fault
      const text = [item.cs, item.title || item.kind, item.why].filter(Boolean).join(' · ');
      add(text, '#f77', item.cs);
      console.log('show-score: incident: ' + text);
      return;
    }

    // finished flight: delays and conflicts show up here
    if (typeof item.cs === 'string' && item.items && 'grade' in item) {
      for (const key in FLIGHT) {
        const v = item.items[key]?.v;
        if (v < -0.05) add(item.cs + ': ' + FLIGHT[key] + ', −' + Math.abs(v).toFixed(1), '', item.cs, item.flow);
      }
    }
  };

  const originalPush = Array.prototype.push;
  let active = true;
  function patchedPush(...items) {
    const result = originalPush.apply(this, items);
    if (active) {
      for (let i = 0; i < items.length; i++) {
        try { inspect(items[i]); } catch (e) {}
      }
    }
    return result;
  }
  Array.prototype.push = patchedPush;

  // ---- dragging by the tab ----
  draggable(tab, box, (x, y) => {
    const width = box.offsetWidth;
    const left = clamp(x, innerWidth - width);
    const right = left + width / 2 > innerWidth / 2;
    pos = {
      side: right ? 'right' : 'left',
      x: right ? Math.max(0, innerWidth - left - width) : left,
      top: clamp(y, innerHeight - box.offsetHeight)
    };
    docked = false;
    place();
  }, toggle);

  // clicking outside the sidebar closes it
  const closeOutside = e => {
    if (open && !box.contains(e.target)) toggle();
  };
  window.addEventListener('pointerdown', closeOutside, true);

  // follows the bottom of the SCHEDULE window (which may still grow) until you drag it away
  let docked = true;
  let watched = null;
  const dockUnderSchedule = () => {
    const sched = document.getElementById('schedWrap');
    if (sched && sched !== watched && window.ResizeObserver) {
      watched = sched;
      sizes.observe(sched);
    }
    const r = sched?.getBoundingClientRect();
    if (!docked || !r || !r.height) return;
    pos = { side: 'right', x: 0, top: Math.ceil(r.bottom) + 8 };
    place();
  };
  const sizes = window.ResizeObserver ? new ResizeObserver(() => dockUnderSchedule()) : null;

  let timer = null;
  const mount = () => {
    paintTab();
    document.body.appendChild(box);
    // sticks to the right edge by default
    pos = { side: 'right', x: 0, top: Math.round(innerHeight * 0.45) };
    place();
    dockUnderSchedule();
    // hidden in the main menu; meanwhile we collect ARR / DEP data
    timer = setInterval(() => {
      box.style.display = document.body.classList.contains('menu-open') ? 'none' : 'flex';
      dockUnderSchedule();
      readFlows();
    }, 1000);
  };
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });

  return () => {
    active = false;
    sizes?.disconnect();
    window.removeEventListener('pointerdown', closeOutside, true);
    if (Array.prototype.push === patchedPush) Array.prototype.push = originalPush;
    clearInterval(timer);
    box.remove();
  };
});
