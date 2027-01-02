// 队伍池使用稳定 ID；未绑定资料库的比赛队伍使用 A/B 槽位。
export function voiceTeams(settings) {
  const list = [];
  for (const slot of ['A', 'B']) {
    const team = settings.teams[slot];
    list.push({ id: team.poolId || slot, name: team.name, logo: team.logo, slot,
      roster: team.roster || [], side: team.side });
  }
  for (const team of settings.library.teams)
    if (!list.some(item => item.id === team.id)) list.push({ ...team, slot: null, side: null });
  return list;
}

export function voiceTeamSlot(settings, id) {
  return ['A', 'B'].find(key => (settings.teams[key].poolId || key) === id) || null;
}

export function timeoutCoach(settings, key) {
  const configured = settings.broadcast.coaches[key]?.steamId;
  const coaches = settings.library.players.filter(player => player.isCoach === true);
  const player = configured ? coaches.find(player => player.steamId === configured)
    : coaches.find(player => settings.teams[key].roster?.includes(player.steamId));
  if (!player) return null;
  return { ...player, name: settings.players[player.steamId]?.name || player.name,
    avatar: settings.players[player.steamId]?.avatar || player.avatar };
}

export function voiceActivity(bots, settings, now = Date.now()) {
  const result = {};
  for (const bot of bots) {
    if (!bot.teamId || bot.phase !== 'connected' || !bot.updatedAt || now - bot.updatedAt > 1800) continue;
    for (const member of bot.members) {
      const binding = bot.bindings.find(entry => entry.uid === member.uid && entry.channel === bot.channel?.id);
      if (!binding || !member.uid || member.identityConflict ||
          !member.inChannel || !member.connected || !member.published || member.micMuted === true || !member.speaking) continue;
      const slot = voiceTeamSlot(settings, binding.teamId);
      if (!slot) continue;
      result[binding.steamId] = { speaking: true, team: slot, level: Math.min(1, Math.max(0, member.volume || 0)) };
    }
  }
  return result;
}
