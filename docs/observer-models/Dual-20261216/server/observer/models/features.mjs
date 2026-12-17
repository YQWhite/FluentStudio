/**
 * FluentObserver — 20 维时空对枪特征工程 (训练与实时推理共享同一份数学契约)
 */

export const FEATURE_NAMES = [
  "min_enemy_fov_cos",
  "aim_alignment_exp",
  "min_enemy_dist_inv",
  "second_enemy_dist_inv",
  "closing_speed_norm",
  "crosshair_in_fov_count",
  "nearest_enemy_aim_at_me",
  "speed_norm",
  "yaw_ang_vel_norm",
  "pitch_ang_vel_norm",
  "health_norm",
  "armor_norm",
  "weapon_tier",
  "is_scoped",
  "flash_inv",
  "enemy_flash_avg",
  "height_adv",
  "teammate_support",
  "alive_ratio",
  "bomb_planted",
];

export const FEATURE_LABELS_ZH = [
  "准星指向敌人余弦",
  "高斯准星对齐度",
  "最近敌方距离倒数",
  "次近敌方距离倒数",
  "相对逼近速度",
  "视野内敌人数占比",
  "互瞄对枪指数",
  "移动速度归一化",
  "Yaw 甩枪角速度",
  "Pitch 压枪角速度",
  "当前生命值",
  "护甲值",
  "武器致死率档位",
  "狙击开镜状态",
  "自身未致盲程度",
  "最近敌人被闪程度",
  "高低差优势",
  "队友补枪距离",
  "双方存活人数差",
  "C4 安放状态",
];

export const NUM_FEATURES = FEATURE_NAMES.length;
export const MAX_PLAYERS = 10;

const WEAPON_TIER_MAP = new Map([
  ["awp", 1.0],
  ["weapon_awp", 1.0],
  ["ssg08", 0.78],
  ["weapon_ssg08", 0.78],
  ["scar20", 0.85],
  ["g3sg1", 0.85],
  ["ak47", 0.9],
  ["ak-47", 0.9],
  ["weapon_ak47", 0.9],
  ["sg556", 0.86],
  ["sg 553", 0.86],
  ["m4a1", 0.85],
  ["m4a4", 0.85],
  ["m4a1_silencer", 0.86],
  ["m4a1-s", 0.86],
  ["weapon_m4a1", 0.85],
  ["weapon_m4a1_silencer", 0.86],
  ["aug", 0.82],
  ["famas", 0.72],
  ["galilar", 0.74],
  ["galil ar", 0.74],
  ["deagle", 0.72],
  ["desert eagle", 0.72],
  ["weapon_deagle", 0.72],
  ["mp9", 0.65],
  ["mac10", 0.63],
  ["mac-10", 0.63],
  ["mp7", 0.62],
  ["p90", 0.62],
  ["ump45", 0.58],
  ["xm1014", 0.66],
  ["mag7", 0.64],
  ["nova", 0.58],
  ["usp_silencer", 0.5],
  ["usp-s", 0.5],
  ["glock", 0.46],
  ["p250", 0.52],
  ["fiveseven", 0.55],
  ["five-seven", 0.55],
  ["tec9", 0.56],
  ["tec-9", 0.56],
  ["cz75a", 0.54],
  ["elite", 0.48],
]);

export function weaponTier(name) {
  if (!name) return 0.15;
  const clean = String(name).trim().toLowerCase();
  if (WEAPON_TIER_MAP.has(clean)) return WEAPON_TIER_MAP.get(clean);
  if (clean.includes("awp")) return 1.0;
  if (clean.includes("ak")) return 0.9;
  if (clean.includes("m4")) return 0.85;
  if (clean.includes("deagle") || clean.includes("eagle")) return 0.72;
  if (clean.includes("knife") || clean.includes("bayonet") || clean.includes("karambit") || clean.includes("butterfly")) return 0.08;
  if (clean.includes("grenade") || clean.includes("flash") || clean.includes("smoke") || clean.includes("molotov") || clean.includes("decoy") || clean.includes("c4")) return 0.05;
  return 0.45;
}

