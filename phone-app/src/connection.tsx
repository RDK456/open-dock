import * as SecureStore from 'expo-secure-store';
import { setPcLink, setRinging, prepareEncryptedSocket } from '../modules/keep-alive';
import { showPhoneAlert } from './phone-alert';
import { setAppTint } from './app-tint';
import Storage from 'expo-sqlite/kv-store';
import { loadDeckPages } from './deck';
import { validSurfaceLayout } from './deck-layout';
import { expire, parsePlayers, settle, type PlayersState } from './media-players';
import { createContext, PropsWithChildren, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import type { WidgetSurface } from './now-playing-layout';
import { clearClipboard, receiveClipboard, receiveClipboardResult, setClipboardSender } from './clipboard-feed';
import { clearServices, receiveServices, setServiceSender } from './services-feed';
import type { InfoOptions } from './info-widgets';
import { applyLook, currentLook, setLookSender, shareLook } from './phone-look-sync';
import { clearWallpapers, receiveWallpaperBackdrop, receiveWallpaperResult, receiveWallpapers, receiveWallpaperThumb, setWallpaperMatch, setWallpaperSender } from './desktop-wallpaper-feed';
import { clearPcStats, receivePcStats, setPcStatsSender } from './pc-stats-feed';
import { countMessage } from './perf-overlay';
import { setPetWorld } from './pet-world';
import { findPcs } from './discovery';

export type PcConnection = { host: string; port: number; token: string; deviceName?: string; transport?: 'wifi' | 'usb'; /** Has connected encrypted before, so it never falls back to a plain link. */ secure?: boolean };
export type DeckMediaCommand = 'play_pause' | 'next_track' | 'previous_track' | 'volume_up' | 'volume_down' | 'mute';
export type DeckStep = { type: 'media'; command: DeckMediaCommand } | { type: 'hotkey'; keys: string[] } | { type: 'launch_app'; app: string } | { type: 'launch_file'; path: string } | { type: 'launch_folder'; path: string } | { type: 'type_text'; text: string } | { type: 'open_url'; url: string } | { type: 'delay'; ms: number };
export type DeckAction = DeckStep | { type: 'run_script'; path: string; allowOnPc: boolean } | { type: 'plugin_action'; pluginId: string; actionId: string; allowOnPc: boolean; inputs?: Record<string, string> } | { type: 'sequence'; steps: DeckStep[] } | { type: 'macro' } | { type: 'select_profile'; profileId: string } | { type: 'select_page'; pageId: string } | { type: 'open_folder'; folderId: string } | { type: 'system'; command: SystemCommand };
export type SystemCommand = 'lock' | 'sleep' | 'restart' | 'shutdown' | 'sign_out' | 'brightness_up' | 'brightness_down' | 'screenshot' | 'next_audio_output' | 'mic_mute';
/** Touchpad and keyboard input; `move` and `scroll` are in PC pixels and wheel steps. */
export type PointerEvent = { kind: 'move' | 'scroll'; dx: number; dy: number } | { kind: 'zoom'; steps: number } | { kind: 'click' | 'press' | 'release'; button: 'left' | 'right' | 'middle' } | { kind: 'text'; text: string } | { kind: 'key'; key: string };
export type DeckPlacement = { row: number; column: number; rowSpan: number; columnSpan: number };
export type DeckButton = { id: string; label: string; icon: string; placement?: DeckPlacement; iconSvg?: string; appIconData?: string; action: DeckAction; longPress?: DeckAction; borderless?: boolean };
export type PetOptions = { outfit?: string; mood?: boolean; sound?: boolean; camera?: boolean; grow?: boolean; sleepy?: number; hyper?: number; shy?: number; grumpy?: number; quietFrom?: number; quietTo?: number };
export type DeckWidget = { borderless?: boolean } & ({ id: string; type: 'clock'; placement: DeckPlacement; face?: string; color?: string; opacity?: number; finish?: string } | { id: string; type: 'now_playing'; placement: DeckPlacement; face?: string; opacity?: number; finish?: string } | { id: string; type: 'windows'; placement: DeckPlacement; face?: string; opacity?: number; finish?: string } | { id: string; type: 'claude'; placement: DeckPlacement; face?: string; opacity?: number; finish?: string } | { id: string; type: 'lyrics'; placement: DeckPlacement; opacity?: number; finish?: string } | { id: string; type: 'wallpaper'; placement: DeckPlacement; face?: string; opacity?: number; finish?: string } | { id: string; type: 'info'; placement: DeckPlacement; face?: string; opacity?: number; finish?: string; info?: InfoOptions } | { id: string; type: 'clipboard'; placement: DeckPlacement; face?: string; color?: string; opacity?: number; finish?: string; scroll?: string } | { id: string; type: 'pet'; placement: DeckPlacement; face?: string; color?: string; opacity?: number; finish?: string; pet?: PetOptions } | { id: string; type: 'pc_stats'; placement: DeckPlacement; face?: string; metric?: string; color?: string; gpu?: string; opacity?: number; finish?: string } | { id: string; type: 'slider'; placement: DeckPlacement; face?: string; app?: string; look?: string; color?: string; opacity?: number; finish?: string } | { id: string; type: 'audio'; placement: DeckPlacement; face?: string; opacity?: number; finish?: string } | { id: string; type: 'music'; placement: DeckPlacement; face?: string; opacity?: number; finish?: string } | { id: string; type: 'plugin'; pluginId: string; widgetId: string; renderType: string; values: Record<string, string>; placement: DeckPlacement });
export type DeckFolder = { id: string; name: string; rows: number; columns: number; buttons: DeckButton[]; widgets: DeckWidget[] };
export type DeckPage = { id: string; name: string; rows: number; columns: number; buttons: DeckButton[]; widgets: DeckWidget[]; folders: DeckFolder[]; /** Smart dock shows this page by itself: "game", "media" or "idle". */ moment?: string };
export type DeckProfile = { id: string; name: string; pages: DeckPage[]; activePageId: string };
export type DeckConfig = { schemaVersion: number; revision: number; profiles: DeckProfile[]; activeProfileId: string; matchPcWallpaper?: boolean; smartDock?: boolean; phoneLook?: Record<string, unknown> };
/** A window on the PC for the window switcher; `icon` only comes for apps the phone didn't know yet. */
export type OpenWindow = { id: string; app: string; title: string; icon?: string };
/** A Claude Code session on the PC; `ask` is an open permission request the phone may answer. */
/** The PC's Claude Code sessions, checked field by field. */
function readClaudeSessions(value: unknown): ClaudeSession[] {
  if (!Array.isArray(value)) return [];
  const text = (item: unknown, max: number) => typeof item === 'string' && item.length <= max ? item : undefined;
  return value.slice(0, 8).flatMap((raw): ClaudeSession[] => {
    if (!raw || typeof raw !== 'object') return [];
    const item = raw as Record<string, unknown>;
    const id = text(item.id, 100);
    const status = item.status === 'working' || item.status === 'waiting' || item.status === 'done' ? item.status : undefined;
    if (!id || !status) return [];
    const ask = item.ask && typeof item.ask === 'object' ? item.ask as Record<string, unknown> : undefined;
    const askId = text(ask?.id, 32);
    const kind = ask?.kind === 'question' || ask?.kind === 'reply' ? ask.kind : 'permission';
    const choices = Array.isArray(ask?.choices) ? ask.choices.slice(0, 10).flatMap((choice): ClaudeChoice[] => {
      const { label, description } = (choice ?? {}) as Record<string, unknown>;
      const name = text(label, 200);
      return name ? [{ label: name, description: text(description, 1000) }] : [];
    }) : [];
    const count = (key: string) => typeof item[key] === 'number' && Number.isFinite(item[key]) && (item[key] as number) >= 0 ? item[key] as number : undefined;
    return [{
      id, tool: text(item.tool, 20) ?? 'claude', status, project: text(item.project, 80) ?? '', updated: count('updated') ?? 0,
      ask: askId ? {
        id: askId, tool: text(ask?.tool, 80) ?? '', title: text(ask?.title, 120) ?? text(ask?.tool, 80) ?? '', detail: text(ask?.detail, 3100) ?? '', note: text(ask?.note, 400),
        kind, choices, typed: ask?.typed === true, highRisk: ask?.highRisk !== false, expiresAt: typeof ask?.expiresAt === 'number' ? ask.expiresAt : undefined,
      } : undefined,
      title: text(item.title, 100),
      startedAt: count('startedAt'), turnStartedAt: count('turnStartedAt'), since: count('since'), model: text(item.model, 60), lastTool: text(item.lastTool, 80),
      totalTokens: count('totalTokens'), inputTokens: count('inputTokens'), outputTokens: count('outputTokens'), cachedInputTokens: count('cachedInputTokens'),
      lastInputTokens: count('lastInputTokens'), contextWindow: count('contextWindow'),
    }];
  });
}
/** Times are seconds since 1970; token counts come from the session's transcript on the PC. */
export type ClaudeChoice = { label: string; description?: string };
/** An open card: a permission (Allow / Deny), a question (its choices, maybe a typed answer) or a reply when a turn ends. */
export type ClaudeAsk = {
  id: string; tool: string; title: string; detail: string; note?: string; kind: 'permission' | 'question' | 'reply';
  choices: ClaudeChoice[]; typed: boolean; highRisk: boolean; expiresAt?: number;
};
/** The end of a session's chat, read on the PC; `enabled` is false while Share conversation is off there. */
export type ProductivityRequest = { face: string; op?: string; id?: string; value?: unknown };
export type ProductivityReply = { ok: boolean; data?: unknown; error?: string };

export type ClaudeConversation = {
  enabled: boolean;
  messages: { role: 'user' | 'assistant'; text: string; at: number }[];
  steps: { tool: string; detail?: string; at: number; running: boolean }[];
};
export type ClaudeSession = {
  id: string; tool: string; project: string; status: 'working' | 'waiting' | 'done'; ask?: ClaudeAsk; updated: number; title?: string;
  startedAt?: number; turnStartedAt?: number; since?: number; model?: string; lastTool?: string;
  totalTokens?: number; inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; lastInputTokens?: number; contextWindow?: number;
};
/** One limit of the Claude plan: how much is used, when it resets (ms) and how long its window is (s). */
export type ClaudeLimit = { label: string; percent: number; resetsAt?: number; windowSec?: number; severity: string };
export type ClaudeUsage = { plan?: string; limits: ClaudeLimit[]; extra?: string; error?: string; updatedAt?: number };
/** The plan usage from the PC, checked field by field. */
function readClaudeUsage(value: unknown): ClaudeUsage | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  const text = (raw: unknown, max: number) => typeof raw === 'string' && raw.length <= max ? raw : undefined;
  const num = (raw: unknown) => typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
  const limits = Array.isArray(item.limits) ? item.limits.slice(0, 6).flatMap((raw): ClaudeLimit[] => {
    if (!raw || typeof raw !== 'object') return [];
    const limit = raw as Record<string, unknown>;
    const label = text(limit.label, 60);
    const percent = num(limit.percent);
    return label && percent !== undefined ? [{ label, percent: Math.min(100, percent), resetsAt: num(limit.resetsAt), windowSec: num(limit.windowSec), severity: text(limit.severity, 20) ?? 'normal' }] : [];
  }) : [];
  return { plan: text(item.plan, 30), limits, extra: text(item.extra, 80), error: text(item.error, 160), updatedAt: num(item.updatedAt) };
}
/** Another agent's session (Codex, Cursor, OpenCode, Pi, Gentle Shell, Grok, Antigravity); times are ms since 1970. */
export type AgentSession = {
  id: string; tool: string; name: string; project: string; status: 'busy' | 'waiting' | 'idle'; since: number; startedAt: number;
  model?: string; effort?: string; totalTokens?: number; inputTokens?: number; outputTokens?: number; lastInputTokens?: number; contextWindow?: number;
  turnStartedAt?: number; outcome?: string; lastTool?: string; title?: string;
};
/** One provider's quota (Codex, CodexBar's providers, Grok, Antigravity), with CodexBar's pace when it has one. */
export type QuotaLimit = ClaudeLimit & { resetDescription?: string; deltaPercent?: number; expectedPercent?: number; paceOnTrack?: boolean };
export type QuotaProvider = { id: string; name: string; plan: string; limits: QuotaLimit[]; extra?: string; updatedAt?: number; error?: string; source: string };
export type CostOverview = { totalTokens: number; totalCost: number; currencyCode: string; windowDays: number; subscriptions: { id: string; name: string; tokens: number; cost: number; currencyCode: string }[]; topModels: { modelName: string; providerName: string; cost: number; tokens: number }[] };
export type LlamaSnapshot = { connected: boolean; error?: string; version?: string; loadedModels: string[]; genTps?: number; todayRequests?: number; todayInputTokens?: number; todayOutputTokens?: number; lastRequestAt?: number; inflight: number; inflightRequests: { id: string; model: string; elapsedMs: number }[] };
export type AiAgents = { sessions: AgentSession[]; quotas: QuotaProvider[]; cost?: CostOverview; llama?: LlamaSnapshot };
/** The other agents' view from the PC, checked field by field. */
const EMPTY_AI: AiAgents = { sessions: [], quotas: [] };
function readAiAgents(value: unknown): AiAgents {
  const object = (raw: unknown) => raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  const list = (raw: unknown, max: number) => Array.isArray(raw) ? raw.slice(0, max) : [];
  const text = (raw: unknown, max: number) => typeof raw === 'string' && raw.length <= max ? raw : undefined;
  const num = (raw: unknown) => typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
  const signed = (raw: unknown) => typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
  const root = object(value) ?? {};
  const sessions = list(root.sessions, 60).flatMap((raw): AgentSession[] => {
    const item = object(raw);
    const id = text(item?.id, 200), tool = text(item?.tool, 20);
    const status = item?.status === 'busy' || item?.status === 'waiting' || item?.status === 'idle' ? item.status : undefined;
    if (!item || !id || !tool || !status) return [];
    return [{
      id, tool, status, name: text(item.name, 120) ?? '', project: text(item.project, 80) ?? '', since: num(item.since) ?? 0, startedAt: num(item.startedAt) ?? 0,
      model: text(item.model, 80), effort: text(item.effort, 30), totalTokens: num(item.totalTokens), inputTokens: num(item.inputTokens), outputTokens: num(item.outputTokens),
      lastInputTokens: num(item.lastInputTokens), contextWindow: num(item.contextWindow), turnStartedAt: num(item.turnStartedAt), outcome: text(item.outcome, 20),
      lastTool: text(item.lastTool, 80), title: text(item.title, 120),
    }];
  });
  const quotas = list(root.quotas, 40).flatMap((raw): QuotaProvider[] => {
    const item = object(raw);
    const id = text(item?.id, 40), name = text(item?.name, 60);
    if (!item || !id || !name) return [];
    const limits = list(item.limits, 8).flatMap((rawLimit): QuotaLimit[] => {
      const limit = object(rawLimit);
      const label = text(limit?.label, 60), percent = num(limit?.percent);
      return limit && label && percent !== undefined ? [{
        label, percent: Math.min(100, percent), resetsAt: num(limit.resetsAt), windowSec: num(limit.windowSec), severity: text(limit.severity, 20) ?? 'normal',
        resetDescription: text(limit.resetDescription, 80), deltaPercent: signed(limit.deltaPercent), expectedPercent: num(limit.expectedPercent),
        paceOnTrack: typeof limit.paceOnTrack === 'boolean' ? limit.paceOnTrack : undefined,
      }] : [];
    });
    return [{ id, name, plan: text(item.plan, 60) ?? name, limits, extra: text(item.extra, 200), updatedAt: num(item.updatedAt), error: text(item.error, 200), source: text(item.source, 30) ?? '' }];
  });
  const costRaw = object(root.cost);
  const cost: CostOverview | undefined = costRaw ? {
    totalTokens: num(costRaw.totalTokens) ?? 0, totalCost: num(costRaw.totalCost) ?? 0, currencyCode: text(costRaw.currencyCode, 8) ?? 'USD', windowDays: num(costRaw.windowDays) ?? 30,
    subscriptions: list(costRaw.subscriptions, 40).flatMap((raw) => { const item = object(raw); const name = text(item?.name, 60); return item && name ? [{ id: text(item.id, 40) ?? name, name, tokens: num(item.tokens) ?? 0, cost: num(item.cost) ?? 0, currencyCode: text(item.currencyCode, 8) ?? 'USD' }] : []; }),
    topModels: list(costRaw.topModels, 6).flatMap((raw) => { const item = object(raw); const modelName = text(item?.modelName, 80); return item && modelName ? [{ modelName, providerName: text(item.providerName, 60) ?? '', cost: num(item.cost) ?? 0, tokens: num(item.tokens) ?? 0 }] : []; }),
  } : undefined;
  const llamaRaw = object(root.llama);
  const llama: LlamaSnapshot | undefined = llamaRaw ? {
    connected: llamaRaw.connected === true, error: text(llamaRaw.error, 120), version: text(llamaRaw.version, 40),
    loadedModels: list(llamaRaw.loadedModels, 20).flatMap((raw) => text(raw, 120) ?? []), genTps: num(llamaRaw.genTps),
    todayRequests: num(llamaRaw.todayRequests), todayInputTokens: num(llamaRaw.todayInputTokens), todayOutputTokens: num(llamaRaw.todayOutputTokens), lastRequestAt: num(llamaRaw.lastRequestAt),
    inflight: num(llamaRaw.inflight) ?? 0,
    inflightRequests: list(llamaRaw.inflightRequests, 20).flatMap((raw) => { const item = object(raw); const id = text(item?.id, 60); return item && id ? [{ id, model: text(item.model, 120) ?? '', elapsedMs: num(item.elapsedMs) ?? 0 }] : []; }),
  } : undefined;
  return { sessions, quotas, cost, llama };
}
export type LevelReply = { level: number | null; app?: string; muted?: boolean; icon?: string };
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';
export type PlaybackState = 'playing' | 'paused' | 'stopped' | 'unavailable';
export type SystemMediaState = { sourceAppId?: string; sourceName?: string; title?: string; artist?: string; album?: string; playbackState: PlaybackState; positionMs?: number; durationMs?: number; artworkDataUrl?: string; volumePercent?: number; muted?: boolean; canSeek?: boolean; playbackRate?: number;
  /** When positionMs was reported (Date.now()); while playing, the position has moved on since. */
  receivedAt?: number };
