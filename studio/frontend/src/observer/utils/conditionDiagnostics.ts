import { useEffect, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { CinematicPreset, CinematicChainRule, ZoneScoreItem } from '../types';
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

export function wrapDeg(deg: number): number {
  return (((deg % 360) + 540) % 360) - 180;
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


interface DraftDiagnosis extends ConditionDiagSummary {
  requestId: string;
  probabilities: Record<string, number>;
  markers: Record<string, { matched: boolean; shortTag: string; dist: number }>;
  decay: { weight: number; dist: number; factor: number };
}

// Large waypoint paths belong to the recorder. Only their length matters for a draft gate.
function draftData(zone: CinematicPreset) {
  const { id, name, map, enabled, trigger, weight } = zone;
  return {
    id, name, map, enabled, trigger, weight,
    cameras: (zone.cameras ?? []).map(cam => ({
      id: cam.id, enabled: cam.enabled, weight: cam.weight, waypointCount: cam.waypoints.length,
    })),
  };
}

export function useDraftDiagnosis(socket: Socket | null, draft: CinematicPreset | null, rule: CinematicChainRule | null,
  target: CinematicPreset | undefined, enabled: boolean) {
  const [result, setResult] = useState<DraftDiagnosis | null>(null);
  useEffect(() => {
    if (!socket || !draft) { setResult(null); return; }
    const requestId = crypto.randomUUID();
    const receive = (message: DraftDiagnosis) => {
      if (message?.requestId === requestId) setResult(message);
    };
    const clear = () => setResult(null);
    const send = () => {
      if (socket.connected) socket.emit('cinematics:diagnose', {
        requestId, enabled, draft: draftData(draft), rule, target: target ? draftData(target) : null,
      });
    };
    socket.on('cinematics:diagnosis', receive);
    socket.on('connect', send);
    socket.on('disconnect', clear);
    const scheduled = requestAnimationFrame(send);
    return () => {
      cancelAnimationFrame(scheduled);
      socket.off('cinematics:diagnosis', receive);
      socket.off('connect', send);
      socket.off('disconnect', clear);
    };
  }, [socket, draft, rule, target, enabled]);
  const selected = !!draft;
  useEffect(() => {
    if (!selected || !socket) return;
    return () => { if (socket.connected) socket.emit('cinematics:diagnose', null); };
  }, [socket, selected]);
  return result;
}
