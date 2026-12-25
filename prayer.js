'use strict';
// Offline astronomical prayer-time calculator + curated Qur'an verses (KFGQPC Hafs),
// authentic Adhkar, and Du'as. Compatible with both GJS (Me.imports.prayer) and Node.

var PRAYER_METHODS = {
    egypt: { name: 'Egyptian General Authority of Survey', fajr: 19.5, isha: 17.5, ishaMin: 0 },
    makkah: { name: 'Umm al-Qura', fajr: 18.5, isha: 0, ishaMin: 90 },
    mwl: { name: 'Muslim World League', fajr: 18.0, isha: 17.0, ishaMin: 0 },
    isna: { name: 'ISNA', fajr: 15.0, isha: 15.0, ishaMin: 0 },
    karachi: { name: 'Univ. of Islamic Sciences, Karachi', fajr: 18.0, isha: 18.0, ishaMin: 0 },
};

var PRAYER_LIST = [
    { key: 'fajr', nameAr: 'الفجر', nameEn: 'Fajr', isPrayer: true },
    { key: 'sunrise', nameAr: 'الشروق', nameEn: 'Sunrise', isPrayer: false },
    { key: 'dhuhr', nameAr: 'الظهر', nameEn: 'Dhuhr', isPrayer: true },
    { key: 'asr', nameAr: 'العصر', nameEn: 'Asr', isPrayer: true },
    { key: 'maghrib', nameAr: 'المغرب', nameEn: 'Maghrib', isPrayer: true },
    { key: 'isha', nameAr: 'العشاء', nameEn: 'Isha', isPrayer: true },
];

var TZ_CITIES = {
    'Africa/Cairo': { city: 'Cairo', lat: 30.0444, lng: 31.2357, method: 'egypt' },
    'Asia/Riyadh': { city: 'Riyadh', lat: 24.7136, lng: 46.6753, method: 'makkah' },
    'Asia/Dubai': { city: 'Dubai', lat: 25.2048, lng: 55.2708, method: 'makkah' },
    'Asia/Qatar': { city: 'Doha', lat: 25.2854, lng: 51.5310, method: 'makkah' },
    'Asia/Kuwait': { city: 'Kuwait', lat: 29.3759, lng: 47.9774, method: 'makkah' },
    'Asia/Amman': { city: 'Amman', lat: 31.9454, lng: 35.9284, method: 'egypt' },
    'Asia/Beirut': { city: 'Beirut', lat: 33.8938, lng: 35.5018, method: 'egypt' },
    'Africa/Casablanca': { city: 'Casablanca', lat: 33.5731, lng: -7.5898, method: 'mwl' },
    'Africa/Tunis': { city: 'Tunis', lat: 36.8065, lng: 10.1815, method: 'mwl' },
    'Africa/Algiers': { city: 'Algiers', lat: 36.7538, lng: 3.0588, method: 'mwl' },
    'Europe/Istanbul': { city: 'Istanbul', lat: 41.0082, lng: 28.9784, method: 'mwl' },
    'Europe/London': { city: 'London', lat: 51.5072, lng: -0.1276, method: 'mwl' },
    'America/New_York': { city: 'New York', lat: 40.7128, lng: -74.0060, method: 'isna' },
    'Asia/Karachi': { city: 'Karachi', lat: 24.8607, lng: 67.0011, method: 'karachi' },
    'Asia/Jakarta': { city: 'Jakarta', lat: -6.2088, lng: 106.8456, method: 'mwl' },
    'Asia/Kuala_Lumpur': { city: 'Kuala Lumpur', lat: 3.1390, lng: 101.6869, method: 'mwl' },
};

function guessLocationFromTz(tz) {
    const clean = (tz || '').trim();
    return TZ_CITIES[clean] || TZ_CITIES['Africa/Cairo'];
}

