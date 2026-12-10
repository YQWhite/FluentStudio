import test from "node:test";
import assert from "node:assert/strict";
import { defaults, normalizeGsi } from "../shared/model.mjs";
import {
  APPROXIMATE_RATING_FORMULA,
  APPROXIMATE_RATING_LABEL,
  MatchResultsTracker,
  demoMatchResults,
} from "../shared/match-results.mjs";

const sides = (A = "CT") => ({ A, B: A === "CT" ? "T" : "CT" });
const frame = (roundIndex, roundState, patch = {}) => ({
  map: "de_mirage",
  mapPhase: "live",
  round: roundIndex + 1,
  roundIndex,
  roundState,
  phase: roundState,
  score: { CT: roundIndex, T: 0 },
  teamSides: sides(),
  players: [],
  ...patch,
});
const roster = (ct, t, a = "CT") => Object.entries(sides(a)).flatMap(([slot, team]) =>
  Array.from({ length: 5 }, (_, i) => ({
    id: `${slot}${i}`, name: `${slot} player ${i}`, team, equipValue: team === "CT" ? ct : t,
    kills: 0, deaths: 0, assists: 0,
  })),
);
const finish = (tracker, round, now, patch = {}, raw) =>
  tracker.update(frame(round, "", { mapPhase: "gameover", ...patch }), defaults, now, raw);

test("keeps the last complete freeze buy per side and uses only the first live fallback", () => {
  const tracker = new MatchResultsTracker();
  assert.equal(tracker.update(frame(0, "freezetime", { players: roster(800, null) }), defaults, 100), null);
  tracker.update(frame(0, "freezetime", { players: roster(4200, null) }), defaults, 200);
  tracker.update(frame(0, "freezetime", { players: roster(null, null) }), defaults, 300);
  tracker.update(frame(0, "live", { players: roster(3100, 2500) }), defaults, 400);
  tracker.update(frame(0, "live", { players: roster(700, 250) }), defaults, 500);
  tracker.update(frame(1, "live", { players: roster(0, 500).slice(0, 9) }), defaults, 600);
  tracker.update(frame(1, "live", { players: roster(2000, 500) }), defaults, 700);

  const result = finish(tracker, 2, 1000);
  assert.equal(result.durationMs, 900);
  assert.deepEqual(result.economy, [{ round: 1, A: 21000, B: 12500 }, { round: 2, A: 0, B: null }]);
});

test("deduplicates pre-score and post-score round ends and prefers raw reasons", () => {
  const tracker = new MatchResultsTracker();
  tracker.update(frame(0, "live"), defaults, 100);
  tracker.update(frame(0, "over", { winner: "CT", bomb: { state: "defused" } }), defaults, 200);
  tracker.update(frame(1, "over", { winner: "CT" }), defaults, 300, { map: { round_wins: { 1: "ct_win_time" } } });
  tracker.update(frame(1, "freezetime"), defaults, 400);
  tracker.update(frame(1, "over", { winner: "T", bomb: { state: "exploded" } }), defaults, 500);
  const result = finish(tracker, 2, 600, { score: { CT: 1, T: 1 } });
  assert.equal(result.durationMs, null);
  assert.deepEqual(result.rounds, [
    { round: 1, winner: "A", side: "CT", reason: "ct_win_time" },
    { round: 2, winner: "B", side: "T", reason: "t_win_bomb" },
  ]);
  assert.equal(finish(tracker, 2, 5000), result);
});

test("recovers sparse round numbers through halftime and consecutive overtimes", () => {
  const tracker = new MatchResultsTracker();
  const history = { 12: "t_win_bomb", 13: "ct_win_defuse", 24: "ct_win_time", 27: "ct_win_elimination", 28: "t_win_bomb", 33: "t_win_elimination", 34: "ct_win_time" };
  for (const [round, aSide, score] of [
    [12, "T", { CT: 5, T: 6 }], [13, "CT", { CT: 7, T: 5 }],
    [27, "CT", { CT: 13, T: 13 }], [28, "T", { CT: 13, T: 14 }],
    [34, "CT", { CT: 17, T: 16 }],
  ]) {
    tracker.update(frame(round - 1, "live", { score, teamSides: sides(aSide), players: roster(3200, 4600, aSide) }), defaults, round * 100);
  }
  const result = finish(tracker, 34, 5000, { teamSides: sides("CT"), score: { CT: 18, T: 16 } }, { map: { round_wins: history } });
  assert.equal(result.rounds.length, 34);
  assert.deepEqual(result.rounds[0], { round: 1, winner: null, side: null, reason: "unknown" });
  assert.deepEqual(Object.keys(history).map((round) => result.rounds[round - 1].winner), ["A", "A", "A", "A", "A", "A", "A"]);
  assert.deepEqual([12, 13, 28, 34].map((round) => result.economy[round - 1].A), [23000, 16000, 23000, 16000]);
  assert.equal(result.players.find((player) => player.id === "A0").team, "A");
  assert.equal(result.durationMs, null);
});

test("uses a simple score increment only when the side assignment has not changed", () => {
  const tracker = new MatchResultsTracker();
  tracker.update(frame(10, "live", { score: { CT: 6, T: 4 } }), defaults, 100);
  tracker.update(frame(11, "freezetime", { score: { CT: 7, T: 4 } }), defaults, 200);
  tracker.update(frame(12, "freezetime", { score: { CT: 8, T: 4 }, teamSides: sides("T") }), defaults, 300);
  const result = finish(tracker, 12, 400, { score: { CT: 8, T: 4 }, teamSides: sides("T") });
  assert.deepEqual(result.rounds.slice(10), [
    { round: 11, winner: "A", side: "CT", reason: "unknown" },
    { round: 12, winner: null, side: null, reason: "unknown" },
  ]);
});

