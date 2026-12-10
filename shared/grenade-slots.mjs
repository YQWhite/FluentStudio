const nameOf = (weapon) =>
  String(weapon.name || "")
    .toLowerCase()
    .replace(/^weapon_/, "");
const typeOf = (weapon) =>
  String(weapon.type || "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
const flashNames = new Set(["flashbang", "flash"]);
export const grenadeOrder = (weapon) => {
  const name = nameOf(weapon);
  if (["hegrenade", "frag", "he"].includes(name)) return 0;
  if (
    [
      "molotov",
      "incgrenade",
      "incendiary",
      "incendiarygrenade",
      "firebomb",
    ].includes(name)
  )
    return 1;
  if (["smokegrenade", "smoke"].includes(name)) return 2;
  if (flashNames.has(name)) return 3;
  return 4;
};

// GSI may describe two flashes as separate weapon keys, or as one counted
// weapon. Keep the original weapon key and logical remaining units separate.
export class GrenadeSlots {
  constructor() {
    this.key = "";
    this.groups = new Map();
    this.active = null;
  }
  update(weapons, key = "") {
    if (this.key !== key) {
      this.key = key;
      this.groups.clear();
      this.active = null;
    }
    const occurrence = new Map();
    const present = new Set();
    const slots = [];
    const separateFlashes =
      weapons.filter(
        (weapon) =>
          typeOf(weapon) === "grenade" && flashNames.has(nameOf(weapon)),
      ).length > 1;
    for (const weapon of weapons) {
      if (typeOf(weapon) !== "grenade") continue;
      const name = nameOf(weapon);
      const ordinal = occurrence.get(name) || 0;
      occurrence.set(name, ordinal + 1);
      const id = String(weapon.id || `${name}:${ordinal}`);
      present.add(id);
      const count =
        flashNames.has(name) && !separateFlashes
          ? Math.max(
              1,
              Math.min(
                2,
                Math.round(
                  (Number(weapon.ammo) || 0) + (Number(weapon.reserve) || 0),
                ),
              ),
            )
          : 1;
      let group = this.groups.get(id);
      if (!group || group.name !== name) group = { name, units: [], next: 0 };
      while (group.units.length > count) {
        const used = group.units.includes(this.active)
          ? this.active
          : group.units[0];
        group.units.splice(group.units.indexOf(used), 1);
      }
      while (group.units.length < count)
        group.units.push(`${id}:${group.next++}`);
      this.groups.set(id, group);
      for (const unit of group.units)
        slots.push({
          ...weapon,
          instance: unit,
          active: false,
          candidate: !!weapon.active,
        });
    }
    for (const id of this.groups.keys())
      if (!present.has(id)) this.groups.delete(id);
    slots.sort((a, b) => grenadeOrder(a) - grenadeOrder(b));
    const candidates = slots.filter((slot) => slot.candidate);
    const equipped =
      candidates.find((slot) => slot.instance === this.active) || candidates[0];
    this.active = equipped?.instance || null;
    return slots.map(({ candidate, ...slot }) => ({
      ...slot,
      active: slot.instance === this.active,
    }));
  }
}

export const grenadeSlots = (weapons) => new GrenadeSlots().update(weapons);
