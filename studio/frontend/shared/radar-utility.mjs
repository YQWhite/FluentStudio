import { grenadeKind } from "./radar-motion.mjs";

export function grenadeOwner(value) {
  const owner = String(value ?? "").trim();
  // After a thrower's death GSI can substitute a short entity handle (e.g.
  // "271") for their SteamID64. It is not a new player and must not reset the
  // tracked grenade. Keep nonnumeric fixture/demo IDs, but numeric identities
  // must have SteamID64's exact string shape (also rejects uint64(-1)).
  return /^(?:0+|-1|none|null|undefined|unknown)$/i.test(owner) ||
    (/^\d+$/.test(owner) && !/^7656119\d{10}$/.test(owner))
    ? ""
    : owner;
}
const sideOf = (value) => (["CT", "T"].includes(value) ? value : null);
const knownAge = (grenade, name) =>
  grenade[`${name}Known`] !== false &&
  Number.isFinite(Number(grenade[name])) &&
  Number(grenade[name]) >= 0;
const ageOf = (grenade, name, previous) =>
  knownAge(grenade, name)
    ? Math.max(0, Number(grenade[name]))
    : (previous?.[name] ?? Math.max(0, Number(grenade[name]) || 0));

// GSI reports elapsed smoke effecttime and elapsed inferno lifetime, not a
// server-authored expiry. These standard durations are presentation defaults;
// callers can override them when a server uses different grenade convars.
export const utilityDurations = Object.freeze({
  smoke: 20,
  fire: 7,
  incendiary: 5.5,
  countdown: 3,
});

