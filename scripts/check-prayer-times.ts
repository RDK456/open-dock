// Run: node scripts/check-prayer-times.ts
// Prayer times land where the sun says, on the phone's local clock.
import assert from 'node:assert/strict';
process.env.TZ = 'UTC';
const { prayerTimes } = await import('../phone-app/src/prayer-times.ts');

const minutes = (at: Date) => at.getUTCHours() * 60 + at.getUTCMinutes();
const near = (at: Date, hh: number, mm: number, slack = 4) => assert.ok(Math.abs(minutes(at) - (hh * 60 + mm)) <= slack, `${at.toISOString()} not near ${hh}:${mm}`);

// Greenwich at the March equinox: sunrise ~06:04, noon ~12:07, sunset ~18:12 UTC.
const [fajr, sunrise, dhuhr, asr, maghrib, isha] = prayerTimes(new Date(2024, 2, 20), 51.48, 0);
near(sunrise, 6, 4); near(dhuhr, 12, 7); near(maghrib, 18, 12);
for (const [a, b] of [[fajr, sunrise], [sunrise, dhuhr], [dhuhr, asr], [asr, maghrib], [maghrib, isha]]) assert.ok(a < b);
// Longitude moves solar noon: 15° east is an hour earlier on the same clock.
near(prayerTimes(new Date(2024, 2, 20), 0, 15)[2], 11, 7);
// Hanafi Asr is later; Umm al-Qura Isha is 90 minutes after Maghrib.
assert.ok(prayerTimes(new Date(2024, 2, 20), 51.48, 0, 'mwl', true)[3] > asr);
const makkah = prayerTimes(new Date(2024, 2, 20), 21.42, 39.83, 'makkah');
assert.equal(makkah[5].getTime() - makkah[4].getTime(), 90 * 60_000);
// Far north in summer the sky never gets dark enough for Isha.
assert.ok(Number.isNaN(prayerTimes(new Date(2024, 5, 21), 69.65, 18.96)[5].getTime()));
console.log('prayer times ok');
