import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MapSeriesSync,
  currentMapScore,
  mapScoreView,
  normalizeMapName,
  resolveSeriesScore,
  resolveVetoRows,
  stabilizeVeto,
} from "../shared/map-series.mjs";
import { defaults, merge, validateSettings } from "../shared/model.mjs";
import { startServer } from "../server/index.mjs";

const config = () =>
  merge(defaults, {
    teams: {
      A: { name: "ALPHA", short: "ALP" },
      B: { name: "BRAVO", short: "BRV" },
    },
    veto: [
      { map: "Dust2", picker: "BRAVO PICK", score: "", state: "next" },
      { map: "Mirage", picker: "ALPHA PICK", score: "", state: "next" },
      { map: "Nuke", picker: "DECIDER", score: "", state: "next" },
    ],
  });
const frame = (extra = {}) => ({
  map: "workshop/123/de_DUST2",
  phase: "live",
  mapPhase: "live",
  round: 7,
  teamSides: { A: "CT", B: "T" },
  score: { CT: 5, T: 3 },
  ...extra,
});

test("map identities normalize; picker-first display reverses B without rewriting canonical A/B scores", () => {
  assert.equal(normalizeMapName("workshop/123/de_DUST2"), "dust2");
  assert.equal(normalizeMapName("DE_Mirage"), "mirage");
  const settings = config();
  const row = { ...settings.veto[0], score: "13 : 9", state: "complete" };
  assert.deepEqual(mapScoreView(row, settings.teams), {
    picker: "B",
    first: "B",
    score: "9 : 13",
    result: "lost",
  });
  assert.equal(
    mapScoreView({ ...row, score: "9 : 13" }, settings.teams).result,
    "won",
  );
  assert.equal(
    mapScoreView({ ...row, state: "live" }, settings.teams).result,
    "neutral",
  );
  assert.equal(
    mapScoreView({ ...row, resultKnown: false }, settings.teams).result,
    "neutral",
  );
  assert.equal(
    mapScoreView({ ...row, pickerKey: "decider" }, settings.teams).score,
    "13 : 9",
  );
  assert.equal(
    mapScoreView({ ...row, score: "OVERTIME" }, settings.teams).score,
    "OVERTIME",
  );
  const bound = stabilizeVeto(settings);
  settings.teams.B.name = "RENAMED";
  assert.equal(mapScoreView(bound[0], settings.teams).picker, "B");
});

test("automatic current-map scores follow resolved teams through halftime and overtime with no per-packet changes", () => {
  let settings = config();
  const tracker = new MapSeriesSync();
  settings = { ...settings, veto: tracker.update(settings, frame()) };
  assert.equal(settings.veto[0].score, "5 : 3");
  assert.equal(settings.veto[0].state, "live");
  assert.equal(settings.veto[0].resultKnown, false);
  assert.equal(tracker.update(settings, frame()), null);
  assert.equal(
    tracker.update(
      settings,
      frame({ teamSides: { A: "T", B: "CT" }, score: { CT: 3, T: 5 } }),
    ),
    null,
  );
  const overtime = tracker.update(
    settings,
    frame({ teamSides: { A: "T", B: "CT" }, score: { CT: 15, T: 17 } }),
  );
  assert.equal(overtime[0].score, "17 : 15");
  assert.equal(mapScoreView(overtime[0], settings.teams).result, "neutral");
  settings = { ...settings, veto: overtime };
  const completed = tracker.update(
    settings,
    frame({
      phase: "gameover",
      mapPhase: "gameover",
      teamSides: { A: "T", B: "CT" },
      score: { CT: 16, T: 19 },
    }),
  );
  assert.equal(completed[0].state, "complete");
  assert.equal(completed[0].score, "19 : 16");
  assert.equal(mapScoreView(completed[0], settings.teams).result, "lost");
});

