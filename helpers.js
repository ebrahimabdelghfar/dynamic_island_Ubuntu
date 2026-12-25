'use strict';
// Pure helpers shared by extension.js (GJS) and test_helpers.js (Node/GJS).

// Themes rendered directly on the GPU by PillEffect (no violet/lavender).
// tint: picker preview backdrop, fill / rim: [r, g, b, a], rimWidth: px, glass: blur what is behind
var THEMES = {
    glass: {
        id: 'glass',
        label: 'Glass',
        tint: [0.62, 0.7, 0.78],
        glass: true,
        fill: [0.06, 0.065, 0.08, 0.56],
        rim: [1.0, 1.0, 1.0, 0.6],
        rimWidth: 1.0,
    },
    midnight: {
        id: 'midnight',
        label: 'Midnight',
        tint: [0.93, 0.93, 0.95],
        fill: [0.0, 0.0, 0.0, 1.0],
        rim: [1.0, 1.0, 1.0, 0.0],
        rimWidth: 1.0,
    },
    outline: {
        id: 'outline',
        label: 'Outline',
        tint: [0.42, 0.42, 0.45],
        fill: [0.04, 0.045, 0.06, 1.0],
        rim: [1.0, 1.0, 1.0, 0.72],
        rimWidth: 1.45,
    },
    forest: {
        id: 'forest',
        label: 'Forest',
        tint: [0.27, 0.6, 0.44],
        fill: [0.035, 0.105, 0.082, 1.0],
        rim: [0.25, 0.85, 0.62, 0.24],
        rimWidth: 1.15,
    },
    ocean: {
        id: 'ocean',
        label: 'Ocean',
        tint: [0.2, 0.49, 0.76],
        fill: [0.032, 0.085, 0.145, 1.0],
        rim: [0.28, 0.76, 0.98, 0.24],
        rimWidth: 1.15,
    },
    ember: {
        id: 'ember',
        label: 'Ember',
        tint: [0.85, 0.47, 0.2],
        fill: [0.11, 0.048, 0.032, 1.0],
        rim: [0.96, 0.62, 0.16, 0.26],
        rimWidth: 1.15,
    },
    retro: {
        id: 'retro',
        label: 'Retro',
        tint: [0.55, 0.72, 0.3],
        fill: [0.015, 0.035, 0.02, 1.0],
        rim: [0.18, 0.88, 0.42, 0.75],
        rimWidth: 1.5,
    },
};

var THEME_ORDER = ['glass', 'midnight', 'outline', 'forest', 'ocean', 'ember', 'retro'];

