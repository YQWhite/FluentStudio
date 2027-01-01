export type Side = "CT" | "T";
import type { CustomCanvasElement } from "../shared/canvas-elements.mjs";
import type { StudioConfig } from "../shared/studio-fields.mjs";
import type { GsiScan } from "./components/GsiInstallPrompt";
export type { StudioField, StudioFieldType, StudioSection, StudioValue, StudioConfig } from "../shared/studio-fields.mjs";
export type Vec = [number, number, number];
export type ProgramTransitionConfig = { style: "stinger" | "fade" | "cut"; durationMs: number; color: string; accent: string; logo: string };
export type ProgramScene = { id: string; name: string };
export type MatchResults = {
  durationMs: number | null;
  rounds: { round: number; winner: "A" | "B" | null; side: Side | null; reason: string }[];
  economy: { round: number; A: number | null; B: number | null }[];
  players: { id: string; name: string; team: "A" | "B"; kills: number; deaths: number; assists: number; rating: number | null }[];
};
export interface Team {
  name: string;
  short: string;
  logo: string;
  side: Side;
  color: string;
  series: number;
  roster?: string[];
  poolId?: string;
}
export interface Weapon {
  id?: string;
  name: string;
  type: string;
  active: boolean;
  ammo: number;
  reserve: number;
}
export interface Player {
  id: string;
  name: string;
  team: Side;
  teamKnown?: boolean;
  slot: number;
  hp: number;
  armor: number;
  helmet: boolean;
  money: number;
  flashed: number;
  smoked: number;
  burning: number;
  kills: number;
  deaths: number;
  assists: number;
  damage: number;
  equipValue: number | null;
  roundKills: number;
  defuse: boolean;
  position: Vec | null;
  forward: Vec | null;
  weapons: Weapon[];
}
export interface Grenade {
  id: string;
  owner: string;
  ownerSide?: Side | null;
  type: string;
  position: Vec | null;
  velocity?: Vec | null;
  detonated?: boolean;
  lifetime: number;
  effecttime: number;
  lifetimeKnown?: boolean;
  effecttimeKnown?: boolean;
  flames: Vec[];
}
export interface Match {
  map: string;
  round: number;
  roundIndex?: number;
  mapPhase?: string;
  providerId?: string;
  teamNames?: Record<Side, string>;
  teamSides?: { A: Side; B: Side };
  teamSideSource?: string;
  phase: string;
  countdown: number;
  clockAt: number;
  score: Record<Side, number>;
  roundDisplayScore?: { A: number; B: number };
  players: Player[];
  grenades: Grenade[];
  bombCarrier?: string | null;
  bomb: {
    state: string;
    position: Vec | null;
    countdown: number;
    player?: string;
    explosionEndsAt?: number;
    explosionDuration?: number;
    explosionEstimated?: boolean;
  } | null;
  observed: string;
  receivedAt: number;
  history: string[];
  winStreak?: { team: 'A' | 'B' | null; wins: number };
  hudExample?: string;
  winner: Side | null;
  roundState: string;
  teamStats: Record<Side, { losses: number | null; timeouts: number | null }>;
  mapSeries?: Settings["veto"];
  results?: MatchResults;
  finishedMapVersion?: string | null;
  finishedMap?: Pick<Match, 'map' | 'mapPhase' | 'phase' | 'score' | 'teamSides' | 'mapSeries' | 'results'> & {
    presentation: Pick<Settings, 'teams' | 'event' | 'stage' | 'veto' | 'matchRules'>;
  };
}
export interface PoolPlayer {
  steamId: string;
  isCoach?: boolean;
  name: string;
  realName: string;
  country: string;
  avatar: string;
  portrait?: string;
  avatarJsonUrl?: string;
  avatarJsonPath?: string;
  cameraUrl?: string;
  cameraEnabled?: boolean;
  lastSeenName?: string;
}
export interface PoolTeam {
  id: string;
  name: string;
  short: string;
  logo: string;
  color: string;
  roster: string[];
}
export interface Library {
  players: PoolPlayer[];
  teams: PoolTeam[];
}
export interface Settings {
  tournaments?: import('../shared/tournaments.mjs').TournamentCollection;
  studio?: StudioConfig;
  layoutLibrary?: { version: number; activeId: string | null; items: { id: string; name: string; createdAt: number; updatedAt: number; configuration: Partial<Settings> }[] };
  schemaVersion?: number;
  logic: import('../shared/canvas-logic.mjs').CanvasLogicConfig;
  media: import('../shared/media-control.mjs').MediaSettings;
  canvas: {
    version: number;
    nodes: Record<string, {
      binding?: import('../shared/canvas-elements.mjs').CanvasBinding;
      logic?: import('../shared/canvas-logic.mjs').CanvasNodeLogic;
      frame?: import('../shared/canvas-text-frame.mjs').CanvasTextFrame;
      x?: number; y?: number; z?: number; hidden?: boolean; locked?: boolean;
      prefix?: string; suffix?: string; text?: string;
      scale?: number; css?: string; asset?: string;
      deleted?: boolean;
      typography?: Partial<Pick<CustomCanvasElement, "fontFamily" | "fontAsset" | "fontSize" | "fontWeight" | "italic" | "underline" | "color" | "align" | "lineHeight" | "letterSpacing">>;
    }>;
    groups: { id: string; name: string; nodes: string[] }[];
    elements: CustomCanvasElement[];
  };
  focus: { showAvatar: boolean; showAvatarBackground: boolean; showPortrait: boolean; hideDefaultAvatar: boolean; hideRosterDefaultAvatars: boolean; defaultAvatarCT: string; defaultAvatarT: string };
  event: string;
  stage: string;
  mapScoreSync: boolean;
  matchRules: {
    bestOf: 1 | 3 | 5;
    autoSides: boolean;
    regulationHalf: number;
    overtimeHalf: number;
  };
  sponsors: {
    enabled: boolean;
    interval: number;
    items: { id: string; name: string; image: string }[];
  };
  teams: { A: Team; B: Team };
  visible: Record<
    | "scoreboard"
    | "rosters"
    | "radar"
    | "focus"
    | "series"
    | "announcement"
    | "killfeed",
    boolean
  >;
  radar: {
    fps: number;
    effects: boolean;
    quality: "balanced" | "low";
    size: number;
    opacity: number;
  };
  output: {
    width: number;
    height: number;
    displayId: string;
    safeArea: number;
  };
  announcement: { visible: boolean; title: string; subtitle: string };
  veto: {
    map: string;
    picker: string;
    pickerKey?: "A" | "B" | "decider";
    action?: "pick" | "ban";
    score: string;
    state: string;
    resultKnown?: boolean;
  }[];
  players: Record<string, { name?: string; avatar?: string }>;
  library: Library;
  broadcast: {
    showGG: boolean;
    technicalPauseDefaultUI: boolean;
    winStreakFlames: boolean;
    winStreakThreshold: number;
    clutch1vN: boolean;
    duel1v1: boolean;
    motion: "full" | "reduced" | "off";
    ctColor: string;
    tColor: string;
    scene: string;
    customScenes: ProgramScene[];
    transition: ProgramTransitionConfig;
    autoResults: boolean;
    economyCurve: boolean;
    overtimePersistent: boolean;
    pauseBrowserAudio: boolean;
    pauseSystemAudio: boolean;
    overtimeIntroSeconds: number;
    title: string;
    subtitle: string;
    coaches: {
      A: { name: string; avatar: string; steamId?: string };
      B: { name: string; avatar: string; steamId?: string };
    };
    sponsorLogo: string;
    brandText: string;
    location: string;
  };
}
export interface Status {
  settingsReadOnly?: boolean;
  settingsIssues?: string[];
  settingsCompatibility?: { schemaVersion: number; readOnly: boolean; backup: string | null; issues: { path: string; reason: string }[] };
  mode: "live" | "demo";
  connected: boolean;
  clients: number;
  lastGsi: number;
  packets: number;
  uptime: number;
  gsiPort: number;
}
export type KillfeedEvent = KillEvent | {
  type: 'disconnect';
  id: string;
  player: KillEvent['attacker'];
  time: number;
  expiresAt: number;
};
export interface KillEvent {
  type?: 'player_death';
  id: string;
  attacker: { id: string; name: string; team: Side };
  victim: { id: string; name: string; team: Side };
  assist: { id: string; name: string; team: Side } | null;
  weapon: string;
  headshot: boolean;
  wallbang: boolean;
  noScope: boolean;
  throughSmoke: boolean;
  attackerBlind: boolean;
  flashAssist: boolean;
  airborne: boolean;
  time: number;
  expiresAt: number;
}
export interface ReplayConfig {
  gotvDelay: number;
  pre: number;
  post: number;
  ndiName: string;
  retentionRounds: number;
}
export interface ReplayClip {
  id: string;
  player: string;
  round: string;
  time: number;
  confirmed: boolean;
  milliseconds: number;
  count?: number;
}
export interface ReplayPlayback {
  durationMs: number;
  positionMs: number;
  rate: number;
  playing: boolean;
  kills: { atMs: number; player: string; count: number }[];
}
export interface ReplayStatus {
  paired: boolean;
  waiting: boolean;
  configured: boolean;
  synchronized: boolean;
  syncedAt: number;
  obsConnected: boolean;
  obsRestartRequired?: boolean;
  recoveryRequired?: boolean;
  gsiInstalling?: boolean;
  gsiAutoScan?: GsiScan;
  gsiConnected: boolean;
  recording: boolean;
  peerReady: boolean;
  ndiName: string;
  obsReady: boolean;
  busy: string;
  playing: boolean;
  error: string;
  notice?: string;
  host: string;
  config: ReplayConfig;
  clips: ReplayClip[];
  latestRecordedRound?: { id: string; label: string; count: number };
  transport?: ReplayPlayback;
  network?: {
    compatibility?: { compatible: boolean | null; mainVersion: string | null; replayVersion: string | null; protocol?: number | null; reason: string };
    mode: 'lan' | 'p2p'; path?: 'lan' | 'public' | 'p2p'; peerIp?: string; peerName?: string;
    code?: string; devices?: { id: string; name: string; mode: 'lan' | 'p2p' }[];
    message: string; ndi?: 'added' | 'present' | 'manual';
  };
}