test("series wins count confirmed A/B results once and retain the configured fallback", () => {
  const settings = config();
  const completed = (index, score, flags = {}) => ({
    ...settings.veto[index], state: "complete", score, ...flags,
  });
  settings.veto = [
    completed(0, "9 : 13"),
    completed(1, "13 : 5", { action: "ban", pickerKey: "A" }),
    completed(1, "8 : 4", { resultKnown: false }),
    completed(2, "15 : 15"),
  ];
  assert.deepEqual(resolveSeriesScore(settings), { A: 0, B: 1 });
  assert.deepEqual(resolveSeriesScore({ ...settings, mapScoreSync: false }), { A: 1, B: 0 });
  assert.deepEqual(resolveSeriesScore({ ...settings, veto: settings.veto.slice(1) }), { A: 1, B: 0 });
});

test("a reconnect and a stale final during a replay cannot award the same map twice", () => {
  const tracker = new MapSeriesSync();
  let settings = config();
  settings.veto.splice(1, 0, { ...settings.veto[0], map: "Dust II" });
  const finish = frame({ mapPhase: "gameover", phase: "intermission", score: { CT: 9, T: 13 } });
  settings = { ...settings, veto: tracker.update(settings, finish) };
  assert.deepEqual(resolveSeriesScore(settings), { A: 0, B: 1 });

  tracker.reset();
  assert.equal(tracker.update(settings, finish), null);
  settings = { ...settings, veto: tracker.update(settings, frame({ roundIndex: 0, score: { CT: 0, T: 0 } })) };
  assert.equal(settings.veto[1].state, "live");
  assert.equal(tracker.update(settings, finish), null);
  const replayFinal = frame({ mapPhase: "gameover", score: { CT: 13, T: 7 } });
  settings = { ...settings, veto: tracker.update(settings, replayFinal) };
  assert.deepEqual(resolveSeriesScore(settings), { A: 1, B: 1 });
});

test("switching maps keeps history; incomplete departures and replay/reset never invent a result", () => {
  let settings = config();
  const tracker = new MapSeriesSync();
  settings = { ...settings, veto: tracker.update(settings, frame()) };
  const next = tracker.update(
    settings,
    frame({ map: "de_mirage", score: { CT: 0, T: 0 }, phase: "freezetime" }),
  );
  assert.equal(next[0].score, "5 : 3");
  assert.equal(next[0].state, "complete");
  assert.equal(next[0].resultKnown, false);
  assert.equal(mapScoreView(next[0], settings.teams).result, "neutral");
  assert.equal(next[1].score, "0 : 0");
  settings = { ...settings, veto: next };
  assert.equal(
    tracker.update(
      settings,
      frame({ phase: "warmup", score: { CT: 0, T: 0 } }),
    ),
    null,
  );
  assert.equal(
    tracker.update(settings, frame({ score: { CT: 0, T: 0 } })),
    null,
  );
  assert.equal(
    tracker.update({ ...settings, mapScoreSync: false }, frame()),
    null,
  );
  assert.equal(tracker.update(settings, frame({ map: "de_anubis" })), null);
});

test("map automation and stable picker fields validate while legacy custom values remain intact", () => {
  assert.throws(() => validateSettings({ mapScoreSync: "yes" }));
  assert.throws(() =>
    validateSettings({
      veto: [
        {
          map: "X",
          picker: "custom",
          pickerKey: "C",
          score: "",
          state: "next",
        },
      ],
    }),
  );
  const custom = {
    map: "Workshop Custom",
    picker: "CUSTOM TEAM",
    score: "MATCH POINT",
    state: "next",
  };
  assert.deepEqual(validateSettings({ veto: [custom] }).veto, [custom]);
});