export type ActionError = 'accessibility_permission_required' | 'app_launch_failed' | 'stale_revision' | 'unknown_button' | 'control_failed';

type ConnectionContextValue = {
  connection: PcConnection | null;
  pairedDevices: PcConnection[];
  status: ConnectionStatus;
  protocolError: string | null;
  playbackState: PlaybackState;
  /** Every media player on the PC and which one the controls follow; null until the PC reports. */
  mediaPlayers: PlayersState | null;
  /** Follow this player, or Auto when null. */
  selectMediaPlayer: (playerId: string | null) => boolean;
  deckConfig: DeckConfig | null;
  independentNavigation: boolean;
  selectedProfileId: string | null;
  selectedPageId: string | null;
  actionError: ActionError | null;
  connect: (connection: PcConnection) => Promise<void>;
  disconnect: () => Promise<void>;
  removePairedDevice: (id: string) => Promise<void>;
  /** Presses a deck key; `longPress` runs its long-press action (the same action when it has none). */
  sendButton: (buttonId: string, longPress?: boolean) => boolean;
  sendMediaCommand: (command: DeckMediaCommand) => boolean;
  sendSystemVolume: (volumePercent: number) => boolean;
  sendBrightness: (level: number) => boolean;
  sendAppVolume: (app: string, level: number) => boolean;
  /** A dial's level on the PC now ("brightness", "app:<name>" or "app-focused", which also names the app); null when the PC can't tell. */
  requestLevel: (target: string, icon?: boolean) => Promise<LevelReply>;
  /** The PC's open windows, or null when it doesn't answer; `known` apps come without icons. */
  listWindows: (known: string[]) => Promise<OpenWindow[] | null>;
  /** Buttons whose press the PC has not answered yet, for the progress ring on their key. */
  busyButtons: ReadonlySet<string>;
  focusWindow: (id: string) => boolean;
  /** Claude Code's sessions on the PC, newest first. */
  claudeSessions: ClaudeSession[];
  /** The Claude plan's usage, or null until the PC has read it. */
  claudeUsage: ClaudeUsage | null;
  /** The other AI agents' sessions, quotas, cost and llama-swap, as far as they are turned on in the PC app. */
  aiAgents: AiAgents;
  /** Answers a Claude Code permission request. */
  decideClaude: (askId: string, allow: boolean) => boolean;
  /** Answers a question or reply card with text (a choice's label or what was typed), or lets it go without one. */
  answerClaude: (askId: string, answer?: string) => boolean;
  /** A session's recent messages and steps, or null without an answer. */
  claudeConversation: (sessionId: string) => Promise<ClaudeConversation | null>;
  /** Asks a productivity tile's question of the PC, or presses one of its buttons; null without an answer. */
  productivity: (request: ProductivityRequest) => Promise<ProductivityReply | null>;
  /** The microphone dial ("mic"). */
  sendLevel: (target: string, level: number) => boolean;
  /** A dial's icon tap: "mic", "app:<name>" or "app-focused". */
  toggleMute: (target: string) => boolean;
  /** Audio and Music widgets: sends `type` with `payload` and resolves with the PC's reply, or null without one. */
  ask: (type: string, payload?: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown> | null>;
  /** The PC's address and port, for the listen stream. */
  pcAddress: string | null;
  seekMedia: (positionMs: number) => boolean;
  selectProfile: (profileId: string) => boolean;
  selectPage: (pageId: string) => boolean;
  reportWidgetSurface: (surface: WidgetSurface) => void;
  /** Sends touchpad or keyboard input; false when there is no connection. Fire and forget. */
  sendPointer: (event: PointerEvent) => boolean;
  /** Pastes a drawn signature on the PC. Strokes are points on a 1600×600 canvas. Resolves to an error, or null when pasted. */
  sendSignature: (strokes: [number, number][][]) => Promise<string | null>;
  /** Adds or replaces `button` and/or removes `removeId` on a page (or a folder in it). Resolves to an error, or null when saved. */
  editButton: (edit: { pageId: string; folderId?: string; button?: DeckButton; removeId?: string; moveId?: string; moveTo?: string; moveCell?: [number, number] }) => Promise<string | null>;
  /** Adds a ready-made page; resolves to its id, or an error. */
  addTemplate: (profileId: string, template: string) => Promise<{ error?: string }>;
  /** Lets the PC turn this deck's pages by itself; on adds the pages it needs to the profile. */
  setSmartDock: (profileId: string, enabled: boolean) => Promise<{ error?: string }>;
  /** Sends a spoken sentence ("open spotify"); resolves with what the PC did, or why it could not. */
  sendVoice: (text: string) => Promise<{ ok: boolean; text: string }>;
  /** Tells the PC the mic is (or stopped) listening for a command, for its voice island. */
  sendVoiceState: (listening: boolean, text: string) => void;
};

const STORAGE_KEY = 'opendock.pc-connection';
export const PAIRED_KEY = 'opendock.pc-connections';
const LEGACY_STORAGE_KEY = 'decklink.pc-connection';
const MAX_RECONNECT_ATTEMPTS = 3;
// Some phones (iPhones especially) let a connection to an address nobody answers hang for over a minute.
const CONNECT_TIMEOUT_MS = 5000;
const RECONNECT_MAX_DELAY_MS = 4000;
/** Wait before try number `attempt`: 1, 2, 4 s, then 4 s for a while, 15 s after ~40 s, 60 s after ~5 min; 60 s in the background. */
export function reconnectDelay(attempt: number, foreground: boolean) {
  if (!foreground) return 60_000;
  if (attempt >= 30) return 60_000;
  if (attempt >= 10) return 15_000;
  return Math.min(RECONNECT_MAX_DELAY_MS, 1000 * 2 ** attempt);
}
const USB_PROBE_MS = 10_000;
const DECK_CACHE_KEY = 'opendock.deck-snapshot';
const DEVICE_SELECTION_KEY = 'opendock.device-navigation';
const LEGACY_SOURCE_KEY = 'opendock.legacy-import-source';
const LEGACY_IMPORTED_KEY = 'opendock.legacy-imported';
const PHONE_ID_KEY = 'opendock.phone-id';
const PHONE_NAME_KEY = 'opendock.phone-name';

/** This phone's name as the PC lists it; a model name until the user picks one. */
export async function getPhoneName(): Promise<string> {
  const saved = (await SecureStore.getItemAsync(PHONE_NAME_KEY).catch(() => null))?.trim();
  const model = (Platform.constants as { Model?: string } | undefined)?.Model;
  return saved || model || 'Phone';
}

export async function setPhoneName(name: string): Promise<void> {
  await SecureStore.setItemAsync(PHONE_NAME_KEY, name.trim().slice(0, 40));
}

/** Who this phone is to the PC, so the PC can keep a deck for it. */
async function phoneIdentity(): Promise<{ deviceId: string; deviceName: string }> {
  let deviceId = await SecureStore.getItemAsync(PHONE_ID_KEY).catch(() => null);
  if (!deviceId) {
    deviceId = `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    await SecureStore.setItemAsync(PHONE_ID_KEY, deviceId).catch(() => {});
  }
  return { deviceId, deviceName: await getPhoneName() };
}
const ConnectionContext = createContext<ConnectionContextValue | null>(null);
const EMPTY_MEDIA_STATE: SystemMediaState = { playbackState: 'unavailable' };
// The PC's playback speed: 0 while a browser buffers; missing means normal speed.
const playbackRate = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 16 ? value : undefined;

function isLoopback(host: string) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

export function connectionId(connection: PcConnection) {
  return `${connection.host.toLowerCase()}:${connection.port}`;
}

async function legacyDeckForPairing(connection: PcConnection) {
  if (await SecureStore.getItemAsync(`${LEGACY_IMPORTED_KEY}.${connectionId(connection)}`)) return null;
  const pages = await loadDeckPages();
  if (!pages.some((page) => page.shortcuts.length > 0)) return null;
  let sourceId = await SecureStore.getItemAsync(LEGACY_SOURCE_KEY);
  if (!sourceId) {
    sourceId = `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    await SecureStore.setItemAsync(LEGACY_SOURCE_KEY, sourceId);
  }
  return { sourceId, pages };
}

function websocketUrl(connection: PcConnection, encrypted: boolean) {
  const address = connection.transport === 'usb' ? '127.0.0.1' : connection.host;
  const formattedHost = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
  return `${encrypted ? 'wss' : 'ws'}://${formattedHost}:${connection.port}/ws`;
}

function validDeckButton(value: unknown): value is DeckButton {
  if (!value || typeof value !== 'object') return false;
  const button = value as Partial<DeckButton>;
  const placement = button.placement;
  return typeof button.id === 'string' && typeof button.label === 'string' && typeof button.icon === 'string' &&
    (placement === undefined || (placement !== null && typeof placement === 'object' && Number.isInteger(placement.row) && Number.isInteger(placement.column) && Number.isInteger(placement.rowSpan) && Number.isInteger(placement.columnSpan))) &&
    (!button.iconSvg || (typeof button.iconSvg === 'string' && button.iconSvg.length <= 8192 && button.iconSvg.startsWith('<svg') && button.iconSvg.endsWith('</svg>') && !/<script|<foreignobject|onload=|onclick=|href=|url\(/i.test(button.iconSvg))) &&
    (!button.appIconData || (typeof button.appIconData === 'string' && button.appIconData.length <= 65536 && button.appIconData.startsWith('data:image/png;base64,'))) &&
    !!button.action && typeof button.action.type === 'string' &&
    (button.longPress === undefined || (!!button.longPress && typeof button.longPress.type === 'string'));
}

function utf8ByteLength(value: string) {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    length += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return length;
}

function validDeckWidget(value: unknown): value is DeckWidget {
  if (!value || typeof value !== 'object') return false;
  const widget = value as Partial<DeckWidget>;
  const placement = widget.placement;
  if (typeof widget.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(widget.id) || !placement || typeof placement !== 'object' ||
      ![placement.row, placement.column, placement.rowSpan, placement.columnSpan].every(Number.isInteger)) return false;
  if (widget.type !== 'plugin' && (widget as { opacity?: unknown }).opacity !== undefined) {
    const opacity = (widget as { opacity?: unknown }).opacity;
    if (typeof opacity !== 'number' || !Number.isInteger(opacity) || opacity < 0 || opacity > 100) return false;
  }
  const finish = (widget as { finish?: unknown }).finish;
  if (finish !== undefined && (typeof finish !== 'string' || !/^[a-z]{1,16}$/.test(finish))) return false;
  if (widget.type === 'clock') {
    const clock = widget as Extract<DeckWidget, { type: 'clock' }>;
    return (clock.face === undefined || (typeof clock.face === 'string' && /^[a-z]{1,24}$/.test(clock.face))) &&
      (clock.color === undefined || (typeof clock.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(clock.color)));
  }
  if (widget.type === 'pet') {
    const pet = widget as Extract<DeckWidget, { type: 'pet' }>;
    const options = pet.pet;
    if (options !== undefined) {
      if (!options || typeof options !== 'object' || Array.isArray(options)) return false;
      const level = (v: unknown, max: number) => v === undefined || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max);
      const flag = (v: unknown) => v === undefined || typeof v === 'boolean';
      if (!(options.outfit === undefined || (typeof options.outfit === 'string' && /^[a-z]{1,16}$/.test(options.outfit))) || ![options.mood, options.sound, options.camera, options.grow].every(flag) ||
          ![options.sleepy, options.hyper, options.shy, options.grumpy].every((v) => level(v, 10)) || !level(options.quietFrom, 23) || !level(options.quietTo, 23)) return false;
    }
    return (pet.face === undefined || (typeof pet.face === 'string' && /^[a-z]{1,24}$/.test(pet.face))) &&
      (pet.color === undefined || (typeof pet.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(pet.color)));
  }
  if (widget.type === 'pc_stats') {
    const stats = widget as Extract<DeckWidget, { type: 'pc_stats' }>;
    return [stats.face, stats.metric].every((id) => id === undefined || (typeof id === 'string' && /^[a-z]{1,24}$/.test(id))) &&
      (stats.color === undefined || (typeof stats.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(stats.color))) &&
      (stats.gpu === undefined || (typeof stats.gpu === 'string' && /^[a-z0-9-]{1,48}$/.test(stats.gpu)));
  }
  if (widget.type === 'clipboard') {
    const clipboard = widget as Extract<DeckWidget, { type: 'clipboard' }>;
    return [clipboard.face, clipboard.scroll].every((id) => id === undefined || (typeof id === 'string' && /^[a-z]{1,24}$/.test(id))) &&
      (clipboard.color === undefined || (typeof clipboard.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(clipboard.color)));
  }
  if (widget.type === 'info') {
    const { face, info } = widget as { face?: unknown; info?: unknown };
    if (!(face === undefined || (typeof face === 'string' && /^[a-z_]{1,24}$/.test(face)))) return false;
    if (info === undefined) return true;
    if (!info || typeof info !== 'object' || Array.isArray(info)) return false;
    const options = info as Record<string, unknown>;
    const text = (value: unknown, max: number) => value === undefined || (typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value));
    return text(options.style, 24) && text(options.league, 24) && text(options.done, 24) && text(options.city, 60) && text(options.symbols, 120) &&
      (options.items === undefined || (Array.isArray(options.items) && options.items.length <= 20 && options.items.every((item) => typeof item === 'string' && text(item, 80))));
  }
  if (widget.type === 'wallpaper') {
    const face = (widget as { face?: unknown }).face;
    return face === undefined || (typeof face === 'string' && /^[a-z]{1,24}$/.test(face));
  }
  if (widget.type === 'slider') {
    const { face, app, look, color } = widget as { face?: unknown; app?: unknown; look?: unknown; color?: unknown };
    return (look === undefined || (typeof look === 'string' && /^[a-z]{1,24}$/.test(look))) &&
      (color === undefined || (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color))) &&
      (face === undefined || face === 'volume' || face === 'brightness' || face === 'app' || face === 'mic') &&
      (app === undefined || (typeof app === 'string' && /^[A-Za-z0-9._ -]{1,64}$/.test(app)));
  }
  if (widget.type === 'now_playing' || widget.type === 'lyrics' || widget.type === 'windows' || widget.type === 'claude') return true;
  if (widget.type === 'audio' || widget.type === 'music') {
    const face = (widget as { face?: unknown }).face;
    return face === undefined || (typeof face === 'string' && /^[a-z_]{1,24}$/.test(face));
  }
  if (widget.type !== 'plugin' || !('pluginId' in widget) || !('widgetId' in widget) || !('renderType' in widget) || !('values' in widget)) return false;
  const pluginWidget = widget as Extract<DeckWidget, { type: 'plugin' }>;
  if (![pluginWidget.pluginId, pluginWidget.widgetId, pluginWidget.renderType].every((id) => typeof id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(id)) ||
      !pluginWidget.values || typeof pluginWidget.values !== 'object' || Array.isArray(pluginWidget.values)) return false;
  const entries = Object.entries(pluginWidget.values);
  return entries.length <= 16 && entries.every(([id, text]) => /^[A-Za-z0-9._-]{1,64}$/.test(id) && typeof text === 'string' && utf8ByteLength(text) <= 1024 && !/[\u0000-\u001f\u007f-\u009f]/.test(text)) &&
    entries.reduce((total, [, text]) => total + utf8ByteLength(text), 0) <= 8192;
}