// Safe recursive-descent arithmetic parser (no eval). Supports + - * / ( ) % and × ÷.
// Returns formatted numeric string or null when text is not a multi-token calculation.
function evalMathExpr(raw) {
    if (!raw || typeof raw !== 'string')
        return null;
    const cleaned = raw.trim()
        .replace(/=$/, '')
        .replace(/[×xX]/g, '*')
        .replace(/÷/g, '/')
        .replace(/−/g, '-')
        .replace(/(\d),(?=\d{3}\b)/g, '$1');
    if (cleaned.length < 3 || cleaned.length > 80)
        return null;
    // Must contain at least one arithmetic operator so plain numbers / dates are ignored.
    if (!/[+\-*/%]/.test(cleaned) || /[^0-9.+\-*/()% \t]/.test(cleaned))
        return null;

    const tokens = [];
    let i = 0;
    while (i < cleaned.length) {
        const ch = cleaned[i];
        if (ch === ' ' || ch === '\t') {
            i++;
            continue;
        }
        if ((ch >= '0' && ch <= '9') || ch === '.') {
            let start = i;
            let dots = 0;
            while (i < cleaned.length && ((cleaned[i] >= '0' && cleaned[i] <= '9') || cleaned[i] === '.')) {
                if (cleaned[i] === '.') dots++;
                i++;
            }
            if (dots > 1)
                return null;
            const num = Number(cleaned.slice(start, i));
            if (!Number.isFinite(num))
                return null;
            tokens.push({ t: 'num', v: num });
            continue;
        }
        if ('+-*/()%'.includes(ch)) {
            tokens.push({ t: 'op', v: ch });
            i++;
            continue;
        }
        return null;
    }

    // Require at least one operator and two operands (or a percentage like "20%").
    const numCount = tokens.filter(x => x.t === 'num').length;
    const hasPct = tokens.some(x => x.t === 'op' && x.v === '%');
    if (numCount < 2 && !(numCount === 1 && hasPct))
        return null;
    // Reject date/phone patterns like "2026-12-07" (two hyphens with 2-4 digit segments and no spaces).
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned) || /^\d{2,4}-\d{2,4}-\d{2,4}$/.test(cleaned))
        return null;

    let pos = 0;
    const peek = () => tokens[pos];
    const eat = () => tokens[pos++];

    function parseExpr() {
        let left = parseTerm();
        while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
            const op = eat().v;
            const right = parseTerm();
            left = op === '+' ? left + right : left - right;
        }
        return left;
    }

    function parseTerm() {
        let left = parseFactor();
        while (peek() && peek().t === 'op' && (peek().v === '*' || peek().v === '/')) {
            const op = eat().v;
            const right = parseFactor();
            if (op === '/') {
                if (right === 0)
                    throw new Error('div0');
                left /= right;
            } else {
                left *= right;
            }
        }
        return left;
    }

    function parseFactor() {
        let sign = 1;
        while (peek() && peek().t === 'op' && (peek().v === '+' || peek().v === '-')) {
            if (eat().v === '-') sign = -sign;
        }
        let val;
        const tok = peek();
        if (!tok)
            throw new Error('eof');
        if (tok.t === 'num') {
            val = eat().v;
        } else if (tok.t === 'op' && tok.v === '(') {
            eat();
            val = parseExpr();
            if (!peek() || peek().t !== 'op' || peek().v !== ')')
                throw new Error('paren');
            eat();
        } else {
            throw new Error('unexpected');
        }
        while (peek() && peek().t === 'op' && peek().v === '%') {
            eat();
            val /= 100;
        }
        return sign * val;
    }

    try {
        const result = parseExpr();
        if (pos !== tokens.length || !Number.isFinite(result))
            return null;
        const rounded = Math.round(result * 1e6) / 1e6;
        return Number.isInteger(rounded) ? String(rounded) : String(rounded);
    } catch (_e) {
        return null;
    }
}

var HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
var URL_RE = /^https?:\/\/[^\s<>"{}|\\^`[\]]+$/i;

function normalizeHex(hex) {
    if (hex.length === 4)
        return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`.toLowerCase();
    return hex.toLowerCase();
}

function classifyClipboard(raw) {
    if (!raw || typeof raw !== 'string')
        return null;
    const text = raw.trim();
    if (!text)
        return null;
    if (HEX_COLOR_RE.test(text)) {
        const hex = normalizeHex(text);
        return { kind: 'color', text, hex };
    }
    if (URL_RE.test(text)) {
        const host = text.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[/?#]/)[0];
        return { kind: 'url', text, host: host || text };
    }
    if (!text.includes('\n')) {
        const result = evalMathExpr(text);
        if (result !== null)
            return { kind: 'math', text, result };
    }
    const preview = text.replace(/\s+/g, ' ').slice(0, 64);
    return { kind: 'text', text, preview };
}

function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0)
        return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0)
        return '0 B';
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024)
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Compact token count: 950 -> "950", 12_345 -> "12.3k", 4_500_000 -> "4.5M".
function formatTokens(n) {
    if (!Number.isFinite(n) || n < 0)
        return '0';
    if (n < 1000)
        return `${Math.round(n)}`;
    for (const [div, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']]) {
        if (n >= div) {
            const v = n / div;
            return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)}${unit}`;
        }
    }
    return `${n}`;
}

// Short human span: 40 -> "<1m", 720 -> "12m", 4320 -> "1h 12m", 200000 -> "2d".
function formatSpan(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    if (s >= 86400)
        return `${Math.floor(s / 86400)}d`;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0)
        return m > 0 ? `${h}h ${m}m` : `${h}h`;
    return m > 0 ? `${m}m` : '<1m';
}

// Parse first line of /proc/stat -> { idle, total }
function parseProcStatLine(line) {
    if (!line || !line.startsWith('cpu '))
        return null;
    const nums = line.trim().split(/\s+/).slice(1).map(Number);
    if (nums.length < 4 || nums.some(n => !Number.isFinite(n)))
        return null;
    const idle = nums[3] + (nums[4] || 0);
    const total = nums.reduce((a, b) => a + b, 0);
    return { idle, total };
}

function cpuPercent(prev, curr) {
    if (!prev || !curr)
        return 0;
    const dt = curr.total - prev.total;
    const di = curr.idle - prev.idle;
    if (dt <= 0)
        return 0;
    return Math.max(0, Math.min(100, Math.round(((dt - di) / dt) * 100)));
}

