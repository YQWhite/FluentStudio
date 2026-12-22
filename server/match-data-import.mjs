import crypto from 'node:crypto';
import { merge, validateSettings } from '../shared/model.mjs';
import { isSteamId, validateLibrary } from '../shared/library.mjs';
import { validateAvatarSource } from '../shared/data-source.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
export function safeDataTree(value, depth = 0) {
  if (depth > 24) throw new Error('JSON 嵌套层数过多');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('JSON 包含不允许的原型字段');
    safeDataTree(child, depth + 1);
  }
}
function keys(value, allowed, name) {
  if (!object(value)) throw new Error(`${name} 必须是 JSON 对象`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw new Error(`${name} 不支持字段：${key}`);
}
const playerFields = ['steamId', 'name', 'realName', 'country', 'isCoach', 'avatar', 'portrait', 'cameraUrl', 'cameraEnabled', 'avatarJsonUrl', 'avatarJsonPath'];
const settingFields = {
  matchRules: ['bestOf', 'autoSides', 'regulationHalf', 'overtimeHalf'],
  focus: ['showAvatar', 'showAvatarBackground', 'showPortrait', 'hideDefaultAvatar', 'hideRosterDefaultAvatars'],
  visible: ['scoreboard', 'rosters', 'radar', 'focus', 'series', 'announcement', 'killfeed'],
  broadcast: ['showGG', 'autoResults', 'economyCurve', 'overtimePersistent', 'pauseBrowserAudio', 'pauseSystemAudio', 'overtimeIntroSeconds', 'motion', 'ctColor', 'tColor', 'scene', 'title', 'subtitle', 'sponsorLogo', 'brandText', 'location', 'transition'],
  announcement: ['visible', 'title', 'subtitle'], sponsors: ['enabled', 'interval', 'items'],
  radar: ['fps', 'effects', 'quality', 'size', 'opacity'], output: ['width', 'height', 'safeArea'],
};
export function validateMatchData(input) {
  safeDataTree(input);
  if (object(input)) {
    input = structuredClone(input);
    for (const key of ['settings','players','teams','veto']) if (input[key] === null) delete input[key];
    if (object(input.settings)) for (const key of Object.keys(input.settings)) if (input.settings[key] === null) delete input.settings[key];
    if (object(input.teams)) for (const slot of ['A','B']) if (input.teams[slot] === null) delete input.teams[slot];
    for (const row of [...(Array.isArray(input.players) ? input.players : []), ...Object.values(object(input.teams) ? input.teams : {})]) if (object(row)) {
      for (const key of Object.keys(row)) if (row[key] === null && !['steamId','id','roster','coachSteamId'].includes(key)) delete row[key];
    }
  }
  keys(input, ['format', 'version', 'matchId', 'updatedAt', 'settings', 'players', 'teams', 'veto'], '比赛 JSON');
  if (input.format !== 'fluent-match-data' || input.version !== 1) throw new Error('比赛 JSON 需要 format: "fluent-match-data" 和 version: 1');
  if (input.matchId !== undefined && (typeof input.matchId !== 'string' || input.matchId.length > 160)) throw new Error('matchId 应为不超过 160 字符的字符串');
  if (input.updatedAt !== undefined && (typeof input.updatedAt !== 'string' || input.updatedAt.length > 80)) throw new Error('updatedAt 应为日期时间字符串');
  if (input.settings !== undefined) {
    keys(input.settings, ['event', 'stage', 'mapScoreSync', ...Object.keys(settingFields)], 'settings');
    for (const [key, fields] of Object.entries(settingFields)) if (own(input.settings, key)) keys(input.settings[key], fields, `settings.${key}`);
    if (input.settings.broadcast?.transition) keys(input.settings.broadcast.transition, ['style', 'durationMs', 'color', 'accent', 'logo'], 'settings.broadcast.transition');
  }
  if (input.players !== undefined) {
    if (!Array.isArray(input.players) || input.players.length > 1000) throw new Error('players 应为最多 1000 人的数组');
    const seen = new Set();
    for (const row of input.players) {
      keys(row, playerFields, 'players');
      if (!isSteamId(row.steamId) || seen.has(row.steamId)) throw new Error('players 中的 SteamID64 应为唯一的 17 位数字字符串');
      seen.add(row.steamId);
      validateAvatarSource(row.avatarJsonUrl === undefined ? '' : row.avatarJsonUrl, row.avatarJsonPath === undefined ? 'avatar' : row.avatarJsonPath);
    }
  }
  if (input.veto !== undefined) {
    if (!Array.isArray(input.veto) || input.veto.length > 7 || input.veto.some(row => !object(row))) throw new Error('veto 应为最多 7 条的地图 BP 对象数组');
    const ordered = input.veto.some(row => own(row, 'order'));
    if (ordered && (input.veto.some(row => !Number.isInteger(row.order) || row.order < 1 || row.order > 7) ||
        new Set(input.veto.map(row => row.order)).size !== input.veto.length)) throw new Error('每条 veto 的 order 都应为 1–7 的唯一整数');
  }
  if (input.teams !== undefined) {
    keys(input.teams, ['A', 'B'], 'teams');
    for (const [slot, team] of Object.entries(input.teams)) keys(team, ['id', 'name', 'short', 'logo', 'color', 'side', 'series', 'roster', 'coachSteamId'], `teams.${slot}`);
  }
  if (!['settings', 'players', 'teams', 'veto'].some(key => own(input, key)) && !input.matchId?.trim()) throw new Error('比赛 JSON 没有可配置的比赛或选手数据');
  const result = structuredClone(input);
  if (result.veto?.some(row => own(row, 'order'))) result.veto.sort((a, b) => a.order - b.order);
  return result;
}

// Only fields actually present in the feed are changed; SteamID profiles and team IDs are upserts.
export function buildMatchImport(settings, input) {
  const next = merge(structuredClone(settings), input.settings || {});
  next.library = structuredClone(settings.library);
  next.players = structuredClone(settings.players);
  const summary = { addedPlayers: 0, updatedPlayers: 0, teams: 0, coaches: 0, images: 0 };
  for (const row of input.players || []) {
    let player = next.library.players.find(player => player.steamId === row.steamId);
    if (!player) {
      player = { steamId: row.steamId, name: row.name || row.steamId, realName: '', country: '', avatar: '', portrait: '', isCoach: false };
      next.library.players.push(player); summary.addedPlayers++;
    } else summary.updatedPlayers++;
    Object.assign(player, row);
    if (next.players[row.steamId]) {
      for (const key of ['name', 'avatar']) if (own(row, key)) delete next.players[row.steamId][key];
      if (!Object.keys(next.players[row.steamId]).length) delete next.players[row.steamId];
    }
  }
  for (const [slot, row] of Object.entries(input.teams || {})) {
    const id = row.id ?? next.teams[slot].poolId ?? `team-feed-${crypto.createHash('sha256').update(row.name || next.teams[slot].name).digest('hex').slice(0, 16)}`;
    const previous = next.library.teams.find(team => team.id === id);
    const team = { id, name: previous?.name || next.teams[slot].name, short: previous?.short || next.teams[slot].short,
      logo: previous?.logo ?? next.teams[slot].logo, color: previous?.color || next.teams[slot].color,
      roster: [...(previous?.roster || next.teams[slot].roster || [])] };
    for (const key of ['name', 'short', 'logo', 'color', 'roster']) if (own(row, key)) team[key] = structuredClone(row[key]);
    if (!Array.isArray(team.roster)) throw new Error(`teams.${slot}.roster 应为 SteamID 字符串数组`);
    if (own(row, 'coachSteamId')) {
      const steamId = row.coachSteamId;
      if (steamId !== null && steamId !== '' && !isSteamId(steamId)) throw new Error(`teams.${slot}.coachSteamId 无效`);
      if (steamId) {
        let coach = next.library.players.find(player => player.steamId === steamId);
        if (!coach) { coach = { steamId, name: steamId, realName: '', country: '', avatar: '', portrait: '', isCoach: true }; next.library.players.push(coach); summary.addedPlayers++; }
        if (input.players?.some(player => player.steamId === steamId && player.isCoach === false)) throw new Error(`教练 ${steamId} 的 isCoach 不能为 false`);
        coach.isCoach = true;
        if (!team.roster.includes(steamId)) team.roster.push(steamId);
        next.broadcast.coaches[slot] = { steamId, name: coach.name, avatar: coach.avatar };
        summary.coaches++;
      } else {
        team.roster = team.roster.filter(id => !next.library.players.find(player => player.steamId === id)?.isCoach);
        next.broadcast.coaches[slot] = { steamId: '', name: '', avatar: '' };
      }
    }
    for (const steamId of team.roster) {
      if (!isSteamId(steamId)) throw new Error('阵容需要有效的 SteamID64 字符串');
      if (!next.library.players.some(player => player.steamId === steamId)) { next.library.players.push({ steamId, name: steamId, realName: '', country: '', avatar: '', portrait: '', isCoach: false }); summary.addedPlayers++; }
    }
    if (previous) Object.assign(previous, team); else next.library.teams.push(team);
    const matchTeam = { ...next.teams[slot], poolId: id, roster: [...team.roster] };
    for (const key of ['name', 'short', 'logo', 'color', 'side', 'series']) if (own(row, key)) matchTeam[key] = row[key];
    // A newly bound pool team supplies all its presentation fields.
    if (settings.teams[slot].poolId !== id) for (const key of ['name', 'short', 'logo', 'color']) matchTeam[key] = team[key];
    next.teams[slot] = matchTeam;
    summary.teams++;
  }
  if (input.teams && next.teams.A.poolId && next.teams.A.poolId === next.teams.B.poolId) throw new Error('比赛双方不能绑定同一个战队 ID');
  if (input.teams && (next.teams.A.roster || []).some(id => next.teams.B.roster?.includes(id))) throw new Error('同一位选手或教练不能同时加入比赛双方');
  if (own(input, 'veto')) {
    if (!Array.isArray(input.veto)) throw new Error('veto 应为地图 BP 数组');
    next.veto = input.veto.map(({ order, ...row }) => ({ score: '', state: 'next', picker: row.pickerKey === 'decider' ? 'DECIDER' : row.pickerKey ? `${next.teams[row.pickerKey]?.short || row.pickerKey} ${row.action === 'ban' ? 'BAN' : 'PICK'}` : '', ...row }));
  }
  validateLibrary(next.library);
  validateSettings(next);
  return { settings: next, summary };
}

export function changedMatchData(previous, current) {
  if (!previous) return structuredClone(current);
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function changes(before, after) {
    if (!object(after)) return equal(before, after) ? undefined : structuredClone(after);
    const result = {};
    for (const [key, value] of Object.entries(after)) {
      const changed = changes(before?.[key], value);
      if (changed !== undefined) result[key] = changed;
    }
    return Object.keys(result).length ? result : undefined;
  }
  const result = { format: current.format, version: 1, matchId: current.matchId };
  for (const key of ['settings', 'teams', 'veto']) {
    const changed = changes(previous[key], current[key]);
    if (changed !== undefined) result[key] = changed;
  }
  if (result.teams) for (const [slot, row] of Object.entries(result.teams)) if (current.teams[slot].id) row.id = current.teams[slot].id;
  const players = (current.players || []).flatMap(row => {
    const before = previous.players?.find(player => player.steamId === row.steamId);
    const patch = changes(before, row);
    return patch ? [{ ...patch, steamId: row.steamId }] : [];
  });
  if (players.length) result.players = players;
  return result;
}
