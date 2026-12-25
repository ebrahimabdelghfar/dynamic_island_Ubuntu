'use strict';
// Dynamic Island for GNOME Shell 42 (Linux).
// GPU-shaded floating glass capsule at top centre with damped spring physics:
//   idle (time, date, cursor-tracking eyes, live badges)
//   media (compact cover + time + accent waveform)
//   hub (expanded capsule: Music + Volume, Apps, Shelf/Clipboard, Focus, System/Themes)
//   smart (clipboard math/color/URL actions, downloads, mic privacy, focus celebration)
//   notif (incoming notification banner) · event (power/network) · osd (volume/brightness)

const { Clutter, Gio, GLib, GObject, GnomeBluetooth, Graphene, Meta, NM, Pango, Shell, St, GdkPixbuf, UPowerGlib: UPower } = imports.gi;
const Cairo = imports.cairo;
const Main = imports.ui.main;
const Mpris = imports.ui.mpris;
const MessageTray = imports.ui.messageTray;
const AppFavorites = imports.ui.appFavorites;
const Volume = imports.ui.status.volume;
const ExtensionUtils = imports.misc.extensionUtils;
const PangoCairo = imports.gi.PangoCairo;
const { loadInterfaceXML } = imports.misc.fileUtils;

const Me = ExtensionUtils.getCurrentExtension();
const {
    THEMES,
    THEME_ORDER,
    EYE_MOODS,
    EYE_MOOD_ORDER,
    resolveEyeMood,
    notchRadii,
    rulerMinute,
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
    deviceArt,
    mediaSite,
    plainText,
    siteName,
} = Me.imports.helpers;
const Eyes = Me.imports.eyes;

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

// Notch geometry: fused to the screen's top edge, as tall as the panel when compact.
const COMPACT_H = 36;
// [compact, open] corner radii: concave shoulders where it meets the edge, convex bottom.
const SHOULDER_R = [6, 18];
const BOTTOM_R = [16, 30];
const OPEN_H = 110; // height at which the radii reach their open values
const HOVER_GROW = { w: 14, h: 4 };
// Fixed GPU drawing canvas; exceeds largest expanded hub + spring overshoot.
const CANVAS_W = 620;
const CANVAS_H = 320;
const FAITH_MS = 11000;
const ADHAN_MS = 16000;
const DHIKR_PACES = [5, 15, 30, 60, 0];
const HEADSUP_OPTS = [10, 15, 5, 0];
// Springs as [angular frequency, damping ratio]: a small bounce opening, none closing.
const SPRING_GROW = [2 * Math.PI / 0.42, 0.8];
const SPRING_SHRINK = [2 * Math.PI / 0.45, 1];
const SPRING_RULER = [2 * Math.PI / 0.3, 0.72];
const RULER_MAX = 60;
const RULER_PAD = 12;
const SESSIONS_PER_CYCLE = 4;
const TAB_LINE_W = 16;
const CPU_HISTORY = 12;
const BAR_REST = [0.45, 0.95, 0.65, 0.3, 0.5];
const BAR_PERIODS = [170, 215, 190, 235, 180];
const NOTIF_MS = 5000;
const SMART_MS = 5000;
const OSD_MS = 1500;
const EVENT_MS = 3000;
const DEVICE_MS = 4000;
const PEEK_MS = 3500;
const WELLNESS_SEC = 20 * 60;
const GLANCE_MS = 5000;
const NOTIF_HISTORY_MAX = 30;
// INHERIT_FDS lets GLib use posix_spawn. Its default, fork, copies the whole shell's page tables and
// froze every animation for 13-28 ms (GNOME Shell's own descriptors are close-on-exec already).
const SPAWN_FLAGS = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE |
    Gio.SubprocessFlags.INHERIT_FDS;
const CLAUDE_GICON = Gio.FileIcon.new(Gio.File.new_for_path(
    GLib.build_filenamev([Me.path, 'icons', 'claude-symbolic.svg'])));
const RED_RGB = [1, 0.27, 0.23];
const GREEN = '#30d158';
const RED = '#ff453a';
const BLUE = '#0a84ff';
const AMBER = '#ff9f0a';
const TIMER_RGB = [1, 0.62, 0.04];
const PRAYER_RGB = [0.19, 0.82, 0.35];
const GOLD_RGB = [0.96, 0.77, 0.32];
// Countdown outline (focus, next prayer, adhan / verse capsule), concentric with the capsule's sides and bottom.
const EDGE_WIDTH = 5;
const EDGE_INSET = 7;
const LAYER_MARGIN = 48; // three blur sigmas: the backdrop edge must not darken the glass
const LAYER_STEP = 160;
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
// Bundled logo for a site named by siteName, or null when there is none.
const siteLogo = name => {
    const path = GLib.build_filenamev([Me.path, 'icons', 'sites', `${name.toLowerCase().replace(/\W/g, '')}.svg`]);
    return GLib.file_test(path, GLib.FileTest.EXISTS) ? Gio.icon_new_for_string(path) : null;
};

const pictureStyle = path => `background-image: url("${path.replace(/"/g, '\\"')}");`;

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


// Freedesktop icon names drawn from the bundled Phosphor set, so every glyph shares one weight
// whatever icon theme is installed. Names not listed fall back to that theme.
const GLYPHS = {
    'audio-x-generic': 'music-notes', 'folder-download': 'tray-arrow-down',
    'preferences-system-notifications': 'bell',
    'view-pin': 'push-pin', 'window-close': 'x',
    'view-refresh': 'arrow-clockwise',
    'edit-undo': 'arrow-counter-clockwise', 'media-skip-forward': 'skip-forward',
    'media-skip-backward': 'skip-back', 'media-playback-start': 'play', 'media-playback-pause': 'pause',
    'audio-volume-muted': 'speaker-x', 'audio-volume-low': 'speaker-low', 'audio-volume-medium': 'speaker-low',
    'audio-volume-high': 'speaker-high', 'audio-volume-overamplified': 'speaker-high',
    'accessories-calculator': 'calculator',
    'insert-link': 'link', 'face-smile': 'smiley', 'emblem-ok': 'check-circle',
    'audio-input-microphone': 'microphone', 'web-browser': 'globe',
    'display-brightness': 'sun', 'keyboard-brightness': 'keyboard',
    'microphone-sensitivity-muted': 'microphone-slash', 'microphone-sensitivity-low': 'microphone',
    'microphone-sensitivity-medium': 'microphone', 'microphone-sensitivity-high': 'microphone',
    'network-offline': 'wifi-slash', 'network-wired': 'plugs-connected', 'network-vpn': 'shield-check',
    'network-wireless-signal-excellent': 'wifi-high', 'network-wireless-signal-good': 'wifi-high',
    'network-wireless-signal-ok': 'wifi-medium', 'network-wireless-signal-weak': 'wifi-low',
    'battery': 'battery-medium', 'battery-full': 'battery-full', 'battery-good': 'battery-high',
    'battery-low': 'battery-low', 'battery-caution': 'battery-warning', 'battery-empty': 'battery-warning',
    'battery-full-charged': 'battery-charging', 'battery-full-charging': 'battery-charging',
    'battery-good-charging': 'battery-charging', 'battery-low-charging': 'battery-charging',
    'battery-caution-charging': 'battery-charging', 'battery-empty-charging': 'battery-charging',
};
const glyph = name => {
    const file = GLYPHS[name.replace(/-symbolic$/, '')];
    return file
        ? Gio.FileIcon.new(Gio.File.new_for_path(GLib.build_filenamev([Me.path, 'icons', 'ui', `${file}-symbolic.svg`])))
        : new Gio.ThemedIcon({ name });
};
const restyled = gicon => (gicon instanceof Gio.ThemedIcon ? glyph(gicon.get_names()[0]) : gicon);
const icon = (name, style = '') => {
    const ic = new St.Icon({ gicon: glyph(name), style_class: style });
    ic._glyph = name;
    return ic;
};
const animated = () => St.Settings.get().enable_animations;

