import type {
  CinematicChainRule,
  CinematicPreset,
  DirectorSnapshot,
  MovementMode,
  PredictedPos,
  TrajectoryPoint,
  TriggerType,
  ZoneScoreItem,
} from "../types";

export interface PlayerMatchDiag {
  steamid: string;
  name: string;
  team: "CT" | "T";
  matched: boolean;
  sameTeam: boolean;
  speed: number;
  headingDeg: number;
  yaw: number;
  distToZone: number;
  distToCorridor: number | null;
  angleDiff: number | null;
  reason: string;
  shortTag: string;
}

export interface DiagGatePill {
  label: string;
  ok: boolean;
  detail: string;
  tone?: "ok" | "warn" | "bad" | "info";
}

export interface ConditionDiagSummary {
  readyToTrigger: boolean;
  matchedCount: number;
  required: number;
  isEmptyZone?: boolean;
  occupantCount?: number;
  gates: DiagGatePill[];
  players: PlayerMatchDiag[];
  geometrySummary: string;
}

export interface EvalTriggerSpec {
  type: TriggerType;
  team: "CT" | "T" | "ANY";
  minPlayers: number;
  minCTPlayers?: number;
  minTPlayers?: number;
  center: [number, number, number];
  radius: number;
  movementMode: MovementMode;
  headingDeg: number;
  headingTolerance: number;
  minSpeed: number;
  maxHoldSpeed: number;
  checkAimYawOnHold: boolean;
  movementPath: TrajectoryPoint[];
  pathCorridorRadius: number;
  roundTimeMinSec?: number;
  roundTimeMaxSec?: number;
  predictLookaheadSec?: number;
}

export function wrapDeg(deg: number): number {
  return (((deg % 360) + 540) % 360) - 180;
}

export function pointToSegmentInfo(px: number, py: number, a: TrajectoryPoint, b: TrajectoryPoint) {
  const ax = Number(a?.[0] || 0);
  const ay = Number(a?.[1] || 0);
  const bx = Number(b?.[0] || 0);
  const by = Number(b?.[1] || 0);
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const segLen = Math.hypot(dx, dy);
  if (lenSq < 1e-6) {
    return { dist: Math.hypot(px - ax, py - ay), segYaw: 0, segLen: 0 };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const segYaw = (Math.atan2(dy, dx) * 180) / Math.PI;
  return { dist: Math.hypot(px - projX, py - projY), segYaw, segLen };
}

// 只诊断仍存活的选手。优先使用服务端预测，缺失时按当前速度做线性外推。
function buildPredictedLookup(snapshot: DirectorSnapshot | null, lookahead = 1.5) {
  const framePlayers = (snapshot?.frame?.players || []).filter((p) => p.alive !== false);
  const predMap = new Map<string, PredictedPos>();
  for (const pp of snapshot?.cineEval?.predictedPositions || []) {
    predMap.set(pp.steamid, pp);
  }
  return framePlayers.map((p) => {
    const pp = predMap.get(p.steamid);
    if (pp) return { raw: p, pred: pp };
    const vx = Number(p.vx || 0);
    const vy = Number(p.vy || 0);
    const speed = Math.hypot(vx, vy);
    const headingDeg =
      speed > 25 ? Math.round((Math.atan2(vy, vx) * 180) / Math.PI) : Math.round(p.yaw || 0);
    return {
      raw: p,
      pred: {
        steamid: p.steamid,
        name: p.name,
        team: p.team,
        curX: p.x,
        curY: p.y,
        curZ: p.z,
        predX: p.x + vx * lookahead,
        predY: p.y + vy * lookahead,
        predZ: p.z,
        yaw: p.yaw,
        speed: Math.round(speed),
        headingDeg,
      } as PredictedPos,
    };
  });
}

function describeGeometry(spec: EvalTriggerSpec): string {
  const mode = spec.movementMode || "any";
  if (spec.type === "round_freeze_start") {
    return `冻结期条件 · 需 ${spec.team} 方至少 ${spec.minPlayers} 名选手`;
  }
  if (spec.type === "zone_empty") {
    const teamLabel = spec.team === "ANY" ? "全场" : `${spec.team}方`;
    return `指定区域无人检测 · 半径 ${spec.radius}u · 要求 ${teamLabel} 0 人占用 · 高概率竞争权重 ×2.5`;
  }
  if (spec.type === "combat_third_person") {
    return `交火第三视角 · 半径 ${spec.radius}u · CT ≥${spec.minCTPlayers ?? 1} 且 T ≥${spec.minTPlayers ?? 1} · 锁第一人称直到阵亡(+1s)或双方离区`;
  }
  if (spec.type === "match_pause") {
    return "比赛暂停触发 (战术暂停 timeout_ct/timeout_t & 技术暂停 paused) · 等待当前运镜结束后按权重随机衔接 · 遵循抑制规则";
  }
  if (mode === "trajectory") {
    const pts = spec.movementPath || [];
    if (pts.length >= 2) {
      let totalLen = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        totalLen += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      }
      const firstYaw = Math.round(
        (Math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]) * 180) / Math.PI
      );
      return `${pts.length - 1} 段走廊 · 总长 ${Math.round(totalLen)}u · 首段 ${firstYaw}° (±${spec.headingTolerance}°) · 宽 ±${spec.pathCorridorRadius}u · ≥${spec.minSpeed}u/s`;
    }
    return `行动轨迹模式（未标定路径节点：当前按半径 ${spec.radius}u + 方向 ${spec.headingDeg}°±${spec.headingTolerance}°）`;
  }
  if (mode === "directional") {
    return `圆形半径 ${spec.radius}u · 移动向 ${spec.headingDeg}° (±${spec.headingTolerance}°) · 最低 ${spec.minSpeed} u/s`;
  }
  if (mode === "stationary_hold") {
    return `圆形半径 ${spec.radius}u · 架枪静速 ≤${spec.maxHoldSpeed} u/s${spec.checkAimYawOnHold ? ` · 准星 ${spec.headingDeg}°±${spec.headingTolerance}°` : ""}`;
  }
  return `圆形半径 ${spec.radius}u · 任意姿态 (需 ${spec.team} 方 ≥${spec.minPlayers} 人)`;
}

