/* Companion eyes: how they move and how they are drawn. No Shell imports, so node and gjs can both
 * check them. Times are in seconds, gaze is -1..1 with y pointing down, lids are fractions of the eye.
 *
 * Eyes hold still, then jump: a saccade's duration grows with its length. Lids close about twice as
 * fast as they open, the upper lid follows the gaze, and a big jump often brings a blink along. */

const GAZE_DEG = 25; // eye rotation at gaze 1
const NOTICE = 0.18; // cursor travel followed smoothly before the eyes jump to catch up
const REFRACTORY = 0.15; // shortest rest between two jumps
const BLINK = { close: 0.085, hold: 0.03, open: 0.21 };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mix = (a, b, t) => a + (b - a) * t;
const minJerk = u => u * u * u * (u * (6 * u - 15) + 10);

function saccadeSec(amp) {
    return 0.021 + 0.0022 * GAZE_DEG * amp;
}

// How far shut the lids are, t seconds into a blink; back to 0 once it is over.
function lidClosure(t, scale) {
    const { close, hold, open } = BLINK;
    const u = t / scale;
    if (u < close)
        return minJerk(Math.max(0, u) / close);
    if (u < close + hold)
        return 1;
    // The exponent moves the top speed early, leaving a long soft settle.
    return 1 - minJerk(Math.min(1, (u - close - hold) / open) ** 0.6);
}

function newEyes(now) {
    return {
        x: 0, y: 0, tx: 0, ty: 0,
        jump: null, landedAt: now, nextLookAt: now + 1.5,
        verge: 0, lidY: 0,
        lidL: 0, lidR: 0, lower: 0, size: 1,
        blink: null, again: false, nextBlinkAt: now + 2.5,
    };
}

// wink: 0 = both eyes, -1 = left, 1 = right.
function startBlink(s, now, scale, wink = 0) {
    if (!s.blink)
        s.blink = { at: now, wink, scale: scale * (wink ? 1.5 : 1) };
}

function closureOf(s, now, side) {
    return s.blink && s.blink.wink !== -side ? lidClosure(now - s.blink.at, s.blink.scale) : 0;
}

function pickLook(s) {
    if (Math.random() < 0.3)
        return [0, 0];
    // Mostly small shifts, now and then a long one; sideways more than up and down.
    const amp = Math.min(1.2, 0.15 - 0.4 * Math.log(1 - Math.random()));
    const a = Math.random() * 2 * Math.PI;
    return [clamp(s.x + Math.cos(a) * amp, -0.9, 0.9), clamp(s.y + Math.sin(a) * amp * 0.5, -0.45, 0.5)];
}

// Advances to `now`. look is the thing being watched ({ x, y, verge }) or null when idling.
// Returns whether anything still moves, so the caller can stop drawing between glances.
function stepEyes(s, now, dt, spec, look) {
    const toward = (key, target, rate) => {
        const gap = target - s[key];
        s[key] = Math.abs(gap) < 0.003 ? target : s[key] + gap * (1 - Math.exp(-rate * dt));
        return s[key] !== target;
    };
    let moving = false;

    if (look) {
        s.tx = look.x;
        s.ty = look.y;
        s.nextLookAt = now + 0.8;
    } else if (now >= s.nextLookAt) {
        [s.tx, s.ty] = pickLook(s);
        s.nextLookAt = now + 0.6 + Math.min(3.5, -1.3 * Math.log(1 - Math.random()));
    }

    const gap = Math.hypot(s.tx - s.x, s.ty - s.y);
    if (s.jump) {
        const u = Math.min(1, (now - s.jump.at) / s.jump.dur);
        s.x = mix(s.jump.x, s.jump.tx, minJerk(u));
        s.y = mix(s.jump.y, s.jump.ty, minJerk(u));
        moving = true;
        if (u === 1) {
            s.jump = null;
            s.landedAt = now;
        }
    } else if (gap > NOTICE) {
        moving = true;
        if (now - s.landedAt >= REFRACTORY) {
            s.jump = { at: now, dur: saccadeSec(gap), x: s.x, y: s.y, tx: s.tx, ty: s.ty };
            if (gap > 0.6 && Math.random() < 0.4)
                startBlink(s, now, spec.blinkScale);
        }
    } else {
        moving = toward('x', s.tx, 9) | toward('y', s.ty, 9);
    }

    moving |= toward('verge', look ? look.verge : 0, 6);
    moving |= toward('lidY', s.y, s.y < s.lidY ? 45 : 28); // lids rise faster than they sink
    moving |= toward('lidL', Math.max(0, spec.upperLid - spec.asymmetry / 2), 8);
    moving |= toward('lidR', spec.upperLid + spec.asymmetry / 2, 8);
    moving |= toward('lower', spec.lowerLid, 8);
    moving |= toward('size', spec.size, 8);

    if (s.blink) {
        moving = true;
        const { at, wink, scale } = s.blink;
        if (now - at >= (BLINK.close + BLINK.hold + BLINK.open) * scale) {
            s.blink = null;
            s.again = !wink && !s.again && Math.random() < 0.15;
            // Blink gaps are skewed: usually around three seconds, sometimes much longer.
            const bell = Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
            s.nextBlinkAt = now + (s.again ? 0.12 : clamp(Math.exp(1.2 + 0.5 * bell), 1, 10));
        }
    } else if (now >= s.nextBlinkAt) {
        const wink = Math.random() < spec.winkChance ? (Math.random() < 0.5 ? -1 : 1) : 0;
        startBlink(s, now, spec.blinkScale, wink);
        moving = true;
    }
    return !!moving;
}

// One solid capsule per eye, no pupil: gaze moves it, lids shorten it from above and below.
function drawEye(cr, s, now, midX, midY, side, shut) {
    const gx = clamp(s.x - side * (s.verge + 0.12 * shut), -1, 1); // eyes roll in and down behind the lid
    const gy = clamp(s.y + 0.3 * shut, -1, 1);
    const dash = s.jump ? Math.sin(Math.PI * clamp((now - s.jump.at) / s.jump.dur, 0, 1)) : 0;
    const size = s.size * (1 + side * s.x * 0.08); // the eye nearer the target looms larger
    const full = 14 * size;
    const w = 8.5 * size * (1 + 0.2 * shut + 0.18 * dash);

    const droop = clamp((side < 0 ? s.lidL : s.lidR) + s.lidY * 0.1, 0, 0.8);
    // The upper lid does most of the travelling, so the eye shuts well below its middle.
    const top = mix(full * (droop - 0.5), full * 0.14, shut);
    const bottom = Math.max(top + 2.2, mix(full * (0.5 - s.lower), full * 0.14 + 2.2, shut) - 0.8 * dash);
    const x = midX + side * 7.5 + gx * 4 - w / 2;
    const y = midY + gy * 2.5 + top;
    const h = bottom - top;
    const r = Math.min(w, h) / 2 * 0.92;
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
    cr.setSourceRGBA(1, 1, 1, 1);
    cr.fill();
}

function drawEyes(cr, s, now, w, h) {
    for (const side of [-1, 1])
        drawEye(cr, s, now, w / 2, h / 2, side, closureOf(s, now, side));
}

if (typeof module !== 'undefined')
    module.exports = { newEyes, startBlink, stepEyes, lidClosure, saccadeSec, closureOf };