function validSurface(value: { rows?: unknown; columns?: unknown; buttons?: unknown; widgets?: unknown }, allowFolderButtons: boolean): boolean {
  const { rows, columns, buttons, widgets } = value;
  return Number.isInteger(rows) && Number.isInteger(columns) && (rows as number) >= 1 && (rows as number) <= 6 && (columns as number) >= 1 && (columns as number) <= 6 &&
    Array.isArray(buttons) && Array.isArray(widgets) && buttons.length + widgets.length <= (rows as number) * (columns as number) &&
    buttons.every((button) => validDeckButton(button) && (allowFolderButtons || button.action.type !== 'open_folder')) && widgets.every(validDeckWidget) &&
    validSurfaceLayout(value as Parameters<typeof validSurfaceLayout>[0]);
}

function validDeckPage(value: unknown): value is DeckPage {
  if (!value || typeof value !== 'object') return false;
  const page = value as Partial<DeckPage>;
  return typeof page.id === 'string' && typeof page.name === 'string' && validSurface({ ...page }, true) &&
    Array.isArray(page.folders) && page.folders.length <= 12 &&
    page.folders.every((folder) => folder && typeof folder.id === 'string' && typeof folder.name === 'string' && validSurface({ ...folder }, false)) &&
    (page.buttons ?? []).every((button) => button.action.type !== 'open_folder' || (page.folders ?? []).some((folder) => folder.id === (button.action as { folderId?: string }).folderId));
}

