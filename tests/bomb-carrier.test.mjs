import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  BombCarrierResolver,
  resolveBombCarrier,
} from "../shared/bomb-carrier.mjs";
import { normalizeGsi } from "../shared/model.mjs";

const ids = ["76561198000000101", "76561198000000102"];
const raw = ({
  state = "carried",
  owner = "0",
  inventory = [ids[0]],
  phase = "freezetime",
  round = 0,
  bomb = true,
  position = null,
} = {}) => ({
  map: { name: "de_mirage", round, phase: "live" },
  round: { phase },
  phase_countdowns: { phase },
  allplayers: Object.fromEntries(
    ids.map((id) => [
      id,
      {
        team: "T",
        state: { health: 100 },
        weapons: inventory.includes(id)
          ? { weapon_1: { name: "weapon_c4", type: "C4", state: "holstered" } }
          : {},
      },
    ]),
  ),
  ...(bomb ? { bomb: { state, player: owner, position } } : {}),
});
const frame = (options) => normalizeGsi(raw(options));

test("first-packet carried placeholders and absent owners fall back to the unique living SteamID inventory", () => {
  for (const owner of ["0", "-1", "", "null", "unknown", "76561198000000999"])
    assert.equal(resolveBombCarrier(frame({ owner })), ids[0]);
  assert.equal(resolveBombCarrier(frame({ bomb: false })), ids[0]);
  assert.equal(
    resolveBombCarrier(frame({ state: "unavailable", owner: "0" })),
    ids[0],
  );
  assert.equal(frame({ owner: "-1" }).bomb.player, "");
  const current = frame({ owner: ids[1], inventory: [] });
  assert.equal(resolveBombCarrier(current), ids[1]);
  current.players[1].hp = 0;
  assert.equal(resolveBombCarrier(current), null);
});

test("no inventory, two possible inventories, dead holders and round over cannot create a guessed red ring", () => {
  assert.equal(resolveBombCarrier(frame({ inventory: [] })), null);
  assert.equal(resolveBombCarrier(frame({ inventory: ids })), null);
  const dead = frame();
  dead.players[0].hp = 0;
  assert.equal(resolveBombCarrier(dead), null);
  assert.equal(
    resolveBombCarrier({ ...frame({ phase: "over" }), bombCarrier: ids[0] }),
    null,
  );
});

test("warmup to first freeze accepts a late inventory packet without letting stale terminal C4 data hide the carrier", () => {
  for (const state of ["planted", "defusing", "defused", "exploded"]) {
    const tracker = new BombCarrierResolver();
    tracker.apply(
      frame({ state, phase: "warmup", inventory: [], position: [100, 200, 0] }),
    );
    assert.equal(
      tracker.apply(frame({ state, inventory: [], position: [100, 200, 0] }))
        .bombCarrier,
      null,
    );
    const current = tracker.apply(frame({ state, position: [100, 200, 0] }));
    assert.equal(current.bombCarrier, ids[0]);
    assert.equal(resolveBombCarrier(current), ids[0]);
    assert.equal(
      tracker.apply(frame({ state, phase: "live", position: [100, 200, 0] }))
        .bombCarrier,
      ids[0],
    );
    assert.equal(
      tracker.apply(frame({ state: "carried", phase: "live" })).bombCarrier,
      ids[0],
    );
    assert.equal(
      tracker.apply(
        frame({ state: "planted", phase: "bomb", position: [400, 500, 0] }),
      ).bombCarrier,
      null,
    );
  }
});

test("a current ground drop remains authoritative despite lagging inventory or a briefly missing bomb component", () => {
  const tracker = new BombCarrierResolver();
  assert.equal(tracker.apply(frame()).bombCarrier, ids[0]);
  assert.equal(
    tracker.apply(frame({ state: "dropped", position: [300, 400, 0] }))
      .bombCarrier,
    null,
  );
  assert.equal(tracker.apply(frame({ bomb: false })).bombCarrier, null);
  const blocked = tracker.apply(frame({ bomb: false }));
  assert.equal(resolveBombCarrier(blocked), null);
  tracker.apply(
    frame({ state: "dropped", inventory: [], position: [300, 400, 0] }),
  );
  assert.equal(tracker.apply(frame({ bomb: false })).bombCarrier, ids[0]);
  assert.equal(
    tracker.apply(frame({ state: "planting", owner: "-1" })).bombCarrier,
    ids[0],
  );
});

