// Show aircraft speed category in strip
window.twrAddons.register('speed-cat', 'Speed category', () => {
  const category = window.twrAddons.speedCategory;

  const CAT = new Map();   // ICAO code -> category
  let active = true;

  const css = document.createElement('style');
  css.textContent = '.strip .ty[data-spd]::after{content:attr(data-spd);display:inline-block;' +
    'margin-left:4px;padding:0 4px;border-radius:3px;background:#ffd400;color:#000;font-weight:bold}';

  // we only write an attribute, the strip's structure is left alone
  const mark = () => {
    if (!CAT.size) return;
    for (const ty of document.querySelectorAll('.strip[data-cs] .ty')) {
      const cat = CAT.get(ty.textContent.trim()) ?? '?';
      if (ty.dataset.spd !== cat) ty.dataset.spd = cat;
    }
  };
  const watcher = new MutationObserver(mark);

  // waits until the game has loaded, then asks for its type list
  let timer = null;
  const start = async () => {
    if (!document.body || typeof window.loadAircraftLibrary !== 'function') {
      timer = setTimeout(start, 500);
      return;
    }
    try {
      for (const t of Object.values(await window.loadAircraftLibrary())) {
        for (const code of t.codes || []) CAT.set(code, category(t));
      }
    } catch (e) {
      console.warn('show-speed-cat: the aircraft type list could not be loaded', e);
    }
    if (!active) return;
    if (!CAT.size) {
      timer = setTimeout(start, 5000);
      return;
    }
    document.head.appendChild(css);
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    mark();
  };
  start();

  return () => {
    active = false;
    clearTimeout(timer);
    watcher.disconnect();
    css.remove();
    for (const ty of document.querySelectorAll('.ty[data-spd]')) delete ty.dataset.spd;
  };
});
