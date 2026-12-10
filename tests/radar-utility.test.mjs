import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeGsi } from "../shared/model.mjs";
import { GrenadeDetonations, UtilityClock } from "../shared/radar-utility.mjs";

const grenade = (age = 0, options = {}) => ({
  id: "fx",
  type: "smoke",
  owner: "t",
  position: [100, 100, 0],
  effecttime: age,
  lifetime: age,
  ...options,
});
const frame = (grenades, options = {}) => ({
  map: "de_mirage",
  round: 1,
  grenades,
  players: [
    { id: "t", team: "T" },
    { id: "ct", team: "CT" },
  ],
  ...options,
});

test("smoke stopwatch empties during its final three seconds and expires exactly at zero", () => {
  const clock = new UtilityClock();
  clock.push(frame([grenade(16)]), 1000);
  assert.equal(clock.sample("fx", 1000).show, false);
  assert.deepEqual(clock.sample("fx", 2000), {
    remaining: 3,
    expired: false,
    show: true,
    fraction: 1,
  });
  assert.equal(clock.sample("fx", 3500).fraction, 0.5);
  assert.equal(clock.sample("fx", 4999).expired, false);
  assert.deepEqual(clock.sample("fx", 5000), {
    remaining: 0,
    expired: true,
    show: false,
    fraction: 0,
  });
});

test("duplicate GSI packets and later elapsed samples never refill or renew the stopwatch", () => {
  const clock = new UtilityClock();
  clock.push(frame([grenade(18)]), 0);
  clock.push(frame([grenade(18)]), 700);
  assert.equal(clock.sample("fx", 700).remaining, 1.3);
  clock.push(frame([grenade(18.5)]), 1000);
  assert.equal(clock.sample("fx", 1000).remaining, 1);
  clock.push(frame([grenade(18.5)]), 2100);
  assert.equal(clock.sample("fx", 2100).expired, true);
});

test("infernos use elapsed lifetime and distinguish CT incendiary and T molotov defaults", () => {
  const clock = new UtilityClock();
  clock.push(
    frame([
      grenade(1, { id: "t-fire", type: "inferno", lifetime: 4, effecttime: 0 }),
      grenade(1, {
        id: "ct-fire",
        owner: "ct",
        type: "inferno",
        lifetime: 4,
        effecttime: 0,
      }),
    ]),
    0,
  );
  assert.equal(clock.sample("t-fire", 0).remaining, 3);
  assert.equal(clock.sample("ct-fire", 0).remaining, 1.5);
  assert.equal(clock.sample("ct-fire", 1500).expired, true);
});

test("early removal clears immediately and reused utility IDs get a fresh deadline", () => {
  const clock = new UtilityClock();
  clock.push(frame([grenade(19)]), 0);
  clock.push(frame([]), 100);
  assert.equal(clock.sample("fx", 100), null);
  clock.push(frame([grenade(1)]), 200);
  assert.equal(clock.sample("fx", 200).remaining, 19);
  clock.push(frame([grenade(0.2)]), 300);
  assert.equal(clock.sample("fx", 300).remaining, 19.8);
  clock.push(frame([grenade(1, { type: "inferno" })]), 400);
  assert.equal(clock.sample("fx", 400).remaining, 6);
});

test("flight has no utility timer, map and round changes clear clocks, and defaults can be calibrated", () => {
  const clock = new UtilityClock({ smoke: 22, countdown: 4 });
  clock.push(frame([grenade(0)]), 0);
  assert.equal(clock.sample("fx", 0), null);
  clock.push(frame([grenade(19)]), 100);
  assert.equal(clock.sample("fx", 100).fraction, 0.75);
  clock.push(frame([], { round: 2 }), 200);
  assert.equal(clock.sample("fx", 200), null);
  clock.push(frame([grenade(19)]), 300);
  clock.push(frame([], { map: "de_nuke" }), 400);
  assert.equal(clock.entries.size, 0);
});

test("a missing owner keeps the known incendiary side and expiry", () => {
  const clock = new UtilityClock();
  const fire = grenade(1, { type: "inferno", owner: "ct", lifetime: 1 });
  clock.push(frame([fire]), 0);
  clock.push(frame([{ ...fire, lifetime: 1.2 }], { players: [] }), 200);
  assert.equal(clock.entries.get("fx").side, "CT");
  assert.equal(clock.sample("fx", 200).remaining, 4.3);
});

