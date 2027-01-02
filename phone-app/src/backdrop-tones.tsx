import { useEffect, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { WebView } from 'react-native-webview';
import { File } from 'expo-file-system';
import Storage from 'expo-sqlite/kv-store';
import type { Tones } from './see-through';

// How bright your background picture is, as a small grid, so see-through widgets can pick ink that reads on it.
// React Native can't read pixels, so a hidden web page does it once per picture, on the phone; the grid is kept.
const KEY = 'opendock.tones';
const SIDE = 12;

const valid = (value: unknown): value is Tones => {
  const t = value as Tones | null;
  return !!t && typeof t.uri === 'string' && t.aspect > 0 && t.side === SIDE && Array.isArray(t.grid) && t.grid.length === SIDE * SIDE && t.grid.every((v) => v >= 0 && v <= 1);
};
let tones: Tones | null = null;
try { const saved: unknown = JSON.parse(Storage.getItemSync(KEY) ?? 'null'); tones = valid(saved) ? saved : null; } catch { /* measured again */ }
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The picture's tones, or null until it has been measured. */
export function useTones(uri: string | null): Tones | null {
  const current = useSyncExternalStore(subscribe, () => tones);
  return uri && current?.uri === uri ? current : null;
}

const PAGE = `<!doctype html><body><script>
window.measure = function (data) {
  var image = new Image();
  image.onload = function () {
    var canvas = document.createElement('canvas'); canvas.width = canvas.height = ${SIDE};
    var context = canvas.getContext('2d'); context.imageSmoothingQuality = 'high'; context.drawImage(image, 0, 0, ${SIDE}, ${SIDE});
    var pixels = context.getImageData(0, 0, ${SIDE}, ${SIDE}).data, grid = [];
    for (var i = 0; i < pixels.length; i += 4) grid.push(Math.round((0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 2.55) / 100);
    window.ReactNativeWebView.postMessage(JSON.stringify({ aspect: image.width / image.height, grid: grid }));
  };
  image.src = data;
};
</script></body>`;

/** Measures the picture when it is new; draws nothing. */
export function ToneProbe({ uri }: { uri: string }) {
  const known = useTones(uri) !== null;
  const [data, setData] = useState<string | null>(null);
  useEffect(() => {
    if (known) return;
    let live = true;
    // A picture that can't be read keeps the theme's own ink.
    new File(uri).base64().then((text) => { if (live) setData(text); }, () => {});
    return () => { live = false; setData(null); };
  }, [known, uri]);
  if (known || !data) return null;
  return <View pointerEvents="none" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}>
    <WebView originWhitelist={['*']} source={{ html: PAGE }} injectedJavaScript={`window.measure(${JSON.stringify(`data:image/jpeg;base64,${data}`)});true;`} onMessage={(event) => {
      try {
        const next: unknown = { ...(JSON.parse(event.nativeEvent.data) as object), uri, side: SIDE };
        if (!valid(next)) return;
        tones = next;
        Storage.setItemSync(KEY, JSON.stringify(next));
        listeners.forEach((listener) => listener());
      } catch { /* the theme's own ink stays */ }
    }} />
  </View>;
}