// Curated authentic Qur'an verses (Uthmanic diacritics for KFGQPC Hafs V3), Adhkar, and Du'as.
var REMEMBRANCES = [
    {
        kind: 'ayah',
        badge: 'آية',
        text: 'وَإِذَا سَأَلَكَ عِبَادِي عَنِّي فَإِنِّي قَرِيبٌ ۖ أُجِيبُ دَعْوَةَ الدَّاعِ إِذَا دَعَانِ',
        ref: 'البقرة ١٨٦',
    },
    {
        kind: 'dhikr',
        badge: 'ذكر',
        text: 'سُبْحَانَ اللَّهِ وَبِحَمْدِهِ ، سُبْحَانَ اللَّهِ الْعَظِيمِ',
        ref: 'متفق عليه',
    },
    {
        kind: 'ayah',
        badge: 'آية',
        text: 'أَلَا بِذِكْرِ اللَّهِ تَطْمَئِنُّ الْقُلُوبُ',
        ref: 'الرعد ٢٨',
    },
    {
        kind: 'dua',
        badge: 'دعاء',
        text: 'رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَفِي الْآخِرَةِ حَسَنَةً وَقِنَا عَذَابَ النَّارِ',
        ref: 'البقرة ٢٠١',
    },
    {
        kind: 'ayah',
        badge: 'آية',
        text: 'فَإِنَّ مَعَ الْعُسْرِ يُسْرًا ۝ إِنَّ مَعَ الْعُسْرِ يُسْرًا',
        ref: 'الشرح ٥-٦',
    },
    {
        kind: 'dhikr',
        badge: 'ذكر',
        text: 'لَا حَوْلَ وَلَا قُوَّةَ إِلَّا بِاللَّهِ الْعَلِيِّ الْعَظِيمِ',
        ref: 'كنز من كنوز الجنة',
    },
    {
        kind: 'ayah',
        badge: 'آية',
        text: 'وَمَن يَتَوَكَّلْ عَلَى اللَّهِ فَهُوَ حَسْبُهُ',
        ref: 'الطلاق ٣',
    },
    {
        kind: 'dua',
        badge: 'دعاء',
        text: 'اللَّهُمَّ إِنِّي أَسْأَلُكَ عِلْمًا نَافِعًا، وَرِزْقًا طَيِّبًا، وَعَمَلًا مُتَقَبَّلًا',
        ref: 'سنن ابن ماجه',
    },
    {
        kind: 'dhikr',
        badge: 'ذكر',
        text: 'أَسْتَغْفِرُ اللَّهَ الْعَظِيمَ الَّذِي لَا إِلَهَ إِلَّا هُوَ الْحَيُّ الْقَيُّومُ وَأَتُوبُ إِلَيْهِ',
        ref: 'أذكار الاستغفار',
    },
    {
        kind: 'ayah',
        badge: 'آية',
        text: 'لَا يُكَلِّفُ اللَّهُ نَفْسًا إِلَّا وُسْعَهَا',
        ref: 'البقرة ٢٨٦',
    },
    {
        kind: 'dhikr',
        badge: 'ذكر',
        text: 'اللَّهُمَّ صَلِّ وَسَلِّمْ وَبَارِكْ عَلَى نَبِيِّنَا مُحَمَّدٍ',
        ref: 'الصلاة على النبي ﷺ',
    },
    {
        kind: 'dua',
        badge: 'دعاء',
        text: 'يَا مُقَلِّبَ الْقُلُوبِ ثَبِّتْ قَلْبِي عَلَى دِينِكَ',
        ref: 'سنن الترمذي',
    },
    {
        kind: 'ayah',
        badge: 'آية',
        text: 'وَقُل رَّبِّ زِدْنِي عِلْمًا',
        ref: 'طه ١١٤',
    },
    {
        kind: 'dhikr',
        badge: 'ذكر',
        text: 'لَا إِلَهَ إِلَّا أَنْتَ سُبْحَانَكَ إِنِّي كُنْتُ مِنَ الظَّالِمِينَ',
        ref: 'الأنبياء ٨٧',
    },
    {
        kind: 'dua',
        badge: 'دعاء',
        text: 'اللَّهُمَّ أَعِنِّي عَلَى ذِكْرِكَ وَشُكْرِكَ وَحُسْنِ عِبَادَتِكَ',
        ref: 'سنن أبي داود',
    },
    {
        kind: 'ayah',
        badge: 'آية',
        text: 'إِنَّ اللَّهَ مَعَ الصَّابِرِينَ',
        ref: 'البقرة ١٥٣',
    },
];

var RAD = Math.PI / 180;
var DEG = 180 / Math.PI;
function dsin(d) { return Math.sin(d * RAD); }
function dcos(d) { return Math.cos(d * RAD); }
function dtan(d) { return Math.tan(d * RAD); }
function darcsin(x) { return Math.asin(x) * DEG; }
function darccos(x) { return Math.acos(Math.max(-1, Math.min(1, x))) * DEG; }
function darctan2(y, x) { return Math.atan2(y, x) * DEG; }
function darccot(x) { return Math.atan(1 / x) * DEG; }
function fixAngle(a) { return ((a % 360) + 360) % 360; }
function fixHour(h) { return ((h % 24) + 24) % 24; }

function julianDate(year, month, day) {
    let y = year, m = month;
    if (m <= 2) { y -= 1; m += 12; }
    const A = Math.floor(y / 100);
    const B = 2 - A + Math.floor(A / 4);
    return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + B - 1524.5;
}

