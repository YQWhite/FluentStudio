import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";
import {
  defaults,
  merge,
  normalizeGsi,
  validateSettings,
} from "../shared/model.mjs";
import {
  TeamSideResolver,
  resolveTeams,
  sideSwapCount,
  ruleSides,
} from "../shared/match-rules.mjs";

const settings = (patch = {}) => merge(structuredClone(defaults), patch);
const opposite = (side) => (side === "CT" ? "T" : "CT");
const players = (a = "CT") =>
  ["A", "B"].flatMap((slot) =>
    Array.from({ length: 5 }, (_, i) => ({
      id: `${slot}${i + 1}`,
      team: slot === "A" ? a : opposite(a),
      hp: 100,
    })),
  );
const frame = (index = 0, patch = {}) => ({
  map: "de_mirage",
  round: index + 1,
  roundIndex: index,
  mapPhase: "live",
  phase: "live",
  roundState: "live",
  score: { CT: 0, T: 0 },
  players: [],
  teamNames: { CT: "", T: "" },
  ...patch,
});

test("MR12 regulation and consecutive MR3 overtimes swap at halftime, not each OT start", () => {
  const rules = defaults.matchRules;
  const indices = [0, 11, 12, 23, 24, 26, 27, 29, 30, 32, 33, 35, 36, 38, 39];
  assert.deepEqual(
    indices.map((i) => sideSwapCount(i, rules)),
    [0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4],
  );
  assert.deepEqual(
    indices.map((i) => ruleSides(defaults, frame(i)).A),
    [
      "CT",
      "CT",
      "T",
      "T",
      "T",
      "T",
      "CT",
      "CT",
      "CT",
      "CT",
      "T",
      "T",
      "T",
      "T",
      "CT",
    ],
  );
  assert.equal(
    ruleSides(
      settings({ matchRules: { regulationHalf: 15, overtimeHalf: 5 } }),
      frame(15),
    ).A,
    "T",
  );
  assert.equal(
    ruleSides(
      settings({ matchRules: { regulationHalf: 15, overtimeHalf: 5 } }),
      frame(35),
    ).A,
    "CT",
  );
});

test("configured SteamID rosters resolve current side ahead of names and round arithmetic", () => {
  const config = settings({
    teams: { A: { roster: ["A1", "A2"] }, B: { roster: ["B1", "B2"] } },
  });
  const resolver = new TeamSideResolver();
  const current = resolver.resolve(
    config,
    frame(0, {
      players: players("T"),
      teamNames: { CT: config.teams.A.name, T: config.teams.B.name },
    }),
  );
  assert.deepEqual(current.teamSides, { A: "T", B: "CT" });
  assert.equal(current.teamSideSource, "roster");
  const teams = resolveTeams(config, current);
  assert.equal(teams.A.name, config.teams.A.name);
  assert.equal(teams.A.logo, config.teams.A.logo);
  assert.equal(teams.A.color, config.teams.A.color);
  assert.equal(teams.A.side, "T");
});

test("live SteamID membership follows halftime and repeated overtime changes without swapping identities", () => {
  const resolver = new TeamSideResolver();
  resolver.resolve(defaults, frame(11, { players: players() }));
  for (const [index, side] of [
    [12, "T"],
    [24, "T"],
    [27, "CT"],
    [30, "CT"],
    [33, "T"],
    [36, "T"],
  ]) {
    const current = resolver.resolve(
      defaults,
      frame(index, { players: players(side) }),
    );
    assert.deepEqual(current.teamSides, { A: side, B: opposite(side) });
    assert.equal(current.teamSideSource, "tracked");
  }
  assert.equal(resolver.members.A.has("A1"), true);
  assert.equal(resolver.members.B.has("A1"), false);
});

test("GSI names establish mid-match identity and missing packets retain the observed baseline", () => {
  const resolver = new TeamSideResolver();
  const current = resolver.resolve(
    defaults,
    frame(18, {
      players: players("CT"),
      teamNames: { CT: "G2 eSports", T: "Falcons" },
    }),
  );
  assert.equal(current.teamSides.A, "CT");
  assert.equal(current.teamSideSource, "gsi-name");
  assert.equal(resolver.resolve(defaults, frame(19)).teamSides.A, "CT");
  assert.equal(resolver.resolve(defaults, frame(24)).teamSides.A, "CT");
  // If no players are present during the next swap, rules apply relative to the
  // confirmed assignment, instead of overwriting it with an assumed opening.
  assert.equal(resolver.resolve(defaults, frame(27)).teamSides.A, "T");
});

