import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { defaults } from "../shared/model.mjs";
import {
  validateTournament,
  validateTournaments,
  mergeTournamentDocument,
  generateTournamentMatches,
  tournamentStandings,
  nextTournamentMatch,
  changedTournamentDocument,
  updateTournamentFeedBaseline,
} from "../shared/tournaments.mjs";
import {
  captureLayout,
  applyLayoutConfiguration,
} from "../shared/layout-library.mjs";
import {
  validateMatchData,
  buildMatchImport,
} from "../server/match-data-import.mjs";
import { createTournamentManager } from "../server/tournaments.mjs";
import { startServer } from "../server/index.mjs";
import { createTournamentSource } from "../examples/tournament-source/api.mjs";
const sid = (index) => "76561198000000" + String(index).padStart(3, "0");
const fixture = () => ({
  id: "cup-one",
  name: "Test Cup",
  stages: [{ id: "playoffs", name: "Playoffs", format: "single-elimination" }],
  teams: ["a", "b", "c", "d"].map((id, index) => ({
    id,
    name: id.toUpperCase(),
    roster: [sid(index + 1)],
  })),
  players: [1, 2, 3, 4].map((index) => ({ steamId: sid(index) })),
  matches: [
    {
      id: "semi-1",
      stageId: "playoffs",
      teamAId: "a",
      teamBId: "b",
      bestOf: 3,
    },
    {
      id: "semi-2",
      stageId: "playoffs",
      teamAId: "c",
      teamBId: "d",
      bestOf: 3,
    },
    {
      id: "final",
      stageId: "playoffs",
      sourceA: { matchId: "semi-1", outcome: "winner" },
      sourceB: { matchId: "semi-2", outcome: "winner" },
    },
  ],
});
function temporary(t) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "fluent-tournament-"),
  );
  t.after(() => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith("fluent-tournament-"));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}
