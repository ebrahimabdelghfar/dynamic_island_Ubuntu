<div align="center">

# Dynamic Island for GNOME

A floating glass capsule for the GNOME Shell top bar. It stays out of the way as a small pill and morphs into an eight-tab hub, GPU-shaded with damped spring physics.

![GNOME Shell 42](https://img.shields.io/badge/GNOME%20Shell-42-4A86CF?logo=gnome&logoColor=white)
![Platform](https://img.shields.io/badge/platform-Linux-333?logo=linux&logoColor=white)
![Offline](https://img.shields.io/badge/prayer%20times-offline-2E7D5B)
![Themes](https://img.shields.io/badge/themes-7-8E44AD)

<img src="screenshots/demo.gif" alt="Hovering the pill while music plays springs it open into the hub. The theme switches live from Glass to Ember to Ocean and back, then the Claude and Prayer tabs open before the hub collapses into the pill again" width="700">

</div>

Music, Apps, Shelf, Prayer, Focus, Claude, Alerts and System, one click (or hover) from the top bar. Prayer times, the clipboard evaluator and system stats all run offline on your machine.

[Glance pill](#the-glance-pill) · [Tabs](#hub-tabs) · [Themes](#themes) · [Install](#installation) · [Configure](#configuration) · [Privacy](#privacy) · [Develop](#development)

## The glance pill

<img align="right" src="screenshots/glance.png" alt="Compact pill states: now playing, clock, Claude usage, next prayer, CPU and RAM, latest notification" width="320">

When idle, the pill rotates every 5 seconds between the states on the right. Clicking it opens the matching tab.

- **Now playing:** track title with a live 5-bar accent waveform.
- **Clock and date:** the default resting state.
- **Claude usage:** 5-hour session and weekly plan percentages.
- **Next prayer:** a live countdown.
- **System load:** CPU % and RAM.
- **Latest notification:** app and summary.

Right-click the idle pill to toggle GNOME's calendar and notification shade. Optional **companion eyes** blink and follow your cursor when it is nearby (System → Eyes).

<br clear="right">

## Hub tabs

### Music

<img src="screenshots/music.png" alt="Music tab with album art, seek bar, transport controls and volume slider" width="700">

Album art, a live waveform, a clickable seek bar and MPRIS transport controls for any player (Spotify, browsers, VLC, and others). Swipe with two fingers to skip tracks. The inline volume slider talks to PulseAudio/PipeWire and responds to scrolling.

### Apps

<img src="screenshots/apps.png" alt="Apps tab showing pinned GNOME favorites" width="700">

One-click launcher for your pinned GNOME favorite apps.

### Shelf: smart clipboard and downloads

<img src="screenshots/shelf.png" alt="Shelf tab evaluating a copied math expression and listing recent downloads" width="700">

The clipboard card reacts to what you copy:

| You copy | The shelf shows |
| --- | --- |
| A math expression such as `(1500 - 200) * 15%` | The result (`= 195`) |
| A hex color such as `#ff6b6b` | A color preview |
| A URL | A one-click **Open** button |

The downloads list watches `~/Downloads` live, including in-progress files.

### Prayer

<img src="screenshots/prayer.png" alt="Prayer tab with today's schedule, next prayer countdown and reminder controls" width="700">

- Offline astronomical prayer schedule, auto-detected from the system timezone.
- Live countdown to the next prayer.
- Pre-Adhan heads-up: `5m / 10m / 15m / Off`.
- Periodic Qur'an verses, Dhikr and Du'a rendered in authentic **KFGQPC Hafs V3** script: `5m / 15m / 30m / 60m / Off`. Reminders pause while hovered.

### Focus

<img src="screenshots/focus.png" alt="Focus tab with a 25 minute timer and duration presets" width="700">

A `5m / 15m / 25m / 45m` focus timer. The countdown also appears in the compact pill, and a celebration banner shows when it completes. Optional 20-20-20 eye and water reminders.

### Claude

<img src="screenshots/claude.png" alt="Claude tab with session and weekly usage bars and token totals" width="700">

- Claude 5-hour session and weekly plan usage in %, with progress bars and reset times. Bars turn amber at 75% and red at 90%.
- Claude Code token totals for today and for the last 7 days.
- Uses the Claude Code login on this machine (`~/.claude/.credentials.json`). Without a subscription login, only token counts are shown.
- Refreshes every minute while the tab is open, every 5 minutes otherwise. Requires `python3`.

### Alerts

<img src="screenshots/notifs.png" alt="Alerts tab listing recent notifications with dismiss buttons" width="700">

History of the last 30 notifications (app, time, body). Click one to open it, press ✕ to dismiss it, or use **Clear all** to empty both the list and GNOME's notification tray.

### System

<img src="screenshots/system.png" alt="System tab with CPU, GPU, RAM, power and privacy cards plus theme chips" width="700">

- Live CPU % and temperature, GPU usage and temperature, RAM, and battery.
- Real-time microphone recording alerts (via Gvc/PulseAudio).
- OSD bars for volume and brightness, plus power and network alerts.
- Theme picker and companion-eyes toggle.

## Themes

Pick a theme from the System tab. The choice is saved to `~/.config/dynamic-island/config.json`.

<img src="screenshots/themes.png" alt="The Music tab rendered in each of the seven themes: Glass, Midnight, Outline, Forest, Ocean, Ember and Retro" width="100%">

## Installation

**Requirements**

- GNOME Shell 42
- `python3` (for the Claude tab)
- Optional: `node`, which `deploy.sh` uses to syntax-check the sources and run the tests before installing

```bash
git clone <this-repo> dynamic-island
cd dynamic-island
chmod +x deploy.sh

./deploy.sh             # symlink for live development, enable, and reload (X11)
./deploy.sh --copy      # standalone copy into ~/.local/share/gnome-shell/extensions/
./deploy.sh --zip       # build a distributable .shell-extension.zip
./deploy.sh --uninstall # disable and remove
```

The script also installs the bundled KFGQPC Hafs font into `~/.local/share/fonts`. On Wayland, log out and back in after installing so GNOME Shell reloads.

## Configuration

Settings live in `~/.config/dynamic-island/config.json`. Most are set from the hub itself; prayer location can be overridden by hand:

```json
{
  "theme": "glass",
  "focusMin": 25,
  "dhikrEveryMin": 30,
  "adhanHeadsUpMin": 15,
  "prayerCity": "Cairo",
  "prayerLat": 30.0444,
  "prayerLng": 31.2357,
  "prayerMethod": "egypt"
}
```

| Key | Values |
| --- | --- |
| `theme` | `glass`, `midnight`, `outline`, `forest`, `ocean`, `ember`, `retro` |
| `prayerMethod` | `egypt`, `makkah`, `mwl`, `isna`, `karachi` |
| `adhanHeadsUpMin` | `5`, `10`, `15`, or `0` (off) |
| `dhikrEveryMin` | `5`, `15`, `30`, `60`, or `0` (off) |

## Privacy

- Prayer times, the clipboard evaluator, system stats and the downloads shelf all run locally.
- The Claude tab reads your local Claude Code credentials and sends the token **only** to `api.anthropic.com`.
- No telemetry.

## Development

```bash
./deploy.sh          # symlinked install, so edits take effect on reload
node test_helpers.js # unit tests for the pure helpers
```

| File | Purpose |
| --- | --- |
| `extension.js` | Capsule, hub tabs, animation and system integrations |
| `helpers.js` | Pure helpers (math evaluation, formatting), covered by `test_helpers.js` |
| `prayer.js` | Offline prayer-time calculation and timezone presets |
| `claude_usage.py` | Fetches Claude plan usage and token totals |
| `stylesheet.css` | Themes and layout |
| `screenshots/` | README images (not shipped in the extension package) |

The KFGQPC Hafs font is distributed under its own license; see [`fonts/KFGQPC-LICENSE.txt`](fonts/KFGQPC-LICENSE.txt).
