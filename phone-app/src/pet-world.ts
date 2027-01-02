import Storage from 'expo-sqlite/kv-store';

// What the pet is told about the world beyond its own screen: music playing on the PC, a game in front on the PC,
// and (soon) the phone's own sensors. Any part of the app calls setPetWorld; the widget layer forwards the whole
// picture to the page (OpenDockPet.setWorld in pc-companion/src/pet/pet.js).
export type PetWorld = {
  music?: boolean; game?: string | null;
  // The phone's own senses (pet-sensors.ts): battery 0 to 1, charging, tilt to the right 0 to +-1, the time of the last shake,
  // face down, room light in lux, and how the phone is held.
  /** The growing pet's life: touches on its egg, meals, and when it last ate. */
  life?: { warm: number; meals: number; fedAt: number };
  battery?: number; charging?: boolean; tiltX?: number; shakeAt?: number; facedown?: boolean; lux?: number; orientation?: 'portrait' | 'landscape';
};
const LIFE_KEY = 'opendock.pet-life';
const savedLife = () => { try { return JSON.parse(Storage.getItemSync(LIFE_KEY) ?? 'null') as PetWorld['life'] ?? { warm: 0, meals: 0, fedAt: 0 }; } catch { return { warm: 0, meals: 0, fedAt: 0 }; } };
let world: PetWorld = { life: savedLife() };
/** The page tells the app each time the pet's life changes; the page checks what it gets back. */
export function savePetLife(life: NonNullable<PetWorld['life']>) {
  setPetWorld({ life });
  Storage.setItem(LIFE_KEY, JSON.stringify(life)).catch(() => undefined);
}
const listeners = new Set<(world: PetWorld) => void>();
export const getPetWorld = () => world;
export function setPetWorld(patch: PetWorld) {
  const next = { ...world, ...patch };
  if (patch.battery === undefined && 'battery' in patch) delete next.battery;
  if (JSON.stringify(next) === JSON.stringify(world)) return;
  world = next;
  listeners.forEach((listener) => listener(world));
}
export const subscribePetWorld = (listener: (world: PetWorld) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
