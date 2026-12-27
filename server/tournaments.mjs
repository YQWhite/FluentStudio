import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  validateTournament,
  validateTournaments,
  mergeTournamentDocument,
  resolveTournamentBracket,
  nextTournamentMatch,
  generateTournamentMatches,
} from "../shared/tournaments.mjs";
import { buildMatchImport } from "./match-data-import.mjs";
import { createSourceDownloader } from "./data-source.mjs";
import { normalizeMapName, isVetoBan } from "../shared/map-series.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const copy = (value) => structuredClone(value);
export function createTournamentManager({
  directory,
  uploadDir,
  getSettings,
  applySettings,
  identity = () => "development",
  scope = () => "",
  canWrite = () => true,
  matchActive = () => false,
  onLoad = () => {},
  fetchImpl,
  now = Date.now,
}) {
  fs.mkdirSync(directory, { recursive: true });
  const downloader = createSourceDownloader({ uploadDir, fetchImpl });
  let owner = "",
    active = null,
    busy = false,
    generation = 0,
    abort,
    warnings = [],
    error = "",
    pendingSelection = null;
  let collectionSource, collectionSnapshot;
  function readCollection() {
    const source = getSettings().tournaments;
    if (source !== collectionSource || !collectionSnapshot) {
      collectionSnapshot = validateTournaments(source);
      collectionSource = source;
    }
    return collectionSnapshot;
  }
  // Mutations always work on a copy; polling reads the validated settings revision.
  const collection = () => copy(readCollection());
  const updatedAt = (previous) =>
    new Date(
      Math.max(now(), (Date.parse(previous || "") || 0) + 1),
    ).toISOString();
  const filename = () => path.join(directory, hash(owner) + ".json");
  function saveActive(value) {
    const temporary = filename() + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(temporary, JSON.stringify(value), {
        flag: "wx",
        mode: 0o600,
      });
      fs.renameSync(temporary, filename());
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    active = value;
  }
  function ensureOwner() {
    const next = JSON.stringify([identity() || "signed-out", scope() || ""]);
    if (owner === next) return;
    generation++;
    abort?.abort();
    owner = next;
    active = null;
    warnings = [];
    error = "";
    pendingSelection = null;
    try {
      const saved = JSON.parse(fs.readFileSync(filename(), "utf8"));
      if (
        saved &&
        typeof saved.matchId === "string" &&
        saved.matchId.length <= 160 &&
        ["match", "tournament", "none"].includes(saved.kind)
      )
        active = saved;
    } catch {}
  }
  function writeAllowed() {
    ensureOwner();
    if (!canWrite())
      throw new Error("当前无法修改锦标赛，请确认账号和团队空间可编辑");
  }
  function find(tournamentId) {
    const value = collection().items.find((item) => item.id === tournamentId);
    if (!value) throw new Error("找不到该锦标赛");
    return value;
  }
  function store(tournament) {
    const all = collection(),
      index = all.items.findIndex((item) => item.id === tournament.id);
    if (index < 0) all.items.push(tournament);
    else all.items[index] = tournament;
    applySettings({ ...getSettings(), tournaments: validateTournaments(all) });
  }
  function binding() {
    ensureOwner();
    if (!active) return null;
    return {
      matchId: active.matchId,
      tournamentId: active.tournamentId || "",
      scope: String(scope() || ""),
      signature: JSON.stringify([
        "loaded-match",
        owner,
        active.kind,
        active.tournamentId || "",
        active.matchId,
        active.loadId || active.loadedAt,
      ]),
    };
  }
  function snapshot() {
    ensureOwner();
    const tournament =
      active?.kind === "tournament"
        ? readCollection().items.find((item) => item.id === active.tournamentId)
        : null;
    const next = tournament
      ? nextTournamentMatch(tournament, active.matchId, active.streamId)
      : null;
    return {
      active: active?.kind === "none" ? null : copy(active),
      next: next ? { tournamentId: tournament.id, matchId: next.id } : null,
      busy,
      warnings: [...warnings],
      error,
      matchActive: matchActive(),
      pendingSelection: copy(pendingSelection),
    };
  }
  function save(
    input,
    expectedUpdatedAt,
    {
      mode = expectedUpdatedAt === undefined ? "create" : "update",
      originalId = input?.id,
    } = {},
  ) {
    writeAllowed();
    const value = resolveTournamentBracket(validateTournament(input));
    const existing = readCollection().items.find(
      (item) => item.id === value.id,
    );
    if (!["create", "update"].includes(mode))
      throw new Error("锦标赛保存操作无效");
    if (mode === "create" && existing)
      throw new Error("该锦标赛 ID 已存在，请使用不同的 ID");
    if (mode === "update" && (originalId !== value.id || !existing))
      throw new Error("锦标赛 ID 不可更改，或原锦标赛已被删除");
    if (
      mode === "update" &&
      (typeof expectedUpdatedAt !== "string" ||
        existing.updatedAt !== expectedUpdatedAt)
    )
      throw new Error("锦标赛已被其他操作修改，请刷新后重试");
    if (
      active?.kind === "tournament" &&
      active.tournamentId === value.id &&
      !value.matches.some((row) => row.id === active.matchId)
    )
      throw new Error("请先卸载当前比赛，再删除它");
    if (
      matchActive() &&
      active?.tournamentId === value.id &&
      JSON.stringify(
        existing?.matches.find((row) => row.id === active.matchId),
      ) !==
        JSON.stringify(value.matches.find((row) => row.id === active.matchId))
    )
      throw new Error("当前比赛进行中，赛程编辑不能修改已加载的比赛");
    value.updatedAt = updatedAt(existing?.updatedAt);
    store(value);
    return snapshot();
  }
  async function importDocument(
    input,
    { signal, preserveResults = false } = {},
  ) {
    writeAllowed();
    if (busy) throw new Error("锦标赛数据正在导入，请稍后重试");
    const previous = collection().items.find(
      (item) => item.id === input?.tournamentId,
    );
    let document = input;
    if (preserveResults && previous && Array.isArray(input?.matches)) {
      document = copy(input);
      document.matches = document.matches.map((row) => {
        const saved = previous.matches.find((match) => match.id === row.id);
        if (
          !saved?.resultUpdatedAt ||
          row.deleted === true ||
          Date.parse(row.resultUpdatedAt) > Date.parse(saved.resultUpdatedAt)
        )
          return row;
        return {
          ...row,
          scoreA: saved.scoreA,
          scoreB: saved.scoreB,
          status: saved.status,
          winnerId: saved.winnerId,
          resultMode: saved.resultMode,
          resultReason: saved.resultReason,
          mapResults: saved.mapResults,
          resultUpdatedAt: saved.resultUpdatedAt,
        };
      });
    }
    let value = mergeTournamentDocument(previous, document);
    const epoch = generation,
      account = owner,
      controller = new AbortController();
    abort = controller;
    const taskSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    busy = true;
    warnings = [];
    error = "";
    try {
      const jobs = [];
      const add = (target, key, old, label) => {
        if (!/^https?:\/\//.test(target[key] || "")) return;
        const url = target[key];
        jobs.push(async () => {
          try {
            target[key] = (await downloader.image(url, taskSignal)).path;
          } catch (issue) {
            taskSignal.throwIfAborted();
            target[key] = old && !/^https?:/.test(old) ? old : "";
            warnings.push(`${label}暂不可用，已保留已有图片或使用默认显示`);
          }
        });
      };
      add(value, "logo", previous?.logo, "赛事 Logo");
      for (const team of value.teams)
        add(
          team,
          "logo",
          previous?.teams.find((row) => row.id === team.id)?.logo,
          team.name + "队标",
        );
      for (const player of value.players)
        for (const key of ["avatar", "portrait"])
          add(
            player,
            key,
            previous?.players.find((row) => row.steamId === player.steamId)?.[
              key
            ],
            player.name + "图片",
          );
      if (jobs.length > 2200) throw new Error("锦标赛图片数量过多");
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(4, jobs.length) }, async () => {
          while (cursor < jobs.length) {
            taskSignal.throwIfAborted();
            await jobs[cursor++]();
          }
        }),
      );
      taskSignal.throwIfAborted();
      ensureOwner();
      if (generation !== epoch || owner !== account || !canWrite())
        throw new Error("账号、空间或配置已切换，导入已取消");
      if (
        JSON.stringify(
          collection().items.find((item) => item.id === value.id),
        ) !== JSON.stringify(previous)
      )
        throw new Error("锦标赛在下载期间已被修改，请重新拉取");
      if (JSON.stringify(value) === JSON.stringify(previous))
        return {
          ...snapshot(),
          busy: false,
          tournamentId: value.id,
          broadcastMatchId: value.broadcastMatchId,
          unchanged: true,
        };
      // 同步只更新赛程缓存，当前播出使用加载时的配置快照。
      if (
        active?.tournamentId === value.id &&
        !value.matches.some((row) => row.id === active.matchId)
      )
        throw new Error("网站删除了当前已加载的比赛，请先卸载该比赛后再同步");
      value = validateTournament(value);
      value.updatedAt = updatedAt(previous?.updatedAt);
      store(value);
      return {
        ...snapshot(),
        busy: false,
        tournamentId: value.id,
        broadcastMatchId: value.broadcastMatchId,
      };
    } catch (issue) {
      if (generation === epoch) error = issue.message;
      throw issue;
    } finally {
      if (abort === controller) abort = null;
      busy = false;
    }
  }
  function load(tournamentId, matchId, { force = false, reload = false } = {}) {
    writeAllowed();
    const tournament = find(tournamentId),
      match = tournament.matches.find((row) => row.id === matchId);
    if (!match || ["finished", "cancelled"].includes(match.status))
      throw new Error("只能加载尚未结束且未取消的比赛");
    if (
      active?.kind === "tournament" &&
      active.tournamentId === tournamentId &&
      active.matchId === matchId &&
      !reload
    )
      return snapshot();
    if (matchActive()) throw new Error("比赛正在进行，不能切换已加载比赛");
    const previousMatch =
      active?.kind === "tournament"
        ? collection()
            .items.find((item) => item.id === active.tournamentId)
            ?.matches.find((row) => row.id === active.matchId)
        : null;
    if (previousMatch?.status === "live" && !force)
      throw new Error("当前系列赛尚未结束，请确认后再切换比赛");
    const a = tournament.teams.find((row) => row.id === match.teamAId),
      b = tournament.teams.find((row) => row.id === match.teamBId);
    if (!a || !b || a.id === b.id)
      throw new Error("本场双方队伍尚未确定，请先补充队伍或等待上场赛果");
    const players = copy(tournament.players),
      teamData = {};
    for (const [slot, team] of [
      ["A", a],
      ["B", b],
    ]) {
      const roster = [
        ...new Set([
          ...team.roster,
          ...(team.coachSteamId ? [team.coachSteamId] : []),
        ]),
      ];
      for (const steamId of roster) {
        let player = players.find((row) => row.steamId === steamId);
        if (!player) {
          player = {
            steamId,
            name: steamId,
            avatar: "",
            portrait: "",
            realName: "",
            country: "",
            isCoach: false,
          };
          players.push(player);
        }
        if (steamId === team.coachSteamId) player.isCoach = true;
      }
      teamData[slot] = {
        ...team,
        id:
          "team-tournament-" + hash(tournamentId + ":" + team.id).slice(0, 24),
        roster,
        coachSteamId: team.coachSteamId,
        series: slot === "A" ? match.scoreA : match.scoreB,
        side: slot === "A" ? match.sideA : match.sideA === "CT" ? "T" : "CT",
      };
      delete teamData[slot].teamId;
    }
    const stage = tournament.stages.find((row) => row.id === match.stageId);
    const before = getSettings();
    const data = {
      format: "fluent-match-data",
      version: 1,
      matchId: match.id,
      players,
      teams: teamData,
      veto: match.veto.map((row) => {
        const result =
          !isVetoBan(row) &&
          match.mapResults.find(
            (result) =>
              normalizeMapName(result.map) === normalizeMapName(row.map),
          );
        return result
          ? {
              ...row,
              score: `${result.scoreA} : ${result.scoreB}`,
              state: "complete",
            }
          : row;
      }),
      settings: {
        event: tournament.name,
        stage: [
          stage?.name,
          match.name || (match.round ? "ROUND " + match.round : ""),
          "BO" + match.bestOf,
        ]
          .filter(Boolean)
          .join(" · "),
        matchRules: { bestOf: match.bestOf },
      },
    };
    // 清理上一场的独立覆盖与比赛专属素材，缺省 BP 和教练不会继承上一场。
    const next = buildMatchImport(before, data).settings;
    next.announcement = { ...next.announcement, visible: false };
    if (!next.broadcast.sponsorLogo && tournament.logo)
      next.broadcast.sponsorLogo = tournament.logo;
    const context = {
      kind: "tournament",
      tournamentId,
      matchId,
      streamId: match.streamId,
      name: match.name,
      event: tournament.name,
      teamA: a.name,
      teamB: b.name,
      teamAId: a.id,
      teamBId: b.id,
      loadedAt: now(),
      loadId: randomUUID(),
      awaitingStart: true,
    };
    applySettings(next);
    try {
      saveActive(context);
    } catch (issue) {
      applySettings(before);
      throw issue;
    }
    pendingSelection = null;
    onLoad();
    return snapshot();
  }
  function unload() {
    writeAllowed();
    if (matchActive()) throw new Error("比赛正在进行，不能卸载");
    saveActive({ kind: "none", matchId: "", loadedAt: now() });
    onLoad();
    return snapshot();
  }
  function standaloneLoaded(matchId, url) {
    writeAllowed();
    if (
      matchActive() &&
      active &&
      (active.kind !== "match" || active.matchId !== matchId)
    )
      throw new Error("比赛正在进行，不能加载另一场配置");
    if (
      active?.kind === "match" &&
      active.matchId === matchId &&
      active.url === url
    )
      return;
    saveActive({
      kind: "match",
      tournamentId: "",
      matchId,
      url,
      loadedAt: now(),
      loadId: randomUUID(),
      awaitingStart: true,
      streamId: "main",
    });
    onLoad();
  }
  function follow(tournamentId, matchId) {
    writeAllowed();
    if (
      !matchId ||
      (active?.tournamentId === tournamentId && active.matchId === matchId)
    ) {
      pendingSelection = null;
      return snapshot();
    }
    pendingSelection = { tournamentId, matchId };
    if (matchActive()) return snapshot();
    try {
      return load(tournamentId, matchId);
    } catch (issue) {
      warnings.push("网站指定比赛尚未加载：" + issue.message);
      return snapshot();
    }
  }
  function recordMap(tournamentId, matchId, result) {
    writeAllowed();
    if (
      matchActive() &&
      active?.tournamentId === tournamentId &&
      active?.matchId === matchId
    )
      throw new Error("比赛正在进行，不能手动录入地图赛果");
    const tournament = find(tournamentId),
      match = tournament.matches.find((row) => row.id === matchId);
    if (!match) throw new Error("找不到赛果对应的比赛");
    if (match.mapResults.some((row) => row.id === result.id)) return snapshot();
    // 同图同比分的再次 gameover 快照只记一次；人工重赛可使用新的地图结果替换原记录。
    if (
      match.mapResults.some(
        (row) =>
          row.map === result.map &&
          row.scoreA === result.scoreA &&
          row.scoreB === result.scoreB,
      )
    )
      return snapshot();
    if (match.status === "finished") return snapshot();
    match.mapResults.push(result);
    match.scoreA += result.scoreA > result.scoreB ? 1 : 0;
    match.scoreB += result.scoreB > result.scoreA ? 1 : 0;
    match.resultUpdatedAt = new Date(now()).toISOString();
    const target = Math.ceil(match.bestOf / 2);
    if (match.scoreA >= target || match.scoreB >= target) {
      match.status = "finished";
      match.winnerId =
        match.scoreA > match.scoreB ? match.teamAId : match.teamBId;
    } else match.status = "live";
    tournament.updatedAt = updatedAt(tournament.updatedAt);
    store(resolveTournamentBracket(validateTournament(tournament)));
    return snapshot();
  }
  function onReport(report, capturedBinding) {
    ensureOwner();
    const currentBinding = binding();
    if (
      active?.kind !== "tournament" ||
      !capturedBinding?.signature ||
      capturedBinding.signature !== currentBinding?.signature ||
      capturedBinding.tournamentId !== active.tournamentId ||
      capturedBinding.matchId !== active.matchId ||
      !canWrite()
    ) {
      if (capturedBinding?.tournamentId)
        warnings = [
          ...warnings.slice(-19),
          "完赛报告未归档：采集时的本地比赛绑定已切换或当前不可编辑",
        ];
      return;
    }
    report.tournamentId = active.tournamentId;
    report.competition.tournamentId = active.tournamentId;
    const result = {
      id: report.reportId,
      map: report.map.name,
      scoreA: report.map.score.A,
      scoreB: report.map.score.B,
      playedAt: report.generatedAt,
      players: report.teams.flatMap((team) =>
        team.players.map((player) => ({
          steamId: player.steamId,
          name: player.name,
          team: team.slot,
          kills: player.stats.kills,
          deaths: player.stats.deaths,
          assists: player.stats.assists,
          damage: player.stats.damage,
          adr: player.stats.adr,
        })),
      ),
    };
    try {
      recordMap(active.tournamentId, active.matchId, result);
    } catch (issue) {
      error = "锦标赛赛果归档失败：" + issue.message;
    }
  }
  function manualResult(tournamentId, input) {
    writeAllowed();
    if (
      matchActive() &&
      active?.tournamentId === tournamentId &&
      active?.matchId === input.matchId
    )
      throw new Error("当前比赛进行中，不能手动覆盖赛果");
    const tournament = find(tournamentId),
      match = tournament.matches.find((row) => row.id === input.matchId);
    if (!match) throw new Error("找不到该场比赛");
    const resultMode = input.resultMode || "score";
    if (!["score", "adjudication"].includes(resultMode))
      throw new Error("赛果判定方式无效");
    const status = input.status || "finished";
    const adjudication = resultMode === "adjudication" && status === "finished";
    const resultReason =
      typeof input.resultReason === "string" ? input.resultReason.trim() : "";
    if (
      adjudication &&
      (!resultReason ||
        ![match.teamAId, match.teamBId].includes(input.winnerId) ||
        !input.winnerId)
    )
      throw new Error("弃权或判罚需要指定本场获胜队伍并填写裁决原因");
    Object.assign(match, {
      scoreA: input.scoreA,
      scoreB: input.scoreB,
      winnerId:
        (adjudication ? input.winnerId : "") ||
        (input.scoreA !== input.scoreB
          ? input.scoreA > input.scoreB
            ? match.teamAId
            : match.teamBId
          : ""),
      status,
      resultMode: adjudication ? "adjudication" : "score",
      resultReason: adjudication ? resultReason : "",
    });
    if (match.status !== "finished") match.winnerId = "";
    match.resultUpdatedAt = new Date(now()).toISOString();
    tournament.updatedAt = updatedAt(tournament.updatedAt);
    store(resolveTournamentBracket(validateTournament(tournament)));
    return snapshot();
  }
  return {
    snapshot,
    binding,
    save,
    importDocument,
    load,
    unload,
    standaloneLoaded,
    follow,
    onReport,
    manualResult,
    recordMap,
    acceptFrame(raw) {
      ensureOwner();
      if (!active || active.kind === "none") return true;
      if (active.awaitingStart) {
        if (!["warmup", "live"].includes(raw.map?.phase)) return false;
        saveActive({ ...active, awaitingStart: false });
      }
      if (
        raw.map?.phase === "live" &&
        active.kind === "tournament" &&
        canWrite()
      ) {
        const current = getSettings()
          .tournaments?.items.find((row) => row.id === active.tournamentId)
          ?.matches.find((row) => row.id === active.matchId);
        if (current && ["scheduled", "postponed"].includes(current.status)) {
          const tournament = find(active.tournamentId);
          tournament.matches.find((row) => row.id === active.matchId).status =
            "live";
          tournament.updatedAt = updatedAt(tournament.updatedAt);
          store(tournament);
        }
      }
      return true;
    },
    remove(tournamentId) {
      writeAllowed();
      if (active?.tournamentId === tournamentId)
        throw new Error("请先卸载当前比赛，再删除锦标赛");
      const all = collection();
      all.items = all.items.filter((row) => row.id !== tournamentId);
      applySettings({ ...getSettings(), tournaments: all });
      return snapshot();
    },
    generate(tournamentId, { stageId, teamIds, bestOf }) {
      writeAllowed();
      const current = find(tournamentId);
      return save(
        generateTournamentMatches(current, stageId, teamIds, bestOf),
        current.updatedAt,
        { mode: "update", originalId: tournamentId },
      );
    },
    close() {
      generation++;
      abort?.abort();
    },
  };
}
