import { Accelerometer } from 'expo-sensors';

type Reading = { x: number; y: number; z: number };
const wanted = new Map<object, number>();
const pace = () => { if (wanted.size) Accelerometer.setUpdateInterval(Math.min(...wanted.values())); };

/** Listens to the accelerometer at least every `ms`. The phone has one shared pace, so the quickest listener sets it. */
export function listenToMotion(ms: number, listener: (reading: Reading) => void): () => void {
  const key = {};
  wanted.set(key, ms);
  pace();
  let last = 0;
  const subscription = Accelerometer.addListener((reading) => {
    const now = Date.now();
    if (now - last < ms * 0.8) return;
    last = now;
    listener(reading);
  });
  return () => { subscription.remove(); wanted.delete(key); pace(); };
}
