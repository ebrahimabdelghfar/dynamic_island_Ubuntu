'use strict';
// Dynamic Island for GNOME Shell 42 (Linux).
// GPU-shaded floating glass capsule at top centre with damped spring physics:
//   idle (time, date, cursor-tracking eyes, live badges)
//   media (compact cover + time + accent waveform)
//   hub (expanded capsule: Music + Volume, Apps, Shelf/Clipboard, Focus, System/Themes)
//   smart (clipboard math/color/URL actions, downloads, mic privacy, focus celebration)
//   notif (incoming notification banner) · event (power/network) · osd (volume/brightness)

const { Clutter, Gio, GLib, GObject, Graphene, Meta, NM, Pango, Shell, St, GdkPixbuf, UPowerGlib: UPower } = imports.gi;
const Cairo = imports.cairo;
const Main = imports.ui.main;
const Mpris = imports.ui.mpris;
const MessageTray = imports.ui.messageTray;
const AppFavorites = imports.ui.appFavorites;
const Volume = imports.ui.status.volume;
const ExtensionUtils = imports.misc.extensionUtils;
const { loadInterfaceXML } = imports.misc.fileUtils;

const Me = ExtensionUtils.getCurrentExtension();
const {
    THEMES,
    THEME_ORDER,
    EYE_MOODS,
    EYE_MOOD_ORDER,
    resolveEyeMood,
    tabIndicatorTarget,
    classifyClipboard,
    formatDuration,
    formatBytes,
    formatTokens,
    formatSpan,
    parseProcStatLine,
    cpuPercent,
    parseMemInfo,
    parseMilliTemp,
    parseNvidiaSmi,
    stepSpring,
} = Me.imports.helpers;

const {
    PRAYER_METHODS,
    PRAYER_LIST,
    REMEMBRANCES,
    guessLocationFromTz,
    computePrayerTimes,
    formatClock12,
    formatCountdownHms,
    toArabicDigits,
    getNextPrayer,
} = Me.imports.prayer;

const PowerProxy = Gio.DBusProxy.makeProxyWrapper(loadInterfaceXML('org.freedesktop.UPower.Device'));

const TOP = 4;
const COMPACT_H = 30;
const MAX_RADIUS = 28;
// Fixed GPU drawing canvas; exceeds largest expanded hub + spring overshoot.
const CANVAS_W = 620;
const CANVAS_H = 320;
const FAITH_MS = 11000;
const ADHAN_MS = 16000;
const DHIKR_PACES = [5, 15, 30, 60, 0];
const HEADSUP_OPTS = [10, 15, 5, 0];
const SPRING_OMEGA = 17.5;
const ZETA_GROW = 0.74;
const ZETA_SHRINK = 0.88;
const BAR_PERIODS = [170, 215, 190, 235, 180];
const NOTIF_MS = 5000;
const SMART_MS = 5000;
const OSD_MS = 1500;
const EVENT_MS = 3000;
const PEEK_MS = 3500;
const WELLNESS_SEC = 20 * 60;
const GLANCE_MS = 5000;
const NOTIF_HISTORY_MAX = 30;
const CLAUDE_GICON = Gio.FileIcon.new(Gio.File.new_for_path(
    GLib.build_filenamev([Me.path, 'icons', 'claude-symbolic.svg'])));
const GREEN = '#34c759';
const RED = '#ff453a';
const BLUE = '#38bdf8';
const AMBER = '#f59e0b';
const LOW_LEVELS = [20, 10, 5];
const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const SKIPPED_MIC_APPS = ['org.gnome.VolumeControl', 'org.PulseAudio.pavucontrol'];
const TEMP_DL_RE = /\.(crdownload|part|tmp|download)$/i;

// shortcut: cover cache is never pruned; files are small thumbnails, add LRU cap if needed.
const ART_CACHE = GLib.build_filenamev([GLib.get_user_cache_dir(), 'dynamic-island']);
const CONFIG_DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'dynamic-island']);
const CONFIG_FILE = GLib.build_filenamev([CONFIG_DIR, 'config.json']);

const BROWSER_RE = /chrom|firefox|edge|brave|opera|vivaldi/i;
const HOST_RE = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/\S*)?$/i;
const SITES = [
    [/mail\.google\./, 'Gmail'],
    [/calendar\.google\./, 'Google Calendar'],
    [/chat\.google\./, 'Google Chat'],
    [/meet\.google\./, 'Google Meet'],
    [/whatsapp\./, 'WhatsApp'],
    [/telegram\.|t\.me$/, 'Telegram'],
    [/teams\.(microsoft|live|cloud\.microsoft)/, 'Teams'],
    [/outlook\.(office|live|cloud)|office\.com/, 'Outlook'],
    [/slack\.com/, 'Slack'],
    [/discord\.com/, 'Discord'],
    [/messenger\.com|facebook\.com/, 'Messenger'],
    [/linkedin\.com/, 'LinkedIn'],
    [/github\.com/, 'GitHub'],
    [/notion\.so/, 'Notion'],
];

const siteName = line => {
    const host = line.replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/:]/)[0];
    return SITES.find(([re]) => re.test(host))?.[1] ?? host;
};

const appByName = name => {
    if (!name)
        return null;
    const n = name.toLowerCase();
    const same = a => a === n || n.startsWith(`${a} `) || a.startsWith(`${n} `);
    const appSys = Shell.AppSystem.get_default();
    for (const group of Shell.AppSystem.search(name.split(' ')[0])) {
        for (const id of group) {
            const app = appSys.lookup_app(id);
            if (app && same(app.get_name().toLowerCase()))
                return app;
        }
    }
    return null;
};

const icon = (name, style = '') => new St.Icon({ icon_name: name, style_class: style });
const label = (style, text = '') => new St.Label({ style_class: style, text, y_align: Clutter.ActorAlign.CENTER });

function accentFromPixbuf(pb) {
    const px = pb.get_pixels(), n = pb.get_n_channels(), rs = pb.get_rowstride();
    let r = 0, g = 0, b = 0, c = 0;
    for (let y = 0; y < pb.get_height(); y++) {
        for (let x = 0; x < pb.get_width(); x++) {
            const i = y * rs + x * n;
            r += px[i]; g += px[i + 1]; b += px[i + 2]; c++;
        }
    }
    const k = 235 / Math.max(r / c, g / c, b / c, 1);
    return `rgb(${Math.round(r / c * k)},${Math.round(g / c * k)},${Math.round(b / c * k)})`;
}

// GPU-shaded glass capsule: SDF rounded rect + top specular sheen + crisp hairline rim.
const PILL_DECLARATIONS = `
uniform vec2 canvas;
uniform vec4 pill;
uniform float radius;
uniform vec4 fill_rgba;
uniform vec4 rim_rgba;
uniform vec4 glow_rgba;
uniform float rim_w;
`;
const PILL_CODE = `
// Offscreen FBO is padded by Clutter (_clutter_actor_box_enlarge_for_effects):
// it spans actor-local [-2, canvas + 1], so map texcoords back to actor pixels.
vec2 p = cogl_tex_coord_in[0].xy * (canvas + 3.0) - 2.0;
vec2 hs = pill.zw * 0.5;
vec2 q = abs(p - vec2(pill.x, pill.y + hs.y)) - hs + radius;
float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
float mask = 1.0 - smoothstep(-0.6, 0.6, d);
float topGrad = clamp(1.0 - ((p.y - pill.y) / max(pill.w, 1.0)) * 2.2, 0.0, 1.0);
float sheen = topGrad * topGrad * glow_rgba.a;
float rim = (1.0 - smoothstep(0.0, rim_w, abs(d + rim_w * 0.72))) * rim_rgba.a;
vec3 baseRgb = fill_rgba.rgb + glow_rgba.rgb * sheen;
vec3 rgb = mix(baseRgb, rim_rgba.rgb, rim);
float alpha = clamp(fill_rgba.a + rim * (1.0 - fill_rgba.a), 0.0, 1.0) * mask;
cogl_color_out = vec4(rgb * alpha, alpha);
`;

const PillEffect = GObject.registerClass(
class PillEffect extends Shell.GLSLEffect {
    _init() {
        super._init();
        this._canvasLoc = this.get_uniform_location('canvas');
        this._pillLoc = this.get_uniform_location('pill');
        this._radiusLoc = this.get_uniform_location('radius');
        this._fillLoc = this.get_uniform_location('fill_rgba');
        this._rimLoc = this.get_uniform_location('rim_rgba');
        this._glowLoc = this.get_uniform_location('glow_rgba');
        this._rimWLoc = this.get_uniform_location('rim_w');
        this._pillVal = [0, 0, 0, 0];
        this._radVal = [0];
        this.set_uniform_float(this._canvasLoc, 2, [CANVAS_W, CANVAS_H]);
        this.setTheme(THEMES.glass);
    }

    vfunc_build_pipeline() {
        this.add_glsl_snippet(Shell.SnippetHook.FRAGMENT, PILL_DECLARATIONS, PILL_CODE, true);
    }

    setTheme(theme) {
        const t = theme || THEMES.glass;
        this.set_uniform_float(this._fillLoc, 4, t.fill);
        this.set_uniform_float(this._rimLoc, 4, t.rim);
        this.set_uniform_float(this._glowLoc, 4, t.glow);
        this.set_uniform_float(this._rimWLoc, 1, [t.rimWidth || 1.0]);
        this.queue_repaint();
    }

    setPill(cx, top, w, h, r) {
        const p = this._pillVal;
        p[0] = cx; p[1] = top; p[2] = w; p[3] = h;
        this._radVal[0] = r;
        this.set_uniform_float(this._pillLoc, 4, p);
        this.set_uniform_float(this._radiusLoc, 1, this._radVal);
        this.queue_repaint();
    }
});

