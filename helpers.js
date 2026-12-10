'use strict';
// Pure helpers shared by extension.js (GJS) and test_helpers.js (Node/GJS).

// Themes rendered directly on the GPU by PillEffect (no violet/lavender).
// fill: [r, g, b, a], rim: [r, g, b, a], glow: [r, g, b, a], rimWidth: px
var THEMES = {
    glass: {
        id: 'glass',
        label: 'Glass',
        swatch: '#1c2028',
        accent: '#38bdf8',
        fill: [0.055, 0.062, 0.082, 0.88],
        rim: [1.0, 1.0, 1.0, 0.22],
        glow: [0.85, 0.92, 1.0, 0.11],
        rimWidth: 1.0,
    },
    midnight: {
        id: 'midnight',
        label: 'Midnight',
        swatch: '#000000',
        accent: '#ffffff',
        fill: [0.0, 0.0, 0.0, 0.98],
        rim: [1.0, 1.0, 1.0, 0.14],
        glow: [1.0, 1.0, 1.0, 0.03],
        rimWidth: 1.0,
    },
    outline: {
        id: 'outline',
        label: 'Outline',
        swatch: '#111318',
        accent: '#e2e8f0',
        fill: [0.04, 0.045, 0.06, 0.90],
        rim: [1.0, 1.0, 1.0, 0.72],
        glow: [1.0, 1.0, 1.0, 0.06],
        rimWidth: 1.45,
    },
    forest: {
        id: 'forest',
        label: 'Forest',
        swatch: '#0b221a',
        accent: '#34d399',
        fill: [0.035, 0.105, 0.082, 0.92],
        rim: [0.25, 0.85, 0.62, 0.42],
        glow: [0.20, 0.82, 0.58, 0.12],
        rimWidth: 1.15,
    },
    ocean: {
        id: 'ocean',
        label: 'Ocean',
        swatch: '#091b2c',
        accent: '#38bdf8',
        fill: [0.032, 0.085, 0.145, 0.91],
        rim: [0.28, 0.76, 0.98, 0.42],
        glow: [0.22, 0.72, 0.98, 0.14],
        rimWidth: 1.15,
    },
    ember: {
        id: 'ember',
        label: 'Ember',
        swatch: '#22100a',
        accent: '#f59e0b',
        fill: [0.11, 0.048, 0.032, 0.92],
        rim: [0.96, 0.62, 0.16, 0.45],
        glow: [0.98, 0.52, 0.14, 0.13],
        rimWidth: 1.15,
    },
    retro: {
        id: 'retro',
        label: 'Retro',
        swatch: '#041208',
        accent: '#22c55e',
        fill: [0.015, 0.035, 0.02, 0.96],
        rim: [0.18, 0.88, 0.42, 0.75],
        glow: [0.14, 0.82, 0.36, 0.09],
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

// Realistic companion eye moods: lid curves, slant, pupil dilation, iris tint, and blink tempo.
var EYE_MOODS = {
    calm: {
        label: 'Calm',
        upperLid: 0.08,
        lowerLid: 0.04,
        slant: 0.0,
        pupilScale: 1.0,
        asymmetry: 0.0,
        winkChance: 0.0,
        blinkScale: 1.0,
        iris: [0.22, 0.52, 0.72],
    },
    happy: {
        label: 'Happy',
        upperLid: 0.04,
        lowerLid: 0.44,
        slant: -0.06,
        pupilScale: 1.15,
        asymmetry: 0.0,
        winkChance: 0.15,
        blinkScale: 0.9,
        iris: [0.18, 0.72, 0.56],
    },
    focused: {
        label: 'Focus',
        upperLid: 0.24,
        lowerLid: 0.14,
        slant: 0.28,
        pupilScale: 0.92,
        asymmetry: 0.0,
        winkChance: 0.0,
        blinkScale: 0.85,
        iris: [0.16, 0.68, 0.84],
    },
    curious: {
        label: 'Curious',
        upperLid: 0.0,
        lowerLid: 0.0,
        slant: -0.10,
        pupilScale: 1.22,
        asymmetry: 0.18,
        winkChance: 0.0,
        blinkScale: 0.85,
        iris: [0.24, 0.74, 0.92],
    },
    playful: {
        label: 'Playful',
        upperLid: 0.10,
        lowerLid: 0.28,
        slant: -0.05,
        pupilScale: 1.12,
        asymmetry: 0.10,
        winkChance: 0.45,
        blinkScale: 0.9,
        iris: [0.26, 0.76, 0.58],
    },
    sleepy: {
        label: 'Sleepy',
        upperLid: 0.54,
        lowerLid: 0.12,
        slant: -0.22,
        pupilScale: 0.80,
        asymmetry: 0.0,
        winkChance: 0.0,
        blinkScale: 2.3,
        iris: [0.34, 0.48, 0.62],
    },
    alert: {
        label: 'Alert',
        upperLid: 0.0,
        lowerLid: 0.0,
        slant: 0.16,
        pupilScale: 0.84,
        asymmetry: 0.0,
        winkChance: 0.0,
        blinkScale: 0.75,
        iris: [0.95, 0.60, 0.14],
    },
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

// Compute final sliding-pill indicator geometry after every other tab label collapses to 0.
function tabIndicatorTarget(tabs, targetIdx, targetLabelW) {
    let shift = 0;
    for (let i = 0; i < targetIdx; i++)
        shift += tabs[i].labelW;
    const t = tabs[targetIdx];
    return {
        x: t.x - shift,
        width: t.width + (targetLabelW - t.labelW),
    };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        THEMES,
        THEME_ORDER,
        EYE_MOODS,
        EYE_MOOD_ORDER,
        resolveEyeMood,
        tabIndicatorTarget,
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
    };
}
