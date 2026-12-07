# Dynamic Island for Linux (GNOME Shell 42)

A Nova-style floating glass capsule for Linux GNOME Shell, GPU-shaded with damped spring physics.

## Features
- **Compact & Expanded Glass Capsule:** Click the top pill (or hover when music is playing) to morph smoothly into the 5-tab Nova Hub. Right-click the idle pill to toggle GNOME's calendar/notification shade.
- **Nova Eyes Companion:** Subtle eyes in the compact pill that blink and follow your cursor nearby (toggleable in System → Eyes).
- **Music + Live Volume:** Album art, live 5-bar accent waveform, clickable seek bar, MPRIS transport controls, two-finger swipe to skip tracks, and an inline PulseAudio/PipeWire volume slider.
- **Quick App Launcher:** One-click access to your pinned GNOME favorite apps.
- **Smart Clipboard & Download Shelf:** Automatically evaluates copied math expressions (`(1500 - 200) * 15%`), previews copied hex colors (`#ff6b6b`), offers one-click **Open** for copied URLs, and monitors `~/Downloads`.
- **Prayer Times & KFGQPC Hafs Reminders:** Offline astronomical prayer schedule (auto-detected from system timezone, customizable via `~/.config/dynamic-island/config.json`), live next-prayer countdown, configurable pre-Adhan heads-up (`5m/10m/15m/Off`), and periodic Qur'an verses, Dhikr, and Du'a in authentic **KFGQPC Hafs V3** script (`5m/15m/30m/60m/Off`, pauses while hovered).
- **Focus Timer & Wellness:** `5m / 15m / 25m / 45m` countdown with live compact pill timer, completion celebration banner, and optional 20-20-20 eye/water reminders.
- **Privacy & Live System Stats:** Real-time microphone recording alerts (via Gvc/PulseAudio), live CPU % & temp, GPU usage & temp, RAM, Battery readout, notifications, OSD volume/brightness bars, and power/network alerts.
- **7 GPU Themes:** Glass, Midnight, Outline, Forest, Ocean, Ember, Retro — persisted in `~/.config/dynamic-island/config.json`.

## Deploy on Linux

```bash
chmod +x deploy.sh
./deploy.sh          # symlink for live dev, enable, and reload (X11)
./deploy.sh --copy   # standalone copy install into ~/.local/share/gnome-shell/extensions/
./deploy.sh --zip    # build distributable .shell-extension.zip package
./deploy.sh --uninstall
```
