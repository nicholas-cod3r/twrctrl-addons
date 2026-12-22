// Options window: an ADDONS button on the title screen (and F9 any time) opens a window with two
// tabs: the add-ons (Features) and our own airports (Airports), each to switch on and off
window.twrAddons.register('options', 'Options', () => {
  const { el, inMenu, isShown, features, isEnabled, setEnabled, onChange, version } =
    window.twrAddons;
  const { Z_TOP, plainKey, readJson, saveJson, addStyle } = window.twrAddons;
  const AIRPORTS_KEY = 'twrAddons:custom-airports:enabled'; // read by src/early/custom-airports.js

  const ACCENT = '#4fd1a1';
  const BUTTON_COLOR = '#cfd8d4';
  const BUTTON_BORDER = 'rgba(255,255,255,.25)';
  const WARNING_COLOR = '#ffb454';
  const TITLE_CHECK_MS = 200;

  // ---- ADDONS button, only on the title screen (the one with the SELECT AIRPORT button) ----
  const addonsButton = el(
    'button',
    `
    position:fixed;top:12px;left:12px;z-index:${Z_TOP};height:30px;padding:0 12px;cursor:pointer;
    display:none;align-items:center;justify-content:center;border-radius:8px;
    background:rgba(0,0,0,.45);color:${BUTTON_COLOR};border:1px solid ${BUTTON_BORDER};
    font:600 13px/1 sans-serif;letter-spacing:.08em`,
    'ADDONS',
    { type: 'button', title: 'Addons (F9)' }
  );
  const setHover = hovered => {
    addonsButton.style.color = hovered ? ACCENT : BUTTON_COLOR;
    addonsButton.style.borderColor = hovered ? ACCENT : BUTTON_BORDER;
  };
  addonsButton.onmouseenter = () => setHover(true);
  addonsButton.onmouseleave = () => setHover(false);
  document.body.appendChild(addonsButton);

  const onTitle = () => inMenu() && isShown(document.getElementById('startTitleView'));
  const showButton = () => {
    addonsButton.style.display = onTitle() ? 'flex' : 'none';
  };
  showButton();
  const timer = setInterval(showButton, TITLE_CHECK_MS);

  // ---- the window ----
  const overlay = el(
    'div',
    `
    position:fixed;inset:0;z-index:${Z_TOP};display:none;justify-content:center;
    align-items:flex-start;
    background:rgba(0,0,0,.6)`
  );
  const panel = el(
    'div',
    `
    width:min(440px,92vw);margin-top:12vh;max-height:80vh;display:flex;flex-direction:column;
    background:#0d1512;color:#dfe8e4;border:1px solid rgba(255,255,255,.2);border-radius:10px;
    box-shadow:0 10px 40px rgba(0,0,0,.6);font:14px/1.4 sans-serif`
  );
  const header = el(
    'div',
    `
    display:flex;align-items:center;justify-content:space-between;padding:12px 16px;
    border-bottom:1px solid rgba(255,255,255,.12);
    font-weight:bold;letter-spacing:.12em;text-transform:uppercase`
  );
  header.append(el('span', '', 'Addons'));
  const closeButton = el(
    'button',
    `
    background:none;border:0;color:inherit;font-size:20px;line-height:1;cursor:pointer`,
    '\u00d7',
    { type: 'button', title: 'Close (Esc)' }
  );
  header.append(closeButton);
  const tabs = el('div', 'display:flex;gap:16px;padding:0 16px;border-bottom:1px solid #ffffff1f');
  const list = el('div', 'padding:8px 16px;overflow:auto');
  const footer = el(
    'div',
    `
    padding:8px 16px;border-top:1px solid rgba(255,255,255,.12);
    font-size:12px;opacity:.55;text-align:center`,
    'TWRCTRL addons v' + version
  );
  panel.append(header, tabs, list, footer);

  const actionButton = (label, color) =>
    el(
      'button',
      `padding:5px 14px;cursor:pointer;border-radius:6px;background:none;font:inherit;
      color:${color};border:1px solid ${color}`,
      label,
      { type: 'button' }
    );

  // ---- the warning before a reload, on top of the window ----
  const warning = el(
    'div',
    `position:absolute;inset:0;display:none;justify-content:center;align-items:center;
    background:rgba(0,0,0,.5)`
  );
  const warningBox = el(
    'div',
    `width:min(340px,88vw);padding:16px;border-radius:10px;background:#0d1512;color:#dfe8e4;
    border:1px solid ${WARNING_COLOR};box-shadow:0 10px 40px rgba(0,0,0,.6);
    font:14px/1.4 sans-serif`
  );
  const showWarning = shown => {
    warning.style.display = shown ? 'flex' : 'none';
  };
  const cancelButton = actionButton('Cancel', BUTTON_COLOR);
  cancelButton.onclick = () => showWarning(false);
  const okButton = actionButton('OK', WARNING_COLOR);
  okButton.onclick = () => location.reload();
  const warningButtons = el('div', 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px');
  warningButtons.append(cancelButton, okButton);
  warningBox.append(
    el('div', `font-weight:bold;margin-bottom:8px;color:${WARNING_COLOR}`, '\u26a0 Warning'),
    el('div', '', 'The page reloads to apply the change. A running game is lost.'),
    warningButtons
  );
  warning.append(warningBox);
  warning.onpointerdown = e => {
    if (e.target === warning) showWarning(false);
  };

  overlay.append(panel, warning);
  document.body.appendChild(overlay);

  // the switches are checkboxes drawn as a track with a knob, so the keyboard works as before
  const switchStyle = addStyle(`
    .twr-switch {
      appearance: none; position: relative; flex: none; width: 34px; height: 18px; margin: 0;
      border-radius: 9px; background: #ffffff33; cursor: pointer; transition: background .15s;
    }
    .twr-switch::before {
      content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px;
      border-radius: 50%; background: #fff; transition: transform .15s;
    }
    .twr-switch:checked { background: ${ACCENT}; }
    .twr-switch:checked::before { transform: translateX(16px); }
    .twr-switch:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 2px; }`);

  const checkRow = (label, checked, onToggle) => {
    const row = el(
      'label',
      'display:flex;align-items:center;gap:10px;padding:6px 0;cursor:pointer;user-select:none'
    );
    const checkbox = el('input', '', undefined, { type: 'checkbox', className: 'twr-switch' });
    checkbox.setAttribute('role', 'switch');
    checkbox.checked = checked;
    checkbox.onchange = () => onToggle(checkbox.checked);
    row.append(checkbox, el('span', '', label));
    return row;
  };

  // the Options feature itself is not in the list
  const featureRows = () =>
    features
      .filter(f => f.id !== 'options')
      .map(f => checkRow(f.label, isEnabled(f.id), on => setEnabled(f.id, on)));

  // ---- the airports: the game asks for its list once, so a change takes a reload ----
  const enabledAirports = () => {
    const saved = readJson(AIRPORTS_KEY, []);
    return Array.isArray(saved) ? saved : [];
  };
  const setAirport = (id, on) => {
    const others = enabledAirports().filter(other => other !== id);
    saveJson(AIRPORTS_KEY, on ? [...others, id] : others);
    render();
  };
  const airportRows = () => {
    const info = window.__twrCustomAirports;
    if (!info?.airports) return [el('div', 'padding:6px 0;opacity:.7', 'No airports available')];
    const on = enabledAirports();
    const rows = info.airports.map(a => {
      const row = checkRow(`${a.icao} \u2013 ${a.name}`, on.includes(a.id), checked =>
        setAirport(a.id, checked)
      );
      if (on.includes(a.id) && info.failed.includes(a.id)) {
        row.append(el('span', 'color:#ff8a80;font-size:12px', 'files not reachable'));
      }
      return row;
    });
    // Apply is always there, dimmed until what is ticked differs from what the page was loaded with
    const changed = info.airports.some(a => on.includes(a.id) !== info.enabled.includes(a.id));
    const apply = actionButton('Apply', ACCENT);
    apply.disabled = !changed;
    apply.style.opacity = changed ? '1' : '.35';
    apply.style.cursor = changed ? 'pointer' : 'default';
    apply.onclick = () => showWarning(true);
    const bar = el('div', 'display:flex;justify-content:flex-end;padding:10px 0 6px');
    bar.append(apply);
    return [...rows, bar];
  };

  const TABS = [
    { label: 'Features', rows: featureRows },
    { label: 'Airports', rows: airportRows }
  ];
  let current = TABS[0];
  function render() {
    tabs.replaceChildren(
      ...TABS.map(tab => {
        const active = tab === current;
        const button = el(
          'button',
          `padding:8px 0;cursor:pointer;background:none;border:0;font:inherit;
          border-bottom:2px solid ${active ? ACCENT : 'transparent'};
          color:${active ? ACCENT : 'inherit'}`,
          tab.label,
          { type: 'button' }
        );
        button.onclick = () => {
          current = tab;
          render();
        };
        return button;
      })
    );
    list.replaceChildren(...current.rows());
  }

  const isOpen = () => overlay.style.display !== 'none';
  const open = () => {
    render();
    overlay.style.display = 'flex';
  };
  const hide = () => {
    showWarning(false);
    overlay.style.display = 'none';
  };
  const toggle = () => (isOpen() ? hide() : open());

  addonsButton.onclick = toggle;
  closeButton.onclick = hide;
  overlay.onpointerdown = e => {
    if (e.target === overlay) hide();
  };
  // a feature registered later (or removed) shows up in the open window too
  const unsubscribe = onChange(() => {
    if (isOpen()) render();
  });

  const onKeyDown = e => {
    if (plainKey(e, 'Escape') && isOpen()) {
      e.preventDefault();
      e.stopPropagation();
      // Esc closes the warning first, then the window
      if (warning.style.display !== 'none') showWarning(false);
      else hide();
    } else if (plainKey(e, 'F9')) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggle();
    }
  };
  window.addEventListener('keydown', onKeyDown, true);

  return () => {
    clearInterval(timer);
    unsubscribe();
    window.removeEventListener('keydown', onKeyDown, true);
    addonsButton.remove();
    overlay.remove();
    switchStyle.remove();
  };
});