test("restart archives another live map, repeated gameover stays on its finished duplicate, and legacy picks bind before renames", () => {
  const tracker = new MapSeriesSync();
  const settings = config();
  settings.veto[1] = { ...settings.veto[1], score: "7 : 5", state: "live" };
  let veto = tracker.update(settings, frame());
  assert.equal(veto[1].state, "complete");
  assert.equal(veto[1].resultKnown, false);
  assert.equal(veto.filter((row) => row.state === "live").length, 1);
  const repeated = {
    ...settings,
    veto: [settings.veto[0], { ...settings.veto[0] }],
  };
  const finish = frame({
    phase: "gameover",
    mapPhase: "gameover",
    score: { CT: 13, T: 9 },
  });
  tracker.reset();
  veto = tracker.update(repeated, finish);
  assert.equal(veto[0].state, "complete");
  assert.equal(veto[1].state, "next");
  assert.equal(tracker.update({ ...repeated, veto }, finish), null);
  const renamed = merge(settings, {
    teams: {
      A: { name: "BRAVO", short: "BRV" },
      B: { name: "ALPHA", short: "ALP" },
    },
  });
  assert.equal(stabilizeVeto(renamed, settings)[0].pickerKey, "B");
});

test("HTTP publishes and persists changed live scores, leaves identical packets unwritten and isolates demo history", async () => {
  const dataDir = fs.mkdtempSync(path.resolve(".local/map-series-node-"));
  const service = await startServer({ port: 32224, dataDir });
  const base = `http://127.0.0.1:${service.port}`;
  const ids = ["76561198000000001", "76561198000000002"];
  const request = async (route, body, method = "POST") => {
    const res = await fetch(base + route, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await res.json();
    assert.ok(res.ok, JSON.stringify(result));
    return result;
  };
  const state = () => request("/api/state", undefined, "GET");
  try {
    await request(
      "/api/settings",
      {
        ...config(),
        teams: {
          A: { ...config().teams.A, roster: [ids[0]] },
          B: { ...config().teams.B, roster: [ids[1]] },
        },
      },
      "PATCH",
    );
    const packet = {
      provider: { appid: 730 },
      auth: {
        token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
      },
      map: {
        name: "de_dust2",
        phase: "live",
        round: 6,
        team_ct: { name: "ALPHA", score: 5 },
        team_t: { name: "BRAVO", score: 3 },
      },
      round: { phase: "live" },
      phase_countdowns: { phase: "live", phase_ends_in: 90 },
      allplayers: {
        [ids[0]]: { team: "CT", state: { health: 100 } },
        [ids[1]]: { team: "T", state: { health: 100 } },
      },
    };
    await request("/gsi", packet);
    let current = await state();
    assert.equal(current.settings.veto[0].score, "5 : 3");
    assert.equal(current.match.mapSeries[0].score, "5 : 3");
    const stamp = fs.statSync(path.join(dataDir, "settings.json")).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 25));
    for (let i = 0; i < 5; i++) await request("/gsi", packet);
    assert.equal(
      fs.statSync(path.join(dataDir, "settings.json")).mtimeMs,
      stamp,
    );
    packet.map.round = 12;
    packet.map.team_ct = { name: "BRAVO", score: 3 };
    packet.map.team_t = { name: "ALPHA", score: 5 };
    packet.allplayers[ids[0]].team = "T";
    packet.allplayers[ids[1]].team = "CT";
    packet.phase_countdowns.phase = "freezetime";
    await request("/gsi", packet);
    current = await state();
    assert.deepEqual(current.match.teamSides, { A: "T", B: "CT" });
    assert.equal(current.settings.veto[0].score, "5 : 3");
    const history = structuredClone(current.settings.veto);
    await request("/api/mode", { mode: "demo" });
    current = await state();
    assert.deepEqual(current.settings.veto, history);
    assert.ok(
      current.match.mapSeries.some(
        (row) => row.map === "Mirage" && row.state === "live",
      ),
    );
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"))).veto,
      history,
    );
    await request("/api/mode", { mode: "live" });
    assert.deepEqual((await state()).settings.veto, history);
  } finally {
    await service.close();
  }
});