function validDeckConfig(value: unknown): value is DeckConfig {
  if (!value || typeof value !== 'object') return false;
  const config = value as Partial<DeckConfig>;
  return config.schemaVersion === 1 && Number.isSafeInteger(config.revision) && Array.isArray(config.profiles) && config.profiles.length > 0 && config.profiles.length <= 32 &&
    config.profiles.every((profile) => profile && typeof profile.id === 'string' && typeof profile.name === 'string' && Array.isArray(profile.pages) && profile.pages.length > 0 && profile.pages.length <= 32 &&
      profile.pages.every(validDeckPage));
}

// Whether a deck button (anywhere in the config) is a play/pause media key.
function isPlayPauseButton(config: DeckConfig, buttonId: string): boolean {
  const visit = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(visit);
    const record = value as Record<string, unknown>;
    if (record.id === buttonId && record.action && typeof record.action === 'object') {
      const action = record.action as { type?: string; command?: string };
      if (action.type === 'media' && action.command === 'play_pause') return true;
    }
    return Object.values(record).some(visit);
  };
  return visit(config.profiles);
}

/** The play position now: the last report, counted forward while playing. */
export function livePositionMs(media: SystemMediaState, now = Date.now()): number {
  const rate = media.playbackState === 'playing' ? media.playbackRate ?? 1 : 0;
  return Math.max(0, (media.positionMs ?? 0) + Math.max(0, now - (media.receivedAt ?? now)) * rate);
}

// Media state lives outside the connection context: the play position changes it every few seconds,
// and only Now Playing and Lyrics show it. In the context, each change re-rendered the whole deck.
let mediaSnapshot: SystemMediaState = EMPTY_MEDIA_STATE;
const mediaListeners = new Set<() => void>();
function setMediaState(next: SystemMediaState | ((current: SystemMediaState) => SystemMediaState)) {
  const value = typeof next === 'function' ? next(mediaSnapshot) : next;
  if (value === mediaSnapshot) return;
  mediaSnapshot = value;
  setPetWorld({ music: value.playbackState === 'playing' });
  mediaListeners.forEach((listener) => listener());
}
const subscribeMedia = (listener: () => void) => { mediaListeners.add(listener); return () => { mediaListeners.delete(listener); }; };
/** The PC's media session (title, artwork, position...). Re-renders only the component that calls it. */
export function useMediaState(): SystemMediaState {
  return useSyncExternalStore(subscribeMedia, () => mediaSnapshot);
}
/** Whether the PC's sound is muted (undefined when it can't tell). A primitive, so only a change re-renders the caller. */
export function useSystemMuted(): boolean | undefined {
  return useSyncExternalStore(subscribeMedia, () => mediaSnapshot.muted);
}

