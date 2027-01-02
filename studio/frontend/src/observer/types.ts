export type TabId =
  | "overview"
  | "predictor"
  | "cinematic"
  | "hlae"
  | "training"
  | "setup";

export type TriggerType =
  | "zone_entry"
  | "zone_empty"
  | "combat_third_person"
  | "match_pause"
  | "round_freeze_start"
  | "bomb_planted"
  | "site_retake"
  | "mid_standoff";

export type MovementMode = "any" | "directional" | "stationary_hold" | "trajectory";

export type TrajectoryPoint = [number, number, number];

export type LookAtMode = "path" | "track_centroid" | "track_lead" | "blend";

export type EaseMode = "cosine" | "cubic" | "linear" | "ease_out";

export type ChainHandoffMode = "on_complete" | "immediate";

export type SuppressionMode = "block" | "reduce_prob";

export interface CinematicSuppressionRule {
  id: string;
  enabled: boolean;
  mode: SuppressionMode;
  durationSec: number;
  probMultiplier: number;
  targetZoneIds: string[];
}

export type ChainConditionMode =
  | "target_trigger"
  | "zone_entry"
  | "zone_empty"
  | "directional"
  | "stationary_hold"
  | "trajectory";

export interface CinematicChainRule {
  id: string;
  name: string;
  enabled: boolean;
  targetZoneId: string;
  targetCameraId?: string;
  conditionMode: ChainConditionMode;
  handoffMode: ChainHandoffMode;
  minProgress: number;
  priority: number;
  weight: number;
  team?: "CT" | "T" | "ANY" | "";
  minPlayers?: number;
  center?: [number, number, number] | null;
  radius?: number;
  headingDeg?: number;
  headingTolerance?: number;
  minSpeed?: number;
  maxHoldSpeed?: number;
  checkAimYawOnHold?: boolean;
  movementPath?: TrajectoryPoint[];
  pathCorridorRadius?: number;
}

export interface QueuedCinematicItem {
  source: "chain_rule" | "auto_zone";
  ruleId?: string;
  ruleName?: string;
  zoneId: string;
  zoneName: string;
  cameraId?: string;
  handoffMode: ChainHandoffMode;
  priority: number;
  effectiveWeight: number;
  matchedNames: string[];
  targetSteamIds: string[];
  reason: string;
  queuedAt: number;
}

export interface ChainRuleDiagnostic {
  ruleId: string;
  ruleName: string;
  conditionMode?: ChainConditionMode;
  sourceZoneId: string;
  sourcePlaying: boolean;
  targetZoneId: string;
  targetZoneName: string;
  targetStandaloneDisabled: boolean;
  enabled: boolean;
  handoffMode: ChainHandoffMode;
  minProgress: number;
  progressOk: boolean;
  targetReady: boolean;
  targetBlockReason: string | null;
  matchedCount: number;
  occupantCount?: number;
  matchedNames: string[];
  required: number;
  conditionMet: boolean;
  queued: boolean;
}

export interface CameraParams {
  durationSec: number;
  speedMultiplier: number;
  easeMode: EaseMode;
  reverse: boolean;
  blendInSec: number;
  fovOffset: number;
  zOffset: number;
  rollBankDeg: number;
  lookAtMode: LookAtMode;
  lookAtWeight: number;
  lookAtSmoothness: number;
}

export interface CameraPose {
  x: number;
  y: number;
  z: number;
  rX: number;
  rY: number;
  rZ?: number;
  fov: number;
}

export interface Waypoint {
  x: number;
  y: number;
  z: number;
  rX: number;
  rY: number;
  rZ: number;
  fov: number;
}

export interface CameraShot {
  id: string;
  name: string;
  weight: number;
  enabled: boolean;
  stopOnPlayerExit?: boolean;
  camera: CameraParams;
  waypoints: Waypoint[];
}

export interface PlayerPrediction {
  slot: number;
  steamid: string;
  name: string;
  team: "CT" | "T";
  alive: boolean;
  health: number;
  weapon: string;
  scoped: boolean;
  rawProb: number;
  killProb: number;
  aimAlign: number;
  proximity: number;
  mutualDuel: number;
  nearestDist: number | null;
  duelOpponent: string | null;
  holdingUtility?: boolean;
  utilityKind?: string | null;
  utilityLabel?: string;
  utilityHoldMs?: number;
  utilityBonus?: number;
  observeScore?: number;
}

export interface PredictedPos {
  steamid: string;
  name: string;
  team: "CT" | "T";
  curX: number;
  curY: number;
  curZ: number;
  predX: number;
  predY: number;
  predZ: number;
  yaw?: number;
  speed: number;
  headingDeg: number;
}

