import { matchRuleDefaults, resolveTeams } from "./match-rules.mjs";

const total = (score) => score.A + score.B;
const validScore = (value) => (typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))) &&
  Number.isSafeInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 999;
export const hasMapScores = (map) => validScore(map?.team_ct?.score) && validScore(map?.team_t?.score);
const winnerFromHistory = (value) => typeof value === "string" ? /^(ct|t)_win_/i.exec(value)?.[1].toUpperCase() : undefined;

// Presentation only: the official feed still owns BP, map winners and results.
export function createRoundDisplayTracker() {
  let mapName = "", provider = "", open = null, awarded = null;
  function reset() { mapName = ""; provider = ""; open = null; awarded = null; }
  // 用开局时的比分和阵营归属补显示这一分，等正式比分追上后交还给 GSI。
  function update(settings, frame, map, scoresPresent) {
    if (frame.map === "unknown" || !map?.name) {
      return frame.phase === "intermission" ? awarded?.score : undefined;
    }
    const boundary = [frame.phase, frame.mapPhase].some((phase) => ["warmup", "waiting"].includes(phase));
    const final = frame.phase === "gameover" || frame.mapPhase === "gameover";
    if (mapName !== frame.map || (provider && frame.providerId && provider !== frame.providerId) ||
        boundary ||
        (map.round === 0 && scoresPresent && frame.score.CT + frame.score.T === 0 && (open?.index > 0 || awarded?.end > 1))) reset();
    mapName = frame.map;
    provider = frame.providerId || provider;
    if (boundary) return;
    const index = map.round;
    if (!Number.isSafeInteger(index) || index < 0) return awarded?.score;
    const teams = resolveTeams(settings, frame);
    const feed = scoresPresent ? { A: frame.score[teams.A.side], B: frame.score[teams.B.side] } : null;
    const active = !final && ["live", "freezetime", "bomb", "defuse", "plant", "planting", "defusing"].includes(frame.phase) &&
      frame.roundState !== "over" && frame.mapPhase !== "intermission";
    if (awarded && (index > awarded.end || (feed && (total(feed) > awarded.end ||
        ((active || final) && total(feed) >= awarded.end))))) awarded = null;
    if (active && feed && total(feed) === index && (!awarded || index >= awarded.end)) {
      open = { index, score: feed, sideA: teams.A.side };
    }
    if (open && index >= open.index && index <= open.index + 1 && awarded?.end !== open.index + 1) {
      const winner = (frame.roundState === "over" || final) && ["CT", "T"].includes(frame.winner) ? frame.winner :
        !active ? winnerFromHistory(map.round_wins?.[open.index + 1]) : undefined;
      if (winner) {
        const slot = open.sideA === winner ? "A" : "B";
        const score = { ...open.score, [slot]: open.score[slot] + 1 };
        awarded = { end: open.index + 1, score: feed && total(feed) === open.index + 1 && open.sideA === teams.A.side ? feed : score };
        open = null;
        if (final && feed && total(feed) >= awarded.end) awarded = null;
      }
    }
    if (final) open = null;
    return awarded?.score;
  }
  return { reset, update };
}

// 每个加时阶段按赛制重算胜利目标，避免一直显示第一次加时的分数。
export function overtimeTarget(rules = {}, match = {}) {
  const { regulationHalf, overtimeHalf } = { ...matchRuleDefaults, ...rules };
  if (!(regulationHalf > 0 && overtimeHalf > 0)) return null;
  const rounds = regulationHalf * 2;
  const played = match.roundIndex ?? ((match.round ?? 0) - 1);
  if (!Number.isSafeInteger(played) || played < rounds) return null;
  const period = Math.floor((played - rounds) / (overtimeHalf * 2));
  return regulationHalf + (period + 1) * overtimeHalf + 1;
}
