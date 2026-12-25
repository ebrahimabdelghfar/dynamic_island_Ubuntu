<div align="center">

# Dynamic Island for GNOME

**A living notch for the top of your GNOME desktop.**<br>
Music, prayer times, focus, clipboard, alerts and system stats, one hover away.

![GNOME Shell 42](https://img.shields.io/badge/GNOME%20Shell-42-1d1d1f?logo=gnome&logoColor=white)
![Linux](https://img.shields.io/badge/platform-Linux-1d1d1f?logo=linux&logoColor=white)
![No telemetry](https://img.shields.io/badge/telemetry-none-1d1d1f)

<img src="screenshots/hero.jpg" alt="The notch open on the Music tab, over a hill landscape that runs from dawn on the left through sunset to a starry night on the right" width="100%">

<a href="#in-motion"><img src="screenshots/nav/motion.svg" alt="In motion" width="14%"></a><a href="#the-pill"><img src="screenshots/nav/pill.svg" alt="The pill" width="14%"></a><a href="#eight-tabs"><img src="screenshots/nav/tabs.svg" alt="Tabs" width="14%"></a><a href="#themes"><img src="screenshots/nav/themes.svg" alt="Themes" width="14%"></a><a href="#install"><img src="screenshots/nav/install.svg" alt="Install" width="14%"></a><a href="#configuration"><img src="screenshots/nav/configure.svg" alt="Configure" width="14%"></a><a href="#privacy"><img src="screenshots/nav/privacy.svg" alt="Privacy" width="14%"></a>

</div>

## In motion

<img src="screenshots/demo.gif" alt="The idle pill looks around and blinks, a calendar notification arrives with a light running round its edge, music opens into the hub, the cover flips to the next track, then the Focus and Prayer tabs open before the notch closes" width="100%">

The notch grows out of the top edge of the screen on damped springs, and everything it does tells you something:

- **Arrivals** drop out of the notch while one pass of light runs round its edge, in the colour of the app that sent them. Critical alerts are red.
- **Countdowns** drain around the outline: orange for focus, green for the next prayer, gold for a verse.
- **Music** keeps one cover that travels between the pill and the player, turns over when the track changes, and settles back when you pause.

It follows GNOME's own switch: turn animations off in Settings and the notch stops animating too.

## The pill

<img src="screenshots/pill.jpg" alt="Six pill states: clock with companion eyes, now playing, a running focus timer, Claude usage, time to the next prayer, and memory use" width="100%">

At rest, the pill shows the time and every 5 seconds glances at something else: Claude usage, the next prayer, system load or your latest notification. While music plays, it shows the track. Click to open the matching tab, or right-click for GNOME's calendar and notifications.

### Companion eyes

<img src="screenshots/eyes.png" alt="The seven eye moods: calm, happy, focus, curious, playful, sleepy and alert" width="100%">

They hold still and then jump, the way real eyes do, blink faster closing than opening, and follow your cursor when it comes near. On **Auto** the mood follows your day: focused during a session, sleepy late at night, alert when the microphone is live. Change or hide them under **System → Eyes**.

### When something happens

<img src="screenshots/arrivals.jpg" alt="A calendar notification, a charging banner, a headphones battery ring and a Qur'an verse, each shown in the notch" width="100%">

Notifications, charging and low battery, network changes, volume and brightness, Bluetooth devices with their battery level, and optional verses and remembrances all appear in the notch, then get out of the way.

## Eight tabs

The tab icons are live. The sun on Prayer sits where the sun is now, Focus shows the minutes left, Shelf takes the last colour you copied, and System traces your CPU.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="screenshots/music.jpg" alt="Music tab with cover, seek bar, transport controls and volume" width="100%">
      <h3>Music</h3>
      Controls any MPRIS player: Spotify, browsers, VLC and others. In a browser it shows the site's logo, such as Spotify, YouTube or Instagram. Click the bar to seek, swipe with two fingers to skip, scroll to change the volume.
    </td>
    <td width="50%" valign="top">
      <img src="screenshots/apps.jpg" alt="Apps tab with seven pinned favourites" width="100%">
      <h3>Apps</h3>
      Your pinned GNOME favourites, one click away.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <img src="screenshots/shelf.jpg" alt="Shelf tab with a solved sum, a copied colour and four recent downloads" width="100%">
      <h3>Shelf</h3>
      Copy a sum and it is solved, a hex colour and you see it, a link and you get an <b>Open</b> button. Recent downloads update live beside it.
    </td>
    <td valign="top">
      <img src="screenshots/prayer.jpg" alt="Prayer tab with the day's six times and a countdown to Dhuhr" width="100%">
      <h3>Prayer</h3>
      Times calculated offline from your timezone, with a live countdown and a heads-up before the adhan. Optional verses, dhikr and du'a are set in the KFGQPC Hafs script.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <img src="screenshots/focus.jpg" alt="Focus tab with 17:32 left on a minute ruler" width="100%">
      <h3>Focus</h3>
      Drag the ruler to set 1 to 60 minutes, or use the arrow keys. Optional reminders to rest your eyes every 20 minutes and to drink water.
    </td>
    <td valign="top">
      <img src="screenshots/claude.jpg" alt="Claude tab with session and weekly usage bars" width="100%">
      <h3>Claude</h3>
      Session and weekly plan usage with reset times, plus Claude Code token totals. Bars turn amber at 75% and red at 90%.
    </td>
  </tr>
  <tr>
    <td valign="top">
      <img src="screenshots/notifs.jpg" alt="Alerts tab listing three notifications" width="100%">
      <h3>Alerts</h3>
      Your last 30 notifications. Web ones carry their site's logo, such as WhatsApp, Gmail or Instagram, not the browser's. Click one to open it, dismiss it, or clear them all, in GNOME's tray too.
    </td>
    <td valign="top">
      <img src="screenshots/system.jpg" alt="System tab with CPU, GPU, RAM, power, privacy and the theme picker" width="100%">
      <h3>System</h3>
      CPU and GPU load and temperature, memory, battery, and a warning while an app is using the microphone. Themes and eyes live here.
    </td>
  </tr>
</table>

## Themes

<img src="screenshots/themes.jpg" alt="The Music tab in seven themes: Glass large on top, then Midnight, Outline, Forest, Ocean, Ember and Retro" width="100%">

**Glass** (top) blurs and bends whatever is behind it. Below it, left to right: **Midnight** (the default, solid black), **Outline**, **Forest**, **Ocean**, **Ember** and **Retro**.

## Install

You need GNOME Shell 42, and `python3` for the Claude tab. If `node` is present, `deploy.sh` checks the sources and runs the tests before installing.

```bash
git clone https://github.com/ebrahimabdelghfar/dynamic_island_Ubuntu.git
cd dynamic_island_Ubuntu
./deploy.sh --copy
```

On X11 the shell reloads by itself. On Wayland, log out and back in. The script also installs the bundled KFGQPC Hafs font into `~/.local/share/fonts`.

| Command | What it does |
| --- | --- |
| `./deploy.sh --copy` | Installs a standalone copy |
| `./deploy.sh` | Links this folder instead, so edits apply on reload |
| `./deploy.sh --zip` | Builds a shareable `.shell-extension.zip` |
| `./deploy.sh --uninstall` | Disables and removes the extension |

## Configuration

Settings live in `~/.config/dynamic-island/config.json`. Most are set from the hub itself; prayer location can be overridden by hand:

```json
{
  "theme": "midnight",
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
| `eyeMood` | `auto`, `calm`, `happy`, `focused`, `curious`, `playful`, `sleepy`, `alert`, or `off` |

## Privacy

- Prayer times, the clipboard evaluator, system stats and the downloads shelf all run locally.
- The Claude tab reads the Claude Code login on this machine (`~/.claude/.credentials.json`) and sends the token **only** to `api.anthropic.com`. Without a subscription login it shows token counts alone.
- No telemetry.

## Development

```bash
./deploy.sh          # symlinked install, so edits take effect on reload
node test_helpers.js # unit tests for the pure helpers
```

| File | Purpose |
| --- | --- |
| `extension.js` | Capsule, hub tabs, animation and system integrations |
| `eyes.js` | How the companion eyes move and are drawn; no Shell imports, covered by `test_helpers.js` |
| `helpers.js` | Pure helpers (math evaluation, springs, formatting), covered by `test_helpers.js` |
| `prayer.js` | Offline prayer-time calculation and timezone presets |
| `claude_usage.py` | Fetches Claude plan usage and token totals |
| `stylesheet.css` | Themes and layout |
| `screenshots/` | README images (not shipped in the extension package) |

## Credits

- Qur'an text is set in KFGQPC Hafs, under its own license: [`fonts/KFGQPC-LICENSE.txt`](fonts/KFGQPC-LICENSE.txt).
- Bluetooth device art: [Microsoft Fluent Emoji](https://github.com/microsoft/fluentui-emoji) (MIT), and earbuds from [Streamline](https://github.com/webalys-hq/streamline-vectors) Plump Color (CC BY 4.0, recoloured). See [`icons/devices/CREDITS.txt`](icons/devices/CREDITS.txt).
- Interface icons: [Phosphor](https://github.com/phosphor-icons/core) (MIT, see [`icons/ui/LICENSE.txt`](icons/ui/LICENSE.txt)).
- Site logos and the Claude mark: [Simple Icons](https://github.com/simple-icons/simple-icons) (CC0). They are trademarks of their owners.

<sub>Screenshots are captured from the extension itself. The tracks, files, notifications and usage figures in them are demo content.</sub>