export const DEFAULT_UTILITY_HEAD = {
  kindWeights: { smoke: 1.0, molotov: 0.95, flash: 0.88, he: 0.85, decoy: 0.35 },
  pitchLineupBoost: 0.12,
  steadyStanceBoost: 0.08,
  proximitySweetSpotBoost: 0.08,
};

/**
 * Identify throwable tactical utility (smoke / molotov / flash / HE / decoy)
 * across GSI weapon names, HLAE entity/class names, and CS2 demo names.
 */
export function classifyUtilityWeapon(weaponName, weaponType = "", head = DEFAULT_UTILITY_HEAD) {
  const clean = String(weaponName || "").trim().toLowerCase();
  const typeClean = String(weaponType || "").trim().toLowerCase();
  const kw = head?.kindWeights || DEFAULT_UTILITY_HEAD.kindWeights;

  if (!clean && typeClean !== "grenade") {
    return { isUtility: false, kind: null, label: "", tierWeight: 0 };
  }
  if (clean.includes("c4") || typeClean === "c4") {
    return { isUtility: false, kind: null, label: "", tierWeight: 0 };
  }
  if (clean.includes("smoke")) {
    return { isUtility: true, kind: "smoke", label: "烟雾弹", tierWeight: Number(kw.smoke ?? 1.0) };
  }
  if (clean.includes("molotov") || clean.includes("incgrenade") || clean.includes("incendiary")) {
    return { isUtility: true, kind: "molotov", label: "燃烧弹", tierWeight: Number(kw.molotov ?? 0.95) };
  }
  if (clean.includes("flash")) {
    return { isUtility: true, kind: "flash", label: "闪光弹", tierWeight: Number(kw.flash ?? 0.88) };
  }
  if (clean.includes("hegrenade") || clean.includes("he grenade") || clean.includes("he_grenade")) {
    return { isUtility: true, kind: "he", label: "高爆雷", tierWeight: Number(kw.he ?? 0.85) };
  }
  if (clean.includes("decoy")) {
    return { isUtility: true, kind: "decoy", label: "诱饵弹", tierWeight: Number(kw.decoy ?? 0.35) };
  }
  if (typeClean === "grenade" || clean.includes("grenade")) {
    return { isUtility: true, kind: "he", label: "道具", tierWeight: Number(kw.he ?? 0.75) };
  }
  return { isUtility: false, kind: null, label: "", tierWeight: 0 };
}

/**
 * Returns true strictly for projectile firearms / taser (never knives, C4, or grenades).
 */
export function isFirearmWeapon(weaponName, weaponType = "") {
  const clean = String(weaponName || "").trim().toLowerCase();
  const typeClean = String(weaponType || "").trim().toLowerCase();
  if (!clean && !typeClean) return false;
  if (
    typeClean === "knife" ||
    typeClean === "c4" ||
    typeClean === "grenade" ||
    clean.includes("knife") ||
    clean.includes("bayonet") ||
    clean.includes("karambit") ||
    clean.includes("butterfly") ||
    clean.includes("fists") ||
    clean.includes("melee") ||
    clean.includes("c4")
  ) {
    return false;
  }
  if (classifyUtilityWeapon(clean, typeClean).isUtility) return false;
  return true;
}

/**
 * Returns true if the damage weapon string represents CS2 utility/inferno rather than a bullet firearm.
 */
export function isUtilityDamageWeapon(weaponName) {
  const clean = String(weaponName || "").trim().toLowerCase();
  if (!clean) return false;
  return (
    clean.includes("hegrenade") ||
    clean.includes("inferno") ||
    clean.includes("molotov") ||
    clean.includes("incgrenade") ||
    clean.includes("incendiary") ||
    clean.includes("flash") ||
    clean.includes("smoke") ||
    clean.includes("decoy") ||
    clean.includes("grenade")
  );
}

function resolvePlayerTeamFromRoster(steamId, players) {
  if (!steamId || !Array.isArray(players)) return null;
  const p = players.find((pl) => String(pl.steamid || "") === String(steamId));
  if (!p) return null;
  if (p.team === "CT" || p.team === 3 || p.team_num === 3 || p.teamNum === 3) return "CT";
  if (p.team === "T" || p.team === 2 || p.team_num === 2 || p.teamNum === 2) return "T";
  return null;
}

