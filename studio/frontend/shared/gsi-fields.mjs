// Editor/demo data follows Valve's GSI field names without exposing the local auth token.
export function gsiFromMatch(match) {
  const allplayers = Object.fromEntries((match.players || []).map((p) => [p.id, {
    steamid: p.id, name: p.name, team: p.team, observer_slot: p.slot,
    state: { health: p.hp, armor: p.armor, helmet: p.helmet, money: p.money, flashed: p.flashed, smoked: p.smoked, burning: p.burning, equip_value: p.equipValue, round_kills: p.roundKills, defusekit: p.defuse },
    match_stats: { kills: p.kills, deaths: p.deaths, assists: p.assists, mvps: 0, score: 0 },
    position: p.position?.join(", ") || "", forward: p.forward?.join(", ") || "",
    weapons: Object.fromEntries((p.weapons || []).map((w, i) => [`weapon_${i}`, { name: w.name, type: w.type, state: w.active ? "active" : "holstered", ammo_clip: w.ammo, ammo_reserve: w.reserve }])),
  }]));
  return { provider: { name: "Counter-Strike 2", steamid: match.providerId || "", timestamp: Math.floor(Date.now() / 1000) },
    map: { name: match.map, mode: "competitive", phase: match.mapPhase || "live", round: match.roundIndex ?? match.round,
      team_ct: { name: match.teamNames?.CT, score: match.score?.CT || 0 },
      team_t: { name: match.teamNames?.T, score: match.score?.T || 0 } },
    round: { phase: match.roundState || match.phase, win_team: match.winner },
    player: allplayers[match.observed] || {}, allplayers,
    phase_countdowns: { phase: match.phase, phase_ends_in: String(match.countdown || 0) },
    bomb: match.bomb || {}, allgrenades: Object.fromEntries((match.grenades || []).map((g) => [g.id, g])),
  };
}

export function publicGsi(input) {
  const { auth, previously, added, ...publicFields } = input;
  return publicFields;
}

export function excludeGsiCoaches(input, coaches) {
  if (!coaches.size) return input;
  const next = { ...input };
  if (input.allplayers) {
    next.allplayers = Object.fromEntries(Object.entries(input.allplayers).filter(([id]) => !coaches.has(id)));
  }
  if (coaches.has(input.player?.steamid)) delete next.player;
  return next;
}
