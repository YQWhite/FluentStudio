import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  clamp,
  isFirearmWeapon,
  isRealEnemyHurt,
  isRealEnemyKill,
  wrapDeg,
} from "./models/features.mjs";

export const EMPTY_ZONE_WEIGHT_BOOST = 2.5;

export function formatPauseTypeLabel(pauseType) {
  const p = String(pauseType || "").toLowerCase();
  if (p === "timeout_ct") return "CT 战术暂停";
  if (p === "timeout_t") return "T 战术暂停";
  if (p === "paused" || p.includes("pause")) return "技术暂停";
  if (p.includes("timeout")) return "战术暂停";
  return "比赛暂停";
}

export const DEFAULT_CAMERA_PARAMS = {
  durationSec: 5.2,
  speedMultiplier: 1.0,
  easeMode: "cosine", // cosine | cubic | linear | ease_out
  reverse: false,
  blendInSec: 0,
  fovOffset: 0,
  zOffset: 0,
  rollBankDeg: 4,
  lookAtMode: "blend", // path | track_centroid | track_lead | blend
  lookAtWeight: 0.55,
  lookAtSmoothness: 6.5,
};

function pointToSegmentInfo(px, py, a, b) {
  const ax = Array.isArray(a) ? Number(a[0]) : Number(a?.x || 0);
  const ay = Array.isArray(a) ? Number(a[1]) : Number(a?.y || 0);
  const bx = Array.isArray(b) ? Number(b[0]) : Number(b?.x || 0);
  const by = Array.isArray(b) ? Number(b[1]) : Number(b?.y || 0);
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    return { dist: Math.hypot(px - ax, py - ay), segYaw: 0 };
  }
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const segYaw = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { dist: Math.hypot(px - projX, py - projY), segYaw };
}

// 在当前位置和预测位置中取距轨迹最近的线段，再用该线段朝向判断移动方向。
export function matchMovementTrajectory(
  px,
  py,
  predX,
  predY,
  speed,
  headingDeg,
  pathPts,
  corridorRadius = 260,
  minSpeed = 60,
  headingTol = 75
) {
  if (!Array.isArray(pathPts) || pathPts.length < 2) return false;
  if (speed < minSpeed) return false;

  let bestDist = Infinity;
  let bestYaw = 0;
  for (let i = 0; i < pathPts.length - 1; i++) {
    const curInfo = pointToSegmentInfo(px, py, pathPts[i], pathPts[i + 1]);
    const predInfo = pointToSegmentInfo(predX, predY, pathPts[i], pathPts[i + 1]);
    const segDist = Math.min(curInfo.dist, predInfo.dist);
    if (segDist < bestDist) {
      bestDist = segDist;
      bestYaw = curInfo.segYaw;
    }
  }
  if (bestDist > corridorRadius) return false;
  if (headingTol < 179) {
    const angDiff = Math.abs(wrapDeg(headingDeg - bestYaw));
    if (angDiff > headingTol) return false;
  }
  return true;
}

// 时间窗内权重保持为 1，窗外按距最近边界的秒数衰减，用于排序时保留过早或过晚的候选。
export function computeRoundTimeDecay(
  elapsedSec,
  minSec = 0,
  maxSec = 115,
  halfLifeSec = 18,
  minFactor = 0.08
) {
  const e = Math.max(0, Number(elapsedSec || 0));
  const rawMin = Math.max(0, Number(minSec ?? 0));
  const rawMax = Math.max(0, Number(maxSec ?? 115));
  const lo = Math.min(rawMin, rawMax);
  const hi = Math.max(rawMin, rawMax);
  const dist = e < lo ? lo - e : e > hi ? e - hi : 0;
  const hl = Math.max(1, Number(halfLifeSec ?? 18));
  const floor = clamp(Number(minFactor ?? 0.08), 0, 1);
  const timeFactor = dist === 0 ? 1.0 : floor + (1 - floor) * Math.pow(0.5, dist / hl);
  return {
    timeDistanceSec: Number(dist.toFixed(1)),
    timeFactor: Number(timeFactor.toFixed(4)),
  };
}

function pickWeighted(items, weightFn) {
  if (!items || items.length === 0) return null;
  let total = 0;
  const weights = items.map((item) => {
    const w = Math.max(0, Number(weightFn(item) || 0));
    total += w;
    return w;
  });
  if (total <= 0) return items[0];
  let r = Math.random() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

const DEFAULT_CINEMATICS = [
  {
    id: "dust2_spawn_slowmo",
    name: "Dust2 · 开局出生点慢镜头全景",
    map: "de_dust2",
    enabled: true,
    priority: 10,
    weight: 95,
    source: "builtin-spawn-slowmo",
    trigger: {
      type: "round_freeze_start",
      center: [-640, -680, 120],
      radius: 900,
      team: "ANY",
      minPlayers: 2,
      movementMode: "any",
      headingDeg: 90,
      headingTolerance: 180,
      minSpeed: 0,
      maxHoldSpeed: 80,
      checkAimYawOnHold: false,
      movementPath: [],
      pathCorridorRadius: 260,
      roundTimeMinSec: 0,
      roundTimeMaxSec: 12,
      timeDecayHalfLifeSec: 10,
      minTimeWeightFactor: 0.05,
      cooldownSec: 10,
      predictLookaheadSec: 1.5,
    },
    cameras: [
      {
        id: "dust2_spawn_cam_t",
        name: "T 家出生点慢镜头推轨",
        weight: 60,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.5,
          speedMultiplier: 0.62,
          lookAtMode: "track_centroid",
          lookAtWeight: 0.8,
          rollBankDeg: 3,
          fovOffset: 4,
        },
        waypoints: [
          { x: -1120, y: -960, z: 320, rX: 20, rY: 38, rZ: 0, fov: 94 },
          { x: -640, y: -720, z: 265, rX: 16, rY: 72, rZ: 0, fov: 90 },
          { x: -340, y: -340, z: 230, rX: 12, rY: 96, rZ: 0, fov: 86 },
        ],
      },
      {
        id: "dust2_spawn_cam_ct",
        name: "CT 家出生点慢镜头纵览",
        weight: 40,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.5,
          speedMultiplier: 0.65,
          lookAtMode: "track_centroid",
          lookAtWeight: 0.78,
          rollBankDeg: 3,
        },
        waypoints: [
          { x: 560, y: 2120, z: 290, rX: 22, rY: 145, rZ: 0, fov: 94 },
          { x: 260, y: 2360, z: 245, rX: 18, rY: -120, rZ: 0, fov: 90 },
          { x: -120, y: 2320, z: 220, rX: 14, rY: -85, rZ: 0, fov: 86 },
        ],
      },
    ],
  },
  {
    id: "dust2_b_tunnels",
    name: "Dust2 · B 洞提速进攻通道",
    map: "de_dust2",
    enabled: true,
    priority: 8,
    weight: 80,
    source: "builtin-zone-v2",
    trigger: {
      type: "zone_entry",
      center: [-1580, 1450, 20],
      radius: 460,
      team: "T",
      minPlayers: 2,
      movementMode: "trajectory",
      headingDeg: 90,
      headingTolerance: 65,
      minSpeed: 80,
      maxHoldSpeed: 45,
      checkAimYawOnHold: false,
      movementPath: [
        [-1650, 820, 15],
        [-1600, 1420, 15],
        [-1540, 2050, 20],
      ],
      pathCorridorRadius: 280,
      roundTimeMinSec: 0,
      roundTimeMaxSec: 35,
      timeDecayHalfLifeSec: 18,
      minTimeWeightFactor: 0.08,
      cooldownSec: 22,
      predictLookaheadSec: 1.5,
    },
    cameras: [
      {
        id: "dust2_b_cam_low",
        name: "B 洞低角度跟拍推进",
        weight: 65,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 4.8,
          lookAtMode: "blend",
          lookAtWeight: 0.6,
          rollBankDeg: 5,
        },
        waypoints: [
          { x: -1780, y: 1120, z: 220, rX: 18, rY: 72, rZ: 0, fov: 96 },
          { x: -1620, y: 1460, z: 165, rX: 14, rY: 85, rZ: 0, fov: 88 },
          { x: -1490, y: 1850, z: 140, rX: 12, rY: 110, rZ: 0, fov: 82 },
        ],
      },
      {
        id: "dust2_b_cam_high",
        name: "B 洞顶视斜俯冲扫镜",
        weight: 35,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.2,
          lookAtMode: "track_centroid",
          lookAtWeight: 0.78,
          rollBankDeg: 6,
          fovOffset: 4,
        },
        waypoints: [
          { x: -1860, y: 1020, z: 310, rX: 24, rY: 62, rZ: 0, fov: 98 },
          { x: -1510, y: 1510, z: 275, rX: 20, rY: 102, rZ: 0, fov: 92 },
          { x: -1430, y: 2040, z: 220, rX: 16, rY: 124, rZ: 0, fov: 86 },
        ],
      },
    ],
  },
  {
    id: "dust2_a_long_hold",
    name: "Dust2 · A 平台 CT 静态架枪点位",
    map: "de_dust2",
    enabled: true,
    priority: 7,
    weight: 65,
    source: "builtin-zone-v2",
    trigger: {
      type: "zone_entry",
      center: [1220, 2120, 35],
      radius: 420,
      team: "CT",
      minPlayers: 1,
      movementMode: "stationary_hold",
      headingDeg: -100,
      headingTolerance: 55,
      minSpeed: 40,
      maxHoldSpeed: 45,
      checkAimYawOnHold: true,
      movementPath: [],
      pathCorridorRadius: 240,
      roundTimeMinSec: 10,
      roundTimeMaxSec: 55,
      timeDecayHalfLifeSec: 18,
      minTimeWeightFactor: 0.08,
      cooldownSec: 24,
      predictLookaheadSec: 1.4,
    },
    cameras: [
      {
        id: "dust2_along_hold_cam1",
        name: "A 平台侧翼推近狙位",
        weight: 60,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.0,
          lookAtMode: "track_lead",
          lookAtWeight: 0.75,
          rollBankDeg: 3,
        },
        waypoints: [
          { x: 960, y: 2260, z: 165, rX: 12, rY: -55, rZ: 0, fov: 90 },
          { x: 1180, y: 2140, z: 125, rX: 8, rY: -88, rZ: 0, fov: 82 },
          { x: 1380, y: 1960, z: 105, rX: 6, rY: -108, rZ: 0, fov: 76 },
        ],
      },
      {
        id: "dust2_along_hold_cam2",
        name: "A 大门逆向高空纵览",
        weight: 40,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.4,
          lookAtMode: "track_centroid",
          lookAtWeight: 0.7,
          rollBankDeg: 4,
        },
        waypoints: [
          { x: 1460, y: 1680, z: 260, rX: 20, rY: 115, rZ: 0, fov: 94 },
          { x: 1290, y: 2060, z: 210, rX: 16, rY: 100, rZ: 0, fov: 88 },
          { x: 1080, y: 2420, z: 175, rX: 12, rY: 75, rZ: 0, fov: 84 },
        ],
      },
    ],
  },
  {
    id: "dust2_a_bomb_orbit",
    name: "Dust2 · C4 下包后 A 点残局高空环绕",
    map: "de_dust2",
    enabled: true,
    priority: 9,
    weight: 90,
    source: "builtin-zone-v2",
    trigger: {
      type: "bomb_planted",
      center: [1120, 2520, 110],
      radius: 520,
      team: "ANY",
      minPlayers: 1,
      movementMode: "any",
      headingDeg: 0,
      headingTolerance: 180,
      minSpeed: 0,
      maxHoldSpeed: 80,
      checkAimYawOnHold: false,
      movementPath: [],
      pathCorridorRadius: 260,
      roundTimeMinSec: 35,
      roundTimeMaxSec: 115,
      timeDecayHalfLifeSec: 20,
      minTimeWeightFactor: 0.12,
      cooldownSec: 28,
      predictLookaheadSec: 1.2,
    },
    cameras: [
      {
        id: "dust2_abomb_cam_orbit1",
        name: "A 包点大弧度高空环绕",
        weight: 55,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.2,
          lookAtMode: "track_centroid",
          rollBankDeg: 6,
        },
        waypoints: [
          { x: 1520, y: 2240, z: 340, rX: 25, rY: 138, rZ: 0, fov: 92 },
          { x: 1180, y: 2880, z: 310, rX: 22, rY: -105, rZ: 0, fov: 88 },
          { x: 760, y: 2480, z: 290, rX: 18, rY: -12, rZ: 0, fov: 85 },
        ],
      },
      {
        id: "dust2_abomb_cam_orbit2",
        name: "A 小道穿插贴地滑轨",
        weight: 45,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 4.9,
          lookAtMode: "blend",
          lookAtWeight: 0.65,
          rollBankDeg: 4,
        },
        waypoints: [
          { x: 520, y: 2180, z: 195, rX: 14, rY: 28, rZ: 0, fov: 94 },
          { x: 960, y: 2520, z: 180, rX: 12, rY: 10, rZ: 0, fov: 88 },
          { x: 1360, y: 2660, z: 210, rX: 16, rY: -145, rZ: 0, fov: 84 },
        ],
      },
    ],
  },
  {
    id: "ancient_mid_lane",
    name: "Ancient · 中路开局争夺区",
    map: "de_ancient",
    enabled: true,
    priority: 8,
    weight: 75,
    source: "builtin-zone-v2",
    trigger: {
      type: "mid_standoff",
      center: [-460, -280, 40],
      radius: 520,
      team: "ANY",
      minPlayers: 2,
      movementMode: "any",
      headingDeg: 90,
      headingTolerance: 180,
      minSpeed: 50,
      maxHoldSpeed: 45,
      checkAimYawOnHold: false,
      movementPath: [],
      pathCorridorRadius: 260,
      roundTimeMinSec: 0,
      roundTimeMaxSec: 40,
      timeDecayHalfLifeSec: 18,
      minTimeWeightFactor: 0.08,
      cooldownSec: 24,
      predictLookaheadSec: 1.5,
    },
    cameras: [
      {
        id: "ancient_mid_cam1",
        name: "中路纵贯俯冲横移",
        weight: 65,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 4.8,
          lookAtMode: "track_centroid",
          rollBankDeg: 4,
        },
        waypoints: [
          { x: -490, y: -960, z: 320, rX: 25, rY: 90, rZ: 0, fov: 95 },
          { x: -470, y: -320, z: 230, rX: 18, rY: 90, rZ: 0, fov: 88 },
          { x: -450, y: 240, z: 190, rX: 12, rY: 90, rZ: 0, fov: 82 },
        ],
      },
      {
        id: "ancient_mid_cam2",
        name: "甜甜圈侧翼高位斜扫",
        weight: 35,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.1,
          lookAtMode: "blend",
          lookAtWeight: 0.7,
          rollBankDeg: 5,
        },
        waypoints: [
          { x: -820, y: -620, z: 290, rX: 22, rY: 38, rZ: 0, fov: 94 },
          { x: -510, y: -240, z: 260, rX: 20, rY: 75, rZ: 0, fov: 88 },
          { x: -240, y: 120, z: 240, rX: 16, rY: 128, rZ: 0, fov: 84 },
        ],
      },
    ],
  },
  {
    id: "mirage_a_ramp",
    name: "Mirage · A 坡集结方向推进点",
    map: "de_mirage",
    enabled: true,
    priority: 8,
    weight: 70,
    source: "builtin-zone-v2",
    trigger: {
      type: "zone_entry",
      center: [-180, -1820, -120],
      radius: 430,
      team: "T",
      minPlayers: 2,
      movementMode: "directional",
      headingDeg: 175,
      headingTolerance: 75,
      minSpeed: 70,
      maxHoldSpeed: 45,
      checkAimYawOnHold: false,
      movementPath: [],
      pathCorridorRadius: 240,
      roundTimeMinSec: 8,
      roundTimeMaxSec: 50,
      timeDecayHalfLifeSec: 18,
      minTimeWeightFactor: 0.08,
      cooldownSec: 24,
      predictLookaheadSec: 1.5,
    },
    cameras: [
      {
        id: "mirage_aramp_cam1",
        name: "A1 门内第三人称飞越",
        weight: 60,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 4.8,
          lookAtMode: "blend",
          lookAtWeight: 0.6,
          rollBankDeg: 4,
        },
        waypoints: [
          { x: 420, y: -1950, z: 95, rX: 15, rY: 168, rZ: 0, fov: 95 },
          { x: -180, y: -1780, z: 65, rX: 12, rY: 160, rZ: 0, fov: 88 },
          { x: -640, y: -1580, z: 50, rX: 10, rY: 145, rZ: 0, fov: 82 },
        ],
      },
      {
        id: "mirage_aramp_cam2",
        name: "跳台高空斜角切入",
        weight: 40,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.2,
          lookAtMode: "track_centroid",
          lookAtWeight: 0.8,
          rollBankDeg: 5,
        },
        waypoints: [
          { x: -880, y: -1240, z: 180, rX: 20, rY: -45, rZ: 0, fov: 94 },
          { x: -460, y: -1580, z: 120, rX: 14, rY: -22, rZ: 0, fov: 88 },
          { x: 60, y: -1820, z: 90, rX: 10, rY: -10, rZ: 0, fov: 84 },
        ],
      },
    ],
  },
  {
    id: "inferno_banana_ctrl",
    name: "Inferno · 香蕉道控图轨迹走廊",
    map: "de_inferno",
    enabled: true,
    priority: 8,
    weight: 72,
    source: "builtin-zone-v2",
    trigger: {
      type: "zone_entry",
      center: [420, 1450, 140],
      radius: 430,
      team: "T",
      minPlayers: 2,
      movementMode: "trajectory",
      headingDeg: 72,
      headingTolerance: 70,
      minSpeed: 70,
      maxHoldSpeed: 45,
      checkAimYawOnHold: false,
      movementPath: [
        [140, 820, 120],
        [380, 1420, 140],
        [560, 2060, 155],
      ],
      pathCorridorRadius: 260,
      roundTimeMinSec: 0,
      roundTimeMaxSec: 45,
      timeDecayHalfLifeSec: 18,
      minTimeWeightFactor: 0.08,
      cooldownSec: 24,
      predictLookaheadSec: 1.5,
    },
    cameras: [
      {
        id: "inferno_banana_cam1",
        name: "木板石墙低空推进轨道",
        weight: 55,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.0,
          lookAtMode: "blend",
          lookAtWeight: 0.65,
          rollBankDeg: 5,
        },
        waypoints: [
          { x: 180, y: 920, z: 240, rX: 18, rY: 70, rZ: 0, fov: 94 },
          { x: 390, y: 1460, z: 235, rX: 16, rY: 74, rZ: 0, fov: 88 },
          { x: 540, y: 2020, z: 255, rX: 14, rY: 82, rZ: 0, fov: 82 },
        ],
      },
      {
        id: "inferno_banana_cam2",
        name: "沙袋俯瞰斜角回拉",
        weight: 45,
        enabled: true,
        camera: {
          ...DEFAULT_CAMERA_PARAMS,
          durationSec: 5.2,
          lookAtMode: "track_centroid",
          lookAtWeight: 0.78,
          rollBankDeg: 4,
        },
        waypoints: [
          { x: 640, y: 2120, z: 310, rX: 22, rY: -108, rZ: 0, fov: 94 },
          { x: 440, y: 1580, z: 270, rX: 18, rY: -112, rZ: 0, fov: 88 },
          { x: 240, y: 1020, z: 235, rX: 14, rY: -115, rZ: 0, fov: 84 },
        ],
      },
    ],
  },
  {
    id: "ancient_spawn_slowmo",
    name: "Ancient · 开局出生点慢镜头全景",
    map: "de_ancient",
    enabled: true,
    priority: 10,
    weight: 95,
    source: "builtin-spawn-slowmo",
    trigger: {
      type: "round_freeze_start",
      center: [-360, -1580, 120],
      radius: 900,
      team: "ANY",
      minPlayers: 2,
      movementMode: "any",
      headingDeg: 90,
      headingTolerance: 180,
      minSpeed: 0,
      maxHoldSpeed: 80,
      checkAimYawOnHold: false,
      movementPath: [],
      pathCorridorRadius: 260,
      roundTimeMinSec: 0,
      roundTimeMaxSec: 12,
      timeDecayHalfLifeSec: 10,
      minTimeWeightFactor: 0.05,
      cooldownSec: 10,
      predictLookaheadSec: 1.5,
    },
    cameras: [
      {
        id: "ancient_spawn_cam_t",
        name: "T 家出生点慢镜头推轨",
        weight: 55,
        enabled: true,
        camera: { ...DEFAULT_CAMERA_PARAMS, durationSec: 5.5, speedMultiplier: 0.62, lookAtMode: "track_centroid", lookAtWeight: 0.8 },
        waypoints: [
          { x: -640, y: -1780, z: 310, rX: 22, rY: 58, rZ: 0, fov: 94 },
          { x: -380, y: -1520, z: 255, rX: 18, rY: 85, rZ: 0, fov: 88 },
          { x: -160, y: -1220, z: 220, rX: 14, rY: 112, rZ: 0, fov: 84 },
        ],
      },
      {
        id: "ancient_spawn_cam_ct",
        name: "CT 家出生点慢镜头纵览",
        weight: 45,
        enabled: true,
        camera: { ...DEFAULT_CAMERA_PARAMS, durationSec: 5.5, speedMultiplier: 0.65, lookAtMode: "track_centroid", lookAtWeight: 0.78 },
        waypoints: [
          { x: -180, y: 1480, z: 300, rX: 22, rY: -125, rZ: 0, fov: 94 },
          { x: -420, y: 1280, z: 250, rX: 16, rY: -90, rZ: 0, fov: 88 },
          { x: -680, y: 1020, z: 220, rX: 12, rY: -55, rZ: 0, fov: 84 },
        ],
      },
    ],
  },
  {
    id: "mirage_spawn_slowmo",
    name: "Mirage · 开局出生点慢镜头全景",
    map: "de_mirage",
    enabled: true,
    priority: 10,
    weight: 95,
    source: "builtin-spawn-slowmo",
    trigger: {
      type: "round_freeze_start",
      center: [1220, -240, 80],
      radius: 900,
      team: "ANY",
      minPlayers: 2,
      movementMode: "any",
      headingDeg: 180,
      headingTolerance: 180,
      minSpeed: 0,
      maxHoldSpeed: 80,
      checkAimYawOnHold: false,
      movementPath: [],
      pathCorridorRadius: 260,
      roundTimeMinSec: 0,
      roundTimeMaxSec: 12,
      timeDecayHalfLifeSec: 10,
      minTimeWeightFactor: 0.05,
      cooldownSec: 10,
      predictLookaheadSec: 1.5,
    },
    cameras: [
      {
        id: "mirage_spawn_cam_t",
        name: "T 家出生点慢镜头横移",
        weight: 55,
        enabled: true,
        camera: { ...DEFAULT_CAMERA_PARAMS, durationSec: 5.5, speedMultiplier: 0.62, lookAtMode: "track_centroid", lookAtWeight: 0.8 },
        waypoints: [
          { x: 1460, y: -460, z: 240, rX: 20, rY: 148, rZ: 0, fov: 94 },
          { x: 1180, y: -210, z: 210, rX: 16, rY: 175, rZ: 0, fov: 88 },
          { x: 860, y: -40, z: 185, rX: 12, rY: -165, rZ: 0, fov: 84 },
        ],
      },
      {
        id: "mirage_spawn_cam_ct",
        name: "CT 家出生点慢镜头俯瞰",
        weight: 45,
        enabled: true,
        camera: { ...DEFAULT_CAMERA_PARAMS, durationSec: 5.5, speedMultiplier: 0.65, lookAtMode: "track_centroid", lookAtWeight: 0.78 },
        waypoints: [
          { x: -1780, y: -1620, z: 230, rX: 20, rY: 42, rZ: 0, fov: 94 },
          { x: -1460, y: -1420, z: 195, rX: 16, rY: 68, rZ: 0, fov: 88 },
          { x: -1120, y: -1180, z: 175, rX: 12, rY: 88, rZ: 0, fov: 84 },
        ],
      },
    ],
  },
  {
    id: "inferno_spawn_slowmo",
    name: "Inferno · 开局出生点慢镜头全景",
    map: "de_inferno",
    enabled: true,
    priority: 10,
    weight: 95,
    source: "builtin-spawn-slowmo",
    trigger: {
      type: "round_freeze_start",
      center: [-1420, 420, 140],
      radius: 900,
      team: "ANY",
      minPlayers: 2,
      movementMode: "any",
      headingDeg: 20,
      headingTolerance: 180,
      minSpeed: 0,
      maxHoldSpeed: 80,
      checkAimYawOnHold: false,
      movementPath: [],
      pathCorridorRadius: 260,
      roundTimeMinSec: 0,
      roundTimeMaxSec: 12,
      timeDecayHalfLifeSec: 10,
      minTimeWeightFactor: 0.05,
      cooldownSec: 10,
      predictLookaheadSec: 1.5,
    },
    cameras: [
      {
        id: "inferno_spawn_cam_t",
        name: "T 家出生点慢镜头穿行",
        weight: 55,
        enabled: true,
        camera: { ...DEFAULT_CAMERA_PARAMS, durationSec: 5.5, speedMultiplier: 0.62, lookAtMode: "track_centroid", lookAtWeight: 0.8 },
        waypoints: [
          { x: -1620, y: 240, z: 280, rX: 18, rY: 28, rZ: 0, fov: 94 },
          { x: -1340, y: 420, z: 245, rX: 15, rY: 16, rZ: 0, fov: 88 },
          { x: -980, y: 540, z: 215, rX: 12, rY: 12, rZ: 0, fov: 84 },
        ],
      },
      {
        id: "inferno_spawn_cam_ct",
        name: "CT 家出生点慢镜头俯冲",
        weight: 45,
        enabled: true,
        camera: { ...DEFAULT_CAMERA_PARAMS, durationSec: 5.5, speedMultiplier: 0.65, lookAtMode: "track_centroid", lookAtWeight: 0.78 },
        waypoints: [
          { x: 2240, y: 1980, z: 320, rX: 20, rY: -152, rZ: 0, fov: 94 },
          { x: 1920, y: 1820, z: 280, rX: 16, rY: -138, rZ: 0, fov: 88 },
          { x: 1560, y: 1620, z: 250, rX: 12, rY: -120, rZ: 0, fov: 84 },
        ],
      },
    ],
  },
];