// 驻守以当前位置为准，可选校验瞄准角。轨迹条件可用预测位置，并以最近走廊段为朝向基准。
function evaluatePlayersAgainstSpec(
  spec: EvalTriggerSpec,
  snapshot: DirectorSnapshot | null
): PlayerMatchDiag[] {
  const roundPhase = snapshot?.frame?.roundPhase || "live";
  const bombPlanted = Boolean(snapshot?.frame?.bombPlanted);
  const rows = buildPredictedLookup(snapshot, spec.predictLookaheadSec ?? 1.5);
  const hasCorridor =
    spec.movementMode === "trajectory" && Array.isArray(spec.movementPath) && spec.movementPath.length >= 2;

  return rows.map(({ pred }) => {
    const predYaw = Number(pred.yaw ?? 0);
    const sameTeam = spec.type === "combat_third_person" || spec.team === "ANY" || pred.team === spec.team;
    const distCur = Math.hypot(pred.curX - spec.center[0], pred.curY - spec.center[1]);
    const distPred = Math.hypot(pred.predX - spec.center[0], pred.predY - spec.center[1]);
    const distToZone =
      spec.movementMode === "stationary_hold" ? distCur : Math.min(distCur, distPred);

    let distToCorridor: number | null = null;
    let bestSegYaw = spec.headingDeg;
    if (hasCorridor) {
      let best = Infinity;
      for (let i = 0; i < spec.movementPath.length - 1; i++) {
        const curInfo = pointToSegmentInfo(pred.curX, pred.curY, spec.movementPath[i], spec.movementPath[i + 1]);
        const predInfo = pointToSegmentInfo(pred.predX, pred.predY, spec.movementPath[i], spec.movementPath[i + 1]);
        const d = Math.min(curInfo.dist, predInfo.dist);
        if (d < best) {
          best = d;
          bestSegYaw = curInfo.segYaw;
        }
      }
      distToCorridor = best;
    }

    let angleDiff: number | null = null;
    if (hasCorridor) {
      angleDiff = Math.round(Math.abs(wrapDeg(pred.headingDeg - bestSegYaw)));
    } else if (spec.movementMode === "directional" || spec.movementMode === "trajectory") {
      angleDiff = Math.round(Math.abs(wrapDeg(pred.headingDeg - spec.headingDeg)));
    } else if (spec.movementMode === "stationary_hold" && spec.checkAimYawOnHold) {
      angleDiff = Math.round(Math.abs(wrapDeg(predYaw - spec.headingDeg)));
    }

    if (spec.type === "match_pause") {
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: false,
        sameTeam: true,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: null,
        angleDiff: null,
        reason: "暂停时运镜直接监测 CS2 暂停状态，无需选手跑位进圈",
        shortTag: "暂停监测",
      };
    }

    if (!sameTeam) {
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: false,
        sameTeam: false,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: distToCorridor !== null ? Math.round(distToCorridor) : null,
        angleDiff,
        reason: `阵营不符 (${pred.team} ≠ ${spec.team})`,
        shortTag: "",
      };
    }

    if (spec.type === "round_freeze_start") {
      const ok = roundPhase === "freezetime";
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: ok,
        sameTeam: true,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: null,
        angleDiff: null,
        reason: ok ? "冻结期阵营符合" : `非冻结期 (${roundPhase})`,
        shortTag: ok ? "✓ 冻结期" : roundPhase,
      };
    }

    if (spec.type === "zone_empty") {
      if (roundPhase !== "live") {
        return {
          steamid: pred.steamid,
          name: pred.name,
          team: pred.team,
          matched: false,
          sameTeam: true,
          speed: pred.speed,
          headingDeg: pred.headingDeg,
          yaw: Math.round(predYaw),
          distToZone: Math.round(distToZone),
          distToCorridor: null,
          angleDiff: null,
          reason: `非活跃回合阶段 (${roundPhase})，空区检测暂停`,
          shortTag: roundPhase,
        };
      }
      const occupying = distToZone <= spec.radius;
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: !occupying,
        sameTeam: true,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: null,
        angleDiff: null,
        reason: occupying
          ? `✗ 占区中 (距心 ${Math.round(distToZone)}u ≤ ${spec.radius}u，阻止空镜触发)`
          : `✓ 已离区 (距心 ${Math.round(distToZone)}u > ${spec.radius}u)`,
        shortTag: occupying ? "✗ 占区" : "✓ 已离区",
      };
    }

    if ((spec.type === "bomb_planted" || spec.type === "site_retake") && !bombPlanted) {
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: false,
        sameTeam: true,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: distToCorridor !== null ? Math.round(distToCorridor) : null,
        angleDiff,
        reason: "等待 C4 安放",
        shortTag: "未下包",
      };
    }

    if (!hasCorridor && distToZone > spec.radius) {
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: false,
        sameTeam: true,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: null,
        angleDiff,
        reason: `距点位 ${Math.round(distToZone)}u > 半径 ${spec.radius}u`,
        shortTag: `距${Math.round(distToZone)}u`,
      };
    }

    if (spec.movementMode === "trajectory" && hasCorridor) {
      if (pred.speed < spec.minSpeed) {
        return {
          steamid: pred.steamid,
          name: pred.name,
          team: pred.team,
          matched: false,
          sameTeam: true,
          speed: pred.speed,
          headingDeg: pred.headingDeg,
          yaw: Math.round(predYaw),
          distToZone: Math.round(distToZone),
          distToCorridor: Math.round(distToCorridor || 0),
          angleDiff,
          reason: `移速不足 (${pred.speed} < ${spec.minSpeed} u/s)`,
          shortTag: `速${pred.speed}<${spec.minSpeed}`,
        };
      }
      if ((distToCorridor ?? Infinity) > spec.pathCorridorRadius) {
        return {
          steamid: pred.steamid,
          name: pred.name,
          team: pred.team,
          matched: false,
          sameTeam: true,
          speed: pred.speed,
          headingDeg: pred.headingDeg,
          yaw: Math.round(predYaw),
          distToZone: Math.round(distToZone),
          distToCorridor: Math.round(distToCorridor || 0),
          angleDiff,
          reason: `在走廊外 (${Math.round(distToCorridor || 0)}u > ±${spec.pathCorridorRadius}u)`,
          shortTag: `离廊${Math.round(distToCorridor || 0)}u`,
        };
      }
      if (spec.headingTolerance < 179 && (angleDiff ?? 0) > spec.headingTolerance) {
        return {
          steamid: pred.steamid,
          name: pred.name,
          team: pred.team,
          matched: false,
          sameTeam: true,
          speed: pred.speed,
          headingDeg: pred.headingDeg,
          yaw: Math.round(predYaw),
          distToZone: Math.round(distToZone),
          distToCorridor: Math.round(distToCorridor || 0),
          angleDiff,
          reason: `轨迹切线偏差 ${angleDiff}° > ±${spec.headingTolerance}°`,
          shortTag: `偏${angleDiff}°`,
        };
      }
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: true,
        sameTeam: true,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: Math.round(distToCorridor || 0),
        angleDiff,
        reason: `✓ 命中行动走廊 (距${Math.round(distToCorridor || 0)}u · ${pred.speed}u/s · 偏${angleDiff ?? 0}°)`,
        shortTag: `✓ 偏${angleDiff ?? 0}°`,
      };
    }

    if (spec.movementMode === "directional" || spec.movementMode === "trajectory") {
      if (pred.speed < spec.minSpeed) {
        return {
          steamid: pred.steamid,
          name: pred.name,
          team: pred.team,
          matched: false,
          sameTeam: true,
          speed: pred.speed,
          headingDeg: pred.headingDeg,
          yaw: Math.round(predYaw),
          distToZone: Math.round(distToZone),
          distToCorridor: null,
          angleDiff,
          reason: `移速不足 (${pred.speed} < ${spec.minSpeed} u/s)`,
          shortTag: `速${pred.speed}<${spec.minSpeed}`,
        };
      }
      if (spec.headingTolerance < 179 && (angleDiff ?? 0) > spec.headingTolerance) {
        return {
          steamid: pred.steamid,
          name: pred.name,
          team: pred.team,
          matched: false,
          sameTeam: true,
          speed: pred.speed,
          headingDeg: pred.headingDeg,
          yaw: Math.round(predYaw),
          distToZone: Math.round(distToZone),
          distToCorridor: null,
          angleDiff,
          reason: `方向偏差 ${angleDiff}° > ±${spec.headingTolerance}° (当前 ${pred.headingDeg}° / 目标 ${spec.headingDeg}°)`,
          shortTag: `偏${angleDiff}°`,
        };
      }
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: true,
        sameTeam: true,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: null,
        angleDiff,
        reason: `✓ 方向与速度符合 (${pred.speed}u/s · ${pred.headingDeg}°)` ,
        shortTag: `✓ ${pred.speed}u/s`,
      };
    }

    if (spec.movementMode === "stationary_hold") {
      if (pred.speed > spec.maxHoldSpeed) {
        return {
          steamid: pred.steamid,
          name: pred.name,
          team: pred.team,
          matched: false,
          sameTeam: true,
          speed: pred.speed,
          headingDeg: pred.headingDeg,
          yaw: Math.round(predYaw),
          distToZone: Math.round(distToZone),
          distToCorridor: null,
          angleDiff,
          reason: `移动中 (${pred.speed} > 静速上限 ${spec.maxHoldSpeed} u/s)`,
          shortTag: `速${pred.speed}>${spec.maxHoldSpeed}`,
        };
      }
      if (spec.checkAimYawOnHold && spec.headingTolerance < 179 && (angleDiff ?? 0) > spec.headingTolerance) {
        return {
          steamid: pred.steamid,
          name: pred.name,
          team: pred.team,
          matched: false,
          sameTeam: true,
          speed: pred.speed,
          headingDeg: pred.headingDeg,
          yaw: Math.round(predYaw),
          distToZone: Math.round(distToZone),
          distToCorridor: null,
          angleDiff,
          reason: `准星朝向偏差 ${angleDiff}° > ±${spec.headingTolerance}°`,
          shortTag: `准星偏${angleDiff}°`,
        };
      }
      return {
        steamid: pred.steamid,
        name: pred.name,
        team: pred.team,
        matched: true,
        sameTeam: true,
        speed: pred.speed,
        headingDeg: pred.headingDeg,
        yaw: Math.round(predYaw),
        distToZone: Math.round(distToZone),
        distToCorridor: null,
        angleDiff,
        reason: `✓ 原地架枪符合 (${pred.speed} u/s)`,
        shortTag: "✓ 架枪",
      };
    }

    return {
      steamid: pred.steamid,
      name: pred.name,
      team: pred.team,
      matched: true,
      sameTeam: true,
      speed: pred.speed,
      headingDeg: pred.headingDeg,
      yaw: Math.round(predYaw),
      distToZone: Math.round(distToZone),
      distToCorridor: null,
      angleDiff: null,
      reason: `✓ 已进入点位范围 (${Math.round(distToZone)}u ≤ ${spec.radius}u)`,
      shortTag: "✓ 区域内",
    };
  });
}

