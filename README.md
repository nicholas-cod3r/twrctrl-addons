# twrctrl-addons

Unofficial add-on for [twrctrl.com](https://twrctrl.com/), the air traffic control tower game. The add-on puts more information on the screen and makes a few things quicker to do while you play.

Features:

- **Show arrivals with different color on the map:** arriving aircraft are painted pink.
- **Taxi route:** the remaining route of the selected aircraft is drawn on the map.
- **Given command:** the command you have given to the selected aircraft is shown on the map too.
- **Speed category:** each aircraft strip shows the speed category of the aircraft.
- **Introduce `CONT` bar:** appears on the strip once you have answered an arrival on the final.
- **Select aircraft from radio chat:** click the callsign of a pilot's call in the RADIO window to select that aircraft, like a click on its strip or on the map. The command line is ready for the command.
- **Last departure:** a small draggable box shows the last aircraft that started its take-off roll on each runway: callsign, type, speed and wake category, SID and the time since the roll began (the departure separation counts from there). A newer take-off replaces it, it goes away after 5 minutes, or earlier with its X. Drag it anywhere; a double click puts it back to its place.
- **Departure wait on the strip:** the strip of each taxiing or waiting departure shows how long it would have to wait if it took off next, or a green dot when it can go now. It follows the game's own departure separation rule: speed groups, wake category and SIDs that part by 45° or more.
- **Penalties sidebar:** the penalties you have received, in one list. It tells you more than the game does: it also names the flight each problem happened with.
- **Runway direction selector:** pick any runway setup you want for each airport on the Select Airport screen. The game itself offers a random option only.
- **Save settings:** the airport and settings you last started with are restored the next time.
- **Clock seconds:** the clock in the bottom right corner shows the seconds too. They follow the simulation time (rate changes included); they appear after the first minute change.
- **Speed hotkey:** `F8` switches between normal and the fastest simulation rate.
- **Addons window:** an ADDONS button on the title screen (or `F9` any time) opens a window with two tabs, where each add-on (Features) and each extra airport (Airports) can be switched on and off. The choice is saved in the browser.

## Extra airports

The add-on brings airports the game does not have. They are off after the installation: switch one on in the Addons window, on the Airports tab, then press Apply (the page reloads).

- **LHBP, Budapest Liszt Ferenc International Airport**

The map data is based on [OpenStreetMap](https://www.openstreetmap.org/copyright), © OpenStreetMap contributors, available under the Open Database License (ODbL).

## Install

1. Install the [Violentmonkey](https://violentmonkey.github.io/) browser extension.
   In Chrome, also turn on **Allow User Scripts** in the extension's details.
2. Click the Violentmonkey icon and open the dashboard.
3. Click the **+** button, choose **Install from URL**, and paste this address:

   ```
   https://nicholas-cod3r.github.io/twrctrl-addons/bundle.user.js
   ```

4. Confirm the installation, then reload the game.

Install it from this URL rather than by loading a downloaded file into Violentmonkey: that way the extension knows where the script comes from and updates it when a new version is published.
