const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const valid = (position) =>
  Array.isArray(position) &&
  position.length >= 3 &&
  position.every(Number.isFinite);
const turn = (from, to, amount) =>
  from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * amount;

// A small presentation buffer separates packet arrival from display timing. Both
// the position and heading are sampled from the same pair of snapshots.
export class RadarMotion {
  constructor({ minDelay = 80, maxDelay = 350, delay = 120 } = {}) {
    this.minDelay = minDelay;
    this.maxDelay = maxDelay;
    this.initialDelay = delay;
    this.reset();
  }
  reset() {
    this.key = "";
    this.tracks = new Map();
    this.grenadeTracks = new Map();
    this.bombTrack = null;
    this.deadMarkers = new Map();
    this.lastPacket = null;
    this.latestTime = 0;
    this.renderTime = null;
    this.lastRenderNow = null;
    this.sampleCount = 0;
    this.interval = 100;
    this.jitter = 0;
    this.delayMs = this.initialDelay;
  }
  push(frame, now) {
    const key = `${frame.map}:${frame.round}`;
    if (key !== this.key) {
      this.reset();
      this.key = key;
    } else if (this.lastPacket !== null && now - this.lastPacket > 1200) {
      const corpses = this.deadMarkers;
      this.reset();
      this.key = key;
      this.deadMarkers = corpses;
      for (const corpse of corpses.values())
        this.tracks.set(corpse.id, {
          alive: false,
          team: corpse.team,
          slot: corpse.slot,
          samples: [{ at: now, position: corpse.position, heading: null }],
        });
    }
    if (this.lastPacket !== null && now < this.lastPacket) return;
    if (this.lastPacket !== null && now > this.lastPacket) {
      const interval = now - this.lastPacket;
      if (this.sampleCount < 2) this.interval = interval;
      else this.interval += (interval - this.interval) * 0.12;
      this.jitter += (Math.abs(interval - this.interval) - this.jitter) * 0.12;
      const target = clamp(
        this.interval * 1.15 + this.jitter,
        this.minDelay,
        this.maxDelay,
      );
      this.delayMs =
        this.sampleCount < 2
          ? target
          : this.delayMs + (target - this.delayMs) * 0.12;
    }
    this.lastPacket = now;
    this.latestTime = now;
    this.sampleCount++;
    const present = new Set();
    for (const player of frame.players.slice(0, 20)) {
      present.add(player.id);
      const old = this.tracks.get(player.id);
      const alive = player.hp > 0;
      if (alive) this.deadMarkers.delete(player.id);
      else {
        if (!this.deadMarkers.has(player.id)) {
          const position =
            valid(player.position) && player.position.some((n) => n !== 0)
              ? player.position.slice(0, 3)
              : old?.samples.at(-1)?.position;
          if (position)
            this.deadMarkers.set(player.id, {
              id: player.id,
              position: [...position],
              team: player.team || old?.team || "CT",
              slot: player.slot ?? old?.slot ?? 0,
            });
        }
        const corpse = this.deadMarkers.get(player.id);
        if (corpse)
          this.tracks.set(player.id, {
            alive: false,
            team: corpse.team,
            slot: corpse.slot,
            samples: [{ at: now, position: corpse.position, heading: null }],
          });
        continue;
      }
      const position = valid(player.position)
        ? player.position.slice(0, 3)
        : old?.samples.at(-1)?.position;
      if (!position) continue;
      const forward = player.forward;
      const heading =
        forward &&
        Number.isFinite(forward[0]) &&
        Number.isFinite(forward[1]) &&
        Math.hypot(forward[0], forward[1]) > 0.001
          ? -Math.atan2(forward[1], forward[0])
          : (old?.samples.at(-1)?.heading ?? null);
      const next = { at: now, position, heading };
      const before = old?.samples.at(-1);
      const reset =
        !old ||
        old.alive !== alive ||
        !alive ||
        (before &&
          (Math.hypot(
            position[0] - before.position[0],
            position[1] - before.position[1],
          ) > 700 ||
            Math.abs(position[2] - before.position[2]) > 192));
      const samples = reset ? [] : old.samples;
      if (samples.at(-1)?.at === now) samples[samples.length - 1] = next;
      else samples.push(next);
      if (samples.length > 8) samples.splice(0, samples.length - 8);
      this.tracks.set(player.id, {
        alive,
        samples,
        team: player.team,
        slot: player.slot,
      });
    }
    for (const id of this.tracks.keys())
      if (!present.has(id) && !this.deadMarkers.has(id)) this.tracks.delete(id);
    while (this.deadMarkers.size > 20) {
      const id = this.deadMarkers.keys().next().value;
      this.deadMarkers.delete(id);
      this.tracks.delete(id);
    }
    const projectiles = new Set();
    for (const grenade of (frame.grenades || []).slice(0, 64)) {
      const kind = grenadeKind(grenade.type);
      if (kind === "fire" || (kind === "smoke" && grenade.effecttime > 0))
        continue;
      if (!valid(grenade.position)) continue;
      projectiles.add(grenade.id);
      const old = this.grenadeTracks.get(grenade.id);
      const position = grenade.position.slice(0, 3);
      const before = old?.samples.at(-1);
      const reset =
        !old ||
        old.kind !== kind ||
        old.owner !== grenade.owner ||
        grenade.lifetime + 0.05 < old.lifetime ||
        (before &&
          Math.hypot(...position.map((n, i) => n - before.position[i])) > 2000);
      const samples = reset ? [] : old.samples;
      const next = { at: now, position, heading: null };
      if (samples.at(-1)?.at === now) samples[samples.length - 1] = next;
      else samples.push(next);
      if (samples.length > 8) samples.splice(0, samples.length - 8);
      this.grenadeTracks.set(grenade.id, {
        alive: true,
        kind,
        owner: grenade.owner,
        lifetime: grenade.lifetime,
        samples,
      });
    }
    for (const id of this.grenadeTracks.keys())
      if (!projectiles.has(id)) this.grenadeTracks.delete(id);
    const bomb = frame.bomb;
    if (bomb?.state !== "dropped") this.bombTrack = null;
    else if (!valid(bomb.position)) {
      if (this.bombTrack) {
        this.bombTrack.missingPosition = true;
        if (now - this.bombTrack.validAt > 650) this.bombTrack = null;
      }
    } else {
      const old = this.bombTrack;
      const position = bomb.position.slice(0, 3);
      const before = old?.samples.at(-1);
      const reset =
        !old ||
        (old.missingPosition && now - old.validAt > 650) ||
        (before &&
          (Math.hypot(
            position[0] - before.position[0],
            position[1] - before.position[1],
          ) > 700 ||
            Math.abs(position[2] - before.position[2]) > 192));
      const samples = reset ? [] : old.samples;
      const next = { at: now, position, heading: null };
      if (samples.at(-1)?.at === now) samples[samples.length - 1] = next;
      else samples.push(next);
      if (samples.length > 8) samples.splice(0, samples.length - 8);
      this.bombTrack = {
        alive: true,
        samples,
        validAt: now,
        missingPosition: false,
      };
    }
  }
  sample(id, now) {
    return this.sampleTrack(this.tracks.get(id), now);
  }
  sampleGrenade(id, now) {
    return this.sampleTrack(this.grenadeTracks.get(id), now)?.position ?? null;
  }
  // 轨迹只画到当前显示时刻，避免线条跑到投掷物图标前面。
  grenadeTrail(id, now) {
    const track = this.grenadeTracks.get(id);
    if (!track || now - track.samples.at(-1).at > 1200) return [];
    const head = this.sampleTrack(track, now);
    return [
      ...track.samples
        .filter((sample) => sample.at < head.at)
        .map((sample) => sample.position),
      head.position,
    ];
  }
  sampleBomb(now) {
    // An absent coordinate may last one GSI packet. Hold the last bounded
    // position briefly, but never bridge a long invalid interval to a new drop.
    const track = this.bombTrack;
    if (!track || (track.missingPosition && now - track.validAt > 650))
      return null;
    return this.sampleTrack(track, now)?.position ?? null;
  }
  // 所有图标使用同一个画面时刻，再用前后两次采样算出位置和朝向。
  sampleTrack(track, now) {
    if (!track) return null;
    if (this.lastRenderNow !== now) {
      const target = now - this.delayMs;
      // Never reverse display time while the jitter estimate changes, and do not
      // extrapolate indefinitely after a lost/stopped GSI stream.
      this.renderTime = Math.min(
        this.latestTime,
        Math.max(this.renderTime ?? target, target),
      );
      this.lastRenderNow = now;
    }
    const time = this.renderTime;
    const samples = track.samples;
    const last = samples.at(-1);
    if (!track.alive || time >= last.at) return last;
    if (time <= samples[0].at) return samples[0];
    for (let i = 1; i < samples.length; i++) {
      const to = samples[i],
        from = samples[i - 1];
      if (time > to.at) continue;
      const amount = clamp((time - from.at) / (to.at - from.at), 0, 1);
      return {
        at: time,
        position: from.position.map(
          (n, axis) => n + (to.position[axis] - n) * amount,
        ),
        heading:
          from.heading !== null && to.heading !== null
            ? turn(from.heading, to.heading, amount)
            : (to.heading ?? from.heading),
      };
    }
    return last;
  }
}

