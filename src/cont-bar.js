// Show a CONT bar in the strip once the arrival on the final has been taken over
window.twrAddons.register('cont-bar', 'CONT bar', () => {
  const { isAircraft } = window.twrAddons;

  const MARK_INTERVAL_MS = 200;

  // looks and moves like the game's own CLRD bar, in grey instead of green
  const css = document.createElement('style');
  css.textContent = `
    .strip[data-cont] { padding-right: 1.4em }
    .twr-cont {
      position: absolute;
      top: 0;
      bottom: 0;
      right: 0;
      width: 1.4em;
      overflow: hidden;
      pointer-events: none;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #8c8c8c;
      color: #111;
      animation: twr-cont .15s cubic-bezier(.2, .8, .2, 1);
    }
    .twr-cont::after {
      content: "CONT";
      writing-mode: vertical-rl;
      text-orientation: upright;
      letter-spacing: -.1em;
      white-space: nowrap;
      line-height: 1;
      font-weight: 600;
      font-size: clamp(var(--tmin), calc(8px * var(--ts) + var(--ta)), var(--tmax));
    }
    .strip.on .twr-cont::after {
      content: "CONTINUE";
      text-orientation: mixed;
      letter-spacing: .12em;
    }
    .strips-col.ovs-on .twr-cont { right: 5px }
    .strips-col.ovs-on .strip[data-cont] { padding-right: calc(1.4em + 5px) }
    @keyframes twr-cont { from { transform: translateX(100%) } }`;
  document.head.appendChild(css);

  // the game loops over its aircraft list all the time: to catch it we watch the loops
  // for a moment, but only while there is a strip whose aircraft we do not know
  const candidates = new Set(); // weak references
  const seen = new WeakSet();
  const proto = Array.prototype;
  const originalIterator = proto[Symbol.iterator];
  // no for...of over an array in here: it would call this very function again
  function watched() {
    if (!seen.has(this) && this.length && isAircraft(this[0])) {
      seen.add(this);
      candidates.add(new WeakRef(this));
    }
    return originalIterator.call(this);
  }
  const unwatch = () => {
    if (proto[Symbol.iterator] === watched) proto[Symbol.iterator] = originalIterator;
  };

  // a strip's data-i is the index of its aircraft in the game's list;
  // shorter lists can hold the same aircraft, the longest one is the game's own
  const findAircraft = strip => {
    let found;
    let size = 0;
    for (const ref of candidates) {
      const list = ref.deref();
      if (!list) {
        candidates.delete(ref);
        continue;
      }
      const aircraft = list[+strip.dataset.i];
      if (
        list.length > size &&
        aircraft &&
        String(aircraft.cs).toUpperCase() === strip.dataset.cs
      ) {
        found = aircraft;
        size = list.length;
      }
    }
    return found;
  };

  // ack is set on the pilot's call once we answered it, or gave the aircraft another command
  const takenOver = aircraft => {
    const phase = aircraft?.landing?.phase;
    return (phase === 'approach' || phase === 'dogleg') && !!aircraft.landing.ackCall?.ack;
  };

  const unmark = strip => {
    delete strip.dataset.cont;
    strip.querySelector('.twr-cont')?.remove();
  };

  // the strip's own parts are left alone, we only add a bar; CLRD takes its place
  const mark = () => {
    unwatch();
    let unknown = false;
    for (const strip of document.querySelectorAll('.strip[data-cs]')) {
      const aircraft = findAircraft(strip);
      if (!aircraft) unknown = true;
      if (strip.classList.contains('clr') || !takenOver(aircraft)) {
        unmark(strip);
      } else if (!strip.dataset.cont) {
        const bar = document.createElement('div');
        bar.className = 'twr-cont';
        strip.appendChild(bar);
        strip.dataset.cont = '1';
      }
    }
    if (unknown) proto[Symbol.iterator] = watched;
  };
  const timer = setInterval(mark, MARK_INTERVAL_MS);

  return () => {
    clearInterval(timer);
    unwatch();
    candidates.clear();
    css.remove();
    document.querySelectorAll('.strip[data-cont]').forEach(unmark);
  };
});
