import { sideSwapCount } from "./match-rules.mjs";

/** @typedef {"CT" | "T"} Side */
/** @typedef {"A" | "B"} Slot */
/** @typedef {{round: number, winner: Slot | null, side: Side | null, reason: string}} RoundResult */
/** @typedef {{round: number, A: number | null, B: number | null}} RoundEconomy */
/** @typedef {{id: string, name: string, team: Slot, kills: number, deaths: number, assists: number, rating: number | null}} PlayerResult */
/** @typedef {{durationMs: number | null, rounds: RoundResult[], economy: RoundEconomy[], players: PlayerResult[]}} MatchResults */

export const APPROXIMATE_RATING_LABEL = "Approximate Rating";
export const APPROXIMATE_RATING_FORMULA =
  "max(0, 1 + (kills + 0.5 * assists - deaths) / completed map rounds), rounded to two decimals";

const MAX_ROUNDS = 256;
const MAX_PLAYERS = 64;
const TEAM_SIZE = 5;
const sides = /** @type {const} */ (["CT", "T"]);
const slots = /** @type {const} */ (["A", "B"]);
const statKeys = ["kills", "deaths", "assists"];
const validSide = (side) => side === "CT" || side === "T";
const opposite = (side) => (side === "CT" ? "T" : "CT");
const count = (n) => Number.isSafeInteger(n) && n >= 0;

export function isFinishedMap(match) {
  return typeof match.map === 'string' && !!match.map && match.map !== 'unknown' && !!match.results &&
    (match.mapPhase === 'gameover' || match.phase === 'gameover') &&
    count(match.score?.CT) && count(match.score?.T) && match.score.CT + match.score.T > 0;
}

const slotFor = (side, aSide) => (side === aSide ? "A" : "B");
const swapCount = (round, settings) =>
  settings?.matchRules?.autoSides === false ? 0 : sideSwapCount(round - 1, settings?.matchRules);

function reportedSide(match) {
  const { A, B } = match.teamSides ?? {};
  return validSide(A) && B === opposite(A) ? A : null;
}

function sideAt(round, settings, anchorRound = 1, anchorSide = null) {
  const configured = settings?.teams?.A?.side;
  const other = settings?.teams?.B?.side;
  const start = anchorSide ?? (validSide(configured) ? configured : validSide(other) ? opposite(other) : "CT");
  return (swapCount(round, settings) - swapCount(anchorRound, settings)) % 2 ? opposite(start) : start;
}

function rating({ kills, deaths, assists }, rounds) {
  // Map totals don't measure rounds played, ADR, KAST or impact. This estimate
  // is centered on 1.00 for even K/D without assists; it is not an HLTV rating.
  return rounds ? Math.round(100 * Math.max(0, 1 + (kills + 0.5 * assists - deaths) / rounds)) / 100 : null;
}

function equipment(players, side) {
  const team = players.filter((p) => p.team === side && p.teamKnown !== false);
  if (team.length !== TEAM_SIZE || new Set(team.map((p) => p.id)).size !== TEAM_SIZE ||
      !team.every((p) => p.id && count(p.equipValue))) return null;
  const total = team.reduce((sum, p) => sum + p.equipValue, 0);
  return count(total) ? total : null;
}

function rawOutcome(reason) {
  const match = typeof reason === "string" && /^(ct|t)_win(?:_([a-z0-9_]{1,40}))?$/.exec(reason);
  return match ? { side: match[1] === "ct" ? "CT" : "T", reason, quality: match[2] ? 5 : 4 } : null;
}

/** Tracks one map from enriched normalized GSI frames. Pass the original body
 * for round history and match_stats presence, and frame.receivedAt as now to
 * use the receipt clock. The completed snapshot is returned until a reset.
 */
export class MatchResultsTracker {
  #map;
  #rounds;
  #players;
  #completed;
  #active;
  #scored;
  #receivedAt;
  #startedAt;
  #result;