export interface ActiveCinematicPlayback {
  id: string;
  zoneId?: string;
  zoneName?: string;
  cameraId?: string;
  cameraName?: string;
  cameraWeight?: number;
  isManual?: boolean;
  name: string;
  map: string;
  mode: string;
  triggerType: TriggerType;
  isCombatThirdPerson?: boolean;
  isMatchPause?: boolean;
  pauseType?: string;
  combat3pDeathRemainingMs?: number;
  waypoints: Waypoint[];
  camera: CameraParams;
  startedAt: number;
  endsAt: number;
  durationSec: number;
  matchedPlayers: string[];
  reason: string;
  interrupted?: boolean;
  progress?: number;
  cameraPose?: CameraPose | null;
  chainDepth?: number;
  chainFromZoneId?: string | null;
  chainHistory?: string[];
}

export interface ZoneScoreItem {
  id: string;
  name: string;
  map?: string;
  team?: "CT" | "T" | "ANY";
  movementMode?: MovementMode;
  triggerType: TriggerType;
  matchedCount: number;
  occupantCount?: number;
  ctCount?: number;
  tCount?: number;
  minCTPlayers?: number;
  minTPlayers?: number;
  emptyBoost?: number;
  required: number;
  readiness: number;
  isPlaying?: boolean;
  onCooldown: boolean;
  cooldownRemainingSec?: number;
  dwellLocked?: boolean;
  roundCapReached?: boolean;
  suppressedBlocked?: boolean;
  suppressedMode?: SuppressionMode | null;
  suppressedProbFactor?: number;
  suppressedRemainingSec?: number;
  suppressedBy?: string[];
  triggersThisRound?: number;
  maxTriggersPerRound?: number;
  baseWeight?: number;
  timeDistanceSec?: number;
  timeFactor?: number;
  effectiveWeight?: number;
  roundTimeMinSec?: number;
  roundTimeMaxSec?: number;
  cameraCount?: number;
}

export interface DirectorSnapshot {
  mode: "live" | "demo_replay";
  liveConnected: boolean;
  clientsCount: number;
  switches?: {
    autoSwitchEnabled: boolean;
    cinematicEnabled: boolean;
    configMode?: boolean;
    manualSuppressEnabled?: boolean;
    manualSuppressActive?: boolean;
    manualSuppressRemainingMs?: number;
    manualSuppressUntil?: number;
    manualSuppressMs?: number;
    cinematicTakeoverUntil?: number;
    manualSuppressSlot?: number;
  };
  recorder?: RecorderRuntimeState;
  frame: {
    source: string;
    scenario: string;
    map: string;
    round: number;
    score: { CT: number; T: number };
    bombPlanted: boolean;
    roundPhase?: "live" | "freezetime" | "over";
    isPaused?: boolean;
    pauseType?: string;
    pauseEndsIn?: number | null;
    elapsedSec: number;
    players: Array<{
      slot: number;
      steamid: string;
      name: string;
      team: "CT" | "T";
      alive: boolean;
      health: number;
      x: number;
      y: number;
      z: number;
      yaw: number;
      vx: number;
      vy: number;
      weapon: string;
      scoped: boolean;
    }>;
    killFeed: Array<{
      attackerName: string;
      victimName: string;
      weapon: string;
      headshot: boolean;
      at: string;
    }>;
  };
  killEval: {
    autoSwitchEnabled?: boolean;
    maxKillProb: number;
    maxRawProb?: number;
    predictions: PlayerPrediction[];
    observed: {
      slot: number;
      steamid: string;
      name: string;
      team: "CT" | "T";
      alive?: boolean;
      weapon: string;
      killProb: number;
      holdingUtility?: boolean;
      utilityLabel?: string;
      utilityBonus?: number;
      observeScore?: number;
      duelOpponent: string | null;
      nearestDist: number | null;
      reason: string;
      holdMs: number;
      postCombatRemainingMs?: number;
      postDeathRemainingMs?: number;
      duelLockCount?: number;
    } | null;
    history: Array<{
      at: string;
      player: string;
      team: "CT" | "T";
      prob: number;
      opponent: string | null;
      reason: string;
    }>;
  };
  cineEval: {
    enabled?: boolean;
    activePlayback: ActiveCinematicPlayback | null;
    dynamicQueue?: QueuedCinematicItem[];
    chainDiagnostics?: ChainRuleDiagnostic[];
    predictedPositions: PredictedPos[];
    zoneScores: ZoneScoreItem[];
    combatSafe: boolean;
    combatLocked?: boolean;
    combatLockRemainingSec?: number;
    onGlobalCooldown?: boolean;
    globalCooldownRemainingSec?: number;
    blockReason?: string | null;
    minEnemyDist?: number | null;
    awaitingRoundStartSpawn?: boolean;
    isPaused?: boolean;
    pauseType?: string;
    pauseEndsIn?: number | null;
    logs: Array<{
      at: string;
      id: string;
      name: string;
      event: string;
      reason: string;
    }>;
  };
  hlae: HlaeStatus;
}

