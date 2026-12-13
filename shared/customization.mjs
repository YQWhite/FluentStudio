import { isSteamId, validateLibrary } from './library.mjs';
import { validateCanvasAsset } from './canvas-elements.mjs';
import { validateAvatarSource } from './data-source.mjs';

// Apply only explicitly submitted fields to the latest profile. Match bindings,
// cameras and personal details remain in the single SteamID library.
export function updatePlayerCustomization(settings, input, livePlayers = []) {
  const fields = ['name', 'avatar', 'portrait', 'isCoach', 'avatarJsonUrl', 'avatarJsonPath'];
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => key !== 'steamId' && !fields.includes(key))) throw new Error('自定义选手字段无效');
  if (!isSteamId(input.steamId)) throw new Error('请输入有效的 17 位 SteamID64');
  const changed = fields.filter(key => Object.hasOwn(input, key));
  if (!changed.length) throw new Error('请提交需要更新的选手信息');
  const patch = {};
  for (const key of changed) {
    if (key === 'name') {
      if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 60 || /[\u0000-\u001f\u007f]/.test(input.name)) throw new Error('选手名称需要 1–60 个字符');
      patch.name = input.name.trim();
    } else if (key === 'isCoach') {
      if (typeof input.isCoach !== 'boolean') throw new Error('教练设置无效');
      patch.isCoach = input.isCoach;
    } else if (key === 'avatarJsonUrl' || key === 'avatarJsonPath') patch[key] = input[key];
    else patch[key] = validateCanvasAsset(input[key]);
  }
  const library = structuredClone(settings.library);
  let player = library.players.find(entry => entry.steamId === input.steamId);
  if (!player) {
    player = { steamId: input.steamId, name: livePlayers.find(entry => entry.id === input.steamId)?.name?.slice(0, 60) || input.steamId, realName: '', country: '', avatar: '', portrait: '' };
    library.players.push(player);
  }
  Object.assign(player, patch);
  validateAvatarSource(player.avatarJsonUrl ?? '', player.avatarJsonPath ?? 'avatar');
  const players = structuredClone(settings.players);
  // Old per-match overrides used to outrank the library. Explicit edits here
  // replace that same field, while unrelated overrides are retained.
  if (Object.hasOwn(players, input.steamId)) {
    if (Object.hasOwn(input, 'name')) delete players[input.steamId].name;
    if (Object.hasOwn(input, 'avatar')) delete players[input.steamId].avatar;
    if (!Object.keys(players[input.steamId]).length) delete players[input.steamId];
  }
  return { library: validateLibrary(library), players };
}
