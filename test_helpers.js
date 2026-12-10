'use strict';
const assert = require('assert');
const h = require('./helpers.js');

// Math parser
assert.strictEqual(h.evalMathExpr('(1500 - 200) * 15%'), '195');
assert.strictEqual(h.evalMathExpr('(1500 - 200) × 15% ='), '195');
assert.strictEqual(h.evalMathExpr('240 / 8 + 12'), '42');
assert.strictEqual(h.evalMathExpr('1,200 + 300'), '1500');
assert.strictEqual(h.evalMathExpr('10 / 0'), null);
assert.strictEqual(h.evalMathExpr('2026'), null);
assert.strictEqual(h.evalMathExpr('2026-12-07'), null);
assert.strictEqual(h.evalMathExpr('process.exit(1)'), null);

// Clipboard classification
assert.deepStrictEqual(h.classifyClipboard('#f6b'), { kind: 'color', text: '#f6b', hex: '#ff66bb' });
assert.deepStrictEqual(h.classifyClipboard('#ff6b6b'), { kind: 'color', text: '#ff6b6b', hex: '#ff6b6b' });
assert.deepStrictEqual(h.classifyClipboard('https://www.youtube.com/watch?v=1'), {
    kind: 'url', text: 'https://www.youtube.com/watch?v=1', host: 'youtube.com',
});
assert.deepStrictEqual(h.classifyClipboard('(1500 - 200) * 15%'), {
    kind: 'math', text: '(1500 - 200) * 15%', result: '195',
});
assert.strictEqual(h.classifyClipboard('hello world').kind, 'text');

// Duration & bytes formatting
assert.strictEqual(h.formatDuration(0), '00:00');
assert.strictEqual(h.formatDuration(1500), '25:00');
assert.strictEqual(h.formatDuration(3661), '1:01:01');
assert.strictEqual(h.formatBytes(512), '512 B');
assert.strictEqual(h.formatBytes(2048), '2 KB');
assert.strictEqual(h.formatBytes(5 * 1024 * 1024), '5.0 MB');

// Linux /proc parsers
const s1 = h.parseProcStatLine('cpu  100 0 100 800 0 0 0 0');
const s2 = h.parseProcStatLine('cpu  150 0 150 900 0 0 0 0');
assert.strictEqual(h.cpuPercent(s1, s2), 50);

const mem = h.parseMemInfo('MemTotal:       16777216 kB\nMemFree:         2000000 kB\nMemAvailable:    8388608 kB\n');
assert.strictEqual(mem.usedPct, 50);
assert.strictEqual(mem.usedGb, '8.0');
assert.strictEqual(mem.totalGb, '16');

// CPU temp & NVIDIA GPU parsers
assert.strictEqual(h.parseMilliTemp('80000\n'), 80);
assert.strictEqual(h.parseMilliTemp('42850'), 43);
assert.strictEqual(h.parseMilliTemp('bad'), null);
assert.deepStrictEqual(h.parseNvidiaSmi('26, 44\n'), { util: 26, temp: 44 });
assert.deepStrictEqual(h.parseNvidiaSmi('0, [N/A]'), { util: 0, temp: null });
assert.strictEqual(h.parseNvidiaSmi(''), null);

// Spring convergence
const sp = { pos: 100, vel: 0 };
for (let i = 0; i < 120; i++)
    h.stepSpring(sp, 548, 17.5, 0.74, 1 / 60);
assert.ok(Math.abs(sp.pos - 548) < 0.5, `spring did not converge: ${sp.pos}`);

// Themes integrity
assert.ok(h.THEME_ORDER.length >= 6);
for (const id of h.THEME_ORDER) {
    const t = h.THEMES[id];
    assert.ok(t && t.fill.length === 4 && t.rim.length === 4 && t.glow.length === 4, `bad theme ${id}`);
}