// Parse /proc/meminfo -> { usedPct, usedGb, totalGb }
function parseMemInfo(text) {
    if (!text)
        return null;
    const totalMatch = text.match(/^MemTotal:\s+(\d+)/m);
    const availMatch = text.match(/^MemAvailable:\s+(\d+)/m);
    if (!totalMatch || !availMatch)
        return null;
    const totalKb = Number(totalMatch[1]);
    const availKb = Number(availMatch[1]);
    if (totalKb <= 0)
        return null;
    const usedKb = Math.max(0, totalKb - availKb);
    return {
        usedPct: Math.round((usedKb / totalKb) * 100),
        usedGb: (usedKb / (1024 * 1024)).toFixed(1),
        totalGb: (totalKb / (1024 * 1024)).toFixed(0),
    };
}

// Parse sysfs temperature (millidegrees C or degrees C) -> integer °C or null.
function parseMilliTemp(raw) {
    if (!raw)
        return null;
    const n = Number(String(raw).trim());
    if (!Number.isFinite(n) || n <= 0)
        return null;
    const c = n > 1000 ? n / 1000 : n;
    if (c > 150)
        return null;
    return Math.round(c);
}

// Parse `nvidia-smi --query-gpu=utilization.gpu,temperature.gpu --format=csv,noheader,nounits`.
function parseNvidiaSmi(out) {
    if (!out)
        return null;
    const line = String(out).trim().split('\n')[0];
    if (!line)
        return null;
    const parts = line.split(',').map(s => Number(s.trim()));
    if (parts.length < 1 || !Number.isFinite(parts[0]))
        return null;
    const util = Math.max(0, Math.min(100, Math.round(parts[0])));
    const temp = parts.length >= 2 && Number.isFinite(parts[1]) ? Math.round(parts[1]) : null;
    return { util, temp };
}

// Exact closed-form damped harmonic oscillator step (mutates {pos, vel} in place).
function stepSpring(s, target, omega, zeta, dt) {
    const x0 = s.pos - target;
    const v0 = s.vel;
    const decay = Math.exp(-zeta * omega * dt);
    if (zeta < 1) {
        const wd = omega * Math.sqrt(1 - zeta * zeta);
        const c = Math.cos(wd * dt);
        const sn = Math.sin(wd * dt);
        s.pos = target + decay * (x0 * c + ((v0 + zeta * omega * x0) / wd) * sn);
        s.vel = decay * (v0 * c - ((zeta * omega * v0 + omega * omega * x0) / wd) * sn);
    } else {
        s.pos = target + decay * (x0 + (v0 + omega * x0) * dt);
        s.vel = decay * (v0 - omega * (v0 + omega * x0) * dt);
    }
}

// Notch corner radii for a height: lerp [compact, open] pairs, never exceeding the height itself.
function notchRadii(h, compactH, openH, shoulderR, bottomR) {
    const t = Math.max(0, Math.min(1, (h - compactH) / (openH - compactH)));
    const mix = ([a, b]) => a + (b - a) * t;
    const shoulder = mix(shoulderR);
    return { shoulder, bottom: Math.min(mix(bottomR), h - shoulder) };
}

// Whole minute under x on a 0..max ruler inset by pad; a session is at least one minute.
function rulerMinute(x, width, pad, max) {
    const min = Math.round((x - pad) / Math.max(1, width - 2 * pad) * max);
    return Math.max(1, Math.min(max, min));
}

// Sites that play media inside a browser tab: logo file in icons/sites, name, how titles and URLs spell it.
// Order matters where one name contains another.
const MEDIA_SITES = [
    ['youtubemusic', 'YouTube Music', /youtube music|music\.youtube\./i],
    ['youtube', 'YouTube', /youtube|youtu\.be/i],
    ['spotify', 'Spotify', /spotify/i],
    ['instagram', 'Instagram', /instagram/i],
    ['soundcloud', 'SoundCloud', /soundcloud/i],
    ['applemusic', 'Apple Music', /apple music|music\.apple\./i],
    ['netflix', 'Netflix', /netflix/i],
    ['twitch', 'Twitch', /\btwitch\b/i],
    ['facebook', 'Facebook', /facebook/i],
    ['tiktok', 'TikTok', /tiktok/i],
    ['deezer', 'Deezer', /\bdeezer\b/i],
    ['tidal', 'TIDAL', /\btidal\b/i],
    ['vimeo', 'Vimeo', /\bvimeo\b/i],
    ['x', 'X', /\/ X\b|\/\/(www\.)?(x|twitter)\.com/],
];

