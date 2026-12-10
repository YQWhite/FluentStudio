import React, { useEffect, useMemo, useState } from "react";
import {
  Clapperboard,
  Clock,
  Compass,
  Play,
  Plus,
  Radio,
  Save,
  ShieldAlert,
  Sliders,
  Square,
  Trash2,
  Video,
} from "lucide-react";
import type {
  CameraParams,
  CameraShot,
  ChainConditionMode,
  ChainHandoffMode,
  CinematicChainRule,
  CinematicPreset,
  CinematicSuppressionRule,
  DirectorSnapshot,
  EaseMode,
  LookAtMode,
  MapMeta,
  MovementMode,
  SuppressionMode,
  TriggerType,
  Waypoint,
} from "../../types";
import { TacticalRadar } from "../TacticalRadar";
import {
  evaluateChainRuleDraftDiagnostics,
  evaluateZoneDraftDiagnostics,
  formatZoneSuppressionText,
  wrapDeg,
} from "../../utils/conditionDiagnostics";

interface CineSettings {
  enabled: boolean;
  playbackMode: "in_game_hlae" | "radar_preview";
  safeKillThreshold: number;
  interruptKillThreshold: number;
  combatLockoutSec?: number;
  globalCooldownSec?: number;
  imminentEnemyDist?: number;
  imminentLookaheadSec?: number;
  probTrendBlockDelta?: number;
  preferSpawnSlowmoAfterRoundEnd?: boolean;
  enablePauseCinematics?: boolean;
  defaultLookaheadSec: number;
  dynamicChainEnabled?: boolean;
  autoQueueAnyMatchingZone?: boolean;
  defaultChainHandoff?: ChainHandoffMode;
  minChainProgress?: number;
  maxChainDepth?: number;
}

const BLOCK_REASON_LABELS: Record<string, string> = {
  ROUND_END_WAIT_SPAWN: "回合结束 · 等待开局出生点慢镜",
  COMBAT_LOCKOUT: "实弹交火冷却禁区",
  HIGH_PROB: "高概率交火 · 禁用运镜",
  RISING_PROB: "交火概率急升 · 禁用运镜",
  IMMINENT_CONTACT: "敌我接近即将交火 · 禁用运镜",
};

interface Props {
  settings: CineSettings;
  cinematics: CinematicPreset[];
  snapshot: DirectorSnapshot | null;
  maps: Record<string, MapMeta>;
  onUpdateSettings: (patch: Partial<CineSettings>) => Promise<void>;
  onSaveCinematic: (item: CinematicPreset) => Promise<void>;
  onDeleteCinematic: (id: string) => Promise<void>;
  onTriggerCinematic: (id: string, cameraId?: string) => Promise<void>;
  onStopCinematic: () => Promise<void>;
  onClearQueue?: () => Promise<void>;
  onLiveCameraAdjust: (patch: Partial<CameraParams>, persist?: boolean) => Promise<void>;
  onRecordCameraForZone?: (zoneId: string, map: string) => Promise<void> | void;
}

const TRIGGER_LABELS: Record<TriggerType, string> = {
  zone_entry: "点位进入 / 架枪检测",
  zone_empty: "指定区域无人 (高概率空镜 ×2.5)",
  combat_third_person: "交火第三视角 (双向入区锁视角)",
  match_pause: "暂停时运镜 (战术/技术暂停)",
  round_freeze_start: "开局点位航拍窗口",
  bomb_planted: "C4 下包后包点残局",
  site_retake: "CT 回防包点集结",
  mid_standoff: "双方中路对峙扫镜",
};

const MOVEMENT_MODE_LABELS: Record<MovementMode, string> = {
  any: "任意方向/姿态",
  directional: "指定行动方向",
  stationary_hold: "原地静态架枪",
  trajectory: "行动轨迹标定",
};

const DEFAULT_CAM: CameraParams = {
  durationSec: 5.0,
  speedMultiplier: 1.0,
  easeMode: "cosine",
  reverse: false,
  blendInSec: 0,
  fovOffset: 0,
  zOffset: 0,
  rollBankDeg: 4,
  lookAtMode: "blend",
  lookAtWeight: 0.6,
  lookAtSmoothness: 6.5,
};

// 窗口内权重为满值，窗口外按距最近边界的时长衰减，逐渐趋近最低权重。
function calcTimeDecay(
  elapsedSec: number,
  minSec: number,
  maxSec: number,
  halfLifeSec: number,
  minFactor: number
) {
  const lo = Math.min(minSec, maxSec);
  const hi = Math.max(minSec, maxSec);
  const dist = elapsedSec < lo ? lo - elapsedSec : elapsedSec > hi ? elapsedSec - hi : 0;
  const hl = Math.max(1, halfLifeSec || 18);
  const fl = Math.max(0, Math.min(1, minFactor ?? 0.08));
  const factor = dist === 0 ? 1 : fl + (1 - fl) * Math.pow(0.5, dist / hl);
  return { dist, factor };
}