// Realistic eye moods & auto-resolver
for (const id of h.EYE_MOOD_ORDER) {
    if (id !== 'auto' && id !== 'off')
        assert.ok(h.EYE_MOODS[id] && h.EYE_MOODS[id].iris.length === 3, `bad mood ${id}`);
}
assert.strictEqual(h.resolveEyeMood('off', { micActive: true }), 'off');
assert.strictEqual(h.resolveEyeMood('happy', { micActive: true }), 'happy');
assert.strictEqual(h.resolveEyeMood('auto', { micActive: true }), 'alert');
assert.strictEqual(h.resolveEyeMood('auto', { focusRunning: true }), 'focused');
assert.strictEqual(h.resolveEyeMood('auto', { cursorClose: true }), 'curious');
assert.strictEqual(h.resolveEyeMood('auto', { hour: 1 }), 'sleepy');
assert.strictEqual(h.resolveEyeMood('auto', { happyBoost: true }), 'happy');
assert.strictEqual(h.resolveEyeMood('auto', { hour: 14, ambientMood: 'playful' }), 'playful');

// Sliding tab indicator target geometry (left->right, right->left, mid-flight rapid switch)
const tabsLR = [
    { x: 0, width: 76, labelW: 42 },
    { x: 78, width: 34, labelW: 0 },
    { x: 114, width: 34, labelW: 0 },
];
assert.deepStrictEqual(h.tabIndicatorTarget(tabsLR, 2, 38), { x: 72, width: 72 });
assert.deepStrictEqual(h.tabIndicatorTarget(tabsLR, 0, 42), { x: 0, width: 76 });
const tabsMidFlight = [
    { x: 0, width: 54, labelW: 20 },
    { x: 56, width: 34, labelW: 0 },
    { x: 92, width: 58, labelW: 24 },
];
assert.deepStrictEqual(h.tabIndicatorTarget(tabsMidFlight, 1, 36), { x: 36, width: 70 });

assert.strictEqual(h.formatTokens(950), '950');
assert.strictEqual(h.formatTokens(12345), '12.3k');
assert.strictEqual(h.formatTokens(4500000), '4.5M');
assert.strictEqual(h.formatTokens(226979420), '227M');
assert.strictEqual(h.formatTokens(NaN), '0');
assert.strictEqual(h.formatSpan(40), '<1m');
assert.strictEqual(h.formatSpan(720), '12m');
assert.strictEqual(h.formatSpan(4320), '1h 12m');
assert.strictEqual(h.formatSpan(7200), '2h');
assert.strictEqual(h.formatSpan(200000), '2d');

console.log('All helper self-checks passed.');

// Prayer times & remembrance self-checks
const p = require('./prayer.js');
const cairo = p.guessLocationFromTz('Africa/Cairo');
assert.strictEqual(cairo.city, 'Cairo');
assert.strictEqual(cairo.method, 'egypt');
const times = p.computePrayerTimes(2026, 12, 7, cairo.lat, cairo.lng, 2, cairo.method);
assert.ok(times.fajr < times.sunrise && times.sunrise < times.dhuhr &&
    times.dhuhr < times.asr && times.asr < times.maghrib && times.maghrib < times.isha,
    'prayer times must be strictly ordered');
assert.ok(times.fajr >= 295 && times.fajr <= 320, `unexpected Cairo Dec Fajr: ${times.fajr}`);
assert.ok(times.dhuhr >= 695 && times.dhuhr <= 720, `unexpected Cairo Dec Dhuhr: ${times.dhuhr}`);
assert.ok(times.maghrib >= 285 + 720 && times.maghrib <= 310 + 720, `unexpected Cairo Dec Maghrib: ${times.maghrib}`);
assert.strictEqual(p.formatClock12(times.dhuhr).endsWith('AM'), true);
assert.strictEqual(p.toArabicDigits('186'), '١٨٦');
const nxt = p.getNextPrayer(10 * 3600, times);
assert.strictEqual(nxt.key, 'dhuhr');
const afterIsha = p.getNextPrayer(23 * 3600, times);
assert.strictEqual(afterIsha.key, 'fajr');
assert.strictEqual(afterIsha.tomorrow, true);
assert.ok(p.REMEMBRANCES.some(r => r.kind === 'ayah'));
assert.ok(p.REMEMBRANCES.some(r => r.kind === 'dhikr'));
assert.ok(p.REMEMBRANCES.some(r => r.kind === 'dua'));
console.log('All prayer self-checks passed.');
