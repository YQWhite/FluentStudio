import test from "node:test";
import assert from "node:assert/strict";
import { normalizeKill } from "../server/events.mjs";
const attacker = "76561198000000001",
  victim = "76561198000000002";
const frame = {
  players: [
    { id: attacker, name: "SAME", team: "CT" },
    { id: victim, name: "SAME", team: "T" },
  ],
};
test("exact kill events require known SteamIDs rather than ambiguous identical names", () => {
  const event = normalizeKill(
    {
      id: "test",
      attackerSteamId: attacker,
      victimSteamId: victim,
      weapon: "ak47",
      headshot: true,
    },
    frame,
    { now: 1000 },
  );
  assert.equal(event.attacker.id, attacker);
  assert.equal(event.victim.id, victim);
  assert.equal(event.expiresAt, 7500);
  assert.equal(event.headshot, true);
  assert.throws(() =>
    normalizeKill(
      { attackerSteamId: "SAME", victimSteamId: victim, weapon: "ak47" },
      frame,
    ),
  );
  assert.throws(() =>
    normalizeKill(
      { attackerSteamId: attacker, victimSteamId: victim, weapon: "../weapon" },
      frame,
    ),
  );
  assert.throws(() =>
    normalizeKill(
      {
        attackerSteamId: attacker,
        victimSteamId: "76561198000000003",
        weapon: "ak47",
      },
      frame,
    ),
  );
});