function manager(t, options = {}) {
  const directory = temporary(t);
  let settings = structuredClone(defaults);
  const service = createTournamentManager({
    directory,
    uploadDir: path.join(directory, "uploads"),
    getSettings: () => settings,
    applySettings: (next) => {
      settings = next;
    },
    ...options,
  });
  t.after(() => service.close());
  return { service, settings: () => settings, directory };
}
test("creating events is isolated from the selected event and update IDs and revisions are enforced", (t) => {
  const m = manager(t, { now: () => 1000 });
  m.service.save(fixture());
  const first = structuredClone(m.settings().tournaments.items[0]);
  m.service.save({ id: "cup-two", name: "Second" }, first.updatedAt, { mode: "create" });
  assert.deepEqual(m.settings().tournaments.items[0], first);
  assert.deepEqual(m.settings().tournaments.items[1].matches, []);
  assert.throws(() => m.service.save({ id: first.id }, first.updatedAt, { mode: "create" }), /已存在/);
  assert.deepEqual(m.settings().tournaments.items[0], first);
  assert.throws(() => m.service.save({ ...first, id: "renamed" }, first.updatedAt, { mode: "update", originalId: first.id }), /ID 不可更改/);
  m.service.save({ ...first, name: "Edited" }, first.updatedAt, { mode: "update", originalId: first.id });
  assert.throws(() => m.service.save(first, first.updatedAt, { mode: "update", originalId: first.id }), /已被其他操作修改/);
  // Even legacy events with an empty timestamp cannot be overwritten through creation.
  m.settings().tournaments = validateTournaments({ version: 1, items: [{ id: "legacy" }] });
  const legacy = structuredClone(m.settings().tournaments);
  assert.throws(() => m.service.save({ id: "legacy" }, "", { mode: "create" }), /已存在/);
  assert.deepEqual(m.settings().tournaments, legacy);
});
test("score corrections recalculate advancement; explicit adjudications need a winner and reason", (t) => {
  const m = manager(t);
  m.service.save(fixture());
  m.service.manualResult("cup-one", { matchId: "semi-1", scoreA: 2, scoreB: 1 });
  m.service.manualResult("cup-one", { matchId: "semi-1", scoreA: 1, scoreB: 2, winnerId: "a" });
  let cup = m.settings().tournaments.items[0];
  assert.equal(cup.matches[0].winnerId, "b");
  assert.equal(cup.matches[2].teamAId, "b");
  assert.equal(tournamentStandings(cup).find(row => row.teamId === "b").points, 3);
  m.service.manualResult("cup-one", { matchId: "semi-1", scoreA: 1, scoreB: 1, winnerId: "b" });
  assert.equal(m.settings().tournaments.items[0].matches[0].winnerId, "");
  const adjudication = { matchId: "semi-1", scoreA: 0, scoreB: 2, winnerId: "a", resultMode: "adjudication" };
  assert.throws(() => m.service.manualResult("cup-one", adjudication), /裁决原因/);
  m.service.manualResult("cup-one", { ...adjudication, resultReason: "B 队弃权" });
  cup = m.settings().tournaments.items[0];
  assert.equal(cup.matches[0].winnerId, "a");
  assert.equal(cup.matches[0].resultReason, "B 队弃权");
  assert.equal(cup.matches[2].teamAId, "a");
  m.service.manualResult("cup-one", { matchId: "semi-2", scoreA: 2, scoreB: 0 });
  m.service.manualResult("cup-one", { matchId: "final", scoreA: 0, scoreB: 0, status: "live" });
  const before = structuredClone(m.settings().tournaments);
  assert.throws(() => m.service.manualResult("cup-one", { matchId: "semi-1", scoreA: 0, scoreB: 2 }), /下游/);
  assert.deepEqual(m.settings().tournaments, before);
});
test("late results retain their captured binding and cannot attach to a reloaded fixture or another scope", (t) => {
  let scope = "personal";
  const m = manager(t, { scope: () => scope, now: () => 1000 });
  m.service.save(fixture());
  m.service.load("cup-one", "semi-1");
  const captured = m.service.binding();
  const report = { reportId: "late-map", matchId: "provider-id", generatedAt: new Date().toISOString(), competition: {},
    map: { name: "Mirage", score: { A: 13, B: 8 } }, teams: [] };
  m.service.load("cup-one", "semi-1", { reload: true });
  m.service.onReport(report, captured);
  assert.equal(m.settings().tournaments.items[0].matches[0].mapResults.length, 0);
  assert.match(m.service.snapshot().warnings[0], /绑定已切换/);
  const reloaded = m.service.binding();
  scope = "team";
  m.service.onReport(report, reloaded);
  assert.equal(m.settings().tournaments.items[0].matches[0].mapResults.length, 0);
  scope = "personal";
  m.service.onReport(report, reloaded);
  assert.equal(m.settings().tournaments.items[0].matches[0].mapResults.length, 1);
  assert.equal(report.matchId, "provider-id");
});
test("status polling reuses a validated tournament revision and refreshes after settings replacement", (t) => {
  const m = manager(t);
  m.service.save(fixture()); m.service.load("cup-one", "semi-1");
  let reads = 0;
  const replaced = structuredClone(m.settings().tournaments);
  Object.defineProperty(replaced.items[0], "name", { enumerable: true, get() { reads++; return "Replacement"; } });
  m.settings().tournaments = replaced;
  m.service.snapshot(); const initial = reads;
  assert.ok(initial > 0);
  for (let i = 0; i < 100; i++) m.service.snapshot();
  assert.equal(reads, initial, "polling must not revalidate or serialize the collection");
  m.settings().tournaments = structuredClone(replaced);
  for (const match of m.settings().tournaments.items[0].matches.slice(1)) match.status = "cancelled";
  assert.equal(m.service.snapshot().next, null);
});
test("minimal tournament documents omit every optional block and merge later blocks by identity", () => {
  let value = mergeTournamentDocument(null, {
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup",
  });
  assert.equal(value.name, "cup");
  assert.deepEqual(value.matches, []);
  value = mergeTournamentDocument(value, {
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup",
    teams: [{ id: "a", name: "Alpha" }],
    matches: [{ id: "m1" }, { id: "m2" }],
  });
  value = mergeTournamentDocument(value, {
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup",
    teams: null,
    matches: [{ id: "m1", name: "Opening", veto: [] }],
  });
  assert.equal(value.matches.length, 2);
  assert.equal(value.teams[0].name, "Alpha");
  assert.equal(value.matches[0].name, "Opening");
  assert.equal(value.matches[0].bestOf, 3);
  assert.equal(value.teams[0].logo, "");
  assert.equal(value.teams[0].short, "Alpha");
  value = mergeTournamentDocument(value, {
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup",
    matches: [{ id: "m2", deleted: true }],
  });
  assert.equal(value.matches.length, 1);
});
test("invalid identifiers, duplicate entries, unsafe data and circular advancement reject atomically", () => {
  assert.throws(() => validateTournament({ id: "" }));
  assert.throws(() =>
    validateTournament({ id: "cup", teams: [{ id: "a" }, { id: "a" }] }),
  );
  assert.throws(() =>
    validateTournament({
      id: "cup",
      players: [{ steamId: 76561198000000001 }],
    }),
  );
  assert.throws(() =>
    validateTournament({
      id: "cup",
      matches: [{ id: "m", teamAId: "a", teamBId: "a" }],
    }),
  );
  assert.throws(() =>
    mergeTournamentDocument(
      null,
      JSON.parse(
        '{"format":"fluent-tournament-data","version":1,"tournamentId":"cup","__proto__":{}}',
      ),
    ),
  );
  assert.throws(
    () =>
      validateTournament({
        id: "cup",
        matches: [
          { id: "a", sourceA: { matchId: "b", outcome: "winner" } },
          { id: "b", sourceA: { matchId: "a", outcome: "winner" } },
        ],
      }),
    /循环/,
  );
});
test("one-click loading builds independent sides, preserves UI and clears missing previous-match BP and coaches", (t) => {
  const m = manager(t);
  m.service.save(fixture());
  const before = m.settings();
  m.service.load("cup-one", "semi-1");
  const loaded = m.settings();
  assert.equal(loaded.event, "Test Cup");
  assert.equal(loaded.teams.A.name, "A");
  assert.equal(loaded.teams.B.name, "B");
  assert.equal(loaded.teams.A.side, "CT");
  assert.equal(loaded.teams.B.side, "T");
  assert.equal(loaded.teams.A.series, 0);
  assert.deepEqual(loaded.veto, []);
  assert.deepEqual(loaded.teams.A.roster, [sid(1)]);
  assert.equal(loaded.broadcast.coaches.A.steamId, "");
  assert.deepEqual(loaded.canvas, before.canvas);
  assert.deepEqual(loaded.output, before.output);
  assert.equal(m.service.binding().matchId, "semi-1");
  assert.equal(m.service.binding().tournamentId, "cup-one");
  assert.throws(() => m.service.load("cup-one", "final"), /队伍尚未确定/);
});
test("series uses one match ID for all maps and advances only after the deciding win", (t) => {
  const m = manager(t);
  m.service.save(fixture());
  m.service.load("cup-one", "semi-1");
  const result = (id, map, scoreA, scoreB) => ({
    id,
    map,
    scoreA,
    scoreB,
    players: [],
  });
  m.service.recordMap("cup-one", "semi-1", result("report-1", "Mirage", 13, 8));
  let cup = m.settings().tournaments.items[0];
  assert.equal(cup.matches[0].status, "live");
  assert.equal(cup.matches[2].teamAId, "");
  m.service.recordMap("cup-one", "semi-1", result("report-1", "Mirage", 13, 8));
  assert.equal(
    m.settings().tournaments.items[0].matches[0].mapResults.length,
    1,
  );
  m.service.recordMap("cup-one", "semi-1", result("report-2", "Nuke", 13, 10));
  cup = m.settings().tournaments.items[0];
  assert.equal(cup.matches[0].status, "finished");
  assert.equal(cup.matches[0].scoreA, 2);
  assert.equal(cup.matches[2].teamAId, "a");
  assert.equal(m.service.binding().matchId, "semi-1");
  m.service.manualResult("cup-one", {
    matchId: "semi-2",
    scoreA: 0,
    scoreB: 2,
    winnerId: "d",
  });
  m.service.load("cup-one", "final");
  assert.equal(m.settings().teams.B.name, "D");
  m.service.manualResult("cup-one", {
    matchId: "final",
    scoreA: 1,
    scoreB: 0,
    winnerId: "a",
    status: "live",
  });
  assert.throws(
    () =>
      m.service.manualResult("cup-one", {
        matchId: "semi-1",
        scoreA: 0,
        scoreB: 2,
        winnerId: "b",
      }),
    /下游/,
  );
});
test("live play blocks switching; background sync changes only cached fixtures and schedules a pending selection", async (t) => {
  let live = false;
  const m = manager(t, { matchActive: () => live });
  m.service.save(fixture());
  m.service.load("cup-one", "semi-1");
  live = true;
  const names = structuredClone(m.settings().teams);
  await m.service.importDocument({
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup-one",
    teams: [{ id: "a", name: "REMOTE RENAMED" }],
    broadcastMatchId: "semi-2",
  });
  assert.deepEqual(m.settings().teams, names);
  assert.equal(m.service.binding().matchId, "semi-1");
  assert.throws(() => m.service.load("cup-one", "semi-2"), /正在进行/);
  assert.equal(
    m.service.follow("cup-one", "semi-2").pendingSelection.matchId,
    "semi-2",
  );
});
test("a tournament logo supplies a missing sponsor image without replacing local branding", (t) => {
  const m = manager(t);
  m.service.save({ ...fixture(), logo: "/assets/logos/g2.webp" });
  m.settings().broadcast.sponsorLogo = "/assets/logos/falcons.webp";
  m.service.load("cup-one", "semi-1");
  assert.equal(m.settings().broadcast.sponsorLogo, "/assets/logos/falcons.webp");
  m.service.unload();
  m.settings().broadcast.sponsorLogo = "";
  m.service.load("cup-one", "semi-1");
  assert.equal(m.settings().broadcast.sponsorLogo, "/assets/logos/g2.webp");
});
test("active match stays local to the account and scope, persists across restart, and unloading suppresses legacy bindings", (t) => {
  let owner = "one",
    scope = "space-a";
  const m = manager(t, { identity: () => owner, scope: () => scope });
  m.service.save(fixture());
  m.service.load("cup-one", "semi-1");
  scope = "space-b";
  assert.equal(m.service.binding(), null);
  scope = "space-a";
  assert.equal(m.service.binding().matchId, "semi-1");
  owner = "two";
  assert.equal(m.service.binding(), null);
  owner = "one";
  assert.equal(m.service.binding().matchId, "semi-1");
  m.service.unload();
  assert.equal(m.service.binding().matchId, "");
  assert.equal(m.service.snapshot().active, null);
});
test("optional remote image failure uses placeholders; missing blocks keep existing data", async (t) => {
  const m = manager(t, {
    fetchImpl: async () => new Response("missing", { status: 404 }),
  });
  await m.service.importDocument({
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup",
    teams: [{ id: "a", logo: "https://example.test/missing.png" }],
  });
  assert.equal(m.settings().tournaments.items[0].teams[0].logo, "");
  assert.equal(m.service.snapshot().warnings.length, 1);
});
test("single elimination handles byes and round robin includes each pair exactly once", () => {
  const value = validateTournament({ ...fixture(), matches: [] });
  const single = generateTournamentMatches(value, "playoffs", ["a", "b", "c"]);
  assert.equal(single.matches.length, 2);
  const groups = validateTournament({
    ...value,
    stages: [{ id: "group", format: "round-robin" }],
  });
  const roundRobin = generateTournamentMatches(groups, "group", [
    "a",
    "b",
    "c",
    "d",
  ]);
  assert.equal(roundRobin.matches.length, 6);
  assert.equal(
    new Set(
      roundRobin.matches.map((row) =>
        [row.teamAId, row.teamBId].sort().join(":"),
      ),
    ).size,
    6,
  );
  assert.throws(
    () => generateTournamentMatches(roundRobin, "group", ["a", "b"]),
    /已有比赛/,
  );
});
test("standings count only completed matches; next fixture is scoped by stream", () => {
  const cup = validateTournament({
    ...fixture(),
    matches: [
      {
        id: "one",
        teamAId: "a",
        teamBId: "b",
        scoreA: 2,
        scoreB: 0,
        status: "finished",
        winnerId: "a",
      },
      { id: "two", teamAId: "b", teamBId: "c", streamId: "other", order: 0 },
      { id: "three", teamAId: "c", teamBId: "d", order: 2 },
    ],
  });
  assert.equal(tournamentStandings(cup)[0].teamId, "a");
  assert.equal(tournamentStandings(cup)[0].points, 3);
  assert.equal(nextTournamentMatch(cup, "one").id, "three");
});
test("UI scheme snapshots never overwrite the tournament collection", () => {
  const settings = structuredClone(defaults);
  settings.tournaments = validateTournaments({
    version: 1,
    items: [fixture()],
  });
  const layout = captureLayout(settings);
  assert.equal(layout.tournaments, undefined);
  assert.deepEqual(
    applyLayoutConfiguration(settings, layout).tournaments,
    settings.tournaments,
  );
});
test("single-match feeds accept optional null blocks and missing player names without deleting existing settings", () => {
  const input = validateMatchData({
    format: "fluent-match-data",
    version: 1,
    matchId: "minimal",
    settings: null,
    teams: null,
    veto: null,
    players: [{ steamId: sid(1), avatar: null }],
  });
  const next = buildMatchImport(structuredClone(defaults), input).settings;
  assert.equal(next.library.players[0].name, sid(1));
  assert.deepEqual(next.veto, defaults.veto);
  assert.equal(
    validateMatchData({
      format: "fluent-match-data",
      version: 1,
      matchId: "metadata-only",
    }).matchId,
    "metadata-only",
  );
});
test("real API imports, loads and links both push IDs while preserving single-match pull compatibility", async (t) => {
  const directory = temporary(t),
    service = await startServer({ port: 0, dataDir: directory });
  t.after(() => service.close());
  const call = async (route, method = "GET", body) => {
    const response = await fetch(
      `http://127.0.0.1:${service.port}/api/` + route,
      {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return { status: response.status, body: await response.json() };
  };
  const { id, ...data } = fixture();
  const imported = await call("tournaments/import", "POST", {
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: id,
    ...data,
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const loaded = await call("tournaments/cup-one/load", "POST", {
    matchId: "semi-1",
  });
  assert.equal(loaded.status, 200, JSON.stringify(loaded.body));
  assert.equal((await call("result-push")).body.effectiveMatchId, "semi-1");
  assert.equal((await call("realtime-push")).body.effectiveMatchId, "semi-1");
  await call("tournaments/unload", "POST", {});
  assert.equal((await call("result-push")).body.effectiveMatchId, "");
  const saved = await call("settings");
  assert.equal(saved.body.tournaments.items.length, 1);
});

test("provider deltas preserve manual positions and partial baselines reject duplicate IDs and unsafe fields", () => {
  const first = {
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup",
    stages: [
      {
        id: "single",
        format: "single-elimination",
        diagramPositions: [{ id: "m", x: 25, y: 60 }],
      },
    ],
    matches: [{ id: "m", stageId: "single", teamAId: "a", teamBId: "b" }],
  };
  const baseline = updateTournamentFeedBaseline(null, first);
  const local = mergeTournamentDocument(null, first);
  local.stages[0].diagramPositions[0].x = 400;
  local.matches[0].teamAId = "c";
  const delta = changedTournamentDocument(baseline, {
    ...first,
    name: "Updated title",
  });
  const changed = mergeTournamentDocument(local, delta);
  assert.equal(changed.name, "Updated title");
  assert.equal(changed.stages[0].diagramPositions[0].x, 400);
  assert.equal(changed.matches[0].teamAId, "c");
  assert.throws(
    () =>
      changedTournamentDocument(baseline, {
        ...first,
        matches: [{ id: "m" }, { id: "m" }],
      }),
    /重复/,
  );
  assert.throws(
    () =>
      changedTournamentDocument(
        baseline,
        JSON.parse(
          '{"format":"fluent-tournament-data","version":1,"tournamentId":"cup","__proto__":{}}',
        ),
      ),
    /不安全/,
  );
  const partial = updateTournamentFeedBaseline(baseline, {
    format: first.format,
    version: 1,
    tournamentId: "cup",
    matches: [{ id: "m", name: "Renamed" }],
  });
  assert.equal(partial.matches[0].teamBId, "b");
  assert.equal(partial.stages.length, 1);
});
test("background refresh retains local results; newer explicit website corrections may replace them", async (t) => {
  const m = manager(t);
  m.service.save(fixture());
  m.service.recordMap("cup-one", "semi-1", {
    id: "map-one",
    map: "Mirage",
    scoreA: 13,
    scoreB: 4,
    players: [],
  });
  const remote = {
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup-one",
    matches: [{ id: "semi-1", scoreA: 0, scoreB: 0, status: "scheduled" }],
  };
  await m.service.importDocument(remote, { preserveResults: true });
  assert.equal(m.settings().tournaments.items[0].matches[0].scoreA, 1);
  await m.service.importDocument(
    {
      ...remote,
      matches: [
        {
          id: "semi-1",
          scoreA: 0,
          scoreB: 1,
          status: "live",
          mapResults: [],
          resultUpdatedAt: "2099-01-01T00:00:00Z",
        },
      ],
    },
    { preserveResults: true },
  );
  assert.equal(m.settings().tournaments.items[0].matches[0].scoreB, 1);
});
test("resumed series keep existing map wins and explicitly reloading applies new cached roster data", async (t) => {
  const m = manager(t);
  const input = fixture();
  input.matches[0].scoreA = 1;
  m.service.save(input);
  m.service.load("cup-one", "semi-1");
  await m.service.importDocument({
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "cup-one",
    teams: [{ id: "a", name: "Renamed A" }],
  });
  assert.equal(m.settings().teams.A.name, "A");
  m.service.load("cup-one", "semi-1", { reload: true, force: true });
  assert.equal(m.settings().teams.A.name, "Renamed A");
  m.service.recordMap("cup-one", "semi-1", {
    id: "next-map",
    map: "Nuke",
    scoreA: 13,
    scoreB: 10,
    players: [],
  });
  assert.equal(m.settings().tournaments.items[0].matches[0].scoreA, 2);
  assert.equal(m.settings().tournaments.items[0].matches[0].status, "finished");
});
test("missing round metrics stay null; diagram fields and duplicate seeded opponents validate", () => {
  const cup = validateTournament({
    id: "cup",
    teams: [{ id: "a" }, { id: "b" }],
    matches: [
      {
        id: "m",
        mapResults: [
          {
            id: "r",
            map: "Nuke",
            scoreA: 13,
            scoreB: 10,
            players: [{ steamId: sid(1), team: "A" }],
          },
        ],
      },
    ],
  });
  assert.equal(cup.matches[0].mapResults[0].players[0].damage, null);
  assert.equal(cup.matches[0].scoreA, 1);
  assert.equal(cup.stages[0].id, "default");
  assert.throws(
    () =>
      validateTournament({
        id: "cup",
        stages: [
          { id: "single", diagramPositions: [{ id: "m", x: -1, y: 5 }] },
        ],
      }),
    /坐标/,
  );
  assert.throws(
    () =>
      validateTournament({
        id: "cup",
        stages: [{ id: "single", format: "single-elimination" }],
        matches: [
          { id: "m1", stageId: "single", round: 1, teamAId: "a", teamBId: "b" },
          { id: "m2", stageId: "single", round: 1, teamAId: "a", teamBId: "c" },
        ],
      }),
    /重复安排/,
  );
});
test("single match pulls can omit the player block while providing roster and coach identifiers", () => {
  const input = validateMatchData({
    format: "fluent-match-data",
    version: 1,
    teams: {
      A: {
        id: "team-new-a",
        name: "New A",
        short: "A",
        roster: [sid(1)],
        coachSteamId: sid(2),
      },
    },
  });
  const next = buildMatchImport(structuredClone(defaults), input).settings;
  assert.equal(
    next.library.players.find((row) => row.steamId === sid(1)).name,
    sid(1),
  );
  assert.equal(
    next.library.players.find((row) => row.steamId === sid(2)).isCoach,
    true,
  );
});
test("website example authenticates and selects fixtures; automatic pulls preserve manual diagram positions across restart", async (t) => {
  const directory = temporary(t),
    filename = path.join(directory, "tournament.json"),
    { id, ...data } = fixture();
  fs.writeFileSync(
    filename,
    JSON.stringify({
      format: "fluent-tournament-data",
      version: 1,
      tournamentId: id,
      ...data,
      broadcastMatchId: "semi-1",
    }),
  );
  const source = createTournamentSource({
    filename,
    token: "test-source-token",
  });
  source.listen(0, "127.0.0.1");
  await once(source, "listening");
  t.after(() => new Promise((resolve) => source.close(resolve)));
  const endpoint = `http://127.0.0.1:${source.address().port}/api/tournaments/${id}`;
  assert.equal((await fetch(endpoint)).status, 401);
  let service = await startServer({
    port: 0,
    dataDir: path.join(directory, "client"),
  });
  t.after(() => service.close());
  service.dataSource.configure({
    sourceType: "tournament",
    tournamentId: id,
    url: endpoint,
    token: "test-source-token",
    followBroadcastMatch: true,
  });
  let result = await service.dataSource.pull();
  assert.equal(result.phase, "success", result.error);
  assert.equal(service.tournaments.binding().matchId, "semi-1");
  const settings = service.getSettings(),
    cup = structuredClone(settings.tournaments.items[0]);
  cup.stages[0].diagramPositions = [{ id: "semi-1", x: 450, y: 75 }];
  service.tournaments.save(cup, cup.updatedAt);
  result = await service.dataSource.pull({ force: false });
  assert.equal(result.phase, "success", result.error);
  assert.equal(
    service.getSettings().tournaments.items[0].stages[0].diagramPositions[0].x,
    450,
  );
  await service.close();
  service = await startServer({
    port: 0,
    dataDir: path.join(directory, "client"),
  });
  result = await service.dataSource.pull({ force: false });
  assert.equal(result.phase, "success", result.error);
  assert.equal(
    service.getSettings().tournaments.items[0].stages[0].diagramPositions[0].x,
    450,
  );
  const selected = await fetch(endpoint + "/selection", {
    method: "POST",
    headers: {
      Authorization: "Bearer test-source-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ broadcastMatchId: "semi-2", nextMatchId: "final" }),
  });
  assert.equal(selected.status, 200);
  await service.dataSource.pull({ force: false });
  assert.equal(service.tournaments.binding().matchId, "semi-2");
});
