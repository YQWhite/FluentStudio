import test from "node:test";
import assert from "node:assert/strict";
import { RadarMotion, grenadeKind } from "../shared/radar-motion.mjs";
const frame = (x, angle = 0, options = {}) => ({
  map: "de_mirage",
  round: 1,
  players: [
    {
      id: "p",
      hp: 100,
      position: [x, 0, 0],
      forward: [Math.cos(angle), Math.sin(angle), 0],
    },
  ],
  ...options,
});
test("low-frequency packets produce continuous positions and headings between arrivals", () => {
  const motion = new RadarMotion({ delay: 220, minDelay: 220, maxDelay: 220 });
  motion.push(frame(0, 0), 0);
  motion.push(frame(100, Math.PI / 2), 200);
  const samples = [240, 280, 320, 360, 400].map((now) =>
    motion.sample("p", now),
  );
  assert.deepEqual(
    samples.map((s) => s.position[0]),
    [10, 30, 50, 70, 90],
  );
  assert.ok(Math.abs(samples[2].heading + Math.PI / 4) < 1e-10);
  motion.push(frame(200, Math.PI), 400);
  assert.equal(motion.sample("p", 420).position[0], 100);
});
test("turns across the wrap boundary use the short arc rather than spinning backwards", () => {
  const motion = new RadarMotion({ delay: 100, minDelay: 100, maxDelay: 100 });
  motion.push(frame(0, (179 * Math.PI) / 180), 0);
  motion.push(frame(0, (-179 * Math.PI) / 180), 100);
  assert.ok(
    Math.abs(Math.abs(motion.sample("p", 150).heading) - Math.PI) < 1e-10,
  );
});
test("packet jitter never reverses a forward-moving marker and buffering remains bounded", () => {
  const motion = new RadarMotion();
  let last = 0,
    packet = 0;
  const times = [0, 200, 380, 610, 780, 1010, 1200, 1420, 1600, 1810];
  for (let now = 0; now <= 2200; now += 10) {
    while (packet < times.length && times[packet] <= now) {
      motion.push(frame(times[packet] / 10), times[packet]);
      packet++;
    }
    const x = motion.sample("p", now).position[0];
    assert.ok(x >= last - 1e-9, `Reversed at ${now}: ${last} -> ${x}`);
    last = x;
  }
  assert.ok(motion.delayMs >= 80 && motion.delayMs <= 350);
  assert.ok(motion.tracks.get("p").samples.length <= 8);
  assert.equal(motion.sample("p", 5000).position[0], 181);
});
test("teleports, death, respawn, map and round changes do not draw a sweep across the radar", () => {
  const motion = new RadarMotion();
  motion.push(frame(0), 0);
  motion.push(frame(10), 100);
  motion.push(frame(2000), 200);
  assert.equal(motion.sample("p", 200).position[0], 2000);
  const dead = frame(2010);
  dead.players[0].hp = 0;
  motion.push(dead, 300);
  assert.equal(motion.sample("p", 300).position[0], 2010);
  motion.push(frame(2050), 400);
  assert.equal(motion.sample("p", 400).position[0], 2050);
  motion.push(frame(0, 0, { round: 2 }), 500);
  assert.equal(motion.sample("p", 500).position[0], 0);
  motion.push(frame(90, 0, { map: "de_nuke", round: 2 }), 600);
  assert.equal(motion.sample("p", 600).position[0], 90);
});
test("fire projectile aliases remain bottles until inferno starts", () => {
  for (const type of [
    "firebomb",
    "molotov",
    "incendiary",
    "incgrenade",
    "weapon_incgrenade",
  ])
    assert.equal(grenadeKind(type), "molotov");
  assert.equal(grenadeKind("inferno"), "fire");
  assert.equal(grenadeKind("hegrenade"), "frag");
  assert.equal(grenadeKind("unknown"), "unknown");
});
test("death markers freeze through missing/zero positions and player removal, then clear on respawn or a new round", () => {
  const motion = new RadarMotion();
  motion.push(frame(100), 0);
  motion.push(frame(120), 100);
  const dead = frame(0);
  dead.players[0].hp = 0;
  motion.push(dead, 200);
  assert.deepEqual(motion.deadMarkers.get("p").position, [120, 0, 0]);
  dead.players[0].position = null;
  motion.push(dead, 300);
  motion.push({ map: "de_mirage", round: 1, players: [] }, 400);
  assert.deepEqual(motion.deadMarkers.get("p").position, [120, 0, 0]);
  assert.deepEqual(motion.sample("p", 450).position, [120, 0, 0]);
  motion.push(frame(200), 500);
  assert.equal(motion.deadMarkers.size, 0);
  assert.equal(motion.sample("p", 500).position[0], 200);
  const explicit = frame(245);
  explicit.players[0].hp = 0;
  motion.push(explicit, 600);
  assert.deepEqual(motion.deadMarkers.get("p").position, [245, 0, 0]);
  motion.push(frame(300, 0, { round: 2 }), 700);
  assert.equal(motion.deadMarkers.size, 0);
});
test("a stale stream clears live interpolation without erasing same-round corpses", () => {
  const motion = new RadarMotion();
  motion.push(frame(100), 0);
  const dead = frame(120);
  dead.players[0].hp = 0;
  motion.push(dead, 100);
  motion.push({ map: "de_mirage", round: 1, players: [] }, 2000);
  assert.deepEqual(motion.deadMarkers.get("p").position, [120, 0, 0]);
  assert.deepEqual(motion.sample("p", 2050).position, [120, 0, 0]);
});