test("confirmed SteamID membership outranks stale GSI team names during a side switch", () => {
  const resolver = new TeamSideResolver();
  const staleNames = { CT: "G2 eSports", T: "Falcons" };
  resolver.resolve(
    defaults,
    frame(11, { players: players("CT"), teamNames: staleNames }),
  );
  const switched = resolver.resolve(
    defaults,
    frame(12, { players: players("T"), teamNames: staleNames }),
  );
  assert.deepEqual(switched.teamSides, { A: "T", B: "CT" });
  assert.equal(switched.teamSideSource, "tracked");
});

test("rule-guessed members cannot overrule later real names and are replaced when confirmed", () => {
  const resolver = new TeamSideResolver();
  assert.equal(
    resolver.resolve(defaults, frame(18, { players: players("CT") })).teamSides
      .A,
    "T",
  );
  assert.equal(resolver.membersConfirmed, false);
  const confirmed = resolver.resolve(
    defaults,
    frame(19, {
      players: players("CT"),
      teamNames: { CT: "G2", T: "Falcons" },
    }),
  );
  assert.equal(confirmed.teamSides.A, "CT");
  assert.equal(confirmed.teamSideSource, "gsi-name");
  assert.equal(resolver.members.A.has("A1"), true);
  assert.equal(resolver.members.A.has("B1"), false);
  const switched = resolver.resolve(
    defaults,
    frame(20, { players: players("T"), teamNames: { CT: "G2", T: "Falcons" } }),
  );
  assert.equal(switched.teamSides.A, "T");
  resolver.resolve(
    defaults,
    frame(0, { phase: "warmup", players: players("T") }),
  );
  assert.equal(resolver.membersConfirmed, false);
});

test("round-over score changes do not pre-empt the next freeze and scores are never a side clock", () => {
  const resolver = new TeamSideResolver();
  assert.equal(resolver.resolve(defaults, frame(11)).teamSides.A, "CT");
  assert.equal(
    resolver.resolve(
      defaults,
      frame(11, { roundState: "over", score: { CT: 8, T: 4 } }),
    ).teamSides.A,
    "CT",
  );
  assert.equal(
    resolver.resolve(
      defaults,
      frame(12, { roundState: "over", score: { CT: 8, T: 4 } }),
    ).teamSides.A,
    "CT",
  );
  assert.equal(
    resolver.resolve(defaults, frame(12, { phase: "freezetime" })).teamSides.A,
    "T",
  );
  assert.equal(
    resolver.resolve(defaults, frame(13, { score: { CT: 99, T: 99 } }))
      .teamSides.A,
    "T",
  );
});

test("conflicting roster sides and ambiguous team names hold a coherent assignment", () => {
  const config = settings({
    teams: { A: { roster: ["A1"] }, B: { roster: ["B1"] } },
  });
  const resolver = new TeamSideResolver();
  resolver.resolve(config, frame(0, { players: players() }));
  const conflict = resolver.resolve(
    config,
    frame(12, {
      players: [
        { id: "A1", team: "CT" },
        { id: "B1", team: "CT" },
      ],
    }),
  );
  assert.deepEqual(conflict.teamSides, { A: "CT", B: "T" });
  assert.equal(conflict.teamSideSource, "conflict-hold");
  const aliases = settings({
    teams: {
      A: { name: "Same", short: "SAME" },
      B: { name: "Same", short: "SAME" },
    },
  });
  const ambiguous = new TeamSideResolver().resolve(
    aliases,
    frame(0, { teamNames: { CT: "Same", T: "Same" } }),
  );
  assert.equal(ambiguous.teamSideSource, "rules");
});

test("manual mode, warmup, map resets and configuration changes cannot leak prior side identities", () => {
  const resolver = new TeamSideResolver();
  resolver.resolve(defaults, frame(18, { players: players("T") }));
  assert.equal(
    resolver.resolve(defaults, frame(0, { map: "de_nuke" })).teamSides.A,
    "CT",
  );
  resolver.resolve(
    defaults,
    frame(0, { phase: "warmup", players: players("T") }),
  );
  assert.equal(resolver.members.A.size, 0);
  resolver.resolve(
    defaults,
    frame(0, {
      phase: "warmup",
      teamNames: { CT: "Falcons", T: "G2" },
    }),
  );
  assert.equal(resolver.resolve(defaults, frame(0)).teamSides.A, "CT");
  const manual = settings({ matchRules: { autoSides: false } });
  const current = resolver.resolve(
    manual,
    frame(27, { players: players("T") }),
  );
  assert.equal(current.teamSideSource, "manual");
  assert.deepEqual(current.teamSides, { A: "CT", B: "T" });
  assert.equal(
    resolveTeams(manual, { ...current, teamSides: { A: "T", B: "CT" } }).A.side,
    "CT",
  );
});