function applyEase(t, mode) {
  t = clamp(t, 0, 1);
  if (mode === "linear") return t;
  if (mode === "cubic") return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  if (mode === "ease_out") return 1 - Math.pow(1 - t, 3);
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

export function normalizeCameraShot(shot, fallbackId = "cam_1", fallbackName = "镜头 1") {
  return {
    id: String(shot?.id || fallbackId),
    name: String(shot?.name || fallbackName),
    weight: clamp(Number(shot?.weight ?? 50), 0, 100),
    enabled: shot?.enabled !== false,
    stopOnPlayerExit: Boolean(shot?.stopOnPlayerExit),
    camera: {
      ...DEFAULT_CAMERA_PARAMS,
      ...(shot?.camera || {}),
      durationSec: Number(
        shot?.camera?.durationSec ?? shot?.durationSec ?? DEFAULT_CAMERA_PARAMS.durationSec
      ),
    },
    waypoints: Array.isArray(shot?.waypoints) ? shot.waypoints : [],
  };
}

export function normalizeChainRule(rule, fallbackId = "chain_1") {
  const cond = ["target_trigger", "zone_entry", "directional", "stationary_hold", "trajectory", "zone_empty"].includes(
    rule?.conditionMode
  )
    ? rule.conditionMode
    : "target_trigger";
  return {
    id: String(rule?.id || fallbackId),
    name: String(rule?.name || "动态连续衔接规则"),
    enabled: rule?.enabled !== false,
    targetZoneId: String(rule?.targetZoneId || ""),
    targetCameraId: String(rule?.targetCameraId || ""),
    conditionMode: cond,
    handoffMode: rule?.handoffMode === "immediate" ? "immediate" : "on_complete",
    minProgress: clamp(Number(rule?.minProgress ?? 0.15), 0, 0.95),
    priority: clamp(Number(rule?.priority ?? 7), 1, 10),
    weight: clamp(Number(rule?.weight ?? 70), 1, 100),
    team: rule?.team === "CT" || rule?.team === "T" || rule?.team === "ANY" ? rule.team : "",
    minPlayers: clamp(Number(rule?.minPlayers ?? 1), 1, 5),
    center:
      Array.isArray(rule?.center) && rule.center.length >= 2
        ? [Number(rule.center[0]) || 0, Number(rule.center[1]) || 0, Number(rule.center[2] ?? 20)]
        : null,
    radius: clamp(Number(rule?.radius ?? 440), 100, 1500),
    headingDeg: Number(rule?.headingDeg ?? 0),
    headingTolerance: clamp(Number(rule?.headingTolerance ?? 75), 10, 180),
    minSpeed: Math.max(0, Number(rule?.minSpeed ?? 60)),
    maxHoldSpeed: Math.max(5, Number(rule?.maxHoldSpeed ?? 45)),
    checkAimYawOnHold: Boolean(rule?.checkAimYawOnHold ?? false),
    movementPath: Array.isArray(rule?.movementPath) ? rule.movementPath : [],
    pathCorridorRadius: clamp(Number(rule?.pathCorridorRadius ?? 260), 60, 800),
  };
}

export function normalizeSuppressionRule(rule, fallbackId = "supp_1") {
  const rawIds = Array.isArray(rule?.targetZoneIds) ? rule.targetZoneIds : [];
  return {
    id: String(rule?.id || fallbackId),
    enabled: rule?.enabled !== false,
    mode: rule?.mode === "reduce_prob" ? "reduce_prob" : "block",
    durationSec: clamp(Number(rule?.durationSec ?? 25), 0, 180),
    probMultiplier: clamp(Number(rule?.probMultiplier ?? 0.3), 0.05, 0.95),
    targetZoneIds: Array.from(new Set(rawIds.map((x) => String(x || "").trim()).filter(Boolean))),
  };
}

function isPosInTriggerArea(x, y, trig) {
  if (!trig) return false;
  if (trig.movementMode === "trajectory" && Array.isArray(trig.movementPath) && trig.movementPath.length >= 2) {
    const corrRad = Number(trig.pathCorridorRadius ?? 260);
    for (let i = 0; i < trig.movementPath.length - 1; i++) {
      if (pointToSegmentInfo(x, y, trig.movementPath[i], trig.movementPath[i + 1]).dist <= corrRad) {
        return true;
      }
    }
    return false;
  }
  const cx = Number(trig.center?.[0] || 0);
  const cy = Number(trig.center?.[1] || 0);
  const rad = Number(trig.radius ?? 440);
  return Math.hypot(x - cx, y - cy) <= rad;
}

// 同一套空间判断用于独立触发和镜头衔接。返回命中选手和就绪程度，供选择镜头和展示诊断。
function evaluateMovementMatch(spec, predictedPositions, frame, roundPhase) {
  const tType = spec.type || "zone_entry";
  const moveMode = spec.movementMode || "any";
  const req = Math.max(1, Number(spec.minPlayers ?? 1));
  const center = Array.isArray(spec.center) ? spec.center : [0, 0, 20];
  const radius = Number(spec.radius || 440);

  const matchesMovement = (pp) => {
    if (moveMode === "stationary_hold") {
      const maxHold = Number(spec.maxHoldSpeed ?? 45);
      if (pp.speed > maxHold) return false;
      const tol = Number(spec.headingTolerance ?? 180);
      if (spec.checkAimYawOnHold && tol < 179) {
        const yawDiff = Math.abs(wrapDeg(pp.yaw - (spec.headingDeg ?? 0)));
        if (yawDiff > tol) return false;
      }
      return true;
    }
    if (moveMode === "directional") {
      const minSpd = Number(spec.minSpeed ?? 60);
      if (pp.speed < minSpd) return false;
      const tol = Number(spec.headingTolerance ?? 75);
      if (tol < 179) {
        const angDiff = Math.abs(wrapDeg(pp.headingDeg - (spec.headingDeg ?? 0)));
        if (angDiff > tol) return false;
      }
      return true;
    }
    if (moveMode === "trajectory") {
      if (Array.isArray(spec.movementPath) && spec.movementPath.length >= 2) {
        return matchMovementTrajectory(
          pp.curX,
          pp.curY,
          pp.predX,
          pp.predY,
          pp.speed,
          pp.headingDeg,
          spec.movementPath,
          Number(spec.pathCorridorRadius ?? 260),
          Number(spec.minSpeed ?? 60),
          Number(spec.headingTolerance ?? 75)
        );
      }
      const minSpd = Number(spec.minSpeed ?? 60);
      if (pp.speed < minSpd) return false;
      const tol = Number(spec.headingTolerance ?? 75);
      if (tol < 179 && Math.abs(wrapDeg(pp.headingDeg - (spec.headingDeg ?? 0))) > tol) {
        return false;
      }
      return true;
    }
    return true; // "any"
  };

  let matched = [];
  let occupants = [];
  let conditionMet = false;
  let readiness = 0;
  let extraDiag = {};

  if (tType === "combat_third_person") {
    const isLive = roundPhase === "live" && !frame?.isFreezePeriod;
    const minCT = clamp(Number(spec.minCTPlayers ?? 1), 1, 5);
    const minT = clamp(Number(spec.minTPlayers ?? 1), 1, 5);
    if (isLive && predictedPositions.length > 0) {
      const ctIn = predictedPositions.filter(
        (pp) => pp.team === "CT" && (isPosInTriggerArea(pp.curX, pp.curY, spec) || isPosInTriggerArea(pp.predX, pp.predY, spec))
      );
      const tIn = predictedPositions.filter(
        (pp) => pp.team === "T" && (isPosInTriggerArea(pp.curX, pp.curY, spec) || isPosInTriggerArea(pp.predX, pp.predY, spec))
      );
      matched = [...ctIn, ...tIn];
      occupants = matched;
      conditionMet = ctIn.length >= minCT && tIn.length >= minT;
      readiness = Math.min(1, 0.5 * Math.min(1, ctIn.length / minCT) + 0.5 * Math.min(1, tIn.length / minT));
      extraDiag = { ctCount: ctIn.length, tCount: tIn.length, minCT, minT };
    } else {
      extraDiag = { ctCount: 0, tCount: 0, minCT, minT };
    }
    return {
      matched,
      occupants,
      conditionMet,
      readiness,
      req: minCT + minT,
      tType,
      moveMode,
      ...extraDiag,
    };
  } else if (tType === "match_pause") {
    const isPaused = Boolean(frame?.isPaused);
    conditionMet = isPaused;
    readiness = isPaused ? 1 : 0;
  } else if (tType === "round_freeze_start") {
    const inFreeze = roundPhase === "freezetime" || Boolean(frame.isFreezePeriod);
    const pool = predictedPositions.filter((pp) => !spec.team || spec.team === "ANY" || pp.team === spec.team);
    conditionMet = inFreeze && pool.length >= req;
    readiness = inFreeze ? Math.min(1, pool.length / req) : 0;
    matched = pool.slice(0, 5);
  } else if (tType === "zone_empty") {
    const isLive = roundPhase === "live" && !frame?.isFreezePeriod;
    if (isLive && predictedPositions.length > 0) {
      occupants = predictedPositions.filter((pp) => {
        if (spec.team && spec.team !== "ANY" && pp.team !== spec.team) return false;
        const dist = Math.min(
          Math.hypot(pp.curX - center[0], pp.curY - center[1]),
          Math.hypot(pp.predX - center[0], pp.predY - center[1])
        );
        return dist <= radius;
      });
      conditionMet = occupants.length === 0;
      readiness = conditionMet ? 1 : 0;
    }
  } else if (tType === "bomb_planted") {
    if (frame.bombPlanted) {
      const hasCorridor =
        moveMode === "trajectory" && Array.isArray(spec.movementPath) && spec.movementPath.length >= 2;
      matched = predictedPositions.filter((pp) => {
        if (spec.team && spec.team !== "ANY" && pp.team !== spec.team) return false;
        if (!hasCorridor) {
          const dist = Math.hypot(pp.curX - center[0], pp.curY - center[1]);
          if (dist > Number(spec.radius || 520)) return false;
        }
        return matchesMovement(pp);
      });
      conditionMet = matched.length >= req;
      readiness = Math.min(1, matched.length / req);
    }
  } else if (tType === "site_retake" || tType === "mid_standoff" || tType === "zone_entry") {
    if (tType === "site_retake" && !frame.bombPlanted) {
      readiness = 0;
    } else {
      const hasCorridor =
        moveMode === "trajectory" && Array.isArray(spec.movementPath) && spec.movementPath.length >= 2;
      for (const pp of predictedPositions) {
        if (spec.team && spec.team !== "ANY" && pp.team !== spec.team) continue;
        if (!hasCorridor) {
          const dist =
            moveMode === "stationary_hold"
              ? Math.hypot(pp.curX - center[0], pp.curY - center[1])
              : Math.min(
                  Math.hypot(pp.predX - center[0], pp.predY - center[1]),
                  Math.hypot(pp.curX - center[0], pp.curY - center[1])
                );
          if (dist > radius) continue;
        }
        if (!matchesMovement(pp)) continue;
        matched.push(pp);
      }

      if (tType === "mid_standoff") {
        const hasCT = matched.some((m) => m.team === "CT");
        const hasT = matched.some((m) => m.team === "T");
        readiness = Math.min(1, matched.length / req);
        conditionMet = matched.length >= req && hasCT && hasT;
      } else {
        readiness = Math.min(1, matched.length / req);
        conditionMet = matched.length >= req;
      }
    }
  }

  return {
    matched,
    occupants,
    conditionMet,
    readiness,
    req: tType === "zone_empty" || tType === "match_pause" ? 0 : req,
    tType,
    moveMode,
  };
}

// 兼容旧的单镜头预设，归一化后仍以首个机位填充旧调用方使用的 camera 和 waypoints 字段。
export function normalizeZone(item) {
  const defaultMatch = DEFAULT_CINEMATICS.find((d) => d.id === item.id);
  const cameras =
    Array.isArray(item.cameras) && item.cameras.length > 0
      ? item.cameras.map((c, idx) =>
          normalizeCameraShot(c, `${item.id}_cam_${idx + 1}`, `镜头 #${idx + 1}`)
        )
      : Array.isArray(item.waypoints) || item.camera
        ? [
            normalizeCameraShot(
              {
                id: `${item.id}_cam_1`,
                name: item.cameraName || "主镜头",
                weight: Number(item.cameraWeight ?? 60),
                enabled: true,
                camera:
                  item.camera || defaultMatch?.cameras?.[0]?.camera || DEFAULT_CAMERA_PARAMS,
                waypoints: Array.isArray(item.waypoints) ? item.waypoints : [],
              },
              `${item.id}_cam_1`,
              "主镜头"
            ),
          ]
        : (defaultMatch?.cameras || []).map((c, idx) =>
            normalizeCameraShot(c, `${item.id}_cam_${idx + 1}`, c.name)
          );

  const trigSrc = item.trigger || {};
  const defTrig = defaultMatch?.trigger || {};
  const rawMin = Number(trigSrc.roundTimeMinSec ?? defTrig.roundTimeMinSec ?? 0);
  const rawMax = Number(
    trigSrc.roundTimeMaxSec ?? defTrig.roundTimeMaxSec ?? trigSrc.maxElapsedSec ?? 115
  );
  const roundTimeMinSec = clamp(Math.min(rawMin, rawMax), 0, 115);
  const roundTimeMaxSec = clamp(Math.max(rawMin, rawMax), 0, 115);

  let movementMode = trigSrc.movementMode || defTrig.movementMode;
  if (!movementMode) {
    if (Array.isArray(trigSrc.movementPath) && trigSrc.movementPath.length >= 2) {
      movementMode = "trajectory";
    } else if (Number(trigSrc.headingTolerance ?? 180) < 179) {
      movementMode = "directional";
    } else {
      movementMode = "any";
    }
  }

  const firstShot = cameras[0] || normalizeCameraShot({}, `${item.id}_cam_1`, "主镜头");

  return {
    id: String(item.id),
    name: String(item.name || item.id),
    map: String(item.map || defaultMatch?.map || "de_dust2"),
    enabled: item.enabled !== false,
    priority: clamp(Number(item.priority ?? defaultMatch?.priority ?? 6), 1, 10),
    weight: clamp(Number(item.weight ?? defaultMatch?.weight ?? 60), 1, 100),
    source: item.source || defaultMatch?.source || "user-zone",
    trigger: {
      type: trigSrc.type || defTrig.type || "zone_entry",
      center: Array.isArray(trigSrc.center) ? trigSrc.center : defTrig.center || [0, 0, 20],
      radius: clamp(Number(trigSrc.radius ?? defTrig.radius ?? 440), 100, 1500),
      team: trigSrc.team || defTrig.team || "T",
      minPlayers: clamp(Number(trigSrc.minPlayers ?? defTrig.minPlayers ?? 2), 1, 5),
      minCTPlayers: clamp(Number(trigSrc.minCTPlayers ?? defTrig.minCTPlayers ?? 1), 1, 5),
      minTPlayers: clamp(Number(trigSrc.minTPlayers ?? defTrig.minTPlayers ?? 1), 1, 5),
      movementMode,
      headingDeg: Number(trigSrc.headingDeg ?? defTrig.headingDeg ?? 0),
      headingTolerance: clamp(
        Number(trigSrc.headingTolerance ?? defTrig.headingTolerance ?? 180),
        10,
        180
      ),
      minSpeed: Math.max(0, Number(trigSrc.minSpeed ?? defTrig.minSpeed ?? 60)),
      maxHoldSpeed: Math.max(5, Number(trigSrc.maxHoldSpeed ?? defTrig.maxHoldSpeed ?? 45)),
      checkAimYawOnHold:
        trigSrc.checkAimYawOnHold !== undefined
          ? Boolean(trigSrc.checkAimYawOnHold)
          : Boolean(defTrig.checkAimYawOnHold ?? false),
      movementPath: Array.isArray(trigSrc.movementPath)
        ? trigSrc.movementPath
        : Array.isArray(defTrig.movementPath)
          ? defTrig.movementPath
          : [],
      pathCorridorRadius: clamp(
        Number(trigSrc.pathCorridorRadius ?? defTrig.pathCorridorRadius ?? 260),
        60,
        800
      ),
      roundTimeMinSec,
      roundTimeMaxSec,
      timeDecayHalfLifeSec: clamp(
        Number(trigSrc.timeDecayHalfLifeSec ?? defTrig.timeDecayHalfLifeSec ?? 18),
        2,
        90
      ),
      minTimeWeightFactor: clamp(
        Number(trigSrc.minTimeWeightFactor ?? defTrig.minTimeWeightFactor ?? 0.08),
        0,
        1
      ),
      cooldownSec: clamp(Number(trigSrc.cooldownSec ?? defTrig.cooldownSec ?? 22), 2, 120),
      maxTriggersPerRound: clamp(
        Number(trigSrc.maxTriggersPerRound ?? defTrig.maxTriggersPerRound ?? 1),
        0,
        10
      ),
      requireReentry:
        trigSrc.requireReentry !== undefined
          ? Boolean(trigSrc.requireReentry)
          : trigSrc.type === "zone_empty" || trigSrc.type === "match_pause"
            ? false
            : Boolean(defTrig.requireReentry ?? true),
      predictLookaheadSec: clamp(
        Number(trigSrc.predictLookaheadSec ?? defTrig.predictLookaheadSec ?? 1.5),
        0.2,
        4.0
      ),
    },
    cameras,
    chainRules: Array.isArray(item?.chainRules)
      ? item.chainRules.map((r, idx) => normalizeChainRule(r, `${item.id}_chain_${idx + 1}`))
      : [],
    suppressionRules: Array.isArray(item?.suppressionRules)
      ? item.suppressionRules.map((r, idx) => normalizeSuppressionRule(r, `${item.id}_supp_${idx + 1}`))
      : [],
    camera: firstShot.camera,
    waypoints: firstShot.waypoints,
  };
}

export class CinematicPredictor {
  constructor(dataFilePath, { onSave, readOnly = false } = {}) {
    this.dataFilePath = dataFilePath;
    this.onSave = onSave;
    this.readOnly = readOnly;
    this.cinematics = [];
    this.settings = {
      enabled: false,
      playbackMode: "in_game_hlae", // in_game_hlae | radar_preview
      safeKillThreshold: 0.25,
      interruptKillThreshold: 0.42,
      combatLockoutSec: 4.5,
      imminentEnemyDist: 950,
      imminentLookaheadSec: 2.5,
      probTrendBlockDelta: 0.08,
      preferSpawnSlowmoAfterRoundEnd: true,
      enablePauseCinematics: true,
      defaultLookaheadSec: 1.5,
      globalCooldownSec: 5,
      dynamicChainEnabled: true,
      autoQueueAnyMatchingZone: true,
      defaultChainHandoff: "on_complete", // on_complete | immediate
      minChainProgress: 0.15,
      maxChainDepth: 0, // 0 = unlimited recursive nesting (套娃)
    };
    this.activePlayback = null;
    this.dynamicQueue = [];
    this.hlaeLiveCameraView = null;
    this.cooldownMap = new Map();
    this.globalCooldownUntil = 0;
    this.zoneLockedPlayers = new Map();
    this.zoneRoundTriggerCount = new Map();
    this.zoneSuppressions = new Map(); // targetZoneId -> Array<{ ruleId, sourceZoneId, sourceZoneName, mode, durationSec, probMultiplier, untilMs, passedRoll }>
    this.lastElapsedSec = 0;
    this.lastCameraByZone = new Map();
    this.lastCombatAt = 0;
    this.lastCombatSafe = true;
    this.lastPlayers = [];
    this.rawProbHistory = [];
    this.rawSpikeStreak = 0;
    this.awaitingRoundStartSpawn = false;
    this.spawnPlayedThisRound = false;
    this.lastRoundKey = null;
    this.lastRoundPhase = null;
    this.lastFramePaused = false;
    this.lastPauseType = "";
    this.lastMapName = "de_dust2";
    this.lastStoppedWasPause = false;
    this.triggerLogs = [];
    this.bombPlantedCooldown = false;
    this.load();
  }

  // 按预设版本逐级兼容。旧格式只在可写时回存，读取失败则用内置预设并保护原文件。
  load() {
    fs.mkdirSync(path.dirname(this.dataFilePath), { recursive: true });
    const zeroBlendIn = (zones) =>
      zones.map((z) => ({
        ...z,
        cameras: (z.cameras || []).map((c) => ({
          ...c,
          camera: { ...(c.camera || DEFAULT_CAMERA_PARAMS), blendInSec: 0 },
        })),
        camera: { ...(z.camera || DEFAULT_CAMERA_PARAMS), blendInSec: 0 },
      }));

    if (fs.existsSync(this.dataFilePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.dataFilePath, "utf-8"));
        const schemaVer = Number(parsed.schemaVersion || 1);
        const loaded = Array.isArray(parsed.cinematics) ? parsed.cinematics.map(normalizeZone) : [];

        if (schemaVer > 4 || !Array.isArray(parsed.cinematics)) throw new Error('当前版本无法读取此运镜预设');
        if (schemaVer === 4) {
          this.cinematics = loaded;
          if (parsed.settings) {
            this.settings = {
              ...this.settings,
              ...parsed.settings,
              globalCooldownSec: Number(parsed.settings.globalCooldownSec ?? 5),
              dynamicChainEnabled: parsed.settings.dynamicChainEnabled !== false,
              autoQueueAnyMatchingZone: parsed.settings.autoQueueAnyMatchingZone !== false,
              defaultChainHandoff:
                parsed.settings.defaultChainHandoff === "immediate" ? "immediate" : "on_complete",
              minChainProgress: clamp(Number(parsed.settings.minChainProgress ?? 0.15), 0, 0.9),
              maxChainDepth: clamp(Number(parsed.settings.maxChainDepth ?? 0), 0, 20),
              enablePauseCinematics:
                parsed.settings.enablePauseCinematics !== undefined
                  ? Boolean(parsed.settings.enablePauseCinematics)
                  : true,
              playbackMode:
                parsed.settings.playbackMode === "broadcast"
                  ? "in_game_hlae"
                  : parsed.settings.playbackMode || "in_game_hlae",
            };
          }
          return;
        }

        if (schemaVer === 3 && loaded.length > 0) {
          this.cinematics = zeroBlendIn(loaded);
          if (parsed.settings) {
            this.settings = {
              ...this.settings,
              ...parsed.settings,
              globalCooldownSec: Number(parsed.settings.globalCooldownSec ?? 5),
              dynamicChainEnabled: parsed.settings.dynamicChainEnabled !== false,
              autoQueueAnyMatchingZone: parsed.settings.autoQueueAnyMatchingZone !== false,
              defaultChainHandoff:
                parsed.settings.defaultChainHandoff === "immediate" ? "immediate" : "on_complete",
              minChainProgress: clamp(Number(parsed.settings.minChainProgress ?? 0.15), 0, 0.9),
              maxChainDepth: clamp(Number(parsed.settings.maxChainDepth ?? 0), 0, 20),
              enablePauseCinematics:
                parsed.settings.enablePauseCinematics !== undefined
                  ? Boolean(parsed.settings.enablePauseCinematics)
                  : true,
              playbackMode:
                parsed.settings.playbackMode === "broadcast"
                  ? "in_game_hlae"
                  : parsed.settings.playbackMode || "in_game_hlae",
            };
          }
          if (!this.readOnly) this.save();
          return;
        }

        if (schemaVer === 2 && loaded.length > 0) {
          const loadedIds = new Set(loaded.map((c) => c.id));
          for (const d of DEFAULT_CINEMATICS) {
            if (d.trigger?.type === "round_freeze_start" && !loadedIds.has(d.id)) {
              loaded.push(normalizeZone(d));
            }
          }
          this.cinematics = zeroBlendIn(loaded);
          if (parsed.settings) {
            this.settings = {
              ...this.settings,
              ...parsed.settings,
              safeKillThreshold: Math.min(Number(parsed.settings.safeKillThreshold ?? 0.25), 0.25),
              interruptKillThreshold: Math.min(Number(parsed.settings.interruptKillThreshold ?? 0.42), 0.42),
              combatLockoutSec: Math.max(Number(parsed.settings.combatLockoutSec ?? 4.5), 4.5),
              imminentEnemyDist: Number(parsed.settings.imminentEnemyDist ?? 950),
              imminentLookaheadSec: Number(parsed.settings.imminentLookaheadSec ?? 2.5),
              probTrendBlockDelta: Number(parsed.settings.probTrendBlockDelta ?? 0.08),
              globalCooldownSec: Number(parsed.settings.globalCooldownSec ?? 5),
              dynamicChainEnabled: parsed.settings.dynamicChainEnabled !== false,
              autoQueueAnyMatchingZone: parsed.settings.autoQueueAnyMatchingZone !== false,
              defaultChainHandoff:
                parsed.settings.defaultChainHandoff === "immediate" ? "immediate" : "on_complete",
              minChainProgress: clamp(Number(parsed.settings.minChainProgress ?? 0.15), 0, 0.9),
              maxChainDepth: clamp(Number(parsed.settings.maxChainDepth ?? 0), 0, 20),
              preferSpawnSlowmoAfterRoundEnd:
                parsed.settings.preferSpawnSlowmoAfterRoundEnd !== undefined
                  ? Boolean(parsed.settings.preferSpawnSlowmoAfterRoundEnd)
                  : true,
              playbackMode: "in_game_hlae",
            };
          }
          if (!this.readOnly) this.save();
          return;
        }

        // Migrate v1 -> v4
        const defaultIds = new Set(DEFAULT_CINEMATICS.map((d) => d.id));
        const customZones = loaded.filter((c) => !defaultIds.has(c.id) && c.source !== "builtin-3d-trajectory");
        this.cinematics = zeroBlendIn([...DEFAULT_CINEMATICS.map(normalizeZone), ...customZones]);
        if (parsed.settings) {
          this.settings = {
            ...this.settings,
            ...parsed.settings,
            safeKillThreshold: Math.min(Number(parsed.settings.safeKillThreshold ?? 0.25), 0.25),
            interruptKillThreshold: Math.min(Number(parsed.settings.interruptKillThreshold ?? 0.42), 0.42),
            combatLockoutSec: Math.max(Number(parsed.settings.combatLockoutSec ?? 4.5), 4.5),
            playbackMode: "in_game_hlae",
          };
        }
        if (!this.readOnly) this.save();
        return;
      } catch (error) {
        this.readOnly = true;
        this.loadError = error.message;
      }
    }
    this.cinematics = DEFAULT_CINEMATICS.map(normalizeZone);
    if (!this.readOnly) this.save();
  }

  save() {
    if (this.readOnly) throw new Error('已有运镜预设无法读取，原文件已保留。');
    const file = this.configuration();
    if (this.onSave) return this.onSave(file);
    const temp = `${this.dataFilePath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(file, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.dataFilePath);
    } finally { fs.rmSync(temp, { force: true }); }
  }

  configuration() {
    return { schemaVersion: 4, settings: { ...this.settings, enabled: false }, cinematics: structuredClone(this.cinematics) };
  }

  applyConfiguration(config, fallback) {
    this.cinematics = config.cinematics.map(zone => normalizeZone(structuredClone(zone)));
    this.settings = { ...fallback.settings, ...config.settings, enabled: false };
    this.resetRuntime();
  }

  getAll() {
    return {
      settings: this.settings,
      cinematics: this.cinematics,
      activePlayback: this.activePlayback,
      dynamicQueue: this.dynamicQueue,
      logs: this.triggerLogs,
    };
  }

  clearQueue() {
    const prevLen = this.dynamicQueue.length;
    this.dynamicQueue = [];
    return prevLen;
  }

  updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    this.save();
    return this.settings;
  }

  upsertCinematic(item) {
    const norm = normalizeZone(item);
    const idx = this.cinematics.findIndex((c) => c.id === norm.id);
    if (idx >= 0) {
      this.cinematics[idx] = norm;
    } else {
      this.cinematics.push(norm);
    }
    this.save();
    return this.cinematics;
  }

  appendCameraToZone(zoneId, shot) {
    const idx = this.cinematics.findIndex((z) => z.id === zoneId);
    if (idx < 0) return null;
    const zone = this.cinematics[idx];
    const normShot = normalizeCameraShot(
      shot,
      `${zone.id}_cam_${zone.cameras.length + 1}`,
      `镜头 #${zone.cameras.length + 1}`
    );
    const existingIdx = zone.cameras.findIndex((c) => c.id === normShot.id);
    const nextCams = [...zone.cameras];
    if (existingIdx >= 0) nextCams[existingIdx] = normShot;
    else nextCams.push(normShot);

    this.cinematics[idx] = normalizeZone({ ...zone, cameras: nextCams });
    this.save();
    return this.cinematics[idx];
  }

  deleteCinematic(id) {
    this.cinematics = this.cinematics.filter((c) => c.id !== id);
    this.save();
    return this.cinematics;
  }

  // 调整时长或速度时按当前剩余比例重算结束时间。保存时更新正在播放的机位。
  updateActiveCameraParams(patch, persist = false) {
    if (!this.activePlayback) return null;
    const prevCam = this.activePlayback.camera;
    const nextCam = { ...prevCam, ...patch };
    this.activePlayback.camera = nextCam;
    const effDur = Math.max(0.3, nextCam.durationSec / Math.max(0.2, nextCam.speedMultiplier || 1.0));
    const now = Date.now();
    const elapsed = now - this.activePlayback.startedAt;
    const remainRatio = Math.max(
      0.05,
      1 - elapsed / Math.max(250, this.activePlayback.endsAt - this.activePlayback.startedAt)
    );
    this.activePlayback.endsAt = now + Math.round(effDur * 1000 * remainRatio);
    this.activePlayback.durationSec = effDur;

    if (persist) {
      const zone = this.cinematics.find((c) => c.id === (this.activePlayback.zoneId || this.activePlayback.id));
      if (zone) {
        const shot = zone.cameras.find((s) => s.id === this.activePlayback.cameraId) || zone.cameras[0];
        if (shot) {
          shot.camera = nextCam;
          if (zone.cameras[0]?.id === shot.id) zone.camera = nextCam;
          this.save();
        }
      }
    }
    return this.activePlayback;
  }

  // 显式指定时只检查轨迹是否有效。自动抽选限于已启用机位，默认降低上次所选机位的权重。
  pickCameraShot(zone, cameraId = null, options = { antiRepeat: true }) {
    const allValid = (zone.cameras || []).filter((c) => Array.isArray(c.waypoints) && c.waypoints.length >= 2);
    if (allValid.length === 0) return null;

    if (cameraId) {
      const explicit = allValid.find((c) => c.id === cameraId) || allValid[0];
      this.lastCameraByZone.set(zone.id, explicit.id);
      return explicit;
    }

    let pool = allValid.filter((c) => c.enabled !== false && Number(c.weight ?? 0) > 0);
    if (pool.length === 0) pool = allValid.filter((c) => c.enabled !== false);
    if (pool.length === 0) return null;

    const lastId = this.lastCameraByZone.get(zone.id);
    const chosen = pickWeighted(pool, (c) => {
      const base = Math.max(1, Number(c.weight ?? 50));
      return pool.length > 1 && options?.antiRepeat !== false && c.id === lastId ? base * 0.65 : base;
    });
    if (chosen) {
      this.lastCameraByZone.set(zone.id, chosen.id);
    }
    return chosen;
  }

  // 手动试飞和自动触发共用播放初始化。仅自动触发时检查冷却和点位抑制，并记录本回合触发次数。
  triggerManual(
    id,
    reason = "导播台手动触发轨迹",
    nowMs = Date.now(),
    matchedPlayers = [],
    targetSteamIds = [],
    cameraId = null,
    options = { isAuto: false }
  ) {
    const zone = this.cinematics.find((c) => c.id === id);
    if (!zone) return null;
    const isCombatThirdPerson = zone.trigger?.type === "combat_third_person" && Boolean(options?.isAuto);
    const isMatchPause = zone.trigger?.type === "match_pause" && Boolean(options?.isAuto);
    if (options?.isAuto) {
      if (!this.settings.enabled) return null;
      if (isMatchPause && this.settings.enablePauseCinematics === false) return null;
      if (nowMs < (this.cooldownMap.get(zone.id) || 0)) return null;
      if (
        !options?.isChainHandoff &&
        !isCombatThirdPerson &&
        !(isMatchPause && !this.lastStoppedWasPause) &&
        nowMs < (this.globalCooldownUntil || 0)
      ) {
        return null;
      }
      if (this.getZoneSuppressionState(zone.id, nowMs).blocked) return null;
    }
    const shot = this.pickCameraShot(zone, cameraId, { antiRepeat: true });
    if (!shot || !shot.waypoints || shot.waypoints.length < 2) return null;

    const camCfg = { ...DEFAULT_CAMERA_PARAMS, ...(shot.camera || {}) };
    const effDurationSec = Math.max(0.3, camCfg.durationSec / Math.max(0.2, camCfg.speedMultiplier || 1.0));
    const durationMs = Math.round(effDurationSec * 1000);
    const chainHistory =
      Array.isArray(options?.chainHistory) && options.chainHistory.length > 0
        ? options.chainHistory
        : [zone.id];

    this.activePlayback = {
      id: zone.id,
      zoneId: zone.id,
      zoneName: zone.name,
      cameraId: shot.id,
      cameraName: shot.name,
      cameraWeight: shot.weight,
      isManual: !options?.isAuto,
      stopOnPlayerExit: Boolean(shot.stopOnPlayerExit),
      hasSeenPlayerInside: false,
      isCombatThirdPerson,
      isMatchPause,
      useWallClock: isMatchPause,
      pauseType: isMatchPause ? String(options?.pauseType || this.lastPauseType || "paused") : "",
      holdAtEndUntilStop: isCombatThirdPerson,
      combat3p: isCombatThirdPerson
        ? {
            hasSeenBothSides: false,
            ctIds: new Set(),
            tIds: new Set(),
            deathDetectedAt: 0,
            deathSide: "",
          }
        : null,
      combat3pDeathRemainingMs: 0,
      name: `${zone.name} · ${shot.name}`,
      map: zone.map,
      mode: this.settings.playbackMode,
      triggerType: zone.trigger.type,
      triggerCenter: zone.trigger.center,
      cooldownSec: Number(zone.trigger?.cooldownSec ?? 22),
      waypoints: shot.waypoints,
      camera: camCfg,
      startedAt: nowMs,
      endsAt: nowMs + durationMs,
      durationSec: effDurationSec,
      matchedPlayers,
      targetSteamIds,
      reason,
      interrupted: false,
      progress: 0,
      cameraPose: null,
      chainDepth: Number(options?.chainDepth || 0),
      chainFromZoneId: options?.chainFromZoneId || null,
      chainHistory,
    };
    if (options?.isAuto) {
      this.zoneRoundTriggerCount.set(zone.id, (this.zoneRoundTriggerCount.get(zone.id) || 0) + 1);
      if (Array.isArray(targetSteamIds) && targetSteamIds.length > 0) {
        this.zoneLockedPlayers.set(zone.id, new Set(targetSteamIds.map(String)));
      }
      this.applySuppressionRulesForZone(zone, nowMs, nowMs + durationMs);
    }
    this.pushLog({
      at: new Date(nowMs).toLocaleTimeString("zh-CN", { hour12: false }),
      id: zone.id,
      name: `${zone.name} · ${shot.name}`,
      event: "TRIGGERED",
      reason,
    });
    return this.activePlayback;
  }

  // 自动运镜结束后从实际停止时刻计算点位冷却。连续衔接保留队列，并免于启动全局冷却。
  stopPlayback(
    reason = "手动切回 POV",
    interrupted = false,
    nowMs = Date.now(),
    options = { isChainHandoff: false }
  ) {
    if (!this.activePlayback) return null;
    const prev = this.activePlayback;
    const zoneId = prev.zoneId || prev.id;
    const zone = this.cinematics.find((c) => c.id === zoneId);
    const cdSec = Math.max(0, Number(zone?.trigger?.cooldownSec ?? prev.cooldownSec ?? 22));
    if (!prev.isManual) {
      if (cdSec > 0) {
        this.cooldownMap.set(zoneId, nowMs + cdSec * 1000);
      }
      this.refreshSuppressionRulesOnStop(zoneId, nowMs);
      if (!options?.isChainHandoff) {
        const globalCdSec = Math.max(0, Number(this.settings.globalCooldownSec ?? 5));
        if (globalCdSec > 0) {
          this.globalCooldownUntil = Math.max(this.globalCooldownUntil || 0, nowMs + globalCdSec * 1000);
        }
        this.dynamicQueue = [];
      }
    } else if (!options?.isChainHandoff) {
      this.dynamicQueue = [];
    }
    this.lastStoppedWasPause = Boolean(prev.isMatchPause);
    this.activePlayback = null;
    this.hlaeLiveCameraView = null;
    this.pushLog({
      at: new Date(nowMs).toLocaleTimeString("zh-CN", { hour12: false }),
      id: prev.id,
      name: prev.name,
      event: options?.eventTag || (interrupted ? "COMBAT_INTERRUPT" : "COMPLETED"),
      reason,
    });
    return { ...prev, interrupted, stopReason: reason };
  }

  // 源点位触发时为各降概率目标抽签，抑制生效期间沿用结果，避免每帧重新抽签。
  applySuppressionRulesForZone(zone, nowMs, baseEndMs) {
    if (!zone || !Array.isArray(zone.suppressionRules) || zone.suppressionRules.length === 0) return;
    for (const rule of zone.suppressionRules) {
      if (!rule || rule.enabled === false || !Array.isArray(rule.targetZoneIds)) continue;
      for (const rawId of rule.targetZoneIds) {
        const targetId = String(rawId || "").trim();
        if (!targetId || targetId === zone.id) continue;
        const durSec = Math.max(0, Number(rule.durationSec ?? 0));
        const untilMs = durSec > 0 ? baseEndMs + durSec * 1000 : Infinity;
        const probMult = clamp(Number(rule.probMultiplier ?? 0.3), 0.05, 0.95);
        const passedRoll = rule.mode === "block" ? false : Math.random() < probMult;
        const prevList = (this.zoneSuppressions.get(targetId) || []).filter(
          (e) =>
            (e.untilMs === Infinity || nowMs < e.untilMs) &&
            !(e.sourceZoneId === zone.id && e.ruleId === rule.id)
        );
        prevList.push({
          ruleId: rule.id,
          sourceZoneId: zone.id,
          sourceZoneName: zone.name || zone.id,
          mode: rule.mode === "reduce_prob" ? "reduce_prob" : "block",
          durationSec: durSec,
          probMultiplier: probMult,
          untilMs,
          passedRoll,
        });
        this.zoneSuppressions.set(targetId, prevList);
      }
    }
  }

  refreshSuppressionRulesOnStop(zoneId, nowMs) {
    if (!zoneId) return;
    for (const [targetId, arr] of this.zoneSuppressions.entries()) {
      let changed = false;
      const next = [];
      for (const entry of arr) {
        if (entry.untilMs !== Infinity && nowMs >= entry.untilMs) {
          changed = true;
          continue;
        }
        if (entry.sourceZoneId === zoneId && entry.durationSec > 0) {
          next.push({ ...entry, untilMs: nowMs + entry.durationSec * 1000 });
          changed = true;
        } else {
          next.push(entry);
        }
      }
      if (next.length === 0) {
        this.zoneSuppressions.delete(targetId);
      } else if (changed) {
        this.zoneSuppressions.set(targetId, next);
      }
    }
  }

  getZoneSuppressionState(zoneId, nowMs = Date.now()) {
    const raw = this.zoneSuppressions.get(zoneId);
    if (!raw || raw.length === 0) {
      return {
        blocked: false,
        blockedByProbRoll: false,
        probFactor: 1,
        remainingSec: 0,
        sourceNames: [],
        mode: null,
      };
    }
    const active = raw.filter((e) => e.untilMs === Infinity || nowMs < e.untilMs);
    if (active.length === 0) {
      this.zoneSuppressions.delete(zoneId);
      return {
        blocked: false,
        blockedByProbRoll: false,
        probFactor: 1,
        remainingSec: 0,
        sourceNames: [],
        mode: null,
      };
    }
    if (active.length !== raw.length) {
      this.zoneSuppressions.set(zoneId, active);
    }
    const hasHardBlock = active.some((e) => e.mode === "block");
    const probFactor = hasHardBlock
      ? 0
      : Number(
          clamp(
            active.reduce((acc, e) => acc * Number(e.probMultiplier ?? 0.3), 1),
            0.01,
            0.99
          ).toFixed(3)
        );
    const failedProbRoll = active.some((e) => e.mode === "reduce_prob" && !e.passedRoll);
    const isInfinite = active.some((e) => e.untilMs === Infinity);
    const maxUntil = isInfinite ? Infinity : Math.max(...active.map((e) => e.untilMs));
    const remainingSec = isInfinite ? -1 : Number(Math.max(0, (maxUntil - nowMs) / 1000).toFixed(1));
    const sourceNames = Array.from(new Set(active.map((e) => e.sourceZoneName)));
    return {
      blocked: hasHardBlock || failedProbRoll,
      blockedByProbRoll: !hasHardBlock && failedProbRoll,
      probFactor,
      remainingSec,
      sourceNames,
      mode: hasHardBlock ? "block" : "reduce_prob",
    };
  }

  canCandidateTrigger(zone, nowMs, options = {}) {
    if (!zone) return false;
    if (!options?.allowDisabled && !zone.enabled) return false;
    if (nowMs < (this.cooldownMap.get(zone.id) || 0)) return false;
    if (this.getZoneSuppressionState(zone.id, nowMs).blocked) return false;
    const maxPerRound = Number(zone.trigger?.maxTriggersPerRound ?? 1);
    const triggersThisRound = this.zoneRoundTriggerCount.get(zone.id) || 0;
    if (maxPerRound > 0 && triggersThisRound >= maxPerRound) return false;
    return (zone.cameras || []).some(
      (c) => c.enabled !== false && Array.isArray(c.waypoints) && c.waypoints.length >= 2
    );
  }

  pickNextPauseCandidate(mapName, pauseType, nowMs = Date.now(), excludeZoneId = null) {
    const pool = [];
    for (const zone of this.cinematics) {
      if (zone.map !== mapName || zone.trigger?.type !== "match_pause") continue;
      if (excludeZoneId && zone.id === excludeZoneId) continue;
      if (!this.canCandidateTrigger(zone, nowMs, { allowDisabled: false })) continue;
      const supp = this.getZoneSuppressionState(zone.id, nowMs);
      const baseWeight = Math.max(1, Number(zone.weight ?? 50));
      const selectionWeight =
        baseWeight * (0.5 + 0.15 * Number(zone.priority || 5)) * supp.probFactor;
      if (selectionWeight <= 0.001) continue;
      pool.push({ zone, baseWeight, selectionWeight });
    }
    if (pool.length === 0) return null;
    const chosen = pickWeighted(pool, (item) => item.selectionWeight);
    if (!chosen) return null;
    const pauseLabel = formatPauseTypeLabel(pauseType);
    return {
      source: "pause_auto",
      ruleId: "",
      ruleName: "暂停自动衔接",
      zoneId: chosen.zone.id,
      zoneName: chosen.zone.name,
      cameraId: "",
      handoffMode: "on_complete",
      priority: Number(chosen.zone.priority || 8),
      effectiveWeight: chosen.baseWeight,
      selectionWeight: Number(chosen.selectionWeight.toFixed(2)),
      matchedNames: [],
      targetSteamIds: [],
      reason: `检测到${pauseLabel}，衔接暂停运镜「${chosen.zone.name}」`,
      queuedAt: nowMs,
    };
  }

  // 暂停镜头在队列中最多占一项，仍可播放时复用已有候选，避免每帧重新选镜头。
  ensurePauseQueued(mapName, pauseType, nowMs = Date.now()) {
    const activeZoneId = this.activePlayback ? this.activePlayback.zoneId || this.activePlayback.id : null;
    const activeZone = activeZoneId ? this.cinematics.find((z) => z.id === activeZoneId) : null;
    const excludeId =
      activeZone && activeZone.trigger?.type === "match_pause" && Number(activeZone.trigger?.cooldownSec ?? 18) > 0
        ? activeZoneId
        : null;
    const existing = this.dynamicQueue.find((q) => q.source === "pause_auto");
    if (existing && existing.zoneId !== excludeId) {
      const targetZone = this.cinematics.find((z) => z.id === existing.zoneId);
      if (targetZone && targetZone.map === mapName && this.canCandidateTrigger(targetZone, nowMs)) {
        return existing;
      }
    }
    const nextItem = this.pickNextPauseCandidate(mapName, pauseType, nowMs, excludeId);
    const nonPause = this.dynamicQueue.filter((q) => q.source !== "pause_auto");
    this.dynamicQueue = nextItem ? [nextItem, ...nonPause].slice(0, 3) : nonPause;
    return nextItem;
  }

  // 交接前重新检查候选，排队期间点位可能失效。切换成功时沿用上一段的镜头链记录。
  handoffToCandidate(candidate, players, nowMs = Date.now()) {
    const targetZone = this.cinematics.find((z) => z.id === candidate.zoneId);
    if (
      !this.settings.enabled ||
      (candidate.source === "pause_auto" && this.settings.enablePauseCinematics === false) ||
      !this.canCandidateTrigger(targetZone, nowMs, { allowDisabled: candidate.source === "chain_rule" })
    ) {
      return null;
    }
    const prev = this.activePlayback;
    const prevId = prev?.zoneId || prev?.id || null;
    const prevDepth = Number(prev?.chainDepth || 0);
    const prevHistory = Array.isArray(prev?.chainHistory)
      ? prev.chainHistory
      : prevId
        ? [prevId]
        : [];
    const nextDepth = prevDepth + 1;
    const nextHistory = [...prevHistory, targetZone.id];

    this.dynamicQueue = this.dynamicQueue.filter((q) => q.zoneId !== targetZone.id);
    const fromPlayback = prev
      ? this.stopPlayback(`连续运镜衔接 → ${targetZone.name}`, false, nowMs, { isChainHandoff: true })
      : null;

    const started = this.triggerManual(
      targetZone.id,
      `[连续第${nextDepth}环] ${candidate.reason || targetZone.name}`,
      nowMs,
      candidate.matchedNames || [],
      candidate.targetSteamIds || [],
      candidate.cameraId || null,
      {
        isAuto: true,
        isChainHandoff: true,
        chainDepth: nextDepth,
        chainFromZoneId: prevId,
        chainHistory: nextHistory,
        pauseType: this.lastPauseType,
      }
    );
    if (!started) {
      const globalCdSec = Math.max(0, Number(this.settings.globalCooldownSec ?? 5));
      if (globalCdSec > 0) {
        this.globalCooldownUntil = Math.max(this.globalCooldownUntil || 0, nowMs + globalCdSec * 1000);
      }
      this.dynamicQueue = [];
      return null;
    }
    if (Array.isArray(players) && players.length > 0) {
      this.evaluateActiveCameraPose(players, nowMs);
    }
    return { type: "chain_start", fromPlayback, playback: started };
  }

  // 镜头完成时先尝试接上暂停镜头，普通连续运镜还需满足交火安全和链深限制。
  handoffOrComplete(players, combatSafe, nowMs = Date.now(), finishReason = "预设轨迹飞行完毕") {
    if (!this.activePlayback) return null;
    if (this.settings.enabled && this.settings.enablePauseCinematics !== false && this.lastFramePaused) {
      const prevId = this.activePlayback.zoneId || this.activePlayback.id;
      const prevZone = this.cinematics.find((z) => z.id === prevId);
      const excludeId =
        prevZone && prevZone.trigger?.type === "match_pause" && Number(prevZone.trigger?.cooldownSec ?? 18) > 0
          ? prevId
          : null;
      const queuedPause = this.dynamicQueue.find((q) => q.source === "pause_auto" && q.zoneId !== excludeId);
      if (queuedPause) {
        const chainEv = this.handoffToCandidate(queuedPause, players, nowMs);
        if (chainEv) {
          return chainEv;
        }
      }
      const drawnPause = this.pickNextPauseCandidate(this.lastMapName, this.lastPauseType, nowMs, excludeId);
      if (drawnPause) {
        const chainEv = this.handoffToCandidate(drawnPause, players, nowMs);
        if (chainEv) {
          return chainEv;
        }
      }
    }
    if (this.settings.enabled && this.settings.dynamicChainEnabled !== false && combatSafe) {
      const maxDepth = Number(this.settings.maxChainDepth ?? 0);
      const curDepth = Number(this.activePlayback.chainDepth || 0);
      if (maxDepth === 0 || curDepth < maxDepth) {
        while (this.dynamicQueue.length > 0) {
          const nextItem = this.dynamicQueue.shift();
          const chainEv = this.handoffToCandidate(nextItem, players, nowMs);
          if (chainEv) {
            return chainEv;
          }
        }
      }
    }
    this.dynamicQueue = [];
    const finished = this.stopPlayback(finishReason, false, nowMs, { isChainHandoff: false });
    return { type: "complete", playback: finished };
  }

  // 完成回执携带镜头 ID 时须与当前镜头匹配。交火第三视角由持续评估决定何时退出。
  handleHlaeFinished(data, nowMs = Date.now()) {
    if (!this.activePlayback) return null;
    const activeId = this.activePlayback.id;
    if (data?.clipId && data.clipId !== activeId) return null;
    if (this.activePlayback.isManual && !this.settings.enabled) {
      const stopped = this.stopPlayback(
        data?.aborted ? "手动试飞已停止" : "手动试飞完成",
        Boolean(data?.aborted),
        nowMs,
        { isChainHandoff: false }
      );
      return { type: data?.aborted ? "interrupt" : "complete", playback: stopped };
    }
    if (data?.aborted) {
      this.dynamicQueue = [];
      const stopped = this.stopPlayback("HLAE 运镜已中止", true, nowMs, { isChainHandoff: false });
      return { type: "interrupt", playback: stopped };
    }
    if (this.activePlayback.isCombatThirdPerson) {
      return null;
    }
    return this.handoffOrComplete(this.lastPlayers, this.lastCombatSafe, nowMs, "HLAE 运镜完成");
  }

  evaluateDynamicChain(
    frame,
    predictedPositions,
    eligibleTriggers,
    eligibleByZoneId,
    elapsedSec,
    roundPhase,
    combatSafe,
    nowMs
  ) {
    if (!this.activePlayback) return null;
    if (!this.settings.enabled || this.settings.dynamicChainEnabled === false || !combatSafe) {
      if (!combatSafe) this.dynamicQueue = [];
      return null;
    }
    const maxDepth = Number(this.settings.maxChainDepth ?? 0);
    const curDepth = Number(this.activePlayback.chainDepth || 0);
    if (maxDepth > 0 && curDepth >= maxDepth) return null;

    const activeZoneId = this.activePlayback.zoneId || this.activePlayback.id;
    const activeZone = this.cinematics.find((z) => z.id === activeZoneId);
    const mapName = frame.map || "de_dust2";
    const progress = Number(this.activePlayback.progress || 0);

    const candidates = [];
    const explicitTargetIds = new Set();

    // Tier 1: Explicit nested chainRules configured on active zone (allow chain-only target zones even if standalone enabled=false)
    for (const rule of activeZone?.chainRules || []) {
      if (!rule.enabled || !rule.targetZoneId || rule.targetZoneId === activeZoneId) continue;
      explicitTargetIds.add(rule.targetZoneId);
      if (progress < Number(rule.minProgress ?? 0)) continue;

      const targetZone = this.cinematics.find((z) => z.id === rule.targetZoneId);
      if (
        !targetZone ||
        targetZone.map !== mapName ||
        !this.canCandidateTrigger(targetZone, nowMs, { allowDisabled: true })
      ) {
        continue;
      }

      const { timeFactor } = computeRoundTimeDecay(
        elapsedSec,
        targetZone.trigger?.roundTimeMinSec,
        targetZone.trigger?.roundTimeMaxSec,
        targetZone.trigger?.timeDecayHalfLifeSec,
        targetZone.trigger?.minTimeWeightFactor
      );
      const effWeight = Math.max(1, Number(rule.weight || targetZone.weight || 70) * timeFactor);

      if (rule.conditionMode === "target_trigger") {
        let hit = eligibleByZoneId.get(rule.targetZoneId);
        const isTargetEmptyType = targetZone.trigger?.type === "zone_empty";
        if (!hit && !targetZone.enabled && targetZone.trigger) {
          const fallbackRes = evaluateMovementMatch(targetZone.trigger, predictedPositions, frame, roundPhase);
          if (fallbackRes.conditionMet) {
            const lockedSet = this.zoneLockedPlayers.get(targetZone.id);
            const requireReentry =
              targetZone.trigger?.requireReentry !== false &&
              targetZone.trigger?.type !== "round_freeze_start" &&
              !isTargetEmptyType;
            const fresh =
              requireReentry && lockedSet && lockedSet.size > 0
                ? fallbackRes.matched.filter((m) => !lockedSet.has(m.steamid))
                : fallbackRes.matched;
            if (isTargetEmptyType || fresh.length > 0) {
              hit = { matched: fallbackRes.matched };
            }
          }
        }
        if (!hit) continue;
        const emptyBoost = isTargetEmptyType ? EMPTY_ZONE_WEIGHT_BOOST : 1.0;
        const emptyTeamTag = targetZone.trigger?.team === "ANY" ? "全场" : `${targetZone.trigger?.team || "ANY"}方`;
        const suppProb = this.getZoneSuppressionState(targetZone.id, nowMs).probFactor;
        candidates.push({
          source: "chain_rule",
          ruleId: rule.id,
          ruleName: rule.name,
          zoneId: targetZone.id,
          zoneName: targetZone.name,
          cameraId: rule.targetCameraId || "",
          handoffMode: rule.handoffMode === "immediate" ? "immediate" : "on_complete",
          priority: Number(rule.priority ?? 7),
          effectiveWeight: Number(effWeight.toFixed(2)),
          selectionWeight: effWeight * (1 + Number(rule.priority ?? 7) * 0.25) * emptyBoost * suppProb,
          matchedNames: hit.matched.map((m) => m.name),
          targetSteamIds: hit.matched.map((m) => m.steamid),
          reason: isTargetEmptyType
            ? `检测到指定区域无人 (${emptyTeamTag} 0 人 · 高概率空镜 ×${EMPTY_ZONE_WEIGHT_BOOST}) → ${targetZone.name}`
            : `命中规则「${rule.name}」→ ${targetZone.name}`,
          queuedAt: nowMs,
        });
      } else {
        const isEmptyRule = rule.conditionMode === "zone_empty";
        const customSpec = {
          type: isEmptyRule ? "zone_empty" : "zone_entry",
          team: rule.team || targetZone.trigger?.team || "ANY",
          minPlayers: isEmptyRule ? 0 : rule.minPlayers || targetZone.trigger?.minPlayers || 1,
          center:
            Array.isArray(rule.center) && rule.center.length >= 2
              ? rule.center
              : targetZone.trigger?.center || [0, 0, 20],
          radius: rule.radius || targetZone.trigger?.radius || 440,
          movementMode: isEmptyRule || rule.conditionMode === "zone_entry" ? "any" : rule.conditionMode,
          headingDeg: rule.headingDeg ?? 0,
          headingTolerance: rule.headingTolerance ?? 75,
          minSpeed: rule.minSpeed ?? 60,
          maxHoldSpeed: rule.maxHoldSpeed ?? 45,
          checkAimYawOnHold: Boolean(rule.checkAimYawOnHold),
          movementPath:
            Array.isArray(rule.movementPath) && rule.movementPath.length >= 2
              ? rule.movementPath
              : targetZone.trigger?.movementPath || [],
          pathCorridorRadius: rule.pathCorridorRadius ?? 260,
        };
        const res = evaluateMovementMatch(customSpec, predictedPositions, frame, roundPhase);
        if (!res.conditionMet) continue;
        const lockedSet = this.zoneLockedPlayers.get(targetZone.id);
        const requireReentry =
          targetZone.trigger?.requireReentry !== false &&
          targetZone.trigger?.type !== "round_freeze_start" &&
          !isEmptyRule &&
          targetZone.trigger?.type !== "zone_empty";
        if (requireReentry && lockedSet && lockedSet.size > 0) {
          const fresh = res.matched.filter((m) => !lockedSet.has(m.steamid));
          if (fresh.length === 0) continue;
        }
        const emptyBoost = isEmptyRule ? EMPTY_ZONE_WEIGHT_BOOST : 1.0;
        const emptyTeamTag = customSpec.team === "ANY" ? "全场" : `${customSpec.team}方`;
        const suppProb = this.getZoneSuppressionState(targetZone.id, nowMs).probFactor;
        candidates.push({
          source: "chain_rule",
          ruleId: rule.id,
          ruleName: rule.name,
          zoneId: targetZone.id,
          zoneName: targetZone.name,
          cameraId: rule.targetCameraId || "",
          handoffMode: rule.handoffMode === "immediate" ? "immediate" : "on_complete",
          priority: Number(rule.priority ?? 7),
          effectiveWeight: Number(effWeight.toFixed(2)),
          selectionWeight: effWeight * (1 + Number(rule.priority ?? 7) * 0.25) * emptyBoost * suppProb,
          matchedNames: res.matched.map((m) => m.name),
          targetSteamIds: res.matched.map((m) => m.steamid),
          reason: isEmptyRule
            ? `检测到指定区域无人 (${emptyTeamTag} 0 人 · 高概率 ×${EMPTY_ZONE_WEIGHT_BOOST}) → ${targetZone.name}`
            : `检测到${res.matched.length}名选手符合衔接轨迹「${rule.name}」→ ${targetZone.name}`,
          queuedAt: nowMs,
        });
      }
    }

    // Tier 2: Auto-dynamic queue from other eligible map zones during live play
    const minProg = Number(this.settings.minChainProgress ?? 0.15);
    if (
      this.settings.autoQueueAnyMatchingZone !== false &&
      roundPhase !== "freezetime" &&
      progress >= minProg
    ) {
      const defHandoff = this.settings.defaultChainHandoff === "immediate" ? "immediate" : "on_complete";
      for (const hit of eligibleTriggers) {
        if (hit.zone.id === activeZoneId) continue;
        if (explicitTargetIds.has(hit.zone.id)) continue;
        if (hit.zone.trigger?.type === "round_freeze_start") continue;
        candidates.push({
          source: "auto_zone",
          ruleId: "",
          ruleName: "动态同图轨迹匹配",
          zoneId: hit.zone.id,
          zoneName: hit.zone.name,
          cameraId: "",
          handoffMode: defHandoff,
          priority: Number(hit.zone.priority || 5),
          effectiveWeight: hit.effectiveWeight,
          selectionWeight: hit.selectionWeight,
          matchedNames: hit.matched.map((m) => m.name),
          targetSteamIds: hit.matched.map((m) => m.steamid),
          reason: hit.reason,
          queuedAt: nowMs,
        });
      }
    }

    if (candidates.length === 0) return null;

    // Immediate switch check first (highest priority tier wins)
    const immPool = candidates.filter((c) => c.handoffMode === "immediate");
    if (immPool.length > 0) {
      const hasRuleImm = immPool.some((c) => c.source === "chain_rule");
      const tierPool = hasRuleImm ? immPool.filter((c) => c.source === "chain_rule") : immPool;
      const topPri = Math.max(...tierPool.map((c) => c.priority));
      const topPool = tierPool.filter((c) => c.priority === topPri);
      const chosenImm = pickWeighted(topPool, (c) => c.selectionWeight);
      if (chosenImm) {
        return this.handoffToCandidate(chosenImm, this.lastPlayers, nowMs);
      }
    }

    // Otherwise enqueue/update on_complete dynamic queue (deduplicated, sorted by tier/priority/weight)
    const qPool = candidates.filter((c) => c.handoffMode !== "immediate");
    for (const item of qPool) {
      const existingIdx = this.dynamicQueue.findIndex((q) => q.zoneId === item.zoneId);
      if (existingIdx >= 0) {
        this.dynamicQueue[existingIdx] = item;
      } else {
        this.dynamicQueue.push(item);
        this.pushLog({
          at: new Date(nowMs).toLocaleTimeString("zh-CN", { hour12: false }),
          id: item.zoneId,
          name: item.zoneName,
          event: "QUEUED_CHAIN",
          reason: `动态队列预排后续运镜: ${item.reason}`,
        });
      }
    }
    this.dynamicQueue.sort((a, b) => {
      if (a.source !== b.source) return a.source === "chain_rule" ? -1 : 1;
      if (b.priority !== a.priority) return b.priority - a.priority;
      return b.effectiveWeight - a.effectiveWeight;
    });
    this.dynamicQueue = this.dynamicQueue.slice(0, 3);
    return null;
  }

  resetRuntime() {
    this.activePlayback = null;
    this.dynamicQueue = [];
    this.hlaeLiveCameraView = null;
    this.cooldownMap.clear();
    this.globalCooldownUntil = 0;
    this.zoneLockedPlayers.clear();
    this.zoneRoundTriggerCount.clear();
    this.zoneSuppressions.clear();
    this.lastElapsedSec = 0;
    this.lastCameraByZone.clear();
    this.lastCombatAt = 0;
    this.rawProbHistory = [];
    this.rawSpikeStreak = 0;
    this.awaitingRoundStartSpawn = false;
    this.spawnPlayedThisRound = false;
    this.lastRoundKey = null;
    this.lastRoundPhase = null;
    this.lastFramePaused = false;
    this.lastPauseType = "";
    this.lastMapName = "de_dust2";
    this.lastStoppedWasPause = false;
    this.bombPlantedCooldown = false;
  }

  pushLog(entry) {
    this.triggerLogs.unshift(entry);
    this.triggerLogs = this.triggerLogs.slice(0, 24);
  }

  // 实时 HLAE 回传优先作为显示位姿，缺少回传时按航点插值预览，偏航按最短角差过渡。
  evaluateActiveCameraPose(players, nowMs) {
    if (!this.activePlayback) return null;
    const pb = this.activePlayback;
    const rawWps = pb.waypoints;
    if (!rawWps || rawWps.length < 1) return null;
    const cam = pb.camera || DEFAULT_CAMERA_PARAMS;
    const wps = cam.reverse ? [...rawWps].reverse() : rawWps;
    const progress = clamp((nowMs - pb.startedAt) / Math.max(250, pb.endsAt - pb.startedAt), 0, 1);
    pb.progress = Number(progress.toFixed(3));

    if (this.hlaeLiveCameraView) {
      pb.cameraPose = this.hlaeLiveCameraView;
      return pb.cameraPose;
    }

    const eased = applyEase(progress, cam.easeMode);
    let x, y, z, rY, rX, fov;
    if (wps.length === 1) {
      ({ x, y, z, rY, rX, fov } = wps[0]);
    } else {
      const scaled = eased * (wps.length - 1);
      const seg = Math.min(wps.length - 2, Math.floor(scaled));
      const lt = scaled - seg;
      const p0 = wps[Math.max(0, seg - 1)];
      const p1 = wps[seg];
      const p2 = wps[seg + 1];
      const p3 = wps[Math.min(wps.length - 1, seg + 2)];
      x = catmullRom(p0.x, p1.x, p2.x, p3.x, lt);
      y = catmullRom(p0.y, p1.y, p2.y, p3.y, lt);
      z = catmullRom(p0.z, p1.z, p2.z, p3.z, lt) + Number(cam.zOffset || 0);
      fov = clamp(
        catmullRom(p0.fov ?? 90, p1.fov ?? 90, p2.fov ?? 90, p3.fov ?? 90, lt) + Number(cam.fovOffset || 0),
        25,
        135
      );
      rY = p1.rY + wrapDeg(p2.rY - p1.rY) * lt;
      rX = p1.rX + (p2.rX - p1.rX) * lt;
    }

    if (cam.lookAtMode && cam.lookAtMode !== "path" && players.length > 0) {
      const pool = pb.targetSteamIds?.length
        ? players.filter((pl) => pb.targetSteamIds.includes(pl.steamid))
        : players;
      const targetPool = pool.length ? pool : players;
      const cx = targetPool.reduce((s, pl) => s + pl.x, 0) / targetPool.length;
      const cy = targetPool.reduce((s, pl) => s + pl.y, 0) / targetPool.length;
      const lookYaw = (Math.atan2(cy - y, cx - x) * 180) / Math.PI;
      const w = cam.lookAtMode === "blend" ? clamp(cam.lookAtWeight ?? 0.55, 0, 1) : 1.0;
      rY = rY + wrapDeg(lookYaw - rY) * w;
    }

    pb.cameraPose = {
      x: Math.round(x),
      y: Math.round(y),
      z: Math.round(z),
      rX: Number(rX.toFixed(1)),
      rY: Number(rY.toFixed(1)),
      fov: Math.round(fov),
    };
    return pb.cameraPose;
  }

  evaluate(frame, killEval, nowMs = Date.now()) {
    const maxKillProb = killEval?.maxKillProb ?? 0;
    const maxRawProb = killEval?.maxRawProb ?? maxKillProb;
    const mapName = frame.map || "de_dust2";
    const elapsedSec = Math.max(0, Number(frame.elapsedSec ?? 0));
    const roundPhase =
      frame.roundPhase || (frame.isFreezePeriod ? "freezetime" : frame.isRoundOver ? "over" : "live");
    const isPaused = Boolean(frame.isPaused);
    const pauseType = isPaused ? String(frame.pauseType || "paused") : "";
    const pauseEnabled = this.settings.enablePauseCinematics !== false;
    this.lastFramePaused = isPaused;
    this.lastPauseType = pauseType;
    this.lastMapName = mapName;
    if (!isPaused || !pauseEnabled) {
      this.dynamicQueue = this.dynamicQueue.filter((q) => q.source !== "pause_auto");
    }
    const players = (frame.players || []).filter((p) => p.alive !== false && Number(p.health) > 0);
    const lookahead = this.settings.defaultLookaheadSec;

    // Round lifecycle tracking: reset per-round locks only on genuine round transitions (never clear cooldowns)
    const roundKey = frame.roundEpoch !== undefined ? `${mapName}:e${frame.roundEpoch}` : `${mapName}:${frame.round ?? 0}`;
    if (roundPhase === "over") {
      this.awaitingRoundStartSpawn = true;
      this.spawnPlayedThisRound = false;
    }
    const isNewRoundKey = this.lastRoundKey !== null && roundKey !== this.lastRoundKey;
    const isCleanOverToFreeze = this.lastRoundPhase === "over" && roundPhase === "freezetime";
    if (this.lastRoundKey === null) {
      this.lastRoundKey = roundKey;
    } else if (isNewRoundKey || isCleanOverToFreeze) {
      this.lastRoundKey = roundKey;
      this.spawnPlayedThisRound = false;
      this.dynamicQueue = [];
      this.zoneRoundTriggerCount.clear();
      this.zoneLockedPlayers.clear();
      this.zoneSuppressions.clear();
      if (roundPhase === "freezetime") {
        this.lastCombatAt = 0;
        this.rawProbHistory = [];
        this.rawSpikeStreak = 0;
      }
    }
    this.lastElapsedSec = elapsedSec;
    if (roundPhase === "live" && elapsedSec > 2) {
      this.awaitingRoundStartSpawn = false;
    }
    this.lastRoundPhase = roundPhase;

    const predictedPositions = players.map((p) => {
      const tau = lookahead;
      const px = Number(p.x || 0) + Number(p.vx || 0) * tau;
      const py = Number(p.y || 0) + Number(p.vy || 0) * tau;
      const pz = Number(p.z || 0) + Number(p.vz || 0) * tau;
      const speed = Math.hypot(Number(p.vx || 0), Number(p.vy || 0));
      const headingDeg =
        speed > 25 ? (Math.atan2(Number(p.vy || 0), Number(p.vx || 0)) * 180) / Math.PI : Number(p.yaw || 0);
      return {
        steamid: String(p.steamid),
        name: p.name,
        team: p.team === "CT" || p.team === 3 ? "CT" : "T",
        curX: Number(p.x || 0),
        curY: Number(p.y || 0),
        curZ: Number(p.z || 0),
        predX: px,
        predY: py,
        predZ: pz,
        yaw: Number(p.yaw || 0),
        speed: Math.round(speed),
        headingDeg: Math.round(headingDeg),
      };
    });

    const imminentDist = Number(this.settings.imminentEnemyDist ?? 950);
    const predDistThresh = imminentDist * 0.88;
    const tauImm = Number(this.settings.imminentLookaheadSec ?? 2.5);
    let imminentContact = false;
    let minEnemyDist = null;
    if (roundPhase !== "freezetime") {
      const cts = players.filter((p) => p.team === "CT" || p.team === 3);
      const ts = players.filter((p) => !(p.team === "CT" || p.team === 3));
      let minD = Infinity;
      for (const ct of cts) {
        for (const t of ts) {
          const dx = Number(t.x || 0) - Number(ct.x || 0);
          const dy = Number(t.y || 0) - Number(ct.y || 0);
          const dz = Number(t.z || 0) - Number(ct.z || 0);
          const curDist = Math.hypot(dx, dy, dz);
          if (curDist < minD) minD = curDist;
          const fdx =
            Number(t.x || 0) + Number(t.vx || 0) * tauImm - (Number(ct.x || 0) + Number(ct.vx || 0) * tauImm);
          const fdy =
            Number(t.y || 0) + Number(t.vy || 0) * tauImm - (Number(ct.y || 0) + Number(ct.vy || 0) * tauImm);
          const fdz =
            Number(t.z || 0) + Number(t.vz || 0) * tauImm - (Number(ct.z || 0) + Number(ct.vz || 0) * tauImm);
          const futDist = Math.hypot(fdx, fdy, fdz);
          if (curDist <= imminentDist || (futDist <= predDistThresh && curDist - futDist > 120)) {
            imminentContact = true;
          }
        }
      }
      if (minD < Infinity) minEnemyDist = Math.round(minD);
    }

    // Filter out non-gunfight spikes (utility throws, knife/C4, solo/long-range wall-flick recoil)
    let combatMaxKillProb = maxKillProb;
    let combatMaxRawProb = maxRawProb;
    if (Array.isArray(killEval?.predictions) && killEval.predictions.length > 0) {
      const hasBothTeams =
        players.some((p) => p.team === "CT" || p.team === 3) &&
        players.some((p) => !(p.team === "CT" || p.team === 3));
      const plausible = killEval.predictions.filter((p) => {
        if (!p || !p.alive || !hasBothTeams || p.holdingUtility) return false;
        if (p.weapon && !isFirearmWeapon(p.weapon, p.weaponType) && (p.nearestDist ?? 9999) > 220) {
          return false;
        }
        const d = p.nearestDist ?? 9999;
        const inRange = d <= 1850 || (p.scoped && d <= 2600 && (p.aimAlign ?? 0) >= 0.7);
        if (!inRange) return false;
        return (p.aimAlign ?? 0) >= 0.25 || (p.mutualDuel ?? 0) >= 0.12 || d <= 900;
      });
      combatMaxKillProb =
        plausible.length > 0 ? Math.max(...plausible.map((p) => Number(p.killProb || 0))) : 0;
      combatMaxRawProb =
        plausible.length > 0 ? Math.max(...plausible.map((p) => Number(p.rawProb || 0))) : 0;
    }

    // Pre-combat anticipation gate (filtered combat raw prob + rising trend + converging enemy proximity)
    this.rawProbHistory.push({ at: nowMs, prob: combatMaxRawProb });
    this.rawProbHistory = this.rawProbHistory.filter((h) => nowMs - h.at <= 1200);
    const minRecentRaw =
      this.rawProbHistory.length > 0
        ? Math.min(...this.rawProbHistory.map((h) => h.prob))
        : combatMaxRawProb;
    const risingProbDanger =
      combatMaxRawProb >= 0.16 &&
      combatMaxRawProb - minRecentRaw >= Number(this.settings.probTrendBlockDelta ?? 0.08);

    const realEnemyKill = isRealEnemyKill(frame.recentKill, players);
    const realEnemyHurt = isRealEnemyHurt(frame.recentHurt, players, {
      minFirearmDmg: 8,
      minUtilityDmg: 25,
      maxUtilityDist: 1400,
      minEnemyDist,
    });
    const realCombatEvent = Boolean(realEnemyKill || realEnemyHurt);

    const rawInterruptThresh = Math.min(0.95, Number(this.settings.interruptKillThreshold) + 0.12);
    const hasRawSpike = roundPhase !== "freezetime" && combatMaxRawProb >= rawInterruptThresh;
    this.rawSpikeStreak = hasRawSpike ? this.rawSpikeStreak + 1 : 0;
    const sustainedRawSpike = Array.isArray(killEval?.predictions)
      ? this.rawSpikeStreak >= 2
      : hasRawSpike;
    const combatSpike =
      roundPhase !== "freezetime" &&
      (combatMaxKillProb >= this.settings.interruptKillThreshold || sustainedRawSpike);
    if (roundPhase !== "freezetime" && (realCombatEvent || combatSpike)) {
      this.lastCombatAt = nowMs;
    }
    const lockoutMs = Math.max(0, Number(this.settings.combatLockoutSec ?? 4.5) * 1000);
    const combatLockRemainingMs = Math.max(0, lockoutMs - (nowMs - this.lastCombatAt));
    const highProbBlock =
      combatMaxKillProb >= this.settings.safeKillThreshold ||
      combatMaxRawProb >= this.settings.safeKillThreshold;

    let blockReason = null;
    if (isPaused && pauseEnabled) {
      blockReason = null;
    } else if (roundPhase === "over" && this.settings.preferSpawnSlowmoAfterRoundEnd !== false) {
      blockReason = "ROUND_END_WAIT_SPAWN";
    } else if (roundPhase !== "freezetime") {
      if (combatLockRemainingMs > 0) blockReason = "COMBAT_LOCKOUT";
      else if (highProbBlock) blockReason = "HIGH_PROB";
      else if (risingProbDanger) blockReason = "RISING_PROB";
      else if (imminentContact) blockReason = "IMMINENT_CONTACT";
    }
    const combatLocked = blockReason !== null;
    const combatSafe = !combatLocked;
    this.lastCombatSafe = combatSafe;
    this.lastPlayers = players;

    if (!frame.bombPlanted) {
      this.bombPlantedCooldown = false;
    }

    // Condition detection per zone BEFORE lifecycle/handoff so dynamic chaining sees current frame eligibility
    const predPosMap = new Map(predictedPositions.map((pp) => [pp.steamid, pp]));
    const zoneScores = [];
    const eligibleTriggers = [];
    const eligibleByZoneId = new Map();

    for (const zone of this.cinematics) {
      if (!zone.enabled || zone.map !== mapName) continue;
      const trig = zone.trigger;
      if (!trig) continue;

      const isPlaying = Boolean(
        this.activePlayback && (this.activePlayback.zoneId || this.activePlayback.id) === zone.id
      );
      const cooldownUntil = this.cooldownMap.get(zone.id) || 0;
      const onCooldown = !isPlaying && nowMs < cooldownUntil;
      const cooldownRemainingSec = onCooldown
        ? Number(((cooldownUntil - nowMs) / 1000).toFixed(1))
        : 0;
      const tType = trig.type || "zone_entry";
      const moveMode = trig.movementMode || "any";

      // Update occupancy lock with 15% exit hysteresis (clear dead/exited players)
      const lockedSet = this.zoneLockedPlayers.get(zone.id);
      if (lockedSet && lockedSet.size > 0) {
        const hasCorridor =
          moveMode === "trajectory" && Array.isArray(trig.movementPath) && trig.movementPath.length >= 2;
        const exitRadius = (trig.radius || 440) * 1.15;
        for (const sid of [...lockedSet]) {
          const pp = predPosMap.get(sid);
          if (!pp) {
            lockedSet.delete(sid);
            continue;
          }
          const distCenter = Math.hypot(pp.curX - trig.center[0], pp.curY - trig.center[1]);
          let stillInside = hasCorridor ? false : distCenter <= exitRadius;
          if (hasCorridor) {
            const exitCorridor = Number(trig.pathCorridorRadius ?? 260) * 1.25;
            for (let i = 0; i < trig.movementPath.length - 1; i++) {
              const info = pointToSegmentInfo(
                pp.curX,
                pp.curY,
                trig.movementPath[i],
                trig.movementPath[i + 1]
              );
              if (info.dist <= exitCorridor) {
                stillInside = true;
                break;
              }
            }
          }
          if (!stillInside) {
            lockedSet.delete(sid);
          }
        }
      }

      const matchRes = evaluateMovementMatch(trig, predictedPositions, frame, roundPhase);
      const { matched, occupants, readiness, req } = matchRes;
      const conditionMet = tType === "match_pause" ? Boolean(matchRes.conditionMet && pauseEnabled) : matchRes.conditionMet;
      const effReadiness = tType === "match_pause" ? (pauseEnabled ? readiness : 0) : readiness;
      let reason = "";
      if (tType === "combat_third_person") {
        const minCT = matchRes.minCT ?? clamp(Number(trig.minCTPlayers ?? 1), 1, 5);
        const minT = matchRes.minT ?? clamp(Number(trig.minTPlayers ?? 1), 1, 5);
        const ctCount = matchRes.ctCount ?? 0;
        const tCount = matchRes.tCount ?? 0;
        reason = `检测到 CT ${ctCount}/${minCT} 与 T ${tCount}/${minT} 同时进入交火第三视角点位「${zone.name}」`;
      } else if (tType === "match_pause") {
        reason = `检测到${formatPauseTypeLabel(pauseType)}，触发暂停运镜「${zone.name}」`;
      } else if (tType === "round_freeze_start") {
        reason = `检测到开局冻结期 (${roundPhase} · ${elapsedSec}s)，播放出生点慢动作镜头「${zone.name}」`;
      } else if (tType === "zone_empty") {
        reason = `检测到指定区域无人 (${trig.team === "ANY" ? "全场" : trig.team + "方"} 0 人 · 高概率空镜 ×${EMPTY_ZONE_WEIGHT_BOOST})，触发「${zone.name}」`;
      } else if (tType === "bomb_planted") {
        reason = `检测到 C4 已安放且包点安全，触发「${zone.name}」`;
      } else if (tType === "mid_standoff") {
        reason = `检测到双方 ${matched.length} 名选手中路对峙，触发「${zone.name}」`;
      } else {
        const modeTag =
          moveMode === "stationary_hold"
            ? "原地架枪"
            : moveMode === "trajectory"
              ? "沿轨迹推进"
              : "进入点位";
        reason = `检测到 ${matched.length} 名${trig.team === "ANY" ? "" : trig.team + "方"}选手${modeTag}，触发「${zone.name}」`;
      }

      const rawTimeDecay = computeRoundTimeDecay(
        elapsedSec,
        trig.roundTimeMinSec,
        trig.roundTimeMaxSec,
        trig.timeDecayHalfLifeSec,
        trig.minTimeWeightFactor
      );
      const timeDistanceSec = tType === "match_pause" ? 0 : rawTimeDecay.timeDistanceSec;
      const timeFactor = tType === "match_pause" ? 1 : rawTimeDecay.timeFactor;
      const baseWeight = Math.max(1, Number(zone.weight ?? 50));
      const effectiveWeight = Number((baseWeight * timeFactor).toFixed(2));
      const validCameras = (zone.cameras || []).filter(
        (c) => c.enabled !== false && Array.isArray(c.waypoints) && c.waypoints.length >= 2
      );

      const triggersThisRound = this.zoneRoundTriggerCount.get(zone.id) || 0;
      const maxPerRound = Number(trig.maxTriggersPerRound ?? 1);
      const roundCapReached = maxPerRound > 0 && triggersThisRound >= maxPerRound;
      const requireReentry =
        trig.requireReentry !== false &&
        tType !== "round_freeze_start" &&
        tType !== "zone_empty" &&
        tType !== "match_pause";
      const freshMatched =
        requireReentry && lockedSet && lockedSet.size > 0
          ? matched.filter((m) => !lockedSet.has(m.steamid))
          : matched;
      const dwellLocked = Boolean(
        conditionMet && requireReentry && lockedSet && lockedSet.size > 0 && freshMatched.length === 0
      );

      const emptyBoost = tType === "zone_empty" ? EMPTY_ZONE_WEIGHT_BOOST : 1.0;
      const supp = this.getZoneSuppressionState(zone.id, nowMs);

      zoneScores.push({
        id: zone.id,
        name: zone.name,
        map: zone.map,
        team: trig.team,
        movementMode: moveMode,
        triggerType: tType,
        matchedCount: matched.length,
        occupantCount: occupants?.length ?? 0,
        ctCount: matchRes.ctCount ?? 0,
        tCount: matchRes.tCount ?? 0,
        minCTPlayers: matchRes.minCT ?? Number(trig.minCTPlayers ?? 1),
        minTPlayers: matchRes.minT ?? Number(trig.minTPlayers ?? 1),
        emptyBoost,
        required: req,
        readiness: Number(effReadiness.toFixed(2)),
        isPlaying,
        onCooldown,
        cooldownRemainingSec,
        dwellLocked,
        roundCapReached,
        suppressedBlocked: supp.blocked,
        suppressedMode: supp.mode,
        suppressedProbFactor: supp.probFactor,
        suppressedRemainingSec: supp.remainingSec,
        suppressedBy: supp.sourceNames,
        triggersThisRound,
        maxTriggersPerRound: maxPerRound,
        baseWeight,
        timeDistanceSec,
        timeFactor,
        effectiveWeight,
        roundTimeMinSec: trig.roundTimeMinSec,
        roundTimeMaxSec: trig.roundTimeMaxSec,
        cameraCount: validCameras.length,
      });

      if (
        !isPlaying &&
        !onCooldown &&
        !dwellLocked &&
        !roundCapReached &&
        !supp.blocked &&
        conditionMet &&
        effectiveWeight > 0.01 &&
        validCameras.length > 0
      ) {
        const selectionWeight =
          effectiveWeight *
          (0.5 + 0.15 * Number(zone.priority || 5)) *
          (1 + Math.max(0, matched.length - req) * 0.1) *
          emptyBoost *
          supp.probFactor;
        const entry = { zone, matched, reason, selectionWeight, timeFactor, effectiveWeight };
        eligibleTriggers.push(entry);
        eligibleByZoneId.set(zone.id, entry);
      }
    }

    // Active playback lifecycle, combat third-person hold/exit/death, stopOnPlayerExit, combat safety interrupt & chaining
    let event = null;
    if (this.activePlayback) {
      const isManualPreview = Boolean(this.activePlayback.isManual);
      if (!this.settings.enabled && !isManualPreview) {
        this.clearQueue();
        const stopped = this.stopPlayback("自动运镜开关已关闭", false, nowMs, { isChainHandoff: false });
        event = { type: "disabled_stop", playback: stopped };
      } else if (isManualPreview && !this.settings.enabled) {
        if (nowMs >= this.activePlayback.endsAt) {
          const finished = this.stopPlayback("手动试飞完成", false, nowMs, { isChainHandoff: false });
          event = { type: "complete", playback: finished };
        } else {
          this.evaluateActiveCameraPose(players, nowMs);
        }
      } else if (this.activePlayback.isCombatThirdPerson && !isManualPreview) {
        const pb3p = this.activePlayback;
        const c3 = pb3p.combat3p || (pb3p.combat3p = { hasSeenBothSides: false, ctIds: new Set(), tIds: new Set(), deathDetectedAt: 0, deathSide: "" });
        const activeZone3p = this.cinematics.find((c) => c.id === (pb3p.zoneId || pb3p.id));
        const trig3p = activeZone3p?.trigger;
        const killVictimId = frame.recentKill?.victimSteamId ? String(frame.recentKill.victimSteamId) : "";
        const aliveIds = new Set(
          players
            .map((p) => String(p.steamid))
            .filter((sid) => !killVictimId || sid !== killVictimId)
        );
        if (c3.ctIds.size === 0 && c3.tIds.size === 0 && Array.isArray(pb3p.targetSteamIds)) {
          const rawPlayers = Array.isArray(frame.players) ? frame.players : [];
          for (const rawSid of pb3p.targetSteamIds) {
            const sid = String(rawSid);
            const pl = rawPlayers.find((x) => String(x.steamid) === sid);
            if (!pl) continue;
            if (pl.team === "CT" || pl.team === 3) c3.ctIds.add(sid);
            else if (pl.team === "T" || pl.team === 2) c3.tIds.add(sid);
          }
        }
        const livePreds3p = killVictimId
          ? predictedPositions.filter((pp) => pp.steamid !== killVictimId)
          : predictedPositions;
        const curCTList = trig3p
          ? livePreds3p.filter((pp) => pp.team === "CT" && isPosInTriggerArea(pp.curX, pp.curY, trig3p))
          : [];
        const curTList = trig3p
          ? livePreds3p.filter((pp) => pp.team === "T" && isPosInTriggerArea(pp.curX, pp.curY, trig3p))
          : [];
        const predCTCount = trig3p
          ? livePreds3p.filter((pp) => pp.team === "CT" && isPosInTriggerArea(pp.predX, pp.predY, trig3p)).length
          : 0;
        const predTCount = trig3p
          ? livePreds3p.filter((pp) => pp.team === "T" && isPosInTriggerArea(pp.predX, pp.predY, trig3p)).length
          : 0;

        for (const pp of curCTList) c3.ctIds.add(pp.steamid);
        for (const pp of curTList) c3.tIds.add(pp.steamid);
        if (curCTList.length > 0 && curTList.length > 0) {
          c3.hasSeenBothSides = true;
        }

        const trackedCTDead = [...c3.ctIds].some(
          (id) => !aliveIds.has(id) || (killVictimId && killVictimId === id)
        );
        const trackedTDead = [...c3.tIds].some(
          (id) => !aliveIds.has(id) || (killVictimId && killVictimId === id)
        );

        if (c3.deathDetectedAt === 0) {
          if ((curCTList.length === 0 && trackedCTDead) || (curTList.length === 0 && trackedTDead)) {
            c3.deathDetectedAt = nowMs;
            c3.deathSide = curCTList.length === 0 && trackedCTDead ? "CT" : "T";
          } else {
            const leftWithoutDeath = c3.hasSeenBothSides
              ? curCTList.length === 0 || curTList.length === 0
              : (curCTList.length === 0 && predCTCount === 0) ||
                (curTList.length === 0 && predTCount === 0);
            if (leftWithoutDeath || roundPhase === "freezetime" || nowMs - pb3p.startedAt >= 45000) {
              this.clearQueue();
              const stopped = this.stopPlayback(
                "交火双方已离开判定点位，立刻停止第三人称运镜",
                false,
                nowMs,
                { isChainHandoff: false, eventTag: "COMBAT3P_EXIT_STOP" }
              );
              event = { type: "combat3p_stop", playback: stopped };
            }
          }
        }
        if (!event && c3.deathDetectedAt > 0) {
          const elapsedSinceDeath = nowMs - c3.deathDetectedAt;
          pb3p.combat3pDeathRemainingMs = Math.max(0, Math.round(1000 - elapsedSinceDeath));
          if (elapsedSinceDeath >= 1000) {
            this.clearQueue();
            const stopped = this.stopPlayback(
              "交火一方阵亡满 1.0s，停止第三人称交火视角并恢复第一视角",
              false,
              nowMs,
              { isChainHandoff: false, eventTag: "COMBAT3P_DEATH_DONE" }
            );
            event = { type: "combat3p_stop", playback: stopped };
          }
        }
        if (!event) {
          this.evaluateActiveCameraPose(players, nowMs);
        }
      } else if (this.activePlayback.isMatchPause && !isManualPreview) {
        if (!isPaused || !pauseEnabled) {
          this.clearQueue();
          const stopped = this.stopPlayback(
            pauseEnabled ? "比赛暂停已结束，停止暂停运镜" : "暂停时运镜开关已关闭",
            false,
            nowMs,
            { isChainHandoff: false, eventTag: "PAUSE_END_STOP" }
          );
          event = { type: "pause_end_stop", playback: stopped };
        } else if (nowMs >= this.activePlayback.endsAt) {
          event = this.handoffOrComplete(players, true, nowMs, "暂停运镜播放完毕");
        } else {
          this.evaluateActiveCameraPose(players, nowMs);
          this.ensurePauseQueued(mapName, pauseType, nowMs);
        }
      } else if (!isPaused && (combatSpike || (roundPhase !== "freezetime" && realCombatEvent))) {
        this.clearQueue();
        const cause = realEnemyKill
          ? `击杀爆发 (${frame.recentKill?.attackerName || "POV"})`
          : realEnemyHurt
            ? "实时交火命中"
            : `高危击杀率 (${Math.round(Math.max(combatMaxKillProb, combatMaxRawProb) * 100)}% · ${killEval?.observed?.name || "POV"})`;
        const stopped = this.stopPlayback(`交火打断: ${cause}`, true, nowMs, { isChainHandoff: false });
        event = { type: "interrupt", playback: stopped };
      } else {
        let exitedZoneStopped = false;
        if (!isManualPreview && !isPaused && this.activePlayback.stopOnPlayerExit && roundPhase === "live") {
          const activeZone = this.cinematics.find(
            (c) => c.id === (this.activePlayback.zoneId || this.activePlayback.id)
          );
          const trig = activeZone?.trigger;
          if (trig) {
            const teamPreds = predictedPositions.filter(
              (pp) => !trig.team || trig.team === "ANY" || pp.team === trig.team
            );
            if (trig.type === "zone_empty") {
              if (teamPreds.some((pp) => isPosInTriggerArea(pp.curX, pp.curY, trig))) {
                this.clearQueue();
                const stopped = this.stopPlayback(
                  "选手进入空区判定范围，立刻停止运镜",
                  false,
                  nowMs,
                  { isChainHandoff: false, eventTag: "ZONE_EXIT_STOP" }
                );
                event = { type: "zone_exit_stop", playback: stopped };
                exitedZoneStopped = true;
              }
            } else {
              const curInCount = teamPreds.filter((pp) =>
                isPosInTriggerArea(pp.curX, pp.curY, trig)
              ).length;
              const predInCount = teamPreds.filter((pp) =>
                isPosInTriggerArea(pp.predX, pp.predY, trig)
              ).length;
              if (curInCount > 0) {
                this.activePlayback.hasSeenPlayerInside = true;
              }
              const leftZone = this.activePlayback.hasSeenPlayerInside
                ? curInCount === 0
                : curInCount === 0 && predInCount === 0;
              if (leftZone) {
                this.clearQueue();
                const stopped = this.stopPlayback(
                  "玩家离开判定位置，立刻停止运镜",
                  false,
                  nowMs,
                  { isChainHandoff: false, eventTag: "ZONE_EXIT_STOP" }
                );
                event = { type: "zone_exit_stop", playback: stopped };
                exitedZoneStopped = true;
              }
            }
          }
        }

        if (!exitedZoneStopped) {
          if (nowMs >= this.activePlayback.endsAt) {
            if (roundPhase === "over" && !(isPaused && pauseEnabled) && this.settings.preferSpawnSlowmoAfterRoundEnd !== false) {
              this.clearQueue();
              const finished = this.stopPlayback(
                "回合结束，等待下一回合出生点慢镜",
                false,
                nowMs,
                { isChainHandoff: false }
              );
              event = { type: "complete", playback: finished };
            } else {
              event = this.handoffOrComplete(players, combatSafe, nowMs, "预设轨迹飞行完毕");
            }
          } else {
            this.evaluateActiveCameraPose(players, nowMs);
            if (isPaused && pauseEnabled) {
              this.ensurePauseQueued(mapName, pauseType, nowMs);
            } else {
              const chainEv = this.evaluateDynamicChain(
                frame,
                predictedPositions,
                eligibleTriggers,
                eligibleByZoneId,
                elapsedSec,
                roundPhase,
                combatSafe,
                nowMs
              );
              if (chainEv) {
                event = chainEv;
              }
            }
          }
        }
      }
    }

    const globalCooldownRemainingMs = Math.max(0, (this.globalCooldownUntil || 0) - nowMs);
    const onGlobalCooldown = !this.activePlayback && globalCooldownRemainingMs > 0;
    const pauseTriggers =
      isPaused && pauseEnabled
        ? eligibleTriggers.filter((t) => t.zone.trigger?.type === "match_pause")
        : [];
    const canAutoStartPause =
      this.settings.enabled &&
      !this.activePlayback &&
      !event &&
      pauseTriggers.length > 0 &&
      !(this.lastStoppedWasPause && onGlobalCooldown);
    const combat3pTriggers =
      !isPaused && roundPhase === "live"
        ? eligibleTriggers.filter((t) => t.zone.trigger?.type === "combat_third_person")
        : [];
    const canAutoStartCombat3p =
      !canAutoStartPause &&
      this.settings.enabled &&
      !this.activePlayback &&
      !event &&
      combat3pTriggers.length > 0;
    const canAutoStartNormal =
      !isPaused &&
      !canAutoStartPause &&
      this.settings.enabled &&
      !this.activePlayback &&
      !event &&
      combatSafe &&
      !onGlobalCooldown &&
      eligibleTriggers.filter((t) => t.zone.trigger?.type !== "match_pause").length > 0;

    if (canAutoStartPause || canAutoStartCombat3p || canAutoStartNormal) {
      const normalPool = eligibleTriggers.filter((t) => t.zone.trigger?.type !== "match_pause");
      const spawnTriggers =
        !canAutoStartPause &&
        !canAutoStartCombat3p &&
        roundPhase === "freezetime" &&
        this.settings.preferSpawnSlowmoAfterRoundEnd !== false &&
        !this.spawnPlayedThisRound
          ? normalPool.filter((t) => t.zone.trigger.type === "round_freeze_start")
          : [];
      const candidatePool = canAutoStartPause
        ? pauseTriggers
        : canAutoStartCombat3p
          ? combat3pTriggers
          : spawnTriggers.length > 0
            ? spawnTriggers
            : normalPool;
      const winner = pickWeighted(candidatePool, (t) => t.selectionWeight);
      if (winner) {
        const { zone, matched, reason, timeFactor, effectiveWeight } = winner;
        if (zone.trigger.type === "round_freeze_start") {
          this.spawnPlayedThisRound = true;
          this.awaitingRoundStartSpawn = false;
        }
        const started = this.triggerManual(
          zone.id,
          `${reason} [时间权重 ${Math.round(timeFactor * 100)}% · 有效权重 ${effectiveWeight}]`,
          nowMs,
          matched.map((m) => m.name),
          matched.map((m) => m.steamid),
          null,
          { isAuto: true, pauseType }
        );
        if (started) {
          this.evaluateActiveCameraPose(players, nowMs);
          event = { type: "start", playback: started };
        }
      }
    }

    // Keep zoneScores isPlaying/onCooldown/suppression synchronized immediately if playback started/chained/stopped above
    const curPlayId = this.activePlayback ? this.activePlayback.zoneId || this.activePlayback.id : null;
    for (const zs of zoneScores) {
      zs.isPlaying = curPlayId === zs.id;
      const cdUntil = this.cooldownMap.get(zs.id) || 0;
      zs.onCooldown = !zs.isPlaying && nowMs < cdUntil;
      zs.cooldownRemainingSec = zs.onCooldown ? Number(((cdUntil - nowMs) / 1000).toFixed(1)) : 0;
      const suppSync = this.getZoneSuppressionState(zs.id, nowMs);
      zs.suppressedBlocked = suppSync.blocked;
      zs.suppressedMode = suppSync.mode;
      zs.suppressedProbFactor = suppSync.probFactor;
      zs.suppressedRemainingSec = suppSync.remainingSec;
      zs.suppressedBy = suppSync.sourceNames;
    }

    // Live chain diagnostics for configured chainRules on the current map
    const chainDiagnostics = [];
    for (const srcZone of this.cinematics) {
      if (srcZone.map !== mapName || !Array.isArray(srcZone.chainRules) || srcZone.chainRules.length === 0) continue;
      const isSourcePlaying = curPlayId === srcZone.id;
      const curProgress = isSourcePlaying ? Number(this.activePlayback?.progress || 0) : 0;
      for (const rule of srcZone.chainRules) {
        const targetZone = this.cinematics.find((z) => z.id === rule.targetZoneId);
        let specToEval = null;
        if (targetZone) {
          const isEmptyRule = rule.conditionMode === "zone_empty";
          specToEval =
            rule.conditionMode === "target_trigger"
              ? targetZone.trigger
              : {
                  type: isEmptyRule ? "zone_empty" : "zone_entry",
                  team: rule.team || targetZone.trigger?.team || "ANY",
                  minPlayers: isEmptyRule ? 0 : rule.minPlayers || targetZone.trigger?.minPlayers || 1,
                  center:
                    Array.isArray(rule.center) && rule.center.length >= 2
                      ? rule.center
                      : targetZone.trigger?.center || [0, 0, 20],
                  radius: rule.radius || targetZone.trigger?.radius || 440,
                  movementMode:
                    isEmptyRule || rule.conditionMode === "zone_entry" ? "any" : rule.conditionMode,
                  headingDeg: rule.headingDeg ?? 0,
                  headingTolerance: rule.headingTolerance ?? 75,
                  minSpeed: rule.minSpeed ?? 60,
                  maxHoldSpeed: rule.maxHoldSpeed ?? 45,
                  checkAimYawOnHold: Boolean(rule.checkAimYawOnHold),
                  movementPath:
                    Array.isArray(rule.movementPath) && rule.movementPath.length >= 2
                      ? rule.movementPath
                      : targetZone.trigger?.movementPath || [],
                  pathCorridorRadius: rule.pathCorridorRadius ?? 260,
                };
        }
        const matchDiag = specToEval
          ? evaluateMovementMatch(specToEval, predictedPositions, frame, roundPhase)
          : { matched: [], occupants: [], conditionMet: false, req: Number(rule.minPlayers || 1) };
        const progressOk = !isSourcePlaying || curProgress >= Number(rule.minProgress ?? 0);
        const cdRem = targetZone
          ? Math.max(0, Number((((this.cooldownMap.get(targetZone.id) || 0) - nowMs) / 1000).toFixed(1)))
          : 0;
        const maxPerRoundT = Number(targetZone?.trigger?.maxTriggersPerRound ?? 1);
        const roundUsedT = targetZone ? this.zoneRoundTriggerCount.get(targetZone.id) || 0 : 0;
        const roundCapT = maxPerRoundT > 0 && roundUsedT >= maxPerRoundT;
        const hasValidCamT = Boolean(
          targetZone?.cameras?.some((c) => c.enabled !== false && Array.isArray(c.waypoints) && c.waypoints.length >= 2)
        );
        const suppT = targetZone ? this.getZoneSuppressionState(targetZone.id, nowMs) : null;
        let targetBlockReason = null;
        if (!targetZone) targetBlockReason = "MISSING_TARGET";
        else if (targetZone.map !== mapName) targetBlockReason = "WRONG_MAP";
        else if (cdRem > 0) targetBlockReason = `COOLDOWN_${cdRem}s`;
        else if (roundCapT) targetBlockReason = "ROUND_CAP";
        else if (suppT?.blocked) {
          targetBlockReason =
            suppT.mode === "block"
              ? suppT.remainingSec < 0
                ? "SUPPRESSED_ROUND"
                : `SUPPRESSED_${suppT.remainingSec}s`
              : "SUPPRESSED_PROB_SKIP";
        } else if (!hasValidCamT) targetBlockReason = "NO_VALID_CAM";

        chainDiagnostics.push({
          ruleId: rule.id,
          ruleName: rule.name,
          conditionMode: rule.conditionMode,
          sourceZoneId: srcZone.id,
          sourcePlaying: isSourcePlaying,
          targetZoneId: rule.targetZoneId,
          targetZoneName: targetZone?.name || rule.targetZoneId,
          targetStandaloneDisabled: Boolean(targetZone && !targetZone.enabled),
          enabled: Boolean(rule.enabled),
          handoffMode: rule.handoffMode === "immediate" ? "immediate" : "on_complete",
          minProgress: Number(rule.minProgress ?? 0),
          progressOk,
          targetReady: targetBlockReason === null,
          targetBlockReason,
          matchedCount: matchDiag.matched.length,
          occupantCount: matchDiag.occupants?.length ?? 0,
          matchedNames: matchDiag.matched.map((m) => m.name),
          required: matchDiag.req,
          conditionMet: Boolean(matchDiag.conditionMet),
          queued: this.dynamicQueue.some((q) => q.zoneId === rule.targetZoneId),
        });
      }
    }

    return {
      enabled: Boolean(this.settings.enabled),
      activePlayback: this.activePlayback,
      dynamicQueue: this.dynamicQueue,
      chainDiagnostics,
      predictedPositions,
      zoneScores,
      combatSafe,
      combatLocked,
      combatLockRemainingSec: Number((combatLockRemainingMs / 1000).toFixed(1)),
      onGlobalCooldown,
      globalCooldownRemainingSec: Number((globalCooldownRemainingMs / 1000).toFixed(1)),
      blockReason,
      minEnemyDist,
      awaitingRoundStartSpawn: this.awaitingRoundStartSpawn,
      isPaused,
      pauseType,
      pauseEndsIn: frame.pauseEndsIn ?? null,
      event,
      logs: this.triggerLogs,
    };
  }
}