export function replayIsPreparing({ playing, transport, busy }: ReplayStatus) {
  if (!playing) return false;
  if (transport) return !transport.playing;
  // Fallback playback has no transport clock. Its initial play command stays busy until the clip starts.
  return busy === "play" || busy === "play-last-round";
}

export interface DesktopState {
  account?: import('./state/account').AccountState;
  maximized?: boolean;
  clientWelcome?: { campaign: string; stage: 'appearance' | 'gift' | 'complete'; mode: 'dark' | 'light'; choice: 'opened' | 'skipped' | null };
  voice?: import('./studio/voice-types').VoiceState;
  layoutImports?: {id:string;name:string;size:number;status:'pending'|'importing'|'imported'|'error';error?:string}[];
  cameraPresetImports?: {id:string;name:string;size:number;status:'pending'|'importing'|'imported'|'error';error?:string}[];
  overlay: boolean;
  fullscreen?: boolean;
  update?: UpdateState;
  announcement?: { active: ClientAnnouncement | null; announcements?: ClientAnnouncement[]; unread: boolean; checked?: boolean };
  performanceDiagnostics?: {
    phase: 'idle' | 'waiting' | 'recording' | 'uploading' | 'uploaded' | 'failed';
    count: number;
    frameCapture?: 'requesting' | 'waiting' | 'available' | 'cancelled' | 'permission' | 'unavailable';
    reportId: string;
    error: string;
    canRetry: boolean;
  };
  whatsNew?: { version: string; notes: string; visible: boolean };
  cloudSync?: CloudSyncState;
  workspace?: WorkspaceClientState;
  workspaceSync?: CloudSyncState;
  configImports?: {id:string;name:string;size:number;status:'pending'|'importing'|'imported'|'error';error?:string}[];
  displays: { id: string; label: string }[];
  shortcuts: boolean;
}
export interface ClientAnnouncement { id: string; revision: number; title: string; body: string; css?: string; html?: boolean; format?: 'text' | 'html' | 'markdown'; read?: boolean; claim?: { tier: string; tierLabel: string; days: number | null; label: string; claimed: boolean } | null; publishedAt: number }
export interface CloudSyncState {
  localRecovery?: { id: string; path: string; savedAt: number }[];
  phase: 'idle' | 'prompt' | 'disabled' | 'checking' | 'downloading' | 'uploading' | 'synced' | 'conflict' | 'error';
  enabled: boolean;
  decidedAt?: number | null;
  prompt: boolean;
  revision: number;
  lastSyncedAt: number | null;
  progress: number;
  error: string;
  conflict?: { localChanged: boolean; remoteRevision: number } | null;
}
export interface WorkspaceMember {
  userId: string;
  nickname: string;
  role: 'admin'|'member';
  syncEnabled: boolean;
  owner?: boolean;
}
export interface WorkspaceProfile {
  id: string;
  code: string;
  name: string;
  avatar?: string|null;
  role: 'admin'|'member';
  owner: boolean;
  passwordEnabled: boolean;
  syncEnabled: boolean;
  syncReady: boolean;
  members: WorkspaceMember[];
}
export interface WorkspaceClientState {
  localBackup?: {userId:string;workspaceId:string;savedAt:number;path:string}|null;
  eligible: boolean;
  canCreate?: boolean;
  workspace: WorkspaceProfile|null;
  active: boolean;
  phase: 'idle'|'active'|'paused'|'switching'|'error';
  error: string;
  sync?: CloudSyncState|null;
}
export interface UpdateState {
  phase: 'idle' | 'checking' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error' | 'current';
  currentVersion: string;
  release: { version: string; notes: string; publishedAt: number; size: number; updatePolicy?: 'optional' | 'silent' | 'required' } | null;
  deferred?: boolean;
  downloadedBytes: number; totalBytes: number; progress: number; error?: string; canCancel: boolean; recoveryError?: boolean;
}
declare global {
  interface Window {
    desktop?: {
      kind?: 'desktop' | 'browser-preview';
      invoke: (action: string, payload?: unknown) => Promise<any>;
      onState: (fn: (state: DesktopState) => void) => () => void;
      onVoice?: (fn: (voice: import('./studio/voice-types').VoiceState) => void) => () => void;
    };
    __radarStats?: {
      fps: number;
      drawMs: number;
      mode: string;
      effects: number;
    };
  }
}