test("retains freeze sides when halftime roster changes arrive in the round end packet", () => {
  const tracker = new MatchResultsTracker();
  tracker.update(frame(11, "freezetime", { players: roster(4500, 2800) }), defaults, 100);
  tracker.update(frame(12, "over", { teamSides: sides("T"), winner: "CT" }), defaults, 200);
  const result = finish(tracker, 12, 300, { teamSides: sides("T") });
  assert.deepEqual(result.rounds.at(-1), { round: 12, winner: "A", side: "CT", reason: "unknown" });
  assert.deepEqual(result.economy.at(-1), { round: 12, A: 22500, B: 14000 });
});

test("keeps last known map totals when final GSI players disappear or omit fields", () => {
  const tracker = new MatchResultsTracker();
  const gsi = (phase, allplayers) => ({
    map: { name: "de_mirage", phase, round: 10, team_ct: { score: 6 }, team_t: { score: 4 } },
    allplayers,
  });
  const first = gsi("live", {
    stay: { name: "Stay", team: "CT", match_stats: { kills: 9, deaths: 7, assists: 2 } },
    left: { name: "Left", team: "T", match_stats: { kills: 4, deaths: 8, assists: 2 } },
    missing: { name: "Missing", team: "CT" },
  });
  const final = gsi("gameover", {
    stay: { name: "Stay", team: "CT", match_stats: { kills: 10 } },
    zero: { name: "Zero", team: "T", match_stats: { kills: 0, deaths: 0, assists: 0 } },
  });
  for (const [body, time] of [[first, 100], [final, 200]]) {
    const result = tracker.update(normalizeGsi(body, time), defaults, time, body);
    if (body === first) assert.equal(result, null);
    else assert.deepEqual(result.players, [
      { id: "stay", name: "Stay", team: "A", kills: 10, deaths: 7, assists: 2, rating: 1.4 },
      { id: "zero", name: "Zero", team: "B", kills: 0, deaths: 0, assists: 0, rating: 1 },
      { id: "left", name: "Left", team: "B", kills: 4, deaths: 8, assists: 2, rating: 0.7 },
    ]);
  }
});

test("clears map data on warmup, restart, map change and explicit reset", () => {
  const tracker = new MatchResultsTracker();
  tracker.update(frame(0, "freezetime", { players: roster(3000, 2000) }), defaults, 100);
  tracker.update(frame(1, "live"), defaults, 200);
  tracker.update(frame(0, "freezetime", { players: roster(700, 800) }), defaults, 300);
  const restarted = finish(tracker, 1, 400);
  assert.deepEqual(restarted.economy, [{ round: 1, A: 3500, B: 4000 }]);
  assert.equal(restarted.durationMs, 100);

  assert.equal(tracker.update(frame(0, "freezetime", { mapPhase: "warmup", players: roster(3000, 3000) }), defaults, 500), null);
  const afterWarmup = finish(tracker, 1, 600);
  assert.equal(afterWarmup.durationMs, null);
  assert.deepEqual(afterWarmup.players, []);
  const nextMap = finish(tracker, 1, 700, { map: "de_nuke" });
  assert.notEqual(nextMap, afterWarmup);
  tracker.reset();
  assert.notEqual(finish(tracker, 1, 800, { map: "de_nuke" }), nextMap);
});

test("bounds retained rounds and players while keeping real round numbers", () => {
  const tracker = new MatchResultsTracker();
  for (let index = 0; index < 300; index++) {
    const [player] = roster(1000, 1000);
    tracker.update(frame(index, "live", { players: [{ ...player, id: `player-${index}` }] }), defaults, index);
  }
  const result = finish(tracker, 300, 400, {}, { map: { round_wins: { 299: "ct_win_defuse" } } });
  assert.equal(result.rounds.length, 256);
  assert.equal(result.economy[0].round, 45);
  assert.equal(result.rounds.at(-2).reason, "ct_win_defuse");
  assert.equal(result.rounds.at(-1).round, 300);
  assert.equal(result.players.length, 64);
  assert.ok(result.players.some(({ id }) => id === "player-299"));
});

test("provides deterministic previews with varied outcomes, buys and ten players", () => {
  const match = frame(12, "live", { players: roster(1000, 1000, "T"), teamSides: sides("T") });
  const preview = demoMatchResults(match, defaults);
  assert.deepEqual(preview, demoMatchResults(match, defaults));
  assert.ok(preview.durationMs > 0 && preview.rounds.length <= 24);
  assert.equal(preview.rounds.filter(({ winner }) => winner === "A").length, 13);
  assert.ok(new Set(preview.rounds.map(({ reason }) => reason)).size >= 4);
  assert.ok(preview.rounds.every(({ reason, side }) => reason.startsWith(side.toLowerCase())));
  assert.equal(preview.economy.length, preview.rounds.length);
  assert.ok(new Set(preview.economy.map(({ A }) => A)).size > 10);
  assert.equal(new Set(preview.players.map(({ id }) => id)).size, 10);
  assert.equal(preview.players.filter(({ team, id }) => team === "A" && id.startsWith("A")).length, 5);
  assert.ok(new Set(preview.players.map(({ rating }) => rating)).size > 5);
  assert.match(APPROXIMATE_RATING_LABEL, /Approximate/);
  assert.match(APPROXIMATE_RATING_FORMULA, /completed map rounds/);
});
