import test from "node:test";
import assert from "node:assert/strict";
import { publicGsi, gsiFromMatch } from "../shared/gsi-fields.mjs";
import { demoFrame } from "../server/demo.mjs";
import { defaults } from "../shared/model.mjs";

test("raw GSI publication strips authentication and change history", () => {
  const raw = { auth: { token: "secret" }, previously: { auth: { token: "secret" } }, added: {}, player: { state: { health: 87 } }, extra: { custom: true } };
  assert.deepEqual(publicGsi(raw), { player: raw.player, extra: raw.extra });
  assert.equal(raw.auth.token, "secret");
});
test("editor/demo GSI exposes observed identity and Valve health/weapon paths", () => {
  const frame = demoFrame(15, "normal", defaults.teams);
  const raw = gsiFromMatch(frame);
  assert.equal(raw.player.name, frame.players.find((p) => p.id === frame.observed).name);
  assert.equal(raw.player.state.health, frame.players.find((p) => p.id === frame.observed).hp);
  assert.equal(Object.keys(raw.allplayers).length, 10);
  assert.equal(raw.map.name, frame.map);
  assert.equal(raw.auth, undefined);
});
