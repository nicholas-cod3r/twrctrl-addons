// Draw the remaining taxi route and the given command of the selected aircraft
window.twrAddons.register('taxi-route', 'Taxi route and given command', () => {
  const { isAircraft, findIcao, loadAirportFile } = window.twrAddons;

  const COLOR = '#4fd1ff';
  const HEADING_EPSILON = 1e-9;
  const TAXIWAY_RELOAD_MS = 3000;
  const TAXIWAY_MAX_DIST = 3; // how close a route piece has to run to a taxiway
  const TAXIWAY_MIN_ALIGNMENT = 0.94; // cos of the largest angle between the two
  const MIN_NAMED_LENGTH = 10; // shorter matches are only junctions
  const MIN_SCALE_DISTANCE = 20; // the aircraft measured for the scale are this far apart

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
      } catch {
        // whatever the game pushes, our hook must not break its own push
      }
    }
    return result;
  }
  Array.prototype.push = patchedPush;

  // Arrays are filled with list[list.length] = x in this file, not with push(): push is patched
  // (by the add-ons too), and a list built here must not go through those hooks.
  const liveAircraft = () => {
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
  let frame = null; // { list, points, selected }
  let scale = null;
  const currentFrame = () => {
    if (!frame) {
      frame = { list: liveAircraft(), points: new Map(), selected: null };
      queueMicrotask(render); // runs after the game has finished its frame
    }
    return frame;
  };

  // an icon is drawn right after rotate(heading + 90°)
  const originalRotate = ctx.rotate;
  function patchedRotate(angle) {
    originalRotate.call(this, angle);
    const f = currentFrame();
    const match = f.list.filter(a => Math.abs(a.hdg + Math.PI / 2 - angle) < HEADING_EPSILON);
    // skip if aircraft in different places have the same heading
    if (!match.length || match.some(a => a.x !== match[0].x || a.y !== match[0].y)) return;
    const m = this.getTransform();
    const dpr = canvas.width / canvas.clientWidth;
    f.points.set(match[0].cs, { x: match[0].x, y: match[0].y, sx: m.e / dpr, sy: m.f / dpr });
  }
  ctx.rotate = patchedRotate;

  // only the selected aircraft gets an opaque box behind its label
  const originalFillRect = ctx.fillRect;
  ctx.fillRect = function (x, y, w, h) {
    originalFillRect.call(this, x, y, w, h);
    const style = String(this.fillStyle).replace(/ /g, '');
    if (style !== 'rgba(4,8,6,0.88)' && style !== 'rgba(255,255,255,0.9)') return;
    const f = currentFrame();
    f.selected = f.list.find(a => a._lab && a._lab.x === x && a._lab.y === y) || f.selected;
  };

  // ---- overlay ----
  const overlay = document.createElement('canvas');
  overlay.style.cssText = 'position:fixed;pointer-events:none';
  canvas.after(overlay);
  const pen = overlay.getContext('2d');

  // the game stops drawing the map in the other views, so the overlay is hidden there
  const mapTab = [...document.querySelectorAll('[role=tab]')].find(t =>
    t.textContent.trim().startsWith('AIRPORT')
  );
  const showOnMap = () => {
    overlay.style.display = mapTab?.getAttribute('aria-selected') === 'false' ? 'none' : '';
  };
  const viewWatcher = new MutationObserver(showOnMap);
  if (mapTab) viewWatcher.observe(mapTab, { attributes: true, attributeFilter: ['aria-selected'] });
  showOnMap();

  // ---- taxiway names ----
  // taken from the airport file, converted to the coordinates the game uses for routes
  let segments = [];
  let names = new WeakMap();
  let loadedIcao = null;
  const loadTaxiways = async () => {
    const icao = findIcao();
    if (!icao || icao === loadedIcao) return;
    loadedIcao = icao;
    try {
      const response = await loadAirportFile(icao, 'aprt');
      if (!response) throw new Error('the airport file is not there');
      const data = await response.json();
      const paths = data.paths.filter(p => p.kind === 'taxiway' && p.name);
      // metaObj also applies the map rotation
      const { shift } = window.airportProjectToPack(data, icao).metaObj;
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
  const timer = setInterval(loadTaxiways, TAXIWAY_RELOAD_MS);

  // the taxiway running along this piece of the route
  const nameAt = ([ax, ay], [px, py]) => {
    const routeDx = px - ax;
    const routeDy = py - ay;
    const routeLength = Math.hypot(routeDx, routeDy);
    let best = TAXIWAY_MAX_DIST;
    let name = null;
    for (const [a, b, taxiwayName] of segments) {
      const segDx = b[0] - a[0];
      const segDy = b[1] - a[1];
      const segLengthSq = segDx * segDx + segDy * segDy;
      // crossing taxiways are ignored: the direction has to match
      const alignment = Math.abs(routeDx * segDx + routeDy * segDy);
      if (
        !routeLength ||
        !segLengthSq ||
        alignment < TAXIWAY_MIN_ALIGNMENT * routeLength * Math.sqrt(segLengthSq)
      )
        continue;
      const along = Math.max(
        0,
        Math.min(1, ((px - a[0]) * segDx + (py - a[1]) * segDy) / segLengthSq)
      );
      const dist = Math.hypot(px - a[0] - along * segDx, py - a[1] - along * segDy);
      if (dist < best) {
        best = dist;
        name = taxiwayName;
      }
    }
    return name;
  };

  // taxiways of the remaining route, in order
  const via = ({ pts, i: from }) => {
    if (!segments.length || !(pts?.length > 1)) return [];
    if (!names.has(pts))
      names.set(
        pts,
        pts.map((p, i) => (i ? nameAt(pts[i - 1], p) : null))
      );
    const all = names.get(pts);
    const out = [];
    let currentName = null;
    let length = 0;
    for (let i = from + 1; i < pts.length; i++) {
      if (!all[i]) continue;
      if (all[i] !== currentName) {
        currentName = all[i];
        length = 0;
      }
      length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (length > MIN_NAMED_LENGTH && out[out.length - 1] !== currentName) {
        out[out.length] = currentName;
      }
    }
    return out;
  };

  // HOLD makes the game drop the route, so the last one of each aircraft is kept here
  const routes = new WeakMap(); // aircraft -> { pts, i, destRaw }
  // holdResume is not always filled, the intent text tells about a HOLD too
  const isHeld = a =>
    !!(a.holdResume || a.intent === 'holding position') && (!a.pts || a.braking) && routes.has(a);

  // the clearance as it would be typed into the command line, e.g. 01L Z D Y2 -ZQ
  const command = a => {
    const resume = a.holdResume;
    const raw = (
      a.destRaw ||
      resume?.dest?.raw ||
      (isHeld(a) && routes.get(a).destRaw) ||
      ''
    ).toUpperCase();
    const dest = raw
      .replace(/^RWY /, '')
      .replace(/^PUSHBACK /, 'PSHBK ')
      .replace(/^LINE UP (\S+)$/, '$1 LINE UP');
    // -NAME is how "hold short of NAME" is typed
    const holds = (resume?.holds?.map(h => h.label) || [a.stopLabel]).filter(
      label => label && !raw.endsWith(label)
    );
    // takeoff is only set once rolling; a clearance given earlier shows in lineup and in the intent
    const cleared = a.takeoff || a.lineup?.thenTakeoff || /cleared for takeoff/.test(a.intent);
    return [
      cleared ? (dest.replace(/ LINE UP$/, '') + ' CLRD TAKEOFF').trim() : dest,
      // from the start, not from the aircraft
      ...via({ pts: (isHeld(a) ? routes.get(a) : a).pts, i: 0 }),
      ...[...new Set(holds)].map(label => '-' + label)
    ]
      .filter(Boolean)
      .join(' ');
  };

  // drawn right under the label the game puts next to the aircraft
  const drawCommand = a => {
    const text = command(a);
    if (!a._lab || !text) return;
    const dpr = canvas.width / canvas.clientWidth;
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.font = '600 10px Roboto, sans-serif';
    pen.textBaseline = 'top';
    const x = a._lab.x;
    const y = a._lab.y + a._lab.h;
    pen.fillStyle = 'rgba(4,8,6,.88)';
    pen.fillRect(x, y, pen.measureText(text).width + 4, 14);
    pen.fillStyle = COLOR;
    pen.fillText(text, x + 2, y + 2);
  };

  // the routes are kept while the game has them
  const rememberRoutes = list => {
    for (const a of list) {
      if (a.pts?.length > 1 && !a.braking) {
        routes.set(a, { pts: a.pts, i: a.i, destRaw: a.destRaw });
      }
    }
  };

  // the overlay lies over the map canvas, and is cleared for the new frame
  const resetOverlay = () => {
    const rect = canvas.getBoundingClientRect();
    Object.assign(overlay.style, {
      left: rect.left + 'px',
      top: rect.top + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px',
      zIndex: getComputedStyle(canvas).zIndex
    });
    if (overlay.width !== canvas.width) overlay.width = canvas.width;
    if (overlay.height !== canvas.height) overlay.height = canvas.height;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, overlay.width, overlay.height);
    pen.globalAlpha = 1;
  };

  // scale: from the two measured aircraft that are the farthest apart
  const measureScale = measured => {
    let best = 0;
    for (const a of measured) {
      for (const b of measured) {
        const d = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
        if (d > best && d > MIN_SCALE_DISTANCE) {
          best = d;
          scale = (Math.abs(a.sx - b.sx) + Math.abs(a.sy - b.sy)) / d;
        }
      }
    }
  };

  // the point of the route the aircraft is heading for
  const nextRoutePoint = (route, aircraft, held) => {
    let next = route.i + 1;
    if (held) {
      // the aircraft has rolled on since the route was saved: find the closest point
      let near = Infinity;
      for (let i = route.i; i < route.pts.length; i++) {
        const d = Math.hypot(route.pts[i][0] - aircraft.x, route.pts[i][1] - aircraft.y);
        if (d < near) {
          near = d;
          next = i + 1;
        }
      }
    }
    return next;
  };

  const drawRoute = ({ aircraft, ref, pts, next, held }) => {
    const toScreen = ([x, y]) => [(x - ref.x) * scale + ref.sx, (y - ref.y) * scale + ref.sy];
    const dpr = canvas.width / canvas.clientWidth;
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.strokeStyle = COLOR;
    pen.fillStyle = COLOR;
    pen.globalAlpha = 0.8;
    pen.lineWidth = 3;
    pen.lineJoin = 'round';
    pen.lineCap = 'round';

    pen.setLineDash(held ? [8, 8] : []);
    pen.beginPath();
    pen.moveTo(...toScreen([aircraft.x, aircraft.y]));
    for (let i = next; i < pts.length; i++) pen.lineTo(...toScreen(pts[i]));
    pen.stroke();

    // mark where the clearance ends
    pen.beginPath();
    pen.arc(...toScreen(pts[pts.length - 1]), 5, 0, 2 * Math.PI);
    pen.fill();
  };

  function render() {
    const { list: all, points, selected } = frame;
    frame = null;
    if (!active) return;

    rememberRoutes(all);
    resetOverlay();
    if (selected) drawCommand(selected);

    const measured = [...points.values()];
    measureScale(measured);

    const ref = selected && (points.get(selected.cs) || measured[0]);
    if (!ref || !scale || selected.airborne) return;

    // held: stopped or stopping with a route that RESUME will continue
    const held = isHeld(selected);
    const route = held ? routes.get(selected) : selected;
    const { pts } = route;
    if (!(pts?.length > 1)) return;

    const next = nextRoutePoint(route, selected, held);
    if (!(next < pts.length)) return;
    drawRoute({ aircraft: selected, ref, pts, next, held });
  }

  return () => {
    active = false;
    clearInterval(timer);
    viewWatcher.disconnect();
    if (Array.prototype.push === patchedPush) Array.prototype.push = originalPush;
    // arrival-color.js wraps rotate too, so only our own wrapper is taken off
    if (ctx.rotate === patchedRotate) ctx.rotate = originalRotate;
    delete ctx.fillRect;
    overlay.remove();
  };
});