// 没有选手数据时无法判定空区。已入队可显示就绪提示，此刻的占用判定仍单独计算。
function evaluateEmptyZoneGate(
  spec: EvalTriggerSpec,
  snapshot: DirectorSnapshot | null,
  players: PlayerMatchDiag[],
  label: string,
  wrongMapDetail?: string,
  queuedDetail?: string
): { occupants: PlayerMatchDiag[]; conditionMet: boolean; gate: DiagGatePill } {
  const roundPhase = snapshot?.frame?.roundPhase || "live";
  const isLive = roundPhase === "live";
  const occupants = players.filter((p) => p.sameTeam && p.distToZone <= spec.radius);
  const conditionMet = !wrongMapDetail && isLive && players.length > 0 && occupants.length === 0;
  const detail = wrongMapDetail
    ? wrongMapDetail
    : queuedDetail
      ? queuedDetail
      : players.length === 0
        ? "等待 CS2 实时选手"
        : !isLive
          ? `等待回合进行中 (${roundPhase} 期暂停)`
          : conditionMet
            ? "✓ 0 人占用 · 高概率就绪"
            : `✗ 区域内有 ${occupants.length} 人占用: ${occupants.map((o) => o.name).join(", ")}`;
  return {
    occupants,
    conditionMet,
    gate: {
      label,
      ok: conditionMet || Boolean(queuedDetail),
      detail,
      tone: conditionMet || queuedDetail ? "ok" : "warn",
    },
  };
}

