// Show seconds on the game clock (#wxClock, "HH:MMZ").
// The game writes only the minute. The simulation time in seconds is window.__simMon.t + .acc
// (t moves in steps of about a second, the part not yet added is in acc), it runs with the
// simulation (rate changes, pause), so the seconds are: (t - t at the last minute change) mod 60.
window.twrAddons.register('clock-seconds', 'Clock seconds', () => {
  const { addStyle, guard } = window.twrAddons;

  const TICK_MS = 100;

  let minute = null; // "HH:MM" last seen
  let offset = null; // t mod 60 at the minute change

  const getClock = () => document.getElementById('wxClock');

  // circular difference of two values of a minute, in -30..30
  const diff = (a, b) => ((((a - b + 90) % 60) + 60) % 60) - 30;

  const tick = () => {
    const clock = getClock();
    const simMon = window.__simMon;
    if (!clock || typeof simMon?.t !== 'number') return;
    const t = simMon.t + (simMon.acc || 0);
    const match = /^(\d\d:\d\d)(?::(?:\d\d|--))?Z$/.exec(clock.textContent.trim());
    if (!match) {
      minute = null;
      return;
    }

    if (match[1] !== minute) {
      // the clock changed right now, so the time is hh:mm:00
      // (not the first time we see the clock: then we do not know when the minute began)
      if (minute !== null) {
        const sinceMinute = t % 60;
        // t is read a little after the change: the smaller value is the closer one
        if (offset === null || diff(sinceMinute, offset) < 0 || diff(sinceMinute, offset) > 2) {
          offset = sinceMinute;
        }
      }
      minute = match[1];
    }

    const seconds =
      offset === null ? '--' : String(Math.floor((t - offset + 60) % 60)).padStart(2, '0');
    const text = `${minute}:${seconds}Z`;
    if (clock.textContent !== text) clock.textContent = text;
  };

  // The longer text must not be squeezed under the date (with the rate button) in a narrow window:
  // the row does not shrink, and the text takes less room (no letter spacing) to fit in the header.
  const style = addStyle(`
    .wx-clock-row, #wxClock { flex-shrink: 0 !important }
    .wx-clock-row { gap: 3px !important }
    #wxClock { letter-spacing: 0 !important; font-variant-numeric: tabular-nums }`);

  const timer = setInterval(guard('clock-seconds', tick), TICK_MS);
  // the game rewrites the clock at every minute: the seconds are put back right after it
  const observer = new MutationObserver(guard('clock-seconds', tick));
  const clockOnStart = getClock();
  if (clockOnStart) {
    observer.observe(clockOnStart, { childList: true, characterData: true, subtree: true });
  }

  return () => {
    clearInterval(timer);
    observer.disconnect();
    style.remove();
    const clock = getClock();
    if (clock && minute) clock.textContent = minute + 'Z';
  };
});
