import { useEffect, useState } from 'react';
import { num } from './audio-state';
import { usePcConnection } from './connection';

/** What the PC plays as up to 64 levels (0 to 100), low notes first, about 15 times a second, with slowly falling peaks. */
export function useBands(live: boolean) {
  const { ask } = usePcConnection();
  const [{ bands, peaks }, setFrame] = useState<{ bands: number[]; peaks: number[] }>({ bands: [], peaks: [] });
  useEffect(() => {
    if (!live) return;
    let running = true;
    const loop = async () => {
      while (running) {
        const started = Date.now();
        const reply = await ask('spectrum', {}, 2000);
        const next = Array.isArray(reply?.bands) ? reply.bands.slice(0, 64).map((value) => num(value)) : [];
        if (running) setFrame((last) => ({ bands: next, peaks: next.map((value, index) => Math.max(value, (last.peaks[index] ?? 0) - 2)) }));
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, 66 - (Date.now() - started))));
      }
    };
    void loop();
    return () => { running = false; };
  }, [live, ask]);
  return { bands, peaks };
}
