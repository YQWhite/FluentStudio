import express from "express";
import fs from "node:fs";
import path from "node:path";
import { KillPredictor } from "./kill-predictor.mjs";
import { CinematicPredictor, normalizeZone } from "./cinematic-predictor.mjs";
import { HlaeBridge } from "./hlae-bridge.mjs";
import { DemoTrainer, loadDemoParser } from "./demo-trainer.mjs";
import { isFirearmWeapon, isRealEnemyHurt, isUtilityDamageWeapon } from "./models/features.mjs";
import mapsMeta from "../../shared/maps.json" with { type: "json" };
import campathTools from "../../shared/fluentcampath.cjs";
import { attachDefaultCameraCleanup } from './default-camera-cleanup.mjs';

const { createFluentCampath, parseFluentCampath } = campathTools;
const CAMPACKS_LIBRARY_VERSION = "campacks-80-20261216";

export const MANUAL_SUPPRESSION_MS = 1000;

export function attachObserverEngine({ app, io: sockets, server, rootDir, resourcesDir, canAccess, identity, accountIdentity, token, getConfiguration, getConfigurationOwner, saveConfiguration, canWrite = () => true }) {
  const router = express.Router();
  const io = sockets.of("/observer");
  router.use((req, res, next) => {
    if (!ensureAccess()) return res.status(403).json({ error: "AI 导播仅向旗舰版开放", code: "FLAGSHIP_REQUIRED" });
    if (req.method !== "GET" && !canWrite()) return res.status(409).json({ error: "AI 导播配置当前为只读" });
    next();
  });
  app.use("/api/observer", router);
  io.use((socket, next) => {
    if (!canAccess()) return next(new Error("AI 导播仅向旗舰版开放"));
    socket.data.observerAccount = identity();
    next();
  });
  const savedDir = path.join(rootDir, "data");
  fs.mkdirSync(savedDir, { recursive: true });
  const presets = path.join(savedDir, "cinematics.json");
  const settingsFile = path.join(savedDir, "controls.json");
  const defaultPreset = path.join(resourcesDir, "data", "cinematics.json");
  const defaults = new CinematicPredictor(defaultPreset, { readOnly: true }).configuration();
  const killPredictor = new KillPredictor(path.join(rootDir, "models", "checkpoints"), path.join(resourcesDir, "models", "checkpoints"));
  const builtinModelFilename = "fluent_kill_transformer.json";
  const builtinModel = JSON.parse(fs.readFileSync(path.join(resourcesDir, "models", "checkpoints", builtinModelFilename), "utf8"));
  const cinematicPredictor = new CinematicPredictor(defaultPreset, { onSave: cinematics => saveControls({ cinematics }) });
  const off = { autoSwitchEnabled: false, manualSuppressEnabled: false, manualSuppressMs: MANUAL_SUPPRESSION_MS };
  const baseStrategy = {...killPredictor.strategy, ...off};
  const legacyControls = readControls();
  let controls = {};
  let activeIdentity;
  let appliedConfiguration;
  let configuredOwner;
  const sessionConfigurations = new Map();
  const currentKey = () => identity() || "";
  function readControls() {
    try {
      const saved = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    } catch { return {}; }
  }
  function accountControls() { return controls; }
  attachDefaultCameraCleanup({
    app, directory: savedDir, identity: accountIdentity,
    canWrite,
    readConfiguration: () => {
      const owner = getConfigurationOwner();
      if (owner && owner !== accountIdentity()) return null;
      const saved = getConfiguration();
      return saved === undefined ? initialConfiguration(accountIdentity(), true) : saved;
    },
    saveConfiguration: next => {
      if (getConfigurationOwner() && getConfigurationOwner() !== accountIdentity())
        throw Object.assign(new Error('账号配置已切换，请重新确认。'), { status: 409 });
      saveConfiguration(next, accountIdentity());
      ensureAccess();
    },
  });
  function saveControls(patch) {
    if (!currentKey() || !canAccess() || !canWrite()) throw new Error("AI 导播配置当前为只读");
    const next = { ...controls, ...patch, version: 1 };
    saveConfiguration(next, currentKey());
    controls = next;
    appliedConfiguration = getConfiguration();
    configuredOwner = currentKey();
  }

  function initialConfiguration(key, useLegacy) {
    const old = useLegacy && Object.hasOwn(legacyControls, key) ? legacyControls[key] || {} : {};
    const legacy = useLegacy && fs.existsSync(presets) ? new CinematicPredictor(presets, { readOnly: true }) : null;
    return {
      version: 1, strategy: strategyPatch(old.strategy), onboarded: old.onboarded === true,
      cinematicEnabled: old.cinematicEnabled === true, cinematics: legacy && !legacy.loadError ? legacy.configuration() : defaults,
    };
  }

  // 当前账号无导播访问权限时，导出仍可读取无归属或属于当前账号的已有配置。
  function readConfiguration() {
    if (!ensureAccess()) {
      const owner = getConfigurationOwner();
      return !owner || owner === accountIdentity() ? getConfiguration() : undefined;
    }
    return controls;
  }

  function modelChoices() {
    const options = killPredictor.listCheckpoints();
    const model = controls.customModel;
    if (model && !options.some(item => item.filename === model.filename)) {
      const info = model.model.metadata || {};
      options.unshift({ id: model.filename, filename: model.filename, name: info.name || model.filename,
        trainedAt: info.trained_at || "", bestAuc: info.best_auc || 0, top1Acc: info.best_top1_acc || 0,
        top2Acc: info.best_top2_acc || 0, samples: info.samples || 0, demos: [], featureImportance: info.feature_importance || [],
        history: info.history || [], hasPt: false, active: true });
    }
    return options;
  }

  function selectModel(filename) {
    if (controls.customModel?.filename === filename && !fs.existsSync(killPredictor.checkpointPath(filename))) {
      return killPredictor.useModel(filename, controls.customModel.model);
    }
    const selected = killPredictor.readModel(filename);
    const builtin = filename === builtinModelFilename && killPredictor.checkpointPath(filename) === path.join(killPredictor.builtInCheckpoints, filename);
    // Training metadata can contain filenames from this machine. Only the numeric model and public labels travel.
    const metadata = Object.fromEntries(Object.entries(selected.metadata || {})
      .filter(([key]) => !["demos", "demo_paths", "source_path"].includes(key)));
    saveControls({ customModel: builtin ? null : { filename, model: { ...selected, metadata } } });
    return killPredictor.useModel(filename, selected);
  }
  let mode = "live"; // "live" | "demo_replay"
  let liveConnected = false;
  let lastLiveAt = 0;
  let lastGsiAt = 0;
  let lastHlaeTelemetryAt = 0;
  let latestHlaeFrame = null;
  let latestGsiFrame = null;
  let gsiPlayerExtras = new Map(); // steamid -> { armor, flash, scoped }
  let lastGsiMap = "de_dust2";
  let lastGsiScore = { CT: 0, T: 0 };
  let lastGsiRound = 1;
  let lastGsiBombPlanted = false;
  let lastGsiFreeze = false;
  let lastGsiRoundOver = false;
  let gsiRoundPhase = "";
  let gsiPhaseUpdatedAt = 0;
  let gsiRoundLiveStartAt = 0;
  let lastGsiElapsedSec = 0;
  let lastGsiPauseActive = false;
  let lastGsiPauseType = "";
  let lastGsiPauseEndsIn = null;
  let lastGsiPauseUpdatedAt = 0;
  let hlaeBombPlanted = false;
  let hlaeFreeze = false;
  let hlaeRoundPhase = "live";
  let hlaePhaseUpdatedAt = 0;
  let hlaeRoundStartAt = 0;
  let serverRoundEpoch = 0;
  let lastHlaeRoundStartAt = 0;
  let lastGsiRoundChangeAt = 0;
  let pendingKillEvent = null;
  let pendingHurtEvent = null;
  let pendingFireEvents = [];
  const gsiPlayerAmmo = new Map(); // steamid -> { weapon, ammoClip }
  let lastPlayerMotionCache = new Map();
  let demoPlayback = null;
  let latestSnapshot = null;
  let trainingIdentity = "";

  // HLAE 刚报开局时优先采用其阶段，避免稍晚到达的 GSI 冻结帧将阶段拨回。
  function resolveEffectivePhase(now) {
    if (
      hlaePhaseUpdatedAt > 0 &&
      now - hlaePhaseUpdatedAt < 2500 &&
      hlaeRoundPhase === "live" &&
      gsiRoundPhase === "freezetime"
    ) {
      return "live";
    }
    if (hlaePhaseUpdatedAt > 0 && gsiPhaseUpdatedAt > 0) {
      return hlaePhaseUpdatedAt >= gsiPhaseUpdatedAt ? hlaeRoundPhase : gsiRoundPhase;
    }
    if (hlaePhaseUpdatedAt > 0) return hlaeRoundPhase;
    if (gsiRoundPhase) return gsiRoundPhase;
    return "live";
  }

  // 按数据源分别缓存每位选手的上一帧，避免 HLAE 和 GSI 交替上报时混算速度。
  function computePlayerKinematics(steamid, x, y, z, pitch, yaw, now, source = "hlae") {
    const cacheKey = `${source}:${steamid}`;
    const prev = lastPlayerMotionCache.get(cacheKey);
    const dt = prev ? Math.max(0.05, (now - prev.at) / 1000) : 0.1;
    const vx = prev ? (x - prev.x) / dt : 0;
    const vy = prev ? (y - prev.y) / dt : 0;
    const vz = prev ? (z - prev.z) / dt : 0;
    const rawDyaw = prev ? (((yaw - prev.yaw + 180) % 360 + 360) % 360 - 180) / dt : 0;
    const rawDpitch = prev ? (pitch - prev.pitch) / dt : 0;
    const angVelYaw = prev ? Number(prev.angVelYaw || 0) * 0.5 + rawDyaw * 0.5 : 0;
    const angVelPitch = prev ? Number(prev.angVelPitch || 0) * 0.5 + rawDpitch * 0.5 : 0;
    lastPlayerMotionCache.set(cacheKey, { x, y, z, pitch, yaw, angVelYaw, angVelPitch, at: now });
    return { vx, vy, vz, angVelYaw, angVelPitch };
  }

  // 直播与录像切换时清空待消费事件和镜头运行态，避免把上一个数据源的状态带入。
  function switchMode(next, forceReset = false) {
    if (!["live", "demo_replay"].includes(next)) return;
    if (mode === next && !forceReset) return;
    mode = next;
    pendingFireEvents = [];
    pendingKillEvent = null;
    pendingHurtEvent = null;
    gsiPlayerAmmo.clear();
    lastPlayerMotionCache.clear();
    killPredictor.resetSmoothing(true);
    cinematicPredictor.resetRuntime();
    lastGsiPauseActive = false;
    lastGsiPauseType = "";
    lastGsiPauseEndsIn = null;
    hlaeBridge.state.lastObservedSteamId = null;
    hlaeBridge.state.cinematicActive = false;
    hlaeBridge.state.cinematicIsManual = false;
    hlaeBridge.state.cinematicClipId = null;
  }

  function makeUniqueCinematicId(rawBaseId) {
    let clean = String(rawBaseId || "")
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!clean || clean === "custom_hlae_cam") {
      clean = `hlae_cam_${Date.now()}`;
    }
    const existingIds = new Set(cinematicPredictor.cinematics.map((c) => c.id));
    if (!existingIds.has(clean)) return clean;
    let seq = 2;
    while (existingIds.has(`${clean}_${seq}`)) seq++;
    return `${clean}_${seq}`;
  }

  function makeUniqueCameraId(zone, rawBaseId) {
    const existingIds = new Set((zone?.cameras || []).map((c) => c.id));
    let clean = String(rawBaseId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    if (!clean || clean === "custom_hlae_cam") {
      clean = `${zone.id}_cam_${(zone?.cameras?.length || 0) + 1}`;
    }
    if (!existingIds.has(clean)) return clean;
    let seq = 2;
    while (existingIds.has(`${clean}_${seq}`)) seq++;
    return `${clean}_${seq}`;
  }

  function buildAutoPresetName(mapName = "de_dust2") {
    const shortMap = String(mapName || "de_dust2").replace("de_", "").toUpperCase();
    const existingRecorded = cinematicPredictor.cinematics.filter(
      (c) => c.map === mapName && (c.source === "hlae-recorded" || String(c.id).includes("hlae"))
    ).length;
    return `${shortMap} · HLAE 录制点位 #${existingRecorded + 1}`;
  }

  // 新录制预设用轨迹中点和首尾方向初始化触发区，再按触发类型填入阵营和重入规则。
  function buildRecordedZonePreset({ id, name, mapName, source, pts, camCfg, data }) {
    const mid = pts[Math.floor(pts.length / 2)] || { x: 0, y: 0, z: 20 };
    const first = pts[0] || mid;
    const last = pts[pts.length - 1] || mid;
    const headingDeg = Math.round((Math.atan2(last.y - first.y, last.x - first.x) * 180) / Math.PI);
    const triggerType = data.triggerType || "zone_entry";
    const isEmpty = triggerType === "zone_empty";
    const isCombat3p = triggerType === "combat_third_person";
    const isPause = triggerType === "match_pause";
    return {
      id,
      name,
      map: mapName,
      enabled: true,
      priority: Number(data.priority || (isEmpty || isCombat3p ? 9 : isPause ? 8 : 7)),
      weight: Number(data.zoneWeight ?? (isEmpty ? 95 : isCombat3p ? 90 : isPause ? 80 : 65)),
      source,
      trigger: {
        type: triggerType,
        center: [Math.round(mid.x), Math.round(mid.y), Math.round(mid.z)],
        radius: Number(data.radius || (isEmpty ? 520 : 460)),
        team: isCombat3p || isPause ? "ANY" : data.team || (isEmpty ? "ANY" : "T"),
        minPlayers: isEmpty || isPause ? 1 : isCombat3p ? Number(data.minCTPlayers || 1) + Number(data.minTPlayers || 1) : Number(data.minPlayers || 2),
        minCTPlayers: Number(data.minCTPlayers ?? 1),
        minTPlayers: Number(data.minTPlayers ?? 1),
        movementMode: isEmpty || isCombat3p || isPause ? "any" : data.movementMode || "any",
        headingDeg,
        headingTolerance: 85,
        roundTimeMinSec: Number(data.roundTimeMinSec ?? (isEmpty ? 6 : 0)),
        roundTimeMaxSec: Number(data.roundTimeMaxSec ?? (isEmpty ? 105 : 115)),
        cooldownSec: isEmpty ? 18 : isCombat3p ? 14 : isPause ? 18 : 22,
        maxTriggersPerRound: isPause ? 0 : isEmpty ? 2 : 1,
        requireReentry: !isEmpty && !isPause,
        predictLookaheadSec: 1.5,
      },
      cameras: [
        {
          id: `${id}_cam_1`,
          name: data.cameraName || "主镜头",
          weight: Number(data.cameraWeight ?? 60),
          enabled: true,
          stopOnPlayerExit: Boolean(data.stopOnPlayerExit),
          camera: camCfg,
          waypoints: pts,
        },
      ],
    };
  }

  const MENU_DURATIONS = [3.0, 4.0, 5.0, 5.5, 6.5, 8.0, 10.0, 12.0];
  const MENU_LOOKATS = ["blend", "path", "track_centroid", "track_lead"];
  const MENU_WEIGHTS = [25, 40, 50, 65, 80, 100];
  const MENU_TRIGGERS = ["zone_entry", "zone_empty", "combat_third_person", "match_pause", "round_freeze_start", "bomb_planted"];
  const MENU_ROW_COUNT = 7;

  const TRIGGER_LABELS_ZH = {
    zone_entry: "点位进入/架枪",
    zone_empty: "区域无人空镜",
    combat_third_person: "交火第三视角",
    match_pause: "暂停时运镜",
    round_freeze_start: "开局慢镜全景",
    bomb_planted: "下包残局环绕",
  };

  const LOOKAT_LABELS_ZH = {
    blend: "混合追踪",
    path: "纯路径角",
    track_centroid: "群体中心",
    track_lead: "锁焦领头",
  };

  function resolveCurrentRecorderMap() {
    return latestHlaeFrame?.map || latestGsiFrame?.map || lastGsiMap || "de_dust2";
  }

  function computePathStats(waypoints, durationSec) {
    const pts = Array.isArray(waypoints) ? waypoints : [];
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
      const dx = Number(pts[i].x || 0) - Number(pts[i - 1].x || 0);
      const dy = Number(pts[i].y || 0) - Number(pts[i - 1].y || 0);
      const dz = Number(pts[i].z || 0) - Number(pts[i - 1].z || 0);
      len += Math.hypot(dx, dy, dz);
    }
    const pathLength = Math.round(len);
    const dur = Math.max(0.3, Number(durationSec || 5.5));
    return {
      pathLength,
      estimatedSpeed: pts.length >= 2 ? Math.round(pathLength / dur) : 0,
    };
  }

  function cycleListValue(list, currentVal, dir = 1) {
    if (!list || list.length === 0) return currentVal;
    const idx = list.indexOf(currentVal);
    if (idx < 0) return list[0];
    return list[(idx + dir + list.length) % list.length];
  }

  const hlaeBridge = new HlaeBridge({
    server, token, canAccess, identity,
    // HLAE 提供位置与视角，缺少的护甲、闪光等数据按 SteamID 从最近的 GSI 缓存补齐。
    onTelemetry(data) {
      const now = Date.now();
      liveConnected = true;
      lastLiveAt = now;
      lastHlaeTelemetryAt = now;

      // Auto-switch to live when HLAE connects so demo_replay never fights real CS2
      if (mode !== "live") {
        switchMode("live");
      }

      if (data.cinematicActive && data.view) {
        cinematicPredictor.hlaeLiveCameraView = data.view;
      } else if (!data.cinematicActive) {
        cinematicPredictor.hlaeLiveCameraView = null;
      }

      const players = (data.players || []).map((p) => {
        const kin = computePlayerKinematics(p.steamid, p.x, p.y, p.z, p.pitch || 0, p.yaw || 0, now, "hlae");
        const extra = gsiPlayerExtras.get(String(p.steamid));
        return {
          slot: p.slot,
          steamid: String(p.steamid),
          name: p.name,
          team: p.team || (p.teamNum === 3 ? "CT" : "T"),
          alive: Number(p.health) > 0,
          health: Number(p.health || 0),
          armor: extra?.armor ?? 100,
          x: p.x,
          y: p.y,
          z: p.z,
          pitch: p.pitch || 0,
          yaw: p.yaw || 0,
          vx: kin.vx,
          vy: kin.vy,
          vz: kin.vz,
          angVelYaw: kin.angVelYaw,
          angVelPitch: kin.angVelPitch,
          weapon: p.weapon || extra?.weapon || "",
          weaponType: p.weaponType || extra?.weaponType || "",
          scoped: extra?.scoped ?? false,
          flash: extra?.flash ?? 0,
        };
      });

      if (players.length > 0) {
        const effectivePhase = resolveEffectivePhase(now);
        latestHlaeFrame = {
          source: "hlae",
          map: lastGsiMap,
          round: lastGsiRound,
          roundEpoch: serverRoundEpoch,
          score: lastGsiScore,
          bombPlanted: hlaeBombPlanted || lastGsiBombPlanted,
          isFreezePeriod: effectivePhase === "freezetime" || hlaeFreeze || lastGsiFreeze,
          isRoundOver: effectivePhase === "over" || lastGsiRoundOver,
          roundPhase: effectivePhase,
          elapsedSec: hlaeRoundStartAt > 0 ? Number(((now - hlaeRoundStartAt) / 1000).toFixed(1)) : lastGsiElapsedSec,
          players,
        };
      }
    },
    onGameEvent(ev) {
      if (!ev || !ev.name) return;
      const now = Date.now();
      if (ev.name === "player_death") {
        pendingKillEvent = { attackerSteamId: ev.attackerSteamId, victimSteamId: ev.victimSteamId, weapon: ev.weapon };
      } else if (ev.name === "player_hurt") {
        const hurtEv = {
          attackerSteamId: ev.attackerSteamId,
          victimSteamId: ev.victimSteamId,
          dmgHealth: Number(ev.dmgHealth || 0),
          weapon: ev.weapon || "",
        };
        const roster = latestHlaeFrame?.players || latestGsiFrame?.players || null;
        if (isRealEnemyHurt(hurtEv, roster, { minFirearmDmg: 8, minUtilityDmg: 25 })) {
          const curIsUtil = pendingHurtEvent ? isUtilityDamageWeapon(pendingHurtEvent.weapon) : true;
          const nextIsUtil = isUtilityDamageWeapon(hurtEv.weapon);
          if (
            !pendingHurtEvent ||
            (curIsUtil && !nextIsUtil) ||
            (curIsUtil === nextIsUtil && hurtEv.dmgHealth > Number(pendingHurtEvent.dmgHealth || 0))
          ) {
            pendingHurtEvent = hurtEv;
          }
        }
      } else if (ev.name === "weapon_fire" && isFirearmWeapon(ev.weapon)) {
        const shooterSteamId = String(ev.shooterSteamId || ev.victimSteamId || ev.attackerSteamId || "");
        if (shooterSteamId) {
          pendingFireEvents.push({
            shooterSteamId,
            weapon: ev.weapon || "",
            at: now,
            source: "hlae_fire",
          });
          if (pendingFireEvents.length > 20) pendingFireEvents = pendingFireEvents.slice(-20);
        }
      } else if (ev.name === "bomb_planted") {
        hlaeBombPlanted = true;
      } else if (ev.name === "round_end") {
        hlaeRoundPhase = "over";
        hlaeFreeze = false;
        hlaePhaseUpdatedAt = now;
      } else if (ev.name === "bomb_defused" || ev.name === "bomb_exploded" || ev.name === "round_start") {
        hlaeBombPlanted = false;
        hlaeFreeze = ev.name === "round_start";
        if (ev.name === "round_start") {
          pendingFireEvents = [];
          gsiPlayerAmmo.clear();
          if (now - lastGsiRoundChangeAt > 3000 && now - lastHlaeRoundStartAt > 3000) {
            serverRoundEpoch += 1;
          }
          lastHlaeRoundStartAt = now;
          hlaeRoundPhase = "freezetime";
          hlaePhaseUpdatedAt = now;
          hlaeRoundStartAt = now;
          gsiRoundLiveStartAt = 0;
          lastGsiElapsedSec = 0;
        } else {
          hlaeRoundStartAt = now;
        }
      } else if (ev.name === "round_freeze_end") {
        hlaeRoundPhase = "live";
        hlaeFreeze = false;
        hlaePhaseUpdatedAt = now;
        hlaeRoundStartAt = now;
        gsiRoundLiveStartAt = now;
        lastGsiElapsedSec = 0;
        if (now - lastGsiPauseUpdatedAt > 200) {
          lastGsiPauseActive = false;
          lastGsiPauseType = "";
          lastGsiPauseEndsIn = null;
        }
      }
    },
    onSavePreset(data) {
      const pts = data.waypoints || [];
      const inRecMode = Boolean(hlaeBridge.state.recordingMode);
      const menu = hlaeBridge.state.recorderMenu;
      const effectiveDur = Number(data.durationSec || (inRecMode ? menu.durationSec : 5.2));
      const camCfg = {
        durationSec: effectiveDur,
        ...(inRecMode && menu.lookAtMode ? { lookAtMode: menu.lookAtMode } : {}),
        ...(data.camera || {}),
      };
      const effectiveStopOnExit =
        data.stopOnPlayerExit !== undefined
          ? Boolean(data.stopOnPlayerExit)
          : inRecMode
            ? Boolean(menu.stopOnPlayerExit)
            : false;
      const effectiveCamWeight = Number(data.cameraWeight ?? (inRecMode ? menu.cameraWeight : 50));
      const effectiveTriggerType = data.triggerType || (inRecMode ? menu.triggerType : "zone_entry");
      const effectiveTargetZoneId = data.targetZoneId || (inRecMode ? menu.targetZoneId : "");

      if (effectiveTargetZoneId) {
        const targetZone = cinematicPredictor.cinematics.find((c) => c.id === effectiveTargetZoneId);
        if (targetZone) {
          const nextCamIdx = (targetZone.cameras?.length || 0) + 1;
          const shotId = makeUniqueCameraId(targetZone, data.id);
          const rawShotName =
            data.cameraName ||
            (data.name && data.name !== "custom_hlae_cam" && data.name !== data.id ? data.name : "");
          const shotName = rawShotName || `机位 #${nextCamIdx}`;
          const updated = cinematicPredictor.appendCameraToZone(effectiveTargetZoneId, {
            id: shotId,
            name: shotName,
            weight: effectiveCamWeight,
            enabled: true,
            stopOnPlayerExit: effectiveStopOnExit,
            camera: camCfg,
            waypoints: pts,
          });
          if (updated) {
            if (inRecMode && menu.autoClearAfterSave) {
              hlaeBridge.setWaypoints([]);
            }
            io.emit("cinematics:updated", cinematicPredictor.getAll());
            hlaeBridge.pushNotice({
              action: "preset_saved",
              key: "F8",
              tone: "success",
              message: `已追加「${shotName}」到「${updated.name}」（共 ${updated.cameras.length} 机位 · ${pts.length} 航点）${
                inRecMode && menu.autoClearAfterSave ? " · 航点已自动清空，可直接 F5 录下一机位" : ""
              }`,
            });
            runDirectorTick(false);
            return;
          }
        }
      }

      const sanitizedRaw = String(data.id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
      const camId =
        data.overwrite === true && sanitizedRaw
          ? sanitizedRaw
          : makeUniqueCinematicId(data.id);
      const mapName = data.map || resolveCurrentRecorderMap();
      const rawName = String(data.name || "").trim();
      const resolvedName =
        !rawName || rawName === "custom_hlae_cam" || rawName === data.id
          ? buildAutoPresetName(mapName)
          : rawName;

      const preset = buildRecordedZonePreset({
        id: camId,
        name: resolvedName,
        mapName,
        source: "hlae-recorded",
        pts,
        camCfg,
        data: {
          ...data,
          triggerType: effectiveTriggerType,
          cameraWeight: effectiveCamWeight,
          stopOnPlayerExit: effectiveStopOnExit,
        },
      });
      cinematicPredictor.upsertCinematic(preset);
      if (inRecMode && menu.lockTargetAfterSave) {
        menu.targetZoneId = preset.id;
      }
      if (inRecMode && menu.autoClearAfterSave) {
        hlaeBridge.setWaypoints([]);
      }
      io.emit("cinematics:updated", cinematicPredictor.getAll());
      hlaeBridge.pushNotice({
        action: "preset_saved",
        key: "F8",
        tone: "success",
        message: `已新建「${preset.name}」机位 #1（${pts.length} 航点）${
          inRecMode && menu.lockTargetAfterSave ? " · 已锁至该点位，继续 F5/F8 录机位 #2" : ""
        }`,
      });
      runDirectorTick(false);
    },
    // 自动镜头收到完成回执后尝试续播。手动接管期间忽略自动回执，避免重新抢占视角。
    onCinematicEnded(data) {
      if (!data?.isManual && hlaeBridge.isAutomaticCinematicSuppressed()) return;
      const ev = cinematicPredictor.handleHlaeFinished(data);
      const returnToPov = Boolean(killPredictor.strategy.autoSwitchEnabled);
      if (ev?.type === "chain_start" && cinematicPredictor.settings.enabled && hlaeBridge.clients.size > 0) {
        const pb = ev.playback;
        if (pb?.mode === "in_game_hlae" && pb.waypoints?.length >= 2) {
          hlaeBridge.playCinematic({
            clipId: pb.id,
            name: pb.name,
            waypoints: pb.waypoints,
            camera: pb.camera,
            targetSteamIds: pb.targetSteamIds,
            triggerCenter: pb.triggerCenter,
            holdAtEndUntilStop: Boolean(pb.holdAtEndUntilStop),
            useWallClock: Boolean(pb.useWallClock),
            isManual: false,
            returnToPov: true,
          });
        }
        hlaeBridge.setChainHint((cinematicPredictor.dynamicQueue?.length || 0) > 0);
      } else if (data?.waitingForChain) {
        hlaeBridge.stopCinematic(null, { returnToPov });
      } else {
        hlaeBridge.setChainHint(false);
      }
    },
    onRecorderMenuAction(data) {
      applyRecorderMenuAction(data || {});
    },
    onManualSpecPress() {
      cinematicPredictor.clearQueue();
      hlaeBridge.setChainHint(false);
      const playback = cinematicPredictor.activePlayback;
      if (playback && !playback.isManual) cinematicPredictor.stopPlayback('导播手动选择选手', false);
      if (hlaeBridge.state.cinematicActive && !hlaeBridge.state.cinematicIsManual) {
        hlaeBridge.stopCinematic(null, { returnToPov: false });
      }
      runDirectorTick(false);
    },
  });

  function buildRecorderPayload() {
    const menu = hlaeBridge.state.recorderMenu;
    const liveMap = resolveCurrentRecorderMap();
    let targetZone = menu.targetZoneId
      ? cinematicPredictor.cinematics.find((c) => c.id === menu.targetZoneId) || null
      : null;
    if (targetZone && liveConnected && targetZone.map !== liveMap) {
      menu.targetZoneId = "";
      targetZone = null;
    } else if (menu.targetZoneId && !targetZone) {
      menu.targetZoneId = "";
    }
    const effectiveMap = targetZone && !liveConnected ? targetZone.map : liveMap;
    const zonesOnMap = cinematicPredictor.cinematics.filter((c) => c.map === effectiveMap);
    const waypoints = Array.isArray(hlaeBridge.waypoints) ? [...hlaeBridge.waypoints] : [];
    const { pathLength, estimatedSpeed } = computePathStats(waypoints, menu.durationSec);
    const targetZoneCameras = targetZone
      ? (targetZone.cameras || []).map((c) => ({
          id: c.id,
          name: c.name,
          weight: Number(c.weight ?? 50),
          durationSec: Number(c.camera?.durationSec ?? 5.2),
          lookAtMode: c.camera?.lookAtMode || "blend",
          waypointsCount: Array.isArray(c.waypoints) ? c.waypoints.length : 0,
          stopOnPlayerExit: Boolean(c.stopOnPlayerExit),
        }))
      : [];
    return {
      recordingMode: Boolean(hlaeBridge.state.recordingMode),
      pathRecActive: Boolean(hlaeBridge.state.pathRecActive),
      waypointsCount: waypoints.length,
      waypoints,
      pathLength,
      estimatedSpeed,
      map: effectiveMap,
      view: hlaeBridge.state.lastView || null,
      lastNotice: hlaeBridge.state.lastNotice || null,
      menu: {
        ...menu,
        targetZoneId: targetZone ? targetZone.id : "",
        targetZoneName: targetZone ? targetZone.name : "",
        targetZoneCameras,
        nextCameraIndex: targetZone ? targetZoneCameras.length + 1 : 1,
        availableZones: zonesOnMap.map((z) => ({
          id: z.id,
          name: z.name,
          cameraCount: z.cameras?.length || 0,
          triggerType: z.trigger?.type || "zone_entry",
        })),
      },
    };
  }

  function applyRecorderMenuAction(payload = {}) {
    const menu = hlaeBridge.state.recorderMenu;
    const curMap = resolveCurrentRecorderMap();
    const zonesOnMap = cinematicPredictor.cinematics.filter((c) => c.map === curMap);
    let noticeMsg = "";
    let noticeKey = payload.key || "";
    let noticeAction = "recorder_menu";

    // Direct fields patch from Studio
    if (payload.menuOpen !== undefined) menu.menuOpen = Boolean(payload.menuOpen);
    if (payload.selectedRow !== undefined) {
      menu.selectedRow = ((Number(payload.selectedRow) % MENU_ROW_COUNT) + MENU_ROW_COUNT) % MENU_ROW_COUNT;
    }
    if (payload.targetZoneId !== undefined) {
      const rawTid = String(payload.targetZoneId || "").trim();
      if (!rawTid) {
        menu.targetZoneId = "";
      } else if (cinematicPredictor.cinematics.some((c) => c.id === rawTid)) {
        menu.targetZoneId = rawTid;
      }
    }
    if (payload.lockTargetAfterSave !== undefined) menu.lockTargetAfterSave = Boolean(payload.lockTargetAfterSave);
    if (payload.autoClearAfterSave !== undefined) menu.autoClearAfterSave = Boolean(payload.autoClearAfterSave);
    if (payload.durationSec !== undefined) {
      const d = Number(payload.durationSec);
      if (Number.isFinite(d) && d >= 0.3 && d <= 180) menu.durationSec = Number(d.toFixed(2));
    }
    if (payload.lookAtMode !== undefined && MENU_LOOKATS.includes(payload.lookAtMode)) {
      menu.lookAtMode = payload.lookAtMode;
    }
    if (payload.cameraWeight !== undefined) {
      const w = Number(payload.cameraWeight);
      if (Number.isFinite(w)) menu.cameraWeight = Math.max(5, Math.min(100, Math.round(w)));
    }
    if (payload.triggerType !== undefined && MENU_TRIGGERS.includes(payload.triggerType)) {
      menu.triggerType = payload.triggerType;
    }
    if (payload.stopOnPlayerExit !== undefined) {
      menu.stopOnPlayerExit = Boolean(payload.stopOnPlayerExit);
    }

    const cycleZone = (dir) => {
      const ids = ["", ...zonesOnMap.map((z) => z.id)];
      const idx = ids.indexOf(menu.targetZoneId);
      const nextIdx = idx < 0 ? (dir > 0 ? Math.min(1, ids.length - 1) : 0) : (idx + dir + ids.length) % ids.length;
      menu.targetZoneId = ids[nextIdx];
      const z = menu.targetZoneId ? zonesOnMap.find((x) => x.id === menu.targetZoneId) : null;
      if (z) {
        noticeMsg = `保存目标切换为「${z.name}」→ 下次 F8 追加机位 #${(z.cameras?.length || 0) + 1}`;
      } else {
        noticeMsg = "保存目标切换为「★ 新建独立点位」→ 下次 F8 创建新点位机位 #1";
      }
    };

    const act = payload.action;
    if (act === "toggle_menu") {
      menu.menuOpen = !menu.menuOpen;
      noticeKey = noticeKey || "\\";
      noticeMsg = menu.menuOpen ? "已展开屏幕打点菜单" : "已折叠屏幕打点菜单（按 \\ 重新展开）";
    } else if (act === "prev_row" || act === "next_row") {
      const dir = act === "prev_row" ? -1 : 1;
      menu.selectedRow = (menu.selectedRow + dir + MENU_ROW_COUNT) % MENU_ROW_COUNT;
      noticeKey = "";
    } else if (act === "target_prev" || act === "target_next") {
      noticeKey = noticeKey || (act === "target_prev" ? "[" : "]");
      cycleZone(act === "target_prev" ? -1 : 1);
    } else if (act === "val_next" || act === "val_prev") {
      const dir = act === "val_prev" ? -1 : 1;
      noticeKey = noticeKey || "F3";
      switch (menu.selectedRow) {
        case 0:
          cycleZone(dir);
          break;
        case 1:
          menu.lockTargetAfterSave = !menu.lockTargetAfterSave;
          noticeMsg = `多机位连录已${menu.lockTargetAfterSave ? "开启（新建后自动锁同点位）" : "关闭"}`;
          break;
        case 2:
          menu.autoClearAfterSave = !menu.autoClearAfterSave;
          noticeMsg = `保存后自动清空航点已${menu.autoClearAfterSave ? "开启" : "关闭"}`;
          break;
        case 3:
          menu.durationSec = cycleListValue(MENU_DURATIONS, menu.durationSec, dir);
          noticeMsg = `录制轨迹时长切换为 ${menu.durationSec.toFixed(1)}s`;
          break;
        case 4:
          menu.lookAtMode = cycleListValue(MENU_LOOKATS, menu.lookAtMode, dir);
          noticeMsg = `朝向 LookAt 切换为「${LOOKAT_LABELS_ZH[menu.lookAtMode] || menu.lookAtMode}」`;
          break;
        case 5:
          if (menu.targetZoneId) {
            menu.cameraWeight = cycleListValue(MENU_WEIGHTS, menu.cameraWeight, dir);
            noticeMsg = `新机位随机抽取权重设为 ${menu.cameraWeight}`;
          } else {
            menu.triggerType = cycleListValue(MENU_TRIGGERS, menu.triggerType, dir);
            noticeMsg = `新建点位触发模式切换为「${TRIGGER_LABELS_ZH[menu.triggerType] || menu.triggerType}」`;
          }
          break;
        case 6:
          menu.stopOnPlayerExit = !menu.stopOnPlayerExit;
          noticeMsg = `离区即停已${menu.stopOnPlayerExit ? "开启（玩家离开判定区域立即停止）" : "关闭"}`;
          break;
      }
    }

    const { menuOpen, selectedRow, targetZoneId, ...recorder } = menu;
    if (canWrite() && Object.keys(defaultRecorder).some(key => recorder[key] !== (controls.recorder || defaultRecorder)[key])) {
      saveControls({ recorder });
    }
    hlaeBridge.syncRecorderPrefs();
    if (noticeMsg) {
      hlaeBridge.pushNotice({
        action: noticeAction,
        key: noticeKey,
        tone: "info",
        message: noticeMsg,
      });
    } else {
      hlaeBridge.emit("status", hlaeBridge.getStatus());
    }
    runDirectorTick(false);
    return buildRecorderPayload();
  }

  function resolveSwitchesState(nowMs = Date.now()) {
    const autoSwitchEnabled = Boolean(killPredictor.strategy.autoSwitchEnabled);
    const cinematicEnabled = Boolean(cinematicPredictor.settings.enabled);
    const manualSuppressEnabled = Boolean(killPredictor.strategy.manualSuppressEnabled === true);
    const manualSuppressRemainingMs = manualSuppressEnabled
      ? Math.max(0, (hlaeBridge.state.manualSuppressUntil || 0) - nowMs)
      : 0;
    return {
      autoSwitchEnabled,
      cinematicEnabled,
      configMode: !autoSwitchEnabled && !cinematicEnabled,
      manualSuppressEnabled,
      manualSuppressActive: manualSuppressRemainingMs > 0,
      manualSuppressRemainingMs,
      manualSuppressUntil: manualSuppressRemainingMs > 0 ? hlaeBridge.state.manualSuppressUntil : 0,
      manualSuppressMs: MANUAL_SUPPRESSION_MS,
      cinematicTakeoverUntil: hlaeBridge.state.cinematicTakeoverUntil > nowMs ? hlaeBridge.state.cinematicTakeoverUntil : 0,
      manualSuppressSlot:
        manualSuppressRemainingMs > 0 ? Number(hlaeBridge.state.manualSuppressSlot || 0) : 0,
    };
  }

  function syncHlaeDirectorMode() {
    const autoObserve = Boolean(killPredictor.strategy.autoSwitchEnabled);
    const autoCinematic = Boolean(cinematicPredictor.settings.enabled);
    const manualSuppressEnabled = Boolean(killPredictor.strategy.manualSuppressEnabled === true);
    const manualSuppressMs = MANUAL_SUPPRESSION_MS;
    hlaeBridge.setAutoObserve(autoObserve);
    hlaeBridge.setDirectorMode({
      autoObserve,
      autoCinematic,
      manualSuppressEnabled,
      manualSuppressMs,
    });
  }

  const { menuOpen: _opened, selectedRow: _row, targetZoneId: _target, ...defaultRecorder } = hlaeBridge.state.recorderMenu;

  hlaeBridge.on("hello", () => {
    if (mode !== "live") {
      switchMode("live");
    }
    syncHlaeDirectorMode();
    hlaeBridge.syncRecorderPrefs();
  });
  hlaeBridge.on("status", (st) => io.emit("hlae:status", st));
  hlaeBridge.on("waypoints", (wps) => io.emit("hlae:waypoints", wps));
  hlaeBridge.on("notice", (notice) => io.emit("hlae:notice", notice));
  hlaeBridge.start();

  const demoTrainer = new DemoTrainer({
    rootDir, resourcesDir,
    onProgress(ev) {
      io.emit("trainer:progress", ev);
    },
    onTrained(jsonPath) {
      if (trainingIdentity !== currentKey() || !ensureAccess() || !canWrite()) return;
      selectModel(path.basename(jsonPath));
      io.emit("models:updated", {
        active: killPredictor.getModelInfo(),
        checkpoints: modelChoices(),
      });
    },
  });


  // GSI 补充比分、暂停和回合信息，也是 HLAE 遥测过期时的备用帧来源。两路开局事件共用回合标记。
  function ingestGsi(payload, resolvedPhase) {
    if (!ensureAccess()) return;
    const now = Date.now();
    if (payload.allplayers) hlaeBridge.updateObserverSlots(payload.allplayers, now);
    liveConnected = true;
    lastLiveAt = now;
    lastGsiAt = now;

    if (payload.map?.name && payload.map.name !== lastGsiMap) {
      lastGsiMap = payload.map.name;
      serverRoundEpoch += 1;
      lastGsiRoundChangeAt = now;
    }
    if (payload.map?.round !== undefined) {
      const nextRound = Number(payload.map.round) + 1;
      if (nextRound !== lastGsiRound) {
        lastGsiRound = nextRound;
        if (now - lastHlaeRoundStartAt > 3000) {
          serverRoundEpoch += 1;
        }
        lastGsiRoundChangeAt = now;
      }
    }
    if (payload.map?.team_ct && payload.map?.team_t) {
      lastGsiScore = {
        CT: Number(payload.map.team_ct.score || 0),
        T: Number(payload.map.team_t.score || 0),
      };
    }
    lastGsiBombPlanted = payload.round?.bomb === "planted";
    lastGsiFreeze = payload.round?.phase === "freezetime";
    lastGsiRoundOver = payload.round?.phase === "over";

    const nextPhase = payload.round?.phase || "";
    if (nextPhase) {
      const ignoreStaleFreeze =
        nextPhase === "freezetime" &&
        hlaePhaseUpdatedAt > 0 &&
        now - hlaePhaseUpdatedAt < 2500 &&
        hlaeRoundPhase === "live";
      if (!ignoreStaleFreeze && nextPhase !== gsiRoundPhase) {
        gsiRoundPhase = nextPhase;
        gsiPhaseUpdatedAt = now;
        if (nextPhase === "live") {
          gsiRoundLiveStartAt = now;
          lastGsiElapsedSec = 0;
        } else if (nextPhase === "freezetime") {
          gsiRoundLiveStartAt = 0;
          lastGsiElapsedSec = 0;
        }
      }
    }
    if (payload.phase_countdowns?.phase === "live" && payload.phase_countdowns?.phase_ends_in !== undefined) {
      lastGsiElapsedSec = Number(Math.max(0, 115 - Number(payload.phase_countdowns.phase_ends_in)).toFixed(1));
    } else if (gsiRoundLiveStartAt > 0 && (nextPhase === "live" || nextPhase === "")) {
      lastGsiElapsedSec = Number(((now - gsiRoundLiveStartAt) / 1000).toFixed(1));
    }

    const prevPauseActive = lastGsiPauseActive;
    const prevPauseType = lastGsiPauseType;
    const rawCountdownPhase = String(payload.phase_countdowns?.phase || "").trim().toLowerCase();
    const rawRoundPhase = String(payload.round?.phase || "").trim().toLowerCase();
    const rawMapPhase = String(payload.map?.phase || "").trim().toLowerCase();
    const pauseToken = (resolvedPhase ? [resolvedPhase] : [rawCountdownPhase, rawRoundPhase, rawMapPhase]).find(
      (p) => p === "paused" || p === "timeout_ct" || p === "timeout_t" || p.includes("pause") || p.includes("timeout")
    );
    if (pauseToken) {
      lastGsiPauseActive = true;
      lastGsiPauseType = pauseToken;
      lastGsiPauseEndsIn =
        payload.phase_countdowns?.phase_ends_in !== undefined
          ? Number(Number(payload.phase_countdowns.phase_ends_in).toFixed(1))
          : null;
      lastGsiPauseUpdatedAt = now;
    } else if (
      ["live", "freezetime", "over", "bomb", "defuse", "warmup", "intermission"].includes(rawCountdownPhase) ||
      (rawRoundPhase && ["live", "over"].includes(rawRoundPhase) && !rawCountdownPhase)
    ) {
      lastGsiPauseActive = false;
      lastGsiPauseType = "";
      lastGsiPauseEndsIn = null;
      lastGsiPauseUpdatedAt = now;
    }

    if (payload.allplayers) {
      const players = Object.entries(payload.allplayers).map(([steamid, info], idx) => {
        const posParts = String(info.position || "0, 0, 0").split(",").map((s) => Number(s.trim()) || 0);
        const fwdParts = String(info.forward || "1, 0, 0").split(",").map((s) => Number(s.trim()) || 0);
        const yaw = (Math.atan2(fwdParts[1], fwdParts[0]) * 180) / Math.PI;
        const pitch = (-Math.asin(Math.max(-1, Math.min(1, fwdParts[2]))) * 180) / Math.PI;
        const kin = computePlayerKinematics(steamid, posParts[0], posParts[1], posParts[2], pitch, yaw, now, "gsi");

        const weapons = info.weapons ? Object.values(info.weapons) : [];
        const activeWep = weapons.find((w) => w.state === "active");
        if (
          activeWep &&
          isFirearmWeapon(activeWep.name, activeWep.type) &&
          typeof activeWep.ammo_clip === "number"
        ) {
          const prevAmmo = gsiPlayerAmmo.get(steamid);
          if (
            prevAmmo &&
            prevAmmo.weapon === activeWep.name &&
            prevAmmo.ammoClip > activeWep.ammo_clip &&
            prevAmmo.ammoClip - activeWep.ammo_clip <= 10
          ) {
            pendingFireEvents.push({
              shooterSteamId: steamid,
              weapon: activeWep.name || "",
              at: now,
              source: "gsi_ammo",
            });
            if (pendingFireEvents.length > 20) pendingFireEvents = pendingFireEvents.slice(-20);
          }
          gsiPlayerAmmo.set(steamid, { weapon: activeWep.name, ammoClip: activeWep.ammo_clip });
        } else {
          gsiPlayerAmmo.delete(steamid);
        }
        const armor = Number(info.state?.armor || 0);
        const flash = Number(info.state?.flashed || 0) / 85;
        gsiPlayerExtras.set(steamid, {
          armor,
          flash,
          scoped: false,
          weapon: activeWep?.name || "",
          weaponType: activeWep?.type || "",
        });

        return {
          slot: Number(info.observer_slot ?? idx + 1),
          steamid,
          name: info.name || `Player_${idx + 1}`,
          team: info.team === "CT" ? "CT" : "T",
          alive: Number(info.state?.health || 0) > 0,
          health: Number(info.state?.health || 0),
          armor,
          x: posParts[0],
          y: posParts[1],
          z: posParts[2],
          pitch,
          yaw,
          vx: kin.vx,
          vy: kin.vy,
          vz: kin.vz,
          angVelYaw: kin.angVelYaw,
          angVelPitch: kin.angVelPitch,
          weapon: activeWep?.name || "",
          weaponType: activeWep?.type || "",
          scoped: false,
          flash,
        };
      });

      latestGsiFrame = {
        source: "gsi",
        map: lastGsiMap,
        round: lastGsiRound,
        roundEpoch: serverRoundEpoch,
        score: lastGsiScore,
        bombPlanted: lastGsiBombPlanted,
        isFreezePeriod: lastGsiFreeze,
        isRoundOver: lastGsiRoundOver,
        roundPhase: nextPhase || (lastGsiFreeze ? "freezetime" : lastGsiRoundOver ? "over" : "live"),
        elapsedSec: lastGsiElapsedSec,
        players,
      };
    } else if (!latestGsiFrame && (payload.map || payload.round || payload.phase_countdowns)) {
      latestGsiFrame = {
        source: "gsi",
        map: lastGsiMap,
        round: lastGsiRound,
        roundEpoch: serverRoundEpoch,
        score: lastGsiScore,
        bombPlanted: lastGsiBombPlanted,
        isFreezePeriod: lastGsiFreeze,
        isRoundOver: lastGsiRoundOver,
        roundPhase: nextPhase || (lastGsiFreeze ? "freezetime" : lastGsiRoundOver ? "over" : "live"),
        elapsedSec: lastGsiElapsedSec,
        players: [],
      };
    }
    if (prevPauseActive !== lastGsiPauseActive || prevPauseType !== lastGsiPauseType) {
      runDirectorTick(false);
    }
  }


  // 优先选用新鲜的 HLAE 遥测，直播帧只消费一次待处理事件。预览刷新可以重算结果并停在当前录像帧。
  function runDirectorTick(advanceDemoReplay = true) {
    if (!ensureAccess()) return;
    const nowMs = Date.now();
    if (liveConnected && nowMs - lastLiveAt > 15000) {
      liveConnected = false;
    }

    let frame;
    const hlaeFresh = nowMs - lastHlaeTelemetryAt < 3000 && latestHlaeFrame;
    const gsiFresh = nowMs - lastGsiAt < 15000 && latestGsiFrame;
    if (mode === "live" && liveConnected && (hlaeFresh || gsiFresh)) {
      const baseFrame = hlaeFresh ? latestHlaeFrame : latestGsiFrame;
      const effPhase = resolveEffectivePhase(nowMs);
      frame = {
        ...baseFrame,
        map: lastGsiMap || baseFrame.map,
        round: lastGsiRound || baseFrame.round,
        roundEpoch: serverRoundEpoch,
        score: lastGsiScore,
        bombPlanted: hlaeBombPlanted || lastGsiBombPlanted,
        roundPhase: effPhase,
        isFreezePeriod: effPhase === "freezetime",
        isRoundOver: effPhase === "over",
        isPaused: Boolean(lastGsiPauseActive),
        pauseType: lastGsiPauseType || "",
        pauseEndsIn: lastGsiPauseEndsIn,
        elapsedSec:
          hlaeFresh && hlaeRoundStartAt > 0
            ? Number(((nowMs - hlaeRoundStartAt) / 1000).toFixed(1))
            : lastGsiElapsedSec || baseFrame.elapsedSec || 0,
      };
      if (pendingKillEvent) {
        frame.recentKill = pendingKillEvent;
        pendingKillEvent = null;
      }
      if (pendingHurtEvent) {
        frame.recentHurt = pendingHurtEvent;
        pendingHurtEvent = null;
      }
      if (pendingFireEvents.length > 0) {
        frame.recentFires = pendingFireEvents;
        pendingFireEvents = [];
      }
    } else if (mode === "demo_replay" && demoPlayback && demoPlayback.frames.length > 0) {
      frame = demoPlayback.frames[demoPlayback.index];
      if (advanceDemoReplay) {
        demoPlayback.index = (demoPlayback.index + 1) % demoPlayback.frames.length;
      }
    } else {
      frame = {
        source: "standby",
        scenario: "standby",
        map: lastGsiMap || "de_dust2",
        round: 0,
        roundEpoch: serverRoundEpoch,
        score: { CT: 0, T: 0 },
        bombPlanted: false,
        isFreezePeriod: false,
        isRoundOver: false,
        roundPhase: "live",
        elapsedSec: 0,
        players: [],
        killFeed: [],
      };
    }

    const switchesState = resolveSwitchesState(nowMs);
    const autoSwitchOn = switchesState.autoSwitchEnabled;
    const autoCineOn = switchesState.cinematicEnabled;
    const cinematicSuppressed = hlaeBridge.isAutomaticCinematicSuppressed(nowMs);
    const recordingMode = Boolean(hlaeBridge.state.recordingMode);
    const configMode = switchesState.configMode;
    const killEval = killPredictor.evaluate(frame, nowMs);
    let cineEval;
    try {
      // Keep manual previews working, but don't select or queue automatic paths during a handoff.
      if (cinematicSuppressed) cinematicPredictor.settings.enabled = false;
      cineEval = cinematicPredictor.evaluate(frame, killEval, nowMs);
    } finally { cinematicPredictor.settings.enabled = autoCineOn; }

    // ONLY drive HLAE in-game camera on real CS2 telemetry AND strictly respect master switches, Config Mode & Recording Mode!
    if (mode === "live" && liveConnected && frame.source !== "standby" && hlaeBridge.clients.size > 0) {
      if (
        autoCineOn && !cinematicSuppressed &&
        !recordingMode &&
        (cineEval.event?.type === "start" || cineEval.event?.type === "chain_start")
      ) {
        const pb = cineEval.event.playback;
        if (pb.mode === "in_game_hlae" && pb.waypoints?.length >= 2) {
          hlaeBridge.playCinematic({
            clipId: pb.id,
            name: pb.name,
            waypoints: pb.waypoints,
            camera: pb.camera,
            targetSteamIds: pb.targetSteamIds,
            triggerCenter: pb.triggerCenter,
            holdAtEndUntilStop: Boolean(pb.holdAtEndUntilStop),
            useWallClock: Boolean(pb.useWallClock),
            isManual: false,
            returnToPov: true,
          });
        }
      } else if (
        cineEval.event?.type === "interrupt" ||
        cineEval.event?.type === "zone_exit_stop" ||
        cineEval.event?.type === "combat3p_stop" ||
        cineEval.event?.type === "pause_end_stop"
      ) {
        hlaeBridge.stopCinematic(autoSwitchOn && !recordingMode ? killEval.observed : null, {
          returnToPov: !configMode && !recordingMode,
        });
      } else if (cineEval.event?.type === "disabled_stop") {
        hlaeBridge.stopCinematic(null, { returnToPov: autoSwitchOn && !recordingMode });
      } else if (cineEval.event?.type === "complete" && hlaeBridge.state.cinematicActive) {
        if (!cineEval.event.playback?.isManual) {
          hlaeBridge.stopCinematic(null, { returnToPov: !configMode && !recordingMode });
        }
      } else if (!autoCineOn && hlaeBridge.state.cinematicActive && !hlaeBridge.state.cinematicIsManual) {
        hlaeBridge.stopCinematic(null, { returnToPov: autoSwitchOn && !recordingMode });
      }
      hlaeBridge.setChainHint(autoCineOn && !cinematicSuppressed && !recordingMode && (cineEval.dynamicQueue?.length || 0) > 0);

      if (
        autoSwitchOn &&
        !recordingMode &&
        !switchesState.manualSuppressActive &&
        !cineEval.activePlayback &&
        !hlaeBridge.state.cinematicActive &&
        killEval.observed &&
        killEval.observed.alive !== false
      ) {
        hlaeBridge.specPlayer(killEval.observed);
      }
    }

    latestSnapshot = {
      mode,
      liveConnected,
      clientsCount: io.sockets.size,
      switches: switchesState,
      recorder: buildRecorderPayload(),
      frame: {
        source: frame.source,
        scenario: frame.scenario || "standby",
        map: frame.map,
        round: frame.round,
        score: frame.score,
        bombPlanted: frame.bombPlanted,
        roundPhase:
          frame.roundPhase || (frame.isFreezePeriod ? "freezetime" : frame.isRoundOver ? "over" : "live"),
        isPaused: Boolean(frame.isPaused),
        pauseType: frame.pauseType || "",
        pauseEndsIn: frame.pauseEndsIn ?? null,
        elapsedSec: frame.elapsedSec || 0,
        players: frame.players,
        killFeed: frame.killFeed || [],
      },
      killEval,
      cineEval,
      hlae: hlaeBridge.getStatus(),
    };

    io.emit("director:tick", latestSnapshot);
  }

  const timer = setInterval(() => {
    if (ensureAccess() && (hlaeBridge.clients.size || io.sockets.size || mode === "demo_replay")) runDirectorTick(true);
  }, 63);
  timer.unref();

  // -------------------------------------------------------------------------
  // REST API Endpoints
  // -------------------------------------------------------------------------
  router.post("/onboarding", (_req, res) => {
    saveControls({ onboarded: true });
    res.json({ ok: true });
  });

  router.get("/status", async (_req, res) => {
    if (!latestSnapshot) runDirectorTick(false);
    res.json({
      mode,
      liveConnected,
      onboardingPending: accountControls().onboarded !== true,
      switches: resolveSwitchesState(Date.now()),
      recorder: buildRecorderPayload(),
      strategy: killPredictor.strategy,
      activeModel: killPredictor.getModelInfo(),
      hlae: hlaeBridge.getStatus(),
      cinematics: cinematicPredictor.getAll(),
      snapshot: latestSnapshot,
      maps: mapsMeta,
    });
  });

  router.post("/mode", (req, res) => {
    const next = req.body?.mode;
    if (["live", "demo_replay"].includes(next)) {
      switchMode(next);
    }
    res.json({ mode });
  });

  router.get("/maps", (_req, res) => res.json(mapsMeta));

  router.get("/strategy", (_req, res) => res.json(killPredictor.strategy));
  function updateStrategy(input) {
    const patch = strategyPatch(input);
    saveControls({ strategy: {...accountControls().strategy, ...patch} });
    const updated = killPredictor.updateStrategy(patch);
    syncHlaeDirectorMode();
    io.emit("strategy:updated", updated);
    runDirectorTick(false);
    return updated;
  }
  router.post("/strategy", (req, res) => res.json(updateStrategy(req.body)));

  router.get("/cinematics", (_req, res) => res.json(cinematicPredictor.getAll()));
  router.get("/cinematics/export", (_req, res) => {
    const pack = createFluentCampath(cinematicPredictor.configuration().cinematics);
    res.set("Content-Disposition", 'attachment; filename="FluentStudio-CameraPaths.fluentcampath"');
    res.type("application/json").json(pack);
  });
  function importCameraPackage(input) {
    const pack = parseFluentCampath(input);
    const imported = pack.cinematics.map(zone => normalizeZone(zone));
    const existing = cinematicPredictor.cinematics;
    const positions = new Map(existing.map((zone, index) => [zone.id, index]));
    const merged = [...existing];
    let replaced = 0;
    for (const zone of imported) {
      const index = positions.get(zone.id);
      if (index === undefined) { positions.set(zone.id, merged.length); merged.push(zone); }
      else { merged[index] = zone; replaced++; }
    }
    cinematicPredictor.cinematics = merged;
    cinematicPredictor.save();
    io.emit("cinematics:updated", cinematicPredictor.getAll());
    return { imported: imported.length, replaced, added: imported.length - replaced, cinematics: cinematicPredictor.getAll().cinematics };
  }
  router.post("/cinematics/import", (req, res) => res.json(importCameraPackage(req.body)));
  router.post("/cinematics/import-file", express.raw({ type: "application/octet-stream", limit: "32mb" }), (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw Object.assign(new Error("镜头配置文件内容无效"), { status: 400 });
    res.json(importCameraPackage(req.body));
  });
  function cameraPresetUpdate() {
    const saved = controls.cinematics;
    const savedIds = new Set(Array.isArray(saved?.cinematics) ? saved.cinematics.map(item => item.id) : []);
    const missing = defaults.cinematics.filter(item => !savedIds.has(item.id)).length;
    const prompted = controls.campacksLibraryDecision === CAMPACKS_LIBRARY_VERSION;
    const available = Boolean(saved && !prompted && missing > 0);
    return { available, version: CAMPACKS_LIBRARY_VERSION, missing, bundled: defaults.cinematics.length };
  }
  router.get("/cinematics/update", (_req, res) => res.json(cameraPresetUpdate()));
  router.post("/cinematics/update", (req, res) => {
    const { choice, version } = req.body || {};
    if (!['replace', 'keep'].includes(choice) || version !== CAMPACKS_LIBRARY_VERSION) throw Object.assign(new Error("镜头库更新选择无效，请刷新后重试"), { status: 400 });
    const current = controls.cinematics || cinematicPredictor.configuration();
    const nextCinematics = choice === 'replace' ? (() => {
      const presets = Array.isArray(current.cinematics) ? current.cinematics : [];
      const bundled = new Map(defaults.cinematics.map(preset => [preset.id, preset]));
      const merged = presets.map(preset => bundled.get(preset.id) || preset);
      const present = new Set(merged.map(preset => preset.id));
      for (const preset of defaults.cinematics) if (!present.has(preset.id)) merged.push(preset);
      return { ...defaults, ...current, settings: current.settings || defaults.settings, cinematics: merged };
    })() : current;
    saveControls({ ...(choice === 'replace' ? { cinematics: nextCinematics } : {}), campacksLibraryDecision: CAMPACKS_LIBRARY_VERSION });
    if (choice === 'replace') {
      cinematicPredictor.applyConfiguration(nextCinematics, defaults);
      cinematicPredictor.settings.enabled = controls.cinematicEnabled === true;
      io.emit("cinematics:updated", cinematicPredictor.getAll());
    }
    return res.json({ ok: true, choice, update: cameraPresetUpdate(), cinematics: cinematicPredictor.getAll() });
  });
  router.post("/cinematics", (req, res) => {
    const list = cinematicPredictor.upsertCinematic(req.body);
    io.emit("cinematics:updated", cinematicPredictor.getAll());
    res.json({ cinematics: list });
  });
  router.delete("/cinematics/:id", (req, res) => {
    const list = cinematicPredictor.deleteCinematic(req.params.id);
    io.emit("cinematics:updated", cinematicPredictor.getAll());
    res.json({ cinematics: list });
  });
  // 自动开关随账号单独保存。关闭时结束正在播放的自动轨迹，手动试飞继续。
  function updateCinematicSettings(input) {
    const patch = input && typeof input === "object" ? { ...input } : {};
    const enabled = typeof patch.enabled === "boolean" ? patch.enabled : cinematicPredictor.settings.enabled;
    delete patch.enabled;
    if (Object.keys(patch).length) cinematicPredictor.updateSettings(patch);
    saveControls({ cinematicEnabled: enabled });
    cinematicPredictor.settings.enabled = enabled;
    const s = cinematicPredictor.settings;
    syncHlaeDirectorMode();
    const hasActiveAuto =
      (cinematicPredictor.activePlayback && !cinematicPredictor.activePlayback.isManual) ||
      (hlaeBridge.state.cinematicActive && !hlaeBridge.state.cinematicIsManual);
    if (!s.enabled && hasActiveAuto) {
      cinematicPredictor.stopPlayback("自动运镜开关已关闭", false);
      hlaeBridge.stopCinematic(null, {
        returnToPov: Boolean(killPredictor.strategy.autoSwitchEnabled),
      });
    }
    io.emit("cinematics:updated", cinematicPredictor.getAll());
    runDirectorTick(false);
    return s;
  }
  router.post("/cinematics/settings", (req, res) => res.json(updateCinematicSettings(req.body)));

  // 随身控制台可独立于 Studio 和 HLAE 运行，无其他订阅方时由它的读请求刷新直播预测。
  function readPocketStatus() {
    if (!ensureAccess()) return null;
    const now = Date.now();
    const live = mode === "live" && liveConnected && now - lastLiveAt < 15000;
    if (live && !io.sockets.size && !hlaeBridge.clients.size) runDirectorTick(false);
    const snapshot = mode === "demo_replay" || live ? latestSnapshot : null;
    const recommendation = snapshot?.killEval?.observed;
    const { connected, cinematicActive, recordingMode } = hlaeBridge.state;
    const { autoSwitchEnabled, cinematicEnabled, manualSuppressEnabled, manualSuppressRemainingMs } = resolveSwitchesState(now);
    return {
      switches: { autoSwitchEnabled, cinematicEnabled, manualSuppressEnabled },
      mode, live, hlaeConnected: connected,
      source: snapshot?.frame?.source ?? "standby",
      map: snapshot?.frame?.map || null,
      round: snapshot?.frame?.round || null,
      recommendation: recommendation?.name || null,
      killProbability: snapshot?.frame?.players?.length && Number.isFinite(snapshot.killEval?.maxKillProb)
        ? snapshot.killEval.maxKillProb : null,
      cinematicActive: connected && cinematicActive,
      cinematicName: connected && cinematicActive ? snapshot?.cineEval?.activePlayback?.name || null : null,
      recordingMode: connected && recordingMode,
      manualSuppressRemainingMs,
    };
  }

  function applyPocketSwitch(command) {
    if (!ensureAccess()) throw Object.assign(new Error("AI 导播仅对旗舰版开放"), { status: 403 });
    if (!canWrite()) throw Object.assign(new Error("AI 导播配置当前为只读"), { status: 409 });
    const { control, enabled } = command ?? {};
    if (typeof enabled !== "boolean" || Object.keys(command).length !== 2 ||
        !["autoSwitchEnabled", "cinematicEnabled", "manualSuppressEnabled"].includes(control)) {
      throw Object.assign(new Error("无效的 AI 导播开关"), { status: 400 });
    }
    if (control === "cinematicEnabled") updateCinematicSettings({ enabled });
    else updateStrategy({ [control]: enabled });
  }
  router.post("/cinematics/live-params", (req, res) => {
    const { patch, persist } = req.body || {};
    const updated = cinematicPredictor.updateActiveCameraParams(patch || {}, Boolean(persist));
    if (hlaeBridge.clients.size > 0) {
      hlaeBridge.updateCinematicParams(patch || {});
    }
    if (persist) {
      io.emit("cinematics:updated", cinematicPredictor.getAll());
    }
    res.json({ ok: true, activePlayback: updated });
  });
  router.post("/cinematics/:id/trigger", (req, res) => {
    const autoSwitchOn = Boolean(killPredictor.strategy.autoSwitchEnabled);
    const autoCineOn = Boolean(cinematicPredictor.settings.enabled);
    const configMode = !autoSwitchOn && !autoCineOn;
    const cameraId = req.body?.cameraId || null;
    const pb = cinematicPredictor.triggerManual(
      req.params.id,
      configMode ? "配置模式手动试飞轨迹" : "导播台手动触发游戏内轨迹",
      Date.now(),
      [],
      [],
      cameraId,
      { isAuto: false }
    );
    if (!pb) return res.status(404).json({ error: "Cinematic or valid camera not found" });
    if (hlaeBridge.clients.size > 0 && pb.waypoints?.length >= 2) {
      hlaeBridge.playCinematic({
        clipId: pb.id,
        name: pb.name,
        waypoints: pb.waypoints,
        camera: pb.camera,
        targetSteamIds: pb.targetSteamIds,
        triggerCenter: pb.triggerCenter,
        isManual: true,
        returnToPov: configMode ? false : autoSwitchOn,
      });
    }
    runDirectorTick(false);
    res.json(pb);
  });
  router.post("/cinematics/stop", (req, res) => {
    cinematicPredictor.clearQueue();
    const returnToPov =
      typeof req.body?.returnToPov === "boolean"
        ? req.body.returnToPov
        : Boolean(killPredictor.strategy.autoSwitchEnabled);
    const stopped = cinematicPredictor.stopPlayback(
      returnToPov ? "导播台手动切回 POV" : "配置模式手动停止试飞",
      false
    );
    hlaeBridge.stopCinematic(null, { returnToPov });
    res.json({ stopped, returnToPov });
  });
  router.post("/cinematics/queue/clear", (_req, res) => {
    const cleared = cinematicPredictor.clearQueue();
    hlaeBridge.setChainHint(false);
    runDirectorTick(false);
    res.json({ cleared });
  });

  router.get("/hlae/status", (_req, res) => res.json(hlaeBridge.getStatus()));
  router.post("/hlae/recording-mode", (req, res) => {
    const next =
      req.body?.enabled !== undefined
        ? Boolean(req.body.enabled)
        : !Boolean(hlaeBridge.state.recordingMode);
    const sent = hlaeBridge.setRecordingMode(next);
    if (next) {
      hlaeBridge.syncRecorderPrefs();
    }
    hlaeBridge.pushNotice({
      action: next ? "entered_recording_mode" : "exited_recording_mode",
      key: "F4",
      tone: next ? "info" : "warn",
      message: next
        ? "已进入 HLAE 运镜打点模式（F5 打点 · F7 试飞 · F8 保存 · F4 退出）"
        : "已退出 HLAE 运镜打点模式",
    });
    runDirectorTick(false);
    res.json({ ok: true, recordingMode: next, sent });
  });
  router.post("/hlae/recorder-menu", (req, res) => {
    const recorder = applyRecorderMenuAction(req.body || {});
    res.json({ ok: true, recorder });
  });
  router.post("/hlae/manual-spec", (req, res) => {
    const slot = Number(req.body?.slot || 0);
    hlaeBridge.handleIncoming({
      type: "manual_spec_press",
      data: { slot, steamid: req.body?.steamid || "", at: Date.now() },
    });
    runDirectorTick(false);
    res.json({ ok: true, switches: resolveSwitchesState(Date.now()) });
  });
  router.post("/hlae/waypoints", (req, res) => {
    const wps = hlaeBridge.setWaypoints(req.body?.waypoints || []);
    res.json({ waypoints: wps });
  });
  router.post("/hlae/capture-waypoint", (req, res) => {
    const ok = hlaeBridge.captureWaypointFromGame(req.body?.fov);
    res.json({ sent: ok });
  });
  router.post("/hlae/play", (req, res) => {
    const autoSwitchOn = Boolean(killPredictor.strategy.autoSwitchEnabled);
    const autoCineOn = Boolean(cinematicPredictor.settings.enabled);
    const configMode = !autoSwitchOn && !autoCineOn;
    const body = req.body || {};
    const returnToPov =
      typeof body.returnToPov === "boolean"
        ? body.returnToPov
        : configMode
          ? false
          : autoSwitchOn;
    const ok = hlaeBridge.playCinematic({
      ...body,
      isManual: true,
      returnToPov,
    });
    res.json({ sent: ok, returnToPov, status: hlaeBridge.getStatus() });
  });
  router.post("/hlae/stop", (req, res) => {
    const returnToPov =
      typeof req.body?.returnToPov === "boolean"
        ? req.body.returnToPov
        : Boolean(killPredictor.strategy.autoSwitchEnabled);
    const ok = hlaeBridge.stopCinematic(null, { returnToPov });
    res.json({ sent: ok, returnToPov });
  });
  router.post("/hlae/record", (req, res) => {
    try {
      const data = req.body || {};
      const pts = Array.isArray(data.waypoints) && data.waypoints.length >= 2 ? data.waypoints : hlaeBridge.waypoints;
      if (pts.length < 2) {
        return res.status(400).json({ error: "至少需要 2 个路径点才能保存预设轨迹。" });
      }
      const camCfg = {
        durationSec: Number(data.durationSec || 5.2),
        easeMode: data.ease || "cosine",
        lookAtMode: data.lookAtMode || "blend",
        ...(data.camera || {}),
      };

      if (data.targetZoneId) {
        const targetZone = cinematicPredictor.cinematics.find((c) => c.id === data.targetZoneId);
        const nextCamIdx = (targetZone?.cameras?.length || 0) + 1;
        const shotId = targetZone
          ? makeUniqueCameraId(targetZone, data.clipId || data.id)
          : makeUniqueCinematicId(data.clipId || data.id);
        const shotName = data.cameraName || data.name || `机位 #${nextCamIdx}`;
        const updatedZone = cinematicPredictor.appendCameraToZone(data.targetZoneId, {
          id: shotId,
          name: shotName,
          weight: Number(data.cameraWeight ?? 50),
          enabled: true,
          stopOnPlayerExit: Boolean(data.stopOnPlayerExit),
          camera: camCfg,
          waypoints: pts,
        });
        if (updatedZone) {
          if (hlaeBridge.state.recordingMode && hlaeBridge.state.recorderMenu?.autoClearAfterSave) {
            hlaeBridge.setWaypoints([]);
          }
          io.emit("cinematics:updated", cinematicPredictor.getAll());
          hlaeBridge.pushNotice({
            action: "preset_saved",
            key: "F8",
            tone: "success",
            message: `已将「${shotName}」追加到「${updatedZone.name}」（共 ${updatedZone.cameras.length} 机位 · ${pts.length} 航点）`,
          });
          runDirectorTick(false);
          return res.json({ ok: true, id: shotId, cinematic: updatedZone, cinematics: cinematicPredictor.getAll().cinematics });
        }
      }

      const sanitizedRaw = String(data.clipId || data.id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "_");
      const cleanId =
        data.overwrite === true && sanitizedRaw
          ? sanitizedRaw
          : makeUniqueCinematicId(data.clipId || data.id);
      const mapName = data.map || resolveCurrentRecorderMap();
      const rawName = String(data.name || "").trim();
      const resolvedName =
        !rawName || rawName === "custom_hlae_cam" || rawName === (data.clipId || data.id)
          ? buildAutoPresetName(mapName)
          : rawName;
      const preset = buildRecordedZonePreset({
        id: cleanId,
        name: resolvedName,
        mapName,
        source: hlaeBridge.clients.size > 0 ? "hlae-recorded" : "studio-authored",
        pts,
        camCfg,
        data,
      });

      cinematicPredictor.upsertCinematic(preset);
      if (hlaeBridge.state.recordingMode && hlaeBridge.state.recorderMenu?.lockTargetAfterSave) {
        hlaeBridge.state.recorderMenu.targetZoneId = preset.id;
      }
      if (hlaeBridge.state.recordingMode && hlaeBridge.state.recorderMenu?.autoClearAfterSave) {
        hlaeBridge.setWaypoints([]);
      }
      io.emit("cinematics:updated", cinematicPredictor.getAll());
      hlaeBridge.pushNotice({
        action: "preset_saved",
        key: "F8",
        tone: "success",
        message: `已保存新运镜预设「${preset.name}」（ID: ${cleanId} · ${pts.length} 航点）`,
      });
      runDirectorTick(false);
      res.json({ ok: true, id: cleanId, cinematic: preset, cinematics: cinematicPredictor.getAll().cinematics });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get("/models", async (_req, res) => {
    const github = await demoTrainer.getGithubModelStatus();
    res.json({
      active: killPredictor.getModelInfo(),
      checkpoints: modelChoices(),
      github,
      training: demoTrainer.training,
      downloading: demoTrainer.downloading,
    });
  });

  router.post("/models/load", (req, res) => {
    try {
      const info = selectModel(req.body?.filename);
      io.emit("models:updated", {
        active: info,
        checkpoints: modelChoices(),
      });
      res.json({ ok: true, active: info });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post("/models/github/download", (req, res) => {
    try {
      const r = demoTrainer.downloadGithubCheckpoint(req.body?.checkpointId || null);
      res.json(r);
    } catch (err) {
      res.status(409).json({ error: err.message });
    }
  });

  router.get("/demos", (req, res) => {
    const force = req.query.refresh === "1";
    res.json({ demos: demoTrainer.scanDemos(force), training: demoTrainer.training });
  });

  router.post("/demos/train", (req, res) => {
    try {
      const r = demoTrainer.startTraining(req.body || {});
      trainingIdentity = currentKey();
      res.json(r);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post("/demos/replay", (req, res) => {
    try {
      const demPath = demoTrainer.resolveDemoPath(req.body?.demoPath);
      if (!demPath) {
        return res.status(400).json({ error: "所选录像不可用，请刷新 Demo 列表。" });
      }
      const { parseHeader, parseEvent, parseTicks } = loadDemoParser(resourcesDir);
      const hdr = parseHeader(demPath);
      const freezeEnds = parseEvent(demPath, "round_freeze_end") || [];
      const deaths = parseEvent(demPath, "player_death") || [];
      const startTick = freezeEnds.length > 2 ? Number(freezeEnds[2].tick) + 64 : 3000;
      const sampleTicks = [];
      for (let t = startTick; t <= startTick + 1600; t += 8) {
        sampleTicks.push(t);
      }
      const rows =
        parseTicks(
          demPath,
          ["X", "Y", "Z", "pitch", "yaw", "health", "armor_value", "active_weapon_name", "team_num", "is_alive", "is_scoped", "is_bomb_planted"],
          sampleTicks
        ) || [];
      const byTick = new Map();
      for (const r of rows) {
        const t = Number(r.tick);
        if (!byTick.has(t)) byTick.set(t, []);
        byTick.get(t).push(r);
      }
      const frames = [];
      let prevMap = null;
      for (const t of sampleTicks) {
        const list = byTick.get(t);
        if (!list || list.length === 0) continue;
        const dt = 8 / 64.0;
        const curMap = new Map();
        const players = list.map((p, idx) => {
          const sid = String(p.steamid);
          curMap.set(sid, p);
          const prev = prevMap ? prevMap.get(sid) : null;
          return {
            slot: idx + 1,
            steamid: sid,
            name: p.name,
            team: p.team_num === 3 ? "CT" : "T",
            alive: Boolean(p.is_alive && Number(p.health) > 0),
            health: Number(p.health || 0),
            armor: Number(p.armor_value || 0),
            x: Number(p.X || 0),
            y: Number(p.Y || 0),
            z: Number(p.Z || 0),
            pitch: Number(p.pitch || 0),
            yaw: Number(p.yaw || 0),
            vx: prev ? (Number(p.X) - Number(prev.X)) / dt : 0,
            vy: prev ? (Number(p.Y) - Number(prev.Y)) / dt : 0,
            vz: prev ? (Number(p.Z) - Number(prev.Z)) / dt : 0,
            angVelYaw: 0,
            angVelPitch: 0,
            weapon: p.active_weapon_name || "",
            scoped: Boolean(p.is_scoped),
            flash: 0,
          };
        });
        prevMap = curMap;
        const killAtTick = deaths.find((d) => Math.abs(Number(d.tick) - t) <= 4);
        frames.push({
          source: `demo:${path.basename(demPath)}`,
          scenario: "real_demo",
          map: hdr.map_name || "de_dust2",
          round: 3,
          score: { CT: 1, T: 1 },
          bombPlanted: Boolean(list[0]?.is_bomb_planted),
          isFreezePeriod: false,
          elapsedSec: Number(((t - startTick) / 64).toFixed(1)),
          players,
          recentKill: killAtTick
            ? {
                attackerSteamId: String(killAtTick.attacker_steamid),
                attackerName: killAtTick.attacker_name,
                victimName: killAtTick.user_name,
                weapon: killAtTick.weapon,
              }
            : null,
          killFeed: [],
        });
      }
      demoPlayback = { name: path.basename(demPath), map: hdr.map_name, frames, index: 0 };
      switchMode("demo_replay");
      res.json({ ok: true, map: hdr.map_name, framesCount: frames.length, demoName: path.basename(demPath) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });


  function strategyPatch(input) {
    const patch = {};
    if (!input || typeof input !== "object") return patch;
    for (const [key, value] of Object.entries(baseStrategy)) {
      if (key === "manualSuppressMs" || !Object.hasOwn(input, key)) continue;
      const replacement = input[key];
      if (typeof value === "boolean" && typeof replacement === "boolean") patch[key] = replacement;
      if (typeof value === "number" && Number.isFinite(replacement)) patch[key] = replacement;
      if (key === "featureWeights" && replacement && typeof replacement === "object") {
        patch[key] = Object.fromEntries(Object.keys(value).filter(k => Number.isFinite(replacement[k])).map(k => [k, replacement[k]]));
      }
    }
    return patch;
  }

  // 账号改变时先收尾旧会话和镜头，再按配置归属或会话缓存载入新账号的设置。
  function ensureAccess() {
    const next = canAccess() ? currentKey() : "";
    const configured = getConfiguration();
    const configurationChanged = configured !== appliedConfiguration;
    if (next !== activeIdentity) {
      if (activeIdentity) {
        sessionConfigurations.set(activeIdentity, controls);
        hlaeBridge.setDirectorMode({autoObserve: false, autoCinematic: false, manualSuppressEnabled: false});
        hlaeBridge.stopCinematic(null, { returnToPov: false });
        hlaeBridge.disconnectClients();
        for (const socket of io.sockets.values()) { if (socket.data.observerAccount !== next) socket.disconnect(); }
        switchMode("live", true);
        liveConnected = false;
        lastLiveAt = lastGsiAt = lastHlaeTelemetryAt = 0;
        latestGsiFrame = latestHlaeFrame = latestSnapshot = null;
      }
      activeIdentity = next;
      if (next) controls = {};
    }
    if (next && (configurationChanged || !controls.version)) {
      if (configurationChanged || !configuredOwner) configuredOwner = getConfigurationOwner() || next;
      const saved = configuredOwner === next
        ? configured || initialConfiguration(next, configured === undefined)
        : sessionConfigurations.get(next) || initialConfiguration(next, false);
      if (configured === undefined && configuredOwner === next && canWrite()) saveConfiguration(saved, next);
      controls = saved;
      appliedConfiguration = getConfiguration();
      killPredictor.useModel(saved.customModel?.filename || builtinModelFilename, saved.customModel?.model || builtinModel);
      if (hlaeBridge.state.cinematicActive) hlaeBridge.stopCinematic(null, { returnToPov: false });
      cinematicPredictor.applyConfiguration(saved.cinematics, defaults);
      killPredictor.updateStrategy({ ...baseStrategy, ...strategyPatch(saved.strategy), manualSuppressMs: MANUAL_SUPPRESSION_MS });
      cinematicPredictor.settings.enabled = saved.cinematicEnabled === true;
      Object.assign(hlaeBridge.state.recorderMenu, defaultRecorder, saved.recorder || {});
      syncHlaeDirectorMode();
      hlaeBridge.syncRecorderPrefs();
      io.emit("strategy:updated", killPredictor.strategy);
      io.emit("cinematics:updated", cinematicPredictor.getAll());
      io.emit("models:updated", { active: killPredictor.getModelInfo(), checkpoints: modelChoices() });
    }
    return !!next;
  }

  io.on("connection", socket => {
    if (!ensureAccess()) return socket.disconnect();
    runDirectorTick(false);
  });
  router.use((error, _request, response, _next) => response.status(400).json({ error: error.message }));
  ensureAccess();
  return {
    ingestGsi, readPocketStatus, applyPocketSwitch, readConfiguration,
    readPreflightStatus() {
      if (!canAccess()) return null;
      if (activeIdentity !== currentKey() || appliedConfiguration !== getConfiguration()) {
        const configuration = getConfigurationOwner() === accountIdentity() ? getConfiguration() : null;
        return { enabled: !!(configuration?.strategy?.autoSwitchEnabled || configuration?.cinematicEnabled), connected: false };
      }
      const switches = resolveSwitchesState();
      return { enabled: switches.autoSwitchEnabled || switches.cinematicEnabled, connected: hlaeBridge.state.connected };
    },
    close() { clearInterval(timer); hlaeBridge.close(); demoTrainer.close?.(); },
  };
}
