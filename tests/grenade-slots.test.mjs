import test from "node:test";
import assert from "node:assert/strict";
import { GrenadeSlots } from "../shared/grenade-slots.mjs";
const grenade = (id, name, active = false, ammo = 1, reserve = 0) => ({
  id,
  name,
  type: "Grenade",
  active,
  ammo,
  reserve,
});
const lit = (slots) =>
  slots.filter((slot) => slot.active).map((slot) => slot.instance);

test("distinct flash weapon keys highlight exactly the held entity, even when the second one is first held", () => {
  const tracker = new GrenadeSlots();
  let slots = tracker.update(
    [grenade("w4", "flashbang"), grenade("w5", "flashbang", true)],
    "round:player",
  );
  assert.deepEqual(lit(slots), ["w5:0"]);
  slots = tracker.update(
    [grenade("w5", "flashbang"), grenade("w4", "flashbang", true)],
    "round:player",
  );
  assert.deepEqual(lit(slots), ["w4:0"]);
  slots = tracker.update(
    [grenade("w4", "flashbang", true), grenade("w5", "flashbang", true)],
    "round:player",
  );
  assert.deepEqual(lit(slots), ["w4:0"]);
  slots = tracker.update(
    [grenade("w4", "flashbang", false, 2), grenade("w5", "flashbang", true, 2)],
    "round:player",
  );
  assert.equal(
    slots.length,
    2,
    "Distinct entities must not double-count a duplicated aggregate ammo field",
  );
  assert.deepEqual(lit(slots), ["w5:0"]);
});

test("counted flash units survive a throw without permanently marking the first logical unit", () => {
  const tracker = new GrenadeSlots();
  let slots = tracker.update(
    [grenade("w4", "flashbang", true, 2)],
    "round:player",
  );
  assert.deepEqual(lit(slots), ["w4:0"]);
  assert.equal(slots.length, 2);
  slots = tracker.update(
    [grenade("w4", "flashbang", false, 1)],
    "round:player",
  );
  assert.deepEqual(
    slots.map((slot) => slot.instance),
    ["w4:1"],
  );
  assert.deepEqual(lit(slots), []);
  slots = tracker.update([grenade("w4", "flashbang", true, 1)], "round:player");
  assert.deepEqual(lit(slots), ["w4:1"]);
  slots = tracker.update(
    [grenade("w4", "flashbang", true, 2)],
    "next-round:player",
  );
  assert.deepEqual(lit(slots), ["w4:0"]);
});

test("putting a grenade away does not consume it; clip/reserve count and player context remain isolated", () => {
  const tracker = new GrenadeSlots();
  const first = tracker.update([grenade("w", "flashbang", true, 1, 1)], "p1");
  tracker.update([grenade("w", "flashbang", false, 1, 1)], "p1");
  assert.deepEqual(
    lit(tracker.update([grenade("w", "flashbang", true, 1, 1)], "p1")),
    lit(first),
  );
  assert.deepEqual(
    lit(tracker.update([grenade("w", "flashbang", true, 1)], "p2")),
    ["w:0"],
  );
  tracker.update([], "p2");
  assert.deepEqual(
    lit(tracker.update([grenade("w", "flashbang", true)], "p2")),
    ["w:0"],
  );
});

test("all grenade kinds use one active slot and retain HE/fire/smoke/flash display order", () => {
  const tracker = new GrenadeSlots();
  const weapons = [
    grenade("f", "flashbang"),
    grenade("s", "smokegrenade"),
    grenade("m", "molotov"),
    grenade("h", "hegrenade"),
  ];
  for (const held of ["h", "m", "s", "f"]) {
    const slots = tracker.update(
      weapons.map((w) => ({ ...w, active: w.id === held })),
      "same",
    );
    assert.deepEqual(
      slots.map((w) => w.id),
      ["h", "m", "s", "f"],
    );
    assert.deepEqual(lit(slots), [`${held}:0`]);
  }
});