// Browsers report themselves as the player, so work out the site from the page address when there is
// one (Firefox) or from the title of the browser window showing the track (Chrome). null = cannot tell.
function mediaSite({ title = '', artist = '', url = '', windowTitles = [] }) {
    const named = ([id, name]) => ({ id, name });
    const byUrl = url && MEDIA_SITES.find(([, , re]) => re.test(url));
    if (byUrl)
        return named(byUrl);
    // The site signs the end of a page title; anything earlier may just be the video's subject.
    const signed = text => {
        let best = null, at = -1;
        for (const site of MEDIA_SITES) {
            const i = text.search(site[2]);
            if (i > at)
                [best, at] = [site, i];
        }
        return best && named(best);
    };
    if (!title)
        return null;
    if (!artist) {
        // No track details: the title is the whole page title, e.g. "(2) Instagram".
        const page = title.replace(/^\(\d+\)\s*/, '');
        const site = MEDIA_SITES.find(([, name]) => {
            const [p, n] = [page.toLowerCase(), name.toLowerCase()];
            return n.length > 1 && (p.startsWith(n) || p.endsWith(n) || p.includes(` on ${n}`));
        });
        return site ? named(site) : null;
    }
    for (const win of windowTitles) {
        const i = win.indexOf(title);
        if (i === -1)
            continue;
        const rest = win.slice(i + title.length);
        if (rest.startsWith(` • ${artist.split(', ')[0]}`)) // Spotify signs with nothing but this layout
            return { id: 'spotify', name: 'Spotify' };
        const site = signed(rest);
        if (site)
            return site;
    }
    return null;
}

// Notification bodies are markup: drop the tags, then turn entities back into characters.
// &amp; goes last, so an escaped "&amp;lt;" stays the text "&lt;".
function plainText(markup) {
    return (markup ?? '').replace(/<[^>]*>/g, '')
        .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (m, hex, dec) => {
            const code = hex ? parseInt(hex, 16) : Number(dec);
            return code <= 0x10ffff ? String.fromCodePoint(code) : m;
        })
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

// Sites that send web notifications: domain (and everything under it) -> name. The logo is
// icons/sites/<name in lower case, letters and digits only>.svg.
const SITES = {
    'mail.google.com': 'Gmail', 'calendar.google.com': 'Google Calendar',
    'chat.google.com': 'Google Chat', 'meet.google.com': 'Google Meet',
    'whatsapp.com': 'WhatsApp', 'telegram.org': 'Telegram', 't.me': 'Telegram',
    'instagram.com': 'Instagram', 'messenger.com': 'Messenger', 'facebook.com': 'Facebook',
    'x.com': 'X', 'twitter.com': 'X', 'tiktok.com': 'TikTok', 'snapchat.com': 'Snapchat',
    'reddit.com': 'Reddit', 'linkedin.com': 'LinkedIn', 'discord.com': 'Discord', 'slack.com': 'Slack',
    'teams.microsoft.com': 'Teams', 'teams.live.com': 'Teams', 'teams.cloud.microsoft': 'Teams',
    'outlook.office.com': 'Outlook', 'outlook.office365.com': 'Outlook', 'outlook.live.com': 'Outlook',
    'outlook.cloud.microsoft': 'Outlook', 'zoom.us': 'Zoom',
    'github.com': 'GitHub', 'notion.so': 'Notion', 'notion.com': 'Notion', 'trello.com': 'Trello',
    'atlassian.net': 'Jira', 'figma.com': 'Figma',
    'music.youtube.com': 'YouTube Music', 'youtube.com': 'YouTube', 'twitch.tv': 'Twitch',
    'spotify.com': 'Spotify', 'soundcloud.com': 'SoundCloud',
};

// Only the real domain earns a name and logo: slack.com.example.net stays slack.com.example.net.
function siteName(line) {
    const host = line.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/:]/)[0];
    const domain = Object.keys(SITES).find(d => host === d || host.endsWith(`.${d}`));
    return domain ? SITES[domain] : host;
}