/**
 * Returns true only for a genuine enemy-inflicted kill (rejects missing attacker, suicides, and teamkills).
 */
export function isRealEnemyKill(kill, players = null) {
  if (!kill || typeof kill !== "object") return false;
  const att = String(kill.attackerSteamId || "").trim();
  const vic = String(kill.victimSteamId || "").trim();
  if (!att) return false;
  if (vic && att === vic) return false;
  if (vic && Array.isArray(players)) {
    const attTeam = resolvePlayerTeamFromRoster(att, players);
    const vicTeam = resolvePlayerTeamFromRoster(vic, players);
    if (attTeam && vicTeam && attTeam === vicTeam) return false;
  }
  return true;
}

/**
 * Returns true only when `hurt` reflects meaningful enemy combat damage:
 * rejects missing attacker (fall/world), self-damage, friendly fire, flash/smoke/decoy impact bonks,
 * trivial utility chip (< minUtilityDmg), and cross-map chip damage beyond maxUtilityDist.
 */
export function isRealEnemyHurt(hurt, players = null, options = {}) {
  if (!hurt || typeof hurt !== "object") return false;
  const att = String(hurt.attackerSteamId || "").trim();
  const vic = String(hurt.victimSteamId || "").trim();
  if (!att) return false;
  if (vic && att === vic) return false;
  if (vic && Array.isArray(players)) {
    const attTeam = resolvePlayerTeamFromRoster(att, players);
    const vicTeam = resolvePlayerTeamFromRoster(vic, players);
    if (attTeam && vicTeam && attTeam === vicTeam) return false;
  }

  const wep = String(hurt.weapon || "").trim().toLowerCase();
  if (wep.includes("flash") || wep.includes("smoke") || wep.includes("decoy")) {
    return false;
  }

  const minFirearmDmg = Number(options.minFirearmDmg ?? 8);
  const minUtilityDmg = Number(options.minUtilityDmg ?? 25);
  const maxUtilityDist = options.maxUtilityDist ?? null;
  const minEnemyDist = options.minEnemyDist ?? null;
  const hasDmg = hurt.dmgHealth !== undefined && hurt.dmgHealth !== null;
  const dmg = hasDmg ? Number(hurt.dmgHealth) : null;

  if (isUtilityDamageWeapon(wep)) {
    if (hasDmg && dmg < minUtilityDmg) return false;
    if (
      maxUtilityDist !== null &&
      minEnemyDist !== null &&
      Number(minEnemyDist) > Number(maxUtilityDist) &&
      (!hasDmg || dmg < 45)
    ) {
      return false;
    }
    return true;
  }

  if (hasDmg && dmg < minFirearmDmg) return false;
  return true;
}

export function clamp(val, lo, hi) {
  return val < lo ? lo : val > hi ? hi : val;
}

export function wrapDeg(d) {
  let x = ((d + 180) % 360 + 360) % 360 - 180;
  return x;
}

/**
 * CS2 Source2 viewangles (pitch deg, yaw deg) -> unit forward vector
 */
export function anglesToForward(pitchDeg, yawDeg) {
  const p = (pitchDeg * Math.PI) / 180;
  const y = (yawDeg * Math.PI) / 180;
  const cp = Math.cos(p);
  return [cp * Math.cos(y), cp * Math.sin(y), -Math.sin(p)];
}

/**
 * Normalize a 10-player tick frame into:
 *  - features: Float32Array(10 * 20)
 *  - aliveMask: Uint8Array(10) (1 = alive, 0 = dead/empty)
 *  - teamIds: Int8Array(10) (0 = CT, 1 = T, -1 = unknown)
 *  - steamIds: string[10]
 *
 * Input players array items: { steamid, name, team ('CT'|'T'|2|3), alive, health, armor, x, y, z, pitch, yaw, vx, vy, vz, angVelYaw, angVelPitch, weapon, scoped, flash }
 */