function sunPosition(jd) {
    const D = jd - 2451545.0;
    const g = fixAngle(357.529 + 0.98560028 * D);
    const q = fixAngle(280.459 + 0.98564736 * D);
    const L = fixAngle(q + 1.915 * dsin(g) + 0.020 * dsin(2 * g));
    const e = 23.439 - 0.00000036 * D;
    const RA = darctan2(dcos(e) * dsin(L), dcos(L)) / 15;
    const decl = darcsin(dsin(e) * dsin(L));
    const eqT = q / 15 - fixHour(RA);
    return { decl, eqT };
}

function sunAngleTime(jd, lat, angle, dayPortion, ccw) {
    const { decl } = sunPosition(jd + dayPortion);
    const noon = midDay(jd, dayPortion);
    const num = -dsin(angle) - dsin(decl) * dsin(lat);
    const den = dcos(decl) * dcos(lat);
    const t = (1 / 15) * darccos(num / den);
    return noon + (ccw ? -t : t);
}

function midDay(jd, dayPortion) {
    const { eqT } = sunPosition(jd + dayPortion);
    return fixHour(12 - eqT);
}

function asrTime(jd, lat, factor, dayPortion) {
    const { decl } = sunPosition(jd + dayPortion);
    const angle = -darccot(factor + dtan(Math.abs(lat - decl)));
    return sunAngleTime(jd, lat, angle, dayPortion, false);
}

// Returns prayer times in local minutes since midnight: { fajr, sunrise, dhuhr, asr, maghrib, isha }
function computePrayerTimes(year, month, day, lat, lng, tzHours, methodId) {
    const m = PRAYER_METHODS[methodId] || PRAYER_METHODS.egypt;
    const jd = julianDate(year, month, day) - lng / (15 * 24);
    const shift = tzHours - lng / 15;

    let tFajr = 5 / 24, tSun = 6 / 24, tDhuhr = 12 / 24, tAsr = 13 / 24, tMaghrib = 18 / 24, tIsha = 18 / 24;
    // Two refinement passes converge to sub-second accuracy.
    for (let i = 0; i < 2; i++) {
        tFajr = sunAngleTime(jd, lat, m.fajr, tFajr, true) / 24;
        tSun = sunAngleTime(jd, lat, 0.833, tSun, true) / 24;
        tDhuhr = midDay(jd, tDhuhr) / 24;
        tAsr = asrTime(jd, lat, 1, tAsr) / 24; // Shafi'i / standard shadow factor = 1
        tMaghrib = sunAngleTime(jd, lat, 0.833, tMaghrib, false) / 24;
        if (m.ishaMin > 0)
            tIsha = tMaghrib + m.ishaMin / (24 * 60);
        else
            tIsha = sunAngleTime(jd, lat, m.isha, tIsha, false) / 24;
    }

    const toMin = dayFrac => Math.round(fixHour(dayFrac * 24 + shift) * 60);
    return {
        fajr: toMin(tFajr),
        sunrise: toMin(tSun),
        dhuhr: toMin(tDhuhr),
        asr: toMin(tAsr),
        maghrib: toMin(tMaghrib),
        isha: toMin(tIsha),
    };
}

function formatClock12(totalMin) {
    const m = ((Math.round(totalMin) % 1440) + 1440) % 1440;
    const h24 = Math.floor(m / 60);
    const mm = m % 60;
    const ap = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 || 12;
    return `${h12}:${String(mm).padStart(2, '0')} ${ap}`;
}

function formatCountdownHms(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function toArabicDigits(str) {
    const map = '٠١٢٣٤٥٦٧٨٩';
    return String(str).replace(/\d/g, d => map[Number(d)]);
}

// Returns next obligatory prayer (skips Sunrise for Adhan/next-prayer highlight) given local seconds since midnight.
function getNextPrayer(nowSec, times) {
    const obligatory = PRAYER_LIST.filter(p => p.isPrayer);
    // Yesterday's Isha is approximated by today's; it only sizes the countdown's total.
    let prevSec = times.isha * 60 - 24 * 3600;
    for (const p of obligatory) {
        const targetSec = times[p.key] * 60;
        if (targetSec > nowSec) {
            return {
                key: p.key,
                nameAr: p.nameAr,
                nameEn: p.nameEn,
                timeMin: times[p.key],
                remainingSec: targetSec - nowSec,
                totalSec: targetSec - prevSec,
                tomorrow: false,
            };
        }
        prevSec = targetSec;
    }
    const fajr = obligatory[0];
    return {
        key: fajr.key,
        nameAr: fajr.nameAr,
        nameEn: fajr.nameEn,
        timeMin: times.fajr,
        remainingSec: (24 * 3600 - nowSec) + times.fajr * 60,
        totalSec: 24 * 3600 + times.fajr * 60 - prevSec,
        tomorrow: true,
    };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        PRAYER_METHODS,
        PRAYER_LIST,
        REMEMBRANCES,
        guessLocationFromTz,
        computePrayerTimes,
        formatClock12,
        formatCountdownHms,
        toArabicDigits,
        getNextPrayer,
    };
}