const projectile = (x, lifetime = 1, options = {}) => ({
  id: "grenade",
  owner: "p",
  type: "frag",
  position: [x, 0, 20],
  lifetime,
  effecttime: 0,
  ...options,
});

test("all flying grenade kinds interpolate between low-frequency packets without extrapolating after a lost stream", () => {
  for (const type of ["frag", "smoke", "flashbang", "firebomb"]) {
    const motion = new RadarMotion({
      delay: 220,
      minDelay: 220,
      maxDelay: 220,
    });
    motion.push(frame(0, 0, { grenades: [projectile(0, 1, { type })] }), 0);
    motion.push(
      frame(0, 0, { grenades: [projectile(100, 1.2, { type })] }),
      200,
    );
    const samples = [240, 280, 320, 360, 400].map(
      (now) => motion.sampleGrenade("grenade", now)[0],
    );
    assert.deepEqual(samples, [10, 30, 50, 70, 90], type);
    assert.equal(motion.sampleGrenade("grenade", 5000)[0], 100);
    assert.ok(motion.grenadeTracks.get("grenade").samples.length <= 8);
  }
});

test("smoke blooms, inferno transitions and removed projectiles clear flight interpolation immediately", () => {
  const motion = new RadarMotion();
  motion.push(
    frame(0, 0, { grenades: [projectile(0, 1, { type: "smoke" })] }),
    0,
  );
  motion.push(
    frame(0, 0, {
      grenades: [projectile(100, 1.2, { type: "smoke", effecttime: 0.1 })],
    }),
    200,
  );
  assert.equal(motion.sampleGrenade("grenade", 220), null);
  motion.push(
    frame(0, 0, { grenades: [projectile(120, 1.4, { type: "molotov" })] }),
    400,
  );
  assert.deepEqual(motion.sampleGrenade("grenade", 420), [120, 0, 20]);
  motion.push(
    frame(0, 0, { grenades: [projectile(140, 0.1, { type: "inferno" })] }),
    600,
  );
  assert.equal(motion.sampleGrenade("grenade", 620), null);
  motion.push(frame(0, 0, { grenades: [projectile(160, 0.1)] }), 800);
  motion.push(frame(0, 0, { grenades: [] }), 1000);
  assert.equal(motion.sampleGrenade("grenade", 1010), null);
});

test("reused grenade IDs, owner changes and new rounds do not sweep between unrelated throws", () => {
  const motion = new RadarMotion();
  motion.push(frame(0, 0, { grenades: [projectile(0, 4)] }), 0);
  motion.push(frame(0, 0, { grenades: [projectile(100, 0.1)] }), 200);
  assert.equal(motion.sampleGrenade("grenade", 220)[0], 100);
  motion.push(
    frame(0, 0, { grenades: [projectile(200, 0.2, { owner: "other" })] }),
    400,
  );
  assert.equal(motion.sampleGrenade("grenade", 420)[0], 200);
  motion.push(frame(0, 0, { round: 2, grenades: [projectile(300, 0.3)] }), 600);
  assert.equal(motion.sampleGrenade("grenade", 620)[0], 300);
  motion.push(
    frame(0, 0, { round: 2, grenades: [projectile(5000, 0.4)] }),
    800,
  );
  assert.equal(motion.sampleGrenade("grenade", 820)[0], 5000);
});

const dropped = (position, state = "dropped", options = {}) =>
  frame(0, 0, { bomb: { state, position }, ...options });

