import { resolveTeams } from "./match-rules.mjs";

export const normalizeMapName = (value) =>
  String(value || "")
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    .replace(/^(?:de_|cs_)/i, "")
    .toLowerCase()
    .replace(/^dust[\s_-]?(?:2|ii)$/, "dust2");
const normalizePicker = (value) =>
  String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();

export function pickerFor(row, teams) {
  if (["A", "B", "decider"].includes(row.pickerKey)) return row.pickerKey;
  const picker = normalizePicker(row.picker);
  if (["DECIDER", "决胜图"].includes(picker)) return "decider";
  const matches = ["A", "B"].filter((slot) =>
    [teams[slot]?.name, teams[slot]?.short].some((name) => {
      const candidate = normalizePicker(name);
      return candidate && [candidate, `${candidate} PICK`].includes(picker);
    }),
  );
  return matches.length === 1 ? matches[0] : null;
}

export const isVetoBan = (row) => row.action === "ban";
export const vetoAction = (row, teams) =>
  isVetoBan(row)
    ? "ban"
    : pickerFor(row, teams) === "decider"
      ? "decider"
      : "pick";

// Keep the configured order and identities; the feed only owns live score fields.
export function resolveVetoRows(settings, match) {
  const live = settings.mapScoreSync ? match?.mapSeries : null;
  if (!live) return settings.veto;
  return settings.veto.map((row, index) => {
    const synced = live[index];
    if (
      isVetoBan(row) ||
      !synced ||
      isVetoBan(synced) ||
      normalizeMapName(synced.map) !== normalizeMapName(row.map)
    )
      return row;
    return {
      ...row,
      score: synced.score,
      state: synced.state,
      resultKnown: synced.resultKnown,
    };
  });
}

export function stabilizeVeto(settings, previousSettings) {
  return settings.veto.map((row) => {
    const previous = previousSettings?.veto.find(
      (old) =>
        normalizeMapName(old.map) === normalizeMapName(row.map) &&
        old.picker === row.picker,
    );
    const key = ["A", "B", "decider"].includes(row.pickerKey)
      ? row.pickerKey
      : (previous ? pickerFor(previous, previousSettings.teams) : null) ||
        pickerFor(row, settings.teams);
    return key && row.pickerKey !== key ? { ...row, pickerKey: key } : row;
  });
}

export function parseMapScore(value) {
  const match = /^\s*(\d+)\s*[:：-]\s*(\d+)\s*$/.exec(String(value || ""));
  return match ? [Number(match[1]), Number(match[2])] : null;
}

export function currentMapScore(settings, match) {
  const teams = resolveTeams(settings, match);
  const feed = [match.score?.[teams.A.side], match.score?.[teams.B.side]];
  if (!settings.mapScoreSync || !match.mapSeries ||
      ["waiting", "warmup"].some((phase) => phase === match.phase || phase === match.mapPhase))
    return feed;

  const map = normalizeMapName(match.map);
  const rows = resolveVetoRows(settings, match).filter((row) =>
    !isVetoBan(row) && normalizeMapName(row.map) === map);
  const final = match.mapPhase === "gameover" || match.phase === "gameover";
  const row = rows.find((row) => row.state === "live") ||
    (final ? rows.findLast((row) => row.state === "complete" && row.resultKnown !== false) : null);
  return parseMapScore(row?.score) || feed;
}

export function resolveSeriesScore(settings, match, rows = resolveVetoRows(settings, match)) {
  const manual = { A: settings.teams.A.series, B: settings.teams.B.series };
  if (!settings.mapScoreSync) return manual;

  const wins = { A: 0, B: 0 };
  for (const row of rows) {
    if (isVetoBan(row) || row.state !== "complete" || row.resultKnown === false) continue;
    const score = parseMapScore(row.score);
    if (score && score[0] !== score[1]) wins[score[0] > score[1] ? "A" : "B"]++;
  }
  return wins.A || wins.B ? wins : manual;
}

