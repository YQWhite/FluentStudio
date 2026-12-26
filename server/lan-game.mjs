import { classifyMatchPause } from "../shared/match-pause.mjs";
import { resolveTeams } from "../shared/match-rules.mjs";

const sides = ["CT", "T"];
const inactive = new Set(["warmup", "waiting"]);
const active = new Set(["live", "plant", "planting", "bomb", "defusing", "defuse"]);
const text = (value, limit = 80) => typeof value === "string" ? value.slice(0, limit) : "";
const number = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) ? value : null;
const side = value => sides.includes(value) ? value : null;
const playerName = (player, settings) => text(settings.players?.[player.id]?.name || player.name) || "选手";
const roundNumber = (match) => Math.min(999, Math.max(1, Number.isSafeInteger(match.round) ? match.round : 1));
const gunCount = (player) => Number.isSafeInteger(player.kills) && player.kills >= 0 ? player.kills : null;
const killPlayer = (player, settings) => ({ name: playerName(player, settings), side: side(player.team) });

function mapFrame(match) {
  return {
    map: text(match.map, 64), round: roundNumber(match), phase: text(match.phase, 40),
    roundState: text(match.roundState, 40), mapPhase: text(match.mapPhase, 40),
    countdown: number(match.countdown), clockAt: number(match.clockAt), receivedAt: number(match.receivedAt),
    observed: text(match.observed, 40), bombCarrier: text(match.bombCarrier, 40),
    bomb: match.bomb ? {
      state: text(match.bomb.state, 32), player: text(match.bomb.player, 40), position: vector(match.bomb.position),
      countdown: number(match.bomb.countdown), explosionEndsAt: number(match.bomb.explosionEndsAt),
      explosionDuration: number(match.bomb.explosionDuration), explosionEstimated: match.bomb.explosionEstimated === true,
    } : null,
    players: match.players.slice(0, 16).map(player => ({
      id: text(player.id, 40), team: side(player.team), teamKnown: player.teamKnown !== false,
      slot: number(player.slot), hp: number(player.hp), burning: number(player.burning),
      position: vector(player.position), forward: vector(player.forward),
      weapons: player.weapons.filter(weapon => weapon.active).slice(0, 2).map(weapon => ({
        name: text(weapon.name, 40), type: text(weapon.type, 24), active: true,
      })),
    })),
    grenades: match.grenades.slice(0, 64).map(grenade => ({
      id: text(grenade.id, 48), owner: text(grenade.owner, 40), ownerSide: side(grenade.ownerSide),
      type: text(grenade.type, 32), position: vector(grenade.position), velocity: vector(grenade.velocity),
      detonated: grenade.detonated === true, lifetime: number(grenade.lifetime), effecttime: number(grenade.effecttime),
      lifetimeKnown: grenade.lifetimeKnown, effecttimeKnown: grenade.effecttimeKnown,
      flames: grenade.flames.slice(0, 40).map(vector).filter(Boolean),
    })),
  };
}