test("normalization preserves round phase, GSI team names and explicit grenade event fields", () => {
  const current = normalizeGsi({
    map: {
      round: 12,
      phase: "live",
      team_ct: { name: "Falcons" },
      team_t: { name: "G2" },
    },
    round: { phase: "over" },
    grenades: {
      a: { velocity: "1,2,3", exploded: true },
      b: { detonated: "true" },
    },
  });
  assert.equal(current.roundIndex, 12);
  assert.equal(current.mapPhase, "live");
  assert.equal(current.roundState, "over");
  assert.deepEqual(current.teamNames, { CT: "Falcons", T: "G2" });
  assert.deepEqual(current.grenades[0].velocity, [1, 2, 3]);
  assert.equal(current.grenades[0].detonated, true);
  assert.equal(current.grenades[1].detonated, false);
});

test("BO1/3/5, side rules and sponsor carousel settings validate and reject unsafe inputs", () => {
  for (const bestOf of [1, 3, 5])
    assert.equal(
      validateSettings({ matchRules: { bestOf } }).matchRules.bestOf,
      bestOf,
    );
  assert.throws(() => validateSettings({ matchRules: { bestOf: 2 } }));
  assert.throws(() => validateSettings({ matchRules: { autoSides: "yes" } }));
  assert.throws(() => validateSettings({ matchRules: { regulationHalf: 0 } }));
  assert.throws(() => validateSettings({ matchRules: { overtimeHalf: 1.5 } }));
  const sponsor = {
    id: "sponsor-1",
    name: "Local Sponsor",
    image: "/uploads/abc.png",
  };
  assert.equal(
    validateSettings({ sponsors: { items: [{ ...sponsor, image: "" }] } })
      .sponsors.items[0].image,
    "",
  );
  assert.equal(
    validateSettings({
      sponsors: { enabled: true, interval: 8, items: [sponsor] },
    }).sponsors.items.length,
    1,
  );
  for (const image of [
    "https://remote/x.png",
    "/uploads/../gsi-config",
    "/assets/%2e%2e/x",
    "/uploads/a.png?x=1",
    "/uploads/evil\\file.png",
  ])
    assert.throws(() =>
      validateSettings({ sponsors: { items: [{ ...sponsor, image }] } }),
    );
  assert.throws(() => validateSettings({ sponsors: { interval: 2 } }));
  assert.throws(() =>
    validateSettings({ sponsors: { items: [sponsor, sponsor] } }),
  );
});

test("server publishes the same resolved identities and BO settings to every fresh consumer", async () => {
  const dataDir = fs.mkdtempSync(path.resolve(".local/team-rules-"));
  const service = await startServer({ port: 0, dataDir });
  const base = `http://127.0.0.1:${service.port}`;
  const request = async (route, body, method = "POST") => {
    const response = await fetch(base + route, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok);
    return response.json();
  };
  try {
    const config = await (await fetch(base + "/api/gsi-config")).text();
    const token = /"token" "([a-f0-9]+)"/.exec(config)[1];
    await request(
      "/api/settings",
      {
        teams: { A: { roster: ["A1", "A2"] }, B: { roster: ["B1", "B2"] } },
        matchRules: { bestOf: 5 },
        sponsors: {
          enabled: true,
          interval: 12,
          items: [
            {
              id: "local",
              name: "Sponsor",
              image: "/assets/marks/fluent-white.svg",
            },
          ],
        },
      },
      "PATCH",
    );
    const send = (index, a) =>
      request("/gsi", {
        provider: {},
        auth: { token },
        map: {
          name: "de_mirage",
          round: index,
          phase: "live",
          team_ct: { score: 4 },
          team_t: { score: 8 },
        },
        round: { phase: "live" },
        phase_countdowns: { phase: "freezetime", phase_ends_in: 15 },
        allplayers: Object.fromEntries(
          players(a).map((p) => [
            p.id,
            { team: p.team, state: { health: 100 } },
          ]),
        ),
      });
    await send(11, "CT");
    await send(12, "T");
    let state = await (await fetch(base + "/api/state")).json();
    assert.deepEqual(state.match.teamSides, { A: "T", B: "CT" });
    assert.equal(state.match.teamSideSource, "roster");
    assert.equal(state.match.score[state.match.teamSides.A], 8);
    assert.equal(state.settings.matchRules.bestOf, 5);
    assert.equal(state.settings.sponsors.items[0].id, "local");
    await request("/api/mode", { mode: "demo" });
    state = await (await fetch(base + "/api/state")).json();
    assert.deepEqual(state.match.teamSides, { A: "CT", B: "T" });
    await request("/api/mode", { mode: "live" });
    await send(0, "CT");
    state = await (await fetch(base + "/api/state")).json();
    assert.deepEqual(state.match.teamSides, { A: "CT", B: "T" });
  } finally {
    await service.close();
  }
});