const Island = GObject.registerClass(
class Island extends St.Widget {
    _init() {
        super._init({ style_class: 'di-island-root', width: CANVAS_W, height: CANVAS_H });
        this._sw = { pos: 0, vel: 0 };
        this._sh = { pos: 0, vel: 0 };
        this._target = { w: 0, h: 0 };
        this._zeta = { w: ZETA_GROW, h: ZETA_GROW };
        this._lastW = -1;
        this._lastH = -1;

        this._view = null;
        this._activeTab = 'music';
        this._hubOpen = false;
        this._pinned = false;
        this._peek = false;
        this._placed = false;

        this._players = new Map();
        this._player = null;
        this._notification = null;
        this._smart = null;
        this._faith = null;
        this._faithStartedAt = 0;
        this._faithRemMs = 0;
        this._faithTotalMs = FAITH_MS;
        this._remIndex = Math.floor(Math.random() * REMEMBRANCES.length);
        this._prayerDateKey = null;
        this._prayerTimes = null;
        this._firedPrayerAlerts = new Set();
        this._prayerAlertInterval = 0;
        this._prayerTickInterval = 0;
        this._dhikrInterval = 0;
        this._event = false;
        this._osd = false;

        this._timers = {};
        this._cancellable = new Gio.Cancellable();
        this._accentCache = new Map();
        this._imageCache = new Set();
        this._appCache = new Map();
        this._artDirReady = false;
        this._posBase = 0;
        this._posAt = 0;
        this._rate = 1;
        this._activeBars = null;

        this._config = this._loadConfig();
        this._clipHistory = [];
        this._lastSelfCopy = null;
        this._downloads = [];
        this._micApps = [];

        this._focusTotalSec = (this._config.focusMin || 25) * 60;
        this._focusRemSec = this._focusTotalSec;
        this._focusRunning = false;
        this._focusSessions = 0;
        this._focusInterval = 0;
        this._wellnessInterval = 0;
        this._eyeInterval = 0;
        this._blinkTimeout = 0;
        this._sysInterval = 0;
        this._prevCpu = null;
        this._cpuPct = null;
        this._cpuTemp = null;
        this._cpuTempPath = undefined;
        this._gpuSource = undefined;
        this._gpuBusy = false;
        this._tabIndLater = 0;
        this._tabAnimGen = 0;
        this._notifHistory = [];
        this._claudeUsage = null;
        this._claudeInterval = 0;
        this._glance = null;
        this._glanceIdx = 0;
        this._glancePrevCpu = null;
        this._tabAnimActive = false;

        this._bg = new St.Widget({ style_class: 'di-pill', width: CANVAS_W, height: CANVAS_H });
        this._pill = new PillEffect();
        this._bg.add_effect(this._pill);
        this.add_child(this._bg);

        this._views = {
            idle: this._buildIdle(),
            media: this._buildMedia(),
            hub: this._buildHub(),
            faith: this._buildFaith(),
            smart: this._buildSmart(),
            notif: this._buildNotif(),
            event: this._buildEvent(),
            osd: this._buildOsd(),
        };

        // Fixed size so morphing never relayouts or crushes outgoing views; root clip bounds picking.
        this._pad = new St.Widget({
            reactive: true, track_hover: true,
            x: 16, y: TOP, width: CANVAS_W - 32, height: CANVAS_H - TOP,
            layout_manager: new Clutter.BinLayout(),
        });
        this.add_child(this._pad);
        for (const v of Object.values(this._views)) {
            v.set({
                pivot_point: new Graphene.Point({ x: 0.5, y: 0 }),
                x_expand: true, y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.START,
            });
            v.hide();
            this._pad.add_child(v);
        }

        // Static hit proxy tracked by LayoutManager for X11 input region.
        this._hit = new Clutter.Actor();

        global.display.connectObject('in-fullscreen-changed', () => {
            this.visible = !Main.layoutManager.primaryMonitor?.inFullscreen;
            this._syncBars();
            this._syncProgressPoll();
            this._syncEyesPoll();
        }, this);
        Shell.AppSystem.get_default().connectObject('installed-changed', () => {
            this._appCache.clear();
            this._rebuildAppsGrid();
        }, this);
        AppFavorites.getAppFavorites().connectObject('changed', () => this._rebuildAppsGrid(), this);

        this._pad.connect('notify::hover', () => this._onHover());
        this._pad.connect('button-release-event', (_a, e) => this._onClick(e));
        this._pad.connect('scroll-event', (_a, e) => this._onScroll(e));
        this.connect('destroy', () => this._onDestroy());

        const dateMenu = Main.panel.statusArea.dateMenu;
        dateMenu._clock.connectObject('notify::clock', () => this._syncClock(), this);
        dateMenu._indicator.connectObject('notify::visible', () => this._syncClock(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._resize(true), this);

        this._applyTheme(this._config.theme, false);
        this._watchPlayers();
        this._watchPower();
        this._watchNetwork();
        this._watchMixer();
        this._watchClipboard();
        this._watchDownloads();
        this._rebuildAppsGrid();
        this._syncWellness();
        this._initPrayer();
    }

    // ---- config ----------------------------------------------------------

    _detectTimezoneName() {
        try {
            const [ok, bytes] = GLib.file_get_contents('/etc/timezone');
            if (ok) {
                const tz = imports.byteArray.toString(bytes).trim();
                if (tz)
                    return tz;
            }
        } catch (_e) {}
        try {
            const link = GLib.file_read_link('/etc/localtime');
            const m = link.match(/zoneinfo\/(.+)$/);
            if (m)
                return m[1];
        } catch (_e) {}
        return 'Africa/Cairo';
    }

    _loadConfig() {
        const loc = guessLocationFromTz(this._detectTimezoneName());
        const defaults = {
            theme: 'glass',
            eyeMood: 'auto',
            wellness: false,
            focusMin: 25,
            dhikrEveryMin: 15,
            adhanHeadsUpMin: 10,
            prayerCity: loc.city,
            prayerLat: loc.lat,
            prayerLng: loc.lng,
            prayerMethod: loc.method,
        };
        try {
            const [ok, bytes] = GLib.file_get_contents(CONFIG_FILE);
            if (ok) {
                const parsed = JSON.parse(imports.byteArray.toString(bytes));
                if (parsed && typeof parsed === 'object') {
                    const eyeMood = EYE_MOOD_ORDER.includes(parsed.eyeMood)
                        ? parsed.eyeMood
                        : parsed.eyes === false ? 'off' : defaults.eyeMood;
                    return {
                        theme: THEMES[parsed.theme] ? parsed.theme : defaults.theme,
                        eyeMood,
                        wellness: typeof parsed.wellness === 'boolean' ? parsed.wellness : defaults.wellness,
                        focusMin: [5, 15, 25, 45].includes(parsed.focusMin) ? parsed.focusMin : defaults.focusMin,
                        dhikrEveryMin: DHIKR_PACES.includes(parsed.dhikrEveryMin) ? parsed.dhikrEveryMin : defaults.dhikrEveryMin,
                        adhanHeadsUpMin: HEADSUP_OPTS.includes(parsed.adhanHeadsUpMin) ? parsed.adhanHeadsUpMin : defaults.adhanHeadsUpMin,
                        prayerCity: typeof parsed.prayerCity === 'string' && parsed.prayerCity ? parsed.prayerCity : defaults.prayerCity,
                        prayerLat: typeof parsed.prayerLat === 'number' && Number.isFinite(parsed.prayerLat) ? parsed.prayerLat : defaults.prayerLat,
                        prayerLng: typeof parsed.prayerLng === 'number' && Number.isFinite(parsed.prayerLng) ? parsed.prayerLng : defaults.prayerLng,
                        prayerMethod: PRAYER_METHODS[parsed.prayerMethod] ? parsed.prayerMethod : defaults.prayerMethod,
                    };
                }
            }
        } catch (_e) {}
        return defaults;
    }

    _saveConfig() {
        try {
            GLib.mkdir_with_parents(CONFIG_DIR, 0o700);
            const data = new GLib.Bytes(JSON.stringify(this._config, null, 2));
            Gio.File.new_for_path(CONFIG_FILE).replace_contents_bytes_async(
                data, null, false, Gio.FileCreateFlags.NONE, this._cancellable, () => {});
        } catch (e) {
            log(`dynamic-island: save config failed: ${e.message}`);
        }
    }

    _applyTheme(id, save = true) {
        const theme = THEMES[id] || THEMES.glass;
        this._config.theme = theme.id;
        this._pill.setTheme(theme);
        if (this._themeButtons) {
            for (const [tid, btn] of Object.entries(this._themeButtons)) {
                if (tid === theme.id)
                    btn.add_style_class_name('di-theme-active');
                else
                    btn.remove_style_class_name('di-theme-active');
            }
        }
        if (save)
            this._saveConfig();
    }

    // ---- view builders ---------------------------------------------------

    _box(style, vertical = false) {
        return new St.BoxLayout({
            style_class: style ?? '', vertical,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        });
    }

    _bars(count = 5) {
        const box = this._box('di-bars');
        for (let i = 0; i < count; i++) {
            const bar = new St.Widget({ style_class: 'di-bar', scale_y: 0.3 });
            bar.set_pivot_point(0.5, 0.5);
            box.add_child(bar);
        }
        return box;
    }

    _art(style) {
        const bin = new St.Bin({ style_class: style, y_align: Clutter.ActorAlign.CENTER });
        bin.set_child(icon('audio-x-generic-symbolic', 'di-dim'));
        return bin;
    }

    _buildEyes() {
        const nowUs = GLib.get_monotonic_time();
        this._eyeState = {
            gx: 0, gy: 0,
            upperL: 0.08, upperR: 0.08,
            lower: 0.04,
            slant: 0.0,
            pupilScale: 1.0,
            irisR: 0.22, irisG: 0.52, irisB: 0.72,
            mood: 'calm',
            ambientMood: 'calm',
            nextAmbientAt: nowUs + 45e6,
            happyUntil: 0,
            saccadeX: 0, saccadeY: 0,
            nextSaccadeAt: nowUs + 2.4e6,
            blinkPhase: 'open',
            blinkElapsed: 0,
            blinkDur: 0.08,
            blinkWink: 0, // 0 = both eyes, -1 = left wink, 1 = right wink
            doubleBlink: false,
            nextBlinkAt: nowUs + 3.2e6,
            lastTickUs: nowUs,
            phaseTime: 0,
        };
        this._eyesCanvas = new St.DrawingArea({
            style_class: 'di-eyes-canvas',
            width: 38,
            height: 22,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._eyesCanvas.connect('repaint', area => this._drawEyes(area));
        return this._eyesCanvas;
    }

    _buildIdle() {
        const v = this._box('di-idle');
        this._idleTime = label('di-clock');
        this._idleTime.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._idleDate = label('di-date di-dim');
        this._idleDate.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

        this._eyesWrap = this._buildEyes();
        this._eyesWrap.visible = this._config.eyeMood !== 'off';

        this._idleTimerChip = label('di-pill-timer', '');
        this._idleTimerChip.visible = false;

        this._idleMicDot = new St.Widget({
            style_class: 'di-privacy-dot', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._dot = new St.Widget({
            style_class: 'di-dot', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });

        // Glance: rotating one-line summary of another tab (see _nextGlance).
        this._glanceIcon = new St.Icon({ style_class: 'di-glance-icon', y_align: Clutter.ActorAlign.CENTER });
        this._glanceText = label('di-glance-text');
        this._glanceText.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._glanceBox = this._box('di-glance');
        this._glanceBox.add_child(this._glanceIcon);
        this._glanceBox.add_child(this._glanceText);
        this._glanceBox.visible = false;

        this._idleMain = this._box('di-idle-main');
        this._idleMain.add_child(this._idleTime);
        this._idleMain.add_child(this._idleDate);
        this._idleMain.add_child(this._glanceBox);

        v.add_child(this._idleMain);
        v.add_child(this._eyesWrap);
        v.add_child(this._idleTimerChip);
        v.add_child(this._idleMicDot);
        v.add_child(this._dot);
        return v;
    }

    _buildMedia() {
        const v = this._box('di-media');
        this._artSmall = this._art('di-art-small');
        this._mediaTitleSmall = label('di-media-compact-title');
        this._mediaTitleSmall.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._mediaTimerChip = label('di-pill-timer', '');
        this._mediaTimerChip.visible = false;
        this._mediaMicDot = new St.Widget({
            style_class: 'di-privacy-dot', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._barsSmall = this._bars(5);
        v.add_child(this._artSmall);
        v.add_child(this._mediaTitleSmall);
        v.add_child(this._mediaTimerChip);
        v.add_child(this._mediaMicDot);
        v.add_child(this._barsSmall);
        return v;
    }

    // Expanded hub capsule (animated segmented tabs + clock + active tab page).
    _buildHub() {
        const v = this._box('di-hub', true);

        // ---- Top header bar ----
        const header = this._box('di-hub-header');
        header.x_align = Clutter.ActorAlign.FILL;

        // Segmented tab bar with sliding pill indicator
        const tabWrap = new St.Widget({
            style_class: 'di-tabs',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.BinLayout(),
        });
        this._tabIndicator = new St.Widget({
            style_class: 'di-tab-indicator',
            // Clutter.BinLayout forces CENTER alignment unless expand is true on each axis.
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.FILL,
            visible: false,
        });
        this._tabRow = this._box('di-tabs-row');
        this._tabRow.x_expand = true;
        this._tabRow.y_expand = true;
        this._tabRow.x_align = Clutter.ActorAlign.START;
        this._tabRow.y_align = Clutter.ActorAlign.FILL;
        tabWrap.add_child(this._tabIndicator);
        tabWrap.add_child(this._tabRow);

        this._tabOrder = [];
        this._tabButtons = {};
        const tabDefs = [
            ['music', 'audio-x-generic-symbolic', 'Music'],
            ['apps', 'view-app-grid-symbolic', 'Apps'],
            ['shelf', 'folder-download-symbolic', 'Shelf'],
            ['prayer', 'weather-clear-night-symbolic', 'Prayer'],
            ['focus', 'alarm-symbolic', 'Focus'],
            ['claude', CLAUDE_GICON, 'Claude'],
            ['notifs', 'preferences-system-notifications-symbolic', 'Alerts'],
            ['system', 'utilities-system-monitor-symbolic', 'System'],
        ];
        for (const [id, iconName, title] of tabDefs) {
            this._tabOrder.push(id);
            const inner = this._box('di-tab-inner');
            const ic = typeof iconName === 'string' ? icon(iconName, 'di-tab-icon')
                : new St.Icon({ gicon: iconName, style_class: 'di-tab-icon' });
            ic.set_pivot_point(0.5, 0.5);
            const lbl = label('di-tab-label', title);
            lbl.x_align = Clutter.ActorAlign.START;
            lbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            lbl.clutter_text.line_wrap = false;
            lbl.clutter_text.single_line_mode = true;
            const lblBox = new St.Bin({
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.CENTER,
                clip_to_allocation: true,
                child: lbl,
            });
            const dot = new St.Widget({
                style_class: 'di-tab-badge', y_align: Clutter.ActorAlign.START, visible: false,
            });
            inner.add_child(ic);
            inner.add_child(lblBox);
            inner.add_child(dot);
            const btn = new St.Button({ style_class: 'di-tab', child: inner, can_focus: true });
            btn.connect('clicked', () => this._selectTab(id));
            btn.connect('notify::allocation', () => {
                if (this._activeTab === id)
                    this._queueTabIndicatorSync();
            });
            this._tabRow.add_child(btn);
            this._tabButtons[id] = { btn, ic, lbl, lblBox, dot };
        }

        // Right: stacked time + date (clicks toggle GNOME calendar) + pin + close
        const rightGroup = this._box('di-hub-right');
        const clockBtn = new St.Button({ style_class: 'di-hub-clock-btn', can_focus: true });
        const clockStack = this._box('di-hub-clock-stack', true);
        clockStack.x_align = Clutter.ActorAlign.END;
        this._hubTime = label('di-hub-time');
        this._hubTime.x_align = Clutter.ActorAlign.END;
        this._hubDate = label('di-hub-date di-dim');
        this._hubDate.x_align = Clutter.ActorAlign.END;
        clockStack.add_child(this._hubTime);
        clockStack.add_child(this._hubDate);
        clockBtn.set_child(clockStack);
        clockBtn.connect('clicked', () => {
            this._collapseHub();
            Main.panel.statusArea.dateMenu.menu.toggle();
        });

        this._pinBtn = new St.Button({
            style_class: 'di-icon-btn', child: icon('view-pin-symbolic', 'di-mini-icon'), can_focus: true,
        });
        this._pinBtn.connect('clicked', () => {
            this._pinned = !this._pinned;
            this._syncPinButton();
        });

        const closeBtn = new St.Button({
            style_class: 'di-icon-btn', child: icon('window-close-symbolic', 'di-mini-icon'), can_focus: true,
        });
        closeBtn.connect('clicked', () => this._collapseHub());

        rightGroup.add_child(clockBtn);
        rightGroup.add_child(this._pinBtn);
        rightGroup.add_child(closeBtn);

        header.add_child(tabWrap);
        header.add_child(rightGroup);
        v.add_child(header);

        // ---- Tab body container ----
        this._tabPages = {
            music: this._buildTabMusic(),
            apps: this._buildTabApps(),
            shelf: this._buildTabShelf(),
            prayer: this._buildTabPrayer(),
            focus: this._buildTabFocus(),
            claude: this._buildTabClaude(),
            notifs: this._buildTabNotifs(),
            system: this._buildTabSystem(),
        };
        this._tabStack = new St.Widget({
            style_class: 'di-hub-body',
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            layout_manager: new Clutter.BinLayout(),
        });
        for (const page of Object.values(this._tabPages)) {
            page.x_expand = true;
            page.x_align = Clutter.ActorAlign.FILL;
            page.hide();
            this._tabStack.add_child(page);
        }
        v.add_child(this._tabStack);

        this._selectTab('music', false);
        return v;
    }

    _buildTabMusic() {
        const root = this._box('di-tab-music');
        root.x_align = Clutter.ActorAlign.FILL;

        // Left: large rounded album artwork (click raises player)
        const artWrap = new St.Widget({
            style_class: 'di-art-wrap', reactive: true, y_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.BinLayout(),
        });
        this._artBig = this._art('di-art-big');
        this._artBig.set({ x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START });
        artWrap.add_child(this._artBig);
        artWrap.connect('button-release-event', () => {
            this._player?.raise();
            return Clutter.EVENT_STOP;
        });

        // Right column: title+bars / seek bar / transport + inline volume
        const col = this._box('di-music-col', true);
        col.x_expand = true;
        col.x_align = Clutter.ActorAlign.FILL;

        const topRow = this._box('di-music-top');
        topRow.x_align = Clutter.ActorAlign.FILL;
        const meta = this._box('di-music-meta', true);
        meta.x_expand = true;
        meta.x_align = Clutter.ActorAlign.FILL;
        this._title = label('di-title', 'Nothing playing');
        this._title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const byline = this._box('di-byline');
        byline.x_align = Clutter.ActorAlign.START;
        this._playerBadge = new St.Icon({
            style_class: 'di-player-badge', visible: false, y_align: Clutter.ActorAlign.CENTER,
        });
        this._artist = label('di-sub di-dim', 'Play audio in Spotify, browser or VLC');
        this._artist.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        byline.add_child(this._playerBadge);
        byline.add_child(this._artist);
        meta.add_child(this._title);
        meta.add_child(byline);

        this._barsBig = this._bars(5);
        topRow.add_child(meta);
        topRow.add_child(this._barsBig);

        // Seek row
        this._progress = this._box('di-progress');
        this._progress.x_align = Clutter.ActorAlign.FILL;
        this._elapsed = label('di-time di-dim', '0:00');
        this._remaining = label('di-time di-dim', '-0:00');
        this._seekHit = new St.Bin({
            style_class: 'di-seek-hit', reactive: true, track_hover: true,
            x_expand: true, y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.FILL,
        });
        this._seekTrack = new St.Widget({
            style_class: 'di-seek-track', x_expand: true,
            layout_manager: new Clutter.BinLayout(),
            pivot_point: new Graphene.Point({ x: 0.5, y: 0.5 }),
        });
        this._seekFill = new St.Widget({
            style_class: 'di-seek-fill', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            pivot_point: new Graphene.Point({ x: 0, y: 0.5 }), scale_x: 0,
        });
        this._seekTrack.add_child(this._seekFill);
        this._seekHit.set_child(this._seekTrack);
        this._seekHit.connect('button-release-event', (actor, e) => this._seekTo(actor, e));
        this._seekHit.connect('notify::hover', () => this._seekTrack.ease({
            scale_y: this._seekHit.hover ? 1.75 : 1,
            duration: 140, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        }));
        this._progress.add_child(this._elapsed);
        this._progress.add_child(this._seekHit);
        this._progress.add_child(this._remaining);

        // Bottom row: transport controls + live Linux volume slider
        const bottomRow = this._box('di-music-bottom');
        bottomRow.x_align = Clutter.ActorAlign.FILL;

        const ctl = (name, cb, extra = '') => {
            const b = new St.Button({ style_class: `di-ctl ${extra}`, child: icon(name), can_focus: true });
            b.connect('clicked', () => this._player && cb(this._player));
            return b;
        };
        const controls = this._box('di-controls');
        this._prevBtn = ctl('media-skip-backward-symbolic', p => p.previous());
        this._playBtn = ctl('media-playback-start-symbolic', p => p.playPause(), 'di-play');
        this._nextBtn = ctl('media-skip-forward-symbolic', p => p.next());
        controls.add_child(this._prevBtn);
        controls.add_child(this._playBtn);
        controls.add_child(this._nextBtn);

        const volBox = this._box('di-vol-box');
        volBox.x_expand = true;
        volBox.x_align = Clutter.ActorAlign.END;
        this._volMuteBtn = new St.Button({
            style_class: 'di-vol-btn', child: icon('audio-volume-medium-symbolic', 'di-vol-icon'), can_focus: true,
        });
        this._volMuteBtn.connect('clicked', () => this._toggleMute());
        this._volHit = new St.Bin({
            style_class: 'di-vol-hit', reactive: true, track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._volTrack = new St.Widget({
            style_class: 'di-vol-track', layout_manager: new Clutter.BinLayout(),
            pivot_point: new Graphene.Point({ x: 0.5, y: 0.5 }),
        });
        this._volFill = new St.Widget({
            style_class: 'di-vol-fill', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            pivot_point: new Graphene.Point({ x: 0, y: 0.5 }), scale_x: 0.5,
        });
        this._volTrack.add_child(this._volFill);
        this._volHit.set_child(this._volTrack);
        this._volHit.connect('button-release-event', (actor, e) => this._setVolumeFromClick(actor, e));
        this._volHit.connect('scroll-event', (_a, e) => this._stepVolumeScroll(e));
        this._volHit.connect('notify::hover', () => this._volTrack.ease({
            scale_y: this._volHit.hover ? 1.5 : 1,
            duration: 120, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        }));
        this._volPct = label('di-vol-pct di-dim', '50%');

        volBox.add_child(this._volMuteBtn);
        volBox.add_child(this._volHit);
        volBox.add_child(this._volPct);

        bottomRow.add_child(controls);
        bottomRow.add_child(volBox);

        col.add_child(topRow);
        col.add_child(this._progress);
        col.add_child(bottomRow);

        root.add_child(artWrap);
        root.add_child(col);
        return root;
    }

    _buildTabApps() {
        const root = this._box('di-tab-apps', true);
        root.x_align = Clutter.ActorAlign.FILL;
        this._appsRow = this._box('di-apps-row');
        this._appsRow.x_align = Clutter.ActorAlign.FILL;
        root.add_child(this._appsRow);
        return root;
    }

    _rebuildAppsGrid() {
        if (!this._appsRow)
            return;
        this._appsRow.destroy_all_children();
        const favs = AppFavorites.getAppFavorites().getFavorites().slice(0, 7);
        if (favs.length === 0) {
            this._appsRow.add_child(label('di-empty di-dim', 'Pin favorite apps to your dock to launch them here.'));
            return;
        }
        for (const app of favs) {
            const tile = this._box('di-app-tile-inner', true);
            const ic = new St.Icon({ gicon: app.get_icon(), style_class: 'di-app-icon' });
            const nm = label('di-app-name', app.get_name());
            nm.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            tile.add_child(ic);
            tile.add_child(nm);
            const btn = new St.Button({ style_class: 'di-app-tile', child: tile, can_focus: true, x_expand: true });
            btn.connect('clicked', () => {
                app.activate();
                this._collapseHub();
            });
            this._appsRow.add_child(btn);
        }
    }

    _buildTabShelf() {
        const root = this._box('di-tab-shelf');
        root.x_align = Clutter.ActorAlign.FILL;

        const clipCol = this._box('di-shelf-col', true);
        clipCol.x_expand = true;
        clipCol.x_align = Clutter.ActorAlign.FILL;
        const clipHdr = this._box('di-shelf-hdr');
        clipHdr.x_align = Clutter.ActorAlign.FILL;
        clipHdr.add_child(icon('edit-paste-symbolic', 'di-shelf-hdr-icon'));
        const clipTitle = label('di-shelf-title', 'Clipboard');
        clipTitle.x_expand = true;
        clipHdr.add_child(clipTitle);
        this._clipList = this._box('di-shelf-list', true);
        this._clipList.x_align = Clutter.ActorAlign.FILL;
        clipCol.add_child(clipHdr);
        clipCol.add_child(this._clipList);

        const dlCol = this._box('di-shelf-col', true);
        dlCol.x_expand = true;
        dlCol.x_align = Clutter.ActorAlign.FILL;
        const dlHdr = this._box('di-shelf-hdr');
        dlHdr.x_align = Clutter.ActorAlign.FILL;
        dlHdr.add_child(icon('folder-download-symbolic', 'di-shelf-hdr-icon'));
        const dlTitle = label('di-shelf-title', 'Downloads');
        dlTitle.x_expand = true;
        const openDlBtn = new St.Button({
            style_class: 'di-link-btn', child: label('di-link-text', 'Open'), can_focus: true,
        });
        openDlBtn.connect('clicked', () => {
            const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);
            if (dir)
                Gio.AppInfo.launch_default_for_uri(GLib.filename_to_uri(dir, null), null);
            this._collapseHub();
        });
        dlHdr.add_child(dlTitle);
        dlHdr.add_child(openDlBtn);
        this._dlList = this._box('di-shelf-list', true);
        this._dlList.x_align = Clutter.ActorAlign.FILL;
        dlCol.add_child(dlHdr);
        dlCol.add_child(this._dlList);

        root.add_child(clipCol);
        root.add_child(dlCol);
        this._renderClipList();
        this._renderDownloadList();
        return root;
    }

    _buildTabPrayer() {
        const root = this._box('di-tab-prayer');
        root.x_align = Clutter.ActorAlign.FILL;

        // Left: 6-row prayer timetable + city/method caption
        const left = this._box('di-prayer-list-col', true);
        left.x_expand = true;
        left.x_align = Clutter.ActorAlign.FILL;

        this._prayerRows = {};
        for (const p of PRAYER_LIST) {
            const row = this._box('di-prayer-row');
            row.x_align = Clutter.ActorAlign.FILL;
            const timeLbl = label('di-prayer-time', '--:--');
            timeLbl.x_expand = true;
            timeLbl.x_align = Clutter.ActorAlign.START;
            const nameLbl = label('di-prayer-name', p.nameAr);
            nameLbl.x_align = Clutter.ActorAlign.END;
            row.add_child(timeLbl);
            row.add_child(nameLbl);
            left.add_child(row);
            this._prayerRows[p.key] = { row, timeLbl, nameLbl };
        }

        const methodInfo = PRAYER_METHODS[this._config.prayerMethod] || PRAYER_METHODS.egypt;
        this._prayerFooter = label('di-prayer-footer di-dim', `${this._config.prayerCity} · ${methodInfo.name}`);
        this._prayerFooter.x_align = Clutter.ActorAlign.END;
        this._prayerFooter.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        left.add_child(this._prayerFooter);

        // Right: Next Prayer hero card (emerald glass panel) + reminder pace controls
        const card = this._box('di-prayer-card', true);
        card.x_align = Clutter.ActorAlign.FILL;
        card.y_align = Clutter.ActorAlign.FILL;

        const nextTag = label('di-prayer-next-tag', 'الصلاة القادمة');
        nextTag.x_align = Clutter.ActorAlign.END;
        this._prayerNextName = label('di-prayer-next-name', 'الظهر');
        this._prayerNextName.x_align = Clutter.ActorAlign.END;
        this._prayerCountdown = label('di-prayer-countdown', '0:00:00');
        this._prayerCountdown.x_align = Clutter.ActorAlign.END;
        this._prayerNextAt = label('di-prayer-next-at di-dim', 'اليوم --:--');
        this._prayerNextAt.x_align = Clutter.ActorAlign.END;

        const ctrlRow = this._box('di-prayer-ctrls');
        ctrlRow.x_align = Clutter.ActorAlign.END;

        this._dhikrPaceBtn = new St.Button({
            style_class: 'di-prayer-pill-btn',
            child: label('di-prayer-pill-text', ''),
            can_focus: true,
        });
        this._dhikrPaceBtn.connect('clicked', () => this._cycleDhikrPace());

        this._headsUpBtn = new St.Button({
            style_class: 'di-prayer-pill-btn',
            child: label('di-prayer-pill-text', ''),
            can_focus: true,
        });
        this._headsUpBtn.connect('clicked', () => this._cycleHeadsUp());

        const previewBtn = new St.Button({
            style_class: 'di-prayer-gold-btn',
            child: label('di-prayer-gold-text', 'آية / ذكر'),
            can_focus: true,
        });
        previewBtn.connect('clicked', () => {
            this._collapseHub();
            this._showNextRemembrance();
        });

        ctrlRow.add_child(this._headsUpBtn);
        ctrlRow.add_child(this._dhikrPaceBtn);
        ctrlRow.add_child(previewBtn);

        card.add_child(nextTag);
        card.add_child(this._prayerNextName);
        card.add_child(this._prayerCountdown);
        card.add_child(this._prayerNextAt);
        card.add_child(ctrlRow);

        root.add_child(left);
        root.add_child(card);
        return root;
    }

    // Floating KFGQPC Hafs verse / Dhikr / Du'a / Adhan capsule (pauses countdown while hovered).
    _buildFaith() {
        const v = this._box('di-faith', true);

        const top = this._box('di-faith-top');
        top.x_align = Clutter.ActorAlign.FILL;

        const leftBtns = this._box('di-faith-left-btns');
        const closeBtn = new St.Button({
            style_class: 'di-icon-btn', child: icon('window-close-symbolic', 'di-mini-icon'), can_focus: true,
        });
        closeBtn.connect('clicked', () => this._dismissFaith());

        this._faithNextBtn = new St.Button({
            style_class: 'di-icon-btn', child: icon('view-refresh-symbolic', 'di-mini-icon'), can_focus: true,
        });
        this._faithNextBtn.connect('clicked', () => this._showNextRemembrance());
        leftBtns.add_child(closeBtn);
        leftBtns.add_child(this._faithNextBtn);

        const spacer = new St.Widget({ x_expand: true });

        this._faithBadge = this._box('di-faith-badge');
        this._faithBadgeText = label('di-faith-badge-text', 'آية');
        this._faithBadgeIcon = icon('weather-clear-night-symbolic', 'di-faith-badge-icon');
        this._faithBadge.add_child(this._faithBadgeText);
        this._faithBadge.add_child(this._faithBadgeIcon);

        top.add_child(leftBtns);
        top.add_child(spacer);
        top.add_child(this._faithBadge);

        this._faithText = new St.Label({
            style_class: 'di-faith-text',
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._faithText.clutter_text.line_wrap = true;
        this._faithText.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._faithText.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._faithText.clutter_text.set_line_alignment(Pango.Alignment.CENTER);

        this._faithRef = label('di-faith-ref di-dim', '');
        this._faithRef.x_align = Clutter.ActorAlign.CENTER;

        this._faithTrack = new St.Widget({
            style_class: 'di-faith-track', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            layout_manager: new Clutter.BinLayout(),
        });
        this._faithFill = new St.Widget({
            style_class: 'di-faith-fill', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            pivot_point: new Graphene.Point({ x: 0, y: 0.5 }), scale_x: 1,
        });
        this._faithTrack.add_child(this._faithFill);

        v.add_child(top);
        v.add_child(this._faithText);
        v.add_child(this._faithRef);
        v.add_child(this._faithTrack);
        return v;
    }

    _buildTabFocus() {
        const root = this._box('di-tab-focus', true);
        root.x_align = Clutter.ActorAlign.FILL;

        const row = this._box('di-focus-row');
        row.x_align = Clutter.ActorAlign.FILL;

        // Left: big countdown readout + session count
        const left = this._box('di-focus-left', true);
        left.x_align = Clutter.ActorAlign.START;
        this._focusTimeLbl = label('di-focus-time', formatDuration(this._focusRemSec));
        this._focusSubLbl = label('di-focus-sub di-dim', 'Focus session · ready');
        left.add_child(this._focusTimeLbl);
        left.add_child(this._focusSubLbl);

        // Right: presets + start/reset + wellness toggle
        const right = this._box('di-focus-right', true);
        right.x_expand = true;
        right.x_align = Clutter.ActorAlign.END;

        const presets = this._box('di-chip-row');
        this._presetBtns = {};
        for (const min of [5, 15, 25, 45]) {
            const b = new St.Button({
                style_class: 'di-chip', child: label('di-chip-text', `${min}m`), can_focus: true,
            });
            b.connect('clicked', () => this._setFocusMinutes(min));
            presets.add_child(b);
            this._presetBtns[min] = b;
        }

        const actions = this._box('di-chip-row');
        this._focusToggleBtn = new St.Button({
            style_class: 'di-primary-btn', child: label('di-primary-btn-text', 'Start Focus'), can_focus: true,
        });
        this._focusToggleBtn.connect('clicked', () => this._toggleFocus());

        const resetBtn = new St.Button({
            style_class: 'di-chip', child: label('di-chip-text', 'Reset'), can_focus: true,
        });
        resetBtn.connect('clicked', () => this._resetFocus());

        this._wellnessBtn = new St.Button({
            style_class: 'di-chip', child: label('di-chip-text', 'Eye 20m'), can_focus: true,
        });
        this._wellnessBtn.connect('clicked', () => {
            this._config.wellness = !this._config.wellness;
            this._saveConfig();
            this._syncWellness();
        });

        actions.add_child(this._focusToggleBtn);
        actions.add_child(resetBtn);
        actions.add_child(this._wellnessBtn);

        right.add_child(presets);
        right.add_child(actions);

        row.add_child(left);
        row.add_child(right);

        // Slim bottom progress bar
        this._focusTrack = new St.Widget({
            style_class: 'di-focus-track', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            layout_manager: new Clutter.BinLayout(),
        });
        this._focusFill = new St.Widget({
            style_class: 'di-focus-fill', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            pivot_point: new Graphene.Point({ x: 0, y: 0.5 }), scale_x: 0,
        });
        this._focusTrack.add_child(this._focusFill);

        root.add_child(row);
        root.add_child(this._focusTrack);
        this._syncFocusUi();
        return root;
    }

    _buildTabSystem() {
        const root = this._box('di-tab-system', true);
        root.x_align = Clutter.ActorAlign.FILL;

        // Top row: 4 live telemetry cards
        const stats = this._box('di-stats-row');
        stats.x_align = Clutter.ActorAlign.FILL;
        const makeCard = (title, initial) => {
            const card = this._box('di-stat-card', true);
            card.x_expand = true;
            card.x_align = Clutter.ActorAlign.FILL;
            const k = label('di-stat-key di-dim', title);
            k.x_align = Clutter.ActorAlign.START;
            const val = label('di-stat-val', initial);
            val.x_align = Clutter.ActorAlign.START;
            card.add_child(k);
            card.add_child(val);
            stats.add_child(card);
            return val;
        };
        this._cpuVal = makeCard('CPU', '—');
        this._gpuVal = makeCard('GPU', '—');
        this._ramVal = makeCard('RAM', '—');
        this._batVal = makeCard('Power', 'AC');
        this._privVal = makeCard('Privacy', 'Clear');

        // Bottom row: GPU Theme picker + eyes toggle
        const themeRow = this._box('di-theme-row');
        themeRow.x_align = Clutter.ActorAlign.FILL;
        this._themeButtons = {};
        for (const id of THEME_ORDER) {
            const t = THEMES[id];
            const inner = this._box('di-theme-inner');
            const swatch = new St.Widget({ style_class: 'di-theme-swatch', y_align: Clutter.ActorAlign.CENTER });
            swatch.set_style(`background-color: ${t.swatch}; border-color: ${t.accent};`);
            inner.add_child(swatch);
            inner.add_child(label('di-theme-lbl', t.label));
            const btn = new St.Button({ style_class: 'di-theme-btn', child: inner, can_focus: true });
            btn.connect('clicked', () => this._applyTheme(id, true));
            themeRow.add_child(btn);
            this._themeButtons[id] = btn;
        }

        this._eyesToggleBtn = new St.Button({
            style_class: 'di-theme-btn', child: label('di-theme-lbl', 'Auto'), can_focus: true,
        });
        this._eyesToggleBtn.connect('clicked', () => this._cycleEyeMood());
        themeRow.add_child(this._eyesToggleBtn);
        this._syncEyesToggle();

        root.add_child(stats);
        root.add_child(themeRow);
        return root;
    }

    // Claude plan usage meters (5h session + weekly) and local token totals.
    _buildTabClaude() {
        const root = this._box('di-tab-claude', true);
        root.x_align = Clutter.ActorAlign.FILL;
        const row = this._box('di-stats-row');
        row.x_align = Clutter.ActorAlign.FILL;
        const makeMeter = title => {
            const card = this._box('di-stat-card', true);
            card.x_expand = true;
            card.x_align = Clutter.ActorAlign.FILL;
            const key = label('di-stat-key di-dim', title);
            const pct = label('di-claude-pct', '—');
            const reset = label('di-claude-reset di-dim', '');
            for (const l of [key, pct, reset])
                l.x_align = Clutter.ActorAlign.START;
            const track = new St.Widget({
                style_class: 'di-claude-track', x_expand: true, layout_manager: new Clutter.BinLayout(),
            });
            // BinLayout children need expand set or their FILL alignment is overridden to CENTER.
            const fill = new St.Widget({
                style_class: 'di-claude-fill', x_expand: true, y_expand: true,
                x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL, scale_x: 0,
            });
            fill.set_pivot_point(0, 0.5);
            track.add_child(fill);
            card.add_child(key);
            card.add_child(pct);
            card.add_child(track);
            card.add_child(reset);
            row.add_child(card);
            return { pct, fill, reset };
        };
        this._claudeSession = makeMeter('Current session · 5h');
        this._claudeWeek = makeMeter('Weekly · all models');
        this._claudeTokens = label('di-claude-tokens di-dim', 'Reading Claude Code usage…');
        this._claudeTokens.x_align = Clutter.ActorAlign.START;
        root.add_child(row);
        root.add_child(this._claudeTokens);
        return root;
    }

    // Notification history with per-item dismiss and Clear all (also clears GNOME's tray).
    _buildTabNotifs() {
        const root = this._box('di-tab-notifs', true);
        root.x_align = Clutter.ActorAlign.FILL;
        const hdr = this._box('di-shelf-hdr');
        hdr.x_align = Clutter.ActorAlign.FILL;
        hdr.add_child(icon('preferences-system-notifications-symbolic', 'di-shelf-hdr-icon'));
        this._notifCount = label('di-shelf-title', 'Notifications');
        this._notifCount.x_expand = true;
        hdr.add_child(this._notifCount);
        const clearBtn = new St.Button({
            style_class: 'di-link-btn', child: label('di-link-text', 'Clear all'), can_focus: true,
        });
        clearBtn.connect('clicked', () => this._clearNotifs());
        hdr.add_child(clearBtn);

        this._notifList = this._box('di-shelf-list', true);
        this._notifList.x_align = Clutter.ActorAlign.FILL;
        const scroll = new St.ScrollView({
            style_class: 'di-notif-scroll', x_expand: true, overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        scroll.add_actor(this._notifList);
        root.add_child(hdr);
        root.add_child(scroll);
        this._renderNotifList();
        return root;
    }

    // Smart context pill (clipboard math/color/URL, mic privacy, downloads, focus celebration).
    _buildSmart() {
        const v = this._box('di-smart', true);
        const row = this._box('di-smart-row');
        row.x_align = Clutter.ActorAlign.FILL;

        this._smartIcon = new St.Icon({ style_class: 'di-smart-icon', y_align: Clutter.ActorAlign.CENTER });
        this._smartSwatch = new St.Widget({
            style_class: 'di-smart-swatch', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._smartTitle = label('di-smart-title');
        this._smartTitle.x_expand = true;
        this._smartTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._smartSub = label('di-smart-sub di-dim');
        this._smartSub.visible = false;

        this._smartActionLbl = label('di-smart-action-text', '');
        this._smartActionBtn = new St.Button({
            style_class: 'di-smart-action', child: this._smartActionLbl, can_focus: true, visible: false,
        });
        this._smartActionBtn.connect('clicked', () => {
            const cb = this._smart?.onAction;
            this._dismissSmart();
            if (cb)
                cb();
        });

        this._smartDot = new St.Widget({
            style_class: 'di-privacy-dot', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });

        row.add_child(this._smartIcon);
        row.add_child(this._smartSwatch);
        row.add_child(this._smartTitle);
        row.add_child(this._smartSub);
        row.add_child(this._smartActionBtn);
        row.add_child(this._smartDot);

        this._smartBar = new St.Widget({
            style_class: 'di-smart-bar', x_expand: true, x_align: Clutter.ActorAlign.FILL, visible: false,
        });
        v.add_child(row);
        v.add_child(this._smartBar);
        return v;
    }

    _buildNotif() {
        const v = this._box('di-notif');
        const iconWrap = new St.Widget({
            style_class: 'di-notif-iconwrap', y_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.BinLayout(),
        });
        this._notifIcon = new St.Bin({
            style_class: 'di-notif-icon', child: new St.Icon(),
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START,
        });
        this._notifBadge = new St.Icon({
            style_class: 'di-notif-badge',
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END,
        });
        iconWrap.add_child(this._notifIcon);
        iconWrap.add_child(this._notifBadge);

        const text = this._box('di-notif-text', true);
        text.x_expand = true;
        text.x_align = Clutter.ActorAlign.FILL;
        const head = this._box('di-notif-head');
        head.x_align = Clutter.ActorAlign.FILL;
        this._notifTitle = label('di-notif-title');
        this._notifTitle.x_expand = true;
        this._notifApp = label('di-notif-app di-dim');
        head.add_child(this._notifTitle);
        head.add_child(this._notifApp);
        this._notifBody = label('di-notif-body di-dim');
        text.add_child(head);
        text.add_child(this._notifBody);
        v.add_child(iconWrap);
        v.add_child(text);
        return v;
    }

    _buildEvent() {
        const v = this._box('di-event');
        this._eventIcon = new St.Icon({ style_class: 'di-event-icon', y_align: Clutter.ActorAlign.CENTER });
        this._eventTitle = label('di-event-title');
        this._eventTitle.x_expand = true;
        this._eventDetail = label('di-event-detail');
        v.add_child(this._eventIcon);
        v.add_child(this._eventTitle);
        v.add_child(this._eventDetail);
        return v;
    }

    _buildOsd() {
        const v = this._box('di-osd');
        this._osdIcon = new St.Icon({ style_class: 'di-osd-icon', y_align: Clutter.ActorAlign.CENTER });
        this._track = new St.Widget({
            style_class: 'di-track', y_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.BinLayout(),
        });
        this._fill = new St.Widget({
            style_class: 'di-fill', x_expand: true, x_align: Clutter.ActorAlign.FILL,
            pivot_point: new Graphene.Point({ x: 0, y: 0.5 }), scale_x: 0,
        });
        this._track.add_child(this._fill);
        this._osdLabel = label('di-pct');
        v.add_child(this._osdIcon);
        v.add_child(this._track);
        v.add_child(this._osdLabel);
        return v;
    }

    // ---- tab & hub state -------------------------------------------------

    _queueTabIndicatorSync() {
        if (this._tabAnimActive || this._tabIndLater || !this._tabIndicator)
            return;
        const btn = this._tabButtons?.[this._activeTab]?.btn;
        if (!btn || btn.width <= 0 || btn.height <= 0)
            return;
        const x = btn.x;
        const w = btn.width;
        const h = btn.height;
        if (this._tabIndicator.visible &&
            Math.abs(this._tabIndicator.translation_x - x) < 0.5 &&
            Math.abs(this._tabIndicator.width - w) < 0.5 &&
            Math.abs(this._tabIndicator.height - h) < 0.5)
            return;
        // Defer outside allocation to avoid Clutter re-entrant relayout warnings.
        this._tabIndLater = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._tabIndLater = 0;
            if (this._tabAnimActive || !this._tabIndicator)
                return false;
            const cur = this._tabButtons?.[this._activeTab]?.btn;
            if (!cur)
                return false;
            // actor.x reads 0 while a relayout is pending (e.g. right after lblBox.set_width(-1)),
            // which flashed the pill over the first (Music) tab; get_allocation_box() flushes layout first.
            const box = cur.get_allocation_box();
            const [w, h] = box.get_size();
            if (w > 0 && h > 0)
                this._tabIndicator.set({ translation_x: box.x1, width: w, height: h, visible: true });
            return false;
        });
    }

    _selectTab(id, resize = true) {
        if (!this._tabPages[id])
            return;
        const prevId = this._activeTab;
        const sameTab = prevId === id;
        this._activeTab = id;
        const gen = ++this._tabAnimGen;

        const targetTb = this._tabButtons[id];
        const [, rawNatW] = targetTb.lbl.get_preferred_width(-1);
        const targetLabelW = Math.ceil(rawNatW);
        const animate = !sameTab && !!prevId && this._view === 'hub' &&
            this._tabRow.mapped && St.Settings.get().enable_animations &&
            targetTb.btn.width > 0 && targetLabelW > 0;

        if (this._tabIndLater) {
            Meta.later_remove(this._tabIndLater);
            this._tabIndLater = 0;
        }

        if (animate) {
            const tabsState = this._tabOrder.map(tid => {
                const tb = this._tabButtons[tid];
                const box = tb.btn.get_allocation_box();
                return {
                    x: box.x1,
                    width: box.get_width(),
                    labelW: Math.max(0, tb.lblBox.width),
                    opacity: tb.lblBox.opacity,
                };
            });
            const targetIdx = this._tabOrder.indexOf(id);
            const prevIdx = this._tabOrder.indexOf(prevId);
            const target = tabIndicatorTarget(tabsState, targetIdx, targetLabelW);

            const curIndX = this._tabIndicator.visible
                ? this._tabIndicator.translation_x : this._tabButtons[prevId].btn.x;
            const curIndW = this._tabIndicator.visible
                ? this._tabIndicator.width : this._tabButtons[prevId].btn.width;

            this._tabAnimActive = true;
            this._tabIndicator.remove_all_transitions();
            this._tabIndicator.set({ translation_x: curIndX, width: curIndW, height: targetTb.btn.height, visible: true });
            this._tabIndicator.ease({
                translation_x: target.x,
                width: target.width,
                duration: 240,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onStopped: () => {
                    if (this._tabAnimGen !== gen)
                        return;
                    this._tabAnimActive = false;
                    this._queueTabIndicatorSync();
                },
            });

            this._tabOrder.forEach((tid, i) => {
                const tb = this._tabButtons[tid];
                const active = tid === id;
                const st = tabsState[i];
                tb.lblBox.remove_all_transitions();
                tb.ic.remove_all_transitions();
                if (active) {
                    tb.btn.add_style_class_name('di-tab-active');
                    tb.lblBox.set({ width: st.labelW, opacity: st.opacity });
                    tb.lblBox.ease({
                        width: targetLabelW,
                        opacity: 255,
                        duration: 240,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        onStopped: () => {
                            if (this._tabAnimGen === gen && this._activeTab === tid)
                                tb.lblBox.set_width(-1);
                        },
                    });
                    tb.ic.set({ scale_x: 0.82, scale_y: 0.82 });
                    tb.ic.ease({
                        scale_x: 1,
                        scale_y: 1,
                        duration: 260,
                        mode: Clutter.AnimationMode.EASE_OUT_BACK,
                    });
                } else {
                    tb.btn.remove_style_class_name('di-tab-active');
                    tb.ic.set({ scale_x: 1, scale_y: 1 });
                    if (st.labelW > 0 || st.opacity > 0) {
                        tb.lblBox.set({ width: st.labelW, opacity: st.opacity });
                        tb.lblBox.ease({
                            width: 0,
                            opacity: 0,
                            duration: 200,
                            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        });
                    } else {
                        tb.lblBox.set({ width: 0, opacity: 0 });
                    }
                }
            });

            const dir = targetIdx > prevIdx ? 1 : -1;
            for (const [tid, page] of Object.entries(this._tabPages)) {
                page.remove_all_transitions();
                if (tid === id) {
                    page.show();
                    page.set({ opacity: 0, translation_x: dir * 12 });
                    page.ease({
                        opacity: 255,
                        translation_x: 0,
                        duration: 190,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                    });
                } else {
                    page.set({ opacity: 255, translation_x: 0 });
                    page.hide();
                }
            }
        } else {
            this._tabAnimActive = false;
            this._tabIndicator.remove_all_transitions();
            for (const [tid, page] of Object.entries(this._tabPages)) {
                const active = tid === id;
                page.remove_all_transitions();
                page.set({ opacity: 255, translation_x: 0 });
                page.visible = active;
                const tb = this._tabButtons[tid];
                tb.lblBox.remove_all_transitions();
                tb.ic.remove_all_transitions();
                tb.ic.set({ scale_x: 1, scale_y: 1 });
                if (active) {
                    tb.btn.add_style_class_name('di-tab-active');
                    tb.lblBox.set_width(-1);
                    tb.lblBox.opacity = 255;
                } else {
                    tb.btn.remove_style_class_name('di-tab-active');
                    tb.lblBox.set({ width: 0, opacity: 0 });
                }
            }
            this._queueTabIndicatorSync();
        }
        this._syncSystemPoll();
        this._syncPrayerTick();
        this._syncBars();
        this._syncProgressPoll();
        if (id === 'shelf')
            this._refreshDownloads();
        if (id === 'prayer')
            this._updatePrayerUi();
        if (id === 'claude') {
            this._renderClaude();
            this._pollClaudeUsage(30);
        }
        if (id === 'notifs') {
            this._tabButtons.notifs.dot.visible = false;
            this._renderNotifList();
        }
        if (resize && this._view === 'hub')
            this._resize();
    }

    _syncPinButton() {
        if (!this._pinBtn)
            return;
        if (this._pinned)
            this._pinBtn.add_style_class_name('di-icon-btn-active');
        else
            this._pinBtn.remove_style_class_name('di-icon-btn-active');
    }

    _cycleEyeMood(announce = false) {
        const idx = EYE_MOOD_ORDER.indexOf(this._config.eyeMood);
        const next = EYE_MOOD_ORDER[(idx + 1) % EYE_MOOD_ORDER.length];
        this._config.eyeMood = next;
        this._eyesWrap.visible = next !== 'off';
        this._syncEyesToggle();
        this._syncEyesPoll();
        this._saveConfig();
        if (next !== 'off')
            this._triggerEyeBlink(next === 'playful' ? 1 : 0);
        if (this._view === 'idle')
            this._resize();
        if (announce) {
            const name = next === 'auto' ? 'Auto' : next === 'off' ? 'Off' : (EYE_MOODS[next]?.label || next);
            this.showSmart({
                iconName: 'face-smile-symbolic',
                title: `Eyes: ${name}`,
                durationMs: 1400,
            });
        }
    }

    _syncEyesToggle() {
        if (!this._eyesToggleBtn)
            return;
        const m = this._config.eyeMood || 'auto';
        const lbl = m === 'auto' ? 'Auto' : m === 'off' ? 'Off' : (EYE_MOODS[m]?.label || m);
        this._eyesToggleBtn.child.text = `👁 ${lbl}`;
        if (m !== 'off')
            this._eyesToggleBtn.add_style_class_name('di-theme-active');
        else
            this._eyesToggleBtn.remove_style_class_name('di-theme-active');
    }

    _collapseHub() {
        this._hubOpen = false;
        this._pinned = false;
        this._peek = false;
        this._syncPinButton();
        this._refresh();
    }

    // ---- morphing & layout -----------------------------------------------

    start() {
        this.visible = !Main.layoutManager.primaryMonitor?.inFullscreen;
        this._syncClock();
        this._refresh();
        this._syncEyesPoll();
        this._pollClaudeUsage(0);
        this._claudeInterval = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            const onTab = this._view === 'hub' && this._activeTab === 'claude';
            this._pollClaudeUsage(onTab ? 60 : 300);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _refresh(force = false) {
        let next = 'idle';
        if (this._notification)
            next = 'notif';
        else if (this._faith)
            next = 'faith';
        else if (this._smart)
            next = 'smart';
        else if (this._event)
            next = 'event';
        else if (this._osd)
            next = 'osd';
        else if (this._hubOpen || this._pinned || this._peek || (this._player && this._pad.hover))
            next = 'hub';
        else if (this._player)
            next = 'media';

        this._show(next, force);
        this._syncProgressPoll();
        this._syncSystemPoll();
        this._syncPrayerTick();
        this._syncEyesPoll();
        this._syncGlance();
    }

    _show(name, force) {
        const old = this._views[this._view];
        const neu = this._views[name];
        const animate = this._placed && St.Settings.get().enable_animations;
        if (old === neu) {
            if (force && animate) {
                neu.remove_all_transitions();
                neu.set({ opacity: 215, scale_x: 0.98, scale_y: 0.98, translation_y: -2 });
                neu.ease({
                    opacity: 255, scale_x: 1, scale_y: 1, translation_y: 0,
                    duration: 160, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            }
            this._resize();
            return;
        }
        this._view = name;

        if (old) {
            old.remove_all_transitions();
            if (animate) {
                old.ease({
                    opacity: 0, scale_x: 0.94, scale_y: 0.94, translation_y: -4,
                    duration: 85, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        if (this._views[this._view] !== old)
                            old.hide();
                    },
                });
            } else {
                old.hide();
            }
        }
        this._pad.set_child_above_sibling(neu, null);
        neu.remove_all_transitions();
        neu.show();
        if (animate) {
            neu.set({ opacity: 0, scale_x: 0.94, scale_y: 0.94, translation_y: -4 });
            neu.ease({
                opacity: 255, scale_x: 1, scale_y: 1, translation_y: 0,
                delay: 40,
                duration: 210, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        } else {
            neu.set({ opacity: 255, scale_x: 1, scale_y: 1, translation_y: 0 });
        }
        this._resize();
        this._syncBars();
    }

    _resize(instant = false) {
        const view = this._views[this._view];
        const mon = Main.layoutManager.primaryMonitor;
        if (!view || !mon)
            return;
        const [, vw] = view.get_preferred_width(-1);
        const w = Math.min(Math.ceil(vw), CANVAS_W - 32);
        const [, vh] = view.get_preferred_height(w);
        const h = Math.min(Math.max(Math.ceil(vh), COMPACT_H), CANVAS_H - 32);
        const key = `${mon.x},${mon.y},${mon.width},${w},${h}`;
        if (key === this._targetKey && !instant)
            return;
        this._targetKey = key;

        const nx = mon.x + Math.round((mon.width - CANVAS_W) / 2);
        const ny = mon.y;
        if (this.x !== nx || this.y !== ny)
            this.set_position(nx, ny);
        const px = Math.round((CANVAS_W - w) / 2);
        this._hit.set({ x: nx + px, y: ny + TOP, width: w, height: h });

        this._target.w = w;
        this._target.h = h;
        if (instant || !this._placed || !St.Settings.get().enable_animations) {
            this._morph?.stop();
            this._sw.pos = w; this._sw.vel = 0;
            this._sh.pos = h; this._sh.vel = 0;
            this._applyPill(w, h);
            this._placed = true;
            return;
        }
        this._zeta.w = w >= this._sw.pos ? ZETA_GROW : ZETA_SHRINK;
        this._zeta.h = h >= this._sh.pos ? ZETA_GROW : ZETA_SHRINK;
        if (!this._morph) {
            this._morph = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
            this._morph.connect('new-frame', () => this._stepMorph());
        }
        if (!this._morph.is_playing()) {
            this._springTime = GLib.get_monotonic_time();
            this._morph.start();
        }
    }

    _stepMorph() {
        const now = GLib.get_monotonic_time();
        const dt = Math.min((now - this._springTime) / 1e6, 0.05);
        this._springTime = now;
        if (dt <= 0)
            return;
        stepSpring(this._sw, this._target.w, SPRING_OMEGA, this._zeta.w, dt);
        stepSpring(this._sh, this._target.h, SPRING_OMEGA, this._zeta.h, dt);
        if (Math.abs(this._sw.pos - this._target.w) < 0.25 &&
            Math.abs(this._sh.pos - this._target.h) < 0.25 &&
            Math.abs(this._sw.vel) < 2.5 && Math.abs(this._sh.vel) < 2.5) {
            this._sw.pos = this._target.w; this._sw.vel = 0;
            this._sh.pos = this._target.h; this._sh.vel = 0;
            this._applyPill(this._target.w, this._target.h);
            this._morph.stop();
            return;
        }
        this._applyPill(this._sw.pos, this._sh.pos);
    }

    _applyPill(w, h) {
        const rw = Math.max(COMPACT_H, Math.min(CANVAS_W - 4, w));
        const rh = Math.max(COMPACT_H - 2, Math.min(CANVAS_H - TOP - 4, h));
        if (rw === this._lastW && rh === this._lastH)
            return;
        this._lastW = rw;
        this._lastH = rh;
        const r = Math.min(rh / 2, MAX_RADIUS);
        this._pill.setPill(CANVAS_W / 2, TOP, rw, rh, r);
        this.set_clip(CANVAS_W / 2 - rw / 2 - 1, TOP - 1, rw + 2, rh + 2);
    }

    _timer(key, ms, fn) {
        if (this._timers[key])
            GLib.source_remove(this._timers[key]);
        this._timers[key] = ms === null ? 0 : GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._timers[key] = 0;
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- pointer interaction ---------------------------------------------

    _onHover() {
        if (this._notification)
            this._timer('notif', this._pad.hover ? null : 2000, () => this._dismiss());
        if (this._faith)
            this._setFaithPaused(this._pad.hover);
        if (this._smart)
            this._timer('smart', this._pad.hover ? null : 1800, () => this._dismissSmart());

        if (this._pad.hover) {
            this._timer('hover', 70, () => {
                if (this._player && this._view === 'media') {
                    this._selectTab('music', false);
                    this._refresh();
                }
            });
        } else {
            this._timer('hover', 380, () => {
                if (!this._pinned) {
                    this._hubOpen = false;
                    this._peek = false;
                }
                this._refresh();
            });
        }
    }

    _onClick(event) {
        const button = event.get_button();
        if (this._view === 'notif') {
            if (button === 1)
                this._notification.activate();
            this._dismiss();
            return Clutter.EVENT_STOP;
        }
        if (this._view === 'faith') {
            if (button === 3)
                this._dismissFaith();
            return Clutter.EVENT_PROPAGATE;
        }
        if (this._view === 'smart') {
            if (button === 1 && this._smart?.onAction) {
                const cb = this._smart.onAction;
                this._dismissSmart();
                cb();
            } else {
                this._dismissSmart();
            }
            return Clutter.EVENT_STOP;
        }
        if (this._view === 'idle') {
            if (button === 3) {
                Main.panel.statusArea.dateMenu.menu.toggle();
            } else if (button === 2) {
                this._cycleEyeMood(true);
            } else if (button === 1) {
                this._hubOpen = true;
                if (this._glance?.tab)
                    this._selectTab(this._glance.tab, false);
                else if (this._player)
                    this._selectTab('music', false);
                this._refresh();
            }
            return Clutter.EVENT_STOP;
        }
        if (this._view === 'media') {
            if (button === 2 && this._player) {
                this._player.playPause();
            } else if (button === 1) {
                this._hubOpen = true;
                this._selectTab('music', false);
                this._refresh();
            }
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onScroll(event) {
        if (!this._player || (this._view !== 'media' && !(this._view === 'hub' && this._activeTab === 'music')))
            return Clutter.EVENT_PROPAGATE;
        let dx = 0;
        const dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.SMOOTH)
            dx = event.get_scroll_delta()[0];
        else if (dir === Clutter.ScrollDirection.LEFT || dir === Clutter.ScrollDirection.RIGHT)
            dx = dir === Clutter.ScrollDirection.RIGHT ? 2 : -2;
        if (this._swipeLock || dx === 0)
            return Clutter.EVENT_STOP;
        this._swipe = (this._swipe ?? 0) + dx;
        if (Math.abs(this._swipe) >= 1.5) {
            if (this._swipe > 0)
                this._player.next();
            else
                this._player.previous();
            this._swipe = 0;
            this._swipeLock = true;
            this._timer('swipe', 600, () => (this._swipeLock = false));
        }
        return Clutter.EVENT_STOP;
    }

    // ---- clock & eyes ----------------------------------------------------

    _syncClock() {
        const now = GLib.DateTime.new_now_local();
        const timeStr = now.format('%l:%M %p').trim();
        const dateStr = now.format('%a, %b %-d');
        if (this._idleTime.text !== timeStr) {
            this._idleTime.text = timeStr;
            this._hubTime.text = timeStr;
        }
        if (this._idleDate.text !== dateStr) {
            this._idleDate.text = dateStr;
            this._hubDate.text = dateStr;
        }
        const dateMenu = Main.panel.statusArea.dateMenu;
        this._dot.visible = dateMenu._indicator.visible;
        if (this._view === 'idle')
            this._resize();
    }

    _boostHappyEyes(seconds = 12) {
        if (this._eyeState) {
            this._eyeState.happyUntil = GLib.get_monotonic_time() + seconds * 1e6;
            this._triggerEyeBlink(0);
        }
    }

    _triggerEyeBlink(winkSide = 0) {
        const s = this._eyeState;
        if (!s || s.blinkPhase !== 'open')
            return;
        const spec = EYE_MOODS[s.mood] || EYE_MOODS.calm;
        s.blinkPhase = 'closing';
        s.blinkElapsed = 0;
        s.blinkDur = 0.075 * spec.blinkScale;
        s.blinkWink = winkSide;
    }

    _syncEyesPoll() {
        const enabled = this._config.eyeMood !== 'off';
        const active = this.visible && this._view === 'idle' && enabled &&
            St.Settings.get().enable_animations;
        if (active && !this._eyeInterval) {
            this._eyeState.lastTickUs = GLib.get_monotonic_time();
            this._eyesCanvas.queue_repaint();
            this._eyeInterval = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 33, () => {
                this._stepEyes();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!active && this._eyeInterval) {
            GLib.source_remove(this._eyeInterval);
            this._eyeInterval = 0;
        } else if (enabled && this.visible && this._view === 'idle') {
            this._eyesCanvas.queue_repaint();
        }
    }

    _stepEyes() {
        const s = this._eyeState;
        const mon = Main.layoutManager.primaryMonitor;
        if (!s || !mon)
            return;
        const nowUs = GLib.get_monotonic_time();
        const dt = Math.max(0.004, Math.min(0.06, (nowUs - s.lastTickUs) / 1e6));
        s.lastTickUs = nowUs;
        s.phaseTime += dt;

        // Cursor tracking + natural idle saccades when cursor is far away.
        const [px, py] = global.get_pointer();
        const cx = mon.x + mon.width / 2;
        const cy = mon.y + TOP + COMPACT_H / 2;
        const dx = px - cx;
        const dy = py - cy;
        const dist = Math.hypot(dx, dy);
        const cursorNear = dist < 360;
        const cursorClose = dist < 115;

        let targetGx = 0, targetGy = 0;
        if (cursorNear && dist > 1) {
            const strength = Math.min(1, dist / 95);
            targetGx = (dx / dist) * strength;
            targetGy = (dy / dist) * strength;
        } else {
            if (nowUs >= s.nextSaccadeAt) {
                const roll = Math.random();
                if (roll < 0.35) {
                    s.saccadeX = 0;
                    s.saccadeY = 0;
                } else {
                    s.saccadeX = (Math.random() * 2 - 1) * 0.72;
                    s.saccadeY = (Math.random() * 2 - 1) * 0.42;
                }
                s.nextSaccadeAt = nowUs + (2.0 + Math.random() * 3.4) * 1e6;
            }
            targetGx = s.saccadeX + Math.sin(s.phaseTime * 1.1) * 0.06;
            targetGy = s.saccadeY + Math.cos(s.phaseTime * 0.85) * 0.05;
        }

        // Gentle ambient mood variation in auto mode.
        if (nowUs >= s.nextAmbientAt) {
            const pool = ['calm', 'calm', 'happy', 'playful'];
            s.ambientMood = pool[Math.floor(Math.random() * pool.length)];
            s.nextAmbientAt = nowUs + (40 + Math.random() * 45) * 1e6;
        }

        const nowDt = GLib.DateTime.new_now_local();
        const moodId = resolveEyeMood(this._config.eyeMood, {
            micActive: this._micApps.length > 0,
            criticalBattery: !!this._powerState && !this._powerState.plugged && this._powerState.pct <= 10,
            lowBattery: !!this._powerState && !this._powerState.plugged && this._powerState.pct <= 20,
            cpuTemp: this._cpuTemp,
            focusRunning: this._focusRunning,
            cursorClose,
            happyBoost: nowUs < s.happyUntil,
            hour: nowDt.get_hour(),
            ambientMood: s.ambientMood,
        });
        s.mood = EYE_MOODS[moodId] ? moodId : 'calm';
        const spec = EYE_MOODS[s.mood];

        if (s.mood === 'sleepy' && !cursorNear)
            targetGy = Math.max(targetGy, 0.25);

        // Smooth exponential damping for gaze, lids, slant, dilation, and iris color.
        const gazeK = 1 - Math.exp(-13 * dt);
        const moodK = 1 - Math.exp(-7 * dt);
        s.gx += (targetGx - s.gx) * gazeK;
        s.gy += (targetGy - s.gy) * gazeK;

        const targetUpperL = Math.max(0, spec.upperLid - spec.asymmetry * 0.5);
        const targetUpperR = Math.min(0.8, spec.upperLid + spec.asymmetry * 0.5);
        s.upperL += (targetUpperL - s.upperL) * moodK;
        s.upperR += (targetUpperR - s.upperR) * moodK;
        s.lower += (spec.lowerLid - s.lower) * moodK;
        s.slant += (spec.slant - s.slant) * moodK;
        const targetPupil = spec.pupilScale * (cursorClose ? 1.08 : 1.0);
        s.pupilScale += (targetPupil - s.pupilScale) * moodK;
        s.irisR += (spec.iris[0] - s.irisR) * moodK;
        s.irisG += (spec.iris[1] - s.irisG) * moodK;
        s.irisB += (spec.iris[2] - s.irisB) * moodK;

        // Natural asymmetric blink, double-blink & playful wink state machine.
        if (s.blinkPhase === 'open') {
            if (nowUs >= s.nextBlinkAt) {
                const wink = Math.random() < spec.winkChance ? (Math.random() < 0.5 ? -1 : 1) : 0;
                s.blinkPhase = 'closing';
                s.blinkElapsed = 0;
                s.blinkDur = (wink ? 0.10 : 0.075) * spec.blinkScale;
                s.blinkWink = wink;
                s.doubleBlink = !wink && Math.random() < 0.18;
            }
        } else {
            s.blinkElapsed += dt;
            if (s.blinkElapsed >= s.blinkDur) {
                s.blinkElapsed = 0;
                if (s.blinkPhase === 'closing') {
                    s.blinkPhase = 'hold';
                    s.blinkDur = s.blinkWink ? 0.18 : 0.028 * spec.blinkScale;
                } else if (s.blinkPhase === 'hold') {
                    s.blinkPhase = 'opening';
                    s.blinkDur = (s.blinkWink ? 0.15 : 0.125) * spec.blinkScale;
                } else {
                    s.blinkPhase = 'open';
                    s.blinkWink = 0;
                    if (s.doubleBlink) {
                        s.doubleBlink = false;
                        s.nextBlinkAt = nowUs + 0.14e6;
                    } else {
                        const base = s.mood === 'sleepy' ? 2.2 : 3.0;
                        s.nextBlinkAt = nowUs + (base + Math.random() * 3.8) * 1e6;
                    }
                }
            }
        }

        this._eyesCanvas.queue_repaint();
    }

    _blinkAmount() {
        const s = this._eyeState;
        if (!s || s.blinkPhase === 'open')
            return 0;
        const u = Math.max(0, Math.min(1, s.blinkElapsed / Math.max(0.01, s.blinkDur)));
        if (s.blinkPhase === 'closing')
            return u * u;
        if (s.blinkPhase === 'hold')
            return 1;
        // Ease-out reopen
        const inv = 1 - u;
        return inv * inv;
    }

    _drawEyes(area) {
        const cr = area.get_context();
        try {
            const s = this._eyeState;
            const [w, h] = area.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            cr.setOperator(Cairo.Operator.OVER);

            const blink = this._blinkAmount();
            const bobY = s.mood === 'happy' ? Math.sin(s.phaseTime * 5.0) * 0.55
                : s.mood === 'sleepy' ? Math.sin(s.phaseTime * 1.6) * 0.35 : 0;
            const cy = h * 0.5 + bobY;
            const iris = [s.irisR, s.irisG, s.irisB];

            const blinkL = s.blinkWink === 1 ? 0 : blink;
            const blinkR = s.blinkWink === -1 ? 0 : blink;
            const upperL = Math.min(1, s.upperL + (1 - s.upperL) * blinkL);
            const upperR = Math.min(1, s.upperR + (1 - s.upperR) * blinkR);
            const smileArc = s.mood === 'happy' || s.mood === 'playful';

            this._drawSingleEye(cr, w * 0.28, cy, -1, upperL, s.lower, s.slant, s.pupilScale, s.gx, s.gy, iris, smileArc);
            this._drawSingleEye(cr, w * 0.72, cy, 1, upperR, s.lower, s.slant, s.pupilScale, s.gx, s.gy, iris, smileArc);
        } finally {
            cr.$dispose();
        }
    }

    _drawSingleEye(cr, cx, cy, side, upper, lower, slant, pupilScale, gx, gy, iris, smileArc) {
        const rx = 6.2;
        const ry = 6.7;
        const topBase = cy - ry;
        const botBase = cy + ry;
        const openH = (1 - upper) * (1 - lower * 0.55);

        // Nearly closed: draw a crisp expressive closed eyelid / wink arc.
        if (openH < 0.14) {
            cr.save();
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineWidth(1.85);
            cr.setSourceRGBA(0.95, 0.97, 1.0, 0.92);
            const arcY = cy + (smileArc ? 1.4 : 0.6);
            const bend = smileArc ? -3.4 : 2.2;
            cr.moveTo(cx - rx * 0.78, arcY);
            cr.curveTo(cx - rx * 0.3, arcY + bend, cx + rx * 0.3, arcY + bend, cx + rx * 0.78, arcY);
            cr.stroke();
            cr.restore();
            return;
        }

        // Curved almond aperture shaped by upper lid droop, inward/outward slant, and Duchenne lower lid.
        const tilt = slant * side * 3.4;
        const topY = topBase + upper * (ry * 1.85);
        const botY = botBase - lower * (ry * 1.25);
        const cornerY = cy + lower * 1.1;
        const lx = cx - rx;
        const rxPos = cx + rx;

        const traceAperture = () => {
            cr.newPath();
            cr.moveTo(lx, cornerY + tilt * 0.45);
            cr.curveTo(
                cx - rx * 0.55, topY - (1 - upper) * 1.2 - tilt * 0.65,
                cx + rx * 0.55, topY - (1 - upper) * 1.2 + tilt * 0.65,
                rxPos, cornerY - tilt * 0.45
            );
            // Lower lid bows upward in middle on happy mood for authentic smiling eyes
            const lowerCtrlY = lower > 0.25 ? botY - lower * 4.2 : botY + 0.8;
            cr.curveTo(
                cx + rx * 0.55, lowerCtrlY,
                cx - rx * 0.55, lowerCtrlY,
                lx, cornerY + tilt * 0.45
            );
            cr.closePath();
        };

        cr.save();
        traceAperture();
        cr.clip();

        // 1. Spherical 3D sclera shading
        const scleraGrad = new Cairo.RadialGradient(cx - 1.2, cy - 1.8, 0.8, cx, cy, rx * 1.25);
        scleraGrad.addColorStopRGBA(0, 0.99, 0.995, 1.0, 1.0);
        scleraGrad.addColorStopRGBA(0.72, 0.93, 0.95, 0.98, 1.0);
        scleraGrad.addColorStopRGBA(1, 0.76, 0.81, 0.88, 1.0);
        cr.setSource(scleraGrad);
        cr.paint();

        // 2. Iris + dark limbal ring + radial depth
        const ix = cx + gx * 2.55;
        const iy = cy + gy * 2.15;
        const ir = 3.75 * Math.max(0.85, Math.min(1.18, pupilScale));
        const irisGrad = new Cairo.RadialGradient(ix, iy + 0.5, ir * 0.2, ix, iy, ir);
        irisGrad.addColorStopRGBA(0, Math.min(1, iris[0] * 1.35), Math.min(1, iris[1] * 1.35), Math.min(1, iris[2] * 1.35), 1.0);
        irisGrad.addColorStopRGBA(0.72, iris[0], iris[1], iris[2], 1.0);
        irisGrad.addColorStopRGBA(1, iris[0] * 0.32, iris[1] * 0.32, iris[2] * 0.38, 1.0);
        cr.arc(ix, iy, ir, 0, Math.PI * 2);
        cr.setSource(irisGrad);
        cr.fill();

        // 3. Jet-black pupil
        const pr = 1.95 * pupilScale;
        cr.arc(ix, iy, pr, 0, Math.PI * 2);
        cr.setSourceRGBA(0.03, 0.04, 0.06, 1.0);
        cr.fill();

        // 4. Dual specular catchlights (primary + secondary micro glint)
        cr.arc(ix - 1.15, iy - 1.25, 1.1, 0, Math.PI * 2);
        cr.setSourceRGBA(1.0, 1.0, 1.0, 0.95);
        cr.fill();
        cr.arc(ix + 1.05, iy + 1.0, 0.52, 0, Math.PI * 2);
        cr.setSourceRGBA(1.0, 1.0, 1.0, 0.55);
        cr.fill();

        // 5. Soft upper-eyelid cast shadow across top of eyeball
        const shadowGrad = new Cairo.LinearGradient(cx, topY - 1, cx, topY + 3.6);
        shadowGrad.addColorStopRGBA(0, 0.04, 0.06, 0.12, 0.42);
        shadowGrad.addColorStopRGBA(1, 0.04, 0.06, 0.12, 0.0);
        cr.setSource(shadowGrad);
        cr.rectangle(cx - rx - 1, topY - 2, rx * 2 + 2, 6);
        cr.fill();

        cr.restore();

        // 6. Crisp subtle upper-lid lash contour
        cr.save();
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(1.1);
        cr.setSourceRGBA(0.05, 0.07, 0.12, 0.72);
        cr.moveTo(lx, cornerY + tilt * 0.45);
        cr.curveTo(
            cx - rx * 0.55, topY - (1 - upper) * 1.2 - tilt * 0.65,
            cx + rx * 0.55, topY - (1 - upper) * 1.2 + tilt * 0.65,
            rxPos, cornerY - tilt * 0.45
        );
        cr.stroke();
        cr.restore();
    }

    // ---- smart context pill (clipboard / downloads / privacy / focus) ----

    showSmart({ iconName, swatchHex, title, sub, actionLabel, onAction, accentBar, dotColor, durationMs = SMART_MS }) {
        this._smart = { onAction };
        this._smartIcon.visible = !swatchHex;
        if (iconName)
            this._smartIcon.icon_name = iconName;
        this._smartSwatch.visible = !!swatchHex;
        if (swatchHex)
            this._smartSwatch.set_style(`background-color: ${swatchHex};`);

        this._smartTitle.text = title || '';
        this._smartSub.text = sub || '';
        this._smartSub.visible = !!sub;

        this._smartActionBtn.visible = !!actionLabel;
        if (actionLabel)
            this._smartActionLbl.text = actionLabel;

        this._smartDot.visible = !!dotColor;
        if (dotColor)
            this._smartDot.set_style(`background-color: ${dotColor};`);

        this._smartBar.visible = !!accentBar;
        if (accentBar)
            this._smartBar.set_style(`background-color: ${accentBar};`);

        this._timer('smart', this._pad.hover ? null : durationMs, () => this._dismissSmart());
        this._refresh(true);
    }

    _dismissSmart() {
        this._timer('smart', null);
        this._smart = null;
        this._refresh();
    }

    // ---- prayer times, adhan heads-up, dhikr / du'a / Qur'an verses ------

    _initPrayer() {
        this._ensurePrayerTimes();
        this._syncPrayerButtons();
        this._updatePrayerUi();
        this._syncDhikrTimer();
        // Check prayer heads-up & adhan transitions every 15s (zero cost, pure local math).
        this._prayerAlertInterval = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 15, () => {
            this._checkPrayerAlerts();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _ensurePrayerTimes() {
        const now = GLib.DateTime.new_now_local();
        const key = now.format('%Y-%m-%d');
        if (key === this._prayerDateKey && this._prayerTimes)
            return now;
        this._prayerDateKey = key;
        const tzHours = now.get_utc_offset() / 3600e6;
        this._prayerTimes = computePrayerTimes(
            now.get_year(), now.get_month(), now.get_day_of_month(),
            this._config.prayerLat, this._config.prayerLng, tzHours, this._config.prayerMethod);
        // Prune previous day's alert keys.
        for (const k of [...this._firedPrayerAlerts]) {
            if (!k.startsWith(key))
                this._firedPrayerAlerts.delete(k);
        }
        return now;
    }

    _syncPrayerTick() {
        const run = this.visible && this._view === 'hub' && this._activeTab === 'prayer';
        if (run && !this._prayerTickInterval) {
            this._updatePrayerUi();
            this._prayerTickInterval = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._updatePrayerUi();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!run && this._prayerTickInterval) {
            GLib.source_remove(this._prayerTickInterval);
            this._prayerTickInterval = 0;
        }
    }

    _updatePrayerUi() {
        if (!this._prayerRows)
            return;
        const now = this._ensurePrayerTimes();
        const nowSec = now.get_hour() * 3600 + now.get_minute() * 60 + now.get_second();
        const next = getNextPrayer(nowSec, this._prayerTimes);

        for (const p of PRAYER_LIST) {
            const r = this._prayerRows[p.key];
            r.timeLbl.text = formatClock12(this._prayerTimes[p.key]);
            if (p.key === next.key)
                r.row.add_style_class_name('di-prayer-row-next');
            else
                r.row.remove_style_class_name('di-prayer-row-next');
        }
        this._prayerNextName.text = next.nameAr;
        this._prayerCountdown.text = formatCountdownHms(next.remainingSec);
        this._prayerNextAt.text = `${next.tomorrow ? 'غداً' : 'اليوم'} ${formatClock12(next.timeMin)}`;
    }

    _syncPrayerButtons() {
        if (this._dhikrPaceBtn) {
            const m = this._config.dhikrEveryMin;
            this._dhikrPaceBtn.child.text = m > 0 ? `ذكر ${m}m` : 'ذكر Off';
            if (m > 0) this._dhikrPaceBtn.add_style_class_name('di-prayer-pill-on');
            else this._dhikrPaceBtn.remove_style_class_name('di-prayer-pill-on');
        }
        if (this._headsUpBtn) {
            const h = this._config.adhanHeadsUpMin;
            this._headsUpBtn.child.text = h > 0 ? `تنبيه ${h}m` : 'تنبيه Off';
            if (h > 0) this._headsUpBtn.add_style_class_name('di-prayer-pill-on');
            else this._headsUpBtn.remove_style_class_name('di-prayer-pill-on');
        }
    }

    _cycleDhikrPace() {
        const i = DHIKR_PACES.indexOf(this._config.dhikrEveryMin);
        this._config.dhikrEveryMin = DHIKR_PACES[(i + 1) % DHIKR_PACES.length];
        this._saveConfig();
        this._syncPrayerButtons();
        this._syncDhikrTimer();
    }

    _cycleHeadsUp() {
        const i = HEADSUP_OPTS.indexOf(this._config.adhanHeadsUpMin);
        this._config.adhanHeadsUpMin = HEADSUP_OPTS[(i + 1) % HEADSUP_OPTS.length];
        this._saveConfig();
        this._syncPrayerButtons();
    }

    _syncDhikrTimer() {
        if (this._dhikrInterval) {
            GLib.source_remove(this._dhikrInterval);
            this._dhikrInterval = 0;
        }
        const mins = this._config.dhikrEveryMin;
        if (!mins || mins <= 0)
            return;
        this._dhikrInterval = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, mins * 60, () => {
            if (!Main.layoutManager.primaryMonitor?.inFullscreen &&
                !this._hubOpen && !this._pinned && !this._notification && !this._faith)
                this._showNextRemembrance();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _checkPrayerAlerts() {
        const now = this._ensurePrayerTimes();
        const nowMin = now.get_hour() * 60 + now.get_minute();
        const headsUp = this._config.adhanHeadsUpMin || 0;

        for (const p of PRAYER_LIST) {
            if (!p.isPrayer)
                continue;
            const t = this._prayerTimes[p.key];
            const diff = t - nowMin;
            if (headsUp > 0 && diff === headsUp) {
                const key = `${this._prayerDateKey}:${p.key}:headsup`;
                if (!this._firedPrayerAlerts.has(key)) {
                    this._firedPrayerAlerts.add(key);
                    this.showFaith({
                        kind: 'headsup',
                        badge: 'قرب الأذان',
                        text: `اقترب موعد أذان ${p.nameAr}`,
                        ref: `متبقي ${toArabicDigits(headsUp)} دقائق · ${formatClock12(t)}`,
                        durationMs: ADHAN_MS,
                        showNextBtn: false,
                    });
                    return;
                }
            }
            if (diff === 0) {
                const key = `${this._prayerDateKey}:${p.key}:adhan`;
                if (!this._firedPrayerAlerts.has(key)) {
                    this._firedPrayerAlerts.add(key);
                    this.showFaith({
                        kind: 'adhan',
                        badge: 'أذان',
                        text: `حان الآن موعد أذان ${p.nameAr}`,
                        ref: `حيَّ على الصلاة · ${formatClock12(t)}`,
                        durationMs: ADHAN_MS,
                        showNextBtn: false,
                    });
                    return;
                }
            }
        }
    }

    _showNextRemembrance() {
        const item = REMEMBRANCES[this._remIndex % REMEMBRANCES.length];
        this._remIndex = (this._remIndex + 1) % REMEMBRANCES.length;
        const body = item.kind === 'ayah' ? `﴿ ${item.text} ﴾` : item.text;
        this.showFaith({
            kind: item.kind,
            badge: item.badge,
            text: body,
            ref: item.ref,
            durationMs: FAITH_MS,
            showNextBtn: true,
        });
    }

    showFaith({ kind, badge, text, ref, durationMs = FAITH_MS, showNextBtn = true }) {
        this._faith = { kind };
        this._faithTotalMs = durationMs;
        this._faithRemMs = durationMs;
        this._faithBadgeText.text = badge;
        this._faithNextBtn.visible = showNextBtn;

        const isAyah = kind === 'ayah';
        const isAdhan = kind === 'adhan' || kind === 'headsup';
        const isDhikr = kind === 'dhikr';
        this._faithBadgeIcon.icon_name = isAdhan ? 'preferences-system-notifications-symbolic' : 'weather-clear-night-symbolic';

        for (const cls of ['di-faith-badge-gold', 'di-faith-badge-emerald'])
            this._faithBadge.remove_style_class_name(cls);
        this._faithBadge.add_style_class_name(isDhikr || kind === 'adhan' ? 'di-faith-badge-emerald' : 'di-faith-badge-gold');

        if (isAyah)
            this._faithText.add_style_class_name('di-faith-ayah');
        else
            this._faithText.remove_style_class_name('di-faith-ayah');

        this._faithFill.set_style(`background-color: ${isDhikr || kind === 'adhan' ? '#34d399' : '#f5c451'};`);
        this._faithText.text = text;
        this._faithRef.text = ref || '';
        this._faithRef.visible = !!ref;

        this._faithFill.remove_all_transitions();
        this._faithFill.scale_x = 1;
        this._refresh(true);
        this._setFaithPaused(this._pad.hover);
    }

    _setFaithPaused(paused) {
        if (!this._faith)
            return;
        if (paused) {
            if (this._faithStartedAt) {
                const elapsedMs = (GLib.get_monotonic_time() - this._faithStartedAt) / 1000;
                this._faithRemMs = Math.max(400, this._faithRemMs - elapsedMs);
                this._faithStartedAt = 0;
            }
            this._timer('faith', null);
            this._faithFill.remove_all_transitions();
            this._faithFill.scale_x = Math.max(0, Math.min(1, this._faithRemMs / this._faithTotalMs));
        } else {
            this._faithStartedAt = GLib.get_monotonic_time();
            const ms = Math.max(400, Math.round(this._faithRemMs));
            this._faithFill.remove_all_transitions();
            this._faithFill.scale_x = Math.max(0, Math.min(1, ms / this._faithTotalMs));
            if (St.Settings.get().enable_animations) {
                this._faithFill.ease({
                    scale_x: 0, duration: ms, mode: Clutter.AnimationMode.LINEAR,
                });
            }
            this._timer('faith', ms, () => this._dismissFaith());
        }
    }

    _dismissFaith() {
        this._timer('faith', null);
        this._faithStartedAt = 0;
        this._faith = null;
        this._faithFill?.remove_all_transitions();
        this._refresh();
    }

    // ---- clipboard intelligence ------------------------------------------

    _watchClipboard() {
        this._selection = global.display.get_selection();
        this._selection.connectObject('owner-changed', (_sel, type) => {
            if (type !== Meta.SelectionType.SELECTION_CLIPBOARD)
                return;
            St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                if (!text)
                    return;
                const trimmed = text.trim();
                if (!trimmed || trimmed === this._lastSelfCopy) {
                    this._lastSelfCopy = null;
                    return;
                }
                const item = classifyClipboard(trimmed);
                if (!item)
                    return;
                this._pushClipboardItem(item);
                if (this._view === 'hub')
                    return; // user is actively inside the hub; silently update Shelf
                if (item.kind === 'math') {
                    this.showSmart({
                        iconName: 'accessories-calculator-symbolic',
                        title: `${item.text} =`,
                        actionLabel: item.result,
                        accentBar: AMBER,
                        onAction: () => this._copyText(item.result),
                    });
                } else if (item.kind === 'color') {
                    this.showSmart({
                        swatchHex: item.hex,
                        title: item.hex,
                        sub: 'Color copied',
                        actionLabel: 'Copy',
                        onAction: () => this._copyText(item.hex),
                    });
                } else if (item.kind === 'url') {
                    this.showSmart({
                        iconName: 'insert-link-symbolic',
                        title: item.host,
                        actionLabel: 'Open',
                        onAction: () => Gio.AppInfo.launch_default_for_uri(item.text, null),
                    });
                }
            });
        }, this);
    }

    _copyText(text) {
        this._lastSelfCopy = text;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
    }

    _pushClipboardItem(item) {
        this._clipHistory = [item, ...this._clipHistory.filter(x => x.text !== item.text)].slice(0, 8);
        if (this._tabButtons?.shelf)
            this._tabButtons.shelf.dot.visible = true;
        this._renderClipList();
    }

    _renderClipList() {
        if (!this._clipList)
            return;
        this._clipList.destroy_all_children();
        if (this._clipHistory.length === 0) {
            this._clipList.add_child(label('di-shelf-empty di-dim', 'Copy text, math, colors or links'));
            return;
        }
        for (const item of this._clipHistory.slice(0, 4)) {
            const row = this._box('di-shelf-item-inner');
            row.x_align = Clutter.ActorAlign.FILL;
            if (item.kind === 'color') {
                const sw = new St.Widget({ style_class: 'di-mini-swatch', y_align: Clutter.ActorAlign.CENTER });
                sw.set_style(`background-color: ${item.hex};`);
                row.add_child(sw);
            } else {
                const icName = item.kind === 'url' ? 'insert-link-symbolic'
                    : item.kind === 'math' ? 'accessories-calculator-symbolic' : 'edit-copy-symbolic';
                row.add_child(icon(icName, 'di-shelf-item-icon'));
            }
            const display = item.kind === 'math' ? `${item.text} = ${item.result}`
                : item.kind === 'url' ? item.host
                : item.kind === 'color' ? item.hex : item.preview;
            const lbl = label('di-shelf-item-text', display);
            lbl.x_expand = true;
            lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            row.add_child(lbl);

            const btn = new St.Button({ style_class: 'di-shelf-item', child: row, can_focus: true, x_expand: true });
            btn.connect('clicked', () => {
                if (item.kind === 'url')
                    Gio.AppInfo.launch_default_for_uri(item.text, null);
                else
                    this._copyText(item.kind === 'math' ? item.result : item.text);
                this._collapseHub();
            });
            this._clipList.add_child(btn);
        }
    }

    // ---- downloads monitor -----------------------------------------------

    _watchDownloads() {
        const dirPath = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);
        if (!dirPath || !GLib.file_test(dirPath, GLib.FileTest.IS_DIR))
            return;
        this._downloadsDir = Gio.File.new_for_path(dirPath);
        try {
            this._dlMonitor = this._downloadsDir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, this._cancellable);
            this._dlMonitor.connect('changed', (_m, file, otherFile, eventType) => {
                const target = otherFile || file;
                if (!target)
                    return;
                const name = target.get_basename();
                if (!name || name.startsWith('.'))
                    return;
                this._timer('dl-refresh', 450, () => this._refreshDownloads());
                if ((eventType === Gio.FileMonitorEvent.CREATED ||
                     eventType === Gio.FileMonitorEvent.RENAMED ||
                     eventType === Gio.FileMonitorEvent.MOVED_IN) && !TEMP_DL_RE.test(name)) {
                    const uri = target.get_uri();
                    this.showSmart({
                        iconName: 'folder-download-symbolic',
                        title: name,
                        sub: 'Downloaded',
                        actionLabel: 'Open',
                        accentBar: BLUE,
                        onAction: () => Gio.AppInfo.launch_default_for_uri(uri, null),
                    });
                }
            });
        } catch (e) {
            log(`dynamic-island: downloads monitor failed: ${e.message}`);
        }
        this._refreshDownloads();
    }

    _refreshDownloads() {
        if (!this._downloadsDir)
            return;
        this._downloadsDir.enumerate_children_async(
            'standard::name,standard::size,standard::type,time::modified',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, this._cancellable, (dir, res) => {
                let enumerator;
                try {
                    enumerator = dir.enumerate_children_finish(res);
                } catch (_e) {
                    return;
                }
                const items = [];
                let info;
                while ((info = enumerator.next_file(this._cancellable)) !== null) {
                    const name = info.get_name();
                    if (name.startsWith('.') || info.get_file_type() !== Gio.FileType.REGULAR)
                        continue;
                    items.push({
                        name,
                        size: info.get_size(),
                        mtime: info.get_modification_date_time()?.to_unix() ?? 0,
                        uri: dir.get_child(name).get_uri(),
                        inProgress: TEMP_DL_RE.test(name),
                    });
                }
                enumerator.close_async(GLib.PRIORITY_LOW, null, null);
                items.sort((a, b) => b.mtime - a.mtime);
                this._downloads = items.slice(0, 6);
                this._renderDownloadList();
            });
    }

    _renderDownloadList() {
        if (!this._dlList)
            return;
        this._dlList.destroy_all_children();
        if (this._downloads.length === 0) {
            this._dlList.add_child(label('di-shelf-empty di-dim', 'No recent downloads'));
            return;
        }
        for (const f of this._downloads.slice(0, 4)) {
            const row = this._box('di-shelf-item-inner');
            row.x_align = Clutter.ActorAlign.FILL;
            row.add_child(icon(f.inProgress ? 'emblem-synchronizing-symbolic' : 'text-x-generic-symbolic', 'di-shelf-item-icon'));
            const nm = label('di-shelf-item-text', f.name);
            nm.x_expand = true;
            nm.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const sz = label('di-shelf-item-meta di-dim', f.inProgress ? 'Downloading…' : formatBytes(f.size));
            row.add_child(nm);
            row.add_child(sz);
            const btn = new St.Button({ style_class: 'di-shelf-item', child: row, can_focus: true, x_expand: true });
            btn.connect('clicked', () => {
                Gio.AppInfo.launch_default_for_uri(f.uri, null);
                this._collapseHub();
            });
            this._dlList.add_child(btn);
        }
    }

    // ---- focus timer & wellness ------------------------------------------

    _setFocusMinutes(min) {
        this._config.focusMin = min;
        this._saveConfig();
        this._focusTotalSec = min * 60;
        this._focusRemSec = this._focusTotalSec;
        if (this._focusRunning)
            this._stopFocusTick();
        this._syncFocusUi();
    }

    _toggleFocus() {
        if (this._focusRunning) {
            this._stopFocusTick();
        } else {
            if (this._focusRemSec <= 0)
                this._focusRemSec = this._focusTotalSec;
            this._focusRunning = true;
            this._focusInterval = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._focusRemSec = Math.max(0, this._focusRemSec - 1);
                this._syncFocusUi();
                if (this._focusRemSec === 0) {
                    this._stopFocusTick();
                    this._focusSessions++;
                    this._focusRemSec = this._focusTotalSec;
                    this._syncFocusUi();
                    this._boostHappyEyes(20);
                    this.showSmart({
                        iconName: 'emblem-ok-symbolic',
                        title: `Well done! Focus session ${this._focusSessions} complete`,
                        sub: '5 min break',
                        actionLabel: 'Restart',
                        accentBar: '#f472b6',
                        durationMs: 7000,
                        onAction: () => this._toggleFocus(),
                    });
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
        this._syncFocusUi();
    }

    _resetFocus() {
        this._stopFocusTick();
        this._focusRemSec = this._focusTotalSec;
        this._syncFocusUi();
    }

    _stopFocusTick() {
        this._focusRunning = false;
        if (this._focusInterval) {
            GLib.source_remove(this._focusInterval);
            this._focusInterval = 0;
        }
    }

    _syncFocusUi() {
        const txt = formatDuration(this._focusRemSec);
        if (this._focusTimeLbl)
            this._focusTimeLbl.text = txt;
        if (this._focusSubLbl) {
            this._focusSubLbl.text = this._focusRunning
                ? `Focusing · session ${this._focusSessions + 1}`
                : this._focusSessions > 0 ? `${this._focusSessions} completed today` : 'Focus session · ready';
        }
        if (this._focusToggleBtn)
            this._focusToggleBtn.child.text = this._focusRunning ? 'Pause' : 'Start Focus';
        if (this._focusFill && this._focusTotalSec > 0) {
            const done = 1 - (this._focusRemSec / this._focusTotalSec);
            this._focusFill.scale_x = Math.max(0, Math.min(1, done));
        }
        if (this._presetBtns) {
            for (const [m, b] of Object.entries(this._presetBtns)) {
                if (Number(m) === this._config.focusMin)
                    b.add_style_class_name('di-chip-active');
                else
                    b.remove_style_class_name('di-chip-active');
            }
        }
        for (const chip of [this._idleTimerChip, this._mediaTimerChip]) {
            if (!chip) continue;
            chip.visible = this._focusRunning;
            if (this._focusRunning)
                chip.text = txt;
        }
        if (this._tabButtons?.focus)
            this._tabButtons.focus.dot.visible = this._focusRunning;
        if (this._view === 'idle' || this._view === 'media')
            this._resize();
    }

    _syncWellness() {
        if (this._wellnessBtn) {
            if (this._config.wellness)
                this._wellnessBtn.add_style_class_name('di-chip-active');
            else
                this._wellnessBtn.remove_style_class_name('di-chip-active');
        }
        if (this._config.wellness && !this._wellnessInterval) {
            this._wellnessInterval = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, WELLNESS_SEC, () => {
                if (!Main.layoutManager.primaryMonitor?.inFullscreen) {
                    this.showSmart({
                        iconName: 'face-smile-symbolic',
                        title: 'Take a sip of water & rest your eyes',
                        sub: '20-20-20 break',
                        accentBar: GREEN,
                        durationMs: 6000,
                    });
                }
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!this._config.wellness && this._wellnessInterval) {
            GLib.source_remove(this._wellnessInterval);
            this._wellnessInterval = 0;
        }
    }

    // ---- live audio mixer (volume slider + microphone privacy) -----------

    _watchMixer() {
        try {
            this._mixer = Volume.getMixerControl();
        } catch (e) {
            log(`dynamic-island: mixer unavailable: ${e.message}`);
            return;
        }
        this._mixer.connectObject(
            'state-changed', () => { this._syncVolume(); this._syncMicPrivacy(); },
            'default-sink-changed', () => this._syncVolume(),
            'stream-added', () => this._syncMicPrivacy(),
            'stream-removed', () => this._syncMicPrivacy(),
            this);
        this._syncVolume();
        this._syncMicPrivacy(true);
    }

    _syncVolume() {
        if (!this._mixer)
            return;
        const sink = this._mixer.get_default_sink();
        if (this._sink && this._sink !== sink)
            this._sink.disconnectObject(this);
        this._sink = sink;
        if (!sink)
            return;
        sink.connectObject(
            'notify::volume', () => this._drawVolume(),
            'notify::is-muted', () => this._drawVolume(),
            this);
        this._drawVolume();
    }

    _drawVolume() {
        if (!this._sink || !this._mixer)
            return;
        const max = this._mixer.get_vol_max_norm() || 65536;
        const muted = this._sink.is_muted;
        const frac = muted ? 0 : Math.max(0, Math.min(1, this._sink.volume / max));
        const pct = Math.round(frac * 100);
        this._volFill.scale_x = frac;
        this._volPct.text = muted ? 'Mute' : `${pct}%`;
        const ic = muted || pct === 0 ? 'audio-volume-muted-symbolic'
            : pct < 34 ? 'audio-volume-low-symbolic'
            : pct < 67 ? 'audio-volume-medium-symbolic' : 'audio-volume-high-symbolic';
        this._volMuteBtn.child.icon_name = ic;
    }

    _toggleMute() {
        if (!this._sink)
            return;
        this._sink.change_is_muted(!this._sink.is_muted);
    }

    _setVolumeFromClick(actor, event) {
        if (!this._sink || !this._mixer)
            return Clutter.EVENT_STOP;
        const [x, y] = event.get_coords();
        const [ok, lx] = actor.transform_stage_point(x, y);
        if (!ok)
            return Clutter.EVENT_STOP;
        const frac = Math.max(0, Math.min(1, lx / Math.max(1, actor.width)));
        const max = this._mixer.get_vol_max_norm() || 65536;
        if (this._sink.is_muted && frac > 0)
            this._sink.change_is_muted(false);
        this._sink.volume = Math.round(frac * max);
        this._sink.push_volume();
        return Clutter.EVENT_STOP;
    }

    _stepVolumeScroll(event) {
        if (!this._sink || !this._mixer)
            return Clutter.EVENT_STOP;
        const dir = event.get_scroll_direction();
        let delta = 0;
        if (dir === Clutter.ScrollDirection.UP) delta = 0.05;
        else if (dir === Clutter.ScrollDirection.DOWN) delta = -0.05;
        else if (dir === Clutter.ScrollDirection.SMOOTH) delta = -event.get_scroll_delta()[1] * 0.04;
        if (delta === 0)
            return Clutter.EVENT_STOP;
        const max = this._mixer.get_vol_max_norm() || 65536;
        const cur = this._sink.volume / max;
        const next = Math.max(0, Math.min(1, cur + delta));
        if (this._sink.is_muted && next > 0)
            this._sink.change_is_muted(false);
        this._sink.volume = Math.round(next * max);
        this._sink.push_volume();
        return Clutter.EVENT_STOP;
    }

    _syncMicPrivacy(initial = false) {
        if (!this._mixer)
            return;
        const outputs = this._mixer.get_source_outputs() || [];
        const active = outputs
            .filter(o => !o.is_event_stream() && !SKIPPED_MIC_APPS.includes(o.get_application_id()))
            .map(o => o.get_name() || o.get_description() || 'App');
        const unique = [...new Set(active)];
        const started = unique.find(a => !this._micApps.includes(a));
        this._micApps = unique;

        const on = unique.length > 0;
        this._idleMicDot.visible = on;
        this._mediaMicDot.visible = on;
        if (this._privVal)
            this._privVal.text = on ? `Mic · ${unique[0]}` : 'Clear';

        if (!initial && started) {
            this.showSmart({
                iconName: 'audio-input-microphone-symbolic',
                title: `${started} is using the microphone`,
                dotColor: AMBER,
                durationMs: 4000,
            });
        }
    }

    // ---- live Linux system telemetry (polled only when System tab open) --

    _syncSystemPoll() {
        const run = this.visible && this._view === 'hub' && this._activeTab === 'system';
        if (run && !this._sysInterval) {
            this._pollSystemStats();
            this._sysInterval = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 2, () => {
                this._pollSystemStats();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!run && this._sysInterval) {
            GLib.source_remove(this._sysInterval);
            this._sysInterval = 0;
        }
    }

    _renderCpuStat() {
        const parts = [];
        if (this._cpuPct !== null)
            parts.push(`${this._cpuPct}%`);
        if (this._cpuTemp !== null)
            parts.push(`${this._cpuTemp}°C`);
        this._cpuVal.text = parts.length ? parts.join(' · ') : '—';
        const hot = this._cpuTemp !== null && this._cpuTemp >= 90 ? RED
            : this._cpuTemp !== null && this._cpuTemp >= 80 ? AMBER : null;
        this._cpuVal.set_style(hot ? `color: ${hot};` : null);
    }

    _findCpuTempPath() {
        if (this._cpuTempPath !== undefined)
            return this._cpuTempPath;
        const readStr = p => {
            try {
                const [ok, b] = GLib.file_get_contents(p);
                return ok ? imports.byteArray.toString(b).trim() : '';
            } catch (_e) {
                return '';
            }
        };
        const hwmonNames = ['coretemp', 'k10temp', 'zenpower', 'cpu_thermal', 'acpitz'];
        for (const wanted of hwmonNames) {
            for (let i = 0; i < 16; i++) {
                const dir = `/sys/class/hwmon/hwmon${i}`;
                if (readStr(`${dir}/name`) === wanted && GLib.file_test(`${dir}/temp1_input`, GLib.FileTest.EXISTS)) {
                    this._cpuTempPath = `${dir}/temp1_input`;
                    return this._cpuTempPath;
                }
            }
        }
        const zoneNames = ['x86_pkg_temp', 'TCPU', 'cpu-thermal', 'acpitz'];
        for (const wanted of zoneNames) {
            for (let i = 0; i < 16; i++) {
                const dir = `/sys/class/thermal/thermal_zone${i}`;
                if (readStr(`${dir}/type`) === wanted && GLib.file_test(`${dir}/temp`, GLib.FileTest.EXISTS)) {
                    this._cpuTempPath = `${dir}/temp`;
                    return this._cpuTempPath;
                }
            }
        }
        this._cpuTempPath = null;
        return null;
    }

    _findGpuSource() {
        if (this._gpuSource !== undefined)
            return this._gpuSource;
        const nvidia = GLib.find_program_in_path('nvidia-smi');
        if (nvidia) {
            this._gpuSource = { kind: 'nvidia', bin: nvidia };
            return this._gpuSource;
        }
        for (let i = 0; i < 4; i++) {
            const p = `/sys/class/drm/card${i}/device/gpu_busy_percent`;
            if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
                this._gpuSource = { kind: 'sysfs', path: p };
                return this._gpuSource;
            }
        }
        this._gpuSource = null;
        return null;
    }

    _pollSystemStats() {
        Gio.File.new_for_path('/proc/stat').load_contents_async(this._cancellable, (f, res) => {
            try {
                const [, bytes] = f.load_contents_finish(res);
                const first = imports.byteArray.toString(bytes).split('\n')[0];
                const sample = parseProcStatLine(first);
                if (sample) {
                    if (this._prevCpu)
                        this._cpuPct = cpuPercent(this._prevCpu, sample);
                    this._prevCpu = sample;
                    this._renderCpuStat();
                }
            } catch (_e) {}
        });

        const tempPath = this._findCpuTempPath();
        if (tempPath) {
            Gio.File.new_for_path(tempPath).load_contents_async(this._cancellable, (f, res) => {
                try {
                    const [, bytes] = f.load_contents_finish(res);
                    const c = parseMilliTemp(imports.byteArray.toString(bytes));
                    if (c !== null) {
                        this._cpuTemp = c;
                        this._renderCpuStat();
                    }
                } catch (_e) {}
            });
        }

        const gpu = this._findGpuSource();
        if (gpu?.kind === 'sysfs') {
            Gio.File.new_for_path(gpu.path).load_contents_async(this._cancellable, (f, res) => {
                try {
                    const [, bytes] = f.load_contents_finish(res);
                    const pct = Number(imports.byteArray.toString(bytes).trim());
                    if (Number.isFinite(pct))
                        this._gpuVal.text = `${Math.round(pct)}%`;
                } catch (_e) {}
            });
        } else if (gpu?.kind === 'nvidia' && !this._gpuBusy) {
            this._gpuBusy = true;
            try {
                const proc = Gio.Subprocess.new(
                    [gpu.bin, '--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
                proc.communicate_utf8_async(null, this._cancellable, (p, res) => {
                    this._gpuBusy = false;
                    try {
                        const [, stdout] = p.communicate_utf8_finish(res);
                        const info = parseNvidiaSmi(stdout);
                        if (info) {
                            this._gpuVal.text = info.temp !== null
                                ? `${info.util}% · ${info.temp}°C` : `${info.util}%`;
                        }
                    } catch (_e) {}
                });
            } catch (_e) {
                this._gpuBusy = false;
            }
        }

        Gio.File.new_for_path('/proc/meminfo').load_contents_async(this._cancellable, (f, res) => {
            try {
                const [, bytes] = f.load_contents_finish(res);
                const mem = parseMemInfo(imports.byteArray.toString(bytes));
                if (mem)
                    this._ramVal.text = `${mem.usedGb}/${mem.totalGb}G`;
            } catch (_e) {}
        });
        if (this._powerState)
            this._batVal.text = `${this._powerState.pct}%${this._powerState.plugged ? ' ⚡' : ''}`;
    }

    // ---- Claude usage ----------------------------------------------------

    // Runs claude_usage.py unless the last run is younger than maxAgeSec
    // (one usage API call per run; parsed session logs are cached on disk).
    _pollClaudeUsage(maxAgeSec) {
        const now = GLib.get_monotonic_time();
        if (this._claudeBusy || now - (this._claudeAt ?? -Infinity) < Math.max(0, maxAgeSec - 5) * 1e6)
            return;
        this._claudeBusy = true;
        this._claudeAt = now;
        try {
            const proc = Gio.Subprocess.new(
                ['python3', GLib.build_filenamev([Me.path, 'claude_usage.py'])],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, this._cancellable, (p, res) => {
                this._claudeBusy = false;
                try {
                    const [, stdout] = p.communicate_utf8_finish(res);
                    this._claudeUsage = JSON.parse(stdout);
                    this._renderClaude();
                } catch (_e) {}
            });
        } catch (_e) {
            this._claudeBusy = false;
        }
    }

    _renderClaude() {
        const u = this._claudeUsage;
        if (!u || !this._claudeSession)
            return;
        const lim = u.limits ?? {};
        const meter = (m, l, fmt) => {
            if (!l) {
                m.pct.text = '—';
                m.pct.set_style(null);
                m.fill.scale_x = 0;
                m.reset.text = 'Sign in to Claude Code for plan usage';
                return;
            }
            const pct = Math.round(l.pct);
            const c = pct >= 90 ? RED : pct >= 75 ? AMBER : null;
            m.pct.text = `${pct}%`;
            m.pct.set_style(c ? `color: ${c};` : null);
            m.fill.set_style(c ? `background-color: ${c};` : null);
            m.fill.ease({
                scale_x: Math.min(1, Math.max(0, l.pct / 100)),
                duration: 420, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
            const reset = l.resets_at && GLib.DateTime.new_from_iso8601(l.resets_at, null);
            m.reset.text = reset ? `Resets ${reset.to_local().format(fmt)}` : '';
        };
        meter(this._claudeSession, lim.session, '%-l:%M %p');
        meter(this._claudeWeek, lim.week, '%a %-l:%M %p');
        const total = t => t.input + t.output + t.cache_write + t.cache_read;
        this._claudeTokens.text = `Claude Code tokens — today ${formatTokens(total(u.today))} ` +
            `(${formatTokens(u.today.output)} out) · 7 days ${formatTokens(total(u.week))} ` +
            `(${formatTokens(u.week.output)} out)`;
    }

    // ---- notification history --------------------------------------------

    _recordNotif(notification, info) {
        const old = this._notifHistory.find(e => e.notification === notification);
        if (old) {
            this._notifHistory = this._notifHistory.filter(e => e !== old);
            this._forgetNotif(old, false);
        }
        const entry = { ...info, at: GLib.get_real_time(), notification };
        entry.destroyId = notification.connect('destroy', () => (entry.notification = null));
        this._notifHistory.unshift(entry);
        for (const e of this._notifHistory.splice(NOTIF_HISTORY_MAX))
            this._forgetNotif(e, false);
        if (!(this._view === 'hub' && this._activeTab === 'notifs'))
            this._tabButtons.notifs.dot.visible = true;
        this._renderNotifList();
    }

    // Drop our handle on an entry's live notification; optionally close it in GNOME's tray too.
    _forgetNotif(entry, closeLive) {
        const n = entry.notification;
        if (!n)
            return;
        entry.notification = null;
        n.disconnect(entry.destroyId);
        if (closeLive)
            n.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
    }

    _removeNotifEntry(entry, closeLive) {
        this._notifHistory = this._notifHistory.filter(e => e !== entry);
        this._forgetNotif(entry, closeLive);
        if (!this._notifHistory.length)
            this._tabButtons.notifs.dot.visible = false;
        this._renderNotifList();
        if (this._view === 'hub')
            this._resize();
    }

    _clearNotifs() {
        for (const e of this._notifHistory)
            this._forgetNotif(e, false);
        this._notifHistory = [];
        // Same as the Clear button in GNOME's calendar drop-down.
        Main.panel.statusArea.dateMenu._messageList?._sectionList?.get_children()
            .forEach(section => section.clear?.());
        this._tabButtons.notifs.dot.visible = false;
        this._renderNotifList();
        if (this._view === 'hub')
            this._resize();
    }

    _renderNotifList() {
        if (!this._notifList)
            return;
        this._notifList.destroy_all_children();
        const count = this._notifHistory.length;
        this._notifCount.text = count ? `Notifications · ${count}` : 'Notifications';
        if (!count) {
            this._notifList.add_child(label('di-shelf-empty di-dim', 'No notifications'));
            return;
        }
        const now = GLib.get_real_time();
        for (const entry of this._notifHistory) {
            const row = this._box('di-shelf-item-inner');
            row.x_align = Clutter.ActorAlign.FILL;
            row.add_child(new St.Icon({
                gicon: entry.gicon, fallback_icon_name: 'preferences-system-notifications-symbolic',
                style_class: 'di-notif-row-icon', y_align: Clutter.ActorAlign.CENTER,
            }));
            const text = this._box('di-notif-row-text', true);
            text.x_expand = true;
            text.x_align = Clutter.ActorAlign.FILL;
            const title = label('di-shelf-item-text di-notif-row-line', entry.title);
            const meta = label('di-shelf-item-meta di-notif-row-line di-dim',
                [entry.app !== entry.title ? entry.app : '', `${formatSpan((now - entry.at) / 1e6)} ago`, entry.body]
                    .filter(Boolean).join(' · '));
            for (const l of [title, meta]) {
                l.x_align = Clutter.ActorAlign.START;
                l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                text.add_child(l);
            }
            row.add_child(text);
            const close = new St.Button({
                style_class: 'di-icon-btn', child: icon('window-close-symbolic', 'di-mini-icon'),
                can_focus: true, y_align: Clutter.ActorAlign.CENTER,
            });
            close.connect('clicked', () => this._removeNotifEntry(entry, true));
            row.add_child(close);

            const btn = new St.Button({ style_class: 'di-shelf-item', child: row, can_focus: true, x_expand: true });
            btn.connect('clicked', () => {
                const n = entry.notification;
                this._removeNotifEntry(entry, false);
                if (n) {
                    n.activate();
                    this._collapseHub();
                }
            });
            this._notifList.add_child(btn);
        }
    }

    // ---- idle glance: pill rotates clock -> one line per tab ----------------

    _syncGlance() {
        const run = this.visible && this._view === 'idle';
        if (run && !this._timers.glance) {
            this._timer('glance', GLANCE_MS, () => this._nextGlance());
        } else if (!run && (this._timers.glance || this._glance)) {
            this._timer('glance', null);
            this._glanceIdx = 0;
            this._applyGlance(null, false);
        }
    }

    _nextGlance() {
        const items = this._glanceItems();
        this._glanceIdx = (this._glanceIdx + 1) % items.length;
        this._applyGlance(items[this._glanceIdx], true);
        this._timer('glance', GLANCE_MS, () => this._nextGlance());
    }

    // items[0] is null = plain clock; the rest appear only when they have something to say.
    _glanceItems() {
        const items = [null];

        const lim = this._claudeUsage?.limits;
        if (lim?.session || lim?.week) {
            const p = l => (l ? `${Math.round(l.pct)}%` : '—');
            items.push({
                tab: 'claude', gicon: CLAUDE_GICON,
                text: `Session ${p(lim.session)} · Week ${p(lim.week)}`,
                pct: Math.max(lim.session?.pct ?? 0, lim.week?.pct ?? 0),
            });
        }

        if (this._prayerTimes || this._config.prayerLat !== undefined) {
            try {
                const now = this._ensurePrayerTimes();
                const next = getNextPrayer(now.get_hour() * 3600 + now.get_minute() * 60 + now.get_second(),
                    this._prayerTimes);
                items.push({
                    tab: 'prayer', gicon: new Gio.ThemedIcon({ name: 'weather-clear-night-symbolic' }),
                    text: `${next.nameEn} in ${formatSpan(next.remainingSec)}`,
                });
            } catch (_e) {}
        }

        const read = path => {
            try {
                const [ok, bytes] = GLib.file_get_contents(path);
                return ok ? imports.byteArray.toString(bytes) : '';
            } catch (_e) {
                return '';
            }
        };
        const cpuSample = parseProcStatLine(read('/proc/stat').split('\n')[0]);
        const cpu = cpuSample && this._glancePrevCpu ? cpuPercent(this._glancePrevCpu, cpuSample) : null;
        this._glancePrevCpu = cpuSample;
        const mem = parseMemInfo(read('/proc/meminfo'));
        const sys = [cpu !== null ? `CPU ${cpu}%` : '', mem ? `RAM ${mem.usedGb}/${mem.totalGb}G` : '']
            .filter(Boolean).join(' · ');
        if (sys) {
            items.push({
                tab: 'system', gicon: new Gio.ThemedIcon({ name: 'utilities-system-monitor-symbolic' }),
                text: sys,
            });
        }

        const last = this._notifHistory[0];
        if (last) {
            items.push({
                tab: 'notifs',
                gicon: last.gicon ?? new Gio.ThemedIcon({ name: 'preferences-system-notifications-symbolic' }),
                text: last.app && last.app !== last.title ? `${last.app}: ${last.title}` : last.title,
            });
        }
        return items;
    }

    _applyGlance(item, animate) {
        this._glance = item;
        const apply = () => {
            this._idleTime.visible = !item;
            this._idleDate.visible = !item;
            this._glanceBox.visible = !!item;
            if (item) {
                this._glanceIcon.gicon = item.gicon;
                this._glanceText.text = item.text;
                const c = item.pct >= 90 ? RED : item.pct >= 75 ? AMBER : null;
                this._glanceText.set_style(c ? `color: ${c};` : null);
            }
            if (this._view === 'idle')
                this._resize();
        };
        const main = this._idleMain;
        main.remove_all_transitions();
        if (!animate || this._view !== 'idle' || !St.Settings.get().enable_animations) {
            main.set({ opacity: 255, translation_y: 0 });
            apply();
            return;
        }
        main.ease({
            opacity: 0, translation_y: -4, duration: 140, mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                apply();
                main.translation_y = 4;
                main.ease({
                    opacity: 255, translation_y: 0, duration: 220, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            },
        });
    }

    // ---- notifications ---------------------------------------------------

    _appByName(name) {
        if (!name)
            return null;
        if (this._appCache.has(name))
            return this._appCache.get(name);
        const app = appByName(name);
        this._appCache.set(name, app);
        return app;
    }

    _ensureArtCache() {
        if (!this._artDirReady) {
            GLib.mkdir_with_parents(ART_CACHE, 0o700);
            this._artDirReady = true;
        }
    }

    showNotification(notification) {
        this._notification?.disconnectObject(this);
        this._notification = notification;
        notification.connectObject('destroy', () => this._dismiss(), this);

        const app = notification.source.app ?? notification.source._app ??
            this._appByName(notification.source.title);
        this._setNotifIcon(notification, app);

        const unmark = s => (s ?? '').replace(/<[^>]*>/g, '');
        let lines = unmark(notification.bannerBodyText).split('\n').map(l => l.trim()).filter(Boolean);
        let appName = app?.get_name() ?? notification.source.title;
        if (BROWSER_RE.test(app?.get_id() ?? '')) {
            const i = lines.findIndex(l => HOST_RE.test(l));
            if (i !== -1)
                appName = siteName(lines.splice(i, 1)[0]);
        }
        const title = unmark(notification.title).replace(/\s*\n\s*/g, ' ').trim() || appName;
        this._notifTitle.text = title;
        this._notifApp.text = appName;
        this._notifApp.visible = !!appName && appName !== title;
        this._notifBody.text = lines.join('  ');
        this._notifBody.visible = lines.length > 0;
        this._recordNotif(notification, {
            title, app: appName, body: lines.join('  '),
            gicon: notification.gicon ?? app?.get_icon() ?? null,
        });

        const critical = notification.urgency === MessageTray.Urgency.CRITICAL;
        this._timer('notif', this._pad.hover ? null : critical ? 10000 : NOTIF_MS, () => this._dismiss());
        this._refresh(true);
    }

    _applyNotifPicture(path, app) {
        const bin = this._notifIcon, glyph = bin.child;
        bin.set_style(`background-image: url("${path.replace(/"/g, '\\"')}");`);
        bin.remove_style_class_name('di-glyph');
        glyph.visible = false;
        this._notifBadge.gicon = app?.get_icon() ?? null;
        this._notifBadge.visible = !!this._notifBadge.gicon;
    }

    _setNotifIcon(notification, app) {
        const bin = this._notifIcon, glyph = bin.child;
        const cached = this._resolveImagePath(notification.gicon, path => {
            if (this._notification === notification)
                this._applyNotifPicture(path, app);
        });
        if (cached) {
            this._applyNotifPicture(cached, app);
            return;
        }
        bin.set_style(null);
        bin.remove_style_class_name('di-glyph');
        glyph.visible = true;
        this._notifBadge.gicon = app?.get_icon() ?? null;
        this._notifBadge.visible = false;
        if (app?.get_icon()) {
            glyph.set({ gicon: app.get_icon(), icon_size: 38 });
        } else {
            bin.add_style_class_name('di-glyph');
            glyph.set({ gicon: notification.gicon ?? notification.source.getIcon(), icon_size: 20 });
        }
    }

    _resolveImagePath(gicon, onAsyncReady) {
        try {
            if (gicon instanceof Gio.FileIcon)
                return gicon.get_file().get_path();
            if (gicon instanceof Gio.BytesIcon) {
                const gbytes = gicon.get_bytes();
                const sum = GLib.compute_checksum_for_bytes(GLib.ChecksumType.MD5, gbytes);
                const path = GLib.build_filenamev([ART_CACHE, `n-${sum}.png`]);
                if (this._imageCache.has(path) || GLib.file_test(path, GLib.FileTest.EXISTS)) {
                    this._imageCache.add(path);
                    return path;
                }
                this._ensureArtCache();
                Gio.File.new_for_path(path).replace_contents_bytes_async(
                    gbytes, null, false, Gio.FileCreateFlags.NONE, this._cancellable, (file, res) => {
                        try {
                            file.replace_contents_finish(res);
                            this._imageCache.add(path);
                            onAsyncReady(path);
                        } catch (_e) {}
                    });
                return null;
            }
            if (gicon instanceof GdkPixbuf.Pixbuf) {
                const sum = GLib.compute_checksum_for_bytes(GLib.ChecksumType.MD5, gicon.read_pixel_bytes());
                const path = GLib.build_filenamev([ART_CACHE,
                    `n-${gicon.get_width()}x${gicon.get_height()}-${sum}.png`]);
                if (this._imageCache.has(path) || GLib.file_test(path, GLib.FileTest.EXISTS)) {
                    this._imageCache.add(path);
                    return path;
                }
                this._ensureArtCache();
                Gio.File.new_for_path(path).replace_async(
                    null, false, Gio.FileCreateFlags.NONE, GLib.PRIORITY_DEFAULT, this._cancellable, (file, res) => {
                        let stream;
                        try {
                            stream = file.replace_finish(res);
                        } catch (_e) {
                            return;
                        }
                        gicon.save_to_streamv_async(stream, 'png', [], [], this._cancellable, (_o, r2) => {
                            try {
                                GdkPixbuf.Pixbuf.save_to_stream_finish(r2);
                            } catch (_e) {
                                stream.close_async(GLib.PRIORITY_LOW, null, null);
                                return;
                            }
                            stream.close_async(GLib.PRIORITY_DEFAULT, this._cancellable, (s, r3) => {
                                try {
                                    s.close_finish(r3);
                                    this._imageCache.add(path);
                                    onAsyncReady(path);
                                } catch (_e) {}
                            });
                        });
                    });
                return null;
            }
            return null;
        } catch (e) {
            log(`dynamic-island: notification image: ${e.message}`);
            return null;
        }
    }

    _dismiss() {
        this._timer('notif', null);
        this._notification?.disconnectObject(this);
        this._notification = null;
        this._refresh();
    }

    // ---- OSD -------------------------------------------------------------

    showOsd(gicon, text, level, maxLevel) {
        this._osdIcon.gicon = gicon;
        const hasLevel = level !== null && level !== undefined;
        this._track.visible = hasLevel;
        if (hasLevel) {
            const frac = Math.max(0, Math.min(1, level / (maxLevel || 1)));
            if (this._view === 'osd' && St.Settings.get().enable_animations) {
                this._fill.ease({ scale_x: frac, duration: 140, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            } else {
                this._fill.remove_all_transitions();
                this._fill.scale_x = frac;
            }
            const pct = text || `${Math.round(level * 100)}%`;
            if (this._osdLabel.text !== pct)
                this._osdLabel.text = pct;
        } else {
            const t = text ?? '';
            if (this._osdLabel.text !== t)
                this._osdLabel.text = t;
        }
        this._osd = true;
        this._timer('osd', OSD_MS, () => {
            this._osd = false;
            this._refresh();
        });
        this._refresh();
    }

    // ---- system events (battery, charging, Wi-Fi) ------------------------

    showEvent(gicon, title, detail, color = null) {
        const tint = color ? `color: ${color};` : null;
        this._eventIcon.gicon = gicon;
        this._eventIcon.set_style(tint);
        this._eventTitle.text = title;
        this._eventDetail.text = detail ?? '';
        this._eventDetail.set_style(tint);
        this._event = true;
        this._timer('event', EVENT_MS, () => {
            this._event = false;
            this._refresh();
        });
        this._refresh(true);
    }

    _watchPower() {
        this._power = new PowerProxy(Gio.DBus.system, 'org.freedesktop.UPower',
            '/org/freedesktop/UPower/devices/DisplayDevice', (proxy, error) => {
                if (error) {
                    log(`dynamic-island: UPower unavailable: ${error.message}`);
                    return;
                }
                proxy.connectObject('g-properties-changed', () => this._onPower(), this);
                this._onPower();
            }, this._cancellable);
    }

    _onPower() {
        const { State, Percentage, IsPresent, IconName } = this._power;
        if (!IsPresent)
            return;
        const S = UPower.DeviceState;
        const pct = Math.round(Percentage);
        const plugged = [S.CHARGING, S.FULLY_CHARGED, S.PENDING_CHARGE].includes(State);
        const prev = this._powerState;
        this._powerState = { plugged, pct, State };
        if (this._batVal)
            this._batVal.text = `${pct}%${plugged ? ' ⚡' : ''}`;
        if (!prev)
            return;

        const gicon = new Gio.ThemedIcon({ name: IconName || 'battery-symbolic' });
        if (plugged !== prev.plugged) {
            if (plugged)
                this._boostHappyEyes(10);
            this.showEvent(gicon, plugged ? 'Charging' : 'On battery', `${pct}%`, plugged ? GREEN : null);
        }
        else if (State === S.FULLY_CHARGED && prev.State !== S.FULLY_CHARGED)
            this.showEvent(gicon, 'Fully charged', `${pct}%`, GREEN);
        else if (!plugged && LOW_LEVELS.some(t => prev.pct > t && pct <= t))
            this.showEvent(gicon, 'Low battery', `${pct}%`, RED);
    }

    _watchNetwork() {
        NM.Client.new_async(this._cancellable, (_o, res) => {
            try {
                this._nm = NM.Client.new_finish(res);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    log(`dynamic-island: NetworkManager unavailable: ${e.message}`);
                return;
            }
            this._netKey = this._netState().key;
            this._nm.connectObject('notify::primary-connection',
                () => this._timer('net', 700, () => this._onNetwork()), this);
        });
    }

    _netState() {
        const ac = this._nm.get_primary_connection();
        if (!ac)
            return { key: 'none' };
        const type = ac.get_connection_type();
        return { key: `${type}:${ac.get_id()}`, ac, type };
    }

    _onNetwork() {
        const { key, ac, type } = this._netState();
        if (key === this._netKey)
            return;
        const wasWifi = this._netKey.startsWith('802-11-wireless');
        this._netKey = key;

        if (!ac) {
            this.showEvent(new Gio.ThemedIcon({ name: 'network-offline-symbolic' }),
                wasWifi ? 'Wi-Fi disconnected' : 'Offline', null, RED);
        } else if (type === '802-11-wireless') {
            const ap = ac.get_devices()[0]?.get_active_access_point?.();
            const s = ap?.get_strength() ?? 100;
            const level = s > 80 ? 'excellent' : s > 55 ? 'good' : s > 30 ? 'ok' : 'weak';
            this.showEvent(new Gio.ThemedIcon({ name: `network-wireless-signal-${level}-symbolic` }),
                ac.get_id(), 'Connected', BLUE);
        } else if (type === '802-3-ethernet') {
            this.showEvent(new Gio.ThemedIcon({ name: 'network-wired-symbolic' }),
                'Ethernet', 'Connected', BLUE);
        } else {
            this.showEvent(new Gio.ThemedIcon({ name: 'network-vpn-symbolic' }),
                ac.get_id(), 'Connected', BLUE);
        }
    }

    // ---- media (MPRIS) ---------------------------------------------------

    _watchPlayers() {
        const bus = Gio.DBus.session;
        this._nameSub = bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus',
            'NameOwnerChanged', '/org/freedesktop/DBus', null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _sig, params) => {
                const [name, oldOwner, newOwner] = params.deep_unpack();
                if (name.startsWith(MPRIS_PREFIX) && newOwner && !oldOwner)
                    this._addPlayer(name);
            });
        this._seekSub = bus.signal_subscribe(null, 'org.mpris.MediaPlayer2.Player',
            'Seeked', '/org/mpris/MediaPlayer2', null, Gio.DBusSignalFlags.NONE,
            () => {
                if (this.visible && this._view === 'hub' && this._activeTab === 'music' && this._player)
                    this._pollPositionOnly();
            });
        bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, null, Gio.DBusCallFlags.NONE, -1, this._cancellable, (c, res) => {
                try {
                    const [names] = c.call_finish(res).deep_unpack();
                    names.filter(n => n.startsWith(MPRIS_PREFIX)).forEach(n => this._addPlayer(n));
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        logError(e, 'dynamic-island');
                }
            });
    }

    _addPlayer(name) {
        if (this._players.has(name))
            return;
        const player = new Mpris.MprisPlayer(name);
        this._players.set(name, player);
        player.connect('changed', () => this._syncPlayer());
        player.connect('closed', () => {
            this._players.delete(name);
            this._syncPlayer();
        });
    }

    _syncPlayer() {
        const players = [...this._players.values()];
        const p = players.find(x => x.status === 'Playing') ??
            (players.includes(this._player) && this._player.status === 'Paused' ? this._player : null);
        const switched = p !== this._player;
        this._player = p;
        if (!p) {
            this._title.text = 'Nothing playing';
            this._artist.text = 'Play audio in Spotify, browser or VLC';
            this._mediaTitleSmall.text = '';
            this._playerBadge.visible = false;
            this._playBtn.child.icon_name = 'media-playback-start-symbolic';
            this._prevBtn.reactive = false;
            this._nextBtn.reactive = false;
            this._progress.visible = false;
            this._setArt(null);
        } else {
            const title = p.trackTitle ?? '';
            const artist = p.trackArtists.join(', ');
            const playIcon = p.status === 'Playing'
                ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            if (this._title.text !== title)
                this._title.text = title || 'Playing';
            if (this._mediaTitleSmall.text !== title)
                this._mediaTitleSmall.text = title || 'Playing';
            if (this._artist.text !== artist)
                this._artist.text = artist || p._mprisProxy?.Identity || '';
            if (this._playBtn.child.icon_name !== playIcon)
                this._playBtn.child.icon_name = playIcon;
            this._prevBtn.reactive = !!p.canGoPrevious;
            this._nextBtn.reactive = !!p.canGoNext;
            this._setArt(p.trackCoverUrl);

            if (switched) {
                const entry = p._mprisProxy?.DesktopEntry;
                const app = (entry && Shell.AppSystem.get_default().lookup_app(`${entry}.desktop`)) ||
                    this._appByName(p._mprisProxy?.Identity);
                this._playerBadge.gicon = app?.get_icon() ?? null;
                this._playerBadge.visible = !!this._playerBadge.gicon;
            }
            const track = `${title}\n${artist}`;
            if (track !== this._trackKey && p.status === 'Playing' && this._trackKey !== undefined) {
                this._selectTab('music', false);
                this._peek = true;
                this._timer('peek', PEEK_MS, () => {
                    this._peek = false;
                    this._refresh();
                });
            }
            if (track !== this._trackKey || switched) {
                this._posBase = 0;
                this._posAt = GLib.get_monotonic_time();
                this._pollPosition();
            }
            this._trackKey = track;
        }
        this._refresh();
        this._syncBars();
    }

    // ---- seek bar --------------------------------------------------------

    _syncProgressPoll() {
        const run = this.visible && this._view === 'hub' && this._activeTab === 'music' &&
            this._player?.status === 'Playing';
        if (run && !this._progressId) {
            this._progressTick = 0;
            this._pollPosition();
            this._progressId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this._progressTick = (this._progressTick + 1) % 5;
                if (this._progressTick === 0)
                    this._pollPositionOnly();
                else
                    this._drawProgress('glide');
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!run && this._progressId) {
            GLib.source_remove(this._progressId);
            this._progressId = 0;
            this._seekFill.remove_all_transitions();
            if (this.visible && this._view === 'hub' && this._activeTab === 'music')
                this._pollPositionOnly();
        }
    }

    _pollPosition() {
        const p = this._player;
        if (!p)
            return;
        Gio.DBus.session.call(p._busName, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties',
            'GetAll', new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']), null,
            Gio.DBusCallFlags.NONE, 1000, this._cancellable, (c, res) => {
                try {
                    const [props] = c.call_finish(res).deep_unpack();
                    if (p !== this._player)
                        return;
                    const meta = props.Metadata?.deep_unpack() ?? {};
                    this._posBase = Number(props.Position?.deep_unpack() ?? 0);
                    this._posAt = GLib.get_monotonic_time();
                    this._length = Number(meta['mpris:length']?.deep_unpack() ?? 0);
                    this._trackId = meta['mpris:trackid']?.deep_unpack() ?? null;
                    this._canSeek = props.CanSeek?.deep_unpack() ?? false;
                    const rate = Number(props.Rate?.deep_unpack() ?? 1);
                    this._rate = rate > 0 ? rate : 1;
                    this._drawProgress('snap');
                } catch (_e) {}
            });
    }

    _pollPositionOnly() {
        const p = this._player;
        if (!p)
            return;
        Gio.DBus.session.call(p._busName, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties',
            'Get', new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2.Player', 'Position']), null,
            Gio.DBusCallFlags.NONE, 1000, this._cancellable, (c, res) => {
                try {
                    const [v] = c.call_finish(res).deep_unpack();
                    if (p !== this._player)
                        return;
                    this._posBase = Number(v.deep_unpack() ?? 0);
                    this._posAt = GLib.get_monotonic_time();
                    this._drawProgress(this._progressId ? 'glide' : 'snap');
                } catch (_e) {}
            });
    }

    _currentPos() {
        const len = this._length ?? 0;
        let pos = this._posBase;
        if (this._player?.status === 'Playing' && this._posAt)
            pos += (GLib.get_monotonic_time() - this._posAt) * this._rate;
        return Math.max(0, Math.min(pos, len));
    }

    _drawProgress(mode = 'snap') {
        const len = this._length ?? 0;
        const show = len > 0;
        if (this._progress.visible !== show) {
            this._progress.visible = show;
            if (this._view === 'hub')
                this._resize();
        }
        if (!show)
            return;
        const pos = this._currentPos();
        const fmt = us => {
            const s = Math.floor(us / 1e6);
            return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        };
        const el = fmt(pos), rem = `-${fmt(len - pos)}`;
        if (this._elapsed.text !== el)
            this._elapsed.text = el;
        if (this._remaining.text !== rem)
            this._remaining.text = rem;
        this._seekHit.reactive = !!this._canSeek;
        if (!this._canSeek && this._seekTrack.scale_y !== 1)
            this._seekTrack.scale_y = 1;

        const frac = pos / len;
        const animate = St.Settings.get().enable_animations;
        const playing = this.visible && this._view === 'hub' && this._activeTab === 'music' &&
            this._player?.status === 'Playing' && this._rate > 0;
        const startGlide = () => {
            const nextFrac = Math.min(1, (this._currentPos() + 1e6 * this._rate) / len);
            this._seekFill.ease({
                scale_x: nextFrac, duration: 1000, mode: Clutter.AnimationMode.LINEAR,
            });
        };

        if (mode === 'seek' && animate) {
            this._seekFill.remove_all_transitions();
            this._seekFill.ease({
                scale_x: frac, duration: 140, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => {
                    if (this._progressId && this.visible && this._view === 'hub' &&
                        this._activeTab === 'music' && this._player?.status === 'Playing' && this._rate > 0)
                        startGlide();
                },
            });
        } else if (mode === 'glide' && playing && animate) {
            if (Math.abs(this._seekFill.scale_x - frac) > 0.015)
                this._seekFill.scale_x = frac;
            startGlide();
        } else {
            this._seekFill.remove_all_transitions();
            this._seekFill.scale_x = frac;
            if (playing && animate)
                startGlide();
        }
    }

    _seekTo(actor, event) {
        const p = this._player;
        if (!p || !this._length || !this._canSeek)
            return Clutter.EVENT_STOP;
        const [x, y] = event.get_coords();
        const [ok, lx] = actor.transform_stage_point(x, y);
        if (!ok)
            return Clutter.EVENT_STOP;
        const target = Math.round(Math.max(0, Math.min(1, lx / actor.width)) * this._length);
        const [method, args] = this._trackId && GLib.Variant.is_object_path(this._trackId)
            ? ['SetPosition', new GLib.Variant('(ox)', [this._trackId, target])]
            : ['Seek', new GLib.Variant('(x)', [target - Math.round(this._currentPos())])];
        Gio.DBus.session.call(p._busName, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player',
            method, args, null, Gio.DBusCallFlags.NONE, 1000, this._cancellable, (c, res) => {
                try {
                    c.call_finish(res);
                } catch (e) {
                    log(`dynamic-island: seek failed: ${e.message}`);
                }
                this._pollPositionOnly();
            });
        this._posBase = target;
        this._posAt = GLib.get_monotonic_time();
        this._drawProgress('seek');
        return Clutter.EVENT_STOP;
    }

    _setArt(url) {
        if (url === this._artUrl)
            return;
        this._artUrl = url;
        if (!url) {
            this._applyArt(null);
        } else if (url.startsWith('file://')) {
            this._applyArt(Gio.File.new_for_uri(url).get_path());
        } else {
            const path = GLib.build_filenamev([ART_CACHE,
                GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, url, -1)]);
            if (this._imageCache.has(path) || GLib.file_test(path, GLib.FileTest.EXISTS)) {
                this._imageCache.add(path);
                this._applyArt(path);
                return;
            }
            Gio.File.new_for_uri(url).load_contents_async(this._cancellable, (f, res) => {
                let bytes;
                try {
                    [, bytes] = f.load_contents_finish(res);
                } catch (_e) {
                    return;
                }
                this._ensureArtCache();
                Gio.File.new_for_path(path).replace_contents_bytes_async(
                    new GLib.Bytes(bytes), null, false, Gio.FileCreateFlags.NONE, this._cancellable, (out, r2) => {
                        try {
                            out.replace_contents_finish(r2);
                            this._imageCache.add(path);
                            if (this._artUrl === url)
                                this._applyArt(path);
                        } catch (_e) {}
                    });
            });
        }
    }

    _applyArt(path) {
        this._artPath = path;
        const css = path ? `background-image: url("${path.replace(/"/g, '\\"')}");` : null;
        for (const bin of [this._artSmall, this._artBig]) {
            bin.set_style(css);
            bin.child.visible = !path;
        }
        const setBarAccent = accent => {
            const style = accent ? `background-color: ${accent};` : null;
            for (const bar of [...this._barsSmall, ...this._barsBig])
                bar.set_style(style);
        };
        if (!path) {
            setBarAccent(null);
            return;
        }
        this._accentFromAsync(path, accent => {
            if (this._artPath === path)
                setBarAccent(accent);
        });
    }

    _accentFromAsync(path, cb) {
        if (this._accentCache.has(path)) {
            cb(this._accentCache.get(path));
            return;
        }
        Gio.File.new_for_path(path).read_async(GLib.PRIORITY_LOW, this._cancellable, (file, res) => {
            let stream;
            try {
                stream = file.read_finish(res);
            } catch (_e) {
                return;
            }
            GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 8, 8, false, this._cancellable, (_o, r2) => {
                try {
                    const accent = accentFromPixbuf(GdkPixbuf.Pixbuf.new_from_stream_finish(r2));
                    if (this._accentCache.size > 64)
                        this._accentCache.clear();
                    this._accentCache.set(path, accent);
                    cb(accent);
                } catch (_e) {
                } finally {
                    stream.close_async(GLib.PRIORITY_LOW, null, null);
                }
            });
        });
    }

    _syncBars() {
        const showMusicBars = this._view === 'media' || (this._view === 'hub' && this._activeTab === 'music');
        const run = this.visible && this._player?.status === 'Playing' &&
            showMusicBars && St.Settings.get().enable_animations;
        const next = run ? (this._view === 'media' ? this._barsSmall : this._barsBig) : null;
        if (next === this._activeBars)
            return;
        if (this._activeBars) {
            for (const bar of this._activeBars) {
                bar.remove_all_transitions();
                if (this.visible)
                    bar.ease({ scale_y: 0.3, duration: 240, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
                else
                    bar.scale_y = 0.3;
            }
        }
        this._activeBars = next;
        if (next) {
            const children = next.get_children();
            for (let i = 0; i < children.length; i++) {
                children[i]._up = i % 2 === 0;
                this._stepBar(children[i], next, i);
            }
        }
    }

    _stepBar(bar, group, i) {
        if (this._activeBars !== group)
            return;
        bar._up = !bar._up;
        const target = bar._up ? 0.62 + Math.random() * 0.38 : 0.2 + Math.random() * 0.26;
        bar.ease({
            scale_y: target,
            duration: BAR_PERIODS[i % BAR_PERIODS.length] + Math.round(Math.random() * 55),
            mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
            onComplete: () => this._stepBar(bar, group, i),
        });
    }

    // ---- teardown --------------------------------------------------------

    _onDestroy() {
        this._activeBars = null;
        this._morph?.stop();
        if (this._tabIndLater) {
            Meta.later_remove(this._tabIndLater);
            this._tabIndLater = 0;
        }
        this._cancellable.cancel();
        for (const id of Object.values(this._timers))
            if (id) GLib.source_remove(id);
        for (const key of ['_progressId', '_focusInterval', '_wellnessInterval', '_eyeInterval', '_blinkTimeout', '_sysInterval', '_claudeInterval', '_prayerAlertInterval', '_prayerTickInterval', '_dhikrInterval']) {
            if (this[key]) {
                GLib.source_remove(this[key]);
                this[key] = 0;
            }
        }
        if (this._dlMonitor) {
            this._dlMonitor.cancel();
            this._dlMonitor = null;
        }
        this._selection?.disconnectObject(this);
        this._mixer?.disconnectObject(this);
        this._sink?.disconnectObject(this);
        this._power?.disconnectObject(this);
        this._nm?.disconnectObject(this);
        AppFavorites.getAppFavorites().disconnectObject(this);
        Gio.DBus.session.signal_unsubscribe(this._nameSub);
        Gio.DBus.session.signal_unsubscribe(this._seekSub);
        this._notification?.disconnectObject(this);
        for (const e of this._notifHistory)
            this._forgetNotif(e, false);
        for (const p of this._players.values()) {
            p.disconnectAll();
            try {
                p._close();
            } catch (_e) {}
        }
        this._players.clear();
        this._accentCache.clear();
        this._imageCache.clear();
        this._appCache.clear();
        this._hit.destroy();
    }
});

class Extension {
    enable() {
        const dateMenu = Main.panel.statusArea.dateMenu;
        Main.panel.add_style_class_name('di-panel');
        dateMenu.container.opacity = 0;

        const island = this._island = new Island();
        const ui = Main.layoutManager.uiGroup;
        ui.add_child(island);
        ui.set_child_below_sibling(island, global.top_window_group);
        Main.layoutManager.addChrome(island._hit, { trackFullscreen: true });
        island.start();

        Main.messageTray._showNotification = function () {
            const n = this._notificationQueue.shift();
            this.emit('queue-changed');
            island.showNotification(n);
        };

        const osd = Main.osdWindowManager;
        const stock = Object.getPrototypeOf(osd).show;
        osd.show = function (monitorIndex, ...args) {
            if (Main.layoutManager.primaryMonitor?.inFullscreen)
                return stock.call(this, monitorIndex, ...args);
            return island.showOsd(...args);
        };
    }

    disable() {
        delete Main.osdWindowManager.show;
        delete Main.messageTray._showNotification;
        this._island.destroy();
        this._island = null;
        const dateMenu = Main.panel.statusArea.dateMenu;
        dateMenu.container.opacity = 255;
        Main.panel.remove_style_class_name('di-panel');
    }
}

function init() {
    return new Extension();
}
