import { useSyncExternalStore } from "react";
import { io } from "socket.io-client";
import { defaults, emptyMatch, merge } from "../../shared/model.mjs";
import type { KillfeedEvent, Match, Settings, Status } from "../types";
import { programFor } from "../hud/program";
import type { ListenProgram } from '../listen-in/types';
import type { ChatProgram } from '../listen-in/chat-types';
import { trackInputSave } from '../design/save-feedback';
import { errorText } from '../i18n/message';
import { receiveFinishedMap } from '../../shared/finished-map-cache.mjs';
import { receiveClientPreferences } from './client-preferences';

let transactionDepth = 0;
const pendingListeners = new Set<() => void>();
function transaction(update: () => void) {
  transactionDepth++;
  try { update(); }
  finally {
    if (--transactionDepth === 0) {
      const listeners = [...pendingListeners]; pendingListeners.clear();
      listeners.forEach(listener => listener());
    }
  }
}
function atom<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
      listeners.forEach((fn) => { if (transactionDepth) pendingListeners.add(fn); else fn(); });
    },
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
export const settingsStore = atom<Settings>(defaults as Settings);
export const matchStore = atom<Match>(emptyMatch() as Match);
export const gsiStore = atom<Record<string, unknown>>({});
export const finishedMapStore = atom<Map<string, NonNullable<Match['finishedMap']>>>(new Map());
export const useFinishedMaps = () => useSyncExternalStore(finishedMapStore.subscribe, finishedMapStore.get);
export const useGsi = () => useSyncExternalStore(gsiStore.subscribe, gsiStore.get);
export type VoiceActivity = Record<string, { speaking: boolean; team: 'A' | 'B'; level: number }>;
export const voiceStore = atom<VoiceActivity>({});
export const useVoice = () => useSyncExternalStore(voiceStore.subscribe, voiceStore.get);
export const listenInStore = atom<ListenProgram | null>(null);
export const useListenIn = () => useSyncExternalStore(listenInStore.subscribe, listenInStore.get);
export const chatDisplayStore = atom<ChatProgram | null>(null);
export const useChatDisplay = () => useSyncExternalStore(chatDisplayStore.subscribe, chatDisplayStore.get);
const hudStore = atom<Match>(emptyMatch() as Match);
let hudSignature = "";
function receiveMatch(match: Match) {
  matchStore.set(match);
  // Position-only packets never rerender React HUD or control panels.
  const signature = programFor(match)?.revision ?? '';
  if (!signature || signature !== hudSignature) {
    hudSignature = signature;
    hudStore.set(match);
  }
}
export const statusStore = atom<Status>({
  mode: "live",
  connected: false,
  clients: 0,
  lastGsi: 0,
  packets: 0,
  uptime: 0,
  gsiPort: 3199,
});
export const connectionStore = atom(false);
export const hudOutputStore = atom(false);
export const useHudOutput = () => useSyncExternalStore(hudOutputStore.subscribe, hudOutputStore.get);
export const clientBackgroundStore = atom<string | null | undefined>(undefined);
export const useClientBackground = () => useSyncExternalStore(clientBackgroundStore.subscribe, clientBackgroundStore.get);
let editorSettings: Partial<Settings> | null = null;
let editorMatch = false;
let liveSettings = defaults as Settings;
// 画布、工作台、媒体和逻辑按整块覆盖，避免深度合并把草稿中删掉的条目带回预览。
function withEditorSettings(settings: Settings) {
  let next = editorSettings ? merge(settings, editorSettings) as Settings : settings;
  if (editorSettings?.canvas) next.canvas = editorSettings.canvas;
  if (editorSettings?.studio) next.studio = editorSettings.studio;
  if (editorSettings?.media) next.media = editorSettings.media;
  if (editorSettings?.logic) next.logic = editorSettings.logic;
  if (location.pathname === "/preview" && new URLSearchParams(location.search).get("editor") === "1") {
    next = { ...next, library: { ...next.library, players: next.library.players.map(player => ({ ...player, cameraUrl: "", cameraEnabled: false })) } };
  }
  return next;
}
// This override exists only inside the editor's same-origin preview iframe.
export function setEditorPreview(next: { settings?: Partial<Settings> | null; match?: Match; status?: Partial<Status>; gsi?: Record<string, unknown> }) {
  if (location.pathname !== "/preview" || new URLSearchParams(location.search).get("editor") !== "1") return;
  transaction(() => {
  if (next.settings !== undefined) { editorSettings = next.settings; settingsStore.set(withEditorSettings(liveSettings)); }
  if (next.match) { editorMatch = true; receiveMatch(next.match); connectionStore.set(true); }
  if (next.gsi) gsiStore.set(next.gsi);
  if (next.status) statusStore.set({ ...statusStore.get(), ...next.status });
  });
}
const eventsStore = atom<KillfeedEvent[]>([]);
export const useEvents = () =>
  useSyncExternalStore(eventsStore.subscribe, eventsStore.get);
// Settings/status are independent from the 10Hz position stream.
export const useSettings = () =>
  useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
export const useMatch = () =>
  useSyncExternalStore(hudStore.subscribe, hudStore.get);