test("omitted owner fields preserve a smoke's thrower, colour and instance through death or team changes", () => {
  const clock = new UtilityClock();
  clock.push(frame([grenade(1, { owner: "ct" })]), 0);
  const original = { ...clock.identities.get("fx") };
  for (const [age, now, players] of [
    [1.2, 200, []],
    [1.4, 400, [{ id: "ct", team: "CT", hp: 0 }]],
    [1.6, 600, [{ id: "ct", team: "T", hp: 0 }]],
  ]) {
    clock.push(frame([grenade(age, { owner: "" })], { players }), now);
    const identity = clock.identities.get("fx");
    assert.equal(identity.owner, "ct");
    assert.equal(identity.side, "CT");
    assert.equal(identity.instance, original.instance);
    assert.equal(clock.entries.get("fx").endsAt, 19000);
  }
});

test("flight-to-cloud identity survives omitted owner and inferno lifetime reset, preserving CT duration", () => {
  const clock = new UtilityClock();
  clock.push(
    frame([grenade(0, { type: "incgrenade", owner: "ct", lifetime: 2 })]),
    0,
  );
  const instance = clock.identities.get("fx").instance;
  clock.push(
    frame([grenade(0, { type: "inferno", owner: "", lifetime: 0.2 })], {
      players: [],
    }),
    200,
  );
  assert.equal(clock.identities.get("fx").instance, instance);
  assert.equal(clock.identities.get("fx").side, "CT");
  assert.equal(clock.sample("fx", 200).remaining, 5.3);
  clock.push(
    frame([grenade(0, { type: "inferno", owner: "", lifetime: 0.4 })], {
      players: [],
    }),
    400,
  );
  assert.equal(clock.sample("fx", 400).remaining, 5.1);
});

test("death placeholders and omitted age fields do not replace the known owner or restart a cloud", () => {
  const clock = new UtilityClock();
  clock.push(frame([grenade(4, { owner: "ct" })]), 0);
  const original = { ...clock.identities.get("fx") };
  for (const owner of ["0", "-1", "null", "undefined", ""]) {
    clock.push(
      frame(
        [grenade(0, { owner, lifetimeKnown: false, effecttimeKnown: false })],
        { players: [] },
      ),
      200,
    );
    const current = clock.identities.get("fx");
    assert.equal(current.owner, "ct");
    assert.equal(current.side, "CT");
    assert.equal(current.instance, original.instance);
    assert.equal(current.effecttime, 4.2);
    assert.equal(clock.entries.get("fx").endsAt, 16000);
  }
});

test("a replacement cloud inherits the unique nearby absent projectile but ambiguous throws stay unknown", () => {
  for (const [flight, cloud] of [
    ["smoke", "smoke"],
    ["incgrenade", "inferno"],
  ]) {
    const clock = new UtilityClock();
    clock.push(
      frame([
        grenade(0, { id: "flight", type: flight, owner: "ct", lifetime: 1.2 }),
      ]),
      0,
    );
    clock.push(
      frame(
        [grenade(0.2, { id: "cloud", type: cloud, owner: "0", lifetime: 0.2 })],
        { players: [] },
      ),
      200,
    );
    assert.equal(clock.identities.get("cloud").owner, "ct");
    assert.equal(clock.identities.get("cloud").side, "CT");
  }
  const clock = new UtilityClock();
  clock.push(
    frame([
      grenade(0, { id: "a", owner: "ct" }),
      grenade(0, { id: "b", owner: "t" }),
    ]),
    0,
  );
  clock.push(
    frame([grenade(0.2, { id: "cloud", owner: "0" })], { players: [] }),
    200,
  );
  assert.equal(clock.identities.get("cloud").side, null);
});

test("inferno flame removal and a dead player without a team do not erase the incendiary origin", () => {
  const clock = new UtilityClock();
  const inferno = grenade(0, {
    owner: "ct",
    type: "inferno",
    lifetime: 1,
    position: null,
    flames: [
      [100, 100, 0],
      [300, 300, 0],
    ],
  });
  clock.push(frame([inferno]), 0);
  const original = clock.identities.get("fx").instance;
  clock.push(
    frame(
      [{ ...inferno, lifetime: 1.2, owner: "-1", flames: [[300, 300, 0]] }],
      { players: [{ id: "ct", team: "T", hp: 0, teamKnown: false }] },
    ),
    200,
  );
  assert.equal(clock.identities.get("fx").instance, original);
  assert.equal(clock.identities.get("fx").side, "CT");
  assert.equal(clock.ownerSides.get("ct"), "CT");
  assert.equal(clock.sample("fx", 200).remaining, 4.3);
});

