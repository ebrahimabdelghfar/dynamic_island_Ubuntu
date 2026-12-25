'use strict';
const assert = require('assert');
const h = require('./helpers.js');

// Notification text
assert.strictEqual(h.plainText('<b>It&#39;s</b> 1 &amp; &lt;really&gt; &quot;ok&quot; &#x1F44D;'), 'It\'s 1 & <really> "ok" 👍');
assert.strictEqual(h.plainText('&amp;lt; &#99999999;'), '&lt; &#99999999;');
assert.strictEqual(h.plainText(null), '');

// Web notification senders
for (const [line, name] of [
    ['mail.google.com', 'Gmail'], ['www.instagram.com', 'Instagram'], ['https://web.whatsapp.com/', 'WhatsApp'],
    ['app.slack.com', 'Slack'], ['music.youtube.com', 'YouTube Music'], ['x.com', 'X'], ['netflix.com:443', 'netflix.com'],
    ['slack.com.example.net', 'slack.com.example.net'], ['notslack.com', 'notslack.com'],
])
    assert.strictEqual(h.siteName(line), name);
for (const name of Object.values(h.SITES)) {
    const file = `${name.toLowerCase().replace(/\W/g, '')}.svg`;
    assert.ok(require('fs').existsSync(`${__dirname}/icons/sites/${file}`), `no logo for ${name}`);
}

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

// Notch geometry and focus ruler
assert.deepStrictEqual(h.notchRadii(36, 36, 110, [6, 18], [14, 30]), { shoulder: 6, bottom: 14 });
assert.deepStrictEqual(h.notchRadii(300, 36, 110, [6, 18], [14, 30]), { shoulder: 18, bottom: 30 });
assert.ok(h.notchRadii(10, 36, 110, [6, 18], [14, 30]).bottom <= 4);
assert.strictEqual(h.rulerMinute(12, 512, 12, 60), 1);
assert.strictEqual(h.rulerMinute(256, 512, 12, 60), 30);
assert.strictEqual(h.rulerMinute(9999, 512, 12, 60), 60);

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
    assert.ok(t && t.fill.length === 4 && t.rim.length === 4 && t.tint.length === 3, `bad theme ${id}`);
    assert.strictEqual(t.fill[3] < 1, !!t.glass, `${id}: only glass, which blurs its backdrop, may be translucent`);
}

// Eye moods & auto-resolver
for (const id of h.EYE_MOOD_ORDER) {
    if (id !== 'auto' && id !== 'off')
        assert.ok(h.EYE_MOODS[id] && h.EYE_MOODS[id].size > 0, `bad mood ${id}`);
}
assert.strictEqual(h.resolveEyeMood('off', { micActive: true }), 'off');
assert.strictEqual(h.resolveEyeMood('happy', { micActive: true }), 'happy');
assert.strictEqual(h.resolveEyeMood('auto', { micActive: true }), 'alert');
assert.strictEqual(h.resolveEyeMood('auto', { focusRunning: true }), 'focused');
assert.strictEqual(h.resolveEyeMood('auto', { cursorClose: true }), 'curious');
assert.strictEqual(h.resolveEyeMood('auto', { hour: 1 }), 'sleepy');
assert.strictEqual(h.resolveEyeMood('auto', { happyBoost: true }), 'happy');
assert.strictEqual(h.resolveEyeMood('auto', { hour: 14, ambientMood: 'playful' }), 'playful');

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


// Which site is playing inside a browser
const site = o => h.mediaSite(o)?.id ?? null;
assert.strictEqual(site({ title: 'CIGARA', artist: 'Dr Alfons', windowTitles: ['Inbox', 'CIGARA • Dr Alfons - Google Chrome'] }), 'spotify');
assert.strictEqual(site({ title: 'Lo-fi', artist: 'Ann', windowTitles: ['(3) Lo-fi - YouTube - Google Chrome'] }), 'youtube');
assert.strictEqual(site({ title: 'Lo-fi', artist: 'Ann', windowTitles: ['Lo-fi | YouTube Music — Mozilla Firefox'] }), 'youtubemusic');
assert.strictEqual(site({ title: 'Instagram tips', artist: 'Ann', windowTitles: ['Instagram tips - YouTube'] }), 'youtube');
assert.strictEqual(site({ title: '(2) Instagram' }), 'instagram');
assert.strictEqual(site({ title: 'Ann on Instagram: "hi"' }), 'instagram');
assert.strictEqual(site({ title: 'A', artist: 'B', url: 'https://music.youtube.com/watch' }), 'youtubemusic');
assert.strictEqual(site({ title: 'Lo-fi', artist: 'Ann', windowTitles: ['Spotify - Google Chrome'] }), null);
for (const id of ['spotify', 'instagram', 'youtube', 'youtubemusic', 'soundcloud', 'applemusic', 'netflix', 'twitch', 'facebook', 'tiktok', 'deezer', 'tidal', 'vimeo', 'x'])
    assert.ok(require('fs').existsSync(`${__dirname}/icons/sites/${id}.svg`), `no logo for ${id}`);

