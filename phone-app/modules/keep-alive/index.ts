import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

// Android only: a foreground service with a notification keeps the deck connected (and the mic listening for the
// wake phrase) while the app is in the background.
const native = Platform.OS === 'android' ? requireOptionalNativeModule<{
  start(title: string, text: string, microphone: boolean): void;
  stop(): void;
  moveToBack(): void;
  isIgnoringBatteryOptimizations(): boolean;
  requestIgnoreBatteryOptimizations(): void;
  canDrawOverlays(): boolean;
  requestOverlayPermission(): void;
  showIsland(state: string, text: string): void;
  hideIsland(): void;
  installedApkSha256(): Promise<string>;
  applyApkPatch(patchPath: string, outPath: string): Promise<string>;
  webDavStatus(): WebDavStatus;
  setWebDav(on: boolean): void;
  setVolumeKeys(on: boolean): void;
  pcAction(run: string): void;
  addListener(event: "onVolumeKey", listener: (event: { up: boolean }) => void): { remove(): void };
  addListener(event: "onMotion", listener: (reading: { x: number; y: number; z: number }) => void): { remove(): void };
  setMotionPace(ms: number): void;
  notificationsToPc(): { enabled: boolean; allowed: boolean };
  setNotificationsToPc(on: boolean): void;
  setRinging(on: boolean): void;
  setPcLink(host: string, port: number, token: string, name: string, secure: boolean): void;
  setSocketKey?(key: string): void;
  pairEncrypted?(host: string, port: number, pin: string): Promise<string | null>;
}>('KeepAlive') : null;

export type WebDavStatus = {
  enabled: boolean; running: boolean; error: string | null;
  addresses: string[]; local: string; username: string; password: string;
};

/** Null where there is no server to run (iOS, web, or a build without the module). */
export function webDavStatus(): WebDavStatus | null {
  try { return native ? native.webDavStatus() : null; } catch { return null; }
}

/** Sets how often the phone's movement is read, in ms (0 stops); false where this build cannot. */
export function setMotionPace(ms: number) {
  if (!native) return false;
  native.setMotionPace(ms);
  return true;
}

export function addMotionListener(listener: (reading: { x: number; y: number; z: number }) => void) {
  return native?.addListener('onMotion', listener);
}

export function setWebDav(on: boolean) {
  native?.setWebDav(on);
}

export function startKeepAlive(title: string, text: string, microphone: boolean) {
  try { native?.start(title, text, microphone); } catch { /* Android refused (for example, the app was not in front); the deck still works while open */ }
}

export function stopKeepAlive() {
  try { native?.stop(); } catch { /* not running */ }
}

/** Sends the app behind other apps (like Home) without closing it. False when that is not possible here. */
export function moveToBack() {
  if (!native) return false;
  try { native.moveToBack(); return true; } catch { return false; }
}

/** True when Android lets Open Dock run in the background without battery limits (always true off Android). */
export function runsUnrestricted() {
  try { return native ? native.isIgnoringBatteryOptimizations() : true; } catch { return true; }
}

/** The voice island over other apps needs "Display over other apps" (always true off Android: no island there). */
export function canShowIsland() {
  try { return native ? native.canDrawOverlays() : true; } catch { return true; }
}

export function askToShowIsland() {
  try { native?.requestOverlayPermission(); } catch { /* the phone has no such screen */ }
}

export type IslandState = 'listening' | 'working' | 'done' | 'failed' | 'idle';

/** Shows (or, with 'idle', hides) the voice island at the top of the screen, over every app. */
export function setIsland(state: IslandState, text = '') {
  try { if (state === 'idle') native?.hideIsland(); else native?.showIsland(state, text); } catch { /* no overlay */ }
}

export function askToRunUnrestricted() {
  try { native?.requestIgnoreBatteryOptimizations(); } catch { /* the phone has no such screen */ }
}

/** Delta updates: the installed APK's SHA-256, or null where it can't be read (then the full APK is used). */
export async function installedApkSha256(): Promise<string | null> {
  try { return native ? await native.installedApkSha256() : null; } catch { return null; }
}

/** Rebuilds the new APK at `outPath` from the installed one and the patch; resolves to its SHA-256. */
export async function applyApkPatch(patchPath: string, outPath: string): Promise<string> {
  if (!native) throw new Error('no native module');
  return native.applyApkPatch(patchPath, outPath);
}

/** Tells Android which PC the share sheet and the Quick Settings tiles talk to; null when no PC is paired. */
export function setPcLink(pc: { host: string; port: number; token: string; deviceName?: string; secure?: boolean } | null) {
  try { native?.setPcLink(pc?.host ?? '', pc?.port ?? 0, pc?.token ?? '', pc?.deviceName ?? '', pc?.secure === true); } catch { /* older build */ }
}

/** Prepares an encrypted WebSocket to the PC with this pairing key. False where this build can only connect plainly. */
export function prepareEncryptedSocket(key: string) {
  if (!native?.setSocketKey) return false;
  native.setSocketKey(key);
  return true;
}

/** The pairing key for a PIN over an encrypted connection, 'wrong_pin', or null when that did not work. */
export async function pairEncrypted(host: string, port: number, pin: string) {
  return (await native?.pairEncrypted?.(host, port, pin)) ?? null;
}

export function setRinging(on: boolean) {
  try { native?.setRinging(on); } catch { /* older build */ }
}

export function notificationsToPc() {
  try { return native ? native.notificationsToPc() : null; } catch { return null; }
}

export function setNotificationsToPc(on: boolean) {
  try { native?.setNotificationsToPc(on); } catch { /* older build */ }
}

export function setVolumeKeys(on: boolean) {
  try { native?.setVolumeKeys(on); } catch { /* older build */ }
}

export function onVolumeKey(listener: (up: boolean) => void) {
  try { return native?.addListener('onVolumeKey', (event) => listener(event.up)) ?? null; } catch { return null; }
}

/** Asks the paired PC to lock, mute or mute its mic. */
export function pcAction(run: 'lock' | 'mute' | 'mic' | 'mic_off' | 'mic_on') {
  try { native?.pcAction(run); } catch { /* older build */ }
}
