import { cameraUrl } from "./camera.mjs";
import { validateAvatarSource } from './data-source.mjs';
// SteamID64 is always a decimal string: Number loses precision beyond 2^53.
export const isSteamId = (value) =>
  typeof value === "string" && /^7656119\d{10}$/.test(value);
const localImage = (value) =>
  typeof value === "string" &&
  value.length < 2000 &&
  (!value || /^\/(assets|uploads)\/[\w./% -]+$/.test(value)) &&
  !value.includes("..");
const text = (value, max) => typeof value === "string" && value.length <= max;
export function validateLibrary(library) {
  if (
    !library ||
    !Array.isArray(library.players) ||
    !Array.isArray(library.teams) ||
    library.players.length > 1000 ||
    library.teams.length > 200
  )
    throw new Error("选手池 / 战队池格式或数量无效");
  const ids = new Set();
  for (const player of library.players) {
    if (!isSteamId(player.steamId))
      throw new Error(
        "请输入 17 位 SteamID64（以 7656119 开头），不要使用昵称或数字类型",
      );
    if (ids.has(player.steamId))
      throw new Error(`SteamID 重复：${player.steamId}`);
    ids.add(player.steamId);
    if (player.isCoach !== undefined && typeof player.isCoach !== "boolean")
      throw new Error("教练设置无效");
    if (
      !text(player.name, 60) ||
      !player.name.trim() ||
      !text(player.realName, 100) ||
      !text(player.country, 20) ||
      !localImage(player.avatar)
    )
      throw new Error("选手姓名、地区或头像路径无效");
    cameraUrl(player.cameraUrl);
    validateAvatarSource(player.avatarJsonUrl === undefined ? '' : player.avatarJsonUrl, player.avatarJsonPath === undefined ? 'avatar' : player.avatarJsonPath);
    if (player.portrait !== undefined && !localImage(player.portrait))
      throw new Error("选手半身立绘路径无效");
    if (
      player.cameraEnabled !== undefined &&
      typeof player.cameraEnabled !== "boolean"
    )
      throw new Error("摄像头启用状态无效");
  }
  const teams = new Set();
  for (const team of library.teams) {
    if (
      !text(team.id, 80) ||
      !/^team-[\w-]+$/.test(team.id) ||
      teams.has(team.id)
    )
      throw new Error("战队标识无效或重复");
    teams.add(team.id);
    if (
      !text(team.name, 80) ||
      !team.name.trim() ||
      !text(team.short, 12) ||
      !team.short.trim() ||
      !/^#[\da-f]{6}$/i.test(team.color) ||
      !localImage(team.logo)
    )
      throw new Error("战队名称、缩写、颜色或队标无效");
    if (
      !Array.isArray(team.roster) ||
      team.roster.length > 10 ||
      new Set(team.roster).size !== team.roster.length ||
      team.roster.some((id) => !ids.has(id))
    )
      throw new Error("战队阵容必须引用选手池中的唯一 SteamID，最多 10 人");
  }
  const result = structuredClone(library);
  for (const player of result.players)
    if (player.cameraUrl !== undefined)
      player.cameraUrl = cameraUrl(player.cameraUrl);
  return result;
}
export function importPlayers(library, players, overrides = {}) {
  const result = structuredClone(library);
  let added = 0,
    updated = 0,
    skipped = 0;
  for (const p of players) {
    if (!isSteamId(p.id)) {
      skipped++;
      continue;
    }
    const at = result.players.findIndex((x) => x.steamId === p.id);
    if (at >= 0) {
      result.players[at] = { ...result.players[at], lastSeenName: p.name };
      updated++;
    } else {
      result.players.push({
        steamId: p.id,
        name: overrides[p.id]?.name || p.name,
        realName: "",
        country: "",
        avatar: overrides[p.id]?.avatar || "",
        lastSeenName: p.name,
      });
      added++;
    }
  }
  return { library: validateLibrary(result), added, updated, skipped };
}
// 以 SteamID 把实时选手和本地档案对上，再结合比赛覆盖项决定显示内容。
export function resolveIdentity(settings, player) {
  const entry = settings.library.players.find((p) => p.steamId === player.id);
  const override = settings.players[player.id];
  const demoPortraits = [
    "hunter",
    "monesy",
    "niko",
    "",
    "",
    "niko",
    "kyousuke",
    "teses",
    "monesy",
    "karrigan",
  ];
  const demo = /^demo-([0-9])$/.exec(player.id),
    demoAvatar = demo ? demoPortraits[Number(demo[1])] : "",
    avatar = override?.avatar || entry?.avatar || (demoAvatar ? `/assets/logos/${demoAvatar}.webp` : "");
  return {
    name: override?.name || entry?.name || player.name,
    cameraUrl: entry?.cameraEnabled === false ? "" : entry?.cameraUrl || "",
    portrait: entry?.portrait || "",
    avatar: avatar || settings.focus?.[player.team === 'T' ? 'defaultAvatarT' : 'defaultAvatarCT'] || `/assets/logos/player_${player.team}_default.png`,
    hasAvatar: Boolean(avatar),
  };
}
export function applyTeam(library, id, slot) {
  const team = library.teams.find((t) => t.id === id);
  if (!team) throw new Error("战队不存在");
  return {
    teams: {
      [slot]: {
        name: team.name,
        short: team.short,
        logo: team.logo,
        color: team.color,
        roster: [...team.roster],
        poolId: team.id,
      },
    },
  };
}

// Keep linked lineups current without replacing event-specific names or colours.
// 资料库中的战队发生修改时，刷新仍绑定该档案的比赛槽位。
export function syncRosterBindings(settings, library) {
  const teams = {};
  for (const slot of ["A", "B"]) {
    const current = settings.teams[slot];
    if (!current.poolId) continue;
    const saved = library.teams.find((team) => team.id === current.poolId);
    teams[slot] = saved
      ? { roster: [...saved.roster] }
      : { roster: [], poolId: "" };
  }
  return { library, teams };
}

export function bindRoster(settings, slot, roster, newId) {
  if (!["A", "B"].includes(slot)) throw new Error("请选择队伍 A 或 B");
  const current = settings.teams[slot];
  const library = structuredClone(settings.library);
  let team = library.teams.find((entry) => entry.id === current.poolId);
  if (!team) {
    team = {
      id: newId,
      name: current.name,
      short: current.short,
      logo: current.logo,
      color: current.color,
      roster: [],
    };
    library.teams.push(team);
  }
  team.roster = roster;
  const checked = validateLibrary(library);
  const patch = syncRosterBindings(settings, checked);
  patch.teams[slot] = { roster: [...team.roster], poolId: team.id };
  return patch;
}
