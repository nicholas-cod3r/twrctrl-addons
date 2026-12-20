// Options window: an ADDONS button on the title screen (and F9 any time) opens a list of the
// add-ons to switch on and off
window.twrAddons.register('options', 'Options', () => {
  const { el, inMenu, features, isEnabled, setEnabled, onChange, version } = window.twrAddons;

  const Z_TOP = 2147483647;
  const ACCENT = '#4fd1a1';
  const BUTTON_COLOR = '#cfd8d4';
  const BUTTON_BORDER = 'rgba(255,255,255,.25)';
  const TITLE_CHECK_MS = 200;

  // ---- ADDONS button, only on the title screen (the one with the SELECT AIRPORT button) ----
  const addonsButton = el(
    'button',
    `
    position:fixed;top:12px;left:12px;z-index:${Z_TOP};height:30px;padding:0 12px;cursor:pointer;
    display:none;align-items:center;justify-content:center;border-radius:8px;
    background:rgba(0,0,0,.45);color:${BUTTON_COLOR};border:1px solid ${BUTTON_BORDER};
    font:600 13px/1 sans-serif;letter-spacing:.08em`
  );
  addonsButton.type = 'button';
  addonsButton.title = 'Addons (F9)';
  addonsButton.textContent = 'ADDONS';
  addonsButton.onmouseenter = () => {
    addonsButton.style.color = ACCENT;
    addonsButton.style.borderColor = ACCENT;
  };
  addonsButton.onmouseleave = () => {
    addonsButton.style.color = BUTTON_COLOR;
    addonsButton.style.borderColor = BUTTON_BORDER;
  };
  document.body.appendChild(addonsButton);

  const onTitle = () => {
    const title = document.getElementById('startTitleView');
    return inMenu() && !!title && !title.hidden && getComputedStyle(title).display !== 'none';
  };
  const showButton = () => {
    addonsButton.style.display = onTitle() ? 'flex' : 'none';
  };
  showButton();
  const timer = setInterval(showButton, TITLE_CHECK_MS);

  // ---- the window ----
  const overlay = el(
    'div',
    `
    position:fixed;inset:0;z-index:${Z_TOP};display:none;align-items:center;justify-content:center;
    background:rgba(0,0,0,.6)`
  );
  const panel = el(
    'div',
    `
    min-width:320px;max-width:min(440px,92vw);max-height:90vh;display:flex;flex-direction:column;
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
    '\u00d7'
  );
  closeButton.type = 'button';
  closeButton.title = 'Close (Esc)';
  header.append(closeButton);
  const list = el('div', 'padding:8px 16px;overflow:auto');
  const footer = el(
    'div',
    `
    padding:8px 16px;border-top:1px solid rgba(255,255,255,.12);
    font-size:12px;opacity:.55;text-align:center`,
    'TWRCTRL addons v' + version
  );
  panel.append(header, list, footer);
  overlay.append(panel);
  document.body.appendChild(overlay);

  // the Options feature itself is not in the list
  const render = () => {
    list.replaceChildren(
      ...features
        .filter(f => f.id !== 'options')
        .map(f => {
          const row = el(
            'label',
            `
        display:flex;align-items:center;gap:10px;padding:6px 0;cursor:pointer;user-select:none`
          );
          const checkbox = el(
            'input',
            `
        width:16px;height:16px;margin:0;cursor:pointer;accent-color:${ACCENT}`
          );
          checkbox.type = 'checkbox';
          checkbox.checked = isEnabled(f.id);
          checkbox.onchange = () => setEnabled(f.id, checkbox.checked);
          row.append(checkbox, el('span', '', f.label));
          return row;
        })
    );
  };

  const isOpen = () => overlay.style.display !== 'none';
  const open = () => {
    render();
    overlay.style.display = 'flex';
  };
  const hide = () => {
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
    if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.code === 'Escape' && isOpen()) {
      e.preventDefault();
      e.stopPropagation();
      hide();
    } else if (e.code === 'F9') {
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
  };
});