test("an unchanged prior-round drop cannot hide a freshly assigned inventory, but a new positioned drop clears it", () => {
  const tracker = new BombCarrierResolver();
  tracker.apply(
    frame({
      round: 1,
      phase: "over",
      state: "dropped",
      inventory: [],
      owner: ids[1],
      position: [300, 400, 0],
    }),
  );
  const next = tracker.apply(
    frame({ round: 2, state: "dropped", owner: "0", position: [300, 400, 0] }),
  );
  assert.equal(next.bombCarrier, ids[0]);
  assert.equal(
    tracker.apply(
      frame({
        round: 2,
        phase: "live",
        state: "dropped",
        position: [300, 400, 0],
      }),
    ).bombCarrier,
    ids[0],
  );
  assert.equal(
    tracker.apply(
      frame({
        round: 2,
        phase: "live",
        state: "dropped",
        position: [330, 400, 0],
      }),
    ).bombCarrier,
    null,
  );
  tracker.reset();
  assert.equal(
    tracker.apply(frame({ state: "dropped", position: [300, 400, 0] }))
      .bombCarrier,
    null,
  );
});

test("carrier enrichment does not alter the raw bomb fuse or defuse information", () => {
  const tracker = new BombCarrierResolver();
  const original = frame({
    state: "defusing",
    phase: "defuse",
    owner: ids[1],
    inventory: [],
  });
  original.bomb.countdown = 4.9;
  original.bomb.explosionEndsAt = 123456;
  original.bomb.explosionDuration = 40;
  assert.deepEqual(tracker.apply(original).bomb, original.bomb);
  assert.equal(tracker.apply(original).bombCarrier, null);
});

test("changing the GSI provider or resetting the mode cannot retain a former game's ground-block latch", () => {
  const tracker = new BombCarrierResolver();
  const dropped = {
    ...frame({ state: "dropped", phase: "live", position: [300, 400, 0] }),
    providerId: ids[0],
  };
  tracker.apply(dropped);
  assert.equal(
    tracker.apply({
      ...frame({ phase: "live", bomb: false }),
      providerId: ids[0],
    }).bombCarrier,
    null,
  );
  assert.equal(
    tracker.apply({
      ...frame({ phase: "live", bomb: false }),
      providerId: ids[1],
    }).bombCarrier,
    ids[0],
  );
  tracker.apply(dropped);
  tracker.reset();
  assert.equal(tracker.apply(frame({ bomb: false })).bombCarrier, ids[0]);
});

const captured = JSON.parse(
  fs.readFileSync(
    new URL("./fixtures/c4-attached-dropped-v2210.json", import.meta.url),
    "utf8",
  ),
).frames;
const capturedHolder = "76561199999999902";
test("captured first-round dropped C4 attached to slot zero is carried on the first packet and throughout movement", () => {
  const tracker = new BombCarrierResolver();
  for (const frame of captured) {
    assert.equal(frame.bomb.state, "dropped");
    assert.equal(resolveBombCarrier(frame), capturedHolder);
    const enriched = tracker.apply(frame);
    assert.equal(enriched.bombCarrier, capturedHolder);
    assert.equal(resolveBombCarrier(enriched), capturedHolder);
    assert.equal(
      new BombCarrierResolver().apply(frame).bombCarrier,
      capturedHolder,
    );
    assert.deepEqual(enriched.bomb, frame.bomb);
  }
});

test("a nearby or ground dropped bomb, wrong owner, missing coordinates and post-plant states cannot use attachment evidence", () => {
  for (const change of [
    (frame) => (frame.bomb.position[0] += 24),
    (frame) => (frame.bomb.position[2] -= 36),
    (frame) => (frame.bomb.position = null),
    (frame) => (frame.bomb.player = frame.players[0].id),
    (frame) => (frame.players.find((p) => p.id === capturedHolder).hp = 0),
    (frame) => frame.players[0].weapons.push({ name: "c4", type: "C4" }),
    ...["planted", "defusing", "defused", "exploded"].map(
      (state) => (frame) => (frame.bomb.state = state),
    ),
  ]) {
    const current = structuredClone(captured[0]);
    change(current);
    assert.equal(new BombCarrierResolver().apply(current).bombCarrier, null);
    assert.equal(resolveBombCarrier(current), null);
  }
});

test("an attached pseudo-drop does not latch ground state; a real detach clears immediately even with stale inventory", () => {
  const tracker = new BombCarrierResolver();
  const first = structuredClone(captured[0]);
  assert.equal(tracker.apply(first).bombCarrier, capturedHolder);
  const missing = structuredClone(first);
  missing.bomb = null;
  assert.equal(tracker.apply(missing).bombCarrier, capturedHolder);
  const detached = structuredClone(first);
  detached.bomb.position[0] += 24;
  assert.equal(tracker.apply(detached).bombCarrier, null);
  assert.equal(tracker.apply(missing).bombCarrier, null);
  const pickup = structuredClone(captured[1]);
  assert.equal(tracker.apply(pickup).bombCarrier, capturedHolder);
  const planted = structuredClone(pickup);
  planted.bomb.state = "planted";
  assert.equal(tracker.apply(planted).bombCarrier, null);
});
