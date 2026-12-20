// Show aircraft speed category in strip
window.twrAddons.register('speed-cat', 'Speed category', () => {
  const { speedCategory } = window.twrAddons;

  const RETRY_LOADING_MS = 500;
  const RETRY_EMPTY_LIST_MS = 5000;

  const categoryByCode = new Map(); // ICAO code -> category
  let active = true;

  const css = document.createElement('style');
  css.textContent = `
    .strip .ty[data-spd]::after {
      content: attr(data-spd);
      display: inline-block;
      margin-left: 4px;
      padding: 0 4px;
      border-radius: 3px;
      background: #ffd400;
      color: #000;
      font-weight: bold;
    }`;

  // we only write an attribute, the strip's structure is left alone
  const mark = () => {
    if (!categoryByCode.size) return;
    for (const typeCell of document.querySelectorAll('.strip[data-cs] .ty')) {
      const category = categoryByCode.get(typeCell.textContent.trim()) ?? '?';
      if (typeCell.dataset.spd !== category) typeCell.dataset.spd = category;
    }
  };
  const watcher = new MutationObserver(mark);

  // waits until the game has loaded, then asks for its type list
  let timer = null;
  const start = async () => {
    if (!document.body || typeof window.loadAircraftLibrary !== 'function') {
      timer = setTimeout(start, RETRY_LOADING_MS);
      return;
    }
    try {
      for (const type of Object.values(await window.loadAircraftLibrary())) {
        for (const code of type.codes || []) categoryByCode.set(code, speedCategory(type));
      }
    } catch (e) {
      console.warn('speed-cat: the aircraft type list could not be loaded', e);
    }
    if (!active) return;
    if (!categoryByCode.size) {
      timer = setTimeout(start, RETRY_EMPTY_LIST_MS);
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
    for (const typeCell of document.querySelectorAll('.ty[data-spd]')) delete typeCell.dataset.spd;
  };
});