export const CinematicDirector: React.FC<Props> = ({
  settings,
  cinematics,
  snapshot,
  maps,
  onUpdateSettings,
  onSaveCinematic,
  onDeleteCinematic,
  onTriggerCinematic,
  onStopCinematic,
  onClearQueue,
  onLiveCameraAdjust,
  onRecordCameraForZone,
}) => {
  const mapKeys = Object.keys(maps).length > 0 ? Object.keys(maps) : ["de_dust2", "de_ancient", "de_mirage", "de_inferno"];
  const [activeMap, setActiveMap] = useState<string>(snapshot?.frame?.map || "de_dust2");
  const [selectedId, setSelectedId] = useState<string>(cinematics[0]?.id || "");
  const [selectedShotId, setSelectedShotId] = useState<string>("");
  const [editTarget, setEditTarget] = useState<"zone" | "chain_rule">("zone");
  const [radarClickMode, setRadarClickMode] = useState<
    "center" | "heading" | "trajectory" | "waypoint" | "rule_center" | "rule_heading" | "rule_trajectory"
  >("center");
  const [activeChainRuleId, setActiveChainRuleId] = useState<string>("");
  const [durText, setDurText] = useState<string>("5");
  const [draft, setDraft] = useState<CinematicPreset | null>(null);

  const zonesForMap = useMemo(
    () => cinematics.filter((c) => c.map === activeMap),
    [cinematics, activeMap]
  );

  useEffect(() => {
    const foundInMap = zonesForMap.find((c) => c.id === selectedId);
    const target = foundInMap || zonesForMap[0] || null;
    if (target) {
      if (target.id !== selectedId) setSelectedId(target.id);
      const cloned = structuredClone(target);
      setDraft(cloned);
      const firstCam = cloned.cameras?.[0]?.id || "";
      if (!cloned.cameras?.some((c) => c.id === selectedShotId)) {
        setSelectedShotId(firstCam);
      }
    } else {
      setDraft(null);
    }
  }, [cinematics, activeMap, selectedId, zonesForMap]);

  const cineEval = snapshot?.cineEval;
  const activePlayback = cineEval?.activePlayback;

  const activeShot: CameraShot | null = useMemo(() => {
    if (!draft || !draft.cameras?.length) return null;
    return draft.cameras.find((c) => c.id === selectedShotId) || draft.cameras[0];
  }, [draft, selectedShotId]);

  useEffect(() => {
    if (activeShot) {
      setDurText(String(activeShot.camera.durationSec));
    }
  }, [activeShot?.id, activeShot?.camera?.durationSec]);

  const otherZonesOnMap = useMemo(
    () => (draft ? zonesForMap.filter((z) => z.id !== draft.id) : []),
    [zonesForMap, draft]
  );

  const activeChainRule: CinematicChainRule | null = useMemo(() => {
    if (!draft?.chainRules?.length) return null;
    return draft.chainRules.find((r) => r.id === activeChainRuleId) || draft.chainRules[0] || null;
  }, [draft, activeChainRuleId]);

  const focusedRule = editTarget === "chain_rule" ? activeChainRule : null;
  const focusedRuleTargetZone = useMemo(
    () => (focusedRule ? zonesForMap.find((z) => z.id === focusedRule.targetZoneId) : undefined),
    [focusedRule, zonesForMap]
  );

  // 诊断使用当前草稿和最新实况，编辑连播规则时切换到对应规则及其目标点位。
  const liveDiag = useMemo(() => {
    if (!draft) return null;
    if (focusedRule) {
      return evaluateChainRuleDraftDiagnostics(
        draft,
        focusedRule,
        focusedRuleTargetZone,
        snapshot,
        Boolean(settings.enabled)
      );
    }
    const zs = cineEval?.zoneScores?.find((s) => s.id === draft.id);
    return evaluateZoneDraftDiagnostics(draft, snapshot, Boolean(settings.enabled), zs);
  }, [draft, focusedRule, focusedRuleTargetZone, snapshot, settings.enabled, cineEval?.zoneScores]);

  const playerMatchMap = useMemo(() => {
    const out: Record<string, { matched: boolean; shortTag?: string; dist?: number }> = {};
    for (const p of liveDiag?.players || []) {
      out[p.steamid] = {
        matched: p.matched,
        shortTag: p.shortTag,
        dist: p.distToCorridor ?? p.distToZone,
      };
    }
    return out;
  }, [liveDiag]);

  const updateChainRule = (ruleId: string, updater: (r: CinematicChainRule) => CinematicChainRule) => {
    if (!draft) return;
    setDraft({
      ...draft,
      chainRules: (draft.chainRules || []).map((r) => (r.id === ruleId ? updater(r) : r)),
    });
  };

  const handleAddChainRule = () => {
    if (!draft) return;
    const defaultTarget = otherZonesOnMap[0];
    const newRule: CinematicChainRule = {
      id: `${draft.id}_chain_${Date.now().toString().slice(-4)}`,
      name: defaultTarget ? `衔接 → ${defaultTarget.name}` : "动态衔接下一段运镜",
      enabled: true,
      targetZoneId: defaultTarget?.id || "",
      targetCameraId: "",
      conditionMode: "target_trigger",
      handoffMode: settings.defaultChainHandoff || "on_complete",
      minProgress: 0.15,
      priority: 8,
      weight: 80,
      team: "",
      minPlayers: 1,
      radius: 440,
      headingDeg: 90,
      headingTolerance: 75,
      minSpeed: 60,
      maxHoldSpeed: 45,
      movementPath: [],
      pathCorridorRadius: 260,
    };
    setDraft({
      ...draft,
      chainRules: [...(draft.chainRules || []), newRule],
    });
    setActiveChainRuleId(newRule.id);
    setEditTarget("chain_rule");
    setRadarClickMode("rule_trajectory");
  };

  const updateSuppressionRule = (
    ruleId: string,
    updater: (r: CinematicSuppressionRule) => CinematicSuppressionRule
  ) => {
    if (!draft) return;
    setDraft({
      ...draft,
      suppressionRules: (draft.suppressionRules || []).map((r) => (r.id === ruleId ? updater(r) : r)),
    });
  };

  const handleAddSuppressionRule = () => {
    if (!draft) return;
    const defaultTargetIds = otherZonesOnMap[0] ? [otherZonesOnMap[0].id] : [];
    const newSupp: CinematicSuppressionRule = {
      id: `${draft.id}_supp_${Date.now().toString().slice(-4)}`,
      enabled: true,
      mode: "block",
      durationSec: 25,
      probMultiplier: 0.3,
      targetZoneIds: defaultTargetIds,
    };
    setDraft({
      ...draft,
      suppressionRules: [...(draft.suppressionRules || []), newSupp],
    });
  };

  const toggleSuppressionTarget = (ruleId: string, targetId: string) => {
    updateSuppressionRule(ruleId, (r) => {
      const exists = r.targetZoneIds.includes(targetId);
      return {
        ...r,
        targetZoneIds: exists
          ? r.targetZoneIds.filter((id) => id !== targetId)
          : [...r.targetZoneIds, targetId],
      };
    });
  };

  const updateDraftTrigger = (patch: Partial<CinematicPreset["trigger"]>) => {
    if (!draft) return;
    setDraft({ ...draft, trigger: { ...draft.trigger, ...patch } });
  };

  // 首机位还要同步到点位上的旧版 camera 和 waypoints 字段，供旧格式读取。
  const updateShot = (shotId: string, updater: (shot: CameraShot) => CameraShot) => {
    if (!draft) return;
    const nextCams = draft.cameras.map((c) => (c.id === shotId ? updater(c) : c));
    const first = nextCams[0];
    setDraft({
      ...draft,
      cameras: nextCams,
      camera: first ? first.camera : draft.camera,
      waypoints: first ? first.waypoints : draft.waypoints,
    });
  };

  // 试调只推送给正在播放的同一点位。播放状态带机位 ID 时，也要求机位一致。
  const updateActiveShotCamera = (patch: Partial<CameraParams>) => {
    if (!draft || !activeShot) return;
    updateShot(activeShot.id, (s) => ({ ...s, camera: { ...s.camera, ...patch } }));
    if (
      activePlayback &&
      (activePlayback.zoneId || activePlayback.id) === draft.id &&
      (!activePlayback.cameraId || activePlayback.cameraId === activeShot.id)
    ) {
      void onLiveCameraAdjust(patch, false);
    }
  };

  const handleCreateZoneForMap = async (
    presetKind: "normal" | "empty" | "combat3p" | "pause" = "normal"
  ) => {
    const isEmpty = presetKind === "empty";
    const isCombat3p = presetKind === "combat3p";
    const isPause = presetKind === "pause";
    const ts = Date.now();
    const id = `${activeMap}_${
      isEmpty ? "empty" : isCombat3p ? "combat3p" : isPause ? "pause" : "zone"
    }_${ts.toString().slice(-5)}`;
    const newZone: CinematicPreset = {
      id,
      name: `${activeMap.replace("de_", "").toUpperCase()} · ${
        isEmpty ? "空点位高概率" : isCombat3p ? "交火第三视角" : isPause ? "暂停时运镜" : "自定义点位"
      } #${zonesForMap.length + 1}`,
      map: activeMap,
      enabled: true,
      priority: isEmpty || isCombat3p ? 9 : isPause ? 8 : 7,
      weight: isEmpty ? 95 : isCombat3p ? 90 : isPause ? 80 : 70,
      source: "studio-authored",
      trigger: {
        type: isEmpty
          ? "zone_empty"
          : isCombat3p
            ? "combat_third_person"
            : isPause
              ? "match_pause"
              : "zone_entry",
        center: [0, 0, 40],
        radius: isEmpty ? 520 : isCombat3p ? 480 : 420,
        team: isEmpty || isCombat3p || isPause ? "ANY" : "T",
        minPlayers: isEmpty || isPause ? 1 : isCombat3p ? 2 : 2,
        minCTPlayers: 1,
        minTPlayers: 1,
        movementMode: "any",
        headingDeg: 90,
        headingTolerance: 75,
        minSpeed: 70,
        maxHoldSpeed: 45,
        checkAimYawOnHold: false,
        movementPath: [],
        pathCorridorRadius: 260,
        roundTimeMinSec: isEmpty ? 6 : isPause ? 0 : 5,
        roundTimeMaxSec: isEmpty || isCombat3p || isPause ? 115 : 50,
        timeDecayHalfLifeSec: 18,
        minTimeWeightFactor: 0.08,
        cooldownSec: isEmpty ? 18 : isCombat3p ? 14 : isPause ? 18 : 22,
        maxTriggersPerRound: isPause ? 0 : isEmpty || isCombat3p ? 2 : 1,
        requireReentry: !isEmpty && !isPause,
        predictLookaheadSec: 1.5,
      },
      cameras: [
        {
          id: `${id}_cam_1`,
          name: isCombat3p ? "对枪全景机位 A" : isPause ? "暂停巡航机位 A" : "随机镜头 A (高空俯拍)",
          weight: 60,
          enabled: true,
          stopOnPlayerExit: false,
          camera: { ...DEFAULT_CAM },
          waypoints: [
            { x: -320, y: -220, z: 260, rX: 20, rY: 35, rZ: 0, fov: 94 },
            { x: 180, y: 140, z: 210, rX: 16, rY: 52, rZ: 0, fov: 86 },
          ],
        },
        {
          id: `${id}_cam_2`,
          name: isCombat3p ? "对枪低空机位 B" : isPause ? "暂停慢摇机位 B" : "随机镜头 B (低空侧推)",
          weight: 40,
          enabled: true,
          stopOnPlayerExit: false,
          camera: { ...DEFAULT_CAM, durationSec: 4.5, rollBankDeg: 6 },
          waypoints: [
            { x: 280, y: -260, z: 160, rX: 14, rY: 130, rZ: 0, fov: 92 },
            { x: -140, y: 210, z: 145, rX: 12, rY: 145, rZ: 0, fov: 84 },
          ],
        },
      ],
      chainRules: [],
      suppressionRules: [],
      camera: { ...DEFAULT_CAM },
      waypoints: [],
    };
    await onSaveCinematic(newZone);
    setSelectedId(id);
    setSelectedShotId(`${id}_cam_1`);
  };

  const handleAddShotToZone = () => {
    if (!draft) return;
    const baseWps = activeShot?.waypoints?.length
      ? activeShot.waypoints.map((w) => ({ ...w, z: w.z + 55 }))
      : [
          { x: draft.trigger.center[0] - 280, y: draft.trigger.center[1] - 180, z: 240, rX: 18, rY: 40, rZ: 0, fov: 94 },
          { x: draft.trigger.center[0] + 220, y: draft.trigger.center[1] + 180, z: 195, rX: 14, rY: 75, rZ: 0, fov: 86 },
        ];
    const nextIdx = draft.cameras.length + 1;
    const newCam: CameraShot = {
      id: `${draft.id}_cam_${Date.now().toString().slice(-4)}`,
      name: `备用机位 #${nextIdx}`,
      weight: 40,
      enabled: true,
      camera: { ...DEFAULT_CAM },
      waypoints: baseWps,
    };
    setDraft({ ...draft, cameras: [...draft.cameras, newCam] });
    setSelectedShotId(newCam.id);
  };

  const focusRuleOnMap = (rule: CinematicChainRule) => {
    setActiveChainRuleId(rule.id);
    setEditTarget("chain_rule");
    if (rule.conditionMode === "trajectory") setRadarClickMode("rule_trajectory");
    else if (rule.conditionMode === "directional") setRadarClickMode("rule_heading");
    else setRadarClickMode("rule_center");
  };

  // 同一次雷达点击按工具模式落到点位、连播规则或机位。显式设置连播区域时要退出继承目标条件的模式。
  const handleRadarClick = (world: { x: number; y: number; z: number }) => {
    if (!draft) return;
    if (radarClickMode === "center") {
      updateDraftTrigger({ center: [world.x, world.y, world.z] });
    } else if (radarClickMode === "heading") {
      const deg = Math.round(
        (Math.atan2(world.y - draft.trigger.center[1], world.x - draft.trigger.center[0]) * 180) / Math.PI
      );
      const nextMode =
        draft.trigger.movementMode === "any" || draft.trigger.movementMode === "trajectory"
          ? "directional"
          : draft.trigger.movementMode;
      updateDraftTrigger({
        movementMode: nextMode,
        headingDeg: deg,
        ...(nextMode === "stationary_hold" ? { checkAimYawOnHold: true } : {}),
      });
    } else if (radarClickMode === "trajectory") {
      const nextPath = [...(draft.trigger.movementPath || []), [world.x, world.y, world.z] as [number, number, number]];
      updateDraftTrigger({
        movementMode: "trajectory",
        movementPath: nextPath,
      });
    } else if (radarClickMode === "rule_center" && activeChainRule) {
      updateChainRule(activeChainRule.id, (r) => ({
        ...r,
        conditionMode: r.conditionMode === "target_trigger" ? "zone_entry" : r.conditionMode,
        center: [world.x, world.y, world.z],
      }));
    } else if (radarClickMode === "rule_heading" && activeChainRule) {
      const refCenter = activeChainRule.center || focusedRuleTargetZone?.trigger.center || draft.trigger.center;
      const deg = Math.round(
        (Math.atan2(world.y - refCenter[1], world.x - refCenter[0]) * 180) / Math.PI
      );
      updateChainRule(activeChainRule.id, (r) => ({
        ...r,
        conditionMode:
          r.conditionMode === "zone_entry" ||
          r.conditionMode === "target_trigger" ||
          r.conditionMode === "zone_empty"
            ? "directional"
            : r.conditionMode,
        headingDeg: deg,
        ...(r.conditionMode === "stationary_hold" ? { checkAimYawOnHold: true } : {}),
      }));
    } else if (radarClickMode === "rule_trajectory" && activeChainRule) {
      const nextPath = [
        ...(activeChainRule.movementPath || []),
        [world.x, world.y, world.z] as [number, number, number],
      ];
      updateChainRule(activeChainRule.id, (r) => ({
        ...r,
        conditionMode: "trajectory",
        movementPath: nextPath,
      }));
    } else if (radarClickMode === "waypoint" && activeShot) {
      const last = activeShot.waypoints[activeShot.waypoints.length - 1];
      const yaw = last ? Math.round((Math.atan2(world.y - last.y, world.x - last.x) * 180) / Math.PI) : 90;
      const wp: Waypoint = { x: world.x, y: world.y, z: 210, rX: 16, rY: yaw, rZ: 0, fov: 90 };
      updateShot(activeShot.id, (s) => ({ ...s, waypoints: [...s.waypoints, wp] }));
    }
  };

  const totalEnabledShotWeight = useMemo(() => {
    if (!draft) return 0;
    return draft.cameras
      .filter((c) => c.enabled && c.waypoints.length >= 2)
      .reduce((acc, c) => acc + Math.max(0, c.weight), 0);
  }, [draft]);

  const currentElapsed = snapshot?.frame?.elapsedSec ?? 0;
  const previewDecay = draft
    ? calcTimeDecay(
        snapshot?.frame?.map === draft.map ? currentElapsed : draft.trigger.roundTimeMinSec,
        draft.trigger.roundTimeMinSec,
        draft.trigger.roundTimeMaxSec,
        draft.trigger.timeDecayHalfLifeSec,
        draft.trigger.minTimeWeightFactor
      )
    : { dist: 0, factor: 1 };

  return (
    <div className="settings-layout">
      <div className="feature-banner">
        <Clapperboard size={34} />
        <div>
          <span className="eyebrow">PER-MAP MULTI-CAMERA CINEMATIC ZONE EDITOR</span>
          <h2>分地图点位运镜 · 回合时段权重衰减 & 多机位随机编辑器</h2>
          <p>
            严格区分地图与交火禁区（高概率交火或实弹冷却内全面禁用 Cinematic）；每个点位支持独立阵营、回合时间范围衰减、方向/架枪/轨迹标定与多条随机权重镜头路径。
          </p>
        </div>
        <span className="feature-tag">MAP-ISOLATED V2</span>
      </div>

      {/* Top Row: Global Combat Safety Lockout + Active Map Zone Readiness */}
      <div className="two-columns">
        <section className="card">
          <div className="card-heading">
            <div>
              <span>COMBAT LOCKOUT & SAFETY GATE</span>
              <h3>高概率交火禁用与应急打断门控</h3>
            </div>
            <ShieldAlert size={17} />
          </div>

          <div className="setting-row" style={{ marginTop: 0, borderTop: 0 }}>
            <div>
              <strong>启用自动游戏内第三人称运镜</strong>
              <span>仅在无交火安全窗口内按权重抽取满足条件的点位镜头</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.enabled}
              className={`toggle ${settings.enabled ? "on" : ""}`}
              onClick={() => void onUpdateSettings({ enabled: !settings.enabled })}
            >
              <i />
            </button>
          </div>

          <div className="setting-row">
            <div>
              <strong>回合结束后优先等待开局出生点慢镜头</strong>
              <span>回合分出胜负后静待新回合冻结期，自动播放慢动作出生点航拍</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.preferSpawnSlowmoAfterRoundEnd !== false}
              className={`toggle ${settings.preferSpawnSlowmoAfterRoundEnd !== false ? "on" : ""}`}
              onClick={() =>
                void onUpdateSettings({
                  preferSpawnSlowmoAfterRoundEnd: !(settings.preferSpawnSlowmoAfterRoundEnd !== false),
                })
              }
            >
              <i />
            </button>
          </div>
          <div className="setting-row">
            <div>
              <strong>启用暂停时自动运镜 (战术暂停 / 技术暂停)</strong>
              <span>检测到任意暂停后等待当前运镜播完，按权重随机衔接暂停运镜，并遵循运镜后抑制规则</span>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="toggle-pause-cinematics"
              aria-label="启用暂停时自动运镜"
              aria-checked={settings.enablePauseCinematics !== false}
              className={`toggle ${settings.enablePauseCinematics !== false ? "on" : ""}`}
              onClick={() =>
                void onUpdateSettings({
                  enablePauseCinematics: !(settings.enablePauseCinematics !== false),
                })
              }
            >
              <i />
            </button>
          </div>

          <div className="form-grid" style={{ marginTop: 10 }}>
            <label className="field">
              <span>禁止触发运镜击杀率红线 <small>&ge; {Math.round(settings.safeKillThreshold * 100)}% 禁用</small></span>
              <input
                type="range"
                min={0.12}
                max={0.5}
                step={0.02}
                value={settings.safeKillThreshold}
                onChange={(e) => void onUpdateSettings({ safeKillThreshold: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>即将交火敌我警戒距离 <small>{settings.imminentEnemyDist ?? 950} u</small></span>
              <input
                type="range"
                min={450}
                max={1600}
                step={50}
                value={settings.imminentEnemyDist ?? 950}
                onChange={(e) => void onUpdateSettings({ imminentEnemyDist: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>实弹交火后运镜冷却锁 <small>{(settings.combatLockoutSec ?? 4.5).toFixed(1)} 秒</small></span>
              <input
                type="range"
                min={1.0}
                max={10.0}
                step={0.5}
                value={settings.combatLockoutSec ?? 4.5}
                onChange={(e) => void onUpdateSettings({ combatLockoutSec: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>飞行中交火打断阈值 <small>&ge; {Math.round(settings.interruptKillThreshold * 100)}%</small></span>
              <input
                type="range"
                min={0.28}
                max={0.8}
                step={0.02}
                value={settings.interruptKillThreshold}
                onChange={(e) => void onUpdateSettings({ interruptKillThreshold: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>位置预测提前量 <small>{settings.defaultLookaheadSec} 秒</small></span>
              <input
                type="range"
                min={0.5}
                max={3.0}
                step={0.1}
                value={settings.defaultLookaheadSec}
                onChange={(e) => void onUpdateSettings({ defaultLookaheadSec: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>全局运镜结束后冷却间隔 <small>{settings.globalCooldownSec ?? 5} 秒</small></span>
              <input
                type="range"
                min={0}
                max={30}
                step={1}
                value={settings.globalCooldownSec ?? 5}
                onChange={(e) => void onUpdateSettings({ globalCooldownSec: Number(e.target.value) })}
              />
            </label>
          </div>

          <div className="quick-divider" style={{ margin: "10px 0 6px" }} />
          <div className="setting-row" style={{ marginTop: 0, borderTop: 0 }}>
            <div>
              <strong>启用动态连续运镜队列 (套娃衔接)</strong>
              <span>当前运镜播放期间检测到新移动轨迹或衔接规则时，按配置自动续播</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.dynamicChainEnabled !== false}
              className={`toggle ${settings.dynamicChainEnabled !== false ? "on" : ""}`}
              onClick={() =>
                void onUpdateSettings({
                  dynamicChainEnabled: !(settings.dynamicChainEnabled !== false),
                })
              }
            >
              <i />
            </button>
          </div>
          <div className="setting-row">
            <div>
              <strong>自动排队同地图其他满足条件的轨迹点位</strong>
              <span>开启后，即便未显式写衔接规则，命中同地图任意安全点位也会入队续播</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoQueueAnyMatchingZone !== false}
              className={`toggle ${settings.autoQueueAnyMatchingZone !== false ? "on" : ""}`}
              onClick={() =>
                void onUpdateSettings({
                  autoQueueAnyMatchingZone: !(settings.autoQueueAnyMatchingZone !== false),
                })
              }
            >
              <i />
            </button>
          </div>
          <div className="form-grid" style={{ marginTop: 8 }}>
            <label className="field">
              <span>默认续播触发时机</span>
              <select
                value={settings.defaultChainHandoff || "on_complete"}
                onChange={(e) =>
                  void onUpdateSettings({
                    defaultChainHandoff: e.target.value as ChainHandoffMode,
                  })
                }
              >
                <option value="on_complete">上一段播完后无缝接续 (队列排队)</option>
                <option value="immediate">检测到满足条件后直接切换播放</option>
              </select>
            </label>
            <label className="field">
              <span>最大连续套娃层数 <small>{(settings.maxChainDepth ?? 0) === 0 ? "不限层数" : `${settings.maxChainDepth} 环`}</small></span>
              <input
                type="range"
                min={0}
                max={10}
                step={1}
                value={settings.maxChainDepth ?? 0}
                onChange={(e) => void onUpdateSettings({ maxChainDepth: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>入队检测起始进度 <small>{Math.round((settings.minChainProgress ?? 0.15) * 100)}%</small></span>
              <input
                type="range"
                min={0}
                max={0.8}
                step={0.05}
                value={settings.minChainProgress ?? 0.15}
                onChange={(e) => void onUpdateSettings({ minChainProgress: Number(e.target.value) })}
              />
            </label>
          </div>

          <div style={{ marginTop: 8, display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11 }}>
            <span style={{ color: "#8c9a84" }}>
              当前运镜门控实时状态{cineEval?.minEnemyDist ? ` (最近敌距 ${cineEval.minEnemyDist}u)` : ""}:
            </span>
            <span className={`badge ${!settings.enabled || cineEval?.combatLocked || cineEval?.onGlobalCooldown ? "warn" : "lime"}`}>
              {!settings.enabled
                ? "自动运镜总开关已关闭 · 绝对禁止触发"
                : cineEval?.onGlobalCooldown
                  ? `全局运镜冷却中 (${cineEval.globalCooldownRemainingSec ?? 0}s)`
                  : cineEval?.combatLocked
                    ? cineEval.blockReason && BLOCK_REASON_LABELS[cineEval.blockReason]
                      ? `${BLOCK_REASON_LABELS[cineEval.blockReason]}${
                          cineEval.combatLockRemainingSec && cineEval.combatLockRemainingSec > 0
                            ? ` (${cineEval.combatLockRemainingSec}s)`
                            : ""
                        }`
                      : "高概率交火 · 禁用运镜"
                    : "安全窗口 · 允许触发"}
            </span>
          </div>
        </section>

        <section className="card">
          <div className="card-heading">
            <div>
              <span>LIVE ZONE SCORING ({snapshot?.frame?.map || activeMap})</span>
              <h3>当前地图点位命中 & 回合时间衰减权重</h3>
            </div>
            {activePlayback && (
              <button type="button" className="button secondary" onClick={() => void onStopCinematic()}>
                <Square size={13} /> 中止运镜切回 POV
              </button>
            )}
          </div>

          {((activePlayback && (activePlayback.chainDepth || 0) > 0) ||
            (cineEval?.dynamicQueue?.length || 0) > 0) && (
            <div className="chain-queue-banner">
              <div>
                <strong>
                  动态连续队列
                  {activePlayback && (activePlayback.chainDepth || 0) > 0
                    ? ` · 当前套娃第 ${activePlayback.chainDepth} 环`
                    : ""}
                </strong>
                <div style={{ fontSize: 9, color: "#9eeaf4", marginTop: 2 }}>
                  {(cineEval?.dynamicQueue?.length || 0) > 0
                    ? `待播 (${cineEval!.dynamicQueue!.length}): ` +
                      cineEval!
                        .dynamicQueue!.map(
                          (q) =>
                            `${q.zoneName} [${q.handoffMode === "immediate" ? "直接切换" : "播完接续"}]`
                        )
                        .join(" → ")
                    : activePlayback?.chainHistory?.length
                      ? `已连续链路: ${activePlayback.chainHistory.join(" → ")}`
                      : ""}
                </div>
              </div>
              {onClearQueue && (cineEval?.dynamicQueue?.length || 0) > 0 && (
                <button
                  type="button"
                  className="radar-mode-btn"
                  style={{ padding: "2px 8px" }}
                  onClick={() => void onClearQueue()}
                >
                  清空队列
                </button>
              )}
            </div>
          )}

          <div className="log-list">
            {(cineEval?.zoneScores || []).map((z) => (
              <div key={z.id} className="log-item">
                <div>
                  <strong>{z.name}</strong>
                  <span style={{ color: "#84947c", marginLeft: 8 }}>
                    {z.triggerType === "zone_empty"
                      ? `${z.team === "ANY" ? "全场" : z.team}无人 · 空区占 ${z.occupantCount ?? 0} 人 · 高概率×2.5`
                      : z.triggerType === "combat_third_person"
                        ? `交火第三视角 · CT ${z.ctCount ?? 0}/${z.minCTPlayers ?? 1} · T ${z.tCount ?? 0}/${z.minTPlayers ?? 1} · 锁第一人称`
                        : z.triggerType === "match_pause"
                          ? `暂停时运镜 · 权重 ${z.effectiveWeight} · 暂停播完即衔接`
                          : `${z.team} · ${MOVEMENT_MODE_LABELS[z.movementMode || "any"]} · 命中 ${z.matchedCount}/${z.required}`}
                  </span>
                  <div style={{ fontSize: 9, color: "#788872", marginTop: 2 }}>
                    时段 {z.roundTimeMinSec}–{z.roundTimeMaxSec}s · 偏离 {z.timeDistanceSec}s · 时间权重{" "}
                    <b style={{ color: (z.timeFactor ?? 1) >= 0.99 ? "#dfff00" : "#f6b33d" }}>
                      {Math.round((z.timeFactor ?? 1) * 100)}%
                    </b>{" "}
                    · 有效权重 <b>{z.effectiveWeight}</b> · {z.cameraCount} 机位
                  </div>
                </div>
                <span className={`badge ${z.isPlaying || (!z.onCooldown && !z.roundCapReached && !z.dwellLocked && !z.suppressedBlocked && z.readiness >= 1) ? "cyan" : z.onCooldown || z.roundCapReached || z.dwellLocked || z.suppressedBlocked ? "warn" : ""}`}>
                  {z.isPlaying
                    ? "运镜中"
                    : z.onCooldown
                      ? `冷却 ${z.cooldownRemainingSec ?? 0}s`
                      : z.roundCapReached
                        ? `本回合已播 (${z.triggersThisRound ?? 1}/${z.maxTriggersPerRound ?? 1})`
                        : z.suppressedBlocked
                          ? formatZoneSuppressionText(z) || "已抑制"
                          : z.dwellLocked
                            ? "同人滞留防重播"
                            : formatZoneSuppressionText(z)
                              ? `${Math.round(z.readiness * 100)}% (${formatZoneSuppressionText(z)})`
                              : `${Math.round(z.readiness * 100)}%`}
                </span>
              </div>
            ))}
            {(!cineEval?.zoneScores || cineEval.zoneScores.length === 0) && (
              <div style={{ color: "#76856f", fontSize: 11, padding: 10 }}>
                当前对局地图 ({snapshot?.frame?.map || activeMap}) 暂无启用的预设运镜点位。
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Per-Map Filter Bar */}
      <div className="map-filter-bar">
        <span className="eyebrow" style={{ marginRight: 6 }}>MAP FILTER:</span>
        {mapKeys.map((m) => {
          const count = cinematics.filter((c) => c.map === m).length;
          return (
            <button
              key={m}
              type="button"
              className={`map-pill ${activeMap === m ? "selected" : ""}`}
              onClick={() => setActiveMap(m)}
            >
              <span>{m.replace("de_", "").toUpperCase()}</span>
              <small>{count}</small>
            </button>
          );
        })}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          {snapshot?.frame?.map && snapshot.frame.map !== activeMap && (
            <button
              type="button"
              className="button secondary"
              style={{ minHeight: 28, padding: "4px 10px" }}
              onClick={() => setActiveMap(snapshot.frame.map)}
            >
              <Radio size={12} /> 同步当前地图 ({snapshot.frame.map})
            </button>
          )}
          <button
            type="button"
            data-testid="create-pause-zone-btn"
            className="button secondary"
            style={{ minHeight: 28, padding: "4px 12px" }}
            onClick={() => void handleCreateZoneForMap("pause")}
          >
            <Plus size={13} /> 新建暂停时运镜点位
          </button>
          <button
            type="button"
            data-testid="create-combat3p-zone-btn"
            className="button secondary"
            style={{ minHeight: 28, padding: "4px 12px" }}
            onClick={() => void handleCreateZoneForMap("combat3p")}
          >
            <Plus size={13} /> 新建交火第三视角点位
          </button>
          <button
            type="button"
            data-testid="create-empty-zone-btn"
            className="button secondary"
            style={{ minHeight: 28, padding: "4px 12px" }}
            onClick={() => void handleCreateZoneForMap("empty")}
          >
            <Plus size={13} /> 新建空区域高概率点位
          </button>
          <button
            type="button"
            className="button primary"
            style={{ minHeight: 28, padding: "4px 12px" }}
            onClick={() => void handleCreateZoneForMap("normal")}
          >
            <Plus size={13} /> 新建 {activeMap.replace("de_", "").toUpperCase()} 点位
          </button>
        </div>
      </div>

      {/* Main Per-Map Editor Stage */}
      <div className="director-stage-grid">
        {/* Left: Zones of Active Map + Interactive Radar Canvas */}
        <section className="card" style={{ padding: 18 }}>
          <div className="card-heading">
            <div>
              <span>{activeMap.toUpperCase()} ZONES ({zonesForMap.length})</span>
              <h3>{activeMap.replace("de_", "").toUpperCase()} 预设点位与雷达交互画布</h3>
            </div>
          </div>

          <div className="preset-list-col" style={{ maxHeight: 205, overflowY: "auto", marginBottom: 12 }}>
            {zonesForMap.map((c) => {
              const isSelected = draft?.id === c.id;
              const isPlaying = (activePlayback?.zoneId || activePlayback?.id) === c.id;
              return (
                <div
                  key={c.id}
                  className={`preset-row-item ${isSelected ? "selected" : ""} ${isPlaying ? "playing" : ""}`}
                  onClick={() => {
                    setSelectedId(c.id);
                    setEditTarget("zone");
                    setRadarClickMode("center");
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <strong style={{ fontSize: 12 }}>{c.name}</strong>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      {isPlaying && <span className="badge cyan">运镜中</span>}
                      {c.trigger.type === "zone_empty" && (
                        <span className="badge lime" title="指定区域无人时自动提升竞争权重 2.5 倍">
                          空区×2.5
                        </span>
                      )}
                      {c.trigger.type === "combat_third_person" && (
                        <span className="badge amber" title="双方达到设定人数即播放第三视角对枪轨迹，并锁定不切回第一人称">
                          交火3P · {c.trigger.minCTPlayers ?? 1}v{c.trigger.minTPlayers ?? 1}
                        </span>
                      )}
                      {c.trigger.type === "match_pause" && (
                        <span className="badge cyan" title="战术暂停 / 技术暂停时等待当前运镜播完并按权重随机衔接">
                          暂停运镜
                        </span>
                      )}
                      <span className={`badge ${c.enabled ? "" : "cyan"}`} title={c.enabled ? "可单独自动触发或被连播调用" : "关闭独立触发：仅当其他点位的衔接规则指向它时才触发"}>
                        {c.enabled ? `${c.trigger.team}` : `${c.trigger.team} · 仅连播`}
                      </span>
                      <span className="badge lime">权重 {c.weight}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={c.enabled}
                        className={`toggle ${c.enabled ? "on" : ""}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void onSaveCinematic({ ...c, enabled: !c.enabled });
                        }}
                      >
                        <i />
                      </button>
                    </div>
                  </div>
                  <small style={{ color: "#80907a", fontSize: 10 }}>
                    {c.trigger.type === "zone_empty"
                      ? `无人高概率空镜 (${c.trigger.team === "ANY" ? "全场" : c.trigger.team}0人)`
                      : c.trigger.type === "combat_third_person"
                        ? `交火第三视角 (CT≥${c.trigger.minCTPlayers ?? 1} & T≥${c.trigger.minTPlayers ?? 1} · 锁第一视角)`
                        : c.trigger.type === "match_pause"
                          ? "战术暂停 / 技术暂停按权重随机触发"
                          : MOVEMENT_MODE_LABELS[c.trigger.movementMode]}{" "}
                    · {c.trigger.roundTimeMinSec}–{c.trigger.roundTimeMaxSec}s ·{" "}
                    {c.cameras?.length || 0} 条镜头路径
                  </small>
                </div>
              );
            })}
            {zonesForMap.length === 0 && (
              <div style={{ padding: 14, color: "#7e8d75", fontSize: 11, border: "1px dashed #2e382e", borderRadius: 5 }}>
                {activeMap} 地图暂无预设点位，请点击右上角「新建点位」创建。
              </div>
            )}
          </div>

          {draft && (() => {
            const ruleCenter: [number, number, number] =
              activeChainRule?.center && activeChainRule.center.length >= 2
                ? activeChainRule.center
                : focusedRuleTargetZone?.trigger?.center || draft.trigger.center;
            const ruleRadius =
              activeChainRule?.radius || focusedRuleTargetZone?.trigger?.radius || 440;
            const isEditingRule = Boolean(focusedRule);
            const shownPath = isEditingRule
              ? focusedRule!.conditionMode === "target_trigger"
                ? focusedRuleTargetZone?.trigger?.movementPath || []
                : focusedRule!.movementPath || []
              : draft.trigger.movementPath || [];
            const shownCorridorRadius = isEditingRule
              ? focusedRule!.conditionMode === "target_trigger"
                ? focusedRuleTargetZone?.trigger?.pathCorridorRadius ?? 260
                : focusedRule!.pathCorridorRadius ?? 260
              : draft.trigger.pathCorridorRadius ?? 260;
            const shownTolDeg = isEditingRule
              ? focusedRule!.conditionMode === "target_trigger"
                ? focusedRuleTargetZone?.trigger?.headingTolerance ?? 75
                : focusedRule!.headingTolerance ?? 75
              : draft.trigger.headingTolerance ?? 75;
            const shownHeadingMode: MovementMode = isEditingRule
              ? focusedRule!.conditionMode === "target_trigger"
                ? focusedRuleTargetZone?.trigger?.type === "zone_empty"
                  ? "any"
                  : focusedRuleTargetZone?.trigger?.movementMode || "any"
                : focusedRule!.conditionMode === "zone_entry" || focusedRule!.conditionMode === "zone_empty"
                  ? "any"
                  : focusedRule!.conditionMode
              : draft.trigger.type === "zone_empty"
                ? "any"
                : draft.trigger.movementMode;
            const shownHeadingDeg = isEditingRule
              ? focusedRule!.conditionMode === "target_trigger"
                ? focusedRuleTargetZone?.trigger?.headingDeg ?? 90
                : focusedRule!.headingDeg ?? 90
              : draft.trigger.headingDeg;

            return (
            <>
              <div className="radar-focus-bar">
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 10, color: "#90a08b" }}>当前地图编辑对象:</span>
                  <button
                    type="button"
                    data-testid="radar-focus-zone"
                    className={`radar-mode-btn ${editTarget === "zone" ? "selected" : ""}`}
                    onClick={() => {
                      setEditTarget("zone");
                      if (radarClickMode.startsWith("rule_")) setRadarClickMode("center");
                    }}
                  >
                    点位自身 ({draft.name})
                  </button>
                  {activeChainRule && (
                    <button
                      type="button"
                      data-testid="radar-focus-chain"
                      className={`radar-mode-btn ${editTarget === "chain_rule" ? "selected" : ""}`}
                      style={editTarget === "chain_rule" ? { borderColor: "#f472ff", color: "#fbd4ff" } : undefined}
                      onClick={() => focusRuleOnMap(activeChainRule)}
                    >
                      连播规则 ({activeChainRule.name})
                    </button>
                  )}
                </div>
                <span style={{ fontSize: 10, color: "#80938c" }}>
                  提示: 节点 <code>M1..Mn</code>、方向箭头、圆心与半径手柄均可在地图上直接拖拽，右键节点删除
                </span>
              </div>

              <div className="radar-mode-toolbar">
                {editTarget === "zone" ? (
                  <>
                    <button
                      type="button"
                      className={`radar-mode-btn ${radarClickMode === "center" ? "selected" : ""}`}
                      onClick={() => setRadarClickMode("center")}
                    >
                      {draft.trigger.type === "zone_empty" ? "1. 设置空区中心" : "1. 设置点位中心"}
                    </button>
                    {draft.trigger.type !== "zone_empty" && (
                      <>
                        <button
                          type="button"
                          data-testid="radar-mode-heading"
                          className={`radar-mode-btn ${radarClickMode === "heading" ? "selected" : ""}`}
                          onClick={() => setRadarClickMode("heading")}
                        >
                          2. 点击指移动方向 ({draft.trigger.headingDeg}°)
                        </button>
                        <button
                          type="button"
                          className={`radar-mode-btn ${radarClickMode === "trajectory" ? "selected" : ""}`}
                          onClick={() => setRadarClickMode("trajectory")}
                        >
                          3. 标定行动走廊 ({draft.trigger.movementPath?.length || 0})
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className={`radar-mode-btn ${radarClickMode === "waypoint" ? "selected" : ""}`}
                      onClick={() => setRadarClickMode("waypoint")}
                    >
                      {draft.trigger.type === "zone_empty" ? "2." : "4."} 添加镜头路径点 ({activeShot?.waypoints?.length || 0})
                    </button>
                    {draft.trigger.type !== "zone_empty" && (draft.trigger.movementPath?.length || 0) >= 2 && (
                      <button
                        type="button"
                        className="radar-mode-btn"
                        onClick={() =>
                          updateDraftTrigger({
                            movementPath: [...(draft.trigger.movementPath || [])].reverse(),
                          })
                        }
                      >
                        反转走廊方向
                      </button>
                    )}
                    {draft.trigger.type !== "zone_empty" &&
                      radarClickMode === "trajectory" &&
                      (draft.trigger.movementPath?.length || 0) > 0 && (
                      <button
                        type="button"
                        className="radar-mode-btn"
                        onClick={() =>
                          updateDraftTrigger({
                            movementPath: (draft.trigger.movementPath || []).slice(0, -1),
                          })
                        }
                      >
                        撤销末点
                      </button>
                    )}
                  </>
                ) : (
                  activeChainRule && (
                    <>
                      <button
                        type="button"
                        className={`radar-mode-btn ${radarClickMode === "rule_center" ? "selected" : ""}`}
                        onClick={() => setRadarClickMode("rule_center")}
                      >
                        {activeChainRule.conditionMode === "zone_empty" ? "1. 空区检测中心" : "1. 规则检测中心"}
                      </button>
                      {activeChainRule.conditionMode !== "zone_empty" && (
                        <>
                          <button
                            type="button"
                            data-testid="radar-mode-rule-heading"
                            className={`radar-mode-btn ${radarClickMode === "rule_heading" ? "selected" : ""}`}
                            onClick={() => setRadarClickMode("rule_heading")}
                          >
                            2. 点击指规则方向 ({activeChainRule.headingDeg ?? 90}°)
                          </button>
                          <button
                            type="button"
                            className={`radar-mode-btn ${radarClickMode === "rule_trajectory" ? "selected" : ""}`}
                            onClick={() => setRadarClickMode("rule_trajectory")}
                          >
                            3. 标定连播走廊 ({activeChainRule.movementPath?.length || 0})
                          </button>
                        </>
                      )}
                      {(activeChainRule.movementPath?.length || 0) >= 2 && (
                        <button
                          type="button"
                          className="radar-mode-btn"
                          onClick={() =>
                            updateChainRule(activeChainRule.id, (r) => ({
                              ...r,
                              movementPath: [...(r.movementPath || [])].reverse(),
                            }))
                          }
                        >
                          反转连播方向
                        </button>
                      )}
                      {(activeChainRule.movementPath?.length || 0) > 0 && (
                        <button
                          type="button"
                          className="radar-mode-btn"
                          onClick={() =>
                            updateChainRule(activeChainRule.id, (r) => ({
                              ...r,
                              movementPath: (r.movementPath || []).slice(0, -1),
                            }))
                          }
                        >
                          撤销末点
                        </button>
                      )}
                    </>
                  )
                )}
              </div>

              <div className="radar-stage" style={{ aspectRatio: "1 / 1" }}>
                <TacticalRadar
                  mapName={draft.map}
                  mapMeta={maps[draft.map] || maps.de_dust2}
                  players={snapshot?.frame?.map === draft.map ? snapshot.frame.players : []}
                  predictedPositions={snapshot?.frame?.map === draft.map ? cineEval?.predictedPositions : []}
                  cinematics={zonesForMap.map((z) => (z.id === draft.id ? draft : z))}
                  selectedZoneId={draft.id}
                  movementPath={shownPath}
                  corridorRadius={shownCorridorRadius}
                  corridorColor={isEditingRule ? "#f472ff" : "#f6b33d"}
                  corridorToleranceDeg={shownTolDeg}
                  headingIndicator={{
                    center: isEditingRule ? ruleCenter : draft.trigger.center,
                    headingDeg: shownHeadingDeg,
                    headingTolerance: shownTolDeg,
                    mode: shownHeadingMode,
                  }}
                  chainPreviewZone={
                    isEditingRule &&
                    focusedRule &&
                    focusedRule.conditionMode !== "trajectory" &&
                    focusedRule.conditionMode !== "target_trigger"
                      ? {
                          center: ruleCenter,
                          radius: ruleRadius,
                          label:
                            focusedRule.conditionMode === "zone_empty"
                              ? `${focusedRule.name} [无人·×2.5]`
                              : focusedRule.name,
                        }
                      : null
                  }
                  chainLink={
                    isEditingRule && focusedRuleTargetZone
                      ? {
                          from: draft.trigger.center,
                          to: focusedRuleTargetZone.trigger.center,
                          label: focusedRule?.handoffMode === "immediate" ? "检测到即切" : "播完接续",
                        }
                      : null
                  }
                  playerMatchMap={playerMatchMap}
                  cameraPaths={(draft.cameras || []).map((cam) => ({
                    id: cam.id,
                    name: cam.name,
                    weight: cam.weight,
                    selected: cam.id === activeShot?.id,
                    waypoints: cam.waypoints,
                  }))}
                  activeCameraPose={
                    activePlayback && (activePlayback.zoneId || activePlayback.id) === draft.id
                      ? activePlayback.cameraPose
                      : null
                  }
                  interactiveCenter={
                    isEditingRule && focusedRule?.conditionMode !== "target_trigger"
                      ? ruleCenter
                      : !isEditingRule
                        ? draft.trigger.center
                        : null
                  }
                  interactiveRadius={
                    isEditingRule ? ruleRadius : draft.trigger.radius
                  }
                  onMapClick={handleRadarClick}
                  onDragCenter={(world) => {
                    if (isEditingRule && activeChainRule && activeChainRule.conditionMode !== "target_trigger") {
                      updateChainRule(activeChainRule.id, (r) => ({ ...r, center: [world.x, world.y, world.z] }));
                    } else if (!isEditingRule) {
                      updateDraftTrigger({ center: [world.x, world.y, world.z] });
                    }
                  }}
                  onDragRadius={(newR) => {
                    if (isEditingRule && activeChainRule && activeChainRule.conditionMode !== "target_trigger") {
                      updateChainRule(activeChainRule.id, (r) => ({ ...r, radius: newR }));
                    } else if (!isEditingRule) {
                      updateDraftTrigger({ radius: newR });
                    }
                  }}
                  onDragHeading={(newDeg) => {
                    if (isEditingRule && activeChainRule && activeChainRule.conditionMode !== "target_trigger") {
                      updateChainRule(activeChainRule.id, (r) => ({
                        ...r,
                        conditionMode: r.conditionMode === "zone_entry" ? "directional" : r.conditionMode,
                        headingDeg: wrapDeg(newDeg),
                      }));
                    } else if (!isEditingRule) {
                      updateDraftTrigger({
                        movementMode: draft.trigger.movementMode === "any" ? "directional" : draft.trigger.movementMode,
                        headingDeg: wrapDeg(newDeg),
                      });
                    }
                  }}
                  onDragTrajectoryPoint={(idx, world) => {
                    if (isEditingRule && activeChainRule && activeChainRule.conditionMode !== "target_trigger") {
                      updateChainRule(activeChainRule.id, (r) => ({
                        ...r,
                        movementPath: (r.movementPath || []).map((pt, i) =>
                          i === idx ? [world.x, world.y, world.z] : pt
                        ),
                      }));
                    } else if (!isEditingRule) {
                      updateDraftTrigger({
                        movementPath: (draft.trigger.movementPath || []).map((pt, i) =>
                          i === idx ? [world.x, world.y, world.z] : pt
                        ),
                      });
                    }
                  }}
                  onRemoveTrajectoryPoint={(idx) => {
                    if (isEditingRule && activeChainRule && activeChainRule.conditionMode !== "target_trigger") {
                      updateChainRule(activeChainRule.id, (r) => ({
                        ...r,
                        movementPath: (r.movementPath || []).filter((_, i) => i !== idx),
                      }));
                    } else if (!isEditingRule) {
                      updateDraftTrigger({
                        movementPath: (draft.trigger.movementPath || []).filter((_, i) => i !== idx),
                      });
                    }
                  }}
                />
              </div>
              <div style={{ fontSize: 10, color: "#7f8e77", marginTop: 8 }}>
                图例：半透明宽带=实际匹配走廊宽度(±{shownCorridorRadius}u)，洋红虚弧=连播指向目标点位，绿圈选手✓=实时满足条件，橙标=未命中原因。
              </div>

              {liveDiag && (
                <div className="condition-diag-panel" data-testid="condition-diagnostics-panel">
                  <div className="diag-header">
                    <div>
                      <strong className={liveDiag.readyToTrigger ? "lime-text" : "cyan-text"} style={{ fontSize: 12 }}>
                        {isEditingRule
                          ? `连播条件实时诊断 · ${focusedRule?.name}`
                          : `点位触发实时诊断 · ${draft.name}`}
                      </strong>
                      <div className="diag-geom-summary">{liveDiag.geometrySummary}</div>
                    </div>
                    <span className={`badge ${liveDiag.readyToTrigger ? "lime" : "warn"}`}>
                      {liveDiag.isEmptyZone
                        ? liveDiag.readyToTrigger
                          ? "区域无人 · 高概率就绪 ✓"
                          : `区域内 ${liveDiag.occupantCount ?? 0} 人占用`
                        : liveDiag.readyToTrigger
                          ? "条件已全部满足 ✓"
                          : `命中 ${liveDiag.matchedCount}/${liveDiag.required} 人`}
                    </span>
                  </div>

                  <div className="diag-gate-list">
                    {liveDiag.gates.map((g, i) => (
                      <div key={i} className={`diag-gate-pill tone-${g.tone || (g.ok ? "ok" : "warn")}`}>
                        <span className="gate-k">{g.ok ? "✓" : "•"} {g.label}</span>
                        <span className="gate-v">{g.detail}</span>
                      </div>
                    ))}
                  </div>

                  <div className="diag-player-list">
                    {liveDiag.players.length > 0 ? (
                      liveDiag.players.map((p) => (
                        <div key={p.steamid} className={`diag-player-row ${p.matched ? "is-matched" : p.sameTeam ? "" : "is-other-team"}`}>
                          <div className="diag-p-left">
                            <span className={p.team === "CT" ? "ct-text" : "t-text"} style={{ fontWeight: 700, fontSize: 10 }}>
                              {p.team}
                            </span>
                            <strong>{p.name}</strong>
                            <code className="diag-p-stats">
                              {p.speed}u/s · 移向{p.headingDeg}°
                              {p.distToCorridor !== null ? ` · 距走廊${p.distToCorridor}u` : ` · 距心${p.distToZone}u`}
                            </code>
                          </div>
                          <span className={`diag-p-reason ${p.matched ? "ok" : ""}`}>{p.reason}</span>
                        </div>
                      ))
                    ) : (
                      <div className="diag-standby-note">
                        当前无 CS2 实时选手数据；接入对局/Demo 后，上方地图和此处将逐人实时高亮「移速、方向角、距走廊距离」及精确未命中原因。
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
            );
          })()}
        </section>

        {/* Right: Full Zone + Round-Time Decay + Movement Calibration + Multi-Camera Editor */}
        {draft ? (
          <section className="card" style={{ padding: 20 }}>
            <div className="card-heading" style={{ alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
              <div>
                <span>ZONE CONDITION, TIME DECAY & MULTI-CAMERA POOL</span>
                <h3>{draft.name}</h3>
              </div>
              <div style={{ display: "flex", gap: 8, flexShrink: 0, whiteSpace: "nowrap" }}>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void onTriggerCinematic(draft.id, activeShot?.id)}
                >
                  <Play size={13} /> 试飞选中镜头
                </button>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => void onSaveCinematic(draft)}
                >
                  <Save size={13} /> 保存点位与镜头库
                </button>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void onDeleteCinematic(draft.id)}
                  title="删除点位"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>

            {/* 1. Zone Basics */}
            <div className="form-grid">
              <label className="field">
                <span>点位名称</span>
                <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </label>
              <label className="field">
                <span>所属地图</span>
                <select
                  value={draft.map}
                  onChange={(e) => {
                    setDraft({ ...draft, map: e.target.value });
                    setActiveMap(e.target.value);
                  }}
                >
                  {mapKeys.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>
                  {draft.trigger.type === "zone_empty"
                    ? "空区检测阵营 (要求 0 人)"
                    : draft.trigger.type === "combat_third_person"
                      ? "双方分别入区人数 (CT / T)"
                      : draft.trigger.type === "match_pause"
                        ? "暂停触发方式 (免选手入区判定)"
                        : "触发阵营 & 最少人数"}
                </span>
                {draft.trigger.type === "combat_third_person" ? (
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <span className="badge cyan" style={{ fontSize: 10 }}>CT ≥</span>
                    <input
                      type="number"
                      data-testid="combat3p-min-ct"
                      min={1}
                      max={5}
                      value={draft.trigger.minCTPlayers ?? 1}
                      onChange={(e) => {
                        const ct = Math.max(1, Math.min(5, Number(e.target.value) || 1));
                        const t = Math.max(1, Math.min(5, draft.trigger.minTPlayers ?? 1));
                        updateDraftTrigger({ minCTPlayers: ct, minPlayers: ct + t, team: "ANY" });
                      }}
                      style={{ width: 58, textAlign: "center" }}
                    />
                    <span className="badge warn" style={{ fontSize: 10 }}>T ≥</span>
                    <input
                      type="number"
                      data-testid="combat3p-min-t"
                      min={1}
                      max={5}
                      value={draft.trigger.minTPlayers ?? 1}
                      onChange={(e) => {
                        const t = Math.max(1, Math.min(5, Number(e.target.value) || 1));
                        const ct = Math.max(1, Math.min(5, draft.trigger.minCTPlayers ?? 1));
                        updateDraftTrigger({ minTPlayers: t, minPlayers: ct + t, team: "ANY" });
                      }}
                      style={{ width: 58, textAlign: "center" }}
                    />
                  </div>
                ) : draft.trigger.type === "match_pause" ? (
                  <div style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 32 }}>
                    <span className="badge cyan">战术暂停 + 技术暂停</span>
                    <span style={{ fontSize: 10.5, color: "#90b8c4" }}>
                      由 CS2 GSI <code>phase_countdowns</code> 自动检测
                    </span>
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 8 }}>
                    <select
                      value={draft.trigger.team}
                      onChange={(e) => updateDraftTrigger({ team: e.target.value as "CT" | "T" | "ANY" })}
                    >
                      <option value="T">T 方</option>
                      <option value="CT">CT 方</option>
                      <option value="ANY">双方 (ANY · 全场)</option>
                    </select>
                    {draft.trigger.type === "zone_empty" ? (
                      <span className="badge lime" style={{ alignSelf: "center", whiteSpace: "nowrap" }}>
                        0 人 · 高概率 ×2.5
                      </span>
                    ) : (
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={draft.trigger.minPlayers}
                        onChange={(e) => updateDraftTrigger({ minPlayers: Number(e.target.value) || 1 })}
                        style={{ width: 68 }}
                      />
                    )}
                  </div>
                )}
              </label>
              <label className="field">
                <span>触发类型</span>
                <select
                  data-testid="zone-trigger-type-select"
                  value={draft.trigger.type}
                  onChange={(e) => {
                    const nextType = e.target.value as TriggerType;
                    if (nextType === "zone_empty") {
                      setRadarClickMode("center");
                      setDraft({
                        ...draft,
                        priority: Math.max(draft.priority, 9),
                        weight: Math.max(draft.weight, 95),
                        trigger: {
                          ...draft.trigger,
                          type: "zone_empty",
                          movementMode: "any",
                          requireReentry: false,
                          roundTimeMinSec:
                            draft.trigger.roundTimeMinSec === 0 ? 6 : draft.trigger.roundTimeMinSec,
                        },
                      });
                    } else if (nextType === "combat_third_person") {
                      setRadarClickMode("center");
                      const ct = Math.max(1, Number(draft.trigger.minCTPlayers ?? 1));
                      const t = Math.max(1, Number(draft.trigger.minTPlayers ?? 1));
                      setDraft({
                        ...draft,
                        priority: Math.max(draft.priority, 9),
                        weight: Math.max(draft.weight, 90),
                        trigger: {
                          ...draft.trigger,
                          type: "combat_third_person",
                          team: "ANY",
                          minCTPlayers: ct,
                          minTPlayers: t,
                          minPlayers: ct + t,
                          movementMode: "any",
                          cooldownSec: Math.min(draft.trigger.cooldownSec || 14, 18),
                          maxTriggersPerRound: Math.max(draft.trigger.maxTriggersPerRound ?? 2, 2),
                        },
                      });
                    } else if (nextType === "match_pause") {
                      setRadarClickMode("center");
                      setDraft({
                        ...draft,
                        priority: Math.max(draft.priority, 8),
                        weight: Math.max(draft.weight, 80),
                        trigger: {
                          ...draft.trigger,
                          type: "match_pause",
                          team: "ANY",
                          movementMode: "any",
                          requireReentry: false,
                          roundTimeMinSec: 0,
                          roundTimeMaxSec: 115,
                          maxTriggersPerRound: 0,
                        },
                      });
                    } else {
                      updateDraftTrigger({ type: nextType });
                    }
                  }}
                >
                  {Object.entries(TRIGGER_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>点位基础权重 <small>{draft.weight} (用于多点位竞争抽取)</small></span>
                <input
                  type="range"
                  min={1}
                  max={100}
                  step={1}
                  value={draft.weight}
                  onChange={(e) => setDraft({ ...draft, weight: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                <span>点位范围半径 <small>{draft.trigger.radius}u</small></span>
                <input
                  type="range"
                  min={140}
                  max={900}
                  step={20}
                  value={draft.trigger.radius}
                  onChange={(e) => updateDraftTrigger({ radius: Number(e.target.value) })}
                />
              </label>
              <label className="field">
                <span>运镜结束后冷却 (秒) & 优先级 <small>{draft.trigger.cooldownSec}s · P{draft.priority}</small></span>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    type="number"
                    min={2}
                    max={120}
                    value={draft.trigger.cooldownSec}
                    onChange={(e) => updateDraftTrigger({ cooldownSec: Number(e.target.value) || 20 })}
                  />
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={draft.priority}
                    onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) || 5 })}
                  />
                </div>
              </label>
              <label className="field">
                <span>每回合最多自动播放次数 <small>{(draft.trigger.maxTriggersPerRound ?? 1) === 0 ? "不限次数" : `${draft.trigger.maxTriggersPerRound ?? 1} 次`}</small></span>
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={draft.trigger.maxTriggersPerRound ?? 1}
                  onChange={(e) =>
                    updateDraftTrigger({
                      maxTriggersPerRound: Math.max(0, Math.min(5, Number(e.target.value) || 0)),
                    })
                  }
                />
              </label>
            </div>

            {draft.trigger.type === "zone_empty" ? (
              <div
                style={{
                  marginTop: 6,
                  padding: "8px 10px",
                  borderRadius: 6,
                  border: "1px solid #38f29c44",
                  background: "#38f29c10",
                  fontSize: 10.5,
                  color: "#9ef6c8",
                }}
              >
                <strong>空点位高概率空镜规则 (×2.5 抽取权重)</strong>：仅在回合进行中（<code>live</code>）且所选阵营在该圆域内为 <strong>0 人占用（含未来 1.5s 预判未进入）</strong> 时高概率触发；自动跳过同人滞留锁定，由上方「冷却」与「每回合最多播放次数」防刷屏。
              </div>
            ) : draft.trigger.type === "combat_third_person" ? (
              <div
                style={{
                  marginTop: 6,
                  padding: "8px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(255, 197, 92, 0.35)",
                  background: "rgba(255, 197, 92, 0.09)",
                  fontSize: 10.5,
                  color: "#ffe1a6",
                }}
              >
                <strong>交火第三视角锁视角规则</strong>：当点位圆域内同时满足 <strong>CT ≥ {draft.trigger.minCTPlayers ?? 1}</strong> 且 <strong>T ≥ {draft.trigger.minTPlayers ?? 1}</strong> 时触发；无需细化速度/方向/走廊，自动绕过交火冷却禁区并<strong>锁定禁用第一人称切人（全程用第三视角观战对枪）</strong>；当任意一方无人且无死亡时<strong>立刻停止运镜</strong>，当任一方减员死亡后<strong>延迟 1.0 秒停止运镜</strong>。
              </div>
            ) : draft.trigger.type === "match_pause" ? (
              <div
                style={{
                  marginTop: 6,
                  padding: "8px 10px",
                  borderRadius: 6,
                  border: "1px solid rgba(89, 242, 255, 0.35)",
                  background: "rgba(89, 242, 255, 0.08)",
                  fontSize: 10.5,
                  color: "#c8f7ff",
                }}
              >
                <strong>暂停时运镜规则</strong>：当 CS2 处于<strong>战术暂停（timeout_ct / timeout_t）</strong>或<strong>技术暂停（paused）</strong>时生效；若当前正在播放其他运镜，会先等待当前运镜完整播完再自动衔接本镜。同地图多条暂停运镜按权重随机抽取，且严格遵循点位冷却与下方「运镜后抑制规则」。
              </div>
            ) : (
              <div className="setting-row" style={{ marginTop: 4, borderTop: 0, padding: "6px 0" }}>
                <div>
                  <strong>同人滞留不重复触发 (需离场再进或换人)</strong>
                  <span>防止选手持续蹲守同一位置时反复重播该点位运镜</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.trigger.requireReentry !== false}
                  className={`toggle ${draft.trigger.requireReentry !== false ? "on" : ""}`}
                  onClick={() =>
                    updateDraftTrigger({
                      requireReentry: !(draft.trigger.requireReentry !== false),
                    })
                  }
                >
                  <i />
                </button>
              </div>
            )}

            {/* 2. Round Time Range Marker & Distance Decay */}
            <div className="time-range-box">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Clock size={13} className="lime-text" /> ROUND TIME RANGE WEIGHT DECAY (回合时间范围标记)
                </span>
                <span style={{ fontSize: 10, color: "#9db093" }}>
                  距设定范围越远，有效权重指数衰减 · 当前预览有效权重{" "}
                  <b className="lime-text">{(draft.weight * previewDecay.factor).toFixed(1)}</b> (
                  {Math.round(previewDecay.factor * 100)}%)
                </span>
              </div>

              <div className="time-range-track">
                <div
                  className="time-range-window"
                  style={{
                    left: `${(Math.min(draft.trigger.roundTimeMinSec, draft.trigger.roundTimeMaxSec) / 115) * 100}%`,
                    width: `${
                      (Math.abs(draft.trigger.roundTimeMaxSec - draft.trigger.roundTimeMinSec) / 115) * 100
                    }%`,
                  }}
                />
                {snapshot?.frame?.map === draft.map && (
                  <div
                    className="time-range-cursor"
                    style={{ left: `${Math.min(100, (currentElapsed / 115) * 100)}%` }}
                    title={`当前回合时间: ${currentElapsed}s`}
                  />
                )}
              </div>

              <div className="form-grid" style={{ marginTop: 8 }}>
                <label className="field" style={{ marginBottom: 4 }}>
                  <span>最佳回合起始时间 <small>{draft.trigger.roundTimeMinSec}s</small></span>
                  <input
                    type="range"
                    min={0}
                    max={115}
                    step={1}
                    value={draft.trigger.roundTimeMinSec}
                    onChange={(e) =>
                      updateDraftTrigger({
                        roundTimeMinSec: Math.min(Number(e.target.value), draft.trigger.roundTimeMaxSec),
                      })
                    }
                  />
                </label>
                <label className="field" style={{ marginBottom: 4 }}>
                  <span>最佳回合结束时间 <small>{draft.trigger.roundTimeMaxSec}s</small></span>
                  <input
                    type="range"
                    min={0}
                    max={115}
                    step={1}
                    value={draft.trigger.roundTimeMaxSec}
                    onChange={(e) =>
                      updateDraftTrigger({
                        roundTimeMaxSec: Math.max(Number(e.target.value), draft.trigger.roundTimeMinSec),
                      })
                    }
                  />
                </label>
                <label className="field" style={{ marginBottom: 0 }}>
                  <span>偏离衰减半衰期 <small>每偏离 {draft.trigger.timeDecayHalfLifeSec}s 减半</small></span>
                  <input
                    type="range"
                    min={4}
                    max={60}
                    step={2}
                    value={draft.trigger.timeDecayHalfLifeSec}
                    onChange={(e) => updateDraftTrigger({ timeDecayHalfLifeSec: Number(e.target.value) })}
                  />
                </label>
                <label className="field" style={{ marginBottom: 0 }}>
                  <span>最低保留权重下限 <small>{Math.round(draft.trigger.minTimeWeightFactor * 100)}%</small></span>
                  <input
                    type="range"
                    min={0}
                    max={0.5}
                    step={0.02}
                    value={draft.trigger.minTimeWeightFactor}
                    onChange={(e) => updateDraftTrigger({ minTimeWeightFactor: Number(e.target.value) })}
                  />
                </label>
              </div>
            </div>

            {/* 3. Movement Direction & Trajectory Calibration */}
            {draft.trigger.type === "zone_empty" ||
            draft.trigger.type === "combat_third_person" ||
            draft.trigger.type === "match_pause" ? (
              <div className="time-range-box">
                <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Compass size={13} className="lime-text" />{" "}
                  {draft.trigger.type === "combat_third_person"
                    ? "COMBAT 3P ARENA REGION (交火第三视角判定圈 · 免细化路径)"
                    : draft.trigger.type === "match_pause"
                      ? "MATCH PAUSE CINEMATIC (暂停全局自动触发 · 无需选手移动校验)"
                      : "EMPTY ZONE REGION (空区圆域检测范围)"}
                </span>
                <p style={{ fontSize: 10, color: "#9eb398", margin: "8px 0 0" }}>
                  {draft.trigger.type === "combat_third_person"
                    ? `当前为「交火第三视角」点位：无需细化速度方向与行动轨迹走廊，直接在左侧雷达图拖拽点位中心点或调整上方半径（当前 ${draft.trigger.radius}u），双方达到设定人数即刻进入锁视角对枪观赏。`
                    : draft.trigger.type === "match_pause"
                      ? "当前为「暂停时运镜」点位：无论技术暂停还是战术暂停均会在当前运镜结束后自动按权重随机衔接；多条暂停镜头各自遵循冷却时间与运镜后抑制规则，比赛恢复后立即停镜。"
                      : `当前已开启「指定区域无人」模式，直接在左侧雷达地图上拖拽空区中心点或蓝色半径手柄即可调整监测半径（当前 ${draft.trigger.radius}u），无需设置方向角与走廊节点。`}
                </p>
              </div>
            ) : (
            <div className="time-range-box">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Compass size={13} className="cyan-text" /> MOVEMENT DIRECTION & TRAJECTORY CALIBRATION
                </span>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {(["any", "directional", "stationary_hold", "trajectory"] as MovementMode[]).map((mm) => (
                    <button
                      key={mm}
                      type="button"
                      className={`radar-mode-btn ${draft.trigger.movementMode === mm ? "selected" : ""}`}
                      onClick={() => updateDraftTrigger({ movementMode: mm })}
                    >
                      {MOVEMENT_MODE_LABELS[mm]}
                    </button>
                  ))}
                </div>
              </div>

              {draft.trigger.movementMode === "any" && (
                <p style={{ fontSize: 10, color: "#80907a", margin: "8px 0 0" }}>
                  不限制移动方向与架枪姿态：只要指定阵营与人数满足点位半径范围即可触发。
                </p>
              )}

              {draft.trigger.movementMode === "directional" && (
                <div className="form-grid" style={{ marginTop: 10 }}>
                  <label className="field" style={{ marginBottom: 0 }}>
                    <span>规定移动方向角 (Yaw) <small>{draft.trigger.headingDeg}°</small></span>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={5}
                      value={draft.trigger.headingDeg}
                      onChange={(e) => updateDraftTrigger({ headingDeg: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field" style={{ marginBottom: 0 }}>
                    <span>方向容差角度 <small>±{draft.trigger.headingTolerance}°</small></span>
                    <input
                      type="range"
                      min={15}
                      max={170}
                      step={5}
                      value={draft.trigger.headingTolerance}
                      onChange={(e) => updateDraftTrigger({ headingTolerance: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field" style={{ marginBottom: 0 }}>
                    <span>最低移动速度阈值 <small>{draft.trigger.minSpeed} u/s</small></span>
                    <input
                      type="range"
                      min={20}
                      max={220}
                      step={10}
                      value={draft.trigger.minSpeed}
                      onChange={(e) => updateDraftTrigger({ minSpeed: Number(e.target.value) })}
                    />
                  </label>
                </div>
              )}

              {draft.trigger.movementMode === "stationary_hold" && (
                <div style={{ marginTop: 10 }}>
                  <div className="form-grid">
                    <label className="field" style={{ marginBottom: 4 }}>
                      <span>原地架枪速度上限 <small>&le; {draft.trigger.maxHoldSpeed} u/s</small></span>
                      <input
                        type="range"
                        min={15}
                        max={100}
                        step={5}
                        value={draft.trigger.maxHoldSpeed}
                        onChange={(e) => updateDraftTrigger({ maxHoldSpeed: Number(e.target.value) })}
                      />
                    </label>
                    <div className="setting-row" style={{ marginTop: 0, borderTop: 0, padding: "4px 0" }}>
                      <div>
                        <strong>校验准星架枪朝向</strong>
                        <span>限定选手视角正对预设角度方向</span>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={draft.trigger.checkAimYawOnHold}
                        className={`toggle ${draft.trigger.checkAimYawOnHold ? "on" : ""}`}
                        onClick={() => updateDraftTrigger({ checkAimYawOnHold: !draft.trigger.checkAimYawOnHold })}
                      >
                        <i />
                      </button>
                    </div>
                  </div>
                  {draft.trigger.checkAimYawOnHold && (
                    <div className="form-grid" style={{ marginTop: 6 }}>
                      <label className="field" style={{ marginBottom: 0 }}>
                        <span>架枪准星目标角 <small>{draft.trigger.headingDeg}°</small></span>
                        <input
                          type="range"
                          min={-180}
                          max={180}
                          step={5}
                          value={draft.trigger.headingDeg}
                          onChange={(e) => updateDraftTrigger({ headingDeg: Number(e.target.value) })}
                        />
                      </label>
                      <label className="field" style={{ marginBottom: 0 }}>
                        <span>准星角度容差 <small>±{draft.trigger.headingTolerance}°</small></span>
                        <input
                          type="range"
                          min={15}
                          max={170}
                          step={5}
                          value={draft.trigger.headingTolerance}
                          onChange={(e) => updateDraftTrigger({ headingTolerance: Number(e.target.value) })}
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}

              {draft.trigger.movementMode === "trajectory" && (
                <div style={{ marginTop: 10 }}>
                  <div className="form-grid">
                    <label className="field" style={{ marginBottom: 4 }}>
                      <span>行动走廊匹配半径 <small>{draft.trigger.pathCorridorRadius}u</small></span>
                      <input
                        type="range"
                        min={100}
                        max={500}
                        step={20}
                        value={draft.trigger.pathCorridorRadius}
                        onChange={(e) => updateDraftTrigger({ pathCorridorRadius: Number(e.target.value) })}
                      />
                    </label>
                    <label className="field" style={{ marginBottom: 4 }}>
                      <span>轨迹段切线夹角容差 <small>±{draft.trigger.headingTolerance}°</small></span>
                      <input
                        type="range"
                        min={20}
                        max={175}
                        step={5}
                        value={draft.trigger.headingTolerance}
                        onChange={(e) => updateDraftTrigger({ headingTolerance: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 10, color: "#f6b33d" }}>
                      已标定 {draft.trigger.movementPath?.length || 0} 个行动轨迹节点 (M1..Mn)
                    </span>
                    <button
                      type="button"
                      className="button secondary"
                      style={{ minHeight: 26, padding: "3px 10px" }}
                      onClick={() => setRadarClickMode("trajectory")}
                    >
                      切换为「在左侧雷达点击标定轨迹」
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      style={{ minHeight: 26, padding: "3px 10px" }}
                      onClick={() => updateDraftTrigger({ movementPath: [] })}
                    >
                      清空轨迹点
                    </button>
                  </div>
                </div>
              )}
            </div>
            )}

            {/* 4. Nested Dynamic Chain Rules */}
            <div className="time-range-box">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Clapperboard size={13} className="cyan-text" /> DYNAMIC CHAIN RULES (本点位运镜期间动态接续 / 支持套娃)
                </span>
                <button
                  type="button"
                  className="button secondary"
                  style={{ minHeight: 26, padding: "3px 10px" }}
                  onClick={handleAddChainRule}
                >
                  <Plus size={12} /> 新增衔接规则 ({draft.chainRules?.length || 0})
                </button>
              </div>
              <p style={{ fontSize: 10, color: "#80907a", margin: "6px 0 0" }}>
                当「{draft.name}」播放期间检测到以下移动轨迹或条件时，可自动排队到播完无缝接续，或立即切换播放下一段点位（目标点位可继续配置下一级衔接规则实现无限套娃）。
              </p>

              {(draft.chainRules || []).map((rule) => {
                const targetZone = zonesForMap.find((z) => z.id === rule.targetZoneId);
                const nestedCount = targetZone?.chainRules?.length || 0;
                const isRuleFocused = editTarget === "chain_rule" && activeChainRule?.id === rule.id;
                const isRuleEditingTraj = radarClickMode === "rule_trajectory" && isRuleFocused;
                return (
                  <div key={rule.id} className={`chain-rule-card ${isRuleFocused ? "is-focused" : ""}`}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 11 }}>{rule.name}</strong>
                        <span className={`badge ${rule.handoffMode === "immediate" ? "warn" : "cyan"}`}>
                          {rule.handoffMode === "immediate" ? "检测到直接切换" : "播完无缝接续"}
                        </span>
                        {targetZone && !targetZone.enabled && (
                          <span className="badge cyan">目标已关独立 · 仅由连播触发 ✓</span>
                        )}
                        {nestedCount > 0 && (
                          <span className="badge lime">可套娃 · 含 {nestedCount} 条下级规则</span>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <button
                          type="button"
                          className={`radar-mode-btn ${isRuleFocused ? "selected" : ""}`}
                          style={{ padding: "2px 8px" }}
                          onClick={() => focusRuleOnMap(rule)}
                        >
                          {isRuleFocused ? "地图编辑中" : "在地图编辑/诊断"}
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={rule.enabled}
                          className={`toggle ${rule.enabled ? "on" : ""}`}
                          onClick={() => updateChainRule(rule.id, (r) => ({ ...r, enabled: !r.enabled }))}
                        >
                          <i />
                        </button>
                        <button
                          type="button"
                          className="radar-mode-btn"
                          style={{ padding: "2px 7px" }}
                          onClick={() => {
                            if (activeChainRule?.id === rule.id) setEditTarget("zone");
                            setDraft({
                              ...draft,
                              chainRules: (draft.chainRules || []).filter((x) => x.id !== rule.id),
                            });
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>

                    <div className="form-grid" style={{ marginTop: 2 }}>
                      <label className="field" style={{ marginBottom: 4 }}>
                        <span>衔接规则名称</span>
                        <input
                          value={rule.name}
                          onChange={(e) => updateChainRule(rule.id, (r) => ({ ...r, name: e.target.value }))}
                        />
                      </label>
                      <label className="field" style={{ marginBottom: 4 }}>
                        <span>目标下一段点位 ({draft.map})</span>
                        <select
                          value={rule.targetZoneId}
                          onChange={(e) =>
                            updateChainRule(rule.id, (r) => ({
                              ...r,
                              targetZoneId: e.target.value,
                              targetCameraId: "",
                            }))
                          }
                        >
                          <option value="">-- 选择同地图后续点位 --</option>
                          {otherZonesOnMap.map((z) => (
                            <option key={z.id} value={z.id}>
                              {z.name}
                              {z.chainRules?.length ? ` (含 ${z.chainRules.length} 条下级衔接)` : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field" style={{ marginBottom: 4 }}>
                        <span>触发时机模式</span>
                        <select
                          value={rule.handoffMode}
                          onChange={(e) =>
                            updateChainRule(rule.id, (r) => ({
                              ...r,
                              handoffMode: e.target.value as ChainHandoffMode,
                            }))
                          }
                        >
                          <option value="on_complete">当前运镜播完后无缝接续</option>
                          <option value="immediate">检测到轨迹后立即切换播放</option>
                        </select>
                      </label>
                      <label className="field" style={{ marginBottom: 4 }}>
                        <span>指定后续机位 (可选)</span>
                        <select
                          value={rule.targetCameraId || ""}
                          onChange={(e) =>
                            updateChainRule(rule.id, (r) => ({ ...r, targetCameraId: e.target.value }))
                          }
                        >
                          <option value="">按目标点位机位权重随机抽取</option>
                          {(targetZone?.cameras || []).map((cam) => (
                            <option key={cam.id} value={cam.id}>
                              {cam.name} (权重 {cam.weight})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field" style={{ marginBottom: 4 }}>
                        <span>检测条件来源</span>
                        <select
                          value={rule.conditionMode}
                          onChange={(e) => {
                            const nextMode = e.target.value as ChainConditionMode;
                            updateChainRule(rule.id, (r) => ({
                              ...r,
                              conditionMode: nextMode,
                              ...(nextMode === "zone_empty"
                                ? { priority: Math.max(r.priority, 9), weight: Math.max(r.weight, 95) }
                                : {}),
                            }));
                            if (editTarget === "chain_rule" && activeChainRule?.id === rule.id) {
                              if (nextMode === "trajectory") setRadarClickMode("rule_trajectory");
                              else if (nextMode === "directional") setRadarClickMode("rule_heading");
                              else setRadarClickMode("rule_center");
                            }
                          }}
                        >
                          <option value="target_trigger">复用目标点位自身进入/轨迹条件</option>
                          <option value="zone_empty">指定区域无人 (高概率空镜 ×2.5)</option>
                          <option value="trajectory">自定义玩家移动轨迹走廊</option>
                          <option value="directional">自定义玩家行动方向与速度</option>
                          <option value="stationary_hold">自定义原地静态架枪检测</option>
                          <option value="zone_entry">自定义点位半径内出现选手</option>
                        </select>
                      </label>
                      <label className="field" style={{ marginBottom: 4 }}>
                        <span>最早响应进度 & 规则优先级 <small>{Math.round(rule.minProgress * 100)}% · P{rule.priority}</small></span>
                        <div style={{ display: "flex", gap: 8 }}>
                          <input
                            type="number"
                            min={0}
                            max={95}
                            step={5}
                            value={Math.round(rule.minProgress * 100)}
                            onChange={(e) =>
                              updateChainRule(rule.id, (r) => ({
                                ...r,
                                minProgress: Math.max(0, Math.min(0.95, (Number(e.target.value) || 0) / 100)),
                              }))
                            }
                          />
                          <input
                            type="number"
                            min={1}
                            max={10}
                            value={rule.priority}
                            onChange={(e) =>
                              updateChainRule(rule.id, (r) => ({
                                ...r,
                                priority: Math.max(1, Math.min(10, Number(e.target.value) || 7)),
                              }))
                            }
                          />
                        </div>
                      </label>
                    </div>

                    {rule.conditionMode !== "target_trigger" && (
                      <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 8 }}>
                        <div className="form-grid">
                          <label className="field" style={{ marginBottom: 0 }}>
                            <span>{rule.conditionMode === "zone_empty" ? "空区检测阵营 (要求 0 人)" : "判定阵营 & 最少人数"}</span>
                            <div style={{ display: "flex", gap: 6 }}>
                              <select
                                value={rule.team || ""}
                                onChange={(e) =>
                                  updateChainRule(rule.id, (r) => ({
                                    ...r,
                                    team: e.target.value as "CT" | "T" | "ANY" | "",
                                  }))
                                }
                              >
                                <option value="">跟随目标点位</option>
                                <option value="T">T 方</option>
                                <option value="CT">CT 方</option>
                                <option value="ANY">双方 (ANY · 全场)</option>
                              </select>
                              {rule.conditionMode === "zone_empty" ? (
                                <span className="badge lime" style={{ alignSelf: "center", whiteSpace: "nowrap" }}>
                                  0 人 · ×2.5
                                </span>
                              ) : (
                                <input
                                  type="number"
                                  min={1}
                                  max={5}
                                  style={{ width: 58 }}
                                  value={rule.minPlayers ?? 1}
                                  onChange={(e) =>
                                    updateChainRule(rule.id, (r) => ({
                                      ...r,
                                      minPlayers: Math.max(1, Math.min(5, Number(e.target.value) || 1)),
                                    }))
                                  }
                                />
                              )}
                            </div>
                          </label>

                          {rule.conditionMode === "trajectory" ? (
                            <label className="field" style={{ marginBottom: 0 }}>
                              <span>走廊半宽 / 方向容差 / 最低速度 <small>±{rule.pathCorridorRadius ?? 260}u · ±{rule.headingTolerance ?? 75}° · {rule.minSpeed ?? 60}u/s</small></span>
                              <div style={{ display: "flex", gap: 6 }}>
                                <input
                                  type="number"
                                  min={80}
                                  max={650}
                                  step={20}
                                  value={rule.pathCorridorRadius ?? 260}
                                  onChange={(e) =>
                                    updateChainRule(rule.id, (r) => ({
                                      ...r,
                                      pathCorridorRadius: Math.max(60, Math.min(800, Number(e.target.value) || 260)),
                                    }))
                                  }
                                />
                                <input
                                  type="number"
                                  min={15}
                                  max={175}
                                  step={5}
                                  value={rule.headingTolerance ?? 75}
                                  onChange={(e) =>
                                    updateChainRule(rule.id, (r) => ({
                                      ...r,
                                      headingTolerance: Math.max(10, Math.min(180, Number(e.target.value) || 75)),
                                    }))
                                  }
                                />
                                <input
                                  type="number"
                                  min={0}
                                  max={300}
                                  step={10}
                                  value={rule.minSpeed ?? 60}
                                  onChange={(e) =>
                                    updateChainRule(rule.id, (r) => ({
                                      ...r,
                                      minSpeed: Math.max(0, Number(e.target.value) || 0),
                                    }))
                                  }
                                />
                              </div>
                            </label>
                          ) : (
                            <label className="field" style={{ marginBottom: 0 }}>
                              <span>检测半径 (u) {rule.conditionMode === "directional" ? "& 方向角/容差/最低速度" : rule.conditionMode === "stationary_hold" ? "& 最高静速" : ""}</span>
                              <div style={{ display: "flex", gap: 6 }}>
                                <input
                                  type="number"
                                  min={120}
                                  max={1200}
                                  step={20}
                                  value={rule.radius ?? 440}
                                  onChange={(e) =>
                                    updateChainRule(rule.id, (r) => ({
                                      ...r,
                                      radius: Math.max(100, Number(e.target.value) || 440),
                                    }))
                                  }
                                />
                                {rule.conditionMode === "directional" && (
                                  <>
                                    <input
                                      type="number"
                                      min={-180}
                                      max={180}
                                      value={rule.headingDeg ?? 90}
                                      onChange={(e) =>
                                        updateChainRule(rule.id, (r) => ({
                                          ...r,
                                          headingDeg: wrapDeg(Number(e.target.value) || 0),
                                        }))
                                      }
                                    />
                                    <input
                                      type="number"
                                      min={15}
                                      max={175}
                                      value={rule.headingTolerance ?? 75}
                                      onChange={(e) =>
                                        updateChainRule(rule.id, (r) => ({
                                          ...r,
                                          headingTolerance: Number(e.target.value) || 75,
                                        }))
                                      }
                                    />
                                    <input
                                      type="number"
                                      min={0}
                                      max={300}
                                      value={rule.minSpeed ?? 60}
                                      onChange={(e) =>
                                        updateChainRule(rule.id, (r) => ({
                                          ...r,
                                          minSpeed: Number(e.target.value) || 0,
                                        }))
                                      }
                                    />
                                  </>
                                )}
                                {rule.conditionMode === "stationary_hold" && (
                                  <input
                                    type="number"
                                    min={10}
                                    max={120}
                                    value={rule.maxHoldSpeed ?? 45}
                                    onChange={(e) =>
                                      updateChainRule(rule.id, (r) => ({
                                        ...r,
                                        maxHoldSpeed: Number(e.target.value) || 45,
                                      }))
                                    }
                                  />
                                )}
                              </div>
                            </label>
                          )}
                        </div>

                        {rule.conditionMode === "trajectory" && (
                          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                            <span style={{ fontSize: 10, color: "#f8a5ff" }}>
                              已标定 {(rule.movementPath || []).length} 个走廊节点 (M1..M{(rule.movementPath || []).length})
                            </span>
                            <button
                              type="button"
                              className={`radar-mode-btn ${isRuleEditingTraj ? "selected" : ""}`}
                              onClick={() => {
                                setActiveChainRuleId(rule.id);
                                setEditTarget("chain_rule");
                                setRadarClickMode("rule_trajectory");
                              }}
                            >
                              在左侧雷达点击/拖拽走廊
                            </button>
                            {(rule.movementPath || []).length >= 2 && (
                              <button
                                type="button"
                                className="radar-mode-btn"
                                onClick={() =>
                                  updateChainRule(rule.id, (r) => ({
                                    ...r,
                                    movementPath: [...(r.movementPath || [])].reverse(),
                                  }))
                                }
                              >
                                反转方向
                              </button>
                            )}
                            <button
                              type="button"
                              className="radar-mode-btn"
                              onClick={() => updateChainRule(rule.id, (r) => ({ ...r, movementPath: [] }))}
                            >
                              清空走廊
                            </button>
                          </div>
                        )}

                        {rule.conditionMode !== "trajectory" && (
                          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className={`radar-mode-btn ${editTarget === "chain_rule" && activeChainRule?.id === rule.id && radarClickMode === "rule_center" ? "selected" : ""}`}
                              onClick={() => {
                                setActiveChainRuleId(rule.id);
                                setEditTarget("chain_rule");
                                setRadarClickMode("rule_center");
                              }}
                            >
                              点击地图定检测中心
                            </button>
                            {rule.conditionMode === "directional" && (
                              <button
                                type="button"
                                className={`radar-mode-btn ${editTarget === "chain_rule" && activeChainRule?.id === rule.id && radarClickMode === "rule_heading" ? "selected" : ""}`}
                                onClick={() => {
                                  setActiveChainRuleId(rule.id);
                                  setEditTarget("chain_rule");
                                  setRadarClickMode("rule_heading");
                                }}
                              >
                                点击地图指移动方向
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* 5. Post-Trigger Suppression & Probability Decay Rules */}
            <div className="time-range-box" data-testid="suppression-rules-section">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <ShieldAlert size={13} className="lime-text" /> POST-TRIGGER SUPPRESSION &amp; PROBABILITY DECAY (触发本镜头后抑制/降权其他镜头)
                </span>
                <button
                  type="button"
                  data-testid="add-suppression-rule-btn"
                  className="button secondary"
                  style={{ minHeight: 26, padding: "3px 10px" }}
                  onClick={handleAddSuppressionRule}
                >
                  <Plus size={12} /> 新增抑制规则 ({draft.suppressionRules?.length || 0})
                </button>
              </div>
              <p style={{ fontSize: 10, color: "#80907a", margin: "6px 0 0" }}>
                当本回合自动触发了「{draft.name}」后，可设定在接下来多少秒内<strong>禁止触发</strong>或<strong>降低触发概率</strong>下列同图指定镜头（设 <code>0</code> 秒表示本回合剩余时间全程生效，新回合自动重置）。
              </p>

              {(draft.suppressionRules || []).map((sRule, sIdx) => (
                <div key={sRule.id} className="chain-rule-card" style={{ marginTop: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <strong style={{ fontSize: 11 }}>抑制规则 #{sIdx + 1}</strong>
                      <span className={`badge ${sRule.mode === "block" ? "warn" : "cyan"}`}>
                        {sRule.mode === "block"
                          ? sRule.durationSec <= 0
                            ? "本回合禁播下列镜头"
                            : `${sRule.durationSec}s 内禁播`
                          : `${sRule.durationSec <= 0 ? "本回合" : `${sRule.durationSec}s 内`}概率 ×${Math.round(sRule.probMultiplier * 100)}%`}
                      </span>
                      <span className="badge lime">已选 {sRule.targetZoneIds.length} 个镜头</span>
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={sRule.enabled}
                        className={`toggle ${sRule.enabled ? "on" : ""}`}
                        onClick={() => updateSuppressionRule(sRule.id, (r) => ({ ...r, enabled: !r.enabled }))}
                      >
                        <i />
                      </button>
                      <button
                        type="button"
                        className="radar-mode-btn"
                        style={{ padding: "2px 7px" }}
                        onClick={() =>
                          setDraft({
                            ...draft,
                            suppressionRules: (draft.suppressionRules || []).filter((x) => x.id !== sRule.id),
                          })
                        }
                      >
                        删除
                      </button>
                    </div>
                  </div>

                  <div className="form-grid" style={{ marginTop: 4 }}>
                    <label className="field" style={{ marginBottom: 4 }}>
                      <span>抑制方式</span>
                      <select
                        value={sRule.mode}
                        onChange={(e) =>
                          updateSuppressionRule(sRule.id, (r) => ({
                            ...r,
                            mode: e.target.value as SuppressionMode,
                          }))
                        }
                      >
                        <option value="block">指定秒数内不触发下列镜头</option>
                        <option value="reduce_prob">指定秒数内降低下列镜头触发概率</option>
                      </select>
                    </label>
                    <label className="field" style={{ marginBottom: 4 }}>
                      <span>持续时间 (秒) <small>{sRule.durationSec <= 0 ? "0 = 本回合剩余全程" : `播完后 ${sRule.durationSec}s`}</small></span>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        <input
                          type="number"
                          min={0}
                          max={180}
                          style={{ width: 68 }}
                          value={sRule.durationSec}
                          onChange={(e) =>
                            updateSuppressionRule(sRule.id, (r) => ({
                              ...r,
                              durationSec: Math.max(0, Math.min(180, Number(e.target.value) || 0)),
                            }))
                          }
                        />
                        {([
                          [0, "本回合全程"],
                          [15, "15s"],
                          [30, "30s"],
                          [45, "45s"],
                        ] as const).map(([sec, lbl]) => (
                          <button
                            key={sec}
                            type="button"
                            className={`radar-mode-btn ${sRule.durationSec === sec ? "selected" : ""}`}
                            style={{ padding: "2px 7px" }}
                            onClick={() => updateSuppressionRule(sRule.id, (r) => ({ ...r, durationSec: sec }))}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </label>
                    {sRule.mode === "reduce_prob" && (
                      <label className="field" style={{ marginBottom: 4, gridColumn: "1 / -1" }}>
                        <span>降低后触发概率倍率 <small>降至原概率 {Math.round(sRule.probMultiplier * 100)}%</small></span>
                        <input
                          type="range"
                          min={0.05}
                          max={0.9}
                          step={0.05}
                          value={sRule.probMultiplier}
                          onChange={(e) =>
                            updateSuppressionRule(sRule.id, (r) => ({
                              ...r,
                              probMultiplier: Number(e.target.value),
                            }))
                          }
                        />
                      </label>
                    )}
                  </div>

                  <div style={{ marginTop: 4 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 4 }}>
                      <span style={{ fontSize: 10, color: "#9eb398" }}>受影响的后续镜头（多选）：</span>
                      {otherZonesOnMap.length > 0 && (
                        <button
                          type="button"
                          className="radar-mode-btn"
                          style={{ padding: "1px 7px" }}
                          onClick={() =>
                            updateSuppressionRule(sRule.id, (r) => ({
                              ...r,
                              targetZoneIds: otherZonesOnMap.map((z) => z.id),
                            }))
                          }
                        >
                          全选同图其他镜头
                        </button>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {otherZonesOnMap.length === 0 ? (
                        <span style={{ fontSize: 10, color: "#6d7d69" }}>当前地图暂无其他可选点位。</span>
                      ) : (
                        otherZonesOnMap.map((z) => {
                          const checked = sRule.targetZoneIds.includes(z.id);
                          return (
                            <button
                              key={z.id}
                              type="button"
                              data-testid={`supp-target-${z.id}`}
                              className={`radar-mode-btn ${checked ? "selected" : ""}`}
                              style={checked ? { borderColor: "#dfff00", color: "#eef8ba" } : undefined}
                              onClick={() => toggleSuppressionTarget(sRule.id, z.id)}
                            >
                              {checked ? "✓ " : ""}{z.name}
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="quick-divider" />

            {/* 4. Multi-Camera Random Weighted Pool */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Video size={14} className="cyan-text" /> MULTI-CAMERA WEIGHTED POOL (单点位多镜头随机加权)
              </span>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {onRecordCameraForZone && (
                  <button
                    type="button"
                    data-testid="record-for-zone-btn"
                    className="button secondary"
                    style={{ minHeight: 26, padding: "3px 10px" }}
                    onClick={() => void onRecordCameraForZone(draft.id, draft.map)}
                  >
                    <Video size={12} /> 去游戏内为该点位录新机位
                  </button>
                )}
                <button
                  type="button"
                  className="button secondary"
                  style={{ minHeight: 26, padding: "3px 10px" }}
                  onClick={handleAddShotToZone}
                >
                  <Plus size={12} /> 新增随机镜头 ({draft.cameras.length})
                </button>
              </div>
            </div>

            <div className="camera-pool-grid">
              {draft.cameras.map((cam) => {
                const isActive = activeShot?.id === cam.id;
                const probPct =
                  cam.enabled && cam.waypoints.length >= 2 && totalEnabledShotWeight > 0
                    ? Math.round((cam.weight / totalEnabledShotWeight) * 100)
                    : 0;
                return (
                  <div
                    key={cam.id}
                    className={`camera-shot-card ${isActive ? "selected" : ""} ${!cam.enabled ? "disabled" : ""}`}
                    onClick={() => setSelectedShotId(cam.id)}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <strong style={{ fontSize: 11 }}>{cam.name}</strong>
                      <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                        {cam.stopOnPlayerExit && <span className="badge amber">离区即停</span>}
                        <span className="badge cyan">{probPct}% 概率</span>
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 10, color: "#8d9d86" }}>
                      <span>
                        权重: {cam.weight} · {cam.camera.durationSec}s · {cam.camera.lookAtMode} · {cam.waypoints.length} 航点
                      </span>
                      <div style={{ display: "flex", gap: 4 }}>
                        <button
                          type="button"
                          className="radar-mode-btn"
                          style={{ padding: "2px 6px" }}
                          onClick={(e) => {
                            e.stopPropagation();
                            void onTriggerCinematic(draft.id, cam.id);
                          }}
                        >
                          试飞
                        </button>
                        {draft.cameras.length > 1 && (
                          <button
                            type="button"
                            className="radar-mode-btn"
                            style={{ padding: "2px 6px" }}
                            onClick={(e) => {
                              e.stopPropagation();
                              const remaining = draft.cameras.filter((x) => x.id !== cam.id);
                              setDraft({ ...draft, cameras: remaining });
                              if (selectedShotId === cam.id) setSelectedShotId(remaining[0]?.id || "");
                            }}
                          >
                            删
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Active Shot Details & Motion Params */}
            {activeShot && (
              <div className="time-range-box">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
                  <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Sliders size={13} className="cyan-text" /> 当前镜头细节: {activeShot.name}
                  </span>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <button
                      type="button"
                      className="radar-mode-btn"
                      onClick={() => setRadarClickMode("waypoint")}
                    >
                      在雷达图点击追加航点
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={activeShot.enabled}
                      className={`toggle ${activeShot.enabled ? "on" : ""}`}
                      onClick={() => updateShot(activeShot.id, (s) => ({ ...s, enabled: !s.enabled }))}
                    >
                      <i />
                    </button>
                  </div>
                </div>

                <div className="setting-row" style={{ marginBottom: 8, borderTop: 0, padding: "4px 0 8px", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                  <div>
                    <strong>玩家离开判定位置立刻停止运镜</strong>
                    <span>开启后，当触发点位内的玩家离开区域范围（或空区有人进入）立即中止本机位运镜并切回第一视角</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    data-testid="toggle-shot-stop-on-exit"
                    aria-label="玩家离开判定位置立刻停止运镜"
                    aria-checked={Boolean(activeShot.stopOnPlayerExit)}
                    className={`toggle ${activeShot.stopOnPlayerExit ? "on" : ""}`}
                    onClick={() =>
                      updateShot(activeShot.id, (s) => ({ ...s, stopOnPlayerExit: !s.stopOnPlayerExit }))
                    }
                  >
                    <i />
                  </button>
                </div>

                <div className="form-grid">
                  <label className="field">
                    <span>镜头名称</span>
                    <input
                      value={activeShot.name}
                      onChange={(e) => updateShot(activeShot.id, (s) => ({ ...s, name: e.target.value }))}
                    />
                  </label>
                  <label className="field">
                    <span>本镜头随机抽取权重 <small>{activeShot.weight} (相对权重)</small></span>
                    <input
                      type="range"
                      min={1}
                      max={100}
                      step={1}
                      value={activeShot.weight}
                      onChange={(e) =>
                        updateShot(activeShot.id, (s) => ({ ...s, weight: Number(e.target.value) }))
                      }
                    />
                  </label>
                  <label className="field">
                    <span>基础运镜时长 <small>{activeShot.camera.durationSec} s</small></span>
                    <div className="duration-input-row">
                      <input
                        type="range"
                        min={0.5}
                        max={60}
                        step={0.1}
                        value={Math.min(60, Math.max(0.5, activeShot.camera.durationSec))}
                        onChange={(e) => updateActiveShotCamera({ durationSec: Number(e.target.value) })}
                      />
                      <div className="duration-num-wrap">
                        <input
                          type="number"
                          data-testid="shot-duration-number"
                          min={0.3}
                          max={180}
                          step={0.1}
                          value={durText}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setDurText(raw);
                            const num = Number(raw);
                            if (raw.trim() !== "" && Number.isFinite(num) && num >= 0.3 && num <= 180) {
                              updateActiveShotCamera({ durationSec: Number(num.toFixed(2)) });
                            }
                          }}
                          onBlur={() => {
                            const clamped = Math.min(
                              180,
                              Math.max(0.3, Number(durText) || activeShot.camera.durationSec || 5)
                            );
                            const rounded = Number(clamped.toFixed(2));
                            setDurText(String(rounded));
                            updateActiveShotCamera({ durationSec: rounded });
                          }}
                        />
                        <em>s</em>
                      </div>
                    </div>
                  </label>
                  <label className="field">
                    <span>速度倍率 <small>{activeShot.camera.speedMultiplier.toFixed(2)}x</small></span>
                    <input
                      type="range"
                      min={0.3}
                      max={2.4}
                      step={0.05}
                      value={activeShot.camera.speedMultiplier}
                      onChange={(e) => updateActiveShotCamera({ speedMultiplier: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field">
                    <span>缓动插值曲线</span>
                    <select
                      value={activeShot.camera.easeMode}
                      onChange={(e) => updateActiveShotCamera({ easeMode: e.target.value as EaseMode })}
                    >
                      <option value="cosine">Cosine Ease-In-Out (慢启慢停)</option>
                      <option value="cubic">Cubic (中段急推加速)</option>
                      <option value="ease_out">Ease-Out (高速切入渐停)</option>
                      <option value="linear">Linear (匀速轨道)</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>镜头朝向模式 (LookAt)</span>
                    <select
                      value={activeShot.camera.lookAtMode}
                      onChange={(e) => updateActiveShotCamera({ lookAtMode: e.target.value as LookAtMode })}
                    >
                      <option value="blend">混合模式 (路径角度 + 选手追踪)</option>
                      <option value="track_centroid">自动追踪选手群体中心</option>
                      <option value="track_lead">自动锁焦领头选手</option>
                      <option value="path">纯预设路径视角 (Path Angles)</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>LookAt 权重 <small>{Math.round(activeShot.camera.lookAtWeight * 100)}%</small></span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={activeShot.camera.lookAtWeight}
                      onChange={(e) => updateActiveShotCamera({ lookAtWeight: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field">
                    <span>动态 Z 轴高度偏移 <small>{activeShot.camera.zOffset} u</small></span>
                    <input
                      type="range"
                      min={-140}
                      max={260}
                      step={10}
                      value={activeShot.camera.zOffset}
                      onChange={(e) => updateActiveShotCamera({ zOffset: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field">
                    <span>FOV 缩放偏移 <small>{activeShot.camera.fovOffset}°</small></span>
                    <input
                      type="range"
                      min={-20}
                      max={30}
                      step={1}
                      value={activeShot.camera.fovOffset}
                      onChange={(e) => updateActiveShotCamera({ fovOffset: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field">
                    <span>过弯电影压倾角 (Roll) <small>{activeShot.camera.rollBankDeg}°</small></span>
                    <input
                      type="range"
                      min={0}
                      max={14}
                      step={1}
                      value={activeShot.camera.rollBankDeg}
                      onChange={(e) => updateActiveShotCamera({ rollBankDeg: Number(e.target.value) })}
                    />
                  </label>
                </div>

                {/* Compact Waypoint Table */}
                <table className="mini-waypoint-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>X</th>
                      <th>Y</th>
                      <th>Z</th>
                      <th>Yaw</th>
                      <th>FOV</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeShot.waypoints.map((w, idx) => (
                      <tr key={idx}>
                        <td style={{ color: "#59f2ff", fontWeight: 700 }}>{idx + 1}</td>
                        {(["x", "y", "z", "rY", "fov"] as const).map((field) => (
                          <td key={field}>
                            <input
                              type="number"
                              value={w[field]}
                              onChange={(e) => {
                                const val = Number(e.target.value) || 0;
                                updateShot(activeShot.id, (s) => ({
                                  ...s,
                                  waypoints: s.waypoints.map((pt, i) =>
                                    i === idx ? { ...pt, [field]: val } : pt
                                  ),
                                }));
                              }}
                            />
                          </td>
                        ))}
                        <td>
                          <button
                            type="button"
                            className="radar-mode-btn"
                            style={{ padding: "2px 6px" }}
                            onClick={() =>
                              updateShot(activeShot.id, (s) => ({
                                ...s,
                                waypoints: s.waypoints.filter((_, i) => i !== idx),
                              }))
                            }
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ) : (
          <section className="card" style={{ padding: 24 }}>
            <h3>{activeMap} 地图暂无选定运镜点位</h3>
            <p style={{ color: "#80907a", fontSize: 12 }}>
              点击上方「新建 {activeMap.replace("de_", "").toUpperCase()} 点位」按钮，即可为该地图创建带回合时间权重、方向轨迹标定与多随机机位的预设运镜规则。
            </p>
          </section>
        )}
      </div>
    </div>
  );
};