// Swaps a glyph in place: the old one shrinks away, the new one springs in.
function setGlyph(ic, name) {
    if (ic._glyph === name)
        return;
    ic._glyph = name;
    ic.remove_all_transitions();
    if (!ic.mapped || !animated()) {
        ic.set({ gicon: glyph(name), scale_x: 1, scale_y: 1, opacity: 255 });
        return;
    }
    ic.set_pivot_point(0.5, 0.5);
    ic.ease({
        scale_x: 0.4, scale_y: 0.4, opacity: 0, duration: 90, mode: Clutter.AnimationMode.EASE_IN_QUAD,
        onComplete: () => {
            ic.gicon = glyph(name);
            ic.ease({ scale_x: 1, scale_y: 1, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_BACK });
            ic.ease({ opacity: 255, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
        },
    });
}

// St.Button that gives under the pointer.
function pressable(props) {
    const btn = new St.Button(props);
    btn.set_pivot_point(0.5, 0.5);
    btn.connect('notify::pressed', () => {
        const scale = btn.pressed ? 0.92 : 1;
        btn.ease({
            scale_x: scale, scale_y: scale, duration: btn.pressed ? 90 : 280,
            mode: btn.pressed ? Clutter.AnimationMode.EASE_OUT_QUAD : Clutter.AnimationMode.EASE_OUT_BACK,
        });
    });
    return btn;
}

// Holder for views that are shown one at a time. Not an St.Widget: that marks its visible children
// :first-child / :last-child, so every switch would restyle the whole view (150 widgets, several ms).
// Expand must be set here: inherited from a child it comes too late, and the holder sits centred, out of sight.
const plainStack = expand => new Clutter.Actor({ layout_manager: new Clutter.BinLayout(), ...expand });

// Gauges multiply their value by area._sweep, so this draws them on from empty.
function sweepIn(area, { duration = 800, delay = 0, mode = Clutter.AnimationMode.EASE_OUT_CUBIC, onDone } = {}) {
    area._sweepAnim?.stop();
    area._sweep = 1;
    if (!animated())
        return;
    area._sweep = 0;
    const anim = new Clutter.Timeline({ actor: area, duration, delay });
    anim.set_progress_mode(mode);
    anim.connect('new-frame', () => {
        area._sweep = anim.get_progress();
        area.queue_repaint();
    });
    anim.connect('completed', () => {
        area._sweep = 1;
        area.queue_repaint();
        onDone?.();
    });
    area._sweepGuard ??= area.connect('destroy', () => area._sweepAnim.stop());
    area._sweepAnim = anim;
    anim.start();
}

// Content follows the notch out of the top edge, one piece after another.
function dropIn(actor, delay, { from = -10, scale = 1 } = {}) {
    if (!animated())
        return;
    actor.remove_all_transitions();
    actor.set({ translation_y: from, scale_x: scale, scale_y: scale, opacity: 0 });
    // Overshoot suits position and scale but would wrap 8-bit opacity, so that eases separately.
    actor.ease({
        translation_y: 0, scale_x: 1, scale_y: 1,
        delay, duration: 460, mode: Clutter.AnimationMode.EASE_OUT_BACK,
    });
    actor.ease({ opacity: 255, delay, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
}

// Label whose changed characters roll, like a mechanical counter.
const RollingLabel = GObject.registerClass(
class RollingLabel extends St.BoxLayout {
    _init(style) {
        super._init({ y_align: Clutter.ActorAlign.CENTER });
        this._style = style; // on each character: St does not inherit font weight
        this._text = '';
    }

    set text(text) {
        if (text === this._text)
            return;
        const roll = text.length === this._text.length && this.mapped && animated();
        if (text.length !== this._text.length) {
            this.destroy_all_children();
            for (let i = 0; i < text.length; i++) {
                this.add_child(new St.Widget({
                    layout_manager: new Clutter.BinLayout(), clip_to_allocation: true,
                }));
            }
        }
        const prev = this._text;
        this._text = text;
        this.accessible_name = text;
        this.get_children().forEach((cell, i) => {
            if (cell.get_n_children() && prev[i] === text[i])
                return;
            const old = cell.get_last_child();
            cell.get_children().filter(c => c !== old || !roll).forEach(c => c.destroy());
            const next = new St.Label({ style_class: this._style, text: text[i] });
            cell.add_child(next);
            if (!roll)
                return;
            const dy = Math.round(cell.height * 0.7);
            old.remove_all_transitions();
            old.ease({
                translation_y: dy, opacity: 0, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                onComplete: () => old.destroy(),
            });
            next.set({ translation_y: -dy, opacity: 0 });
            next.ease({ translation_y: 0, opacity: 255, duration: 320, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
        });
    }
});

const label = (style, text = '') => new St.Label({ style_class: style, text, y_align: Clutter.ActorAlign.CENTER });

// Circular gauge: dim full track, bright arc clockwise from 12 o'clock for frac (0..1).
function drawRing(area, frac, rgb, lineWidth) {
    const cr = area.get_context();
    const [w, h] = area.get_surface_size();
    const r = (Math.min(w, h) - lineWidth) / 2 - 1;
    cr.setLineWidth(lineWidth);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setSourceRGBA(1, 1, 1, 0.16);
    cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
    cr.stroke();
    if (frac > 0) {
        cr.setSourceRGBA(...rgb, 1);
        cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, frac) * (area._sweep ?? 1));
        cr.stroke();
    }
    cr.$dispose();
}

function roundedRect(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

// Tab icons show the tab's own live content rather than a symbol for it. Drawn on a 22px square;
// music (level bars), apps (your apps) and claude (its logo) are actors, see _tabIcon.
const TAB_ART = {
    // The last thing copied, on a small pile of paper; a copied colour tints the sheet.
    shelf(cr, island) {
        const latest = island._clipHistory[0];
        const sheet = (angle, paint) => {
            cr.save();
            cr.translate(11, 11.5);
            cr.rotate(angle);
            roundedRect(cr, -6, -8, 12, 16, 2.5);
            paint();
            cr.restore();
        };
        sheet(-0.28, () => {
            cr.setSourceRGBA(0.55, 0.55, 0.58, 1);
            cr.fill();
        });
        sheet(0.1, () => {
            const hex = latest?.kind === 'color' ? latest.hex : '#f5f5f7';
            cr.setSourceRGBA(...[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255), 1);
            cr.fill();
            if (latest?.kind === 'color')
                return;
            cr.setSourceRGBA(0.2, 0.2, 0.23, 1);
            cr.setLineWidth(1.4);
            [[-3.5, 3.5], [-0.5, 3.5], [2.5, 0.5]].forEach(([y, x2]) => {
                cr.moveTo(-3.5, y);
                cr.lineTo(x2, y);
            });
            cr.stroke();
        });
        if (island._unread.shelf) {
            cr.setSourceRGBA(...TIMER_RGB, 1);
            cr.arc(18.5, 4, 3, 0, 2 * Math.PI);
            cr.fill();
        }
    },
    // The sun where it is now between sunrise and Maghrib, or a crescent after dark.
    prayer(cr, island) {
        const now = island._ensurePrayerTimes();
        const { sunrise, maghrib } = island._prayerTimes;
        const f = (now.get_hour() * 60 + now.get_minute() - sunrise) / (maghrib - sunrise);
        const at = u => [3.5 + 15 * u, 17 - 12 * Math.sin(Math.PI * u)];
        if (f > 0 && f < 1) {
            cr.setSourceRGBA(1, 1, 1, 0.32);
            cr.setLineWidth(1.3);
            for (let i = 0; i <= 16; i++)
                cr.lineTo(...at(i / 16));
            cr.stroke();
            cr.save();
            cr.rectangle(0, 0, 22, 17);
            cr.clip();
            cr.setSourceRGBA(1, 0.8, 0.25, 1);
            cr.arc(...at(f), 4, 0, 2 * Math.PI);
            cr.fill();
            cr.restore();
        } else {
            cr.setSourceRGBA(1, 0.9, 0.62, 1);
            cr.arc(10.5, 8.5, 6, 0, 2 * Math.PI);
            cr.fill();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.arc(13.2, 6.8, 5.2, 0, 2 * Math.PI);
            cr.fill();
            cr.setOperator(Cairo.Operator.OVER);
        }
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.setLineWidth(1.8);
        cr.moveTo(2, 18.5);
        cr.lineTo(20, 18.5);
        cr.stroke();
    },
    // A kitchen timer: the wedge is the minutes left out of an hour.
    focus(cr, island) {
        cr.setSourceRGBA(1, 1, 1, 1);
        cr.setLineWidth(1.8);
        cr.arc(11, 11, 9, 0, 2 * Math.PI);
        cr.stroke();
        cr.setSourceRGBA(...TIMER_RGB, 1);
        cr.moveTo(11, 11);
        cr.arc(11, 11, 6.3, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.min(1, island._focusRemSec / 3600));
        cr.closePath();
        cr.fill();
    },
    // A lock-screen stack of banners; the app square turns red while something is unread.
    notifs(cr, island) {
        cr.setSourceRGBA(0.55, 0.55, 0.58, 1);
        roundedRect(cr, 4, 3.5, 14, 8, 3);
        cr.fill();
        cr.setSourceRGBA(0.96, 0.96, 0.97, 1);
        roundedRect(cr, 1, 7, 20, 12, 3.5);
        cr.fill();
        if (island._unread.notifs)
            cr.setSourceRGBA(1, 0.27, 0.23, 1);
        else
            cr.setSourceRGBA(0.55, 0.55, 0.58, 1);
        roundedRect(cr, 3.5, 10, 6, 6, 1.8);
        cr.fill();
        cr.setSourceRGBA(0.2, 0.2, 0.23, 1);
        cr.setLineWidth(1.4);
        cr.moveTo(11.5, 11.5);
        cr.lineTo(18.5, 11.5);
        cr.moveTo(11.5, 14.7);
        cr.lineTo(16, 14.7);
        cr.stroke();
    },
    // Recent CPU load.
    system(cr, island) {
        const samples = island._cpuHistory.length > 1 ? island._cpuHistory : [8, 8];
        roundedRect(cr, 1, 1, 20, 20, 5);
        cr.clip();
        cr.setSourceRGBA(0.2, 0.2, 0.22, 1);
        cr.paint();
        const trace = () => samples.forEach((pct, i) =>
            cr.lineTo(1 + 20 * i / (samples.length - 1), 18 - 13 * pct / 100));
        cr.moveTo(1, 21);
        trace();
        cr.lineTo(21, 21);
        cr.closePath();
        cr.setSourceRGBA(0.19, 0.82, 0.35, 0.35);
        cr.fill();
        trace();
        cr.setSourceRGBA(0.19, 0.82, 0.35, 1);
        cr.setLineWidth(1.8);
        cr.stroke();
    },
};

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

// GPU-shaded notch: SDF body fused to the top edge, concave shoulders, convex bottom corners.
// pill = (centre x, unused, body width, height). Opaque themes paint a flat fill and hairline rim;
// glass samples the blurred desktop in the actor's own texture (see _backdrop), bends it near the
// edge like a lens, and lights the rim from one direction instead of outlining it evenly.
const PILL_DECLARATIONS = `
uniform vec2 canvas;
uniform vec4 pill;
uniform vec2 radii;
uniform vec4 fill_rgba;
uniform vec4 rim_rgba;
uniform float rim_w;
uniform float glass;

float notch_sdf(vec2 p) {
    float px = abs(p.x - pill.x);
    float hw = pill.z * 0.5;
    if (p.y < radii.x) {
        // Shoulder: material lies outside a circle centred beside the body.
        vec2 c = vec2(hw + radii.x - px, radii.x - p.y);
        return c.x > 0.0 ? max(radii.x - length(c), p.y - pill.w) : 1.0 - c.x;
    }
    vec2 q = vec2(px - hw, p.y - pill.w) + radii.y;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radii.y;
}
`;
const PILL_CODE = `
// Offscreen FBO is padded by Clutter (_clutter_actor_box_enlarge_for_effects):
// it spans actor-local [-2, canvas + 1], so map texcoords back to actor pixels.
vec2 uv = cogl_tex_coord_in[0].xy;
vec2 p = uv * (canvas + 3.0) - 2.0;
float d = notch_sdf(p);
float mask = 1.0 - smoothstep(-0.6, 0.6, d);
float line = 1.0 - smoothstep(0.0, rim_w, abs(d + rim_w * 0.72));
vec3 rgb = mix(fill_rgba.rgb, rim_rgba.rgb, line * rim_rgba.a);
if (glass > 0.5) {
    vec2 n = vec2(notch_sdf(p + vec2(1.0, 0.0)) - notch_sdf(p - vec2(1.0, 0.0)),
                  notch_sdf(p + vec2(0.0, 1.0)) - notch_sdf(p - vec2(0.0, 1.0)));
    n /= max(length(n), 0.001);
    float band = min(20.0, pill.w * 0.25);
    float edge = clamp(1.0 + d / band, 0.0, 1.0);
    vec2 bent = p - n * edge * edge * band * 1.7;
    bent = clamp(bent, vec2(4.0), canvas - 4.0); // nothing to sample past the screen edge
    vec3 back = texture2D(cogl_sampler0, (bent + 2.0) / (canvas + 3.0)).rgb;
    float luma = dot(back, vec3(0.299, 0.587, 0.114));
    back = clamp(mix(vec3(luma), back, 1.5), 0.0, 1.0);
    back /= 1.0 + 0.9 * luma; // hold bright windows down so white text stays readable
    rgb = mix(back, fill_rgba.rgb, fill_rgba.a);
    float facing = abs(dot(n, vec2(0.55, 0.835)));
    float light = pow(facing, 4.0);
    rgb += rim_rgba.rgb * (line * (0.05 + rim_rgba.a * light) + 0.07 * edge * edge * edge * light);
}
cogl_color_out = vec4(rgb * mask, mask);
`;

const PillEffect = GObject.registerClass(
class PillEffect extends Shell.GLSLEffect {
    _init() {
        super._init();
        this._canvasLoc = this.get_uniform_location('canvas');
        this._pillLoc = this.get_uniform_location('pill');
        this._radiiLoc = this.get_uniform_location('radii');
        this._fillLoc = this.get_uniform_location('fill_rgba');
        this._rimLoc = this.get_uniform_location('rim_rgba');
        this._glassLoc = this.get_uniform_location('glass');
        this._rimWLoc = this.get_uniform_location('rim_w');
        this._pillVal = [0, 0, 0, 0];
        this._radiiVal = [0, 0];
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
        this.set_uniform_float(this._glassLoc, 1, [t.glass ? 1 : 0]);
        this.set_uniform_float(this._rimWLoc, 1, [t.rimWidth || 1.0]);
        this.queue_repaint();
    }

    setPill(cx, w, h, shoulder, bottom) {
        const p = this._pillVal;
        p[0] = cx; p[2] = w; p[3] = h;
        this._radiiVal[0] = shoulder;
        this._radiiVal[1] = bottom;
        this.set_uniform_float(this._pillLoc, 4, p);
        this.set_uniform_float(this._radiiLoc, 2, this._radiiVal);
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
        this._spring = { w: SPRING_GROW, h: SPRING_GROW };
        this._lastW = -1;
        this._lastH = -1;

        this._view = null;
        this._activeTab = 'music';
        this._hubOpen = false;
        this._pinned = false;
        this._peek = false;
        this._closed = false;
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
        this._device = null;
        this._btDevices = new Map();
        this._osd = false;

        this._timers = {};
        this._cancellable = new Gio.Cancellable();
        this._iconPaths = new Map();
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
        this._unread = { shelf: false, notifs: false };
        this._cpuHistory = [];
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
        this._notifHistory = [];
        this._claudeUsage = null;
        this._claudeInterval = 0;
        this._glance = null;
        this._glanceIdx = 0;
        this._glancePrevCpu = null;

        this._bg = new St.Widget({ style_class: 'di-pill', width: CANVAS_W, height: CANVAS_H });
        this._pill = new PillEffect();
        // Clutter keeps the drawn notch cached; after a monitor scale change that copy has the wrong size.
        this.connect('resource-scale-changed', () => this._bg.queue_redraw());
        this._bg.add_effect(this._pill);
        // Blurred live copy of the wallpaper and windows, shown only by the glass theme. A plain
        // background blur is always rectangular; inside _bg the notch shader can shape and bend it.
        this._backdrop = new St.Widget({ clip_to_allocation: true, visible: false });
        // The window group holds the wallpaper too, but has no size (so no picture) while no window is open.
        this._backdropClones = [Main.layoutManager._backgroundGroup, global.window_group]
            .map(source => new Clutter.Clone({ source }));
        for (const clone of this._backdropClones)
            this._backdrop.add_child(clone);
        this._backdrop.add_effect(new Shell.BlurEffect({ mode: Shell.BlurMode.ACTOR, brightness: 1, sigma: 16 }));
        this._bg.add_child(this._backdrop);
        this.add_child(this._bg);

        // Lives beside the views, not inside the hub, so it tracks the capsule while it springs.
        this._edge = new St.DrawingArea({ visible: false });
        this._layerX = 0;
        this._edge.connect('repaint', area => this._drawEdge(area));
        this.add_child(this._edge);

        this._views = {
            idle: this._buildIdle(),
            media: this._buildMedia(),
            hub: this._buildHub(),
            faith: this._buildFaith(),
            smart: this._buildSmart(),
            notif: this._buildNotif(),
            device: this._buildDevice(),
            event: this._buildEvent(),
            osd: this._buildOsd(),
        };

        // Fixed size so morphing never relayouts or crushes outgoing views; root clip bounds picking.
        this._pad = new St.Widget({
            reactive: true, track_hover: true,
            x: 16, y: 0, width: CANVAS_W - 32, height: CANVAS_H,
            layout_manager: new Clutter.BinLayout(),
        });
        this.add_child(this._pad);
        this._stack = plainStack({ x_expand: true, y_expand: true });
        this._pad.add_child(this._stack);
        for (const v of Object.values(this._views)) {
            v.set({
                pivot_point: new Graphene.Point({ x: 0.5, y: 0 }),
                x_expand: true, y_expand: true,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.START,
            });
            v.hide();
            v.add_effect_with_name('blur', new Shell.BlurEffect({
                mode: Shell.BlurMode.ACTOR, brightness: 1, sigma: 0, enabled: false,
            }));
            this._stack.add_child(v);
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
        this._watchBluetooth();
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
            theme: 'midnight',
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
                        focusMin: Number.isInteger(parsed.focusMin) && parsed.focusMin >= 1 && parsed.focusMin <= RULER_MAX
                            ? parsed.focusMin : defaults.focusMin,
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
        this._backdrop.visible = !!theme.glass;
        this._themeVal.text = theme.label;
        for (const btn of Object.values(this._themeButtons))
            btn.child.queue_repaint();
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
            const rest = BAR_REST[i % BAR_REST.length];
            const bar = new St.Widget({ style_class: 'di-bar', scale_y: rest });
            bar._rest = rest;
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
        const now = GLib.get_monotonic_time() / 1e6;
        this._eyes = Eyes.newEyes(now);
        this._eyeMood = { ambient: 'calm', nextAmbientAt: now + 45, happyUntil: 0, at: now };
        this._eyesCanvas = new St.DrawingArea({
            style_class: 'di-eyes-canvas',
            width: 38,
            height: 24,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._eyesCanvas.connect('repaint', area => {
            const cr = area.get_context();
            Eyes.drawEyes(cr, this._eyes, GLib.get_monotonic_time() / 1e6, ...area.get_surface_size());
            cr.$dispose();
        });
        // Runs on the frame clock, and only while something moves: a blink closes in five frames.
        this._eyeClock = new Clutter.Timeline({ actor: this._eyesCanvas, duration: 1000, repeat_count: -1 });
        this._eyeClock.connect('new-frame', () => this._stepEyes());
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
        this._idleTimerRing = this._timerRing();

        this._idleMicDot = new St.Widget({
            style_class: 'di-privacy-dot', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._dot = new St.Widget({
            style_class: 'di-dot', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });

        // Glance: rotating one-line summary of another tab (see _nextGlance).
        this._glanceIcon = new St.Icon({ style_class: 'di-glance-icon', y_align: Clutter.ActorAlign.CENTER });
        // Notification pictures (contact avatars) show as a round avatar, not a squashed icon.
        this._glanceAvatar = new St.Bin({ style_class: 'di-glance-avatar', y_align: Clutter.ActorAlign.CENTER, visible: false });
        this._glanceRing = new St.DrawingArea({
            style_class: 'di-timer-ring', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._glanceRing.connect('repaint', area => drawRing(area, this._glance?.frac ?? 0, PRAYER_RGB, 2.5));
        this._glanceText = label('di-glance-text');
        this._glanceText.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._glanceBox = this._box('di-glance');
        this._glanceBox.add_child(this._glanceAvatar);
        this._glanceBox.add_child(this._glanceIcon);
        this._glanceBox.add_child(this._glanceRing);
        this._glanceBox.add_child(this._glanceText);
        this._glanceBox.visible = false;

        this._idleMain = this._box('di-idle-main');
        this._idleMain.add_child(this._idleTime);
        this._idleMain.add_child(this._idleDate);
        this._idleMain.add_child(this._glanceBox);

        v.add_child(this._idleTimerRing);
        v.add_child(this._idleMain);
        v.add_child(this._eyesWrap);
        v.add_child(this._idleTimerChip);
        v.add_child(this._idleMicDot);
        v.add_child(this._dot);
        return v;
    }

    _timerRing() {
        const ring = new St.DrawingArea({
            style_class: 'di-timer-ring', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        ring.connect('repaint', area => drawRing(area, this._focusRemSec / this._focusTotalSec, TIMER_RGB, 2.5));
        return ring;
    }

    _buildMedia() {
        const v = this._box('di-media');
        this._artSmall = this._art('di-art-small');
        this._playerBadgeSmall = new St.Icon({
            style_class: 'di-player-badge', visible: false, y_align: Clutter.ActorAlign.CENTER,
        });
        this._mediaTitleSmall = label('di-media-compact-title');
        this._mediaTitleSmall.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._mediaTimerChip = label('di-pill-timer', '');
        this._mediaTimerChip.visible = false;
        this._mediaTimerRing = this._timerRing();
        this._mediaMicDot = new St.Widget({
            style_class: 'di-privacy-dot', y_align: Clutter.ActorAlign.CENTER, visible: false,
        });
        this._barsSmall = this._bars(5);
        v.add_child(this._artSmall);
        v.add_child(this._playerBadgeSmall);
        v.add_child(this._mediaTitleSmall);
        v.add_child(this._mediaTimerRing);
        v.add_child(this._mediaTimerChip);
        v.add_child(this._mediaMicDot);
        v.add_child(this._barsSmall);
        return v;
    }

    _tabIcon(id) {
        const place = { style_class: 'di-tab-icon', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER };
        if (id === 'music') {
            this._barsTab = this._bars(4);
            return new St.Bin({ ...place, child: this._barsTab });
        }
        if (id === 'claude')
            return new St.Icon({ ...place, style_class: 'di-tab-icon di-tab-logo', gicon: CLAUDE_GICON });
        if (id === 'apps') {
            this._appsMini = new Clutter.GridLayout({ row_spacing: 2, column_spacing: 2 });
            return new St.Widget({ ...place, layout_manager: this._appsMini });
        }
        const area = new St.DrawingArea(place);
        area.connect('repaint', () => {
            const cr = area.get_context();
            TAB_ART[id](cr, this);
            cr.$dispose();
        });
        return area;
    }

    _paintTab(id) {
        const ic = this._tabButtons?.[id]?.ic;
        if (ic instanceof St.DrawingArea)
            ic.queue_repaint();
    }

    _setUnread(id, unread) {
        this._unread[id] = unread;
        this._paintTab(id);
    }

    // Expanded hub capsule (animated segmented tabs + clock + active tab page).
    _buildHub() {
        const v = this._box('di-hub', true);

        // ---- Top header bar ----
        const header = this._box('di-hub-header');
        header.x_align = Clutter.ActorAlign.FILL;

        // Tabs: a live icon over its name; a short line slides under the current one.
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
            y_align: Clutter.ActorAlign.END,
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
            ['music', 'Music'], ['apps', 'Apps'], ['shelf', 'Shelf'], ['prayer', 'Prayer'],
            ['focus', 'Focus'], ['claude', 'Claude'], ['notifs', 'Alerts'], ['system', 'System'],
        ];
        for (const [id, title] of tabDefs) {
            this._tabOrder.push(id);
            const inner = this._box('di-tab-inner', true);
            const ic = this._tabIcon(id);
            ic.set_pivot_point(0.5, 0.5);
            inner.add_child(ic);
            inner.add_child(label('di-tab-label', title));
            const btn = pressable({ style_class: 'di-tab', child: inner, can_focus: true });
            btn.connect('clicked', () => this._selectTab(id));
            btn.connect('notify::allocation', () => {
                if (id === this._activeTab)
                    this._queueTabIndicatorSync();
            });
            this._tabRow.add_child(btn);
            this._tabButtons[id] = { btn, ic };
        }

        // Right: stacked time + date (clicks toggle GNOME calendar) + pin + close
        const rightGroup = this._box('di-hub-right');
        const clockBtn = pressable({ style_class: 'di-hub-clock-btn', can_focus: true });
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

        this._pinBtn = pressable({
            style_class: 'di-icon-btn', child: icon('view-pin-symbolic', 'di-mini-icon'), can_focus: true,
        });
        this._pinBtn.connect('clicked', () => {
            this._pinned = !this._pinned;
            this._syncPinButton();
        });

        const closeBtn = pressable({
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
        const pages = plainStack({ x_expand: true });
        this._tabStack.add_child(pages);
        for (const page of Object.values(this._tabPages)) {
            page.x_expand = true;
            page.x_align = Clutter.ActorAlign.FILL;
            page.hide();
            pages.add_child(page);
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
        this._artBig.set_pivot_point(0.5, 0.5);
        this._artWrap = artWrap;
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

        topRow.add_child(meta);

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

        const ctl = (name, cb, extra = '', dir = 0) => {
            const b = pressable({ style_class: `di-ctl ${extra}`, child: icon(name), can_focus: true });
            b.connect('clicked', () => {
                if (!this._player)
                    return;
                if (dir)
                    this._nudge(b.child, dir);
                cb(this._player);
            });
            return b;
        };
        const controls = this._box('di-controls');
        this._prevBtn = ctl('media-skip-backward-symbolic', p => p.previous(), '', -1);
        this._playBtn = ctl('media-playback-start-symbolic', p => p.playPause(), 'di-play');
        this._nextBtn = ctl('media-skip-forward-symbolic', p => p.next(), '', 1);
        controls.add_child(this._prevBtn);
        controls.add_child(this._playBtn);
        controls.add_child(this._nextBtn);

        const volBox = this._box('di-vol-box');
        volBox.x_expand = true;
        volBox.x_align = Clutter.ActorAlign.END;
        this._volMuteBtn = pressable({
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
        const mini = this._tabButtons.apps.ic;
        mini.destroy_all_children();
        favs.slice(0, 4).forEach((app, i) => this._appsMini.attach(
            new St.Icon({ gicon: app.get_icon(), style_class: 'di-tab-app' }), i % 2, i >> 1, 1, 1));
        if (favs.length === 0) {
            this._appsRow.add_child(label('di-empty di-dim', 'Pin favorite apps to your dock to launch them here.'));
            return;
        }
        for (const app of favs) {
            const tile = this._box('di-app-tile-inner', true);
            const ic = new St.Icon({ gicon: app.get_icon(), style_class: 'di-app-icon' });
            const nm = label('di-app-name', app.get_name());
            nm.x_align = Clutter.ActorAlign.CENTER; // vertical boxes left-align labels otherwise
            nm.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            ic.set_pivot_point(0.5, 0.5);
            tile.add_child(ic);
            tile.add_child(nm);
            const btn = pressable({ style_class: 'di-app-tile', child: tile, can_focus: true, x_expand: true });
            btn.connect('notify::hover', () => ic.ease({
                scale_x: btn.hover ? 1.14 : 1, scale_y: btn.hover ? 1.14 : 1,
                duration: 220, mode: Clutter.AnimationMode.EASE_OUT_BACK,
            }));
            btn.connect('clicked', () => {
                app.activate();
                this._collapseHub();
            });
            this._appsRow.add_child(btn);
        }
    }

    _popApps() {
        if (!animated())
            return;
        this._appsRow.get_children().forEach((btn, i) => {
            btn.remove_all_transitions();
            btn.set({ scale_x: 0.6, scale_y: 0.6, opacity: 0 });
            btn.ease({
                scale_x: 1, scale_y: 1, delay: 28 * i, duration: 340, mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
            btn.ease({ opacity: 255, delay: 28 * i, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
        });
    }

    _buildTabShelf() {
        const root = this._box('di-tab-shelf');
        root.x_align = Clutter.ActorAlign.FILL;

        const clipCol = this._box('di-shelf-col', true);
        clipCol.x_expand = true;
        clipCol.x_align = Clutter.ActorAlign.FILL;
        clipCol.y_align = Clutter.ActorAlign.START;
        const clipHdr = this._box('di-shelf-hdr');
        clipHdr.x_align = Clutter.ActorAlign.FILL;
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
        dlCol.y_align = Clutter.ActorAlign.START;
        const dlHdr = this._box('di-shelf-hdr');
        dlHdr.x_align = Clutter.ActorAlign.FILL;
        const dlTitle = label('di-shelf-title', 'Downloads');
        dlTitle.x_expand = true;
        const openDlBtn = pressable({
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
        this._prayerCountdown = new RollingLabel('di-prayer-countdown');
        this._prayerCountdown.x_align = Clutter.ActorAlign.END;
        this._prayerNextAt = label('di-prayer-next-at di-dim', 'اليوم --:--');
        this._prayerNextAt.x_align = Clutter.ActorAlign.END;

        const ctrlRow = this._box('di-prayer-ctrls');
        ctrlRow.x_align = Clutter.ActorAlign.END;

        this._dhikrPaceBtn = pressable({
            style_class: 'di-prayer-pill-btn',
            child: label('di-prayer-pill-text', ''),
            can_focus: true,
        });
        this._dhikrPaceBtn.connect('clicked', () => this._cycleDhikrPace());

        this._headsUpBtn = pressable({
            style_class: 'di-prayer-pill-btn',
            child: label('di-prayer-pill-text', ''),
            can_focus: true,
        });
        this._headsUpBtn.connect('clicked', () => this._cycleHeadsUp());

        const previewBtn = pressable({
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
        const closeBtn = pressable({
            style_class: 'di-icon-btn', child: icon('window-close-symbolic', 'di-mini-icon'), can_focus: true,
        });
        closeBtn.connect('clicked', () => this._dismissFaith());

        this._faithNextBtn = pressable({
            style_class: 'di-icon-btn', child: icon('view-refresh-symbolic', 'di-mini-icon'), can_focus: true,
        });
        this._faithNextBtn.connect('clicked', () => this._showNextRemembrance());
        leftBtns.add_child(closeBtn);
        leftBtns.add_child(this._faithNextBtn);

        const spacer = new St.Widget({ x_expand: true });

        this._faithBadge = this._box('di-faith-badge');
        this._faithBadgeText = label('di-faith-badge-text', 'آية');
        this._faithBadge.add_child(this._faithBadgeText);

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

        v.add_child(top);
        v.add_child(this._faithText);
        v.add_child(this._faithRef);
        return v;
    }

    _buildTabFocus() {
        const root = this._box('di-tab-focus', true);
        root.x_align = Clutter.ActorAlign.FILL;

        const row = (...actors) => {
            const box = this._box('di-focus-row');
            box.x_align = Clutter.ActorAlign.FILL;
            actors.forEach(a => box.add_child(a));
            root.add_child(box);
        };
        const spacer = () => new St.Widget({ x_expand: true });
        const round = (iconName, name, cb) => {
            const b = pressable({
                style_class: 'di-focus-round', child: icon(iconName, 'di-focus-round-icon'),
                can_focus: true, accessible_name: name, y_align: Clutter.ActorAlign.CENTER,
            });
            b.connect('clicked', cb);
            return b;
        };

        this._focusTimeLbl = new RollingLabel('di-focus-time');
        this._focusSubLbl = label('di-focus-sub');
        row(this._focusTimeLbl, spacer(), this._focusSubLbl);

        root.add_child(this._buildRuler());

        this._focusToggleBtn = pressable({
            style_class: 'di-focus-start', child: label('di-focus-start-text', 'Start Timer'), can_focus: true,
        });
        this._focusToggleBtn.connect('clicked', () => this._toggleFocus());
        this._wellnessBtn = pressable({
            style_class: 'di-chip', child: label('di-chip-text', 'Eye 20m'), can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._wellnessBtn.connect('clicked', () => {
            this._config.wellness = !this._config.wellness;
            this._saveConfig();
            this._syncWellness();
        });
        row(this._focusToggleBtn, spacer(), this._wellnessBtn,
            round('edit-undo-symbolic', 'Reset timer', () => this._resetFocus()),
            round('media-skip-forward-symbolic', 'Skip to next session', () => this._skipFocus()));

        this._syncFocusUi();
        return root;
    }

    // Minute ruler: click, drag or arrow keys pick the length; while running it shows time left.
    _buildRuler() {
        this._rulerSpring = { pos: 0, vel: 0 };
        this._ruler = new St.DrawingArea({
            style_class: 'di-focus-ruler', reactive: true, can_focus: true, x_expand: true,
            x_align: Clutter.ActorAlign.FILL, accessible_name: 'Focus length',
        });
        this._ruler.connect('repaint', area => this._drawRuler(area));
        this._ruler.connect('button-press-event', (a, e) => this._scrubRuler(a, e));
        this._ruler.connect('button-release-event', () => Clutter.EVENT_STOP);
        this._ruler.connect('motion-event', (a, e) =>
            e.get_state() & Clutter.ModifierType.BUTTON1_MASK ? this._scrubRuler(a, e) : Clutter.EVENT_PROPAGATE);
        this._ruler.connect('key-press-event', (_a, e) => {
            const step = { [Clutter.KEY_Left]: -1, [Clutter.KEY_Right]: 1 }[e.get_key_symbol()];
            if (!step || this._focusRunning)
                return Clutter.EVENT_PROPAGATE;
            this._setFocusMinutes(Math.max(1, Math.min(RULER_MAX, this._config.focusMin + step)));
            return Clutter.EVENT_STOP;
        });
        return this._ruler;
    }

    _scrubRuler(actor, event) {
        if (this._focusRunning)
            return Clutter.EVENT_STOP;
        const [ok, x] = actor.transform_stage_point(...event.get_coords());
        const min = rulerMinute(x, actor.width, RULER_PAD, RULER_MAX);
        if (ok && (min !== this._config.focusMin || this._focusRemSec !== this._focusTotalSec))
            this._setFocusMinutes(min);
        return Clutter.EVENT_STOP;
    }

    // Springs the pointer to the current time; snaps when nobody would see the motion.
    _syncRuler() {
        const s = this._rulerSpring;
        this._rulerTarget = this._focusRemSec / 60;
        const seen = this._ruler.mapped && St.Settings.get().enable_animations;
        if (!seen || (Math.abs(s.pos - this._rulerTarget) < 0.05 && !this._rulerAnim?.is_playing())) {
            this._rulerAnim?.stop();
            s.pos = this._rulerTarget;
            s.vel = 0;
            this._ruler.queue_repaint();
            return;
        }
        if (!this._rulerAnim) {
            this._rulerAnim = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
            this._rulerAnim.connect('new-frame', () => {
                const now = GLib.get_monotonic_time();
                stepSpring(s, this._rulerTarget, ...SPRING_RULER, Math.min((now - this._rulerAt) / 1e6, 0.05));
                this._rulerAt = now;
                if (Math.abs(s.pos - this._rulerTarget) < 0.01 && Math.abs(s.vel) < 0.05) {
                    s.pos = this._rulerTarget;
                    this._rulerAnim.stop();
                }
                this._ruler.queue_repaint();
            });
        }
        if (!this._rulerAnim.is_playing()) {
            this._rulerAt = GLib.get_monotonic_time();
            this._rulerAnim.start();
        }
    }

    _drawRuler(area) {
        const cr = area.get_context();
        const [w] = area.get_surface_size();
        const val = this._rulerSpring.pos;
        const step = (w - 2 * RULER_PAD) / RULER_MAX;
        const layout = PangoCairo.create_layout(cr);
        const font = area.get_theme_node().get_font().copy();
        layout.set_font_description(font);
        cr.setLineCap(Cairo.LineCap.ROUND);
        for (let m = 0; m <= RULER_MAX; m++) {
            const major = m % 5 === 0;
            const x = RULER_PAD + m * step;
            const lit = Math.max(0, Math.min(1, val - m + 1)); // fades as the pointer passes
            const lift = 5 * Math.exp(-(((m - val) / 1.6) ** 2)); // ticks rise near the pointer
            cr.setSourceRGBA(...TIMER_RGB, 0.24 + 0.76 * lit);
            cr.setLineWidth(major ? 2 : 1.3);
            cr.moveTo(x, 38);
            cr.lineTo(x, 38 - (major ? 16 : 10) - (major ? lift * 0.4 : lift));
            cr.stroke();
            if (major) {
                layout.set_text(`${m}`, -1);
                const [tw] = layout.get_pixel_size();
                cr.moveTo(x - tw / 2, 0);
                PangoCairo.show_layout(cr, layout);
            }
        }
        const px = RULER_PAD + val * step;
        cr.setSourceRGBA(...TIMER_RGB, 1);
        cr.moveTo(px, 42);
        cr.lineTo(px + 5, 50);
        cr.lineTo(px - 5, 50);
        cr.closePath();
        cr.fill();
        cr.$dispose();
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

        // Theme picker: one tiny screen per theme, named once at the left. Same key/value type as above.
        const themeRow = this._box('di-theme-row');
        themeRow.x_align = Clutter.ActorAlign.FILL;
        const setting = (title, extra) => {
            const col = this._box(`di-stat-card ${extra}`, true);
            const key = label('di-stat-key di-dim', title);
            const val = label('di-stat-val');
            for (const l of [key, val]) {
                l.x_align = Clutter.ActorAlign.START;
                col.add_child(l);
            }
            return [col, val];
        };
        const [themeCol, themeVal] = setting('Theme', 'di-theme-name');
        this._themeVal = themeVal;
        themeRow.add_child(themeCol);
        this._themeButtons = {};
        for (const id of THEME_ORDER) {
            const preview = new St.DrawingArea({ style_class: 'di-theme-preview' });
            preview.connect('repaint', area => this._drawThemePreview(area, id));
            const btn = pressable({
                style_class: 'di-theme-btn', child: preview, can_focus: true, track_hover: true,
                accessible_name: `${THEMES[id].label} theme`, y_align: Clutter.ActorAlign.CENTER,
            });
            btn.connect('clicked', () => this._applyTheme(id, true));
            btn.connect('notify::hover', () => {
                themeVal.text = THEMES[btn.hover ? id : this._config.theme].label;
            });
            themeRow.add_child(btn);
            this._themeButtons[id] = btn;
        }

        const [eyesCol, eyesVal] = setting('Eyes', '');
        this._eyesVal = eyesVal;
        const eyesBtn = pressable({ style_class: 'di-eyes-btn', child: eyesCol, can_focus: true, accessible_name: 'Eyes' });
        eyesBtn.connect('clicked', () => this._cycleEyeMood());
        themeRow.add_child(new St.Widget({ x_expand: true }));
        themeRow.add_child(eyesBtn);
        this._syncEyesToggle();

        // Connected Bluetooth devices (hidden when none).
        this._btRow = this._box('di-bt-row');
        this._btRow.x_align = Clutter.ActorAlign.FILL;
        this._btRow.visible = false;

        root.add_child(stats);
        root.add_child(this._btRow);
        root.add_child(themeRow);
        return root;
    }

    // A little screen in the theme's tint with its actual notch fill and rim; ringed when current.
    _drawThemePreview(area, id) {
        const t = THEMES[id];
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const rounded = (inset, r) => {
            cr.newSubPath();
            cr.arc(w - inset - r, inset + r, r, -Math.PI / 2, 0);
            cr.arc(w - inset - r, h - inset - r, r, 0, Math.PI / 2);
            cr.arc(inset + r, h - inset - r, r, Math.PI / 2, Math.PI);
            cr.arc(inset + r, inset + r, r, Math.PI, 1.5 * Math.PI);
            cr.closePath();
        };
        if (this._config.theme === id) {
            cr.setLineWidth(2);
            cr.setSourceRGBA(1, 1, 1, 1);
            rounded(1, 8);
            cr.stroke();
        }
        rounded(4, 5);
        cr.clip();
        cr.setSourceRGBA(...t.tint, 1);
        cr.paint();

        const [x1, x2, y, bottom, shoulder, r] = [w / 2 - 9, w / 2 + 9, 4, 14, 2, 4];
        cr.moveTo(x1 - shoulder, y);
        cr.arc(x1 - shoulder, y + shoulder, shoulder, -Math.PI / 2, 0);
        cr.arcNegative(x1 + r, bottom - r, r, Math.PI, Math.PI / 2);
        cr.arcNegative(x2 - r, bottom - r, r, Math.PI / 2, 0);
        cr.arc(x2 + shoulder, y + shoulder, shoulder, Math.PI, 1.5 * Math.PI);
        cr.setSourceRGBA(...t.fill);
        cr.fillPreserve();
        cr.setLineWidth(1);
        cr.setSourceRGBA(...t.rim);
        cr.stroke();
        cr.$dispose();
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
        this._notifCount = label('di-shelf-title', 'Notifications');
        this._notifCount.x_expand = true;
        hdr.add_child(this._notifCount);
        const clearBtn = pressable({
            style_class: 'di-link-btn', child: label('di-link-text', 'Clear all'), can_focus: true,
        });
        clearBtn.connect('clicked', () => this._clearNotifs());
        hdr.add_child(clearBtn);

        this._notifList = this._box('di-shelf-list', true);
        this._notifList.x_align = Clutter.ActorAlign.FILL;
        this._notifRows = new Map();
        this._notifEmpty = label('di-shelf-empty di-dim', 'No notifications');
        this._notifList.add_child(this._notifEmpty);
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
        this._smartActionBtn = pressable({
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

        v.add_child(row);
        return v;
    }

    _buildNotif() {
        const v = this._box('di-notif');
        const iconWrap = new St.Widget({
            style_class: 'di-notif-iconwrap', y_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.BinLayout(),
            pivot_point: new Graphene.Point({ x: 0.5, y: 0.5 }),
        });
        // The children's expand would propagate up and let the wrap steal spare row width
        // (centring short text). Clutter only pins expand as explicit when the value changes,
        // hence true-then-false.
        iconWrap.x_expand = true;
        iconWrap.x_expand = false;
        this._notifIconWrap = iconWrap;
        // BinLayout forces CENTER unless expand is set, which parked the badge on the avatar's face.
        this._notifIcon = new St.Bin({
            style_class: 'di-notif-icon', child: new St.Icon(),
            x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.START,
        });
        this._notifBadgeIcon = new St.Icon({ style_class: 'di-notif-badge-icon' });
        this._notifBadge = new St.Bin({
            style_class: 'di-notif-badge', child: this._notifBadgeIcon,
            x_expand: true, y_expand: true,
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

    // Bluetooth connect/disconnect: full-colour device image, name, status and a battery ring.
    _buildDevice() {
        const v = this._box('di-device');
        this._deviceTile = new St.Bin({
            style_class: 'di-device-tile', y_align: Clutter.ActorAlign.CENTER,
            pivot_point: new Graphene.Point({ x: 0.5, y: 0.5 }),
        });
        this._deviceIcon = new St.Icon({ style_class: 'di-device-icon' });
        this._deviceTile.set_child(this._deviceIcon);

        const text = this._box('di-device-text', true);
        text.x_expand = true;
        text.x_align = Clutter.ActorAlign.FILL;
        this._deviceName = label('di-device-name');
        this._deviceName.x_align = Clutter.ActorAlign.START;
        this._deviceStatus = label('di-device-status');
        this._deviceStatus.x_align = Clutter.ActorAlign.START;
        text.add_child(this._deviceName);
        text.add_child(this._deviceStatus);

        // Ring and percentage overlap in a centred BinLayout.
        this._deviceRing = new St.Widget({
            style_class: 'di-device-ring', y_align: Clutter.ActorAlign.CENTER,
            layout_manager: new Clutter.BinLayout(),
        });
        this._deviceRingArea = new St.DrawingArea({ style_class: 'di-device-ring-area' });
        this._deviceRingArea.connect('repaint', area => this._drawBatteryRing(area));
        this._deviceRingPct = new St.Label({ style_class: 'di-device-ring-pct' });
        this._deviceRing.add_child(this._deviceRingArea);
        this._deviceRing.add_child(this._deviceRingPct);

        v.add_child(this._deviceTile);
        v.add_child(text);
        v.add_child(this._deviceRing);
        return v;
    }

    _drawBatteryRing(area) {
        const pct = this._deviceBatteryPct ?? 0;
        drawRing(area, pct / 100, pct <= 20 ? [1, 0.27, 0.23] : [0.2, 0.78, 0.35], 3);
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

    // Deferred: allocation handlers must not relayout, and a pending relayout reports stale positions.
    _queueTabIndicatorSync(animate = false) {
        this._tabIndAnimate = animate || (!!this._tabIndLater && this._tabIndAnimate);
        if (this._tabIndLater)
            return;
        this._tabIndLater = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._tabIndLater = 0;
            const box = this._tabButtons[this._activeTab].btn.get_allocation_box();
            if (box.get_width() <= 0)
                return false;
            const to = { translation_x: Math.round(box.x1 + (box.get_width() - TAB_LINE_W) / 2) };
            const ind = this._tabIndicator;
            const moving = !!ind.get_transition('translation-x');
            ind.remove_all_transitions();
            if (ind.visible && (this._tabIndAnimate || moving) && animated())
                ind.ease({ ...to, duration: 320, mode: Clutter.AnimationMode.EASE_OUT_QUINT });
            else
                ind.set({ ...to, visible: true });
            return false;
        });
    }

    _selectTab(id, resize = true) {
        if (!this._tabPages[id])
            return;
        const prevId = this._activeTab;
        this._activeTab = id;
        const animate = prevId !== id && this._view === 'hub' && this._tabRow.mapped && animated();
        const dir = this._tabOrder.indexOf(id) > this._tabOrder.indexOf(prevId) ? 1 : -1;
        for (const [tid, page] of Object.entries(this._tabPages)) {
            const active = tid === id;
            if (this._shownTab && !active && tid !== this._shownTab)
                continue; // was hidden and stays hidden
            page.remove_all_transitions();
            page.visible = active;
            page.set({ opacity: 255, translation_x: 0 });
            const { btn, ic } = this._tabButtons[tid];
            if (active)
                btn.add_style_class_name('di-tab-active');
            else
                btn.remove_style_class_name('di-tab-active');
            ic.remove_all_transitions();
            ic.set({ scale_x: 1, scale_y: 1 });
            ic.ease({ opacity: active ? 255 : 165, duration: animate ? 180 : 0, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
        }
        this._shownTab = id;
        if (animate) {
            const page = this._tabPages[id];
            page.set({ opacity: 0, translation_x: dir * 12 });
            page.ease({
                opacity: 255, translation_x: 0, duration: 190, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            });
        }
        if (animate) {
            const { ic } = this._tabButtons[id];
            ic.set({ scale_x: 0.8, scale_y: 0.8 });
            ic.ease({ scale_x: 1, scale_y: 1, duration: 300, mode: Clutter.AnimationMode.EASE_OUT_BACK });
        }
        this._queueTabIndicatorSync(animate);
        this._syncSystemPoll();
        this._syncPrayerTick();
        this._syncEdge();
        this._syncBars();
        this._syncProgressPoll();
        if (id === 'apps')
            this._popApps();
        if (id === 'focus') {
            this._rulerSpring.pos = 0;
            this._syncRuler();
        }
        if (id === 'shelf') {
            this._setUnread('shelf', false);
            this._refreshDownloads();
        }
        if (id === 'prayer' && this._view !== 'hub') // in the hub _syncPrayerTick has just done it
            this._updatePrayerUi();
        if (id === 'claude') {
            this._renderClaude();
            this._pollClaudeUsage(30);
        }
        if (id === 'notifs') {
            this._setUnread('notifs', false);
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
        const m = this._config.eyeMood || 'auto';
        this._eyesVal.text = m === 'auto' ? 'Auto' : m === 'off' ? 'Off' : (EYE_MOODS[m]?.label || m);
    }

    _collapseHub() {
        this._closed = true; // the pointer is still on the island; hover may not reopen it until it leaves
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
        this._warmUp();
    }

    // The first layout of a view loads its fonts and styles (up to 80 ms), which would freeze the
    // first opening. Do it ahead of time, one view per tick, while nothing is moving.
    _warmUp() {
        const todo = [...Object.values(this._tabPages), ...Object.values(this._views)];
        const style = actor => {
            actor.ensure_style?.();
            actor.get_children().forEach(style);
        };
        this._warmId = GLib.timeout_add(GLib.PRIORITY_LOW, 100, () => {
            if (Main.layoutManager._startingUp || this._morph?.is_playing())
                return GLib.SOURCE_CONTINUE;
            const view = todo.shift();
            if (!view) {
                this._warmId = 0;
                return GLib.SOURCE_REMOVE;
            }
            style(view);
            view.get_preferred_width(-1);
            view.get_preferred_height(-1);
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
        else if (this._device)
            next = 'device';
        else if (this._event)
            next = 'event';
        else if (this._osd)
            next = 'osd';
        else if (this._hubOpen || this._pinned || this._peek || (this._player && this._pad.hover && !this._closed))
            next = 'hub';
        else if (this._player)
            next = 'media';

        this._show(next, force);
        this._syncProgressPoll();
        this._syncSystemPoll();
        this._syncPrayerTick();
        this._syncEdge();
        this._syncEyesPoll();
        this._syncGlance();
    }

    _show(name, force) {
        const old = this._views[this._view];
        const neu = this._views[name];
        const animate = this._placed && St.Settings.get().enable_animations;
        if (old === neu) {
            if (force && animate) {
                // Same view, new content (e.g. a second notification): soft settle in place.
                neu.remove_all_transitions();
                neu.set({ opacity: 170, scale_x: 0.97, scale_y: 0.97 });
                neu.ease({
                    opacity: 255, scale_x: 1, scale_y: 1,
                    duration: 260, mode: Clutter.AnimationMode.EASE_OUT_QUINT,
                });
            }
            this._resize();
            return;
        }
        this._view = name;
        if (name === 'media' || name === 'hub')
            this._syncPlayerBadge();

        // Views scale out of the top edge like the notch itself, coming into focus from a blur.
        if (old) {
            old.remove_all_transitions();
            if (animate) {
                this._leaving = { view: old, w: this._lastW, h: this._lastH };
                old.ease({
                    opacity: 0, duration: 130, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        if (this._views[this._view] !== old)
                            old.hide();
                    },
                });
            } else {
                old.hide();
            }
        }
        this._stack.set_child_above_sibling(neu, null);
        neu.remove_all_transitions();
        neu.show();
        if (animate && old && this._artPath && this._activeTab === 'music') {
            if (old === this._views.media && name === 'hub')
                this._flyArt(this._artSmall, this._artWrap);
            else if (old === this._views.hub && name === 'media')
                this._flyArt(this._artWrap, this._artSmall);
        }
        if (animate) {
            neu.set({ opacity: 0, scale_x: 0.92, scale_y: 0.86 });
            if (!(name === 'media' && this._flyLater)) // blur crops to the small view; the cover arrives from outside it
                this._blur(neu, 12, 0, 280);
            neu.ease({
                opacity: 255, scale_x: 1, scale_y: 1,
                delay: 50,
                duration: 320, mode: Clutter.AnimationMode.EASE_OUT_QUINT,
            });
        } else {
            neu.set({ opacity: 255, scale_x: 1, scale_y: 1 });
        }
        this._resize();
        this._syncBars();
    }

    _blur(view, from, to, duration) {
        const blur = view.get_effect('blur');
        blur.set({ enabled: true, sigma: from });
        view.ease_property('@effects.blur.sigma', to, {
            duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => (blur.enabled = false), // also when interrupted: text must end up crisp
        });
    }

    _resize(instant = false) {
        const view = this._views[this._view];
        const mon = Main.layoutManager.primaryMonitor;
        if (!view || !mon)
            return;
        const [, vw] = view.get_preferred_width(-1);
        const swell = this._view === 'idle' && this._pad.hover;
        const w = Math.min(Math.ceil(vw) + (swell ? HOVER_GROW.w : 0), CANVAS_W - 2 * SHOULDER_R[1] - 8);
        const [, vh] = view.get_preferred_height(w);
        const h = Math.min(Math.max(Math.ceil(vh), COMPACT_H) + (swell ? HOVER_GROW.h : 0), CANVAS_H - 32);
        const key = `${mon.x},${mon.y},${mon.width},${w},${h}`;
        if (key === this._targetKey && !instant)
            return;
        this._targetKey = key;

        const nx = mon.x + Math.round((mon.width - CANVAS_W) / 2);
        const ny = mon.y;
        if (this.x !== nx || this.y !== ny)
            this.set_position(nx, ny);
        this._screen = { x: nx, y: ny };
        const px = Math.round((CANVAS_W - w) / 2);
        this._hit.set({ x: nx + px, y: ny, width: w, height: h });

        this._target.w = w;
        this._target.h = h;
        if (instant || !this._placed || !St.Settings.get().enable_animations) {
            this._morph?.stop();
            this._sw.pos = w; this._sw.vel = 0;
            this._sh.pos = h; this._sh.vel = 0;
            this._fitLayers(w, h);
            this._applyPill(w, h);
            this._placed = true;
            return;
        }
        this._fitLayers(Math.max(w, this._sw.pos), Math.max(h, this._sh.pos));
        this._spring.w = w >= this._sw.pos ? SPRING_GROW : SPRING_SHRINK;
        this._spring.h = h >= this._sh.pos ? SPRING_GROW : SPRING_SHRINK;
        if (!this._morph) {
            this._morph = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
            this._morph.connect('new-frame', () => this._stepMorph());
        }
        if (!this._morph.is_playing()) {
            this._springTime = 0;
            this._morph.start();
        }
    }

    _stepMorph() {
        const now = GLib.get_monotonic_time();
        // Time counts from the first frame, so work done while opening never skips part of the motion.
        const dt = Math.min((now - (this._springTime || now)) / 1e6, 0.05);
        this._springTime = now;
        if (dt <= 0)
            return;
        stepSpring(this._sw, this._target.w, ...this._spring.w, dt);
        stepSpring(this._sh, this._target.h, ...this._spring.h, dt);
        if (Math.abs(this._sw.pos - this._target.w) < 0.25 &&
            Math.abs(this._sh.pos - this._target.h) < 0.25 &&
            Math.abs(this._sw.vel) < 2.5 && Math.abs(this._sh.vel) < 2.5) {
            this._sw.pos = this._target.w; this._sw.vel = 0;
            this._sh.pos = this._target.h; this._sh.vel = 0;
            this._applyPill(this._target.w, this._target.h);
            this._fitLayers(this._target.w, this._target.h);
            this._morph.stop();
            return;
        }
        this._applyPill(this._sw.pos, this._sh.pos);
    }

    // The blurred backdrop and the countdown outline are rebuilt whenever the desktop changes or the
    // notch moves, so they cover just the notch (plus blur margin) instead of the whole canvas.
    _fitLayers(w, h) {
        // Coarse steps: each new size reallocates the blur's buffers, up to 27 ms in one frame.
        const step = v => Math.ceil(v / LAYER_STEP) * LAYER_STEP;
        const fw = Math.min(CANVAS_W, step(w + 2 * (SHOULDER_R[1] + LAYER_MARGIN)));
        const fh = Math.min(CANVAS_H, step(h + LAYER_MARGIN));
        const fx = Math.round((CANVAS_W - fw) / 2);
        // The clones show the screen, so they sit at minus the layer's own screen position.
        for (const clone of this._backdropClones)
            clone.set_position(-this._screen.x - fx, -this._screen.y);
        if (fw === this._layerW && fh === this._layerH && fx === this._layerX)
            return;
        this._layerW = fw;
        this._layerH = fh;
        this._layerX = fx;
        this._backdrop.set({ x: fx, width: fw, height: fh });
        this._edge.set({ x: fx, width: fw, height: fh });
    }

    _applyPill(w, h) {
        const rw = Math.max(COMPACT_H, Math.min(CANVAS_W - 2 * SHOULDER_R[1] - 4, w));
        const rh = Math.max(COMPACT_H - 2, Math.min(CANVAS_H - 4, h));
        if (rw === this._lastW && rh === this._lastH)
            return;
        this._lastW = rw;
        this._lastH = rh;
        const { shoulder, bottom } = notchRadii(rh, COMPACT_H, OPEN_H, SHOULDER_R, BOTTOM_R);
        this._bottomR = bottom;
        this._pill.setPill(CANVAS_W / 2, rw, rh, shoulder, bottom);
        if (this._flight)
            this._stepArt();
        // The view on its way out shrinks with the notch, so it never runs into the curved corners.
        if (this._leaving) {
            const { view, w: w0, h: h0 } = this._leaving;
            if (view === this._views[this._view] || !view.visible)
                this._leaving = null;
            else
                view.set({ scale_x: Math.min(1, rw / w0), scale_y: Math.min(1, rh / h0) });
        }
        if (this._edge.visible)
            this._edge.queue_repaint();
        this.set_clip(CANVAS_W / 2 - rw / 2 - shoulder - 1, 0, rw + 2 * shoulder + 2, rh + 1);
        this._pad.set_clip(CANVAS_W / 2 - rw / 2 - this._pad.x, 0, rw, rh); // content never shows past the body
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
        this._closed = false;
        if (this._view === 'idle')
            this._resize();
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
        if (this._view === 'device') {
            this._timer('device', null);
            this._device = null;
            if (button === 1) {
                this._hubOpen = true;
                this._selectTab('system', false);
            }
            this._refresh();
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
        this._eyeMood.happyUntil = GLib.get_monotonic_time() / 1e6 + seconds;
        this._triggerEyeBlink();
    }

    _triggerEyeBlink(wink = 0) {
        Eyes.startBlink(this._eyes, GLib.get_monotonic_time() / 1e6, 1, wink);
    }

    _syncEyesPoll() {
        const active = this.visible && this._view === 'idle' && this._config.eyeMood !== 'off' && animated();
        if (active && !this._eyeInterval) {
            this._stepEyes();
            this._eyeInterval = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
                if (!this._eyeClock.is_playing())
                    this._stepEyes();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!active && this._eyeInterval) {
            GLib.source_remove(this._eyeInterval);
            this._eyeInterval = 0;
            this._eyeClock.stop();
        }
    }

    _stepEyes() {
        const mon = Main.layoutManager.primaryMonitor;
        if (!mon)
            return;
        const now = GLib.get_monotonic_time() / 1e6;
        const mood = this._eyeMood;
        const dt = Math.min(0.034, now - mood.at);
        mood.at = now;

        const [px, py] = global.get_pointer();
        const [ex, ey] = this._eyesCanvas.get_transformed_position();
        const dx = px - ex - this._eyesCanvas.width / 2;
        const dy = py - ey - this._eyesCanvas.height / 2;
        const dist = Math.hypot(dx, dy);
        let look = null;
        if (dist < 360) {
            const reach = Math.min(1, dist / 95) / Math.max(1, dist);
            look = { x: dx * reach, y: dy * reach, verge: 0.4 * Math.max(0, 1 - dist / 160) };
        }

        if (now >= mood.nextAmbientAt) {
            mood.ambient = ['calm', 'calm', 'happy', 'playful'][Math.floor(Math.random() * 4)];
            mood.nextAmbientAt = now + 40 + Math.random() * 45;
        }
        const onBattery = !!this._powerState && !this._powerState.plugged;
        const spec = EYE_MOODS[resolveEyeMood(this._config.eyeMood, {
            micActive: this._micApps.length > 0,
            criticalBattery: onBattery && this._powerState.pct <= 10,
            lowBattery: onBattery && this._powerState.pct <= 20,
            cpuTemp: this._cpuTemp,
            focusRunning: this._focusRunning,
            cursorClose: dist < 115,
            happyBoost: now < mood.happyUntil,
            hour: new Date().getHours(),
            ambientMood: mood.ambient,
        })] ?? EYE_MOODS.calm;

        const moving = Eyes.stepEyes(this._eyes, now, dt, spec, look);
        if (moving || this._eyeClock.is_playing()) // the last step paints where they came to rest
            this._eyesCanvas.queue_repaint();
        if (!moving)
            this._eyeClock.stop();
        else if (!this._eyeClock.is_playing())
            this._eyeClock.start();
    }

    // ---- smart context pill (clipboard / downloads / privacy / focus) ----

    showSmart({ iconName, swatchHex, title, sub, actionLabel, onAction, accent, dotColor, durationMs = SMART_MS }) {
        this._smart = { onAction };
        this._smartIcon.visible = !swatchHex;
        if (iconName)
            this._smartIcon.gicon = glyph(iconName);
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

        this._smartIcon.set_style(accent ? `color: ${accent};` : null);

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
        this._prayerFrac = next.remainingSec / next.totalSec;
        this._paintTab('prayer');
        this._edge.queue_repaint();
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

        for (const cls of ['di-faith-badge-gold', 'di-faith-badge-emerald'])
            this._faithBadge.remove_style_class_name(cls);
        this._faithBadge.add_style_class_name(isDhikr || kind === 'adhan' ? 'di-faith-badge-emerald' : 'di-faith-badge-gold');

        if (isAyah)
            this._faithText.add_style_class_name('di-faith-ayah');
        else
            this._faithText.remove_style_class_name('di-faith-ayah');

        this._faithRgb = isDhikr || kind === 'adhan' ? PRAYER_RGB : GOLD_RGB;
        this._faithText.text = text;
        this._faithRef.text = ref || '';
        this._faithRef.visible = !!ref;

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
            this._faithTimeline?.stop();
        } else {
            this._faithStartedAt = GLib.get_monotonic_time();
            const ms = Math.max(400, Math.round(this._faithRemMs));
            if (St.Settings.get().enable_animations) {
                if (!this._faithTimeline) {
                    this._faithTimeline = new Clutter.Timeline({ actor: this, duration: 1000, repeat_count: -1 });
                    this._faithTimeline.connect('new-frame', () => this._edge.queue_repaint());
                }
                this._faithTimeline.start();
            }
            this._timer('faith', ms, () => this._dismissFaith());
        }
        this._edge.queue_repaint();
    }

    _dismissFaith() {
        this._timer('faith', null);
        this._faithStartedAt = 0;
        this._faith = null;
        this._faithTimeline?.stop();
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
                        accent: AMBER,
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
        this._setUnread('shelf', !(this._view === 'hub' && this._activeTab === 'shelf'));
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
            }
            const display = item.kind === 'math' ? `${item.text} = ${item.result}`
                : item.kind === 'url' ? item.host
                : item.kind === 'color' ? item.hex : item.preview;
            const lbl = label('di-shelf-item-text', display);
            lbl.x_expand = true;
            lbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            row.add_child(lbl);

            const btn = pressable({ style_class: 'di-shelf-item', child: row, can_focus: true, x_expand: true });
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
                        accent: BLUE,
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
        const key = JSON.stringify(this._downloads);
        if (key === this._dlKey)
            return; // this runs on every opening of the tab, in the middle of its animation
        this._dlKey = key;
        this._dlList.destroy_all_children();
        if (this._downloads.length === 0) {
            this._dlList.add_child(label('di-shelf-empty di-dim', 'No recent downloads'));
            return;
        }
        for (const f of this._downloads.slice(0, 4)) {
            const row = this._box('di-shelf-item-inner');
            row.x_align = Clutter.ActorAlign.FILL;
            // The system's own full-colour file type icon, as in Files.
            const [type] = Gio.content_type_guess(f.name, null);
            row.add_child(new St.Icon({
                gicon: Gio.content_type_get_icon(type), style_class: 'di-shelf-item-icon',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            const nm = label('di-shelf-item-text', f.name);
            nm.x_expand = true;
            nm.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const sz = label('di-shelf-item-meta di-dim', f.inProgress ? 'Downloading…' : formatBytes(f.size));
            row.add_child(nm);
            row.add_child(sz);
            const btn = pressable({ style_class: 'di-shelf-item', child: row, can_focus: true, x_expand: true });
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
        this._timer('focus-save', 400, () => this._saveConfig()); // one write per drag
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
                        accent: AMBER,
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

    _skipFocus() {
        this._focusSessions++;
        this._resetFocus();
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
        const fresh = this._focusRemSec === this._focusTotalSec;
        this._focusTimeLbl.text = txt;
        this._focusSubLbl.text =
            `Focus ${this._focusSessions % SESSIONS_PER_CYCLE + 1}/${SESSIONS_PER_CYCLE}`;
        this._focusToggleBtn.child.text = this._focusRunning ? 'Pause' : fresh ? 'Start Timer' : 'Resume';
        this._syncRuler();
        for (const chip of [this._idleTimerChip, this._mediaTimerChip]) {
            chip.visible = this._focusRunning;
            if (this._focusRunning)
                chip.text = txt;
        }
        for (const area of [this._idleTimerRing, this._mediaTimerRing]) {
            if (this._focusRunning && !area.visible)
                sweepIn(area);
            area.visible = this._focusRunning;
            area.queue_repaint();
        }
        this._syncEdge();
        this._paintTab('focus');
        if (this._view === 'idle' || this._view === 'media')
            this._resize();
    }

    // One pass of light round the outline as something arrives, in that thing's own colour.
    _sweepLight(rgb) {
        if (!animated())
            return;
        this._light = { rgb, view: this._view };
        this._edgeKind = null; // replay even when the previous one is still up
        this._syncEdge();
    }

    // What the outline currently counts down, or null when the view has no countdown.
    _edgeState() {
        if (this._light?.view === this._view)
            return { rgb: this._light.rgb, kind: 'light' };
        if (this._view === 'faith') {
            const elapsedMs = this._faithStartedAt
                ? (GLib.get_monotonic_time() - this._faithStartedAt) / 1000 : 0;
            return { frac: (this._faithRemMs - elapsedMs) / this._faithTotalMs, rgb: this._faithRgb, alpha: 1, kind: 'faith' };
        }
        if (this._view === 'hub' && this._activeTab === 'focus' && this._focusRemSec < this._focusTotalSec) {
            return {
                frac: this._focusRemSec / this._focusTotalSec, rgb: TIMER_RGB,
                alpha: this._focusRunning ? 1 : 0.45, kind: 'focus',
            };
        }
        if (this._view === 'hub' && this._activeTab === 'prayer')
            return { frac: this._prayerFrac, rgb: PRAYER_RGB, alpha: 1, kind: 'prayer' };
        return null;
    }

    _syncEdge() {
        const kind = this._edgeState()?.kind ?? null;
        const show = kind !== null;
        this._edge.queue_repaint();
        if (kind !== 'light')
            this._light = null;
        if (show && kind !== this._edgeKind) {
            sweepIn(this._edge, kind === 'light'
                ? {
                    duration: 1100, delay: 140, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                    onDone: () => {
                        this._light = null;
                        this._syncEdge();
                    },
                } : {});
        }
        this._edgeKind = kind;
        if (show === this._edge.visible)
            return;
        this._edge.remove_all_transitions();
        this._edge.visible = show;
        if (show) {
            this._edge.opacity = 0;
            this._edge.ease({ opacity: 255, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
        }
    }

    // Time left as an outline just inside the capsule: down the right side, along the bottom and
    // up the left, draining back towards its start.
    _drawEdge(area) {
        const cr = area.get_context();
        cr.translate(-this._layerX, 0);
        const state = this._edgeState();
        const x1 = (CANVAS_W - this._lastW) / 2 + EDGE_INSET;
        const x2 = CANVAS_W - x1;
        const y = this._lastH - EDGE_INSET;
        const r = this._bottomR - EDGE_INSET;
        if (state && r > 0) {
            const len = 2 * (y - r - EDGE_INSET) + (x2 - x1 - 2 * r) + Math.PI * r;
            const trace = () => {
                cr.moveTo(x2, EDGE_INSET);
                cr.arc(x2 - r, y - r, r, 0, Math.PI / 2);
                cr.arc(x1 + r, y - r, r, Math.PI / 2, Math.PI);
                cr.lineTo(x1, EDGE_INSET);
                cr.stroke();
            };
            cr.setLineWidth(EDGE_WIDTH);
            const sweep = area._sweep ?? 1;
            if (state.kind === 'light') {
                this._drawLight(cr, trace, len, sweep, state.rgb);
                cr.$dispose();
                return;
            }
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setSourceRGBA(1, 1, 1, 0.14);
            trace();
            const end = state.frac * len * sweep;
            if (end > 0) { // Cairo rejects zero-length dashes
                cr.setSourceRGBA(...state.rgb, state.alpha);
                cr.setDash([end, 2 * len], 0);
                trace();
                if (sweep < 1) {
                    // White-hot tip leads the sweep and cools as it settles.
                    const tip = Math.min(end, 26);
                    cr.setSourceRGBA(1, 1, 1, 0.85 * (1 - sweep));
                    cr.setDash([tip, 2 * len], 2 * len + 2 * tip - end);
                    trace();
                }
            }
        }
        cr.$dispose();
    }

    // A bright head with a tail that thins out behind it; it runs off the far end and is gone.
    // Faint strokes of growing length all end at the head, so they add up there without seams.
    _drawLight(cr, trace, len, sweep, rgb) {
        const LAYERS = 24, tail = len * 0.45;
        const head = sweep * (len + tail);
        const to = Math.min(len, head);
        cr.setLineCap(Cairo.LineCap.BUTT);
        cr.setSourceRGBA(...rgb, 0.11 * Math.min(1, sweep * 8)); // no hard dot at the start
        for (let i = 1; i <= LAYERS; i++) {
            const near = (i / LAYERS) ** 2;
            const from = Math.max(0, head - tail * near);
            if (to - from < 0.1)
                continue;
            cr.setLineWidth(EDGE_WIDTH * (0.9 - 0.5 * near));
            cr.setDash([to - from, 2 * len], 2 * len + (to - from) - from);
            trace();
        }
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
                        accent: GREEN,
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
        setGlyph(this._volMuteBtn.child, ic);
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

    _recordCpu(pct) {
        if (pct === null)
            return;
        this._cpuHistory = [...this._cpuHistory, pct].slice(-CPU_HISTORY);
        this._paintTab('system');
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
                        this._recordCpu(this._cpuPct = cpuPercent(this._prevCpu, sample));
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
                    SPAWN_FLAGS);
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
        this._syncBattery();
    }

    _syncBattery() {
        if (!this._powerState || !this._batVal)
            return;
        this._batVal.text = `${this._powerState.pct}%`;
        this._batVal.set_style(this._powerState.plugged ? `color: ${GREEN};` : null);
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
                SPAWN_FLAGS);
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
            this._setUnread('notifs', true);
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
            this._setUnread('notifs', false);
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
        this._setUnread('notifs', false);
        this._renderNotifList();
        if (this._view === 'hub')
            this._resize();
    }

    _renderNotifList() {
        if (!this._notifList)
            return;
        const count = this._notifHistory.length;
        this._notifCount.text = count ? `Notifications · ${count}` : 'Notifications';
        this._notifEmpty.visible = !count;
        // Rows are kept between renders: building them all again stalled the tab's opening animation.
        for (const [entry, { btn }] of this._notifRows) {
            if (!this._notifHistory.includes(entry)) {
                btn.destroy();
                this._notifRows.delete(entry);
            }
        }
        const now = GLib.get_real_time();
        this._notifHistory.forEach((entry, i) => {
            let row = this._notifRows.get(entry);
            if (!row) {
                row = this._buildNotifRow(entry);
                this._notifRows.set(entry, row);
                this._notifList.insert_child_at_index(row.btn, i);
            }
            row.meta.text = [entry.app !== entry.title ? entry.app : '', `${formatSpan((now - entry.at) / 1e6)} ago`, entry.body]
                .filter(Boolean).join(' · ');
        });
    }

    _buildNotifRow(entry) {
        const row = this._box('di-shelf-item-inner');
        row.x_align = Clutter.ActorAlign.FILL;
        row.add_child(entry.picture
            ? new St.Widget({
                style_class: 'di-notif-row-picture', style: pictureStyle(entry.picture),
                y_align: Clutter.ActorAlign.CENTER,
            })
            : new St.Icon({
                gicon: entry.gicon, fallback_icon_name: 'preferences-system-notifications-symbolic',
                style_class: 'di-notif-row-icon', y_align: Clutter.ActorAlign.CENTER,
            }));
        const text = this._box('di-notif-row-text', true);
        text.x_expand = true;
        text.x_align = Clutter.ActorAlign.FILL;
        const title = label('di-shelf-item-text di-notif-row-line', entry.title);
        const meta = label('di-shelf-item-meta di-notif-row-line di-dim');
        for (const l of [title, meta]) {
            l.x_align = Clutter.ActorAlign.START;
            l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            text.add_child(l);
        }
        row.add_child(text);
        const close = pressable({
            style_class: 'di-icon-btn', child: icon('window-close-symbolic', 'di-mini-icon'),
            can_focus: true, y_align: Clutter.ActorAlign.CENTER,
        });
        close.connect('clicked', () => this._removeNotifEntry(entry, true));
        row.add_child(close);

        const btn = pressable({ style_class: 'di-shelf-item', child: row, can_focus: true, x_expand: true });
        btn.connect('clicked', () => {
            const n = entry.notification;
            this._removeNotifEntry(entry, false);
            if (n) {
                n.activate();
                this._collapseHub();
            }
        });
        return { btn, meta };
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
                    tab: 'prayer', frac: next.remainingSec / next.totalSec,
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
        this._recordCpu(cpu);
        const mem = parseMemInfo(read('/proc/meminfo'));
        const sys = [cpu !== null ? `CPU ${cpu}%` : '', mem ? `RAM ${mem.usedGb}/${mem.totalGb}G` : '']
            .filter(Boolean).join(' · ');
        if (sys) {
            items.push({
                tab: 'system',
                text: sys,
            });
        }

        const last = this._notifHistory[0];
        if (last) {
            items.push({
                tab: 'notifs',
                gicon: last.gicon ?? glyph('preferences-system-notifications-symbolic'),
                picture: last.picture ?? null,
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
                const pic = item.picture;
                this._glanceAvatar.visible = !!pic;
                const ring = item.frac !== undefined;
                this._glanceRing.visible = ring;
                if (ring)
                    sweepIn(this._glanceRing);
                this._glanceIcon.visible = !pic && !!item.gicon;
                if (pic)
                    this._glanceAvatar.set_style(pictureStyle(pic));
                else if (item.gicon)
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

        const unmark = s => (s ?? '').replace(/<[^>]*>/g, '');
        let lines = plainText(notification.bannerBodyText).split('\n').map(l => l.trim()).filter(Boolean);
        let appName = app?.get_name() ?? notification.source.title;
        // Web notifications (WhatsApp Web, Gmail...) arrive from the browser: brand them by
        // site, using an installed web app's icon when there is one, never the browser's.
        // Snap Firefox sends no host line and its desktop-entry hint may not resolve to an app,
        // so also recognise the browser by the source title. The browser is only the carrier:
        // never badge or label a web notification with the browser itself.
        const viaBrowser = BROWSER_RE.test(app?.get_id() ?? '') || BROWSER_RE.test(notification.source.title ?? '');
        let logo = app?.get_icon() ?? null, site = false;
        // Without a picture from the site, Chrome sends its own logo as the picture.
        const picture = viaBrowser && notification.gicon instanceof Gio.FileIcon &&
            notification.gicon.get_file().get_basename() === 'logo.png' ? null : notification.gicon;
        if (viaBrowser) {
            logo = null;
            const i = lines.findIndex(l => HOST_RE.test(l));
            if (i !== -1) {
                appName = siteName(lines.splice(i, 1)[0]);
                logo = this._appByName(appName)?.get_icon() ?? siteLogo(appName);
                site = true;
            }
        }
        const title = unmark(notification.title).replace(/\s*\n\s*/g, ' ').trim() || appName;
        this._notifTitle.text = title;
        this._notifApp.text = appName;
        this._notifApp.visible = !!appName && appName !== title && (!viaBrowser || site);
        this._notifBody.text = lines.join('  ');
        this._notifBody.visible = lines.length > 0;
        this._recordNotif(notification, {
            title, app: viaBrowser && !site ? null : appName, body: lines.join('  '),
            gicon: picture ?? logo,
        });
        this._setNotifIcon(notification, picture, logo, viaBrowser);

        const critical = notification.urgency === MessageTray.Urgency.CRITICAL;
        this._timer('notif', this._pad.hover ? null : critical ? 10000 : NOTIF_MS, () => this._dismiss());
        this._refresh(true);
        dropIn(this._notifIconWrap, 60, { from: -22, scale: 0.4 });
        dropIn(this._notifTitle, 120);
        dropIn(this._notifApp, 160);
        dropIn(this._notifBody, 180);
        if (critical)
            this._sweepLight(RED_RGB);
        else
            this._sweepFrom(this._iconPath(logo ?? picture));
    }

    // Sends the light round in the main colour of an image; plain white when there is no image.
    _sweepFrom(path) {
        const view = this._view;
        if (!path) {
            this._sweepLight([1, 1, 1]);
            return;
        }
        this._accentFromAsync(path, accent => {
            if (this._view !== view)
                return;
            // An averaged image is greyish: take most of the grey out.
            const rgb = accent.match(/\d+/g).map(Number);
            const grey = Math.min(...rgb) * 0.7, top = Math.max(...rgb);
            this._sweepLight(rgb.map(c => (c - grey) / (top - grey)));
        });
    }

    // St 42 has no icon theme lookup, so find the file the way the theme spec lays it out.
    // ponytail: skips inherited themes and odd sizes; those icons just get a white sweep.
    _iconPath(gicon) {
        if (gicon instanceof Gio.FileIcon)
            return gicon.get_file().get_path();
        if (!(gicon instanceof Gio.ThemedIcon))
            return null;
        const [name] = gicon.get_names();
        if (name.startsWith('/'))
            return name;
        if (!this._iconPaths.has(name)) {
            const bases = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()];
            const theme = St.Settings.get().gtk_icon_theme;
            const themes = [theme, theme.split('-')[0], 'hicolor']; // Yaru-blue builds on Yaru
            const found = themes.flatMap(t => bases.flatMap(b =>
                ['48x48', '64x64', '128x128', '256x256', 'scalable'].map(size =>
                    `${b}/icons/${t}/${size}/apps/${name}.${size === 'scalable' ? 'svg' : 'png'}`)))
                .find(f => GLib.file_test(f, GLib.FileTest.EXISTS));
            this._iconPaths.set(name, found ?? null);
        }
        return this._iconPaths.get(name);
    }

    // Picture (avatar / cover) fills the round icon; the app icon rides as a small ringed badge.
    _applyNotifPicture(notification, path, logo) {
        // Remembered for the Alerts list and the idle glance's round avatar.
        const entry = this._notifHistory.find(e => e.notification === notification);
        if (entry) {
            entry.picture = path;
            this._renderNotifList();
        }
        if (this._notification !== notification)
            return;
        const bin = this._notifIcon, glyph = bin.child;
        bin.set_style(pictureStyle(path));
        bin.remove_style_class_name('di-glyph');
        glyph.visible = false;
        this._notifBadgeIcon.gicon = logo;
        this._notifBadge.visible = !!logo;
    }

    _setNotifIcon(notification, picture, logo, viaBrowser) {
        const bin = this._notifIcon, image = bin.child;
        const cached = this._resolveImagePath(picture, path => this._applyNotifPicture(notification, path, logo));
        if (cached) {
            this._applyNotifPicture(notification, cached, logo);
            return;
        }
        bin.set_style(null);
        bin.remove_style_class_name('di-glyph');
        image.visible = true;
        this._notifBadge.visible = false;
        if (logo) {
            image.set({ gicon: logo, icon_size: 44 });
        } else {
            bin.add_style_class_name('di-glyph');
            const gicon = picture ??
                (viaBrowser ? glyph('web-browser-symbolic') : notification.source.getIcon());
            image.set({ gicon, icon_size: 22 });
        }
    }

    _resolveImagePath(gicon, onAsyncReady) {
        try {
            if (gicon instanceof Gio.FileIcon) {
                const source = gicon.get_file(), path = source.get_path();
                if (!path?.startsWith(`${GLib.get_tmp_dir()}/`))
                    return path;
                // Chrome deletes its temporary picture with the notification, so keep a copy.
                source.load_bytes_async(this._cancellable, (file, res) => {
                    try {
                        const [bytes] = file.load_bytes_finish(res);
                        const copy = this._resolveImagePath(new Gio.BytesIcon({ bytes }), onAsyncReady);
                        if (copy)
                            onAsyncReady(copy);
                    } catch (_e) {}
                });
                return null;
            }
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
        this._osdIcon.gicon = restyled(gicon);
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
        dropIn(this._eventIcon, 60, { scale: 0.4 });
        dropIn(this._eventTitle, 100);
        dropIn(this._eventDetail, 150);
        if (color)
            this._sweepLight(color === RED ? RED_RGB : PRAYER_RGB);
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
        this._syncBattery();
        if (!prev)
            return;

        const gicon = glyph(IconName || 'battery-symbolic');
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
            this.showEvent(glyph('network-offline-symbolic'),
                wasWifi ? 'Wi-Fi disconnected' : 'Offline', null, RED);
        } else if (type === '802-11-wireless') {
            const ap = ac.get_devices()[0]?.get_active_access_point?.();
            const s = ap?.get_strength() ?? 100;
            const level = s > 80 ? 'excellent' : s > 55 ? 'good' : s > 30 ? 'ok' : 'weak';
            this.showEvent(glyph(`network-wireless-signal-${level}-symbolic`),
                ac.get_id(), 'Connected', BLUE);
        } else if (type === '802-3-ethernet') {
            this.showEvent(glyph('network-wired-symbolic'),
                'Ethernet', 'Connected', BLUE);
        } else {
            this.showEvent(glyph('network-vpn-symbolic'),
                ac.get_id(), 'Connected', BLUE);
        }
    }

    // ---- Bluetooth devices -----------------------------------------------

    _watchBluetooth() {
        this._bt = new GnomeBluetooth.Client();
        const store = this._bt.get_devices();
        for (let i = 0; i < store.get_n_items(); i++)
            this._trackBtDevice(store.get_item(i));
        this._bt.connectObject(
            'device-added', (_c, device) => this._trackBtDevice(device),
            'device-removed', (_c, path) => {
                this._btDevices.get(path)?.device.disconnectObject(this);
                this._btDevices.delete(path);
                this._renderBtDevices();
            }, this);
        this._renderBtDevices();
    }

    // Devices already connected when first seen are baseline: only later changes pop the pill.
    _trackBtDevice(device) {
        const path = device.get_object_path();
        if (this._btDevices.has(path))
            return;
        const entry = { device, connected: device.connected };
        this._btDevices.set(path, entry);
        device.connectObject(
            'notify::connected', () => {
                if (device.connected === entry.connected)
                    return;
                entry.connected = device.connected;
                if (device.paired || device.trusted)
                    this.showDevice(device);
                this._renderBtDevices();
            },
            'notify::battery-percentage', () => {
                if (this._device === device)
                    this._syncDeviceBattery();
                this._renderBtDevices();
            },
            'notify::alias', () => this._renderBtDevices(),
            this);
        this._renderBtDevices();
    }

    // Bundled 3D device artwork matched by name (see icons/devices/CREDITS.txt),
    // else the icon theme's device icon.
    _btGicon(device) {
        const art = deviceArt(device.alias || device.name, device.icon);
        if (art) {
            return Gio.FileIcon.new(Gio.File.new_for_path(
                GLib.build_filenamev([Me.path, 'icons', 'devices', art])));
        }
        const name = device.icon || 'bluetooth';
        return new Gio.ThemedIcon({ names: [name, `${name}-symbolic`, 'bluetooth-active-symbolic'] });
    }

    _btBattery(device) {
        return device.connected && device.battery_type !== GnomeBluetooth.BatteryType.NONE
            ? Math.round(device.battery_percentage) : null;
    }

    _syncDeviceBattery() {
        this._deviceBatteryPct = this._btBattery(this._device);
        this._deviceRing.visible = this._deviceBatteryPct !== null;
        this._deviceRingPct.text = `${this._deviceBatteryPct ?? ''}`;
        sweepIn(this._deviceRingArea);
    }

    showDevice(device) {
        this._device = device;
        const on = device.connected;
        this._deviceIcon.gicon = this._btGicon(device);
        this._deviceName.text = device.alias || device.name || 'Bluetooth device';
        this._deviceStatus.text = on ? 'Connected' : 'Disconnected';
        this._deviceStatus.set_style(`color: ${on ? GREEN : 'rgba(235, 240, 248, 0.55)'};`);
        this._deviceTile.opacity = on ? 255 : 150;
        this._syncDeviceBattery();
        this._timer('device', DEVICE_MS, () => {
            this._device = null;
            this._refresh();
        });
        this._refresh(true);
        if (this._placed && St.Settings.get().enable_animations) {
            const tile = this._deviceTile;
            tile.remove_all_transitions();
            tile.set({ scale_x: 0.6, scale_y: 0.6 });
            tile.ease({
                scale_x: 1, scale_y: 1,
                delay: 70, duration: 460, mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        }
    }

    _renderBtDevices() {
        if (!this._btRow)
            return;
        this._btRow.destroy_all_children();
        const connected = [...this._btDevices.values()].map(e => e.device).filter(d => d.connected);
        this._btRow.visible = connected.length > 0;
        for (const d of connected) {
            const chip = this._box('di-bt-chip');
            chip.add_child(new St.Icon({
                gicon: this._btGicon(d), style_class: 'di-bt-chip-icon', y_align: Clutter.ActorAlign.CENTER,
            }));
            const name = label('di-bt-chip-name', d.alias || d.name || 'Device');
            name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            chip.add_child(name);
            const pct = this._btBattery(d);
            if (pct !== null) {
                const b = label('di-bt-chip-pct', `${pct}%`);
                if (pct <= 20)
                    b.set_style(`color: ${RED};`);
                chip.add_child(b);
            }
            this._btRow.add_child(chip);
        }
        if (this._view === 'hub' && this._activeTab === 'system')
            this._resize();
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
            this._playerSite = null;
            this._setPlayerBadge(null);
            setGlyph(this._playBtn.child, 'media-playback-start-symbolic');
            this._prevBtn.reactive = false;
            this._nextBtn.reactive = false;
            this._progress.visible = false;
            this._setArt(null);
        } else {
            const title = p.trackTitle ?? '';
            const artist = p.trackArtists.join(', ');
            const playIcon = p.status === 'Playing'
                ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
            if (this._title.text !== title) {
                this._title.text = title || 'Playing';
                this._slideText(this._title, 0);
                this._slideText(this._artist, 60);
            }
            if (this._mediaTitleSmall.text !== title)
                this._mediaTitleSmall.text = title || 'Playing';
            if (this._artist.text !== artist)
                this._artist.text = artist || this._playerSite?.name || p._mprisProxy?.Identity || '';
            setGlyph(this._playBtn.child, playIcon);
            this._prevBtn.reactive = !!p.canGoPrevious;
            this._nextBtn.reactive = !!p.canGoNext;
            this._setArt(p.trackCoverUrl);

            if (switched)
                this._playerSite = null;
            this._syncPlayerBadge();
            this._timer('player-site', 1500, () => this._syncPlayerBadge()); // the page title trails the track
            const track = `${title}\n${artist}`;
            if (track !== this._trackKey && p.status === 'Playing' && this._trackKey !== undefined) {
                this._selectTab('music', false);
                this._peek = true;
                this._sweepOnAccent = true;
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
        this._syncArtRest();
        this._refresh();
        this._syncBars();
        if (this._sweepOnAccent) {
            this._sweepOnAccent = false;
            this._sweepFrom(this._artPath);
        }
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
        const css = path ? pictureStyle(path) : null;
        const paint = bin => {
            bin.set_style(css);
            bin.child.visible = !path;
        };
        paint(this._artSmall);
        // The cover turns over to the new one, the way the track is skipping.
        const big = this._artBig, turn = this._skipDir ?? 1;
        if (path && animated() && this._view === 'hub' && this._activeTab === 'music') {
            big.ease({
                rotation_angle_y: 90 * turn, duration: 150, mode: Clutter.AnimationMode.EASE_IN_QUAD,
                onComplete: () => {
                    paint(big);
                    big.rotation_angle_y = -90 * turn;
                    big.ease({ rotation_angle_y: 0, duration: 420, mode: Clutter.AnimationMode.EASE_OUT_BACK });
                },
            });
        } else {
            big.remove_transition('rotation-angle-y');
            big.rotation_angle_y = 0;
            paint(big);
        }
        const setBarAccent = accent => {
            const style = accent ? `background-color: ${accent};` : null;
            for (const bar of [...this._barsSmall, ...this._barsTab])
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

    // The skip glyph darts the way it points; the next title and cover arrive from that side.
    _nudge(actor, dir) {
        this._skipDir = dir;
        this._timer('skipDir', 2000, () => (this._skipDir = 1));
        if (!animated())
            return;
        actor.translation_x = 5 * dir;
        actor.ease({ translation_x: 0, duration: 380, mode: Clutter.AnimationMode.EASE_OUT_BACK });
    }

    _slideText(actor, delay) {
        if (!animated())
            return;
        actor.remove_all_transitions();
        actor.set({ translation_x: 18 * (this._skipDir ?? 1), opacity: 0 });
        actor.ease({ translation_x: 0, opacity: 255, delay, duration: 340, mode: Clutter.AnimationMode.EASE_OUT_QUINT });
    }

    // Paused music rests: the cover settles back and dims until it plays again.
    _syncArtRest() {
        const paused = this._player?.status === 'Paused';
        if (paused === !!this._artResting)
            return;
        this._artResting = paused;
        const scale = paused ? 0.86 : 1, opacity = paused ? 150 : 255;
        this._artBig.ease({
            scale_x: scale, scale_y: scale, duration: 420,
            mode: paused ? Clutter.AnimationMode.EASE_OUT_QUINT : Clutter.AnimationMode.EASE_OUT_BACK,
        });
        for (const art of [this._artBig, this._artSmall])
            art.ease({ opacity, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
    }

    // One cover, not two: opening or closing the player carries it between its small and large places.
    // It rides the notch's own spring (_applyPill), so it keeps its distance from the moving edge.
    _flyArt(from, to) {
        const [x0, y0] = from.get_transformed_position();
        if (!Number.isFinite(x0)) // never laid out, so there is no place to come from
            return;
        const scale = from.width / to.width, w0 = this._lastW;
        this._landArt();
        to.opacity = 0;
        if (this._flyLater)
            Meta.later_remove(this._flyLater);
        this._flyLater = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._flyLater = 0;
            const [x1, y1] = to.get_transformed_position();
            this._flight = { actor: to, dx: x0 - x1, dy: y0 - y1, scale, w0 };
            to.opacity = to === this._artSmall && this._artResting ? 150 : 255;
            this._stepArt();
            return false;
        });
    }

    _stepArt() {
        const { actor, dx, dy, scale, w0 } = this._flight;
        const left = (this._lastW - this._target.w) / ((w0 - this._target.w) || 1); // 1 at the start, 0 on arrival
        if (Math.abs(left) < 0.002) {
            this._landArt();
            return;
        }
        const size = 1 + (scale - 1) * left;
        actor.set({ translation_x: dx * left, translation_y: dy * left, scale_x: size, scale_y: size });
    }

    _landArt() {
        this._flight?.actor.set({ translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1 });
        this._flight = null;
    }

    _setPlayerBadge(gicon) {
        for (const badge of [this._playerBadge, this._playerBadgeSmall]) {
            badge.gicon = gicon;
            badge.visible = !!gicon;
        }
    }

    // Where the sound comes from: the site when it plays in a browser, otherwise the app.
    // ponytail: Chrome only shows the open tab's title, so a tab started in the background keeps the last site.
    _syncPlayerBadge() {
        const p = this._player;
        if (!p)
            return;
        const { DesktopEntry: entry, Identity: identity } = p._mprisProxy ?? {};
        if (BROWSER_RE.test(entry || identity || '')) {
            const artist = p.trackArtists.join(', ');
            this._playerSite = mediaSite({
                title: p.trackTitle ?? '', artist,
                url: p._playerProxy?.Metadata?.['xesam:url']?.deep_unpack() ?? '',
                windowTitles: global.get_window_actors().map(a => a.meta_window)
                    .filter(w => BROWSER_RE.test(w.get_wm_class() ?? '')).map(w => w.get_title() ?? ''),
            }) ?? this._playerSite;
            if (this._playerSite) {
                this._setPlayerBadge(Gio.FileIcon.new(Gio.File.new_for_path(
                    GLib.build_filenamev([Me.path, 'icons', 'sites', `${this._playerSite.id}.svg`]))));
                if (!artist)
                    this._artist.text = this._playerSite.name;
                return;
            }
        }
        const app = (entry && Shell.AppSystem.get_default().lookup_app(`${entry}.desktop`)) || this._appByName(identity);
        this._setPlayerBadge(app?.get_icon() ?? null);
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
        const showMusicBars = this._view === 'media' || this._view === 'hub';
        const run = this.visible && this._player?.status === 'Playing' &&
            showMusicBars && St.Settings.get().enable_animations;
        const next = run ? (this._view === 'media' ? this._barsSmall : this._barsTab) : null;
        if (next === this._activeBars)
            return;
        if (this._activeBars) {
            for (const bar of this._activeBars) {
                bar.remove_all_transitions();
                if (this.visible)
                    bar.ease({ scale_y: bar._rest, duration: 240, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
                else
                    bar.scale_y = bar._rest;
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
        this._rulerAnim?.stop();
        this._faithTimeline?.stop();
        this._eyeClock.stop();
        if (this._flyLater)
            Meta.later_remove(this._flyLater);
        if (this._tabIndLater) {
            Meta.later_remove(this._tabIndLater);
            this._tabIndLater = 0;
        }
        this._cancellable.cancel();
        for (const id of Object.values(this._timers))
            if (id) GLib.source_remove(id);
        for (const key of ['_warmId', '_progressId', '_focusInterval', '_wellnessInterval', '_eyeInterval', '_sysInterval', '_claudeInterval', '_prayerAlertInterval', '_prayerTickInterval', '_dhikrInterval']) {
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
        this._bt?.disconnectObject(this);
        for (const { device } of this._btDevices.values())
            device.disconnectObject(this);
        this._btDevices.clear();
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