export function grenadeKind(type) {
  const name = String(type || "")
    .toLowerCase()
    .replace(/^weapon_/, "");
  if (["inferno", "fire"].includes(name)) return "fire";
  if (
    [
      "firebomb",
      "molotov",
      "incendiary",
      "incgrenade",
      "incendiarygrenade",
    ].includes(name)
  )
    return "molotov";
  if (["smoke", "smokegrenade"].includes(name)) return "smoke";
  if (["frag", "he", "hegrenade"].includes(name)) return "frag";
  if (["flash", "flashbang"].includes(name)) return "flashbang";
  return "unknown";
}

// Smoothly track the display's VSync interval while ignoring background stalls or bogus deltas.
export function updateDisplayFrameMs(currentMs, deltaMs, calibrated) {
  if (!Number.isFinite(deltaMs) || deltaMs < 1 || deltaMs > 25) return null;
  if (!calibrated) return deltaMs;
  return currentMs * 0.8 + deltaMs * 0.2;
}

// Sleep through unused VSync ticks on high-refresh monitors before handing off to rAF.
export function radarSleepMs(untilMs, frameMs, suspended) {
  if (suspended) return 200;
  const safeFrame = Number.isFinite(frameMs) && frameMs > 0 ? frameMs : 16.7;
  const sleepThreshold = clamp(safeFrame * 1.8, 8, 18);
  const leadMs = clamp(safeFrame * 1.4, 5, 14);
  if (untilMs > sleepThreshold) return Math.max(1, untilMs - leadMs);
  return null;
}
