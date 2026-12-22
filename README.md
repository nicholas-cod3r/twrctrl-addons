# twrctrl-addons

Unofficial add-on for [twrctrl.com](https://twrctrl.com/), the air traffic control tower game. The add-on puts more information on the screen and makes a few things quicker to do while you play.

## What it changes

Everything below can be switched on and off separately (see [Addons window](#addons-window)).

### On the map

- **Arrivals in pink.** The game paints arrivals and departures in the same color. The add-on shows arrivals in pink, so you can easily tell who is coming in and who is going out.
- **Taxi route and your command.** Select an aircraft and you see the rest of its route on the map, with your command written next to it (runway, taxiways, hold short points). You can check that it goes where you meant it to, and you do not have to remember what you told it. After a `HOLD`, the route stays as a dashed line, so you know where it will continue.

### On the flight strips

- **Departure wait time.** Instead of counting the departure separation in your head, you read it off the strip: a countdown shows how long each departure would have to wait if it took off next, and a green dot means it can go now. This helps you pick the best order and lose less time at the runway. Hover over it to see the reason. It follows the game's own rule (speed groups, wake category, SIDs that part by 45° or more).
- **Speed category.** The strip shows how fast each type is, which you need to know for separation and sequencing, without looking it up.
- **`CONT` bar.** Once you have answered an arrival on final, its strip gets a `CONT` bar. You can see which arrivals you have already dealt with and which are still waiting for you.

### Faster handling

- **Select from the radio chat.** When a pilot calls, click the callsign in the RADIO window: the aircraft is selected and you can type the command right away. No more searching for it on the map or among the strips.
- **Command autocomplete.** Where a taxiway is made of numbered pieces (A1, A2, ...), type just `A`, as on the radio ("via Alpha"): the pieces that the way to the runway or the stand needs are offered in faint letters (`31L A` offers `31L A7 A6 A5 A4 A3 A2`), and Tab writes them in. After a single piece (`P3`) the ones that follow it (`P2 P1`) are offered the same way. Where the way crosses a runway, `-31L` (runway in use) or `CROSS 31L` is included.
- **Speed hotkey.** `F8` jumps between normal and the fastest simulation speed without clicking the rate button, so you can skip the quiet moments and slow down the instant something happens.

### Timing and feedback

- **Last departure.** A small box shows, for each runway, who last started the take-off roll and how long ago, with type, speed and wake category and SID. That is what you need to judge when the next one can go. It hides after 5 minutes or with its X. Drag it anywhere; double click puts it back.
- **Seconds on the clock.** The game shows only hours and minutes. With seconds you can time clearances precisely.
- **Penalties list.** All your penalties in one sidebar, each with the flight it happened with, which the game does not tell you. You can see what went wrong and avoid it next time.

### Starting a game

- **Choose the runway setup.** In the game you cannot pick the runways: they follow the random wind and the time of day. Here you choose the setup for each airport, so you can practice the one you want.
- **Settings are remembered.** The airport and settings you last started with are filled in again, so you do not have to set them every time.

### Addons window

The ADDONS button on the title screen (or `F9` at any time) opens a window where you can switch each feature and extra airport on or off. Your choice is saved in the browser.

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

## License

The code is under the [MIT license](LICENSE). The airport data in [airports/](airports/) is under the [Open Database License (ODbL)](airports/LICENSE).