export class UtilityClock {
  constructor(durations = {}) {
    this.durations = { ...utilityDurations, ...durations };
    this.key = "";
    this.entries = new Map();
    this.identities = new Map();
    this.ownerSides = new Map();
    this.nextInstance = 0;
    this.retired = new Map();
    this.liveIds = new Set();
    this.roundInactive = false;
  }
  reset() {
    this.key = "";
    this.entries.clear();
    this.identities.clear();
    this.ownerSides.clear();
    this.nextInstance = 0;
    this.retired.clear();
    this.liveIds.clear();
    this.roundInactive = false;
  }
  push(frame, now) {
    const key = `${frame.map}:${frame.round}`;
    if (key !== this.key) {
      const retired = this.key.startsWith(`${frame.map}:`)
        ? new Map(this.retired)
        : new Map();
      if (this.key.startsWith(`${frame.map}:`))
        for (const [id, identity] of this.identities)
          retired.set(id, { ...identity, absent: false, lastSeen: now });
      this.reset();
      this.key = key;
      this.retired = retired;
    }
    this.liveIds.clear();
    this.roundInactive =
      frame.roundState === "over" ||
      [
        "over",
        "freezetime",
        "warmup",
        "intermission",
        "gameover",
        "waiting",
      ].includes(frame.phase);
    for (const player of frame.players || [])
      if (player.teamKnown !== false && ["CT", "T"].includes(player.team))
        this.ownerSides.set(player.id, player.team);
    while (this.ownerSides.size > 64)
      this.ownerSides.delete(this.ownerSides.keys().next().value);
    const present = new Set();
    const incoming = new Set(
      (frame.grenades || []).map((grenade) => grenade.id),
    );
    for (const [id, retired] of this.retired)
      if (!incoming.has(id)) retired.absent = true;
    for (const grenade of (frame.grenades || []).slice(0, 64)) {
      const kind = grenadeKind(grenade.type);
      const family = kind === "molotov" ? "fire" : kind;
      const explicitOwner = grenadeOwner(grenade.owner);
      let previous = this.identities.get(grenade.id);
      if (
        previous &&
        (previous.family !== family ||
          (explicitOwner && previous.owner && explicitOwner !== previous.owner))
      )
        previous = undefined;
      let lifetime = ageOf(grenade, "lifetime", previous);
      let effecttime = ageOf(grenade, "effecttime", previous);
      const stationaryCloud =
        previous?.cloud &&
        !explicitOwner &&
        (!grenade.position ||
          !previous.position ||
          Math.hypot(
            ...grenade.position.map((n, i) => n - previous.position[i]),
          ) <= 64) &&
        !(
          kind === "smoke" &&
          Array.isArray(grenade.velocity) &&
          Math.hypot(...grenade.velocity) > 5
        );
      if (stationaryCloud) {
        const elapsed = Math.max(0, (now - previous.lastSeen) / 1000);
        if (
          !knownAge(grenade, "lifetime") ||
          lifetime + 0.1 < previous.lifetime
        )
          lifetime = previous.lifetime + elapsed;
        if (
          kind === "smoke" &&
          (!knownAge(grenade, "effecttime") ||
            effecttime + 0.1 < previous.effecttime)
        )
          effecttime = previous.effecttime + elapsed;
      }
      const cloud = kind === "fire" || (kind === "smoke" && effecttime > 0);
      const retired = this.retired.get(grenade.id);
      if (this.roundInactive) {
        this.retired.set(grenade.id, {
          family,
          owner: explicitOwner || retired?.owner || "",
          cloud,
          lifetime: Math.max(lifetime, retired?.lifetime || 0),
          effecttime: Math.max(effecttime, retired?.effecttime || 0),
          absent: false,
          lastSeen: now,
        });
        continue;
      }
      if (retired) {
        const newThrow =
          retired.family !== family ||
          (explicitOwner && retired.owner && explicitOwner !== retired.owner) ||
          (knownAge(grenade, "lifetime") &&
            lifetime + 0.1 < retired.lifetime &&
            !(
              kind === "smoke" &&
              cloud &&
              lifetime === 0 &&
              effecttime >= retired.effecttime
            )) ||
          (kind === "smoke" &&
            knownAge(grenade, "effecttime") &&
            retired.cloud &&
            effecttime + 0.1 < retired.effecttime) ||
          (retired.absent && lifetime <= 0.25 && effecttime <= 0.25);
        if (!newThrow) {
          retired.lifetime = Math.max(retired.lifetime, lifetime);
          retired.effecttime = Math.max(retired.effecttime, effecttime);
          retired.lastSeen = now;
          continue;
        }
        this.retired.delete(grenade.id);
      }
      this.liveIds.add(grenade.id);
      // GSI can replace the projectile entity with a smoke/inferno entity.
      // Only transfer an absent, unique nearby predecessor of the same family;
      // never guess the thrower from a nearby player or an unrelated cloud.
      if (!previous && cloud && !sideOf(grenade.ownerSide)) {
        const position = grenade.position || grenade.flames?.[0];
        const age = kind === "smoke" ? effecttime : lifetime;
        if (position) {
          const predecessors = [...this.identities].filter(
            ([id, candidate]) => {
              if (
                incoming.has(id) ||
                candidate.transitionTo ||
                candidate.family !== family ||
                !candidate.side ||
                !candidate.position ||
                now - candidate.lastSeen > 1500 ||
                (explicitOwner &&
                  candidate.owner &&
                  explicitOwner !== candidate.owner)
              )
                return false;
              const distance = Math.hypot(
                ...position.map((n, i) => n - candidate.position[i]),
              );
              if (!candidate.cloud) return age <= 1.5 && distance <= 192;
              const elapsed = (now - candidate.lastSeen) / 1000;
              const beforeAge =
                kind === "smoke" ? candidate.effecttime : candidate.lifetime;
              return (
                distance <= 24 && Math.abs(age - beforeAge - elapsed) <= 0.35
              );
            },
          );
          if (predecessors.length === 1) {
            previous = predecessors[0][1];
            previous.transitionTo = grenade.id;
          }
        }
      }
      const activating = cloud && !previous?.cloud;
      const position =
        grenade.position ||
        (kind === "fire" && previous?.cloud ? previous.position : null) ||
        grenade.flames?.[0] ||
        null;
      const moved =
        kind === "smoke" &&
        cloud &&
        previous?.cloud &&
        position &&
        previous.position &&
        Math.hypot(...position.map((n, i) => n - previous.position[i])) > 64;
      // Late smoke/inferno packets may omit owner, and the owner can disappear
      // from allplayers after dying. Neither event creates a new grenade.
      // Explicit new owners, reset ages, moved clouds and changed families do.
      const sameInstance =
        previous &&
        previous.family === family &&
        !(
          explicitOwner &&
          previous.owner &&
          explicitOwner !== previous.owner
        ) &&
        !(
          knownAge(grenade, "lifetime") &&
          lifetime + 0.1 < previous.lifetime &&
          !activating &&
          !(
            kind === "smoke" &&
            cloud &&
            lifetime === 0 &&
            effecttime >= previous.effecttime
          )
        ) &&
        !(
          kind === "smoke" &&
          knownAge(grenade, "effecttime") &&
          previous.cloud &&
          effecttime + 0.1 < previous.effecttime
        ) &&
        !moved;
      const owner = explicitOwner || (sameInstance ? previous.owner : "");
      const identity = {
        owner,
        side:
          (sameInstance ? previous.side : null) ||
          sideOf(grenade.ownerSide) ||
          this.ownerSides.get(owner) ||
          null,
        family,
        kind,
        cloud,
        lifetime,
        effecttime,
        position,
        instance: sameInstance ? previous.instance : ++this.nextInstance,
        lastSeen: now,
      };
      this.identities.set(grenade.id, identity);
      if (kind !== "fire" && !(kind === "smoke" && effecttime > 0)) continue;
      present.add(grenade.id);
      const age = Math.max(0, kind === "smoke" ? effecttime : lifetime);
      const old = this.entries.get(grenade.id);
      const side = identity.side;
      const duration =
        kind === "smoke"
          ? this.durations.smoke
          : side === "CT"
            ? this.durations.incendiary
            : this.durations.fire;
      const restarted =
        !old ||
        old.instance !== identity.instance ||
        (knownAge(grenade, kind === "smoke" ? "effecttime" : "lifetime") &&
          age + 0.1 < old.age) ||
        moved;
      const candidate = now + (duration - age) * 1000;
      this.entries.set(grenade.id, {
        kind,
        owner: identity.owner,
        side,
        instance: identity.instance,
        age,
        position,
        // Identical/repeated snapshots cannot renew an expired grenade. Using
        // the earlier deadline also prevents the small clock from refilling.
        endsAt: restarted ? candidate : Math.min(old.endsAt, candidate),
      });
    }
    for (const id of this.entries.keys())
      if (!present.has(id)) this.entries.delete(id);
    for (const [id, identity] of this.identities)
      if (now - identity.lastSeen > 30000) this.identities.delete(id);
    while (this.identities.size > 128)
      this.identities.delete(this.identities.keys().next().value);
    if (this.roundInactive) this.identities.clear();
    for (const [id, retired] of this.retired)
      if (retired.absent && now - retired.lastSeen > 30000)
        this.retired.delete(id);
    while (this.retired.size > 128)
      this.retired.delete(this.retired.keys().next().value);
  }
  sample(id, now) {
    const entry = this.entries.get(id);
    if (!entry) return null;
    const remaining = Math.max(0, (entry.endsAt - now) / 1000);
    return {
      remaining,
      expired: remaining <= 0,
      show: remaining > 0 && remaining <= this.durations.countdown,
      fraction: Math.min(1, remaining / this.durations.countdown),
    };
  }
}

