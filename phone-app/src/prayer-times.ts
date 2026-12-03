// Daily Islamic prayer times, worked out on the phone from the sun's position (the PrayTimes.org method, one pass).
// Pure, so scripts/check-prayer-times.ts can test it under Node.

export const PRAYER_METHODS: Record<string, { name: string; fajr: number; isha: number | { minutes: number } }> = {
  mwl: { name: 'Muslim World League', fajr: 18, isha: 17 },
  isna: { name: 'ISNA', fajr: 15, isha: 15 },
  egypt: { name: 'Egyptian Authority', fajr: 19.5, isha: 17.5 },
  makkah: { name: 'Umm al-Qura', fajr: 18.5, isha: { minutes: 90 } },
  karachi: { name: 'Karachi', fajr: 18, isha: 18 },
};
export const PRAYERS = ['Fajr', 'Sunrise', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'] as const;

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const fix = (a: number, b: number) => ((a % b) + b) % b;

function sun(jd: number) {
  const d = jd - 2451545.0;
  const g = fix(357.529 + 0.98560028 * d, 360);
  const q = fix(280.459 + 0.98564736 * d, 360);
  const l = fix(q + 1.915 * Math.sin(rad(g)) + 0.02 * Math.sin(rad(2 * g)), 360);
  const e = 23.439 - 0.00000036 * d;
  const ra = fix(deg(Math.atan2(Math.cos(rad(e)) * Math.sin(rad(l)), Math.cos(rad(l)))) / 15, 24);
  return { decl: deg(Math.asin(Math.sin(rad(e)) * Math.sin(rad(l)))), eqt: q / 15 - ra };
}

/**
 * The six times for `date` (its local calendar day) at a place, as Dates; NaN-dated where the sun never reaches the
 * angle (far north in summer). `hanafi` uses the later Asr (shadow twice the length).
 */
export function prayerTimes(date: Date, lat: number, lon: number, method = 'mwl', hanafi = false): Date[] {
  const m = PRAYER_METHODS[method] ?? PRAYER_METHODS.mwl;
  const y = date.getFullYear(), mo = date.getMonth() + 1, day = date.getDate();
  const a = Math.floor((14 - mo) / 12), yy = y + 4800 - a, mm = mo + 12 * a - 3;
  const jd = day + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045 - 0.5 - lon / (15 * 24);
  const noon = (t: number) => fix(12 - sun(jd + t).eqt, 24);
  const angleTime = (angle: number, t: number, before: boolean) => {
    const { decl } = sun(jd + t);
    const cos = (-Math.sin(rad(angle)) - Math.sin(rad(decl)) * Math.sin(rad(lat))) / (Math.cos(rad(decl)) * Math.cos(rad(lat)));
    const span = deg(Math.acos(cos)) / 15;
    return noon(t) + (before ? -span : span);
  };
  const asrAngle = (t: number) => { const { decl } = sun(jd + t); return -deg(Math.atan(1 / ((hanafi ? 2 : 1) + Math.tan(rad(Math.abs(lat - decl)))))); };
  const maghrib = angleTime(0.833, 18 / 24, false);
  const hours = [
    angleTime(m.fajr, 5 / 24, true),
    angleTime(0.833, 6 / 24, true),
    noon(12 / 24),
    angleTime(asrAngle(13 / 24), 13 / 24, false),
    maghrib,
    typeof m.isha === 'number' ? angleTime(m.isha, 18 / 24, false) : maghrib + m.isha.minutes / 60,
  ];
  const midnight = new Date(y, mo - 1, day).getTime();
  const zone = -new Date(y, mo - 1, day, 12).getTimezoneOffset() / 60;
  // Local solar hours to this day's clock: the time zone, less the place's longitude.
  return hours.map((h) => new Date(Number.isFinite(h) ? midnight + (h + zone - lon / 15) * 3_600_000 : NaN));
}
