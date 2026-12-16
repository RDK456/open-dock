import { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, StyleSheet } from 'react-native';
import type { OpenWindow } from './connection';

/** The programs with a window open on the PC, asked for only while some deck has a key that launches an app. */
export function useOpenApps(deck: { profiles: unknown } | null, connected: boolean, listWindows: (known: string[]) => Promise<OpenWindow[] | null>) {
  const [apps, setApps] = useState<string[]>([]);
  const wanted = connected && !!deck && JSON.stringify(deck.profiles).includes('"launch_app"');
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const check = () => {
      if (AppState.currentState !== 'active') return;
      void listWindows([]).then((windows) => { if (live && windows) setApps(windows.map((window) => window.app.toLowerCase())); });
    };
    check();
    const timer = setInterval(check, 5000);
    return () => { live = false; clearInterval(timer); };
  }, [wanted, listWindows]);
  return wanted ? apps : [];
}

const bare = (value: string) => value.toLowerCase().split(/[\\/]/).pop()!.replace(/\.(exe|lnk|app)$/, '').replace(/[^a-z0-9]/g, '');

export function appIsOpen(apps: string[], label: string, target: string) {
  const names = [bare(label), bare(target)].filter((name) => name.length >= 3);
  return apps.some((app) => { const open = bare(app); return open.length >= 3 && names.some((name) => name === open || name.includes(open) || open.includes(name)); });
}

/** A spinner on a key whose action is taking a while; quick presses never show it. */
export function SlowRing({ color }: { color: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), 450);
    return () => clearTimeout(timer);
  }, []);
  return show ? <ActivityIndicator pointerEvents="none" size="small" color={color} style={styles.ring} accessibilityLabel="Working" /> : null;
}

const styles = StyleSheet.create({
  ring: { position: 'absolute', top: 6, right: 6 },
});
