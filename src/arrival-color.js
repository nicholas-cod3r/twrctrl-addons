// Paint arriving aircraft pink on the radar
window.twrAddons.register('arrival-color', 'Arrivals in pink', () => {
  const { isAircraft, flows, readFlows } = window.twrAddons;

  const COLOR = '#ff6ad5';      // arrival
  const MUTED = '#7d2f68';      // arrival that the game draws dimmed

  const canvas = document.getElementById('c');
  const ctx = canvas?.getContext('2d');
  if (!ctx) {
    console.warn('arrival-color: radar canvas not found');
    return;
  }

  // ---- arrival / departure ----
  const isArrival = ac => {
    const flow = flows.get(ac.cs) || ac.schedFlow;
    if (flow) return flow === 'arr';
    return !!(ac.landing || ac.arrivedFlight);
  };

  // ---- which aircraft is being drawn ----
  // The game calls rotate(aircraft.hdg + 90°), then sets fillStyle, so we watch reads of hdg.
  let last = null;
  // the game makes many short-lived copies of aircraft, so only weak references are kept
  const hooked = new WeakSet();
  const refs = new Set();
  const hook = ac => {
    if (hooked.has(ac) || !Object.getOwnPropertyDescriptor(ac, 'hdg')?.writable) return;
    let hdg = ac.hdg;
    Object.defineProperty(ac, 'hdg', {
      configurable: true,
      enumerable: true,
      get: () => { last = ac; return hdg; },
      set: v => { hdg = v; }
    });
    hooked.add(ac);
    refs.add(new WeakRef(ac));
  };
  const unhook = ac => {
    const value = ac.hdg;
    Object.defineProperty(ac, 'hdg', { configurable: true, enumerable: true, writable: true, value });
    hooked.delete(ac);
  };

  // aircraft are caught when the game pushes them into a list;
  // this also hooks the ones already in that list
  const originalPush = Array.prototype.push;
  let active = true;
  function patchedPush(...items) {
    const result = originalPush.apply(this, items);
    if (active) {
      try {
        if (items.some(isAircraft)) for (const a of this) if (isAircraft(a)) hook(a);
      } catch (e) {}
    }
    return result;
  }
  Array.prototype.push = patchedPush;

  // ---- swap the colour ----
  const drawn = new Map();      // callsign -> arrival?, filled while drawing the icons
  const fill = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'fillStyle');
  let ac = '', acMute = '';
  const readColors = () => {
    const css = getComputedStyle(document.documentElement);
    ac = css.getPropertyValue('--ac').trim();
    acMute = css.getPropertyValue('--ac-mute').trim();
  };

  // recolour only if the canvas is actually rotated to this aircraft's heading
  const facing = a => {
    const m = ctx.getTransform();
    return Math.cos(Math.atan2(m.b, m.a) - a.hdg - Math.PI / 2) > 0.99999;
  };

  // remember the aircraft at rotate(): other scripts may read headings after it
  let drawing = null;
  const rotate = ctx.rotate;
  function patchedRotate(angle) {
    drawing = last;
    last = null;
    rotate.call(this, angle);
  }
  ctx.rotate = patchedRotate;

  Object.defineProperty(ctx, 'fillStyle', {
    configurable: true,
    get: () => fill.get.call(ctx),
    set: value => {
      const plane = drawing;
      if (plane && (value === ac || value === acMute)) {
        const match = facing(plane);
        if (match) {
          const arrival = isArrival(plane);
          drawn.set(plane.cs, arrival);   // the label is drawn after the icon
          if (arrival) value = value === ac ? COLOR : MUTED;
        }
      }
      drawing = null;
      fill.set.call(ctx, value);
    }
  });

  // ---- callsign next to the aircraft ----
  const drawText = CanvasRenderingContext2D.prototype.fillText;
  ctx.fillText = (text, ...rest) => {
    const before = fill.get.call(ctx);
    // the selected label keeps its own white (dark theme) or black (light theme)
    if (before === '#ffffff' || before === '#000000' || !drawn.get(text)) {
      return drawText.call(ctx, text, ...rest);
    }
    fill.set.call(ctx, before === ac || before === COLOR ? COLOR : MUTED);
    drawText.call(ctx, text, ...rest);
    fill.set.call(ctx, before);
  };

  const refresh = () => {
    readColors();
    readFlows();
    for (const ref of refs) if (!ref.deref()) refs.delete(ref);
  };
  refresh();
  const timer = setInterval(refresh, 500);

  return () => {
    active = false;
    clearInterval(timer);
    if (Array.prototype.push === patchedPush) Array.prototype.push = originalPush;
    for (const ref of refs) if (ref.deref()) unhook(ref.deref());
    refs.clear();
    if (ctx.rotate === patchedRotate) ctx.rotate = rotate;
    delete ctx.fillStyle;
    delete ctx.fillText;
  };
});
