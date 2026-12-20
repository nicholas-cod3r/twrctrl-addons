// Show aircraft speed category in strip
window.twrAddons.register('speed-cat', 'Speed category', () => {
  const { addStyle, guard, reportOnce, speedBadgeCss, loadAircraftTypes } = window.twrAddons;

  const categoryByCode = new Map(); // ICAO code -> category
  let active = true;

  const css = addStyle(speedBadgeCss('.strip .ty[data-spd]'));

  // we only write an attribute, the strip's structure is left alone
  const mark = () => {
    if (!categoryByCode.size) return;
    for (const typeCell of document.querySelectorAll('.strip[data-cs] .ty')) {
      const category = categoryByCode.get(typeCell.textContent.trim()) ?? '?';
      if (typeCell.dataset.spd !== category) typeCell.dataset.spd = category;
    }
  };
  const watcher = new MutationObserver(guard('speed-cat', mark));

  // waits until the game has its type list
  loadAircraftTypes()
    .then(types => {
      if (!active) return;
      for (const type of types.values()) {
        for (const code of type.codes) categoryByCode.set(code, type.spd);
      }
      watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
      mark();
    })
    .catch(e => reportOnce('speed-cat', e));

  return () => {
    active = false;
    watcher.disconnect();
    css.remove();
    for (const typeCell of document.querySelectorAll('.ty[data-spd]')) delete typeCell.dataset.spd;
  };
});
