import { Accelerometer } from 'expo-sensors';
import { addMotionListener, setMotionPace } from '../modules/keep-alive';

type Reading = { x: number; y: number; z: number };
const wanted = new Map<object, number>();
const pace = () => {
  const ms = wanted.size ? Math.min(...wanted.values()) : 0;
  if (!setMotionPace(ms) && ms) Accelerometer.setUpdateInterval(ms);
};

/** Listens to the accelerometer at least every `ms`. The phone has one shared pace, so the quickest listener sets it. */
export function listenToMotion(ms: number, listener: (reading: Reading) => void): () => void {
  const key = {};
  wanted.set(key, ms);
  let last = 0;
  const onReading = (reading: Reading) => {
    const now = Date.now();
    if (now - last < ms * 0.8) return;
    last = now;
    listener(reading);
  };
  const subscription = addMotionListener(onReading) ?? Accelerometer.addListener(onReading);
  pace();
  return () => { subscription.remove(); wanted.delete(key); pace(); };
}
