// Options window: an ADDONS button on the title screen (and F9 any time) opens a list of the add-ons to switch on and off
window.twrAddons.register('options', 'Options', () => {
  const { el, inMenu, features, isEnabled, setEnabled, onChange, version } = window.twrAddons;

  const ACCENT = '#4fd1a1';

  // ---- ADDONS button, only on the title screen (the one with the SELECT AIRPORT button) ----
  const addonsBtn = el('button',
    'position:fixed;top:12px;left:12px;z-index:2147483647;height:30px;padding:0 12px;cursor:pointer;' +
    'display:none;align-items:center;justify-content:center;border-radius:8px;' +
    'background:rgba(0,0,0,.45);color:#cfd8d4;border:1px solid rgba(255,255,255,.25);' +
    'font:600 13px/1 sans-serif;letter-spacing:.08em');
  addonsBtn.type = 'button';
  addonsBtn.title = 'Addons (F9)';
  addonsBtn.textContent = 'ADDONS';
  addonsBtn.onmouseenter = () => { addonsBtn.style.color = ACCENT; addonsBtn.style.borderColor = ACCENT; };
  addonsBtn.onmouseleave = () => { addonsBtn.style.color = '#cfd8d4'; addonsBtn.style.borderColor = 'rgba(255,255,255,.25)'; };
  document.body.appendChild(addonsBtn);

  const onTitle = () => {
    const title = document.getElementById('startTitleView');
    return inMenu() && !!title && !title.hidden && getComputedStyle(title).display !== 'none';
  };
  const showButton = () => { addonsBtn.style.display = onTitle() ? 'flex' : 'none'; };
  showButton();
  const timer = setInterval(showButton, 200);

  // ---- the window ----
  const overlay = el('div',
    'position:fixed;inset:0;z-index:2147483647;display:none;align-items:center;justify-content:center;' +
    'background:rgba(0,0,0,.6)');
  const panel = el('div',
    'min-width:320px;max-width:min(440px,92vw);max-height:90vh;display:flex;flex-direction:column;' +
    'background:#0d1512;color:#dfe8e4;border:1px solid rgba(255,255,255,.2);border-radius:10px;' +
    'box-shadow:0 10px 40px rgba(0,0,0,.6);font:14px/1.4 sans-serif');
  const head = el('div',
    'display:flex;align-items:center;justify-content:space-between;padding:12px 16px;' +
    'border-bottom:1px solid rgba(255,255,255,.12);font-weight:bold;letter-spacing:.12em;text-transform:uppercase');
  head.append(el('span', '', 'Addons'));
  const close = el('button', 'background:none;border:0;color:inherit;font-size:20px;line-height:1;cursor:pointer', '\u00d7');
  close.type = 'button';
  close.title = 'Close (Esc)';
  head.append(close);
  const list = el('div', 'padding:8px 16px;overflow:auto');
  const foot = el('div',
    'padding:8px 16px;border-top:1px solid rgba(255,255,255,.12);font-size:12px;opacity:.55;text-align:center',
    'TWRCTRL addons v' + version);
  panel.append(head, list, foot);
  overlay.append(panel);
  document.body.appendChild(overlay);

  // the Options feature itself is not in the list
  const render = () => {
    list.replaceChildren(...features.filter(f => f.id !== 'options').map(f => {
      const row = el('label', 'display:flex;align-items:center;gap:10px;padding:6px 0;cursor:pointer;user-select:none');
      const box = el('input', 'width:16px;height:16px;margin:0;cursor:pointer;accent-color:' + ACCENT);
      box.type = 'checkbox';
      box.checked = isEnabled(f.id);
      box.onchange = () => setEnabled(f.id, box.checked);
      row.append(box, el('span', '', f.label));
      return row;
    }));
  };

  const isOpen = () => overlay.style.display !== 'none';
  const open = () => { render(); overlay.style.display = 'flex'; };
  const hide = () => { overlay.style.display = 'none'; };
  const toggle = () => (isOpen() ? hide() : open());

  addonsBtn.onclick = toggle;
  close.onclick = hide;
  overlay.onpointerdown = e => { if (e.target === overlay) hide(); };
  // a feature registered later (or removed) shows up in the open window too
  const unsubscribe = onChange(() => { if (isOpen()) render(); });

  const onKey = e => {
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
  window.addEventListener('keydown', onKey, true);

  return () => {
    clearInterval(timer);
    unsubscribe();
    window.removeEventListener('keydown', onKey, true);
    addonsBtn.remove();
    overlay.remove();
  };
});