export function formatZoneSuppressionText(zoneScore?: ZoneScoreItem | null): string | null {
  if (!zoneScore || !zoneScore.suppressedMode) return null;
  const rem = Number(zoneScore.suppressedRemainingSec ?? 0);
  const durLabel = rem < 0 ? "本回合" : `${rem}s`;
  const pct = Math.round(Number(zoneScore.suppressedProbFactor ?? 1) * 100);
  if (zoneScore.suppressedMode === "block") {
    return rem < 0 ? "本回合已抑制" : `抑制 ${durLabel}`;
  }
  return zoneScore.suppressedBlocked ? `降权跳过 (${pct}%)` : `概率×${pct}% (${durLabel})`;
}

// 用当前草稿计算命中和可用机位，冷却、次数与抑制状态取自服务端快照。
export function evaluateZoneDraftDiagnostics(
  draft: CinematicPreset,
  snapshot: DirectorSnapshot | null,
  autoCinematicEnabled: boolean,
  zoneScore?: ZoneScoreItem
): ConditionDiagSummary {
  const t = draft.trigger;
  const spec: EvalTriggerSpec = {
    type: t.type,
    team: t.team,
    minPlayers: t.minPlayers,
    minCTPlayers: t.minCTPlayers ?? 1,
    minTPlayers: t.minTPlayers ?? 1,
    center: t.center,
    radius: t.radius,
    movementMode: t.movementMode,
    headingDeg: t.headingDeg,
    headingTolerance: t.headingTolerance,
    minSpeed: t.minSpeed,
    maxHoldSpeed: t.maxHoldSpeed,
    checkAimYawOnHold: t.checkAimYawOnHold,
    movementPath: t.movementPath || [],
    pathCorridorRadius: t.pathCorridorRadius,
    roundTimeMinSec: t.roundTimeMinSec,
    roundTimeMaxSec: t.roundTimeMaxSec,
    predictLookaheadSec: t.predictLookaheadSec,
  };

  const isEmptyZone = spec.type === "zone_empty";
  const players = evaluatePlayersAgainstSpec(spec, snapshot);
  const matchedPlayers = players.filter((p) => p.matched);
  const wrongMap = Boolean(snapshot?.frame?.map && snapshot.frame.map !== draft.map && snapshot.frame.source !== "standby");
  const wrongMapMsg = wrongMap ? `当前地图 ${snapshot?.frame?.map} ≠ ${draft.map}` : undefined;

  let occupants: PlayerMatchDiag[] = [];
  let conditionMet = false;
  let condGate: DiagGatePill;

  if (isEmptyZone) {
    const res = evaluateEmptyZoneGate(
      spec,
      snapshot,
      players,
      "区域无人检测 (高概率 ×2.5)",
      wrongMapMsg
    );
    occupants = res.occupants;
    conditionMet = res.conditionMet;
    condGate = res.gate;
  } else if (spec.type === "combat_third_person") {
    const minCT = spec.minCTPlayers ?? 1;
    const minT = spec.minTPlayers ?? 1;
    const ctHit = matchedPlayers.filter((m) => m.team === "CT");
    const tHit = matchedPlayers.filter((m) => m.team === "T");
    conditionMet = (snapshot?.frame?.roundPhase || "live") === "live" && ctHit.length >= minCT && tHit.length >= minT;
    condGate = {
      label: `交火双方入区 (CT ${ctHit.length}/${minCT} · T ${tHit.length}/${minT})`,
      ok: !wrongMap && conditionMet,
      detail: wrongMapMsg
        ? wrongMapMsg
        : players.length === 0
          ? "等待 CS2 实时选手"
          : conditionMet
            ? `CT: ${ctHit.map((m) => m.name).join(",")} | T: ${tHit.map((m) => m.name).join(",")}`
            : `尚缺 ${ctHit.length < minCT ? `CT ${minCT - ctHit.length}人` : ""}${ctHit.length < minCT && tHit.length < minT ? " · " : ""}${tHit.length < minT ? `T ${minT - tHit.length}人` : ""}`,
      tone: !wrongMap && conditionMet ? "ok" : "warn",
    };
  } else if (spec.type === "match_pause") {
    const isPaused = Boolean(snapshot?.frame?.isPaused);
    const pType = String(snapshot?.frame?.pauseType || "");
    const pauseTag =
      pType === "timeout_ct"
        ? "CT 战术暂停"
        : pType === "timeout_t"
          ? "T 战术暂停"
          : pType
            ? "技术暂停"
            : "暂停中";
    conditionMet = !wrongMap && isPaused;
    condGate = {
      label: "比赛暂停检测 (战术/技术暂停)",
      ok: conditionMet,
      detail: wrongMapMsg
        ? wrongMapMsg
        : isPaused
          ? `✓ 当前处于 ${pauseTag}${snapshot?.frame?.pauseEndsIn != null ? ` (剩余 ${snapshot.frame.pauseEndsIn}s)` : ""}`
          : "未暂停 · 检测到暂停后待当前运镜播完即随机衔接",
      tone: conditionMet ? "ok" : "info",
    };
  } else {
    conditionMet = matchedPlayers.length >= spec.minPlayers;
    if (spec.type === "mid_standoff") {
      const hasCT = matchedPlayers.some((m) => m.team === "CT");
      const hasT = matchedPlayers.some((m) => m.team === "T");
      conditionMet = conditionMet && hasCT && hasT;
    }
    condGate = {
      label: `条件命中 (${matchedPlayers.length}/${spec.minPlayers})`,
      ok: !wrongMap && conditionMet,
      detail: wrongMapMsg
        ? wrongMapMsg
        : players.length === 0
          ? "等待 CS2 实时选手"
          : conditionMet
            ? `命中: ${matchedPlayers.map((m) => m.name).join(", ")}`
            : `差 ${Math.max(0, spec.minPlayers - matchedPlayers.length)} 人`,
      tone: !wrongMap && conditionMet ? "ok" : "warn",
    };
  }

  const combatSafe = snapshot?.cineEval?.combatSafe ?? true;
  const cdRem = zoneScore?.cooldownRemainingSec || 0;
  const roundCap = Boolean(zoneScore?.roundCapReached);
  const dwellLocked = isEmptyZone ? false : Boolean(zoneScore?.dwellLocked);
  const suppBlocked = Boolean(zoneScore?.suppressedBlocked);
  const suppLabel = formatZoneSuppressionText(zoneScore);
  const validCams = (draft.cameras || []).filter((c) => c.enabled && c.waypoints.length >= 2).length;

  const gates: DiagGatePill[] = [
    {
      label: "自动运镜开关",
      ok: autoCinematicEnabled,
      detail: autoCinematicEnabled ? "ON" : "OFF (仅手动试飞)",
      tone: autoCinematicEnabled ? "ok" : "warn",
    },
    {
      label: "独立自动触发",
      ok: draft.enabled,
      detail: draft.enabled ? "已开启" : "已关闭 (仅可被连播调用)",
      tone: draft.enabled ? "ok" : "info",
    },
    {
      label: "交火安全窗",
      ok: spec.type === "combat_third_person" || spec.type === "match_pause" ? true : combatSafe,
      detail:
        spec.type === "combat_third_person"
          ? "交火第三视角专属绕过 · 允许战斗中直接接管"
          : spec.type === "match_pause"
            ? "比赛暂停期间无交火风险 · 播完当前运镜即衔接"
            : combatSafe
              ? "安全"
              : snapshot?.cineEval?.blockReason || "交火禁用中",
      tone:
        spec.type === "combat_third_person" || spec.type === "match_pause"
          ? "info"
          : combatSafe
            ? "ok"
            : "bad",
    },
    {
      label: "冷却 / 次数锁",
      ok: cdRem <= 0 && !roundCap && !dwellLocked && !suppBlocked,
      detail:
        cdRem > 0
          ? `冷却 ${cdRem}s`
          : roundCap
            ? `回合上限 (${zoneScore?.triggersThisRound}/${zoneScore?.maxTriggersPerRound})`
            : suppBlocked
              ? `${suppLabel || "已被其它镜头抑制"}${zoneScore?.suppressedBy?.length ? ` (${zoneScore.suppressedBy.join(",")})` : ""}`
              : dwellLocked
                ? "同人防重播锁定"
                : suppLabel
                  ? `就绪 (${suppLabel})`
                  : "就绪",
      tone: cdRem > 0 || roundCap || dwellLocked || suppBlocked ? "warn" : suppLabel ? "info" : "ok",
    },
    {
      label: "有效机位",
      ok: validCams > 0,
      detail: validCams > 0 ? `${validCams} 个可用机位` : "缺少 >=2 航点机位",
      tone: validCams > 0 ? "ok" : "bad",
    },
    condGate,
  ];

  const readyToTrigger =
    autoCinematicEnabled &&
    draft.enabled &&
    combatSafe &&
    !wrongMap &&
    cdRem <= 0 &&
    !roundCap &&
    !dwellLocked &&
    !suppBlocked &&
    validCams > 0 &&
    conditionMet;

  return {
    readyToTrigger,
    matchedCount: isEmptyZone ? occupants.length : matchedPlayers.length,
    required: isEmptyZone ? 0 : spec.minPlayers,
    isEmptyZone,
    occupantCount: occupants.length,
    gates,
    players,
    geometrySummary: describeGeometry(spec),
  };
}