test("a new renderer can use the server's known side even after the thrower disappeared", () => {
  const clock = new UtilityClock();
  clock.push(
    frame([grenade(4, { owner: "", ownerSide: "CT" })], { players: [] }),
    0,
  );
  assert.equal(clock.identities.get("fx").side, "CT");
});

test("captured Dust2 death frames keep SteamID ownership when smoke479/198 and inferno241 switch to numeric entity handles", () => {
  const captured = JSON.parse(
    fs.readFileSync(
      new URL("./fixtures/grenade-owner-death-v219.json", import.meta.url),
      "utf8",
    ),
  );
  const clock = new UtilityClock();
  const origins = new Map();
  const handles = new Set();
  for (const frame of captured) {
    const raw = {
      map: { name: frame.map, round: frame.round - 1 },
      round: { phase: frame.roundState },
      phase_countdowns: { phase: frame.phase },
      allplayers: Object.fromEntries(
        frame.players.map((p) => [
          p.id,
          { team: p.team, state: { health: p.hp } },
        ]),
      ),
      grenades: Object.fromEntries(
        frame.grenades.map((g) => [
          g.id,
          {
            ...g,
            ...(g.effecttimeKnown === false ? { effecttime: undefined } : {}),
          },
        ]),
      ),
    };
    const normalized = normalizeGsi(raw, frame.at);
    clock.push(normalized, frame.at);
    for (const grenade of frame.grenades) {
      if (!origins.has(grenade.id)) {
        const player = frame.players.find((p) => p.id === grenade.owner);
        assert.ok(
          player,
          "The recorded throw begins with an identified player",
        );
        origins.set(grenade.id, { owner: player.id, side: player.team });
      }
      const expected = origins.get(grenade.id);
      const identity = clock.identities.get(grenade.id);
      assert.equal(
        identity.owner,
        expected.owner,
        `Entity ${grenade.id} at ${frame.at}`,
      );
      assert.equal(
        identity.side,
        expected.side,
        `Entity ${grenade.id} at ${frame.at}`,
      );
      if (grenade.owner !== expected.owner) handles.add(grenade.owner);
    }
  }
  assert.deepEqual([...handles].sort(), ["230", "271", "456"]);
  assert.equal(origins.get("479").side, "T");
  assert.equal(origins.get("198").side, "T");
  assert.equal(origins.get("241").side, "CT");
});

test("an in-place cloud's explicit death-time zero ages do not erase its side, collapse it to a projectile or renew its deadline", () => {
  const clock = new UtilityClock();
  clock.push(frame([grenade(5, { owner: "ct", lifetime: 7 })]), 1000);
  const instance = clock.identities.get("fx").instance;
  const deadline = clock.entries.get("fx").endsAt;
  clock.push(
    frame([grenade(0, { owner: "271", lifetime: 0 })], { players: [] }),
    1200,
  );
  const identity = clock.identities.get("fx");
  assert.equal(identity.instance, instance);
  assert.equal(identity.side, "CT");
  assert.equal(identity.cloud, true);
  assert.equal(identity.effecttime, 5.2);
  assert.equal(clock.entries.get("fx").endsAt, deadline);
});

test("reused IDs reset identity for age rollback, a different owner, a new kind or moved cloud", () => {
  for (const next of [
    grenade(0.2, { owner: "ct" }),
    grenade(4.2, { owner: "ct" }),
    grenade(4.2, { owner: "ct", type: "inferno" }),
    grenade(4.2, { owner: "ct", position: [300, 300, 0] }),
  ]) {
    const clock = new UtilityClock();
    clock.push(frame([grenade(4)]), 0);
    const before = clock.identities.get("fx").instance;
    clock.push(frame([next]), 200);
    assert.notEqual(clock.identities.get("fx").instance, before);
    assert.equal(clock.identities.get("fx").side, "CT");
  }
  const clock = new UtilityClock();
  clock.push(frame([grenade(4)]), 0);
  clock.push(frame([grenade(0.2, { owner: "" })], { players: [] }), 200);
  assert.equal(clock.identities.get("fx").side, "T");
});

