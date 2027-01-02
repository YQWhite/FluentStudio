import { isSteamId } from "./library.mjs";

export const tournamentDefaults = { version: 1, items: [] };
export const tournamentStatuses = [
  "scheduled",
  "live",
  "finished",
  "postponed",
  "cancelled",
];
export const tournamentFormats = [
  "manual",
  "single-elimination",
  "double-elimination",
  "round-robin",
  "swiss",
];
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const clone = (value) => structuredClone(value);
function safe(value, depth = 0) {
  if (depth > 20) throw new Error("锦标赛数据嵌套过深");
  if (!value || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value)) {
    if (["__proto__", "prototype", "constructor"].includes(key))
      throw new Error("锦标赛包含不安全字段");
    safe(entry, depth + 1);
  }
}
function text(value, fallback = "", limit = 160) {
  if (value === undefined || value === null) return fallback;
  if (
    typeof value !== "string" ||
    value.length > limit ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
  )
    throw new Error("锦标赛文本格式或长度无效");
  return value.trim();
}
function id(value) {
  const result = text(value);
  if (!result || /[\s<>"'\\/]/.test(result))
    throw new Error("锦标赛、队伍、阶段和比赛需要有效的唯一 ID");
  return result;
}
function number(value, fallback = 0, max = 100000) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 0 || value > max)
    throw new Error("比赛分数或顺序无效");
  return value;
}
function asset(value) {
  const result = text(value, "", 4096);
  if (!result) return "";
  if (
    /^\/(assets|uploads)\/[\w./% -]+$/.test(result) &&
    !result.includes("..") &&
    !/%(?:2e|2f|5c|25)/i.test(result)
  )
    return result;
  let url;
  try {
    url = new URL(result);
  } catch {
    throw new Error("锦标赛图片地址无效");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new Error("锦标赛图片只支持本地素材或 HTTP / HTTPS 地址");
  return result;
}
function rows(value, key, max) {
  if (value === undefined || value === null) return [];
  if (
    !Array.isArray(value) ||
    value.length > max ||
    value.some((row) => !object(row))
  )
    throw new Error("锦标赛列表格式或数量无效");
  const seen = new Set();
  for (const row of value) {
    const identity = key === "steamId" ? row[key] : id(row[key]);
    if (key === "steamId" && !isSteamId(identity))
      throw new Error("选手需要字符串格式的 SteamID64");
    if (seen.has(identity)) throw new Error("锦标赛列表存在重复 ID");
    seen.add(identity);
  }
  return value;
}
function source(value) {
  if (value === undefined || value === null) return null;
  if (!object(value) || !["winner", "loser"].includes(value.outcome))
    throw new Error("晋级来源需要比赛 ID 和 winner / loser");
  return { matchId: id(value.matchId), outcome: value.outcome };
}
export function validateTournament(input) {
  safe(input);
  if (!object(input)) throw new Error("锦标赛需要 JSON 对象");
  const tournamentId = id(input.id);
  const stages = rows(input.stages, "id", 32).map((row) => ({
    id: id(row.id),
    name: text(row.name, row.id),
    format: tournamentFormats.includes(row.format) ? row.format : "manual",
    order: number(row.order),
    pointsWin: number(row.pointsWin, 3, 100),
    pointsDraw: number(row.pointsDraw, 1, 100),
    teamOrder: (() => {
      const order = row.teamOrder ?? [];
      if (
        !Array.isArray(order) ||
        order.length > 200 ||
        order.some((value) => typeof value !== "string" || !value) ||
        new Set(order).size !== order.length
      )
        throw new Error("阶段队伍位置需要不重复的队伍 ID");
      return [...order];
    })(),
    diagramPositions: rows(row.diagramPositions, "id", 512).map((position) => {
      if (
        !Number.isFinite(position.x) ||
        !Number.isFinite(position.y) ||
        position.x < 0 ||
        position.y < 0 ||
        position.x > 8000 ||
        position.y > 8000
      )
        throw new Error("赛制图位置需要 0–8000 范围内的坐标");
      return {
        id: id(position.id),
        x: Math.round(position.x),
        y: Math.round(position.y),
      };
    }),
  }));
  const players = rows(input.players, "steamId", 1000).map((row) => ({
    steamId: row.steamId,
    name: text(row.name, row.steamId, 60) || row.steamId,
    realName: text(row.realName, "", 100),
    country: text(row.country, "", 20),
    avatar: asset(row.avatar),
    portrait: asset(row.portrait),
    isCoach: row.isCoach === true,
  }));
  const teams = rows(input.teams, "id", 200).map((row) => {
    const name = text(row.name, row.id, 80) || row.id;
    const roster = row.roster ?? [];
    if (
      !Array.isArray(roster) ||
      roster.length > 10 ||
      roster.some((value) => !isSteamId(value)) ||
      new Set(roster).size !== roster.length
    )
      throw new Error("队伍阵容需要最多 10 个不重复的 SteamID64");
    const coachSteamId = text(row.coachSteamId);
    if (coachSteamId && !isSteamId(coachSteamId))
      throw new Error("教练 SteamID64 无效");
    const color = text(row.color, "#b9e7ff");
    if (!/^#[a-f0-9]{6}$/i.test(color)) throw new Error("队伍颜色无效");
    return {
      id: id(row.id),
      name,
      short: text(row.short, name.slice(0, 12), 12) || name.slice(0, 12),
      logo: asset(row.logo),
      color,
      roster: [...roster],
      coachSteamId,
    };
  });
  const matches = rows(input.matches, "id", 512).map((row) => {
    const bestOf = row.bestOf ?? 3;
    if (![1, 3, 5].includes(bestOf))
      throw new Error("比赛 BO 数仅支持 1、3、5");
    const status = row.status ?? "scheduled";
    if (!tournamentStatuses.includes(status)) throw new Error("比赛状态无效");
    const teamAId = text(row.teamAId),
      teamBId = text(row.teamBId);
    if (teamAId && teamAId === teamBId)
      throw new Error("比赛双方不能是同一支队伍");
    const scheduledAt = text(row.scheduledAt, "", 80);
    if (scheduledAt && !Number.isFinite(Date.parse(scheduledAt)))
      throw new Error("开赛时间无效，请使用 ISO 日期时间");
    const sideA = row.sideA ?? "CT";
    if (!["CT", "T"].includes(sideA)) throw new Error("起始阵营无效");
    const veto = row.veto ?? [];
    if (
      !Array.isArray(veto) ||
      veto.length > 7 ||
      veto.some(
        (entry) =>
          !object(entry) ||
          typeof entry.map !== "string" ||
          !entry.map.trim() ||
          entry.map.length > 80,
      )
    )
      throw new Error("地图 BP 格式无效");
    const mapResults = rows(row.mapResults, "id", 30).map((result) => {
      const scoreA = number(result.scoreA),
        scoreB = number(result.scoreB);
      const players = result.players ?? [];
      if (!Array.isArray(players) || players.length > 128)
        throw new Error("地图选手统计过多");
      return {
        id: id(result.id),
        map: text(result.map, "unknown", 80),
        scoreA,
        scoreB,
        playedAt: text(result.playedAt, "", 80),
        players: players.map((player) => {
          if (
            !object(player) ||
            !isSteamId(player.steamId) ||
            !["A", "B"].includes(player.team)
          )
            throw new Error("地图选手统计身份无效");
          return {
            steamId: player.steamId,
            name: text(player.name, player.steamId, 100),
            team: player.team,
            kills: player.kills == null ? null : number(player.kills),
            deaths: player.deaths == null ? null : number(player.deaths),
            assists: player.assists == null ? null : number(player.assists),
            damage: player.damage == null ? null : number(player.damage),
            adr:
              typeof player.adr === "number" &&
              Number.isFinite(player.adr) &&
              player.adr >= 0
                ? Math.min(player.adr, 10000)
                : null,
          };
        }),
      };
    });
    const scoreA = number(
        row.scoreA,
        mapResults.filter((row) => row.scoreA > row.scoreB).length,
        10,
      ),
      scoreB = number(
        row.scoreB,
        mapResults.filter((row) => row.scoreB > row.scoreA).length,
        10,
      );
    let winnerId = text(
      row.winnerId,
      status === "finished" && scoreA !== scoreB
        ? scoreA > scoreB
          ? teamAId
          : teamBId
        : "",
    );
    if (winnerId && ![teamAId, teamBId].includes(winnerId))
      throw new Error("获胜队伍必须属于本场双方");
    const scoreWinner =
      status === "finished" && scoreA !== scoreB
        ? scoreA > scoreB
          ? teamAId
          : teamBId
        : "";
    // Preserve old explicitly assigned winners as visible legacy adjudications.
    const resultMode =
      row.resultMode ??
      (winnerId && winnerId !== scoreWinner ? "adjudication" : "score");
    if (!["score", "adjudication"].includes(resultMode))
      throw new Error("赛果判定方式无效");
    const resultReason =
      resultMode === "adjudication"
        ? text(
            row.resultReason,
            row.resultMode == null ? "旧版本记录未提供裁决原因" : "",
            2000,
          ).trim()
        : "";
    if (resultMode === "score") winnerId = scoreWinner;
    else if (status === "finished" && (!winnerId || !resultReason))
      throw new Error("指定胜者的裁决需要获胜队伍和原因");
    if (status === "finished" && !winnerId && scoreA !== scoreB)
      throw new Error("非平局的完赛记录需要指定获胜队伍");
    return {
      id: id(row.id),
      name: text(row.name, "", 160),
      stageId: text(row.stageId),
      group: text(row.group, "", 80),
      bracket: ["upper", "lower", "grand-final"].includes(row.bracket)
        ? row.bracket
        : "",
      round: number(row.round),
      order: number(row.order),
      scheduledAt,
      streamId: text(row.streamId, "main", 80) || "main",
      bestOf,
      status,
      teamAId,
      teamBId,
      sideA,
      sourceA: source(row.sourceA),
      sourceB: source(row.sourceB),
      scoreA,
      scoreB,
      winnerId,
      resultMode,
      resultReason,
      veto: clone(veto),
      mapResults,
      resultUpdatedAt: text(row.resultUpdatedAt, "", 80),
      notes: text(row.notes, "", 2000),
    };
  });
  for (const match of matches) {
    if (!match.stageId) match.stageId = "default";
    if (!stages.some((stage) => stage.id === match.stageId))
      stages.push({
        id: id(match.stageId),
        name: match.stageId === "default" ? "默认阶段" : match.stageId,
        format: "manual",
        order: stages.length + 1,
        pointsWin: 3,
        pointsDraw: 1,
        teamOrder: [],
        diagramPositions: [],
      });
  }
  if (stages.length > 32) throw new Error("锦标赛阶段数量超过 32 个");
  const roundTeams = new Set();
  for (const match of matches) {
    if (
      !match.round ||
      match.status === "cancelled" ||
      stages.find((stage) => stage.id === match.stageId)?.format === "manual"
    )
      continue;
    const bracket =
      match.bracket ||
      (match.sourceA?.outcome === "loser" || match.sourceB?.outcome === "loser"
        ? "lower"
        : "upper");
    for (const teamId of [match.teamAId, match.teamBId].filter(Boolean)) {
      const key = JSON.stringify([
        match.stageId,
        match.round,
        match.group,
        bracket,
        teamId,
      ]);
      if (roundTeams.has(key))
        throw new Error("同一轮同一分区不能重复安排同一队伍");
      roundTeams.add(key);
    }
  }
  const byId = new Map(matches.map((row) => [row.id, row]));
  const visiting = new Set(),
    visited = new Set();
  function visit(match) {
    if (visiting.has(match.id)) throw new Error("对阵晋级来源形成循环");
    if (visited.has(match.id)) return;
    visiting.add(match.id);
    for (const reference of [match.sourceA, match.sourceB])
      if (reference && byId.has(reference.matchId))
        visit(byId.get(reference.matchId));
    visiting.delete(match.id);
    visited.add(match.id);
  }
  matches.forEach(visit);
  const timeZone = text(input.timeZone, "local", 80);
  if (timeZone !== "local") {
    try {
      new Intl.DateTimeFormat("en", { timeZone });
    } catch {
      throw new Error("锦标赛时区无效");
    }
  }
  return {
    id: tournamentId,
    name: text(input.name, tournamentId, 160) || tournamentId,
    description: text(input.description, "", 4000),
    logo: asset(input.logo),
    timeZone,
    updatedAt: text(input.updatedAt, "", 80),
    stages,
    players,
    teams,
    matches,
    broadcastMatchId: text(input.broadcastMatchId),
    nextMatchId: text(input.nextMatchId),
  };
}
export function validateTournaments(input = tournamentDefaults) {
  if (!object(input) || input.version !== 1)
    throw new Error("锦标赛管理版本无效");
  const result = {
    version: 1,
    items: rows(input.items, "id", 24).map(validateTournament),
  };
  if (
    new TextEncoder().encode(JSON.stringify(result)).byteLength >
    8 * 1024 ** 2
  )
    throw new Error("锦标赛数据超过 8 MiB，请导出归档旧锦标赛后再继续");
  return result;
}
// 缺省块不清空已有内容；列表按唯一 ID 更新。删除必须明确声明 deleted:true。
export function mergeTournamentDocument(previous, input) {
  safe(input);
  if (
    !object(input) ||
    input.format !== "fluent-tournament-data" ||
    input.version !== 1
  )
    throw new Error("需要 fluent-tournament-data / version:1 锦标赛 JSON");
  const tournamentId = id(input.tournamentId);
  const base = previous ? clone(previous) : { id: tournamentId };
  if (base.id !== tournamentId) throw new Error("锦标赛 ID 不匹配");
  for (const key of [
    "name",
    "description",
    "logo",
    "timeZone",
    "updatedAt",
    "broadcastMatchId",
    "nextMatchId",
  ])
    if (input[key] !== undefined && input[key] !== null) base[key] = input[key];
  for (const [key, identity, max] of [
    ["stages", "id", 32],
    ["players", "steamId", 1000],
    ["teams", "id", 200],
    ["matches", "id", 512],
  ]) {
    if (input[key] === undefined || input[key] === null) continue;
    const incoming = rows(input[key], identity, max),
      current = new Map((base[key] || []).map((row) => [row[identity], row]));
    for (const row of incoming) {
      if (row.deleted === true) {
        current.delete(row[identity]);
        continue;
      }
      const patch = Object.fromEntries(
        Object.entries(row).filter(
          ([name, value]) =>
            name !== "deleted" && value !== undefined && value !== null,
        ),
      );
      current.set(row[identity], { ...current.get(row[identity]), ...patch });
    }
    base[key] = [...current.values()];
  }
  return resolveTournamentBracket(validateTournament(base));
}
// 自动刷新只应用网站实际改变的字段，保留导播在软件里调整的队伍槽位和图中位置。
export function updateTournamentFeedBaseline(previous, input) {
  safe(input);
  const result =
    previous && previous.tournamentId === input.tournamentId
      ? clone(previous)
      : {
          format: input.format,
          version: input.version,
          tournamentId: input.tournamentId,
        };
  for (const [key, value] of Object.entries(input)) {
    if (value == null) continue;
    if (["stages", "players", "teams", "matches"].includes(key)) {
      const identity = key === "players" ? "steamId" : "id";
      rows(
        value,
        identity,
        { stages: 32, players: 1000, teams: 200, matches: 512 }[key],
      );
      const current = new Map(
        (result[key] || []).map((row) => [row[identity], row]),
      );
      for (const row of value) {
        if (row.deleted === true) current.delete(row[identity]);
        else
          current.set(row[identity], {
            ...current.get(row[identity]),
            ...Object.fromEntries(
              Object.entries(row).filter(([, value]) => value != null),
            ),
          });
      }
      result[key] = [...current.values()];
    } else result[key] = clone(value);
  }
  return result;
}
export function changedTournamentDocument(previous, input) {
  safe(input);
  if (!previous || previous.tournamentId !== input.tournamentId)
    return clone(input);
  const result = {
    format: input.format,
    version: input.version,
    tournamentId: input.tournamentId,
  };
  for (const [key, value] of Object.entries(input)) {
    if (value == null || ["format", "version", "tournamentId"].includes(key))
      continue;
    if (["stages", "players", "teams", "matches"].includes(key)) {
      const identity = key === "players" ? "steamId" : "id";
      rows(
        value,
        identity,
        { stages: 32, players: 1000, teams: 200, matches: 512 }[key],
      );
      const entries = value.flatMap((row) => {
        const before = previous[key]?.find(
          (entry) => entry[identity] === row[identity],
        );
        if (!before || row.deleted) return [clone(row)];
        const changes = Object.fromEntries(
          Object.entries(row).filter(
            ([field, entry]) =>
              field !== identity &&
              entry != null &&
              JSON.stringify(before[field]) !== JSON.stringify(entry),
          ),
        );
        return Object.keys(changes).length
          ? [{ [identity]: row[identity], ...clone(changes) }]
          : [];
      });
      if (entries.length) result[key] = entries;
    } else if (JSON.stringify(previous[key]) !== JSON.stringify(value))
      result[key] = clone(value);
  }
  return result;
}
export function resolveTournamentBracket(input) {
  const result = clone(input),
    byId = new Map(result.matches.map((row) => [row.id, row]));
  const done = new Set();
  function resolve(match) {
    if (done.has(match.id)) return;
    done.add(match.id);
    for (const [reference, key] of [
      [match.sourceA, "teamAId"],
      [match.sourceB, "teamBId"],
    ]) {
      if (!reference) continue;
      const previous = byId.get(reference.matchId);
      if (previous) resolve(previous);
      const team =
        previous?.status === "finished" && previous.winnerId
          ? reference.outcome === "winner"
            ? previous.winnerId
            : [previous.teamAId, previous.teamBId].find(
                (id) => id && id !== previous.winnerId,
              ) || ""
          : "";
      if (match[key] !== team && ["live", "finished"].includes(match.status))
        throw new Error("晋级更正会影响已开赛的下游比赛，请先处理下游比赛");
      match[key] = team;
    }
    if (match.teamAId && match.teamAId === match.teamBId)
      throw new Error("晋级后的比赛双方不能为同一队伍");
  }
  result.matches.forEach(resolve);
  return result;
}
export function tournamentStandings(tournament, stageId = "", group = "") {
  const teams = new Map(
    tournament.teams.map((team) => [
      team.id,
      {
        teamId: team.id,
        name: team.name,
        played: 0,
        won: 0,
        drawn: 0,
        lost: 0,
        points: 0,
        mapsFor: 0,
        mapsAgainst: 0,
      },
    ]),
  );
  const participating = new Set();
  for (const match of tournament.matches.filter(
    (match) =>
      (!stageId || match.stageId === stageId) &&
      (!group || match.group === group),
  )) {
    [match.teamAId, match.teamBId]
      .filter(Boolean)
      .forEach((id) => participating.add(id));
    if (match.status !== "finished") continue;
    const a = teams.get(match.teamAId),
      b = teams.get(match.teamBId),
      stage = tournament.stages.find((stage) => stage.id === match.stageId);
    if (!a || !b) continue;
    a.played++;
    b.played++;
    a.mapsFor += match.scoreA;
    a.mapsAgainst += match.scoreB;
    b.mapsFor += match.scoreB;
    b.mapsAgainst += match.scoreA;
    if (!match.winnerId) {
      a.drawn++;
      b.drawn++;
      a.points += stage?.pointsDraw ?? 1;
      b.points += stage?.pointsDraw ?? 1;
    } else {
      const winner = match.winnerId === a.teamId ? a : b,
        loser = winner === a ? b : a;
      winner.won++;
      loser.lost++;
      winner.points += stage?.pointsWin ?? 3;
    }
  }
  return [...teams.values()]
    .filter((team) => participating.has(team.teamId))
    .sort(
      (a, b) =>
        b.points - a.points ||
        b.mapsFor - b.mapsAgainst - (a.mapsFor - a.mapsAgainst) ||
        b.mapsFor - a.mapsFor ||
        a.teamId.localeCompare(b.teamId),
    );
}
export function nextTournamentMatch(
  tournament,
  activeMatchId = "",
  streamId = "main",
) {
  const eligible = (match) =>
    match.id !== activeMatchId &&
    match.streamId === streamId &&
    match.status === "scheduled";
  const explicit = tournament.matches.find(
    (match) => match.id === tournament.nextMatchId && eligible(match),
  );
  return (
    explicit ||
    tournament.matches
      .filter(eligible)
      .sort(
        (a, b) =>
          (Date.parse(a.scheduledAt) || Infinity) -
            (Date.parse(b.scheduledAt) || Infinity) ||
          a.order - b.order ||
          a.id.localeCompare(b.id),
      )[0] ||
    null
  );
}
export function generateTournamentMatches(
  tournament,
  stageId,
  teamIds,
  bestOf = 3,
) {
  const stage = tournament.stages.find((row) => row.id === stageId);
  if (!stage || !["single-elimination", "round-robin"].includes(stage.format))
    throw new Error("自动编排支持单淘汰或小组单循环阶段；其他阶段可手动编排");
  if (tournament.matches.some((row) => row.stageId === stageId))
    throw new Error("该阶段已有比赛，请先清理或另建阶段");
  if (
    teamIds.length < 2 ||
    teamIds.length > 64 ||
    new Set(teamIds).size !== teamIds.length ||
    teamIds.some((id) => !tournament.teams.some((team) => team.id === id))
  )
    throw new Error("请选择 2–64 支不同队伍");
  const matches = [];
  const add = (row) => {
    const match = {
      id: `${stageId}-m${matches.length + 1}`,
      stageId,
      order: matches.length + 1,
      bestOf,
      ...row,
    };
    matches.push(match);
    return match;
  };
  if (stage.format === "round-robin") {
    const ring = [...teamIds];
    if (ring.length % 2) ring.push(null);
    for (let round = 1; round < ring.length; round++) {
      for (let index = 0; index < ring.length / 2; index++)
        if (ring[index] && ring[ring.length - 1 - index])
          add({
            round,
            teamAId: ring[index],
            teamBId: ring[ring.length - 1 - index],
          });
      ring.splice(1, 0, ring.pop());
    }
  } else {
    let size = 2;
    while (size < teamIds.length) size *= 2;
    // 轮空队直接进入下一轮，其余队伍先打预选轮，避免生成可误加载的空队比赛。
    let slots = teamIds
      .slice(0, size - teamIds.length)
      .map((teamId) => ({ teamId }));
    const remaining = teamIds.slice(size - teamIds.length);
    for (let index = 0; index < remaining.length; index += 2) {
      const row = add({
        round: 1,
        teamAId: remaining[index],
        teamBId: remaining[index + 1],
      });
      slots.push({ source: row.id });
    }
    for (let round = 2; slots.length > 1; round++) {
      const next = [];
      for (let index = 0; index < slots.length; index += 2) {
        const a = slots[index],
          b = slots[index + 1];
        const row = add({
          round,
          ...(a.teamId
            ? { teamAId: a.teamId }
            : { sourceA: { matchId: a.source, outcome: "winner" } }),
          ...(b.teamId
            ? { teamBId: b.teamId }
            : { sourceB: { matchId: b.source, outcome: "winner" } }),
        });
        next.push({ source: row.id });
      }
      slots = next;
    }
  }
  const existing = new Set(tournament.matches.map((row) => row.id));
  if (matches.some((row) => existing.has(row.id)))
    throw new Error("自动比赛 ID 与现有比赛冲突，请更换阶段 ID");
  return resolveTournamentBracket(
    validateTournament({
      ...tournament,
      matches: [...tournament.matches, ...matches],
    }),
  );
}