// 连播规则可完整继承目标点位，也可自定义条件。自定义规则缺少有效坐标或轨迹时回退到目标点位。
export function buildChainRuleEvalSpec(
  rule: CinematicChainRule,
  targetZone: CinematicPreset | undefined
): EvalTriggerSpec | null {
  if (!targetZone) return null;
  if (rule.conditionMode === "target_trigger") {
    const t = targetZone.trigger;
    return {
      type: t.type,
      team: t.team,
      minPlayers: t.type === "zone_empty" ? 0 : t.minPlayers,
      center: t.center,
      radius: t.radius,
      movementMode: t.type === "zone_empty" ? "any" : t.movementMode,
      headingDeg: t.headingDeg,
      headingTolerance: t.headingTolerance,
      minSpeed: t.minSpeed,
      maxHoldSpeed: t.maxHoldSpeed,
      checkAimYawOnHold: t.checkAimYawOnHold,
      movementPath: t.movementPath || [],
      pathCorridorRadius: t.pathCorridorRadius,
      predictLookaheadSec: t.predictLookaheadSec,
    };
  }
  const isEmptyRule = rule.conditionMode === "zone_empty";
  return {
    type: isEmptyRule ? "zone_empty" : "zone_entry",
    team: (rule.team || targetZone.trigger.team || "ANY") as "CT" | "T" | "ANY",
    minPlayers: isEmptyRule ? 0 : rule.minPlayers || targetZone.trigger.minPlayers || 1,
    center:
      Array.isArray(rule.center) && rule.center.length >= 2
        ? rule.center
        : targetZone.trigger.center,
    radius: rule.radius || targetZone.trigger.radius || 440,
    movementMode:
      rule.conditionMode === "zone_empty" || rule.conditionMode === "zone_entry"
        ? "any"
        : rule.conditionMode,
    headingDeg: rule.headingDeg ?? 0,
    headingTolerance: rule.headingTolerance ?? 75,
    minSpeed: rule.minSpeed ?? 60,
    maxHoldSpeed: rule.maxHoldSpeed ?? 45,
    checkAimYawOnHold: Boolean(rule.checkAimYawOnHold),
    movementPath:
      Array.isArray(rule.movementPath) && rule.movementPath.length >= 2
        ? rule.movementPath
        : targetZone.trigger.movementPath || [],
    pathCorridorRadius: rule.pathCorridorRadius ?? 260,
    predictLookaheadSec: targetZone.trigger.predictLookaheadSec ?? 1.5,
  };
}