export function buildTickFeatures(players, bombPlanted = false) {
  const features = new Float32Array(MAX_PLAYERS * NUM_FEATURES);
  const aliveMask = new Uint8Array(MAX_PLAYERS);
  const teamIds = new Int8Array(MAX_PLAYERS).fill(-1);
  const steamIds = new Array(MAX_PLAYERS).fill("");

  const normPlayers = players.slice(0, MAX_PLAYERS).map((p) => {
    const teamRaw = p.team ?? p.team_num;
    const isT = teamRaw === "T" || teamRaw === 2;
    const isCT = teamRaw === "CT" || teamRaw === 3;
    const teamIdx = isCT ? 0 : isT ? 1 : -1;
    const alive = Boolean(p.alive ?? p.is_alive ?? (Number(p.health) > 0));
    const x = Number(p.x ?? p.X ?? 0);
    const y = Number(p.y ?? p.Y ?? 0);
    const z = Number(p.z ?? p.Z ?? 0);
    const pitch = Number(p.pitch ?? 0);
    const yaw = Number(p.yaw ?? 0);
    const vx = Number(p.vx ?? 0);
    const vy = Number(p.vy ?? 0);
    const vz = Number(p.vz ?? 0);
    return {
      steamid: String(p.steamid || ""),
      teamIdx,
      alive: alive && teamIdx !== -1 && Number(p.health ?? 0) > 0,
      health: Number(p.health ?? 0),
      armor: Number(p.armor ?? p.armor_value ?? 0),
      x,
      y,
      z,
      pitch,
      yaw,
      vx,
      vy,
      vz,
      angVelYaw: Number(p.angVelYaw ?? 0),
      angVelPitch: Number(p.angVelPitch ?? 0),
      weapon: p.weapon ?? p.active_weapon_name ?? "",
      weaponType: p.weaponType || "",
      scoped: Boolean(p.scoped ?? p.is_scoped),
      flash: Number(p.flash ?? p.flash_duration ?? 0),
      fwd: anglesToForward(pitch, yaw),
    };
  });

  const isExplicitNonGun = (pl) =>
    Boolean((pl.weapon || pl.weaponType) && !isFirearmWeapon(pl.weapon, pl.weaponType));
  const isUtilityOrC4 = (pl) =>
    classifyUtilityWeapon(pl.weapon, pl.weaponType).isUtility ||
    String(pl.weapon || "").toLowerCase().includes("c4");

  let aliveCT = 0;
  let aliveT = 0;
  for (const p of normPlayers) {
    if (!p.alive) continue;
    if (p.teamIdx === 0) aliveCT++;
    else if (p.teamIdx === 1) aliveT++;
  }

  for (let i = 0; i < normPlayers.length; i++) {
    const p = normPlayers[i];
    steamIds[i] = p.steamid;
    teamIds[i] = p.teamIdx;
    if (!p.alive) {
      aliveMask[i] = 0;
      continue;
    }
    aliveMask[i] = 1;

    let bestCos = -1.0;
    let bestAlignExp = 0.0;
    let d1 = 1e9;
    let d2 = 1e9;
    let nearestEnemy = null;
    let inFovCount = 0;
    let bestClosing = 0.0;
    let mutualDuel = 0.0;

    let bestAllyDist = 1e9;

    for (let j = 0; j < normPlayers.length; j++) {
      if (i === j || !normPlayers[j].alive) continue;
      const q = normPlayers[j];
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const dz = q.z - p.z;
      const dist = Math.hypot(dx, dy, dz) + 1e-6;

      if (q.teamIdx === p.teamIdx) {
        if (dist < bestAllyDist) bestAllyDist = dist;
        continue;
      }

      const ux = dx / dist;
      const uy = dy / dist;
      const uz = dz / dist;

      const cosVal = clamp(p.fwd[0] * ux + p.fwd[1] * uy + p.fwd[2] * uz, -1, 1);
      const angleDeg = (Math.acos(cosVal) * 180) / Math.PI;
      const alignExp = Math.exp(-Math.pow(angleDeg / 18.0, 2));

      // Enemy aiming back at p
      const cosBack = clamp(-(q.fwd[0] * ux + q.fwd[1] * uy + q.fwd[2] * uz), -1, 1);
      const backDeg = (Math.acos(cosBack) * 180) / Math.PI;
      const backExp = Math.exp(-Math.pow(backDeg / 20.0, 2));
      let duelScore = Math.sqrt(alignExp * backExp) * (1.0 / (1.0 + dist / 1400.0));
      if (isUtilityOrC4(q) || (isExplicitNonGun(q) && dist > 220)) {
        duelScore *= 0.15;
      }
      if (duelScore > mutualDuel) mutualDuel = duelScore;

      if (cosVal > bestCos) bestCos = cosVal;
      if (alignExp > bestAlignExp) bestAlignExp = alignExp;
      if (angleDeg < 25.0) inFovCount++;

      // Relative closing velocity along line of sight
      const rvx = p.vx - q.vx;
      const rvy = p.vy - q.vy;
      const rvz = p.vz - q.vz;
      const closing = rvx * ux + rvy * uy + rvz * uz;

      if (dist < d1) {
        d2 = d1;
        d1 = dist;
        nearestEnemy = q;
        bestClosing = closing;
      } else if (dist < d2) {
        d2 = dist;
      }
    }

    const pNonGunAtRange = isUtilityOrC4(p) || (isExplicitNonGun(p) && d1 > 220);
    if (pNonGunAtRange) {
      bestAlignExp *= 0.25;
      mutualDuel *= 0.2;
    }
    const combatVelGate =
      d1 < 1e8 && !pNonGunAtRange
        ? clamp(1.0 - Math.max(0, d1 - 950) / 850, 0, 1) * clamp((bestCos - 0.5) / 0.4, 0, 1)
        : 0;

    const myAllies = p.teamIdx === 0 ? aliveCT : aliveT;
    const myEnemies = p.teamIdx === 0 ? aliveT : aliveCT;
    const base = i * NUM_FEATURES;

    features[base + 0] = (bestCos + 1) * 0.5;
    features[base + 1] = bestAlignExp;
    features[base + 2] = d1 < 1e8 ? 1.0 / (1.0 + d1 / 600.0) : 0.0;
    features[base + 3] = d2 < 1e8 ? 1.0 / (1.0 + d2 / 600.0) : 0.0;
    features[base + 4] = clamp(bestClosing / 250.0, -1, 1) * 0.5 + 0.5;
    features[base + 5] = Math.min(3, inFovCount) / 3.0;
    features[base + 6] = clamp(mutualDuel * 1.4, 0, 1);
    features[base + 7] = Math.min(260.0, Math.hypot(p.vx, p.vy, p.vz)) / 260.0;
    features[base + 8] = (Math.min(180.0, Math.abs(p.angVelYaw)) / 180.0) * (0.25 + 0.75 * combatVelGate);
    features[base + 9] = (Math.min(90.0, Math.abs(p.angVelPitch)) / 90.0) * combatVelGate;
    features[base + 10] = clamp(p.health / 100.0, 0, 1);
    features[base + 11] = clamp(p.armor / 100.0, 0, 1);
    features[base + 12] = weaponTier(p.weapon);
    features[base + 13] = p.scoped ? 1.0 : 0.0;
    features[base + 14] = 1.0 - clamp(p.flash / 3.0, 0, 1);
    features[base + 15] = nearestEnemy ? clamp(nearestEnemy.flash / 3.0, 0, 1) : 0.0;
    features[base + 16] = nearestEnemy ? clamp((p.z - nearestEnemy.z) / 250.0, -1, 1) * 0.5 + 0.5 : 0.5;
    features[base + 17] = bestAllyDist < 1e8 ? 1.0 / (1.0 + bestAllyDist / 500.0) : 0.0;
    features[base + 18] = clamp((myAllies - myEnemies) / 10.0 + 0.5, 0, 1);
    features[base + 19] = bombPlanted ? 1.0 : 0.0;
  }

  return { features, aliveMask, teamIds, steamIds };
}