export interface RecorderNotice {
  action: string;
  message: string;
  key?: string;
  tone?: "info" | "success" | "warn";
  at: number;
}

export interface RecorderMenuCameraSummary {
  id: string;
  name: string;
  weight: number;
  durationSec: number;
  lookAtMode: LookAtMode | string;
  waypointsCount: number;
  stopOnPlayerExit?: boolean;
}

export interface RecorderMenuZoneOption {
  id: string;
  name: string;
  cameraCount: number;
  triggerType: TriggerType;
}

export interface RecorderMenuState {
  menuOpen: boolean;
  selectedRow: number;
  targetZoneId: string;
  targetZoneName?: string;
  targetZoneCameras?: RecorderMenuCameraSummary[];
  nextCameraIndex?: number;
  availableZones?: RecorderMenuZoneOption[];
  lockTargetAfterSave: boolean;
  autoClearAfterSave: boolean;
  durationSec: number;
  lookAtMode: LookAtMode;
  cameraWeight: number;
  triggerType: TriggerType;
  stopOnPlayerExit: boolean;
}

export interface RecorderRuntimeState {
  recordingMode: boolean;
  pathRecActive: boolean;
  waypointsCount: number;
  waypoints?: Waypoint[];
  pathLength?: number;
  estimatedSpeed?: number;
  map?: string;
  view?: CameraPose | null;
  lastNotice?: RecorderNotice | null;
  menu?: RecorderMenuState;
}

export interface HlaeStatus {
  connected: boolean;
  cinematicActive: boolean;
  cinematicIsManual?: boolean;
  recordingMode?: boolean;
  pathRecActive?: boolean;
  manualSuppressEnabled?: boolean;
  manualSuppressUntil?: number;
  manualSuppressSlot?: number;
  lastNotice?: RecorderNotice | null;
  recorderMenu?: RecorderMenuState;
  port: number;
  wsUrl: string;
  clientsCount: number;
  waypoints: Waypoint[];
}

export interface CinematicPreset {
  id: string;
  name: string;
  map: string;
  enabled: boolean;
  priority: number;
  weight: number;
  source: string;
  trigger: {
    type: TriggerType;
    center: [number, number, number];
    radius: number;
    team: "CT" | "T" | "ANY";
    minPlayers: number;
    minCTPlayers?: number;
    minTPlayers?: number;
    movementMode: MovementMode;
    headingDeg: number;
    headingTolerance: number;
    minSpeed: number;
    maxHoldSpeed: number;
    checkAimYawOnHold: boolean;
    movementPath: TrajectoryPoint[];
    pathCorridorRadius: number;
    roundTimeMinSec: number;
    roundTimeMaxSec: number;
    timeDecayHalfLifeSec: number;
    minTimeWeightFactor: number;
    cooldownSec: number;
    maxTriggersPerRound?: number;
    requireReentry?: boolean;
    predictLookaheadSec: number;
    maxElapsedSec?: number;
  };
  cameras: CameraShot[];
  chainRules?: CinematicChainRule[];
  suppressionRules?: CinematicSuppressionRule[];
  camera: CameraParams;
  waypoints: Waypoint[];
}

export type CinematicZone = CinematicPreset;

export interface CheckpointInfo {
  id: string;
  filename: string;
  hasPt: boolean;
  name: string;
  trainedAt: string;
  bestAuc: number;
  top1Acc: number;
  top2Acc: number;
  samples: number;
  demos: Array<{ file: string; map: string; kills: number; samples: number }>;
  featureImportance: Array<{ feature: string; drop: number; weight: number }>;
  history: Array<{ epoch: number; train_loss: number; val_loss: number; val_auc: number; top1_acc: number; top2_acc: number }>;
  active: boolean;
}

export interface GithubCheckpointCatalogItem {
  id: string;
  name: string;
  source: string;
  description: string;
  filename: string;
  expected_mb: number;
  installed: boolean;
  bytes: number;
}

export interface MapMeta {
  resolution: number;
  offset: { x: number; y: number };
  splits: Array<{ bounds: { top: number; bottom: number }; offset: { x: number; y: number } }>;
}