// 进度门槛只在源点位播放时生效。目标点位关闭独立触发时仍可用于连播。
export function evaluateChainRuleDraftDiagnostics(
  sourceZone: CinematicPreset,
  rule: CinematicChainRule,
  targetZone: CinematicPreset | undefined,
  snapshot: DirectorSnapshot | null,
  autoCinematicEnabled: boolean
): ConditionDiagSummary {
  const spec = buildChainRuleEvalSpec(rule, targetZone);
  if (!spec || !targetZone) {
    return {
      readyToTrigger: false,
      matchedCount: 0,
      required: rule.conditionMode === "zone_empty" ? 0 : rule.minPlayers ?? 1,
      isEmptyZone: rule.conditionMode === "zone_empty",
      occupantCount: 0,
      gates: [
        { label: "目标点位", ok: false, detail: "未选择有效的同地图目标点位", tone: "bad" },
      ],
      players: [],
      geometrySummary: "请选择目标后续点位以预览连播检测条件",
    };
  }

  const isEmptyZone = spec.type === "zone_empty";
  const players = evaluatePlayersAgainstSpec(spec, snapshot);
  const matchedPlayers = players.filter((p) => p.matched);
  const activePb = snapshot?.cineEval?.activePlayback;
  const isSourcePlaying = Boolean(activePb && (activePb.zoneId || activePb.id) === sourceZone.id);
  const curProgress = Number(activePb?.progress || 0);
  const progressOk = !isSourcePlaying || curProgress >= rule.minProgress;
  const combatSafe = snapshot?.cineEval?.combatSafe ?? true;
  const backendDiag = snapshot?.cineEval?.chainDiagnostics?.find(
    (d) => d.ruleId === rule.id && d.sourceZoneId === sourceZone.id
  );
  const targetReady = backendDiag ? backendDiag.targetReady : true;
  const validCams = (targetZone.cameras || []).filter((c) => c.enabled && c.waypoints.length >= 2).length;
  const queued = Boolean(backendDiag?.queued);
  const queuedDetail = queued
    ? `已入动态队列 (${rule.handoffMode === "immediate" ? "立即切入" : "播完接续"})`
    : undefined;

  let occupants: PlayerMatchDiag[] = [];
  let conditionMet = false;
  let condGate: DiagGatePill;

  if (isEmptyZone) {
    const res = evaluateEmptyZoneGate(
      spec,
      snapshot,
      players,
      "连播空区检测 (高概率 ×2.5)",
      undefined,
      queuedDetail
    );
    occupants = res.occupants;
    conditionMet = res.conditionMet;
    condGate = res.gate;
  } else {
    conditionMet = matchedPlayers.length >= spec.minPlayers;
    condGate = {
      label: `连播条件命中 (${matchedPlayers.length}/${spec.minPlayers})`,
      ok: conditionMet,
      detail: queuedDetail
        ? queuedDetail
        : players.length === 0
          ? "等待 CS2 实时选手"
          : conditionMet
            ? `命中: ${matchedPlayers.map((m) => m.name).join(", ")}`
            : `暂无选手满足走廊/方向条件`,
      tone: queued || conditionMet ? "ok" : "warn",
    };
  }

  const gates: DiagGatePill[] = [
    {
      label: "自动运镜",
      ok: autoCinematicEnabled && rule.enabled,
      detail: !autoCinematicEnabled ? "总开关 OFF" : rule.enabled ? "规则已启用" : "规则已禁用",
      tone: autoCinematicEnabled && rule.enabled ? "ok" : "warn",
    },
    {
      label: "目标点位",
      ok: targetZone.map === sourceZone.map && validCams > 0 && targetReady,
      detail:
        validCams === 0
          ? "目标无可用机位"
          : !targetReady
            ? backendDiag?.targetBlockReason || "冷却或次数达上限"
            : targetZone.enabled
              ? `就绪 (${targetZone.name})`
              : `已关独立触发 · 仅连播调用 ✓`,
      tone:
        validCams === 0
          ? "bad"
          : !targetReady
            ? "warn"
            : "ok",
    },
    {
      label: `播完进度门控 ≥${Math.round(rule.minProgress * 100)}%`,
      ok: progressOk,
      detail: isSourcePlaying ? `当前已播 ${Math.round(curProgress * 100)}%` : "源镜头未在播 (预检通过)",
      tone: progressOk ? "ok" : "info",
    },
    {
      label: "交火安全窗",
      ok: combatSafe,
      detail: combatSafe ? "安全 · 允许衔接" : snapshot?.cineEval?.blockReason || "交火禁用中",
      tone: combatSafe ? "ok" : "bad",
    },
    condGate,
  ];

  return {
    readyToTrigger:
      autoCinematicEnabled &&
      rule.enabled &&
      combatSafe &&
      validCams > 0 &&
      targetReady &&
      progressOk &&
      conditionMet,
    matchedCount: isEmptyZone ? occupants.length : matchedPlayers.length,
    required: isEmptyZone ? 0 : spec.minPlayers,
    isEmptyZone,
    occupantCount: occupants.length,
    gates,
    players,
    geometrySummary: describeGeometry(spec),
  };
}