export function createLanGameLog() {
  const events = [], seen = new Set(), kills = new Map();
  let serial = 0, map = "", round = 0, phase = "", started = false, ended = false;
  let provider = "", pauseKey = "", bombEvents = new Set();

  function reset() {
    events.length = 0;
    seen.clear();
    kills.clear();
    map = provider = pauseKey = phase = "";
    round = 0;
    started = ended = false;
    bombEvents.clear();
  }
  function append(kind, title, at, detail, privateFields) {
    events.unshift({ id: ++serial, at, round, kind, text: title, detail, ...privateFields });
    if (events.length > 140) {
      // Preserve the start and end times when a round has many events.
      const oldestActivity = events.findLastIndex(event => event.kind !== "round-start" && event.kind !== "round-end");
      events.splice(oldestActivity < 0 ? events.length - 1 : oldestActivity, 1);
    }
  }
  // 按比赛和回合变化整理 GSI 时间线，漏掉回合结束帧时可用历史胜方补记。
  function update(match, settings, history = {}, at = Date.now(), rawPlayers) {
    const nextRound = roundNumber(match), nextMap = text(match.map, 64);
    const nextProvider = text(match.providerId, 40);
    if (!nextMap || nextMap === "unknown") return;
    const warm = inactive.has(match.mapPhase) || inactive.has(match.phase);
    if (nextMap !== map || (provider && nextProvider && nextProvider !== provider) ||
      (warm && !inactive.has(phase)) ||
      (!warm && nextRound === 1 && round > 1 && match.score.CT + match.score.T === 0)) reset();
    map = nextMap;
    provider = nextProvider || provider;
    phase = warm ? "warmup" : match.phase;
    if (warm) return;

    const final = match.phase === "gameover" || match.mapPhase === "gameover";
    const over = final || match.roundState === "over" || match.phase === "over" ||
      match.phase === "intermission" || match.mapPhase === "intermission";
    const teams = resolveTeams(settings, match);
    const team = (faction) => {
      const key = teams.A.side === faction ? "A" : "B";
      return text(settings.teams[key].name || match.teamNames?.[faction]) || faction;
    };
    function finish(winner) {
      if (!ended && round) {
        append("round-end", `第 ${round} 回合结束`, at, winner ? `${team(winner)} 获胜` : undefined);
        ended = true;
      }
    }
    function historyWinner(index) {
      const reason = history?.[index];
      return typeof reason === "string" ? side(/^(ct|t)_win_/i.exec(reason)?.[1].toUpperCase()) : null;
    }
    if (!over && nextRound > round) {
      if (started || historyWinner(round)) finish(historyWinner(round));
      round = nextRound;
      const oldestRound = events.findIndex(event => event.round > 0 && event.round <= round - 20);
      if (oldestRound !== -1) events.length = oldestRound;
      started = ended = false;
      bombEvents = new Set();
    } else if (over && !round) {
      round = Math.max(1, number(match.roundIndex), match.score.CT + match.score.T);
    }
    const pause = classifyMatchPause(match.phase);
    if (!over && !pause.active && !started && !ended && (active.has(match.phase) || match.roundState === "live")) {
      append("round-start", `第 ${round} 回合开始`, at);
      started = true;
    }
    if (pause.active) {
      const key = pause.technical ? "technical" : pause.side || "timeout";
      if (key !== pauseKey) append("pause", pause.technical ? "技术暂停" : pause.side ? `${team(pause.side)} 战术暂停` : "比赛暂停", at);
      pauseKey = key;
    } else if (pauseKey) {
      append("resume", "暂停结束", at);
      pauseKey = "";
    }

    const bomb = match.bomb?.state ?? ({ bomb: "planted", defuse: "defusing" })[match.phase];
    const bombLabels = { planted: "炸弹已安放", defusing: "正在拆除炸弹", defused: "炸弹已拆除", exploded: "炸弹已引爆" };
    if (round && !ended && Object.hasOwn(bombLabels, bomb) && !bombEvents.has(bomb)) {
      if (bomb === "defusing" && !bombEvents.has("planted")) {
        append("bomb", bombLabels.planted, at);
        bombEvents.add("planted");
      }
      append("bomb", bombLabels[bomb], at);
      bombEvents.add(bomb);
    }
    const present = new Set();
    for (const player of match.players) {
      if (rawPlayers && !Number.isSafeInteger(rawPlayers[player.id]?.match_stats?.kills)) continue;
      const count = gunCount(player);
      if (count === null || !player.id) continue;
      present.add(player.id);
      const previous = kills.get(player.id);
      kills.set(player.id, count);
      if (round && (started || !ended) && previous !== undefined && count > previous && count - previous <= 5) {
        let remaining = count - previous;
        for (const event of events) if (remaining > 0 && event.round === round && event.attacker === player.id &&
          event.unmatched > 0 && Math.abs(at - event.at) <= 2000) {
          remaining--;
          event.unmatched = 0;
        }
        if (remaining) append("kill", `${playerName(player, settings)} 完成击杀`, at,
          remaining > 1 ? `${remaining} 次击杀 · GSI` : "GSI", { attacker: player.id, inferred: remaining });
      }
    }
    // A player may be absent from an intermittent packet. Keep the baseline
    // for the current match, with a cap for long games containing substitutions.
    if (kills.size > 64) for (const id of kills.keys()) if (!present.has(id)) kills.delete(id);
    if (over && (match.winner || final || historyWinner(round))) finish(side(match.winner) || historyWinner(round));
  }
  // 用精确击杀替换同回合、同选手两秒内的 GSI 推断。精确事件先到时留待后续计数匹配。
  function exact(event, settings) {
    if (!round || seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > 200) seen.delete(seen.values().next().value);
    const inferred = events.find(entry => entry.inferred > 0 && entry.attacker === event.attacker.id &&
      entry.round === round && Math.abs(entry.at - event.time) <= 2000);
    if (inferred) {
      if (--inferred.inferred) inferred.detail = inferred.inferred > 1 ? `${inferred.inferred} 次击杀 · GSI` : "GSI";
      else events.splice(events.indexOf(inferred), 1);
    }
    const flags = ["flashAssist", "headshot", "wallbang", "noScope", "throughSmoke", "attackerBlind", "airborne"]
      .filter(flag => event[flag] === true && (flag !== "flashAssist" || event.assist));
    const kill = {
      attacker: killPlayer(event.attacker, settings), victim: killPlayer(event.victim, settings),
      assist: event.assist ? killPlayer(event.assist, settings) : null, weapon: event.weapon, flags,
    };
    const detail = [event.weapon.toUpperCase(), event.headshot ? "爆头" : ""].filter(Boolean).join(" · ");
    append("kill", `${kill.attacker.name} 击杀 ${kill.victim.name}`, event.time, detail,
      { attacker: event.attacker.id, unmatched: inferred ? 0 : 1, kill });
  }
  // 按授权和连接状态投影手机端数据，事件列表只输出展示字段，匹配状态留在服务端。
  function snapshot(match, settings, status, authorized) {
    const connected = authorized && status.connected && match.map !== "unknown";
    const teams = resolveTeams(settings, match);
    return {
      connected, mode: status.mode, map: connected ? text(match.map, 64) : "unknown", round: connected ? round || roundNumber(match) : null,
      teams: Object.fromEntries(sides.map(faction => {
        const key = teams.A.side === faction ? "A" : "B";
        const score = match.roundDisplayScore?.[key] ?? match.score[faction];
        return [faction, { name: text(settings.teams[key].name || match.teamNames?.[faction]) || faction, score: connected ? number(score) : 0 }];
      })),
      match: connected ? mapFrame(match) : null,
      settings: {
        radar: { fps: 30, effects: true, quality: "balanced", opacity: 1 },
        broadcast: { ctColor: settings.broadcast.ctColor, tColor: settings.broadcast.tColor, motion: settings.broadcast.motion },
      },
      events: authorized ? events.map(({ id, at, round, kind, text, detail, kill }) => ({ id, at, round, kind, text, detail, kill })) : [],
    };
  }
  return { update, exact, snapshot, reset };
}