test("dropped C4 interpolates low-frequency positions on the shared presentation clock", () => {
  const motion = new RadarMotion({ delay: 220, minDelay: 220, maxDelay: 220 });
  motion.push(dropped([0, 0, 20]), 0);
  motion.push(dropped([100, 40, 40]), 200);
  const samples = [240, 280, 320, 360, 400].map((now) =>
    motion.sampleBomb(now),
  );
  assert.deepEqual(
    samples.map((position) => position[0]),
    [10, 30, 50, 70, 90],
  );
  assert.deepEqual(samples[2], [50, 20, 30]);
  assert.equal(
    motion.sampleBomb(5000)[0],
    100,
    "A stopped stream must not extrapolate C4 movement",
  );
  for (let i = 2; i < 15; i++) motion.push(dropped([i * 10, 0, 20]), i * 200);
  assert.ok(motion.bombTrack.samples.length <= 8);
});

test("C4 drop begins at the new point and pickup, planting, planted and defusing clear interpolation", () => {
  const motion = new RadarMotion();
  for (const state of [
    "carried",
    "planting",
    "planted",
    "defusing",
    "defused",
    "exploded",
  ]) {
    motion.push(dropped([50, 0, 20]), 0);
    motion.push(dropped([100, 0, 20]), 100);
    motion.push(dropped([150, 0, 20], state), 200);
    assert.equal(motion.sampleBomb(200), null, state);
    motion.push(dropped([300, 0, 20]), 300);
    assert.deepEqual(
      motion.sampleBomb(300),
      [300, 0, 20],
      `First new drop after ${state}`,
    );
    motion.reset();
  }
  motion.push(dropped([60, 0, 20]), 0);
  motion.push(frame(0), 100);
  assert.equal(
    motion.sampleBomb(100),
    null,
    "Missing C4 state must not leave an old drop behind",
  );
});

test("missing or invalid dropped C4 coordinates have a bounded hold and cannot bridge into a later drop", () => {
  const motion = new RadarMotion({ delay: 100, minDelay: 100, maxDelay: 100 });
  motion.push(dropped([0, 0, 20]), 0);
  motion.push(dropped([100, 0, 20]), 200);
  motion.push(dropped(null), 400);
  assert.deepEqual(motion.sampleBomb(450), [100, 0, 20]);
  motion.push(dropped([NaN, 0, 20]), 600);
  assert.deepEqual(motion.sampleBomb(700), [100, 0, 20]);
  assert.equal(
    motion.sampleBomb(851),
    null,
    "Invalid coordinates must expire within 650ms of the last valid position",
  );
  motion.push(dropped([400, 0, 20]), 900);
  assert.deepEqual(motion.sampleBomb(900), [400, 0, 20]);
  motion.push(dropped(undefined), 1000);
  motion.push(dropped([420, 0, 20]), 1100);
  assert.equal(
    motion.sampleBomb(1150)[0],
    415,
    "A brief missing coordinate should resume interpolation",
  );
});

test("C4 interpolation resets on teleports, a stale stream, new rounds and maps", () => {
  const motion = new RadarMotion();
  motion.push(dropped([0, 0, 20]), 0);
  motion.push(dropped([100, 0, 20]), 200);
  motion.push(dropped([1000, 0, 20]), 400);
  assert.deepEqual(motion.sampleBomb(400), [1000, 0, 20]);
  motion.push(dropped([1000, 0, 300]), 600);
  assert.deepEqual(motion.sampleBomb(600), [1000, 0, 300]);
  motion.push(dropped([1100, 0, 300], "dropped", { round: 2 }), 800);
  assert.deepEqual(motion.sampleBomb(800), [1100, 0, 300]);
  motion.push(
    dropped([1200, 0, 300], "dropped", { round: 2, map: "de_nuke" }),
    1000,
  );
  assert.deepEqual(motion.sampleBomb(1000), [1200, 0, 300]);
  motion.push(
    dropped([1250, 0, 300], "dropped", { round: 2, map: "de_nuke" }),
    2400,
  );
  assert.deepEqual(motion.sampleBomb(2400), [1250, 0, 300]);
});

test("slow but valid dropped C4 packets still interpolate instead of being treated as invalid coordinates", () => {
  const motion = new RadarMotion({ delay: 220, minDelay: 220, maxDelay: 220 });
  motion.push(dropped([0, 0, 20]), 0);
  motion.push(dropped([100, 0, 20]), 1000);
  assert.equal(motion.sampleBomb(1110)[0], 89);
  assert.equal(motion.sampleBomb(1150)[0], 93);
  assert.deepEqual(motion.sampleBomb(5000), [100, 0, 20]);
});
