// Paint arriving aircraft pink on the radar
window.twrAddons.register('arrival-color', 'Arrivals in pink', () => {
  const { isAircraft, flows, readFlows } = window.twrAddons;

  const COLOR = '#ff6ad5'; // arrival
  const MUTED = '#7d2f68'; // arrival that the game draws dimmed
  const REFRESH_MS = 500;
  const FACING_MIN_COS = 0.99999;

  const canvas = document.getElementById('c');
  const ctx = canvas?.getContext('2d');
  if (!ctx) {
    console.warn('arrival-color: radar canvas not found');
    return;
  }

  // ---- arrival / departure ----
  const isArrival = aircraft => {
    const flow = flows.get(aircraft.cs) || aircraft.schedFlow;
    if (flow) return flow === 'arr';
    return !!(aircraft.landing || aircraft.arrivedFlight);
  };

  // ---- which aircraft is being drawn ----
  // The game calls rotate(aircraft.hdg + 90°), then sets fillStyle, so we watch reads of hdg.
  let lastRead = null;
  // the game makes many short-lived copies of aircraft, so only weak references are kept
  const hooked = new WeakSet();
  const refs = new Set();
  const hook = aircraft => {
    if (hooked.has(aircraft) || !Object.getOwnPropertyDescriptor(aircraft, 'hdg')?.writable) {
      return;
    }
    let hdg = aircraft.hdg;
    Object.defineProperty(aircraft, 'hdg', {
      configurable: true,
      enumerable: true,
      get: () => {
        lastRead = aircraft;
        return hdg;
      },
      set: value => {
        hdg = value;
      }
    });
    hooked.add(aircraft);
    refs.add(new WeakRef(aircraft));
  };
  const unhook = aircraft => {
    const value = aircraft.hdg;
    Object.defineProperty(aircraft, 'hdg', {
      configurable: true,
      enumerable: true,
      writable: true,
      value
    });
    hooked.delete(aircraft);
  };

  // aircraft are caught when the game pushes them into a list;
  // this also hooks the ones already in that list
  const originalPush = Array.prototype.push;
  let active = true;
  function patchedPush(...items) {
    const result = originalPush.apply(this, items);
    if (active) {
      try {
        if (items.some(isAircraft)) {
          for (const a of this) if (isAircraft(a)) hook(a);
        }
      } catch {
        // whatever the game pushes, our hook must not break its own push
      }
    }
    return result;
  }
  Array.prototype.push = patchedPush;

  // ---- swap the colour ----
  const drawn = new Map(); // callsign -> arrival?, filled while drawing the icons
  const originalFillStyle = Object.getOwnPropertyDescriptor(
    CanvasRenderingContext2D.prototype,
    'fillStyle'
  );
  let aircraftColor = '';
  let aircraftMutedColor = '';
  const readColors = () => {
    const css = getComputedStyle(document.documentElement);
    aircraftColor = css.getPropertyValue('--ac').trim();
    aircraftMutedColor = css.getPropertyValue('--ac-mute').trim();
  };

  // recolour only if the canvas is actually rotated to this aircraft's heading
  const facing = aircraft => {
    const m = ctx.getTransform();
    return Math.cos(Math.atan2(m.b, m.a) - aircraft.hdg - Math.PI / 2) > FACING_MIN_COS;
  };

  // remember the aircraft at rotate(): other scripts may read headings after it
  let drawing = null;
  const originalRotate = ctx.rotate;
  function patchedRotate(angle) {
    drawing = lastRead;
    lastRead = null;
    originalRotate.call(this, angle);
  }
  ctx.rotate = patchedRotate;

  Object.defineProperty(ctx, 'fillStyle', {
    configurable: true,
    get: () => originalFillStyle.get.call(ctx),
    set: value => {
      const plane = drawing;
      if (plane && (value === aircraftColor || value === aircraftMutedColor)) {
        if (facing(plane)) {
          const arrival = isArrival(plane);
          drawn.set(plane.cs, arrival); // the label is drawn after the icon
          if (arrival) value = value === aircraftColor ? COLOR : MUTED;
        }
      }
      drawing = null;
      originalFillStyle.set.call(ctx, value);
    }
  });

  // ---- callsign next to the aircraft ----
  const originalFillText = CanvasRenderingContext2D.prototype.fillText;
  ctx.fillText = (text, ...rest) => {
    const before = originalFillStyle.get.call(ctx);
    // the selected label keeps its own white (dark theme) or black (light theme)
    if (before === '#ffffff' || before === '#000000' || !drawn.get(text)) {
      return originalFillText.call(ctx, text, ...rest);
    }
    originalFillStyle.set.call(ctx, before === aircraftColor || before === COLOR ? COLOR : MUTED);
    originalFillText.call(ctx, text, ...rest);
    originalFillStyle.set.call(ctx, before);
  };

  const refresh = () => {
    readColors();
    readFlows();
    for (const ref of refs) if (!ref.deref()) refs.delete(ref);
  };
  refresh();
  const timer = setInterval(refresh, REFRESH_MS);

  return () => {
    active = false;
    clearInterval(timer);
    if (Array.prototype.push === patchedPush) Array.prototype.push = originalPush;
    for (const ref of refs) if (ref.deref()) unhook(ref.deref());
    refs.clear();
    if (ctx.rotate === patchedRotate) ctx.rotate = originalRotate;
    delete ctx.fillStyle;
    delete ctx.fillText;
  };
});
