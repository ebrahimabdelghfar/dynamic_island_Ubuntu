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

console.log('All helper self-checks passed.');