test("banned maps never become live or hide the playable row for the same map", () => {
  const settings = config();
  const ban = {
    ...settings.veto[0],
    action: "ban",
    pickerKey: "A",
    state: "live",
  };
  settings.veto.unshift(ban);
  settings.broadcast.scene = "veto";
  assert.doesNotThrow(() => validateSettings(settings));
  const tracker = new MapSeriesSync();
  const live = tracker.update(settings, frame());
  assert.deepEqual(live[0], ban);
  assert.equal(live[1].state, "live");
  assert.equal(live[1].score, "5 : 3");
  assert.equal(
    new MapSeriesSync().update({ ...settings, veto: [ban] }, frame()),
    null,
  );
  const current = {
    ...settings,
    teams: { ...settings.teams, B: { ...settings.teams.B, name: "RENAMED" } },
  };
  current.veto = [
    ban,
    { ...settings.veto[1], pickerKey: "A" },
    settings.veto[3],
    settings.veto[2],
  ];
  const shown = resolveVetoRows(current, { mapSeries: live });
  assert.deepEqual(
    shown.map((row) => row.map),
    ["Dust2", "Dust2", "Nuke", "Mirage"],
  );
  assert.equal(shown[1].pickerKey, "A");
  assert.equal(shown[1].score, "5 : 3");
  assert.equal(shown[2].state, "next");
});

test("GSI finalizes valid scores, holds partial scores and ignores a cached final on configuration import", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-series-final-"));
  const service = await startServer({ port: 0, dataDir });
  t.after(async () => { await service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  service.importUserConfiguration(config());
  const client = scoreClient(service, dataDir);
  const sendDust = (phase, CT, T) => client.send("de_dust2", phase, CT, T);

  await sendDust("live", 9, 12);
  await sendDust("gameover", undefined, 13);
  let { match, settings } = await client.state();
  assert.deepEqual(currentMapScore(settings, match), [9, 12]);
  assert.equal(match.mapSeries[0].state, "live");

  await sendDust("gameover", 9, 13);
  ({ settings, match } = await client.state());
  assert.deepEqual(resolveSeriesScore(settings, match), { A: 0, B: 1 });
  assert.deepEqual(currentMapScore(settings, match), [9, 13]);
  assert.equal(settings.veto[0].state, "complete");

  service.importUserConfiguration(config());
  await sendDust("gameover", 9, 13);
  ({ settings, match } = await client.state());
  assert.equal(settings.veto[0].state, "next");
  assert.equal(match.mapSeries[0].score, "");

  await client.send("de_mirage", "live", 2, 0);
  await sendDust("gameover", 9, 13);
  ({ settings, match } = await client.state());
  assert.equal(settings.veto[1].state, "live");
  assert.equal(settings.veto[0].state, "next");
});

test("read-only settings show live and final scores without rewriting the workspace document", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-series-readonly-"));
  const settingsPath = path.join(dataDir, "settings.json");
  const original = JSON.stringify({ ...config(), schemaVersion: 100 }) + "\n";
  fs.writeFileSync(settingsPath, original);
  const service = await startServer({ port: 0, dataDir });
  t.after(async () => { await service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const client = scoreClient(service, dataDir);
  await client.send("de_dust2", "live", 8, 11);
  await client.send("de_dust2", "gameover", 8, 13);
  await client.send("de_mirage", "live", 0, 0);
  const { settings, match, status } = await client.state();
  assert.equal(status.settingsReadOnly, true);
  assert.equal(settings.veto[0].score, "");
  assert.equal(match.mapSeries[0].score, "8 : 13");
  assert.equal(match.mapSeries[1].state, "live");
  assert.deepEqual(resolveSeriesScore(settings, match), { A: 0, B: 1 });
  assert.equal(fs.readFileSync(settingsPath, "utf8"), original);
});

function scoreClient(service, dataDir) {
  const base = `http://127.0.0.1:${service.port}`;
  const token = fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim();
  return {
    state: async () => (await fetch(base + "/api/state")).json(),
    async send(name, phase, CT, T) {
      const response = await fetch(base + "/gsi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          auth: { token },
          provider: { appid: 730 },
          map: {
            name, phase, round: (CT || 0) + (T || 0),
            team_ct: { name: "ALPHA", score: CT },
            team_t: { name: "BRAVO", score: T },
          },
        }),
      });
      assert.ok(response.ok, await response.text());
    },
  };
}
