import test from "node:test";
import assert from "node:assert/strict";
import { BombClock } from "../shared/bomb-clock.mjs";
const packet = (state, countdown, now, extra = {}) => ({
  map: "de_mirage",
  round: 8,
  roundState: "live",
  phase: "bomb",
  clockAt: now,
  countdown,
  bomb: { state, countdown },
  ...extra,
});
test("defuse packets cannot replace the independent C4 explosion deadline", () => {
  const clock = new BombClock();
  assert.equal(
    clock.apply(packet("planted", 40, 1000)).bomb.explosionEndsAt,
    41000,
  );
  const defusing = clock.apply(
    packet("defusing", 5, 11000, { phase: "defuse" }),
  );
  assert.equal(defusing.bomb.explosionEndsAt, 41000);
  assert.equal(defusing.bomb.countdown, 5);
  assert.equal(
    clock.apply(packet("defusing", 3, 13000, { phase: "defuse" })).bomb
      .explosionEndsAt,
    41000,
  );
  assert.equal(
    clock.apply(packet("planted", 28, 13000)).bomb.explosionEndsAt,
    41000,
  );
  assert.equal(
    clock.apply(packet("defusing", 10, 15000, { phase: "defuse" })).bomb
      .explosionEndsAt,
    41000,
  );
});
test("a short missing component and a trailing kit countdown cannot restart C4", () => {
  const clock = new BombClock();
  clock.apply(packet("planted", 30, 0));
  clock.apply(packet("defusing", 5, 1000, { phase: "defuse" }));
  clock.apply({ ...packet("planted", 0, 1050), bomb: null });
  assert.equal(
    clock.apply(packet("planted", 4, 1100)).bomb.explosionEndsAt,
    30000,
  );
  assert.equal(
    clock.apply(packet("planted", 28.8, 1200)).bomb.explosionEndsAt,
    30000,
  );
});
test("joining during defuse only uses a confirmed independent explosion clock", () => {
  const unknown = new BombClock().apply(
    packet("defusing", 5, 1000, { phase: "defuse" }),
  );
  assert.equal(unknown.bomb.explosionEndsAt, 0);
  assert.equal(unknown.bomb.explosionEstimated, true);
  const known = new BombClock().apply(
    packet("defusing", 5, 1000, { countdown: 26 }),
  );
  assert.equal(known.bomb.explosionEndsAt, 27000);
});
test("defused, exploded and a new round clear the saved deadline", () => {
  for (const state of ["defused", "exploded", "carried"]) {
    const clock = new BombClock();
    clock.apply(packet("planted", 40, 0));
    assert.equal(clock.apply(packet(state, 0, 1000)).bomb.explosionEndsAt, 0);
  }
  const clock = new BombClock();
  clock.apply(packet("planted", 40, 0));
  assert.equal(
    clock.apply(packet("defusing", 5, 1000, { round: 9, phase: "defuse" })).bomb
      .explosionEndsAt,
    0,
  );
});

test("technical pause freezes C4 time and repeated enriched packets cannot extend it twice", () => {
  const clock = new BombClock();
  clock.apply(packet("planted", 30, 1000));
  let paused = clock.apply(packet("planted", 30, 11000, { phase: "paused" }));
  assert.equal(paused.bomb.explosionEndsAt, 41000);
  for (let i = 0; i < 4; i++) paused = clock.apply(paused);
  assert.equal(paused.bomb.explosionEndsAt, 41000);
  assert.equal(
    clock.apply(packet("planted", 30, 21000, { phase: "timeout_ct" })).bomb
      .explosionEndsAt,
    51000,
  );
  const resumed = clock.apply(packet("planted", 30, 31000));
  assert.equal(resumed.bomb.explosionEndsAt, 61000);
  assert.equal(clock.apply(resumed).bomb.explosionEndsAt, 61000);
  assert.equal(
    clock.apply(packet("planted", 29, 32000)).bomb.explosionEndsAt,
    61000,
  );
});

test("pause during defuse freezes the C4 fuse without treating kit time as explosion time", () => {
  const clock = new BombClock();
  clock.apply(packet("planted", 40, 1000));
  assert.equal(
    clock.apply(packet("defusing", 5, 11000, { phase: "paused" })).bomb
      .explosionEndsAt,
    41000,
  );
  assert.equal(
    clock.apply(packet("defusing", 3, 21000, { phase: "paused" })).bomb
      .explosionEndsAt,
    51000,
  );
  assert.equal(
    clock.apply(packet("defusing", 2, 31000, { phase: "defuse" })).bomb
      .explosionEndsAt,
    61000,
  );
  assert.equal(
    clock.apply(packet("planted", 29, 32000)).bomb.explosionEndsAt,
    61000,
  );
  const unknown = new BombClock().apply(
    packet("defusing", 5, 1000, { phase: "paused" }),
  );
  assert.equal(unknown.bomb.explosionEndsAt, 0);
});

test("a paused missing bomb component preserves remaining time and a new round clears it", () => {
  const clock = new BombClock();
  clock.apply(packet("planted", 30, 0));
  clock.apply({
    ...packet("planted", 0, 10000, { phase: "paused" }),
    bomb: null,
  });
  clock.apply({
    ...packet("planted", 0, 20000, { phase: "paused" }),
    bomb: null,
  });
  assert.equal(
    clock.apply(packet("defusing", 5, 30000, { phase: "defuse" })).bomb
      .explosionEndsAt,
    50000,
  );
  assert.equal(
    clock.apply(packet("defusing", 5, 31000, { round: 9, phase: "defuse" }))
      .bomb.explosionEndsAt,
    0,
  );
});
