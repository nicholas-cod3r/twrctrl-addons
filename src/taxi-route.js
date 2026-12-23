// Draw the remaining taxi route and the given command of the selected aircraft
window.twrAddons.register('taxi-route', 'Taxi route on the map', () => {
  const { findIcao, loadAirportFile, hookRotate, guard, trackAircraft } = window.twrAddons;
  const { commandLine } = window.twrAddons;

  const COLOR = '#4fd1ff';
  const OFFER_COLOR = '#ff8a80'; // unlike the game's own green of the route being typed
  const CROSSING_COLOR = '#ff4a3d'; // the runway crossings on the offered way: a stronger red
  const BAND_WIDTH = 11; // of the faint band of the offered way, and of its crossings
  const STOP_HALF = 11; // half the length of the stop bar on the screen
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
  let active = true; // a render queued before the stop must not draw after it
  const aircraftTracker = trackAircraft();

  // ---- what the game draws in the current frame ----
  // Map position -> screen position is screen = world * scale + offset. The game keeps
  // these private, so they are measured from where the aircraft icons are drawn.
  let frame = null; // { list, points, selected }
  let scale = null;
  // the icon of an aircraft is drawn in proportion to the map: its size per map scale is kept for
  // each aircraft, so that the scale can be told from a single one on the screen
  const iconRatios = new Map(); // callsign -> icon scale / map scale
  let drawnIcon = null; // the aircraft whose icon is being drawn
  const currentFrame = () => {
    if (!frame) {
      frame = { list: aircraftTracker.live(), points: new Map(), selected: null };
      queueMicrotask(guard('taxi-route', render)); // runs after the game has finished its frame
    }
    return frame;
  };

  // an icon is drawn right after rotate(heading + 90°)
  const unhookRotate = hookRotate(ctx, {
    after: angle => {
      const f = currentFrame();
      const match = f.list.filter(a => Math.abs(a.hdg + Math.PI / 2 - angle) < HEADING_EPSILON);
      // skip if aircraft in different places have the same heading
      if (!match.length || match.some(a => a.x !== match[0].x || a.y !== match[0].y)) return;
      const m = ctx.getTransform();
      const dpr = canvas.width / canvas.clientWidth;
      f.points.set(match[0].cs, { x: match[0].x, y: match[0].y, sx: m.e / dpr, sy: m.f / dpr });
      drawnIcon = match[0].cs;
    }
  });

  // right after the rotation the game scales the canvas to the size of the icon
  const originalScale = ctx.scale;
  ctx.scale = function (x, y) {
    originalScale.call(this, x, y);
    const point = drawnIcon && frame?.points.get(drawnIcon);
    if (point) point.icon = x;
    drawnIcon = null;
  };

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

  // scale: from the two measured aircraft that are the farthest apart; false if there are none
  // far enough from each other
  const measureScale = measured => {
    let best = 0;
    for (const [, a] of measured) {
      for (const [, b] of measured) {
        const d = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
        if (d > best && d > MIN_SCALE_DISTANCE) {
          best = d;
          scale = (Math.abs(a.sx - b.sx) + Math.abs(a.sy - b.sy)) / d;
        }
      }
    }
    return best > 0;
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

  // where the offered way runs across a runway it is drawn solid, over the width of the runway,
  // and a short bar marks the holding point where the aircraft is to stop
  const drawCrossings = (crossings, toScreen) => {
    pen.strokeStyle = CROSSING_COLOR;
    pen.lineCap = 'butt';
    pen.globalAlpha = 1;
    for (const { points, stop } of crossings) {
      pen.lineWidth = BAND_WIDTH;
      pen.beginPath();
      for (const point of points) pen.lineTo(...toScreen(point));
      pen.stroke();
      if (!stop) continue;
      const [x, y] = toScreen(stop.at);
      const [dx, dy] = stop.dir;
      pen.lineWidth = 4;
      pen.beginPath();
      pen.moveTo(x - dy * STOP_HALF, y + dx * STOP_HALF);
      pen.lineTo(x + dy * STOP_HALF, y - dx * STOP_HALF);
      pen.stroke();
    }
  };

  // the way of the offered, not yet accepted command (from the autocomplete add-on): a dashed line
  // on a wide faint one, with a dot where it ends
  const drawPreview = ({ points, crossings }, ref) => {
    const toScreen = ([x, y]) => [(x - ref.x) * scale + ref.sx, (y - ref.y) * scale + ref.sy];
    const dpr = canvas.width / canvas.clientWidth;
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.strokeStyle = OFFER_COLOR;
    pen.fillStyle = OFFER_COLOR;
    pen.lineJoin = 'round';
    pen.lineCap = 'round';
    pen.beginPath();
    for (const point of points) pen.lineTo(...toScreen(point));
    pen.globalAlpha = 0.2;
    pen.lineWidth = BAND_WIDTH;
    pen.setLineDash([]);
    pen.stroke();
    pen.globalAlpha = 0.7;
    pen.lineWidth = 3;
    pen.setLineDash([6, 8]);
    pen.stroke();
    pen.setLineDash([]);
    pen.beginPath();
    pen.arc(...toScreen(points.at(-1)), 5, 0, 2 * Math.PI);
    pen.fill();
    drawCrossings(crossings || [], toScreen);
    pen.globalAlpha = 1;
  };

  // the scale of the map: from two aircraft, else from the icon of one measured before
  const updateScale = measured => {
    if (measureScale(measured)) {
      for (const [cs, p] of measured) if (p.icon) iconRatios.set(cs, p.icon / scale);
      return;
    }
    const known = measured.find(([cs, p]) => p.icon && iconRatios.has(cs));
    if (known) scale = known[1].icon / iconRatios.get(known[0]);
  };

  // the selected aircraft is not drawn when it is off the screen; it stays selected as long as
  // the command line starts with its callsign
  let lastSelected = null;
  const selectedOf = drawn => {
    if (drawn) {
      lastSelected = drawn;
      return drawn;
    }
    const word = commandLine()?.value.trim().split(/\s+/)[0].toUpperCase();
    return word && lastSelected?.cs.toUpperCase() === word ? lastSelected : null;
  };

  function render() {
    const { list: all, points, selected: drawn } = frame;
    frame = null;
    if (!active) return;

    rememberRoutes(all);
    resetOverlay();
    if (drawn) drawCommand(drawn);

    const measured = [...points];
    updateScale(measured);

    // the offered way does not need the aircraft itself on the screen, any other one places it
    const preview = window.twrAddons.taxiPreview;
    if (preview && scale && measured.length) {
      drawPreview(preview, points.get(preview.cs) || measured[0][1]);
    }

    const selected = selectedOf(drawn);
    const ref = selected && (points.get(selected.cs) || measured[0]?.[1]);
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
    aircraftTracker.stop();
    unhookRotate();
    delete ctx.fillRect;
    delete ctx.scale;
    overlay.remove();
  };
});
