import { resolveIdentity } from './library.mjs';
import { resolveTeams } from './match-rules.mjs';

// 固定 SteamID 可在选手未上场时读取档案；左右队伍槽位则跟随实时换边。
export function resolveCanvasPlayer(element, settings, match) {
  if (element.playerSource === 'steamId') {
    if (!element.steamId) return null;
    return match.players.find(player => player.id === element.steamId) ||
      (settings.library.players.some(player => player.steamId === element.steamId) ? { id: element.steamId, name: '', team: 'CT' } : null);
  }
  if (element.playerSource === 'rosterLeft' || element.playerSource === 'rosterRight') {
    const team = resolveTeams(settings, match)[element.playerSource === 'rosterLeft' ? 'A' : 'B'];
    return match.players.filter(player => player.team === team.side)[(element.playerSlot || 1) - 1] || null;
  }
  return match.players.find(player => player.id === match.observed) || null;
}

export function resolveCanvasPlayerImage(element, settings, match) {
  const player = resolveCanvasPlayer(element, settings, match);
  const identity = player ? resolveIdentity(settings, player) : null;
  return { src: identity?.[element.assetField === 'portrait' ? 'portrait' : 'avatar'] || element.asset || '', steamId: player?.id || '', name: identity?.name || '' };
}
