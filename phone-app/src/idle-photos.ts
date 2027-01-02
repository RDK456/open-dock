import { useSyncExternalStore } from 'react';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import Storage from 'expo-sqlite/kv-store';

// The pictures the resting screen shows, copied into the app's own storage so they outlive the picker's cache.
const KEY = 'opendock.idle-photos';
let photos: string[] = [];
try {
  const saved = JSON.parse(Storage.getItemSync(KEY) ?? '[]') as unknown;
  photos = Array.isArray(saved) ? saved.filter((uri): uri is string => typeof uri === 'string') : [];
} catch { /* none yet */ }
const listeners = new Set<() => void>();
const save = (next: string[]) => {
  photos = next;
  try { Storage.setItemSync(KEY, JSON.stringify(next)); } catch { /* lasts until the app closes */ }
  listeners.forEach((listener) => listener());
};
export const useIdlePhotos = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => photos);

/** Picks up to 20 pictures, in place of the ones chosen before. */
export async function pickIdlePhotos() {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: 20, quality: 0.85 });
  if (result.canceled) return;
  const old = photos;
  save(result.assets.slice(0, 20).map(({ uri }, at) => {
    try {
      const copy = new File(Paths.document, `idle-${Date.now()}-${at}.jpg`);
      new File(uri).copy(copy);
      return copy.uri;
    } catch { return uri; }
  }));
  for (const uri of old) try { if (uri.startsWith(Paths.document.uri)) new File(uri).delete(); } catch { /* already gone */ }
}
