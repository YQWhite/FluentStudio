export function bombPlayerId(value) {
  const id = String(value ?? "").trim();
  return /^(?:0+|-1|none|null|undefined|unknown)$/i.test(id) ? "" : id;
}
const grounded = new Set([
  "dropped",
  "planted",
  "defusing",
  "defused",
  "exploded",
]);
const resolved = new Set(["planted", "defusing", "defused", "exploded"]);
const freeze = (frame) =>
  frame.phase === "freezetime" || frame.roundState === "freezetime";
const ended = (frame) =>
  frame.roundState === "over" ||
  ["over", "waiting", "gameover", "intermission"].includes(frame.phase);
const living = (frame) =>
  (frame.players || []).filter((player) => player.hp > 0);
const validPosition = (position) =>
  Array.isArray(position) &&
  position.length >= 3 &&
  position.slice(0, 3).every(Number.isFinite);
const signature = (bomb) =>
  bomb
    ? JSON.stringify([
        bomb.state || "",
        grounded.has(bomb.state) ? "" : bombPlayerId(bomb.player),
        validPosition(bomb.position) ? bomb.position.slice(0, 3) : null,
      ])
    : "";
export function inventoryBombCarrier(frame) {
  const candidates = living(frame).filter((player) =>
    (player.weapons || []).some(
      (weapon) =>
        String(weapon.name || "")
          .replace(/^weapon_/i, "")
          .toLowerCase() === "c4" ||
        String(weapon.type || "")
          .replace(/\s/g, "")
          .toLowerCase() === "c4",
    ),
  );
  return candidates.length === 1 ? candidates[0].id : null;
}
function attachedDroppedCarrier(frame) {
  if (frame.bomb?.state !== "dropped") return null;
  const inventory = inventoryBombCarrier(frame);
  if (!inventory || bombPlayerId(frame.bomb.player) !== inventory) return null;
  const holder = living(frame).find((player) => player.id === inventory);
  if (!validPosition(holder?.position) || !validPosition(frame.bomb.position))
    return null;
  const [x, y, z] = frame.bomb.position.map(
    (value, axis) => value - holder.position[axis],
  );
  // The recorded live feed reports a holstered C4 as "dropped" while its
  // entity stays attached at the holder's XY and 40 units above their origin.
  // Require all three independent clues: unique inventory, matching SteamID
  // and attachment position. Nearby ground bombs must not override a drop.
  return Math.hypot(x, y) <= 2 && Math.abs(z - 40) <= 2 ? inventory : null;
}
function fromEvidence(frame, ignoreGround = false) {
  if (ended(frame)) return null;
  const state = frame.bomb?.state;
  const attached = attachedDroppedCarrier(frame);
  if (attached) return attached;
  if (grounded.has(state) && !ignoreGround) return null;
  const owner = bombPlayerId(frame.bomb?.player);
  if (
    ["carried", "planting"].includes(state) &&
    owner &&
    living(frame).some((player) => player.id === owner)
  )
    return owner;
  return inventoryBombCarrier(frame);
}
export function resolveBombCarrier(frame) {
  if (ended(frame)) return null;
  // Every fresh renderer receives the server's decision, including an explicit
  // null for a ground bomb whose inventory removal has not arrived yet.
  if (Object.hasOwn(frame, "bombCarrier")) {
    const id = bombPlayerId(frame.bombCarrier);
    return id && living(frame).some((player) => player.id === id) ? id : null;
  }
  // Legacy/direct frames lack the server's lifecycle history. A completed bomb
  // cannot coexist with a fresh freeze-time inventory; an explicit drop can.
  const stale =
    freeze(frame) &&
    resolved.has(frame.bomb?.state) &&
    !!inventoryBombCarrier(frame);
  return fromEvidence(frame, stale);
}

export class BombCarrierResolver {
  constructor() {
    this.reset();
  }
  reset() {
    this.source = "";
    this.key = "";
    this.phase = "";
    this.lastSignature = "";
    this.staleSignature = "";
    this.groundKnown = false;
    this.groundInventory = null;
    this.inventoryCleared = false;
  }
  // 用上次确认的持有者补齐短暂缺字段的包，同时允许掉落、安包和换回合清除旧记录。
  apply(frame) {
    const source = bombPlayerId(frame.providerId);
    if (source && this.source && source !== this.source) this.reset();
    if (source) this.source = source;
    const key = `${frame.map}:${frame.round}`;
    const sameMap = this.key.startsWith(`${frame.map}:`);
    const newStart =
      key !== this.key ||
      (freeze(frame) && ["warmup", "waiting"].includes(this.phase));
    const previous = sameMap ? this.lastSignature : "";
    if (newStart) {
      this.lastSignature = "";
      this.staleSignature = "";
      this.groundKnown = false;
      this.groundInventory = null;
      this.inventoryCleared = false;
    }
    const inventory = inventoryBombCarrier(frame);
    const attached = attachedDroppedCarrier(frame);
    const bomb = frame.bomb;
    const state = bomb?.state;
    const stamp = signature(bomb);
    if (this.staleSignature && stamp && stamp !== this.staleSignature)
      this.staleSignature = "";
    if (freeze(frame) && !this.groundKnown && grounded.has(state)) {
      // Plant/defuse terminal states are stale during freeze time. A positioned
      // drop remains authoritative unless it is the unchanged prior-round bomb.
      if (
        resolved.has(state) ||
        (state === "dropped" &&
          inventory &&
          (!validPosition(bomb.position) || (newStart && previous === stamp)))
      )
        this.staleSignature = stamp;
    }
    const stale = !!stamp && stamp === this.staleSignature;
    if (grounded.has(state) && !stale && !attached) {
      this.groundKnown = true;
      this.groundInventory = inventory;
      this.inventoryCleared ||= !inventory;
    } else if (attached || ["carried", "planting"].includes(state)) {
      this.groundKnown = false;
      this.inventoryCleared = false;
    }
    if (this.groundKnown && !inventory) this.inventoryCleared = true;
    let carrier = fromEvidence(frame, stale);
    if (!state && this.groundKnown) {
      // A disappearing bomb component alone is not evidence of a pickup. Wait
      // for carried/planting, a different holder, or a clear→C4 inventory edge.
      const pickup =
        inventory &&
        (this.inventoryCleared || inventory !== this.groundInventory);
      if (pickup) this.groundKnown = false;
      else carrier = null;
    }
    this.key = key;
    this.phase = frame.phase;
    this.lastSignature = stamp || this.lastSignature;
    return { ...frame, bombCarrier: carrier };
  }
}
