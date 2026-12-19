// Draw the remaining taxi route and the given command of the selected aircraft
window.twrAddons.register('taxi-route', 'Taxi route and given command', () => {
  const { isAircraft } = window.twrAddons;

  const COLOR = '#4fd1ff';

  const canvas = document.getElementById('c');
  const ctx = canvas?.getContext('2d');
  if (!ctx) {
    console.warn('taxi-route: airport canvas not found');
    return;
  }

  // ---- collect the aircraft objects ----
  // the game makes many short-lived copies of aircraft, so only weak references are kept
  const seen = new WeakSet();
  const refs = new Set();
  const originalPush = Array.prototype.push;
  let active = true;
  function patchedPush(...items) {
    const result = originalPush.apply(this, items);
    if (active) {
      try {
        if (items.some(isAircraft)) {
          for (const a of this) {
            if (!isAircraft(a) || seen.has(a)) continue;
            seen.add(a);
            refs.add(new WeakRef(a));
          }
        }
      } catch (e) {}
    }
    return result;
  }
  Array.prototype.push = patchedPush;

  const aircraft = () => {
    const list = [];
    for (const ref of refs) {
      const a = ref.deref();
      if (a) list[list.length] = a;
      else refs.delete(ref);
    }
    return list;
  };

  // ---- what the game draws in the current frame ----
  // Map position -> screen position is screen = world * scale + offset. The game keeps
  // these private, so they are measured from where the aircraft icons are drawn.
  let frame = null;             // { list, points, selected }
  let scale = null;
  const current = () => {
    if (!frame) {
      frame = { list: aircraft(), points: new Map(), selected: null };
      queueMicrotask(render);   // runs after the game has finished its frame
    }
    return frame;
  };

  // an icon is drawn right after rotate(heading + 90°)
  const rotate = ctx.rotate;
  function patchedRotate(angle) {
    rotate.call(this, angle);
    const f = current();
    const match = f.list.filter(a => Math.abs(a.hdg + Math.PI / 2 - angle) < 1e-9);
    // skip if aircraft in different places have the same heading
    if (!match.length || match.some(a => a.x !== match[0].x || a.y !== match[0].y)) return;
    const m = this.getTransform();
    const dpr = canvas.width / canvas.clientWidth;
    f.points.set(match[0].cs, { x: match[0].x, y: match[0].y, sx: m.e / dpr, sy: m.f / dpr });
  }
  ctx.rotate = patchedRotate;

  // only the selected aircraft gets an opaque box behind its label
  const fillRect = ctx.fillRect;
  ctx.fillRect = function (x, y, w, h) {
    fillRect.call(this, x, y, w, h);
    const style = String(this.fillStyle).replace(/ /g, '');
    if (style !== 'rgba(4,8,6,0.88)' && style !== 'rgba(255,255,255,0.9)') return;
    const f = current();
    f.selected = f.list.find(a => a._lab && a._lab.x === x && a._lab.y === y) || f.selected;
  };

  // ---- overlay ----
  const overlay = document.createElement('canvas');
  overlay.style.cssText = 'position:fixed;pointer-events:none';
  canvas.after(overlay);
  const pen = overlay.getContext('2d');

  // the game stops drawing the map in the other views, so the overlay is hidden there
  const mapTab = [...document.querySelectorAll('[role=tab]')]
    .find(t => t.textContent.trim().startsWith('AIRPORT'));
  const showOnMap = () => {
    overlay.style.display = mapTab?.getAttribute('aria-selected') === 'false' ? 'none' : '';
  };
  const viewWatcher = new MutationObserver(showOnMap);
  if (mapTab) viewWatcher.observe(mapTab, { attributes: true, attributeFilter: ['aria-selected'] });
  showOnMap();

  // ---- taxiway names ----
  // taken from the airport file, converted to the coordinates the game uses for routes
  let segments = [], names = new WeakMap(), loadedIcao = null;
  const loadTaxiways = async () => {
    const icao = document.title.match(/^[A-Z]{4}\b/)?.[0];   // not the "TWRC" of the menu title
    if (!icao || icao === loadedIcao) return;
    loadedIcao = icao;
    try {
      const airport = (await window.listAirports()).find(a => String(a.icao).toUpperCase() === icao);
      let res;
      for (const file of [icao.toLowerCase() + '.aprt', icao + '.aprt']) {
        res = await window.airportFetch(airport.dir, file);
        if (res.ok) break;
      }
      const data = await res.json();
      const paths = data.paths.filter(p => p.kind === 'taxiway' && p.name);
      const { shift } = window.airportProjectToPack(data, icao).metaObj;   // also applies the map rotation
      const world = id => [data.nodes[id].x - shift.x, -data.nodes[id].y - shift.y];
      const list = [];
      for (const p of paths) {
        for (let i = 1; i < p.nodeIds.length; i++) {
          if (data.nodes[p.nodeIds[i - 1]] && data.nodes[p.nodeIds[i]]) {
            list[list.length] = [world(p.nodeIds[i - 1]), world(p.nodeIds[i]), p.name];
          }
        }
      }
      segments = list;
      names = new WeakMap();
    } catch (e) {
      console.warn('taxi-route: taxiway names could not be loaded', e);
    }
  };
  loadTaxiways();
  const timer = setInterval(loadTaxiways, 3000);

  // the taxiway running along this piece of the route
  const nameAt = ([ax, ay], [px, py]) => {
    const ux = px - ax, uy = py - ay, ul = Math.hypot(ux, uy);
    let best = 3, name = null;
    for (const [a, b, n] of segments) {
      const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy;
      // crossing taxiways are ignored: the direction has to match
      if (!ul || !l2 || Math.abs(ux * vx + uy * vy) < .94 * ul * Math.sqrt(l2)) continue;
      const t = Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / l2));
      const dist = Math.hypot(px - a[0] - t * vx, py - a[1] - t * vy);
      if (dist < best) { best = dist; name = n; }
    }
    return name;
  };

  // taxiways of the remaining route, in order
  const via = ({ pts, i: from }) => {
    if (!segments.length || !(pts?.length > 1)) return [];
    if (!names.has(pts)) names.set(pts, pts.map((p, i) => i ? nameAt(pts[i - 1], p) : null));
    const all = names.get(pts);
    const out = [];
    let current = null, length = 0;
    for (let i = from + 1; i < pts.length; i++) {
      if (!all[i]) continue;
      if (all[i] !== current) { current = all[i]; length = 0; }
      length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      // short matches are only junctions
      if (length > 10 && out[out.length - 1] !== current) out[out.length] = current;
    }
    return out;
  };

  // HOLD makes the game drop the route, so the last one of each aircraft is kept here
  const routes = new WeakMap();   // aircraft -> { pts, i, destRaw }
  // holdResume is not always filled, the intent text tells about a HOLD too
  const isHeld = a => !!(a.holdResume || a.intent === 'holding position') && (!a.pts || a.braking) && routes.has(a);

  // the clearance as it would be typed into the command line, e.g. 01L Z D Y2 -ZQ
  const command = a => {
    const resume = a.holdResume;
    const raw = (a.destRaw || resume?.dest?.raw || (isHeld(a) && routes.get(a).destRaw) || '').toUpperCase();
    const dest = raw.replace(/^RWY /, '').replace(/^PUSHBACK /, 'PSHBK ')
      .replace(/^LINE UP (\S+)$/, '$1 LINE UP');
    // -NAME is how "hold short of NAME" is typed
    const holds = (resume?.holds?.map(h => h.label) || [a.stopLabel])
      .filter(label => label && !raw.endsWith(label));
    // takeoff is only set once rolling; a clearance given earlier shows in lineup and in the intent
    const cleared = a.takeoff || a.lineup?.thenTakeoff || /cleared for takeoff/.test(a.intent);
    return [
      cleared ? (dest.replace(/ LINE UP$/, '') + ' CLRD TAKEOFF').trim() : dest,
      ...via({ pts: (isHeld(a) ? routes.get(a) : a).pts, i: 0 }),   // from the start, not from the aircraft
      ...[...new Set(holds)].map(label => '-' + label)
    ].filter(Boolean).join(' ');
  };

  // drawn right under the label the game puts next to the aircraft
  const drawCommand = a => {
    const text = command(a);
    if (!a._lab || !text) return;
    const dpr = canvas.width / canvas.clientWidth;
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.font = '600 10px Roboto, sans-serif';
    pen.textBaseline = 'top';
    const x = a._lab.x, y = a._lab.y + a._lab.h;
    pen.fillStyle = 'rgba(4,8,6,.88)';
    pen.fillRect(x, y, pen.measureText(text).width + 4, 14);
    pen.fillStyle = COLOR;
    pen.fillText(text, x + 2, y + 2);
  };

  function render() {
    const { list: all, points, selected } = frame;
    frame = null;
    if (!active) return;

    for (const a of all) {
      if (a.pts?.length > 1 && !a.braking) routes.set(a, { pts: a.pts, i: a.i, destRaw: a.destRaw });
    }

    const r = canvas.getBoundingClientRect();
    Object.assign(overlay.style, {
      left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px',
      zIndex: getComputedStyle(canvas).zIndex
    });
    if (overlay.width !== canvas.width) overlay.width = canvas.width;
    if (overlay.height !== canvas.height) overlay.height = canvas.height;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, overlay.width, overlay.height);
    pen.globalAlpha = 1;
    if (selected) drawCommand(selected);

    // scale: from the two measured aircraft that are the farthest apart
    const list = [...points.values()];
    let best = 0;
    for (const a of list) {
      for (const b of list) {
        const d = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
        if (d > best && d > 20) {
          best = d;
          scale = (Math.abs(a.sx - b.sx) + Math.abs(a.sy - b.sy)) / d;
        }
      }
    }

    const ref = selected && (points.get(selected.cs) || list[0]);
    if (!ref || !scale || selected.airborne) return;

    // held: stopped or stopping with a route that RESUME will continue
    const held = isHeld(selected);
    const route = held ? routes.get(selected) : selected;
    const { pts } = route;
    if (!(pts?.length > 1)) return;

    let next = route.i + 1;
    if (held) {
      // the aircraft has rolled on since the route was saved: find the closest point
      let near = Infinity;
      for (let i = route.i; i < pts.length; i++) {
        const d = Math.hypot(pts[i][0] - selected.x, pts[i][1] - selected.y);
        if (d < near) { near = d; next = i + 1; }
      }
    }
    if (!(next < pts.length)) return;

    const toScreen = ([x, y]) => [(x - ref.x) * scale + ref.sx, (y - ref.y) * scale + ref.sy];
    const dpr = canvas.width / canvas.clientWidth;
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.strokeStyle = pen.fillStyle = COLOR;
    pen.globalAlpha = .8;
    pen.lineWidth = 3;
    pen.lineJoin = pen.lineCap = 'round';

    pen.setLineDash(held ? [8, 8] : []);
    pen.beginPath();
    pen.moveTo(...toScreen([selected.x, selected.y]));
    for (let i = next; i < pts.length; i++) pen.lineTo(...toScreen(pts[i]));
    pen.stroke();

    // mark where the clearance ends
    pen.beginPath();
    pen.arc(...toScreen(pts[pts.length - 1]), 5, 0, 2 * Math.PI);
    pen.fill();
  }

  return () => {
    active = false;
    clearInterval(timer);
    viewWatcher.disconnect();
    if (Array.prototype.push === patchedPush) Array.prototype.push = originalPush;
    // arrival-color.js wraps rotate too, so only our own wrapper is taken off
    if (ctx.rotate === patchedRotate) ctx.rotate = rotate;
    delete ctx.fillRect;
    overlay.remove();
  };
});