test("round-over residual entities stay retired across early round increments and freezetime", () => {
  const clock = new UtilityClock();
  clock.push(frame([grenade(5)], { phase: "live", roundState: "live" }), 0);
  for (const [round, phase, age, now] of [
    [1, "over", 6, 1000],
    [2, "over", 7, 2000],
    [2, "freezetime", 8, 3000],
    [2, "live", 9, 4000],
    [2, "live", 9.5, 4500],
  ]) {
    clock.push(
      frame([grenade(age, { owner: "" })], {
        round,
        phase,
        roundState: phase === "over" ? "over" : "live",
        players: [],
      }),
      now,
    );
    assert.equal(clock.entries.size, 0);
    assert.equal(clock.liveIds.size, 0);
  }
  // A new ID is valid immediately; an old ID becomes valid on a real new throw.
  clock.push(
    frame([grenade(0.3, { id: "new" }), grenade(0.4, { owner: "ct" })], {
      round: 2,
      phase: "live",
      roundState: "live",
    }),
    4600,
  );
  assert.deepEqual([...clock.liveIds], ["new", "fx"]);
  assert.equal(clock.identities.get("fx").side, "CT");
  assert.equal(clock.sample("fx", 4600).remaining, 19.6);
});

test("a score-driven round increment suppresses live-phase remnants, while pauses retain active smoke", () => {
  const clock = new UtilityClock();
  clock.push(frame([grenade(5)], { phase: "live", roundState: "live" }), 0);
  clock.push(
    frame([grenade(5.2, { owner: "" })], {
      phase: "paused",
      roundState: "live",
      players: [],
    }),
    200,
  );
  assert.equal(clock.identities.get("fx").side, "T");
  assert.equal(clock.liveIds.has("fx"), true);
  clock.push(
    frame([grenade(5.4, { owner: "" })], {
      round: 2,
      phase: "live",
      roundState: "live",
      players: [],
    }),
    400,
  );
  assert.equal(clock.liveIds.has("fx"), false);
  clock.push(
    frame([], { round: 2, phase: "freezetime", roundState: "freezetime" }),
    600,
  );
  clock.push(
    frame([grenade(0.1, { owner: "ct" })], {
      round: 2,
      phase: "live",
      roundState: "live",
    }),
    800,
  );
  assert.equal(clock.liveIds.has("fx"), true);
  assert.equal(clock.identities.get("fx").side, "CT");
});

const he = (age, options = {}) =>
  grenade(0, {
    type: "frag",
    lifetime: age,
    velocity: [180, 0, 0],
    ...options,
  });
test("HE detonation hides a spent projectile through seconds of residual GSI and never repeats the ripple", () => {
  const detonations = new GrenadeDetonations();
  const live = (grenades) =>
    frame(grenades, { phase: "live", roundState: "live" });
  assert.deepEqual(detonations.push(live([he(1.3)]), 0), []);
  const events = detonations.push(
    live([he(1.5, { velocity: [0, 0, 0] })]),
    200,
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].owner, "t");
  assert.equal(detonations.suppressed("fx"), true);
  for (const [age, now] of [
    [2, 700],
    [3, 1700],
    [5.9, 4600],
  ]) {
    assert.deepEqual(
      detonations.push(live([he(age, { velocity: [0, 0, 0] })]), now),
      [],
    );
    assert.equal(detonations.suppressed("fx"), true);
  }
  assert.deepEqual(detonations.push(live([]), 4700), []);
  assert.deepEqual(detonations.push(live([he(6)]), 4800), []);
  assert.equal(detonations.suppressed("fx"), true);
});

test("HE inference uses motion evidence then a bounded fuse grace and explicit flags take priority", () => {
  const detonations = new GrenadeDetonations();
  const live = (grenades) =>
    frame(grenades, { phase: "live", roundState: "live" });
  detonations.push(live([he(1.5)]), 0);
  assert.equal(detonations.suppressed("fx"), false);
  assert.equal(detonations.push(live([he(1.7)]), 200).length, 1);
  detonations.push(live([he(0.2)]), 300);
  assert.equal(detonations.suppressed("fx"), false);
  assert.equal(
    detonations.push(live([he(0.3, { detonated: true })]), 400).length,
    1,
  );
  const stopped = new GrenadeDetonations();
  stopped.push(live([he(1.3, { velocity: null })]), 0);
  assert.equal(
    stopped.push(live([he(1.5, { velocity: null })]), 200).length,
    1,
  );
});

