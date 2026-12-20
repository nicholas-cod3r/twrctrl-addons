// Hotkey toggle, to speed/slow the game
window.twrAddons.register('speed-hotkey', 'Speed hotkey (F8)', () => {
  const { plainKey } = window.twrAddons;

  const onKey = e => {
    if (!plainKey(e, 'F8')) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;

    const btn = document.getElementById('wxRate');
    if (!btn) return;
    const target = btn.textContent === '>>>' ? '>' : '>>>';
    for (let i = 0; i < 3 && btn.textContent !== target; i++) btn.click();
  };
  window.addEventListener('keydown', onKey, true);

  return () => window.removeEventListener('keydown', onKey, true);
});