  constructor() {
    this.reset();
  }

  reset() {
    this.#map = null;
    this.#rounds = new Map();
    this.#players = new Map();
    this.#completed = 0;
    this.#active = 0;
    this.#scored = null;
    this.#receivedAt = 0;
    this.#startedAt = null;
    this.#result = null;
  }

  #round(round) {
    if (!this.#rounds.has(round)) {
      this.#rounds.set(round, { aSide: null, equip: { CT: null, T: null }, live: false, outcome: null });
    }
    return this.#rounds.get(round);
  }

  #outcome(round, outcome) {
    if (!outcome) return;
    const entry = this.#round(round);
    if (!entry.outcome || outcome.quality > entry.outcome.quality ||
        (outcome.quality === entry.outcome.quality && outcome.quality >= 4)) entry.outcome = outcome;
  }

  #sideAt(round, settings) {
    let anchorRound = 1;
    let anchorSide = null;
    let distance = Infinity;
    for (const [number, entry] of this.#rounds) {
      if (entry.aSide && Math.abs(number - round) < distance) {
        anchorRound = number;
        anchorSide = entry.aSide;
        distance = Math.abs(number - round);
      }
    }
    return sideAt(round, settings, anchorRound, anchorSide);
  }

  #updatePlayers(players, aSide, rawPlayers, final) {
    for (const p of players) {
      if (!p.id || !validSide(p.team) || p.teamKnown === false) continue;
      const previous = this.#players.get(p.id);
      const player = {
        id: p.id,
        name: p.name || previous?.name || p.id,
        team: (final && previous?.team) || slotFor(p.team, aSide),
      };
      // normalizeGsi defaults omitted match_stats to zero. The raw roster
      // distinguishes missing stats from real zeroes.
      const rawStats = rawPlayers?.[p.id]?.match_stats;
      for (const key of statKeys) {
        const value = rawPlayers == null || rawStats?.[key] != null ? p[key] : null;
        player[key] = count(value) ? value : previous?.[key];
      }
      this.#players.delete(p.id);
      this.#players.set(p.id, player);
      if (this.#players.size > MAX_PLAYERS) this.#players.delete(this.#players.keys().next().value);
    }
  }

  winStreak(settings) {
    let team = null, wins = 0;
    for (let round = this.#completed; round > 0; round--) {
      const side = this.#rounds.get(round)?.outcome?.side;
      if (!side) break;
      const winner = slotFor(side, this.#sideAt(round, settings));
      if (team && winner !== team) break;
      team = winner; wins++;
    }
    return { team, wins };
  }

  // 接收同一张图的连续赛况，只在确认完赛后定稿，避免晚到的数据重算结果。
  /** @returns {MatchResults | null} */
  update(match, settings, now = Date.now(), rawGsi) {
    if (!match?.map || match.map === "unknown") return this.#result;
    if (this.#receivedAt && match.receivedAt > 0 && match.receivedAt < this.#receivedAt) return this.#result;
    if (match.map !== this.#map) this.reset();
    const mapPhase = match.mapPhase || rawGsi?.map?.phase;
    const final = mapPhase === "gameover" || match.phase === "gameover";
    if (!final && (mapPhase === "warmup" || mapPhase === "waiting" || match.phase === "warmup")) {
      this.reset();
      return null;
    }

    const index = count(match.roundIndex) ? match.roundIndex : count(match.round) && match.round > 0 ? match.round - 1 : null;
    const score = match.score;
    const total = count(score?.CT) && count(score?.T) && count(score.CT + score.T) ? score.CT + score.T : null;
    const state = match.roundState || match.phase;
    const freeze = state === "freezetime";
    const live = state === "live" || state === "bomb";
    const over = state === "over";
    if (!final && index === 0 && total === 0 && (freeze || live) &&
        (this.#completed > 0 || this.#active > 1 || this.#result || (freeze && this.#rounds.get(1)?.live))) this.reset();
    if (this.#result) return this.#result;
    if (index == null && !final) return null;
    this.#map = match.map;
    if (match.receivedAt > 0) this.#receivedAt = match.receivedAt;

    const history = rawGsi?.map?.round_wins;
    let historyEnd = 0;
    for (const key in history) {
      const round = Number(key);
      if (Object.hasOwn(history, key) && count(round) && round > historyEnd && String(round) === key && rawOutcome(history[key])) {
        historyEnd = round;
      }
    }

    // map.round counts completed rounds once the score advances. The first
    // over packet may still carry the index and score from before the win.
    let ended = 0;
    if (over || (final && validSide(match.winner))) {
      ended = Math.max(index ?? 0, total ?? 0, historyEnd);
      if (this.#active && index === this.#active - 1) ended = Math.max(ended, this.#active);
      if (!ended && validSide(match.winner)) ended = 1;
    }
    this.#completed = Math.max(this.#completed, index ?? 0, total ?? 0, historyEnd, ended);

    const first = Math.max(1, this.#completed - MAX_ROUNDS + 1);
    for (const number of this.#rounds.keys()) {
      if (number < first) this.#rounds.delete(number);
    }
    if (history != null) {
      for (let round = first; round <= historyEnd; round++) {
        if (Object.hasOwn(history, round)) this.#outcome(round, rawOutcome(history[round]));
      }
    } else if (this.#completed <= 24 && match.history?.length === this.#completed) {
      // The normalized history loses its keys and may be a truncated suffix.
      match.history.forEach((reason, i) => this.#outcome(i + 1, rawOutcome(reason)));
    }

    const current = index == null ? this.#completed || 1 : index + 1;
    const round = ended || (final ? this.#completed || current : current);
    const players = match.players ?? [];
    const entry = this.#rounds.get(round);
    const reported = reportedSide(match);
    const aSide = reported ?? this.#sideAt(round, settings);
    if (!final && !over && (freeze || live) && current >= this.#active && current > this.#completed) {
      this.#active = current;
      const sample = this.#round(current);
      if (!sample.live) {
        for (const side of sides) {
          if (freeze || sample.equip[side] === null) {
            sample.equip[side] = equipment(players, side) ?? sample.equip[side];
          }
        }
        if (live) sample.live = true;
      }
      if (reported || !sample.aSide) sample.aSide = aSide;
      if (freeze && current === 1 && this.#startedAt === null && Number.isFinite(now)) this.#startedAt = now;
    } else if ((ended >= first || final) && !entry?.aSide) {
      // The scoreboard or roster may have switched sides before the end
      // packet arrives. The earlier freeze/live sample owns the round sides.
      if (round >= first) this.#round(round).aSide = aSide;
    }

    if (ended >= first) {
      const bombSide = match.bomb?.state === "defused" ? "CT" : match.bomb?.state === "exploded" ? "T" : null;
      const winner = validSide(match.winner) ? match.winner : null;
      if (bombSide && (!winner || winner === bombSide)) {
        this.#outcome(ended, { side: bombSide, reason: bombSide === "CT" ? "ct_win_defuse" : "t_win_bomb", quality: 3 });
      } else if (winner) {
        this.#outcome(ended, { side: winner, reason: "unknown", quality: 2 });
      }
    }
    if (total !== null && total >= first && this.#scored?.total === total - 1 && this.#scored.aSide === aSide) {
      const ct = score.CT - this.#scored.CT;
      const t = score.T - this.#scored.T;
      if ((ct === 1 && t === 0) || (ct === 0 && t === 1)) {
        this.#outcome(total, { side: ct ? "CT" : "T", reason: "unknown", quality: 1 });
      }
    }
    this.#scored = total === null ? null : { CT: score.CT, T: score.T, total, aSide };
    this.#updatePlayers(players, aSide, rawGsi?.allplayers, final);
    if (!final) return null;

    /** @type {RoundResult[]} */
    const rounds = [];
    const economy = [];
    for (let round = first; round <= this.#completed; round++) {
      const entry = this.#rounds.get(round);
      const aSide = this.#sideAt(round, settings);
      const side = entry?.outcome?.side ?? null;
      rounds.push({ round, winner: side ? slotFor(side, aSide) : null, side, reason: entry?.outcome?.reason ?? "unknown" });
      economy.push({ round, A: entry?.equip[aSide] ?? null, B: entry?.equip[opposite(aSide)] ?? null });
    }
    this.#result = {
      durationMs: this.#startedAt !== null && Number.isFinite(now) && now >= this.#startedAt ? now - this.#startedAt : null,
      rounds,
      economy,
      players: [...this.#players.values()]
        .filter((player) => statKeys.every((key) => count(player[key])))
        .map((player) => ({ ...player, rating: rating(player, this.#completed) }))
        .sort((a, b) => a.team.localeCompare(b.team) || (b.rating ?? -1) - (a.rating ?? -1) || a.id.localeCompare(b.id)),
    };
    return this.#result;
  }
}

const demoWinners = "AABABBAAABABBABAABABAA";
const demoNames = ["Rook", "Vector", "Tempo", "Fable", "Iris", "Orbit", "Slate", "Echo", "Nova", "Flux"];
const demoKills = [23, 19, 16, 14, 11, 21, 17, 15, 13, 10];
const demoDeaths = [13, 14, 15, 17, 17, 14, 15, 17, 18, 19];
const demoAssists = [7, 4, 9, 6, 7, 6, 8, 3, 6, 4];

/** @returns {MatchResults} */
export function demoMatchResults(match = {}, settings) {
  const final = match.mapPhase === "gameover" || match.phase === "gameover";
  const anchor = count(match.roundIndex) ? Math.max(1, match.roundIndex + (final ? 0 : 1)) : match.round || 1;
  const anchorSide = reportedSide(match);
  const anchorRound = anchorSide ? anchor : 1;
  const currentSide = sideAt(anchor, settings, anchorRound, anchorSide);
  /** @type {RoundResult[]} */
  const rounds = [...demoWinners].map((winner, i) => {
    const round = i + 1;
    const aSide = sideAt(round, settings, anchorRound, anchorSide);
    const side = winner === "A" ? aSide : opposite(aSide);
    const reason = side === "CT"
      ? ["ct_win_elimination", "ct_win_defuse", "ct_win_elimination", "ct_win_time"][i % 4]
      : i % 3 ? "t_win_elimination" : "t_win_bomb";
    return { round, winner: winner === "A" ? "A" : "B", side, reason };
  });
  const economy = rounds.map(({ round }, i) => {
    const pistol = i === 0 || round === (settings?.matchRules?.regulationHalf || 12) + 1;
    return {
      round,
      A: pistol ? 3900 : demoWinners[i - 1] === "A" ? 22300 + i * 125 % 3550 : 5200 + i * 1175 % 15200,
      B: pistol ? 3650 : demoWinners[i - 1] === "B" ? 21800 + i * 175 % 3750 : 4800 + i * 1375 % 15600,
    };
  });
  const seen = new Set();
  const players = slots.flatMap((team, slot) => {
    const roster = (match.players ?? []).filter((p) => p.teamKnown !== false && p.team === (team === "A" ? currentSide : opposite(currentSide)));
    return Array.from({ length: TEAM_SIZE }, (_, j) => {
      const i = slot * TEAM_SIZE + j;
      const p = roster[j];
      let id = p?.id || `preview-result-${i}`;
      while (seen.has(id)) id = `${id}-preview`;
      seen.add(id);
      const player = { id, name: p?.name || demoNames[i], team, kills: demoKills[i], deaths: demoDeaths[i], assists: demoAssists[i] };
      return { ...player, rating: rating(player, rounds.length) };
    });
  });
  return { durationMs: 37 * 60_000 + 18_000, rounds, economy, players };
}