// Companion eyes: measured motion, not drift
const e = require('./eyes.js');
assert.ok(e.saccadeSec(1) > e.saccadeSec(0.2) && e.saccadeSec(1) < 0.1);
assert.strictEqual(e.lidClosure(0, 1), 0);
assert.strictEqual(e.lidClosure(0.1, 1), 1);
assert.ok(e.lidClosure(1, 1) < 1e-9);
{
    const spec = h.EYE_MOODS.calm;
    const run = (look, sec) => {
        const s = e.newEyes(0);
        Object.assign(s, { nextBlinkAt: 99, lidL: spec.upperLid, lidR: spec.upperLid });
        s.landedAt = -1;
        let still = 0, frames = 0;
        for (let t = 0; t < sec; t += 1 / 60, frames++)
            still += !e.stepEyes(s, t, 1 / 60, spec, look);
        return { s, still, frames };
    };
    const jump = run({ x: 1, y: 0, verge: 0 }, 0.4).s;
    assert.ok(Math.abs(jump.x - 1) < 1e-6, 'eyes land on what they look at');
    const rest = run({ x: 0, y: 0, verge: 0 }, 1);
    assert.strictEqual(rest.still, rest.frames, 'resting eyes ask for no frames');
    const s = e.newEyes(0);
    e.startBlink(s, 0, 1, -1);
    assert.ok(e.closureOf(s, 0.1, -1) > 0 && e.closureOf(s, 0.1, 1) === 0, 'a wink shuts one eye');
}

// Bluetooth device art
for (const [name, icon, want] of [
    ['AirPods Pro', 'audio-headphones', 'earbuds.svg'],
    ['Ebrahim\u2019s AirPods Max', 'audio-headphones', 'headphones.png'],
    ['Galaxy Buds2 Pro (A1B2)', 'audio-headset', 'earbuds.svg'],
    ['HUAWEI FreeBuds Pro 2', 'audio-headphones', 'earbuds.svg'],
    ['Redmi Buds 4 Pro', 'audio-headphones', 'earbuds.svg'],
    ['WH-1000XM5', 'audio-headphones', 'headphones.png'],
    ['WF-1000XM5', 'audio-headphones', 'earbuds.svg'],
    ['Galaxy Watch6 (4F2C)', null, 'watch.png'],
    ['HUAWEI WATCH GT 4', null, 'watch.png'],
    ['Xiaomi Smart Band 8', null, 'watch.png'],
    ['Galaxy S24 Ultra', 'phone', 'phone.png'],
    ['Redmi Note 13', 'phone', 'phone.png'],
    ['iPhone', 'phone', 'phone.png'],
    ['MX Master 3S', 'input-mouse', 'mouse.png'],
    ['MX Keys', 'input-keyboard', 'keyboard.png'],
    ['DualSense Wireless Controller', 'input-gaming', 'gamepad.png'],
    ['JBL Flip 6', 'audio-speakers', 'speaker.png'],
    ['Unknown thing', 'audio-headset', 'headphones.png'],
    ['Unknown thing', 'computer', null],
])
    assert.strictEqual(h.deviceArt(name, icon), want, name);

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
assert.strictEqual(nxt.totalSec, (times.dhuhr - times.fajr) * 60);
for (let sec = 0; sec < 86400; sec += 60) {
    const n = p.getNextPrayer(sec, times);
    assert.ok(n.remainingSec > 0 && n.remainingSec <= n.totalSec, `countdown fraction out of range at ${sec}s`);
}
assert.strictEqual(afterIsha.key, 'fajr');
assert.strictEqual(afterIsha.tomorrow, true);
assert.ok(p.REMEMBRANCES.some(r => r.kind === 'ayah'));
assert.ok(p.REMEMBRANCES.some(r => r.kind === 'dhikr'));
assert.ok(p.REMEMBRANCES.some(r => r.kind === 'dua'));
console.log('All prayer self-checks passed.');
