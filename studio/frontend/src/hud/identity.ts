import { resolveIdentity } from "../../shared/library.mjs";
import { resolveTeams as resolveMatchTeams } from "../../shared/match-rules.mjs";
import { classifyMatchPause } from "../../shared/match-pause.mjs";
import type { Match, Player, Settings, Side } from "../types";
export const resolveTeams = (settings: Settings, match: Match) =>
  resolveMatchTeams(settings, match) as Settings["teams"];
export const identity = (settings: Settings, player: Pick<Player, 'id' | 'name' | 'team'>) =>
  resolveIdentity(settings, player);
export const sideColor = (settings: Settings, side: Side) =>
  side === "CT" ? settings.broadcast.ctColor : settings.broadcast.tColor;
export const isTimeout = (phase: string) =>
  classifyMatchPause(phase).active;
export const lossBonus = (losses: number | null) =>
  losses === null ? null : Math.min(3400, 1400 + Math.max(0, losses) * 500);
