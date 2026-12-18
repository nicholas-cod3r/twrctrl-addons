// Hotkey toggle, to speed/slow the game
(() => {
  window.__speedHotkeyStop?.();

  const onKey = e => {
    if (e.code !== 'F8' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;

    const btn = document.getElementById('wxRate');
    if (!btn) return;
    const target = btn.textContent === '>>>' ? '>' : '>>>';
    for (let i = 0; i < 3 && btn.textContent !== target; i++) btn.click();
  };
  window.addEventListener('keydown', onKey, true);

  window.__speedHotkeyStop = () => window.removeEventListener('keydown', onKey, true);
})();