test("HE tombstones reset for a reused throw or new round and an old entity on first connection does not replay an explosion", () => {
  const detonations = new GrenadeDetonations();
  const live = (grenades, options = {}) =>
    frame(grenades, { phase: "live", roundState: "live", ...options });
  assert.deepEqual(
    detonations.push(live([he(5.9, { velocity: [0, 0, 0] })]), 0),
    [],
  );
  assert.equal(detonations.suppressed("fx"), true);
  detonations.push(live([he(0.1)]), 100);
  assert.equal(detonations.suppressed("fx"), false);
  detonations.push(live([he(1.2)]), 200);
  assert.equal(detonations.push(live([]), 300).length, 1);
  assert.deepEqual(detonations.push(live([]), 400), []);
  detonations.push(live([], { round: 2 }), 500);
  assert.equal(detonations.suppressed("fx"), false);
  detonations.push(live([he(0.2, { type: "flashbang" })]), 600);
  assert.equal(detonations.records.get("fx").kind, "flashbang");
  assert.equal(detonations.suppressed("fx"), false);
});

test("flash detonation emits one expanding-ripple event, hides residue immediately and preserves owner through death", () => {
  const detector = new GrenadeDetonations();
  const live = (grenades) =>
    frame(grenades, { phase: "live", roundState: "live" });
  const flash = (age, options = {}) =>
    he(age, { type: "flashbang", owner: "ct", ...options });
  assert.deepEqual(detector.push(live([flash(1.3)]), 0), []);
  const event = detector.push(
    live([flash(1.5, { owner: "-1", velocity: [0, 0, 0] })]),
    200,
  );
  assert.equal(event.length, 1);
  assert.equal(event[0].owner, "ct");
  assert.equal(detector.suppressed("fx"), true);
  for (const [age, stamp] of [
    [2, 700],
    [3, 1700],
    [5, 3700],
  ]) {
    assert.deepEqual(
      detector.push(live([flash(age, { owner: "0" })]), stamp),
      [],
    );
    assert.equal(detector.suppressed("fx"), true);
  }
  assert.deepEqual(detector.push(live([]), 4000), []);
});

test("explicit flash explosion, bounded fuse fallback and plausible disappearance each fire once; early loss does not", () => {
  const live = (grenades, options = {}) =>
    frame(grenades, { phase: "live", roundState: "live", ...options });
  const flash = (age, options = {}) =>
    he(age, { type: "flashbang", ...options });
  const explicit = new GrenadeDetonations();
  explicit.push(live([flash(0.4)]), 0);
  assert.equal(
    explicit.push(live([flash(0.5, { detonated: true })]), 100).length,
    1,
  );
  assert.deepEqual(
    explicit.push(live([flash(0.6, { detonated: true })]), 200),
    [],
  );
  const moving = new GrenadeDetonations();
  moving.push(live([flash(1.5)]), 0);
  assert.equal(moving.suppressed("fx"), false);
  assert.equal(moving.push(live([flash(1.7)]), 200).length, 1);
  const lost = new GrenadeDetonations();
  lost.push(live([flash(0.4)]), 0);
  assert.deepEqual(lost.push(live([]), 200), []);
  const vanished = new GrenadeDetonations();
  vanished.push(live([flash(1.3)]), 400);
  assert.equal(vanished.push(live([]), 600).length, 1);
  const old = new GrenadeDetonations();
  assert.deepEqual(old.push(live([flash(4)]), 0), []);
  assert.equal(old.suppressed("fx"), true);
  old.push(live([flash(0.1)]), 100);
  assert.equal(old.suppressed("fx"), false);
  old.push(live([], { round: 2 }), 200);
  assert.equal(old.suppressed("fx"), false);
});

test("numeric post-death entity handles cannot reset HE or flash detonation tombstones", () => {
  for (const type of ["frag", "flashbang"]) {
    const detector = new GrenadeDetonations();
    const live = (grenades) =>
      frame(grenades, { phase: "live", roundState: "live" });
    detector.push(live([he(1.3, { type, owner: "ct" })]), 0);
    assert.equal(
      detector.push(
        live([he(1.5, { type, owner: "ct", detonated: true })]),
        200,
      ).length,
      1,
    );
    for (const owner of ["235", "253", "18446744073709551615"]) {
      assert.deepEqual(detector.push(live([he(2, { type, owner })]), 700), []);
      assert.equal(detector.suppressed("fx"), true);
      assert.equal(detector.records.get("fx").owner, "ct");
    }
  }
});