export const useTeams = () => {
  const {teams} = useSettings(), {teamSides} = useMatch();
  return teamSides ? { A: { ...teams.A, side: teamSides.A }, B: { ...teams.B, side: teamSides.B } } : teams;
};
export const useStatus = () =>
  useSyncExternalStore(statusStore.subscribe, statusStore.get);
export const useConnection = () =>
  useSyncExternalStore(connectionStore.subscribe, connectionStore.get);
let socket: ReturnType<typeof io> | undefined;
let editorScene = "game";
export function setEditorScene(scene: string) {
  editorScene = scene;
  const { event, stage, teams, matchRules, broadcast, players, veto, canvas, logic, studio, focus, library, radar, output, media, visible, sponsors, announcement, mapScoreSync } = settingsStore.get();
  if (socket?.connected) socket.emit('editor:scene', { scene, event, stage, teams, matchRules, broadcast, players, veto, canvas, logic, studio, focus, library, radar, output, media, visible, sponsors, announcement, mapScoreSync });
}
const diagnosticsActive = atom(false);
export const diagnosticsRadar = { frames: 0, drawMs: null as number | null };
export const observeDiagnostics = (fn: (active: boolean) => void) => {
  fn(diagnosticsActive.get());
  return diagnosticsActive.subscribe(() => fn(diagnosticsActive.get()));
};
export function submitDiagnosticSample(sample: Record<string, number | string | null>) {
  if (diagnosticsActive.get() && socket?.connected) socket.volatile.emit('diagnostics:sample', sample);
}
export function connect({ control = false, editor = false, stateOnly = false }: { control?: boolean; editor?: boolean; stateOnly?: boolean } = {}) {
  if (socket) return;
  socket = io({ transports: ["websocket", "polling"], auth: { scope: stateOnly ? 'hud-state' : control ? "control" : editor ? "editor" : "output" } });
  socket.on('hud-output', (state: { enabled: boolean }) => hudOutputStore.set(editor || state?.enabled === true));
  if (control) socket.on('client-background', (value: string | null) => clientBackgroundStore.set(typeof value === 'string' && (!value || /^\/uploads\/[a-f0-9]{24,64}\.[a-z0-9]+$/i.test(value)) ? value : null));
  if (control) socket.on('client-preferences', receiveClientPreferences);
  socket.on("settings", (settings: Settings) => { liveSettings = settings; settingsStore.set(withEditorSettings(settings)); if (editor) setEditorScene(editorScene); });
  if (control) socket.on('work-copy-invalidated', (detail: { token: string }) => window.dispatchEvent(new CustomEvent('fluent-work-copy-invalidated', { detail })));
  socket.on("gsi", (raw: Record<string, unknown>) => { if (!editorMatch) gsiStore.set(raw); });
  socket.on('finished-map', snapshot => { if (!editorMatch) finishedMapStore.set(receiveFinishedMap(finishedMapStore.get(), snapshot)); });
  socket.on('voice', (activity: VoiceActivity) => voiceStore.set(activity));
  socket.on('listenin', (program: ListenProgram | null) => listenInStore.set(program));
  socket.on('chat-display', (program: ChatProgram | null) => chatDisplayStore.set(program));
  // 编辑器开始提供模拟帧后，比赛和状态快照都由预览维护，避免实时推送覆盖场景演示。
  socket.on("match", (match: Match) => { if (!editorMatch) receiveMatch(match); });
  socket.on("status", (status: Status) => { if (!editorMatch) statusStore.set(status); });
  socket.on("events", eventsStore.set);
  if (!control && !editor) socket.on("diagnostics:active", (active: boolean) => diagnosticsActive.set(active === true));
  if (editor) {
    socket.on("editor:frame", data => {
      setEditorPreview({ match: data.match, gsi: data.gsi, status: { connected: true, mode: "demo" } });
      if (data.events) eventsStore.set(data.events);
    });
  }
  socket.on("connect", () => { connectionStore.set(true); if (editor) setEditorScene(editorScene); });
  socket.on("disconnect", () => {
    // The editor's local simulation must stay mounted across live-output disconnects.
    if (!editor) hudOutputStore.set(false);
    voiceStore.set({});
    listenInStore.set(null);
    chatDisplayStore.set(null);
    diagnosticsActive.set(false);
    if (!editorMatch) { connectionStore.set(false); statusStore.set({ ...statusStore.get(), connected: false }); }
  });
}
export function disconnect() {
  hudOutputStore.set(false);
  voiceStore.set({});
  listenInStore.set(null);
  chatDisplayStore.set(null);
  socket?.disconnect(); socket = undefined;
  connectionStore.set(false);
  diagnosticsActive.set(false);
  receiveMatch(emptyMatch() as Match); gsiStore.set({}); finishedMapStore.set(new Map()); eventsStore.set([]);
}
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); this.name = 'ApiError'; }
}
export async function api<T = unknown>(
  url: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  return trackInputSave(method, async () => {
  const response = await fetch(`/api/${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw new ApiError(errorText(data.error || "请求失败"), response.status, data.code);
  return data as T;
  });
}
export async function patchSettings(patch: unknown) {
  return api<Settings>("settings", "PATCH", patch);
}
