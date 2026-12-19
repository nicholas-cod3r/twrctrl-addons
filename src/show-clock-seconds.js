// Show seconds on the game clock (#wxClock, "HH:MMZ").
// The game writes only the minute. The simulation time in seconds is window.__simMon.t + .acc (t moves in
// steps of about a second, the part not yet added is in acc), it runs with
// the simulation (rate changes, pause), so the seconds are: (t - t at the last minute change) mod 60.
window.twrAddons.register('clock-seconds', 'Clock seconds', () => {
  let minute = null;   // "HH:MM" last seen
  let offset = null;   // t mod 60 at the minute change

  // circular difference of two values of a minute, in -30..30
  const diff = (a, b) => ((a - b + 90) % 60 + 60) % 60 - 30;

  const tick = () => {
    const clock = document.getElementById('wxClock');
    const mon = window.__simMon;
    if (!clock || typeof mon?.t !== 'number') return;
    const t = mon.t + (mon.acc || 0);
    const m = /^(\d\d:\d\d)(?::(?:\d\d|--))?Z$/.exec(clock.textContent.trim());
    if (!m) { minute = null; return; }

    if (m[1] !== minute) {
      // the clock changed right now, so the time is hh:mm:00
      // (not the first time we see the clock: then we do not know when the minute began)
      if (minute !== null) {
        const o = t % 60;
        // t is read a little after the change: the smaller value is the closer one
        if (offset === null || diff(o, offset) < 0 || diff(o, offset) > 2) offset = o;
      }
      minute = m[1];
    }

    const sec = offset === null
      ? '--'
      : String(Math.floor((t - offset + 60) % 60)).padStart(2, '0');
    const text = `${minute}:${sec}Z`;
    if (clock.textContent !== text) clock.textContent = text;
  };

  // The longer text must not be squeezed under the date (with the rate button) in a narrow window:
  // the row does not shrink, and the text takes less room (no letter spacing) to fit in the header.
  const style = document.createElement('style');
  style.textContent = '.wx-clock-row, #wxClock { flex-shrink: 0 !important; }' +
    '.wx-clock-row { gap: 3px !important; }' +
    '#wxClock { letter-spacing: 0 !important; font-variant-numeric: tabular-nums; }';
  document.head.appendChild(style);

  const id = setInterval(tick, 100);
  // the game rewrites the clock at every minute: the seconds are put back right after it
  const observer = new MutationObserver(tick);
  const clock = document.getElementById('wxClock');
  if (clock) observer.observe(clock, { childList: true, characterData: true, subtree: true });

  return () => {
    clearInterval(id);
    observer.disconnect();
    style.remove();
    const clock = document.getElementById('wxClock');
    if (clock && minute) clock.textContent = minute + 'Z';
  };
});