// Companion eye moods, as fractions of the eye's height: how far each lid rests over the eye (a smile
// raises the lower one); asymmetry makes the two upper lids differ.
var EYE_MOODS = {
    calm: { label: 'Calm', upperLid: 0.07, lowerLid: 0, size: 1, asymmetry: 0, winkChance: 0, blinkScale: 1 },
    happy: { label: 'Happy', upperLid: 0.04, lowerLid: 0.2, size: 1.04, asymmetry: 0, winkChance: 0.15, blinkScale: 0.9 },
    focused: { label: 'Focus', upperLid: 0.16, lowerLid: 0.05, size: 1, asymmetry: 0, winkChance: 0, blinkScale: 0.85 },
    curious: { label: 'Curious', upperLid: 0.1, lowerLid: 0, size: 1.05, asymmetry: 0.2, winkChance: 0, blinkScale: 0.85 },
    playful: { label: 'Playful', upperLid: 0.1, lowerLid: 0.14, size: 1.03, asymmetry: 0.12, winkChance: 0.45, blinkScale: 0.9 },
    sleepy: { label: 'Sleepy', upperLid: 0.38, lowerLid: 0.06, size: 1, asymmetry: 0, winkChance: 0, blinkScale: 2.3 },
    alert: { label: 'Alert', upperLid: 0, lowerLid: 0, size: 1.1, asymmetry: 0, winkChance: 0, blinkScale: 0.75 },
};

var EYE_MOOD_ORDER = ['auto', 'calm', 'happy', 'focused', 'curious', 'playful', 'sleepy', 'alert', 'off'];

// Resolve live companion mood when configured to 'auto' (or pass through explicit mood).
function resolveEyeMood(mode, ctx) {
    if (mode === 'off')
        return 'off';
    if (mode && mode !== 'auto' && EYE_MOODS[mode])
        return mode;
    const c = ctx || {};
    if (c.micActive || c.criticalBattery || (c.cpuTemp !== null && c.cpuTemp >= 85))
        return 'alert';
    if (c.happyBoost)
        return 'happy';
    if (c.focusRunning)
        return 'focused';
    if (c.cursorClose)
        return 'curious';
    if (c.lowBattery || (typeof c.hour === 'number' && (c.hour >= 23 || c.hour < 5)))
        return 'sleepy';
    if (c.ambientMood && EYE_MOODS[c.ambientMood])
        return c.ambientMood;
    return 'calm';
}

// Pick bundled device artwork (icons/devices/<file>) for a Bluetooth device from its name,
// falling back to BlueZ's icon class. Order matters: "AirPods Max" (over-ear) before
// "AirPods", "Redmi Buds" before "Redmi" phones. Returns null when nothing fits.
const DEVICE_ART_RULES = [
    [/airpods\s*max|\bwh-|headphone|\bqc\s?\d|quietcomfort|studio|\bmax\b/i, 'headphones.png'],
    [/airpods|buds|earbuds|\bwf-|pods|airdots|freelace|\bjabra\b|\btws\b|in-ear/i, 'earbuds.svg'],
    [/watch|\bband\b|\bgt\s?\d|gear\s*s|\bfit\b|amazfit/i, 'watch.png'],
    [/iphone|galaxy\s*([saz]\d|note|fold|flip|m\d)|pixel\s*\d|redmi|xiaomi|poco|huawei|honor|oneplus|oppo|vivo|realme|nokia|motorola|\bphone\b/i, 'phone.png'],
    [/mouse|\bmx\s*(master|anywhere)|trackpad/i, 'mouse.png'],
    [/keyboard|\bmx\s*keys|\bkeys\b/i, 'keyboard.png'],
    [/controller|gamepad|dualsense|dualshock|xbox|joy-?con/i, 'gamepad.png'],
    [/speaker|soundlink|flip\s*\d|charge\s*\d|boom|homepod|echo|soundcore|\bjbl\b/i, 'speaker.png'],
];
const DEVICE_ART_BY_ICON = {
    'audio-headphones': 'headphones.png',
    'audio-headset': 'headphones.png',
    'audio-speakers': 'speaker.png',
    'audio-card': 'speaker.png',
    phone: 'phone.png',
    'input-mouse': 'mouse.png',
    'input-tablet': 'mouse.png',
    'input-keyboard': 'keyboard.png',
    'input-gaming': 'gamepad.png',
};

function deviceArt(name, iconName) {
    const n = name ?? '';
    for (const [re, file] of DEVICE_ART_RULES) {
        if (re.test(n))
            return file;
    }
    return DEVICE_ART_BY_ICON[iconName] ?? null;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        THEMES,
        THEME_ORDER,
        mediaSite,
        plainText,
        SITES,
        siteName,
        EYE_MOODS,
        EYE_MOOD_ORDER,
        resolveEyeMood,
        evalMathExpr,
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
        notchRadii,
        rulerMinute,
        deviceArt,
    };
}