// GSI can retain a spent HE/flash entity with increasing lifetime for several
// seconds. Its standard fuse/stop evidence is presentation inference, not an
// exact game event. Explicit provider flags take priority and custom servers
// can calibrate heFuse/grace. Keep tombstones so leftover packets cannot revive
// the icon or emit a second ripple when the entity is finally removed.
export class GrenadeDetonations {
  constructor({ heFuse = 1.5, flashFuse = 1.5, grace = 0.2 } = {}) {
    this.heFuse = heFuse;
    this.flashFuse = flashFuse;
    this.grace = grace;
    this.key = "";
    this.records = new Map();
  }
  push(frame, now) {
    const key = `${frame.map}:${frame.round}`;
    if (key !== this.key) {
      this.records.clear();
      this.key = key;
    }
    const events = [];
    const combat =
      ["live", "bomb", "defuse"].includes(frame.phase) &&
      frame.roundState !== "over";
    const present = new Map(
      (frame.grenades || []).slice(0, 64).map((g) => [g.id, g]),
    );
    for (const grenade of present.values()) {
      const kind = grenadeKind(grenade.type);
      if (!["frag", "flashbang"].includes(kind)) {
        this.records.delete(grenade.id);
        continue;
      }
      let old = this.records.get(grenade.id);
      const age = knownAge(grenade, "lifetime")
        ? Math.max(0, Number(grenade.lifetime))
        : (old?.age ?? 0);
      const explicitOwner = grenadeOwner(grenade.owner);
      if (
        old &&
        (old.kind !== kind ||
          (explicitOwner && old.owner && old.owner !== explicitOwner) ||
          age + 0.1 < old.age)
      )
        old = null;
      const owner = explicitOwner || old?.owner || "";
      const fuse = kind === "flashbang" ? this.flashFuse : this.heFuse;
      const position = grenade.position || old?.position || null;
      const speed = Array.isArray(grenade.velocity)
        ? Math.hypot(...grenade.velocity)
        : null;
      const stopped =
        speed !== null
          ? speed <= 5
          : !!(
              old?.position &&
              position &&
              now - old.at >= 30 &&
              Math.hypot(...position.map((n, i) => n - old.position[i])) <= 2
            );
      const detonated =
        !!old?.detonated ||
        grenade.detonated === true ||
        (age >= fuse && stopped) ||
        age >= fuse + this.grace;
      if (
        combat &&
        detonated &&
        !old?.detonated &&
        position &&
        (old?.present || age <= fuse + this.grace + 0.1)
      )
        events.push({ id: grenade.id, position, owner });
      this.records.set(grenade.id, {
        kind,
        owner,
        age,
        position,
        at: now,
        detonated,
        present: true,
      });
    }
    for (const [id, record] of this.records) {
      if (present.has(id) || !record.present) continue;
      if (
        combat &&
        !record.detonated &&
        record.age >=
          (record.kind === "flashbang"
            ? Math.max(1, this.flashFuse - 0.25)
            : 1) &&
        record.position &&
        now - record.at < 1000
      )
        events.push({ id, position: record.position, owner: record.owner });
      record.detonated = true;
      record.present = false;
    }
    while (this.records.size > 128) {
      const unused = [...this.records].find(
        ([, record]) => !record.present,
      )?.[0];
      this.records.delete(unused ?? this.records.keys().next().value);
    }
    return events;
  }
  suppressed(id) {
    return !!this.records.get(id)?.detonated;
  }
}
