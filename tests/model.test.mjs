import test from "node:test";
import assert from "node:assert/strict";
import {
  defaults,
  merge,
  normalizeGsi,
  validateSettings,
} from "../shared/model.mjs";
import { project, unproject } from "../shared/radar-math.mjs";
import { demoFrame } from "../server/demo.mjs";
test("world-to-radar uses bottom-left origin and correct vertical split", () => {
  const meta = {
    resolution: 5,
    offset: { x: 2000, y: 3000 },
    splits: [
      { bounds: { top: -400, bottom: -1000 }, offset: { x: 0, y: -46 } },
    ],
  };
  const pos = unproject([0.3, 0.4], meta, 0);
  const p = project(pos, meta);
  assert.ok(Math.abs(p[0] - 0.3) < 1e-9);
  assert.ok(Math.abs(p[1] - 0.4) < 1e-9);
  assert.ok(Math.abs(project([pos[0], pos[1], -500], meta)[1] - 0.86) < 1e-9);
});
test("GSI clears missing players and grenades and ignores invalid positions", () => {
  const frame = normalizeGsi(
    {
      map: { name: "workshop/123/de_nuke", round: 18, team_ct: { score: 11 } },
      allplayers: {
        x: {
          name: "Player",
          team: "CT",
          state: { smoked: 220, flashed: 64, burning: 16 },
          position: "NaN, 3, 4",
          weapons: { a: { name: "weapon_awp", state: "active", ammo_clip: 4 } },
        },
      },
    },
    100,
  );
  assert.equal(frame.map, "de_nuke");
  assert.equal(frame.round, 19);
  assert.equal(frame.players[0].position, null);
  assert.equal(frame.players[0].smoked, 220);
  assert.equal(frame.players[0].flashed, 64);
  assert.equal(frame.players[0].burning, 16);
  assert.equal(frame.players[0].weapons[0].name, "awp");
  assert.equal(frame.players[0].weapons[0].id, "a");
  assert.equal(frame.clockAt, 100);
  assert.deepEqual(normalizeGsi({}).players, []);
  assert.deepEqual(normalizeGsi({}).grenades, []);
});

test("GSI grenade placeholders are not new owners and omitted ages remain distinguishable from a real zero", () => {
  const packet = {
    grenades: Object.fromEntries(
      ["0", "-1", "null", "undefined", "", "76561198000000001"].map(
        (owner, index) => [String(index), { type: "smoke", owner }],
      ),
    ),
  };
  const frame = normalizeGsi(packet);
  assert.deepEqual(
    frame.grenades.map((g) => g.owner),
    ["", "", "", "", "", "76561198000000001"],
  );
  assert.ok(
    frame.grenades.every((g) => !g.lifetimeKnown && !g.effecttimeKnown),
  );
  packet.grenades["0"].lifetime = 0;
  packet.grenades["0"].effecttime = 0;
  assert.equal(normalizeGsi(packet).grenades[0].lifetimeKnown, true);
  assert.equal(normalizeGsi(packet).grenades[0].effecttimeKnown, true);
  assert.equal(
    normalizeGsi({ allplayers: { dead: { state: { health: 0 } } } }).players[0]
      .teamKnown,
    false,
  );
});
test("blindness falls back to focused GSI state without overriding explicit player values", () => {
  const packet = {
    player: { steamid: "observed", state: { flashed: 210 } },
    allplayers: {
      observed: { state: { health: 100 } },
      other: { state: { health: 100 } },
    },
  };
  const values = () =>
    Object.fromEntries(
      normalizeGsi(packet).players.map((p) => [p.id, p.flashed]),
    );
  assert.deepEqual(values(), { observed: 210, other: 0 });
  packet.allplayers.observed.state.flashed = 0;
  assert.deepEqual(values(), { observed: 0, other: 0 });
  packet.allplayers.observed.state.flashed = 512;
  assert.equal(values().observed, 255);
  packet.allplayers.observed.state.flashed = "invalid";
  assert.equal(values().observed, 0);
});
test("settings validation rejects invalid renderer settings and prototype pollution", () => {
  assert.throws(() => validateSettings({ radar: { fps: 300 } }));
  assert.throws(() =>
    validateSettings({ output: { width: 8192, height: 4320 } }),
  );
  assert.throws(() => validateSettings({ teams: { A: { side: "T" } } }));
  assert.equal(merge(defaults, { radar: { fps: 15 } }).radar.effects, true);
  merge({}, JSON.parse('{"__proto__":{"polluted":true}}'));
  assert.equal({}.polluted, undefined);
});
test("demo stress mode exercises bounded smoke and inferno with ten players", () => {
  const frame = demoFrame(1, "stress");
  assert.equal(frame.players.length, 10);
  assert.equal(frame.grenades.length, 40);
  assert.equal(frame.players.filter((p) => p.hp > 0).length, 8);
  assert.equal(demoFrame(1, "bomb").bomb.state, "planted");
  assert.equal(demoFrame(1, "pause").phase, "timeout_t");
});

test("overtime simulation has freeze, player losses, the round winner and a following round", () => {
  const rules = { ...defaults.matchRules, regulationHalf: 15, overtimeHalf: 2 };
  const demo = tick => demoFrame(tick, "overtime", defaults.teams, rules);
  const freeze = demo(0);
  assert.equal(freeze.round, 31);
  assert.equal(freeze.phase, "freezetime");
  assert.deepEqual(freeze.score, { CT: 15, T: 15 });
  assert.equal(freeze.players.filter(p => p.hp > 0).length, 10);
  const live = demo(190);
  assert.equal(live.phase, "live");
  assert.equal(live.players.filter(p => p.hp > 0).length, 8);
  const finished = demo(210);
  assert.equal(finished.roundState, "over");
  assert.equal(finished.score[finished.winner], 16);
  assert.equal(finished.players.filter(p => p.team !== finished.winner && p.hp > 0).length, 0);
  const next = demo(240);
  assert.equal(next.round, 32);
  assert.equal(next.phase, "freezetime");
  assert.deepEqual(next.score, finished.score);
});
