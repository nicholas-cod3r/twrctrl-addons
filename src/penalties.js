// Penalties sidebar
window.twrAddons.register('penalties', 'Penalties sidebar', () => {
  const { el, draggable, flows, readFlows, inMenu } = window.twrAddons;

  const Z_TOP = 2147483647;
  const VISIBLE = 5; // how many rows are visible, the rest can be scrolled
  const KEEP = 200; // how many rows we keep
  const PANEL_WIDTH_PX = 390;
  const TAB_HEIGHT_PX = 83; // the closed tab
  const SLIDE_MS = 120;
  const POLL_MS = 1000;
  const DOCK_GAP_PX = 8;
  const FLOW_COLORS = { ARR: '#1d5f99', DEP: '#8a5a00' }; // the tag of a row
  const OTHER_FLOW_COLOR = '#555'; // e.g. ARR/DEP

  // a single sidebar: only the narrow tab when closed, tab and content when open
  const box = el(
    'div',
    `
    position:fixed;z-index:${Z_TOP};display:flex;align-items:stretch;
    font:12px/1.4 monospace;color:#cfe;background:rgba(10,15,14,.94);border:1px solid #3a6;
    border-radius:6px;overflow:hidden`
  );
  const tab = el(
    'div',
    `
    width:20px;display:flex;align-items:center;justify-content:flex-start;
    box-sizing:border-box;padding:12px 0;writing-mode:vertical-rl;color:#fff;cursor:pointer;
    user-select:none;touch-action:none;white-space:nowrap`
  );
  const panel = el('div', `width:${PANEL_WIDTH_PX}px;display:none;overflow:hidden`);
  // the list keeps its full width while the panel unfolds, so the text does not rewrap
  const list = el(
    'div',
    `
    width:${PANEL_WIDTH_PX}px;position:relative;overflow-y:auto;overscroll-behavior:contain`
  );
  const empty = el('div', 'padding:6px 8px;opacity:.6', 'No penalties yet.');
  list.append(empty);
  // the game disables text selection and grabs the mouse: keep both away from the list
  list.style.cssText += ';user-select:text;-webkit-user-select:text;cursor:text';
  for (const type of ['pointerdown', 'mousedown', 'selectstart', 'contextmenu', 'copy']) {
    list.addEventListener(type, e => e.stopPropagation());
  }
  panel.append(list);
  box.append(tab, panel);

  let unread = 0; // rows received since it was last opened
  let open = false;

  // sidebar position: which edge it sticks to, how far from it, and how high
  let pos = null;
  const clamp = (value, max) => Math.max(0, Math.min(max, value));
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
    tab.textContent = unread ? 'Penalties (' + unread + ')' : 'Penalties';
    tab.style.background = unread ? '#c22' : '#153';
  };

  // the list is exactly as tall as the first VISIBLE rows
  const fitList = () => {
    if (!open) return;
    const rows = list.children;
    list.style.maxHeight =
      rows.length > VISIBLE ? rows[VISIBLE].offsetTop - rows[0].offsetTop + 'px' : '';
  };

  const slide = direction =>
    panel.animate(
      [
        { width: '0px', height: TAB_HEIGHT_PX + 'px', opacity: 0 },
        { width: PANEL_WIDTH_PX + 'px', height: panel.offsetHeight + 'px', opacity: 1 }
      ],
      { duration: SLIDE_MS, easing: 'ease-out', direction }
    );

  let folding = null; // the running close animation
  const toggle = () => {
    open = !open;
    folding?.cancel();
    folding = null;
    if (open) {
      panel.style.display = '';
      unread = 0;
      fitList();
    }
    paintTab();
    place();
    if (open) {
      slide('normal'); // after place(), which needs the full height
    } else {
      folding = slide('reverse');
      folding.onfinish = () => {
        folding = null;
        panel.style.display = 'none';
        place();
      };
    }
  };

  // arrival / departure of a callsign
  const flowTag = (callsign, flow) => {
    if (!flow) readFlows();
    const tags = String(callsign || '')
      .split('/')
      .map(c => flow || flows.get(c))
      .filter(Boolean);
    return [...new Set(tags)].map(t => t.toUpperCase()).join('/');
  };

  const addRow = (text, color, callsign, flow) => {
    empty.remove();
    const row = el('div', 'padding:4px 8px;border-bottom:1px solid #264;word-break:break-word');
    const time = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    row.append(el('span', 'opacity:.7;margin-right:6px', time));
    const tag = flowTag(callsign, flow);
    if (tag) {
      const background = FLOW_COLORS[tag] ?? OTHER_FLOW_COLOR;
      row.append(
        el(
          'span',
          `
        padding:0 4px;margin-right:6px;border-radius:3px;color:#fff;background:${background}`,
          tag
        )
      );
    }
    const body = el('span', '', text);
    if (color) body.style.color = color;
    row.append(body);
    list.prepend(row);
    while (list.children.length > KEEP) list.lastChild.remove();
    if (!open) unread++;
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
    side: 'taxi conflict, side'
  };

  const scoreText = text => {
    let match = text.match(/^(\S+) taxi route: route x([\d.]+).*?-([\d.]+).*?ideal (\d+) m/);
    if (match) {
      const crossing = /rwy crossing/.test(text) ? ', unnecessary runway crossing' : '';
      const longerPercent = Math.round((match[2] - 1) * 100);
      return (
        match[1] +
        ': taxi route longer than needed, +' +
        longerPercent +
        '% (ideal ' +
        match[4] +
        ' m)' +
        crossing +
        ', −' +
        match[3]
      );
    }
    match = text.match(/^(\S+) idle\.(\w+): .*?(\d+) s/);
    if (match && IDLE[match[2]]) return match[1] + ': ' + IDLE[match[2]] + ', ' + match[3] + ' s';
    return text;
  };

  const inspect = item => {
    if (!item || typeof item !== 'object') return;

    // live entry: taxi route, waiting, runway change, wind
    if (item.kind === 'score' && typeof item.text === 'string') {
      const color = /taxi route/.test(item.text) ? '#fc6' : '';
      addRow(scoreText(item.text), color, item.cs || item.text.split(' ')[0]);
      console.log('penalties: ' + item.text);
      return;
    }

    // incident (e.g. separation, go-around, unanswered call)
    if (typeof item.kind === 'string' && 'owned' in item && 'why' in item) {
      if (!item.owned) return; // not your fault
      const text = [item.cs, item.title || item.kind, item.why].filter(Boolean).join(' · ');
      addRow(text, '#f77', item.cs);
      console.log('penalties: incident: ' + text);
      return;
    }

    // finished flight: delays and conflicts show up here
    if (typeof item.cs === 'string' && item.items && 'grade' in item) {
      for (const key in FLIGHT) {
        const value = item.items[key]?.v;
        if (value < -0.05) {
          addRow(
            item.cs + ': ' + FLIGHT[key] + ', −' + Math.abs(value).toFixed(1),
            '',
            item.cs,
            item.flow
          );
        }
      }
    }
  };

  const originalPush = Array.prototype.push;
  let active = true;
  function patchedPush(...items) {
    const result = originalPush.apply(this, items);
    if (active) {
      for (let i = 0; i < items.length; i++) {
        try {
          inspect(items[i]);
        } catch {
          // an item of any shape may be pushed: one that cannot be read is skipped
        }
      }
    }
    return result;
  }
  Array.prototype.push = patchedPush;

  // follows the bottom of the SCHEDULE window (which may still grow) until you drag it away
  let docked = true;
  let watched = null;
  let sizes = null;
  const dockUnderSchedule = () => {
    const schedule = document.getElementById('schedWrap');
    if (schedule && schedule !== watched && window.ResizeObserver) {
      watched = schedule;
      sizes.observe(schedule);
    }
    const rect = schedule?.getBoundingClientRect();
    if (!docked || !rect || !rect.height) return;
    pos = { side: 'right', x: 0, top: Math.ceil(rect.bottom) + DOCK_GAP_PX };
    place();
  };
  sizes = window.ResizeObserver ? new ResizeObserver(() => dockUnderSchedule()) : null;

  // ---- dragging by the tab ----
  draggable(
    tab,
    box,
    (x, y) => {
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
    },
    toggle
  );

  // clicking outside the sidebar closes it
  const closeOutside = e => {
    if (open && !box.contains(e.target)) toggle();
  };
  window.addEventListener('pointerdown', closeOutside, true);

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
      box.style.display = inMenu() ? 'none' : 'flex';
      dockUnderSchedule();
      readFlows();
    }, POLL_MS);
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