export function mapScoreView(row, teams) {
  const picker = pickerFor(row, teams);
  const score = parseMapScore(row.score);
  const ordered = score && picker === "B" ? [score[1], score[0]] : score;
  const result =
    row.state === "complete" &&
    row.resultKnown !== false &&
    ordered &&
    (picker === "A" || picker === "B") &&
    ordered[0] !== ordered[1]
      ? ordered[0] > ordered[1]
        ? "won"
        : "lost"
      : "neutral";
  return {
    picker,
    score: ordered ? ordered.join(" : ") : row.score,
    result,
    first: picker === "B" ? "B" : "A",
  };
}

// Synchronize production identities A/B, never the temporary CT/T positions.
// A final result needs an explicit map/game-over signal. A map that disappears
// without one keeps its last score as an unconfirmed result.
export class MapSeriesSync {
  constructor({ allowCompleted = false } = {}) {
    this.allowCompleted = allowCompleted;
    this.reset();
  }
  reset({ requireLive = false } = {}) {
    this.activeMap = "";
    this.requireLive = requireLive;
  }
  update(settings, frame) {
    if (settings.mapScoreSync === false) return null;
    const map = normalizeMapName(frame.map);
    if (!map || map === "unknown" ||
        ["waiting", "warmup"].some((phase) => phase === frame.phase || phase === frame.mapPhase)) return null;
    const finished =
      frame.mapPhase === "gameover" || frame.phase === "gameover";
    if (!finished && (frame.phase === "intermission" || frame.mapPhase === "intermission")) return null;
    if (!this.allowCompleted && finished &&
        (this.requireLive || (this.activeMap && this.activeMap !== map))) return null;

    const original = stabilizeVeto(settings);
    const matches = original
      .map((row, index) => ({ row, index }))
      .filter(
        ({ row }) => !isVetoBan(row) && normalizeMapName(row.map) === map,
      );
    const teams = resolveTeams(settings, frame);
    const score = [frame.score?.[teams.A.side], frame.score?.[teams.B.side]];
    const scoreValid = score.every((value) => Number.isInteger(value) && value >= 0 && value <= 999);
    const total = scoreValid ? score[0] + score[1] : null;
    if (finished && !total) return null;

    const live = matches.find(({ row }) => row.state === "live");
    const pending = matches.find(({ row }) => row.state === "next");
    const archived = matches.some(({ row }) => row.state === "complete");
    const opening = frame.roundIndex === 0 || frame.round === 1;
    // A repeated final must never consume another slot for the same map. A
    // configured replay can enter that slot once a fresh opening is observed.
    const candidate = live ||
      ((!archived || (!finished && opening && total === 0)) ? pending : null) ||
      (this.allowCompleted ? matches[0] : null);
    if (!candidate) {
      if (!finished && !archived) this.activeMap = map;
      return null;
    }
    const previous = live && parseMapScore(live.row.score);
    if (!this.allowCompleted && this.activeMap === map && previous && total !== null &&
        total < previous[0] + previous[1] && !(opening && total === 0)) return null;
    // A delayed final for the original match can arrive during a replay.
    if (!this.allowCompleted && finished && archived && previous &&
        total > previous[0] + previous[1] + 1 && matches.some(({ row }) => {
          const prior = row.state === "complete" && parseMapScore(row.score);
          return prior && prior[0] === score[0] && prior[1] === score[1];
        })) return null;

    const veto = original.map((row, index) => {
      if (isVetoBan(row)) return row;
      if (index === candidate.index)
        return {
          ...row,
          score: scoreValid ? score.join(" : ") : row.score,
          state: finished ? "complete" : "live",
          resultKnown: finished,
        };
      if (row.state === "live")
        return {
          ...row,
          state: parseMapScore(row.score)?.some((value) => value > 0)
            ? "complete"
            : "next",
          resultKnown: false,
        };
      return row;
    });
    this.activeMap = map;
    if (!finished) this.requireLive = false;
    return JSON.stringify(veto) === JSON.stringify(settings.veto) ? null : veto;
  }
}