export function ConnectionProvider({ children }: PropsWithChildren) {
  const socketRef = useRef<WebSocket | null>(null);
  const [claudeSessions, setClaudeSessions] = useState<ClaudeSession[]>([]);
  const [claudeUsage, setClaudeUsage] = useState<ClaudeUsage | null>(null);
  const [aiAgents, setAiAgents] = useState<AiAgents>(EMPTY_AI);
  const widgetSurfaceRef = useRef<WidgetSurface | null>(null);
  const pendingRequestsRef = useRef(new Set<string>());
  const buttonRequestsRef = useRef(new Map<string, string>());
  const [busyButtons, setBusyButtons] = useState<ReadonlySet<string>>(new Set());
  const settleButton = useCallback((requestId: string) => {
    if (buttonRequestsRef.current.delete(requestId)) setBusyButtons(new Set(buttonRequestsRef.current.values()));
  }, []);
  const signatureReplyRef = useRef<((error: string | null) => void) | null>(null);
  const editRepliesRef = useRef(new Map<string, (error: string | null) => void>());
  const voiceRepliesRef = useRef(new Map<string, (result: { ok: boolean; text: string }) => void>());
  const openConnectionRef = useRef<((next: PcConnection, retrying: boolean) => void) | null>(null);
  // Resolves once the saved pairings are loaded. A pairing link can open the app before that, and `connect` must not run first.
  const [restored] = useState(() => {
    let done = () => {};
    const promise = new Promise<void>((resolve) => { done = resolve; });
    return { promise, done: () => done() };
  });
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  // Encrypted link: whether the next try is the plain one, the PCs seen encrypted, and those already asked to upgrade.
  const plainNextRef = useRef(false);
  const securedRef = useRef(new Set<string>());
  const upgradedRef = useRef(new Set<string>());
  const targetRef = useRef<PcConnection | null>(null);
  const discoveringRef = useRef(false);
  // Set once the PC has accepted the key. Anything else it receives before that is answered "unauthorized".
  const authenticatedRef = useRef(false);
  const unauthorizedRef = useRef(false);
  const shouldReconnectRef = useRef(false);
  const terminalErrorRef = useRef(false);
  const [connection, setConnection] = useState<PcConnection | null>(null);
  const [pairedDevices, setPairedDevices] = useState<PcConnection[]>([]);
  const pairedDevicesRef = useRef<PcConnection[]>([]);
  const [status, setStatus] = useState<ConnectionStatus>('disconnected');
  const [protocolError, setProtocolError] = useState<string | null>(null);
  const [playbackState, setPlaybackState] = useState<PlaybackState>('unavailable');
  // Play/pause shows its new state the moment it's pressed. For 1.5 s after, reports of the old state
  // were sent before the press took effect and are ignored; the PC confirms within ~300 ms.
  const playbackRef = useRef<PlaybackState>('unavailable');
  const expectedPlaybackRef = useRef<{ state: PlaybackState; until: number } | null>(null);
  // What the PC last said, so a press the PC never confirmed does not leave the wrong state showing.
  const lastReportedPlaybackRef = useRef<PlaybackState | null>(null);
  const expiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [mediaPlayers, setMediaPlayers] = useState<PlayersState | null>(null);
  const [deckConfig, setDeckConfig] = useState<DeckConfig | null>(null);
  // "Match PC wallpaper" comes with each deck; no deck (disconnected) keeps the last setting.
  useEffect(() => { if (deckConfig) setWallpaperMatch(deckConfig.matchPcWallpaper === true); }, [deckConfig]);
  // The phone's look: the PC's copy wins; a PC that has none yet gets this phone's.
  useEffect(() => { if (!deckConfig) return; if (deckConfig.phoneLook) applyLook(deckConfig.phoneLook); else if (status === 'connected') shareLook(currentLook()); }, [deckConfig, status]);
  const [independentNavigation, setIndependentNavigation] = useState(false);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ConnectionContextValue['actionError']>(null);

  useEffect(() => { playbackRef.current = playbackState; }, [playbackState]);
  useEffect(() => { setPcLink(connection); }, [connection]);
  // In the background the PC stops sending media and playback updates, so the phone's radio and
  // JavaScript can rest; coming back fetches one fresh snapshot.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      const socket = socketRef.current;
      if (socket?.readyState === WebSocket.OPEN && authenticatedRef.current) socket.send(JSON.stringify({ type: 'set_streaming', active: state === 'active' }));
      // Opening the app is a reason to try right now, not after the backoff.
      else if (state === 'active' && shouldReconnectRef.current && targetRef.current) {
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
        reconnectAttemptRef.current = 0;
        openConnectionRef.current?.(targetRef.current, true);
      }
    });
    return () => subscription.remove();
  }, []);
  // The playback state to show for a report from the PC, or null to keep the pressed state.
  const settlePlayback = (reported: PlaybackState): PlaybackState | null => {
    lastReportedPlaybackRef.current = reported;
    const result = settle(expectedPlaybackRef.current, reported, Date.now());
    expectedPlaybackRef.current = result.expected;
    return result.show;
  };

  const persistPairedDevices = useCallback((devices: PcConnection[]) => {
    pairedDevicesRef.current = devices;
    setPairedDevices(devices);
    return SecureStore.setItemAsync(PAIRED_KEY, JSON.stringify(devices));
  }, []);

  const openConnection = useCallback((next: PcConnection, retrying = false) => {
    pendingRequestsRef.current.clear();
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
    const previous = socketRef.current;
    socketRef.current = null;
    previous?.close();
    if (!retrying) {
      shouldReconnectRef.current = true;
      terminalErrorRef.current = false;
      reconnectAttemptRef.current = 0;
      // Pairing again is how to go back to a PC app from before the encrypted link.
      if (!next.secure) securedRef.current.delete(next.token);
    }
    targetRef.current = next;
    authenticatedRef.current = false;
    if (!retrying) unauthorizedRef.current = false;
    setConnection(next);
    setStatus('connecting');
    if (!retrying) {
      setDeckConfig(null);
      setIndependentNavigation(false);
      setSelectedProfileId(null);
      setSelectedPageId(null);
      setProtocolError(null);
      setPlaybackState('unavailable');
      setMediaPlayers(null);
      lastReportedPlaybackRef.current = null;
      setMediaState(EMPTY_MEDIA_STATE);
      setActionError(null);
      clearPcStats();
      clearClipboard();
      clearServices();
      clearWallpapers();
    }

    const retry = () => {
      if (!shouldReconnectRef.current) return;
      const attempt = reconnectAttemptRef.current;
      // Keep trying in the background so the deck comes back by itself when the PC does; show it as offline meanwhile.
      setStatus(unauthorizedRef.current ? 'error' : attempt >= MAX_RECONNECT_ATTEMPTS ? 'disconnected' : 'connecting');
      // A PC that is not answering may have a new address on this Wi-Fi (or the cable came out): look for it by name and follow it there.
      // Scans early and then about every two minutes: a /24 sweep is 254 requests, and repeating it every 12 s while the PC is off leaks memory.
      if (next.deviceName && !discoveringRef.current && AppState.currentState === 'active' && (attempt <= 2 || attempt % 30 === 0)) {
        discoveringRef.current = true;
        void findPcs().then((pcs) => {
          const moved = pcs.find((pc) => pc.name === next.deviceName && (next.transport === 'usb' || pc.host !== next.host || pc.port !== next.port));
          // A scan takes seconds; by then the link may be back (socket open) or the user may have moved on.
          if (moved && shouldReconnectRef.current && targetRef.current?.deviceName === next.deviceName && socketRef.current?.readyState !== WebSocket.OPEN) {
            const found = { ...next, host: moved.host, port: moved.port, transport: 'wifi' as const };
            openConnectionRef.current?.(found, true);
            // Remember the new address, so the next start and Retry go straight there.
            void persistPairedDevices(pairedDevicesRef.current.map((device) => connectionId(device) === connectionId(next) ? found : device));
            void SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(found));
          }
        }).catch(() => undefined).finally(() => { discoveringRef.current = false; });
      }
      // Alternate between Wi-Fi and the USB cable, so whichever link is up takes over by itself.
      const other: PcConnection | null = Platform.OS !== 'android' ? null
        : next.transport === 'usb' ? (isLoopback(next.host) ? null : { ...next, transport: 'wifi' })
          : { ...next, transport: 'usb' };
      // Quick, steady tries (1, 2, then every 4 s): the deck should be back within seconds of the PC.
      // Then slower the longer the PC stays away (and slowest in the background): thousands of failed sockets a day ran the phone out of memory.
      const delay = unauthorizedRef.current ? 10_000 : reconnectDelay(attempt, AppState.currentState === 'active');
      reconnectAttemptRef.current += 1;
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (shouldReconnectRef.current) openConnectionRef.current?.(other ?? next, true);
      }, delay);
    };

    try {
      // Encrypted first. A PC app from before that existed refuses it, and then one plain try follows.
      const secured = next.secure === true || securedRef.current.has(next.token);
      const plain = plainNextRef.current && !secured;
      plainNextRef.current = false;
      const encrypted = prepareEncryptedSocket(next.token) && !plain;
      const socket = new WebSocket(websocketUrl(next, encrypted));
      socketRef.current = socket;
      let opened = false;
      const giveUp = setTimeout(() => {
        if (opened || socketRef.current !== socket) return;
        socketRef.current = null;
        try { socket.close(); } catch { /* it never opened */ }
        setPcStatsSender(null);
        setClipboardSender(null);
        setServiceSender(null);
        setWallpaperSender(null); setLookSender(null);
        pendingRequestsRef.current.clear();
        if (shouldReconnectRef.current) retry();
        else if (!terminalErrorRef.current) setStatus('disconnected');
      }, CONNECT_TIMEOUT_MS);
      // Only on a fresh connect: re-parsing the cached deck (with its icons) on every retry while the PC is away exhausts memory.
      if (!retrying) void Storage.getItem(`${DECK_CACHE_KEY}.${connectionId(next)}`).then((saved) => {
        if (socketRef.current !== socket || !saved) return;
        try {
          const cached: unknown = JSON.parse(saved);
          if (validDeckConfig(cached)) setDeckConfig((current) => current && current.revision > cached.revision ? current : cached);
        } catch {
          void Storage.removeItem(`${DECK_CACHE_KEY}.${connectionId(next)}`);
        }
      });
      socket.onopen = () => {
        opened = true;
        clearTimeout(giveUp);
        void Promise.all([legacyDeckForPairing(next), Storage.getItem(`${DEVICE_SELECTION_KEY}.${connectionId(next)}`), phoneIdentity()]).then(([legacyDeck, savedSelection, identity]) => {
          let selection: { profileId: string; pageId: string } | null = null;
          try {
            const parsed = savedSelection ? JSON.parse(savedSelection) as Partial<{ profileId: string; pageId: string }> : null;
            if (typeof parsed?.profileId === 'string' && typeof parsed.pageId === 'string') selection = { profileId: parsed.profileId, pageId: parsed.pageId };
          } catch { void Storage.removeItem(`${DEVICE_SELECTION_KEY}.${connectionId(next)}`); }
          if (socketRef.current === socket) socket.send(JSON.stringify({ type: 'authenticate', token: next.token, protocolVersion: 2, legacyDeckAvailable: Boolean(legacyDeck), supportsIndependentNavigation: true, ...identity, ...(selection ? { selectedProfileId: selection.profileId, selectedPageId: selection.pageId } : {}), ...(legacyDeck ? { legacySourceId: legacyDeck.sourceId } : {}) }));
          else socket.close();
        }).catch(async () => {
          // Whatever failed above, the PC still needs to know which phone this is, or it shows the shared deck.
          const identity = await phoneIdentity().catch(() => null);
          if (socketRef.current === socket) socket.send(JSON.stringify({ type: 'authenticate', token: next.token, protocolVersion: 2, supportsIndependentNavigation: true, ...(identity ?? {}) }));
        });
      };
      socket.onmessage = async (event) => {
        if (socketRef.current !== socket || typeof event.data !== 'string') return;
        try {
          const message = JSON.parse(event.data) as { type?: string; name?: string; message?: string; state?: unknown; ok?: boolean; reason?: string; error?: unknown; requestId?: string; sourceId?: string; volumePercent?: unknown; done?: unknown; game?: unknown; level?: unknown; app?: unknown; muted?: unknown; icon?: unknown; windows?: unknown; enabled?: unknown; messages?: unknown; steps?: unknown };
          countMessage(message.type ?? 'unknown');
          if (message.type === 'ready') {
            // Connected plainly to a PC that can encrypt (it was still starting, say): switch over, once.
            if (!encrypted && (message as { encryption?: unknown }).encryption === true && !upgradedRef.current.has(next.token) && prepareEncryptedSocket(next.token)) {
              upgradedRef.current.add(next.token);
              openConnectionRef.current?.(next, true);
              return;
            }
            // The PC's own name for itself replaces whatever the pairing saved (often its IP address).
            const pcName = typeof message.name === 'string' ? message.name.trim() : '';
            const secure = encrypted || secured;
            if (encrypted) securedRef.current.add(next.token);
            if ((pcName && pcName !== next.deviceName) || (secure && !next.secure)) {
              const renamed = { ...next, deviceName: pcName || next.deviceName, ...(secure ? { secure } : {}) };
              setConnection((current) => current && connectionId(current) === connectionId(next) ? renamed : current);
              void persistPairedDevices(pairedDevicesRef.current.map((device) => connectionId(device) === connectionId(next) ? renamed : device));
              void SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(renamed));
            }
            reconnectAttemptRef.current = 0;
            unauthorizedRef.current = false;
            authenticatedRef.current = true;
            setStatus('connected');
            if (widgetSurfaceRef.current) socket.send(JSON.stringify({ type: 'widget_surface', surface: widgetSurfaceRef.current }));
            // In the background the PC sends nothing (see the AppState effect in this provider).
            if (AppState.currentState !== 'active') socket.send(JSON.stringify({ type: 'set_streaming', active: false }));
            // The PC samples only the readings the stats widgets on screen show.
            setWallpaperSender((message) => { if (socketRef.current === socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); });
            setLookSender((message) => { if (socketRef.current === socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); });
            setClipboardSender((message) => { if (socketRef.current === socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); });
            setServiceSender((message) => { if (socketRef.current === socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message)); });
            setPcStatsSender((needs) => { if (socketRef.current === socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'pc_stats_subscribe', needs })); });
          }
          if (message.type === 'playback_state' && typeof message.state === 'string' && ['playing', 'paused', 'stopped', 'unavailable'].includes(message.state)) {
            // This check runs every 500 ms (100 ms after a control), faster than the media state, so
            // it also updates Now Playing's play/pause.
            const settled = settlePlayback(message.state as PlaybackState);
            if (settled) {
              setPlaybackState(settled);
              setMediaState((current) => current.playbackState === settled || current.playbackState === 'unavailable' ? current : { ...current, playbackState: settled });
            }
          }
          if (message.type === 'media_players') {
            const parsed = parsePlayers(message);
            if (parsed) setMediaPlayers(parsed);
          }
          if (message.type === 'media_state') {
            const state = message.state;
            if (!state || typeof state !== 'object' || Array.isArray(state)) {
              setMediaState(EMPTY_MEDIA_STATE);
            } else {
              const value = state as Record<string, unknown>;
              const text = (key: string, max: number) => typeof value[key] === 'string' && value[key].length > 0 && value[key].length <= max ? value[key] as string : undefined;
              const number = (key: string) => typeof value[key] === 'number' && Number.isFinite(value[key]) && (value[key] as number) >= 0 && (value[key] as number) <= 86_400_000 ? value[key] as number : undefined;
              const playback = value.playbackState;
              const artwork = text('artworkDataUrl', 2_800_000);
              const reported: PlaybackState = typeof playback === 'string' && ['playing', 'paused', 'stopped', 'unavailable'].includes(playback) ? playback as PlaybackState : 'unavailable';
              const settled = settlePlayback(reported);
              setMediaState((current) => ({
                sourceAppId: text('sourceAppId', 256),
                sourceName: text('sourceName', 64),
                title: text('title', 512),
                artist: text('artist', 512),
                album: text('album', 512),
                playbackState: settled ?? current.playbackState,
                positionMs: number('positionMs'),
                durationMs: number('durationMs'),
                volumePercent: typeof value.volumePercent === 'number' && Number.isFinite(value.volumePercent) && value.volumePercent >= 0 && value.volumePercent <= 100 ? Math.round(value.volumePercent) : undefined,
                muted: typeof value.muted === 'boolean' ? value.muted : undefined,
                canSeek: value.canSeek === true,
                playbackRate: playbackRate(value.playbackRate),
                receivedAt: Date.now(),
                artworkDataUrl: artwork && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(artwork) ? artwork : undefined,
              }));
            }
          }
          if (message.type === 'claude_sessions') setClaudeSessions(readClaudeSessions((message as { sessions?: unknown }).sessions));
          if (message.type === 'claude_usage') setClaudeUsage(readClaudeUsage((message as { usage?: unknown }).usage));
          if (message.type === 'ai_agents') setAiAgents(readAiAgents((message as { view?: unknown }).view));
          if (message.type === 'ring') {
            setRinging(true);
            Alert.alert('Your PC is looking for this phone', undefined, [{ text: 'Stop ringing', onPress: () => setRinging(false) }], { onDismiss: () => setRinging(false) });
          }
          if (message.type === 'app_tint') setAppTint((message as { color?: unknown }).color);
          if (message.type === 'alert') showPhoneAlert(message as { level?: unknown; text?: unknown });
          if (message.type === 'pet_context') setPetWorld({ game: typeof message.game === 'string' && message.game.length <= 64 ? message.game : null });
          if (message.type === 'pc_stats') receivePcStats(message as { history?: unknown; stats?: unknown });
          if (message.type === 'services' || message.type === 'service') receiveServices(message as { type?: string; services?: unknown; id?: unknown; data?: unknown });
          if (message.type === 'clipboard') receiveClipboard(message as { supported?: unknown; items?: unknown });
          if (message.type === 'wallpaper') receiveWallpapers(message as { supported?: unknown; installed?: unknown; items?: unknown; displays?: unknown; current?: unknown; color?: unknown });
          if (message.type === 'wallpaper_thumb') receiveWallpaperThumb(message as { id?: unknown; data?: unknown });
          if (message.type === 'wallpaper_result') receiveWallpaperResult(message as { id?: unknown; ok?: unknown; error?: unknown });
          if (message.type === 'wallpaper_backdrop') receiveWallpaperBackdrop(message as { id?: unknown; data?: unknown; sharp?: unknown });
          if (message.type === 'clipboard_result') receiveClipboardResult(message as { id?: unknown; ok?: unknown; error?: unknown });
          if (message.type === 'media_progress') {
            const progress = message as { playbackState?: unknown; positionMs?: unknown; durationMs?: unknown; volumePercent?: unknown; muted?: unknown; playbackRate?: unknown };
            const finiteTime = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 86_400_000 ? value : undefined;
            setMediaState((current) => ({
              ...current,
              playbackState: typeof progress.playbackState === 'string' && ['playing', 'paused', 'stopped', 'unavailable'].includes(progress.playbackState) ? settlePlayback(progress.playbackState as PlaybackState) ?? current.playbackState : current.playbackState,
              positionMs: finiteTime(progress.positionMs),
              durationMs: finiteTime(progress.durationMs),
              playbackRate: playbackRate(progress.playbackRate),
              receivedAt: Date.now(),
              muted: typeof progress.muted === 'boolean' ? progress.muted : current.muted,
              volumePercent: typeof progress.volumePercent === 'number' && Number.isFinite(progress.volumePercent) && progress.volumePercent >= 0 && progress.volumePercent <= 100 ? Math.round(progress.volumePercent) : current.volumePercent,
            }));
          }
          if (message.type === 'level' && message.requestId) {
            const level = message.level;
            levelRepliesRef.current.get(message.requestId)?.({
              level: typeof level === 'number' && Number.isInteger(level) && level >= 0 && level <= 100 ? level : null,
              app: typeof message.app === 'string' && message.app.length <= 64 ? message.app : undefined,
              muted: typeof message.muted === 'boolean' ? message.muted : undefined,
              icon: typeof message.icon === 'string' && message.icon.startsWith('data:image/png;base64,') && message.icon.length < 80_000 ? message.icon : undefined,
            });
            levelRepliesRef.current.delete(message.requestId);
          }
          if (message.type === 'productivity' && message.requestId) {
            productivityRepliesRef.current.get(message.requestId)?.({ ok: message.ok === true, data: (message as { data?: unknown }).data, error: typeof message.error === 'string' ? message.error.slice(0, 200) : undefined });
            productivityRepliesRef.current.delete(message.requestId);
          }
          if (message.type === 'claude_conversation' && message.requestId) {
            const list = (value: unknown, max: number): Record<string, unknown>[] => Array.isArray(value) ? value.slice(-max).filter((item) => item && typeof item === 'object') : [];
            const str = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : undefined;
            const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
            conversationRepliesRef.current.get(message.requestId)?.({
              enabled: message.enabled === true,
              messages: list(message.messages, 30).flatMap((item) => (item.role === 'user' || item.role === 'assistant') && typeof item.text === 'string' ? [{ role: item.role, text: item.text.slice(0, 4100), at: num(item.at) }] : []),
              steps: list(message.steps, 12).flatMap((item) => typeof item.tool === 'string' ? [{ tool: item.tool.slice(0, 80), detail: str(item.detail, 120), at: num(item.at), running: item.running === true }] : []),
            });
            conversationRepliesRef.current.delete(message.requestId);
          }
          if (message.type === 'windows' && message.requestId) {
            const list: unknown[] = Array.isArray(message.windows) ? message.windows.slice(0, 24) : [];
            windowRepliesRef.current.get(message.requestId)?.(list.flatMap((item) => {
              const { id, app, title, icon } = (item ?? {}) as Record<string, unknown>;
              if (typeof id !== 'string' || !/^\d{1,20}$/.test(id) || typeof app !== 'string' || app.length > 64 || typeof title !== 'string') return [];
              return [{ id, app, title: title.slice(0, 200), icon: typeof icon === 'string' && icon.startsWith('data:image/png;base64,') && icon.length < 80_000 ? icon : undefined }];
            }));
            windowRepliesRef.current.delete(message.requestId);
          }
          if (message.requestId && askRepliesRef.current.has(message.requestId)) {
            askRepliesRef.current.get(message.requestId)?.(message as Record<string, unknown>);
            askRepliesRef.current.delete(message.requestId);
          }
          if (message.type === 'signature_result') {
            signatureReplyRef.current?.(message.ok ? null : typeof message.error === 'string' ? message.error : 'Could not paste the signature');
            signatureReplyRef.current = null;
          }
          if (message.type === 'voice_result' && message.requestId) {
            const text = message.ok ? typeof message.done === 'string' ? message.done : 'Done' : typeof message.error === 'string' ? message.error : 'The PC could not do that';
            voiceRepliesRef.current.get(message.requestId)?.({ ok: Boolean(message.ok), text });
          }
          if (message.type === 'edit_result' && message.requestId) {
            const error = message.ok ? null : message.error === 'stale_revision' ? 'The deck changed on the PC. Try again.' : message.error === 'unknown_template' || message.error === 'unknown_profile' ? 'The PC does not have that. Update Open Dock on the PC.' : typeof message.error === 'string' ? message.error : 'The PC could not save that button';
            editRepliesRef.current.get(message.requestId)?.(error);
          }
          if (message.type === 'action_result' && message.requestId) settleButton(message.requestId);
          if (message.type === 'action_result' && message.requestId && pendingRequestsRef.current.delete(message.requestId)) {
            const reason = message.reason;
            setActionError(message.ok ? null : reason === 'accessibility_permission_required' || reason === 'app_launch_failed' || reason === 'stale_revision' || reason === 'unknown_button' ? reason : 'control_failed');
          }
          if (message.type === 'deck_snapshot') {
            const snapshot = JSON.parse(event.data) as { protocolVersion?: number; config?: unknown; independentNavigation?: boolean; selection?: { profileId?: string; pageId?: string } };
            const config = snapshot.config;
            if (snapshot.protocolVersion === 2 && validDeckConfig(config)) {
              setDeckConfig(config);
              const selectedProfile = config.profiles.find((profile) => profile.id === snapshot.selection?.profileId) ?? config.profiles.find((profile) => profile.id === config.activeProfileId);
              const selectedPage = selectedProfile?.pages.find((page) => page.id === snapshot.selection?.pageId) ?? selectedProfile?.pages.find((page) => page.id === selectedProfile.activePageId);
              setIndependentNavigation(snapshot.independentNavigation === true);
              setSelectedProfileId(selectedProfile?.id ?? null);
              setSelectedPageId(selectedPage?.id ?? null);
              if (snapshot.independentNavigation === true && selectedProfile && selectedPage) {
                void Storage.setItem(`${DEVICE_SELECTION_KEY}.${connectionId(next)}`, JSON.stringify({ profileId: selectedProfile.id, pageId: selectedPage.id }));
              }
              void Storage.setItem(`${DECK_CACHE_KEY}.${connectionId(next)}`, JSON.stringify(config));
              void SecureStore.getItemAsync(LEGACY_SOURCE_KEY).then((sourceId) => {
                if (sourceId && config.profiles.some((profile) => profile.id === `import-${sourceId}`)) {
                  return SecureStore.setItemAsync(`${LEGACY_IMPORTED_KEY}.${connectionId(next)}`, 'true');
                }
              }).catch(() => {});
            } else {
              setStatus('error');
            }
          }
          if (message.type === 'legacy_deck_request' && message.sourceId) {
            void legacyDeckForPairing(next).then((legacyDeck) => {
              if (legacyDeck && legacyDeck.sourceId === message.sourceId && socketRef.current === socket) {
                socket.send(JSON.stringify({ type: 'legacy_deck', legacyDeck }));
              }
            });
          }
          if (message.type === 'error' && message.message === 'unauthorized') {
            // Not final: the PC also says this to a message that arrives before the key, or while it starts up.
            // Keep trying slowly, so a pairing the PC takes back shows as an error but a hiccup heals itself.
            unauthorizedRef.current = true;
            setStatus('error');
            socket.close();
          }
          if (message.type === 'error' && message.message === 'update_required') {
            shouldReconnectRef.current = false;
            terminalErrorRef.current = true;
            setProtocolError('Update the Open Dock desktop app to connect to this phone app.');
            setStatus('error');
            socket.close();
          }
        } catch {
          setStatus('error');
        }
      };
      socket.onerror = () => {
        if (socketRef.current === socket) setStatus('error');
      };
      socket.onclose = (event) => {
        clearTimeout(giveUp);
        if (socketRef.current !== socket) return;
        socketRef.current = null;
        if (encrypted && !opened) {
          // The PC (or something posing as it) does not have this pairing key: never offer it the key over a plain link.
          if (event.reason?.includes('opendock-unpaired')) unauthorizedRef.current = true;
          else if (!secured && shouldReconnectRef.current) {
            plainNextRef.current = true;
            openConnectionRef.current?.(next, true);
            return;
          }
        }
        setPcStatsSender(null);
        setClipboardSender(null);
        setServiceSender(null);
        setWallpaperSender(null); setLookSender(null);
        pendingRequestsRef.current.clear();
        if (shouldReconnectRef.current) retry();
        else if (!terminalErrorRef.current) setStatus('disconnected');
      };
    } catch {
      socketRef.current = null;
      setStatus('error');
      retry();
    }
  }, [persistPairedDevices]);

  useEffect(() => {
    openConnectionRef.current = openConnection;
    return () => { openConnectionRef.current = null; };
  }, [openConnection]);

  // On Wi-Fi, check now and then whether a USB cable is in (the PC keeps an adb reverse tunnel up while it is) and move to it.
  useEffect(() => {
    if (Platform.OS !== 'android' || status !== 'connected' || !connection || connection.transport === 'usb') return;
    const target = connection;
    const timer = setInterval(() => {
      const probe = new WebSocket(websocketUrl({ ...target, transport: 'usb' }, target.secure === true && prepareEncryptedSocket(target.token)));
      const done = setTimeout(() => probe.close(), 2000);
      probe.onopen = () => {
        clearTimeout(done);
        probe.close();
        if (shouldReconnectRef.current) openConnectionRef.current?.({ ...target, transport: 'usb' }, true);
      };
      probe.onerror = () => clearTimeout(done);
    }, USB_PROBE_MS);
    return () => clearInterval(timer);
  }, [status, connection]);

  useEffect(() => {
    let active = true;
    const restore = async () => {
      const pairedValue = await SecureStore.getItemAsync(PAIRED_KEY);
      if (pairedValue) {
        try {
          const savedDevices = JSON.parse(pairedValue) as PcConnection[];
          if (Array.isArray(savedDevices)) {
            const validDevices = savedDevices.filter((device) => device && typeof device.host === 'string' && device.host && Number.isInteger(device.port) && typeof device.token === 'string' && device.token);
            pairedDevicesRef.current = validDevices;
            setPairedDevices(validDevices);
          }
        } catch {
          void SecureStore.deleteItemAsync(PAIRED_KEY);
        }
      }
      const saved = await SecureStore.getItemAsync(STORAGE_KEY);
      const legacy = saved ? null : await SecureStore.getItemAsync(LEGACY_STORAGE_KEY);
      const value = saved ?? legacy;
      if (!active || !value) return;
      try {
        const parsed = JSON.parse(value) as PcConnection;
        if (parsed.host && parsed.port && parsed.token) {
          if (legacy) {
            await SecureStore.setItemAsync(STORAGE_KEY, legacy);
            await SecureStore.deleteItemAsync(LEGACY_STORAGE_KEY);
          }
          if (!active) return;
          const device = { ...parsed, deviceName: parsed.deviceName || parsed.host };
          void persistPairedDevices([device, ...pairedDevicesRef.current.filter((item) => connectionId(item) !== connectionId(device))]);
          openConnection(device);
        }
      } catch {
        void SecureStore.deleteItemAsync(STORAGE_KEY);
        void SecureStore.deleteItemAsync(LEGACY_STORAGE_KEY);
      }
    };
    void restore().finally(() => restored.done());
    return () => {
      active = false;
      shouldReconnectRef.current = false;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [openConnection, persistPairedDevices, restored]);

  const connect = useCallback(async (next: PcConnection) => {
    await restored.promise;
    const device = { ...next, deviceName: next.deviceName?.trim() || next.host };
    openConnection(device);
    const updated = [device, ...pairedDevicesRef.current.filter((item) => connectionId(item) !== connectionId(device))];
    await Promise.all([
      persistPairedDevices(updated),
      SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(device)),
    ]);
  }, [openConnection, persistPairedDevices, restored]);

  const disconnect = useCallback(async () => {
    pendingRequestsRef.current.clear();
    shouldReconnectRef.current = false;
    terminalErrorRef.current = false;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
    const socket = socketRef.current;
    socketRef.current = null;
    socket?.close(1000, 'Disconnected by user');
    setConnection(null);
    setStatus('disconnected');
    setPlaybackState('unavailable');
    setMediaPlayers(null);
    lastReportedPlaybackRef.current = null;
    setMediaState(EMPTY_MEDIA_STATE);
    setIndependentNavigation(false);
    setSelectedProfileId(null);
    setSelectedPageId(null);
    setActionError(null);
    await SecureStore.deleteItemAsync(STORAGE_KEY);
  }, []);

  const removePairedDevice = useCallback(async (id: string) => {
    if (connection && connectionId(connection) === id) await disconnect();
    await persistPairedDevices(pairedDevicesRef.current.filter((device) => connectionId(device) !== id));
  }, [connection, disconnect, persistPairedDevices]);

  const sendRequest = useCallback((type: string, idField: string, id: string | number, extra?: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN || !deckConfig) return false;
    setActionError(null);
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    pendingRequestsRef.current.add(requestId);
    if (type === 'invoke_button' && typeof id === 'string') {
      buttonRequestsRef.current.set(requestId, id);
      setBusyButtons(new Set(buttonRequestsRef.current.values()));
      // A dropped answer must not leave the ring spinning.
      setTimeout(() => settleButton(requestId), 30_000);
    }
    try {
      socket.send(JSON.stringify({ type, requestId, revision: deckConfig.revision, [idField]: id, ...extra }));
    } catch {
      settleButton(requestId);
      pendingRequestsRef.current.delete(requestId);
      setActionError('control_failed');
      return false;
    }
    return true;
  }, [deckConfig, settleButton, status]);
  // Shows a play/pause press immediately; the PC's report confirms it (see settlePlayback).
  const showPlayPausePressed = useCallback(() => {
    const now = playbackRef.current;
    if (now === 'unavailable') return;
    const next: PlaybackState = now === 'playing' ? 'paused' : 'playing';
    expectedPlaybackRef.current = { state: next, until: Date.now() + 1500 };
    setPlaybackState(next);
    setMediaState((current) => ({ ...current, playbackState: next, positionMs: livePositionMs(current), receivedAt: Date.now() }));
    // If the PC has not confirmed the press by then, go back to what it last reported.
    if (expiryTimerRef.current) clearTimeout(expiryTimerRef.current);
    expiryTimerRef.current = setTimeout(() => {
      expiryTimerRef.current = null;
      const result = expire(expectedPlaybackRef.current, lastReportedPlaybackRef.current, Date.now());
      if (result.expected === expectedPlaybackRef.current) return;
      expectedPlaybackRef.current = result.expected;
      const back = result.show;
      if (back) {
        setPlaybackState(back);
        setMediaState((current) => ({ ...current, playbackState: back, positionMs: livePositionMs(current), receivedAt: Date.now() }));
      }
    }, 1600);
  }, []);
  // Taps made while the link is down for a moment, sent once it is back. Older ones are dropped: a key that
  // fires half a minute after you pressed it is worse than one that did nothing.
  const queuedTapsRef = useRef<{ id: string; longPress: boolean; at: number }[]>([]);
  useEffect(() => {
    if (status !== 'connected' || !deckConfig || !queuedTapsRef.current.length) return;
    const taps = queuedTapsRef.current.splice(0);
    for (const tap of taps) if (Date.now() - tap.at < 15_000) sendRequest('invoke_button', 'buttonId', tap.id, tap.longPress ? { longPress: true } : undefined);
  }, [status, deckConfig, sendRequest]);
  const sendButton = useCallback((buttonId: string, longPress = false) => {
    if (status === 'connecting') {
      if (queuedTapsRef.current.length < 10) queuedTapsRef.current.push({ id: buttonId, longPress, at: Date.now() });
      return true;
    }
    const sent = sendRequest('invoke_button', 'buttonId', buttonId, longPress ? { longPress: true } : undefined);
    if (sent && !longPress && deckConfig && isPlayPauseButton(deckConfig, buttonId)) showPlayPausePressed();
    return sent;
  }, [sendRequest, deckConfig, showPlayPausePressed, status]);
  const sendMediaCommand = useCallback((command: DeckMediaCommand) => {
    const sent = sendRequest('invoke_media_command', 'command', command);
    if (sent && command === 'play_pause') showPlayPausePressed();
    return sent;
  }, [sendRequest, showPlayPausePressed]);
  const sendSystemVolume = useCallback((volumePercent: number) => sendRequest('set_system_volume', 'volumePercent', Math.round(Math.max(0, Math.min(100, volumePercent)))), [sendRequest]);
  const sendAppVolume = useCallback((app: string, level: number) => sendRequest('set_app_volume', 'app', app, { level: Math.round(Math.max(0, Math.min(100, level))) }), [sendRequest]);
  const levelRepliesRef = useRef(new Map<string, (reply: LevelReply) => void>());
  const sendLevel = useCallback((target: string, level: number) => sendRequest('set_level', 'target', target, { level: Math.round(Math.max(0, Math.min(100, level))) }), [sendRequest]);
  const toggleMute = useCallback((target: string) => sendRequest('toggle_mute', 'target', target), [sendRequest]);
  const requestLevel = useCallback((target: string, icon = false) => new Promise<LevelReply>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return resolve({ level: null });
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    levelRepliesRef.current.set(requestId, resolve);
    // Older PCs never answer.
    setTimeout(() => { if (levelRepliesRef.current.delete(requestId)) resolve({ level: null }); }, 4000);
    try { socket.send(JSON.stringify({ type: 'get_level', requestId, target, icon })); } catch { levelRepliesRef.current.delete(requestId); resolve({ level: null }); }
  }), [status]);
  const askRepliesRef = useRef(new Map<string, (reply: Record<string, unknown> | null) => void>());
  const ask = useCallback((type: string, payload: Record<string, unknown> = {}, timeoutMs = 5000) => new Promise<Record<string, unknown> | null>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) { resolve(null); return; }
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    askRepliesRef.current.set(requestId, resolve);
    // Older PCs never answer.
    setTimeout(() => { if (askRepliesRef.current.delete(requestId)) resolve(null); }, timeoutMs);
    try { socket.send(JSON.stringify({ ...payload, type, requestId })); } catch { askRepliesRef.current.delete(requestId); resolve(null); }
  }), [status]);
  const pcAddress = connection ? `${connection.host}:${connection.port}` : null;
  const windowRepliesRef = useRef(new Map<string, (reply: OpenWindow[] | null) => void>());
  const listWindows = useCallback((known: string[]) => new Promise<OpenWindow[] | null>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return resolve(null);
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    windowRepliesRef.current.set(requestId, resolve);
    // Older PCs never answer.
    setTimeout(() => { if (windowRepliesRef.current.delete(requestId)) resolve(null); }, 5000);
    try { socket.send(JSON.stringify({ type: 'list_windows', requestId, known: known.slice(0, 64) })); } catch { windowRepliesRef.current.delete(requestId); resolve(null); }
  }), [status]);
  const focusWindow = useCallback((id: string) => sendRequest('focus_window', 'id', Number(id)), [sendRequest]);
  const productivityRepliesRef = useRef(new Map<string, (reply: ProductivityReply | null) => void>());
  const productivity = useCallback((request: ProductivityRequest) => new Promise<ProductivityReply | null>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) { resolve(null); return; }
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    productivityRepliesRef.current.set(requestId, resolve);
    // Ending a service or a task can take a while; older PCs never answer.
    setTimeout(() => { if (productivityRepliesRef.current.delete(requestId)) resolve(null); }, 30_000);
    try { socket.send(JSON.stringify({ type: 'productivity', requestId, face: request.face, op: request.op ?? '', id: request.id ?? '', value: request.value ?? null })); } catch { productivityRepliesRef.current.delete(requestId); resolve(null); }
  }), [status]);
  const conversationRepliesRef = useRef(new Map<string, (reply: ClaudeConversation | null) => void>());
  const claudeConversation = useCallback((sessionId: string) => new Promise<ClaudeConversation | null>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) { resolve(null); return; }
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    conversationRepliesRef.current.set(requestId, resolve);
    setTimeout(() => { if (conversationRepliesRef.current.delete(requestId)) resolve(null); }, 5000);
    try { socket.send(JSON.stringify({ type: 'claude_conversation', requestId, id: sessionId })); } catch { conversationRepliesRef.current.delete(requestId); resolve(null); }
  }), [status]);
  const answerClaude = useCallback((askId: string, answer?: string) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return false;
    try { socket.send(JSON.stringify({ type: 'claude_answer', askId, answer: answer?.slice(0, 4000) })); return true; } catch { return false; }
  }, [status]);
  const decideClaude = useCallback((askId: string, allow: boolean) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return false;
    try { socket.send(JSON.stringify({ type: 'claude_decide', askId, allow })); return true; } catch { return false; }
  }, [status]);
  const sendBrightness = useCallback((level: number) => sendRequest('set_brightness', 'level', Math.round(Math.max(0, Math.min(100, level)))), [sendRequest]);
  const seekMedia = useCallback((positionMs: number) => sendRequest('seek_media', 'positionMs', Math.round(Math.max(0, positionMs))), [sendRequest]);
  const selectMediaPlayer = useCallback((playerId: string | null) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify({ type: 'select_media_player', playerId }));
      return true;
    } catch {
      return false;
    }
  }, [status]);
  // Without the PC, the phone still moves through its saved copy of the deck; the PC's next snapshot takes over again.
  const navigateLocally = useCallback((profileId: string | null, pageId: string | null) => {
    const profile = deckConfig?.profiles.find((item) => profileId ? item.id === profileId : item.pages.some((page) => page.id === pageId));
    if (!deckConfig || !profile) return false;
    const page = pageId ?? profile.activePageId;
    setDeckConfig({ ...deckConfig, activeProfileId: profile.id, profiles: deckConfig.profiles.map((item) => item.id === profile.id ? { ...item, activePageId: page } : item) });
    setSelectedProfileId(profile.id);
    setSelectedPageId(page);
    return true;
  }, [deckConfig]);
  const selectProfile = useCallback((profileId: string) => sendRequest('select_profile', 'profileId', profileId) || (status !== 'connected' && navigateLocally(profileId, null)), [sendRequest, navigateLocally, status]);
  const selectPage = useCallback((pageId: string) => sendRequest('select_page', 'pageId', pageId) || (status !== 'connected' && navigateLocally(null, pageId)), [sendRequest, navigateLocally, status]);
  // Tells the desktop how big the phone's widget area is, so its Now Playing preview matches.
  // The latest value is resent after every reconnect.
  const reportWidgetSurface = useCallback((surface: WidgetSurface) => {
    const previous = widgetSurfaceRef.current;
    if (previous && (Object.keys(surface) as (keyof WidgetSurface)[]).every((key) => previous[key] === surface[key])) return;
    widgetSurfaceRef.current = surface;
    const socket = socketRef.current;
    if (status === 'connected' && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'widget_surface', surface }));
  }, [status]);

  const sendPointer = useCallback((event: PointerEvent) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return false;
    try {
      socket.send(JSON.stringify({ type: 'pointer', event }));
      return true;
    } catch {
      return false;
    }
  }, [status]);

  const sendSignature = useCallback((strokes: [number, number][][]) => new Promise<string | null>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return resolve('Connect to your PC first');
    signatureReplyRef.current?.('Replaced by a newer signature');
    const timer = setTimeout(() => { if (signatureReplyRef.current === reply) { signatureReplyRef.current = null; resolve('The PC did not answer'); } }, 15_000);
    const reply = (error: string | null) => { clearTimeout(timer); resolve(error); };
    signatureReplyRef.current = reply;
    try {
      socket.send(JSON.stringify({ type: 'signature', strokes }));
    } catch {
      signatureReplyRef.current = null;
      reply('Could not reach the PC');
    }
  }), [status]);

  const editButton = useCallback((edit: { pageId: string; folderId?: string; button?: DeckButton; removeId?: string; moveId?: string; moveTo?: string; moveCell?: [number, number] }) => new Promise<string | null>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN || !deckConfig) return resolve('Connect to your PC first');
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const replies = editRepliesRef.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = (error: string | null) => { clearTimeout(timer); replies.delete(requestId); resolve(error); };
    timer = setTimeout(() => reply('The PC did not answer'), 10_000);
    replies.set(requestId, reply);
    try {
      socket.send(JSON.stringify({ type: 'edit_button', requestId, revision: deckConfig.revision, ...edit }));
    } catch {
      reply('Could not reach the PC');
    }
  }), [deckConfig, status]);

  const changeDeck = useCallback((change: object) => new Promise<{ error?: string }>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN || !deckConfig) return resolve({ error: 'Connect to your PC first' });
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const replies = editRepliesRef.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = (error: string | null) => { clearTimeout(timer); replies.delete(requestId); resolve(error ? { error } : {}); };
    // A PC too old to know the message ignores it, so say what would fix that.
    timer = setTimeout(() => reply('No answer. Update Open Dock on the PC'), 10_000);
    replies.set(requestId, reply);
    try {
      socket.send(JSON.stringify({ ...change, requestId, revision: deckConfig.revision }));
    } catch {
      reply('Could not reach the PC');
    }
  }), [deckConfig, status]);
  const addTemplate = useCallback((profileId: string, template: string) => changeDeck({ type: 'add_template', profileId, template }), [changeDeck]);
  const setSmartDock = useCallback((profileId: string, enabled: boolean) => changeDeck({ type: 'set_smart_dock', profileId, enabled }), [changeDeck]);

  const sendVoiceState = useCallback((listening: boolean, text: string) => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return;
    try { socket.send(JSON.stringify({ type: 'voice_state', listening, text })); } catch { /* the island is a nicety */ }
  }, []);

  const sendVoice = useCallback((text: string) => new Promise<{ ok: boolean; text: string }>((resolve) => {
    const socket = socketRef.current;
    if (status !== 'connected' || socket?.readyState !== WebSocket.OPEN) return resolve({ ok: false, text: 'Connect to your PC first' });
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const replies = voiceRepliesRef.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = (result: { ok: boolean; text: string }) => { clearTimeout(timer); replies.delete(requestId); resolve(result); };
    timer = setTimeout(() => reply({ ok: false, text: 'The PC did not answer' }), 10_000);
    replies.set(requestId, reply);
    try {
      socket.send(JSON.stringify({ type: 'voice_command', requestId, text }));
    } catch {
      reply({ ok: false, text: 'Could not reach the PC' });
    }
  }), [status]);

  return (
    <ConnectionContext.Provider value={{ addTemplate, setSmartDock, connection, pairedDevices, status, protocolError, playbackState, mediaPlayers, selectMediaPlayer, deckConfig, independentNavigation, selectedProfileId, selectedPageId, actionError, connect, disconnect, removePairedDevice, sendButton, sendMediaCommand, sendSystemVolume, sendBrightness, sendAppVolume, requestLevel, listWindows, busyButtons, focusWindow, claudeSessions, claudeUsage, aiAgents, decideClaude, answerClaude, claudeConversation, productivity, sendLevel, toggleMute, ask, pcAddress, seekMedia, selectProfile, selectPage, reportWidgetSurface, sendPointer, sendSignature, editButton, sendVoice, sendVoiceState }}>
      {children}
    </ConnectionContext.Provider>
  );
}

export function usePcConnection() {
  const value = useContext(ConnectionContext);
  if (!value) throw new Error('usePcConnection must be used inside ConnectionProvider');
  return value;
}
