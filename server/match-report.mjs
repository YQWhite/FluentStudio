import { randomUUID } from 'node:crypto';
import { isFinishedMap } from '../shared/match-results.mjs';
import { normalizeMapName, resolveSeriesScore, resolveVetoRows } from '../shared/map-series.mjs';

const MAX_ROUNDS = 256, MAX_PLAYERS = 64, MAX_EVENTS = 4096;
const slots = ['A', 'B'];
const integer = n => Number.isSafeInteger(n) && n >= 0;
const number = n => Number.isFinite(n) ? n : null;
const text = (value, max = 160) => typeof value === 'string' ? value.slice(0, max) : '';
const numericFields = value => Object.fromEntries(Object.entries(value || {})
  .filter(([key, n]) => /^[a-z][a-z0-9_]{0,63}$/i.test(key) && Number.isFinite(n)).slice(0, 64));
const ratio = (n, d) => d ? Math.round(n / d * 1000) / 1000 : null;
const percent = (n, d) => d ? Math.round(10000 * n / d) / 100 : null;
const iso = value => value == null ? null : new Date(value).toISOString();
const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] || 0), 0);

function loadout(raw) {
  const state = raw.state || {};
  return { money: number(state.money), equipmentValue: number(state.equip_value), health: number(state.health),
    armor: number(state.armor), helmet: typeof state.helmet === 'boolean' ? state.helmet : null,
    defuseKit: typeof state.defusekit === 'boolean' ? state.defusekit : null,
    weapons: Object.values(raw.weapons || {}).slice(0, 16).map(w => ({ name: text(w.name, 60),
      type: text(w.type, 40), state: text(w.state, 24), ammo: number(w.ammo_clip), reserve: number(w.ammo_reserve) })) };
}

// Only observed game statistics enter the report. No account, camera, image-fetch or GSI credentials travel.
export class MatchReportCollector {
  constructor() { this.reset(); }
  reset() { this.active = null; this.lastResult = null; }
  #slot(id, player, match, settings) {
    const bound = slots.filter(slot => settings.teams[slot].roster?.includes(id));
    if (bound.length === 1) return bound[0];
    return player.team === (match.teamSides?.A || settings.teams.A.side) ? 'A' : 'B';
  }
  #begin(match, settings, matchId, now, localBinding) {
    const metadata = { event: settings.event, stage: settings.stage, matchRules: settings.matchRules, mapScoreSync: settings.mapScoreSync, veto: settings.veto,
      teams: Object.fromEntries(slots.map(slot => { const t=settings.teams[slot]; return [slot,
        { name:t.name,short:t.short,side:t.side,series:t.series,poolId:t.poolId,roster:t.roster || [] }]; })),
      players: Object.fromEntries(Object.entries(settings.players || {}).map(([id,p])=>[id,{name:p.name}])),
      library: { players: settings.library.players.map(p=>({steamId:p.steamId,name:p.name,realName:p.realName,country:p.country,isCoach:p.isCoach})) },
      broadcast: { coaches: Object.fromEntries(slots.map(slot=>[slot,{steamId:settings.broadcast?.coaches?.[slot]?.steamId}])) } };
    this.active = { id: randomUUID(), map: match.map, matchId, localBinding: localBinding ? structuredClone(localBinding) : null, startedAt: null, firstObservedAt: now,
      lastReceivedAt: 0, currentRound: 0, players: new Map(), rounds: new Map(), events: [], eventIds: new Set(),
      eventsTruncated: false, finalized: false, sawLiveMap: false, settings: structuredClone(metadata) };
  }
  event(event, match, source = 'hlae') {
    const a = this.active;
    if (!a || a.finalized || normalizeMapName(a.map) !== normalizeMapName(match.map) || !a.currentRound || a.eventIds.has(event.id)) return;
    if (a.events.length >= MAX_EVENTS) { a.eventsTruncated = true; return; }
    a.eventIds.add(event.id);
    const player = p => p ? { steamId: p.id, team: a.players.get(p.id)?.team || null } : null;
    a.events.push({ id: event.id, round: a.currentRound, occurredAt: iso(event.time), timestamp: event.time,
      source, attacker: player(event.attacker), victim: player(event.victim), assist: player(event.assist),
      weapon: event.weapon, headshot: event.headshot === true, wallbang: event.wallbang === true, noScope: event.noScope === true,
      throughSmoke: event.throughSmoke === true, attackerBlind: event.attackerBlind === true, flashAssist: event.flashAssist === true, airborne: event.airborne === true });
  }
  binding() { return this.active?.localBinding ? structuredClone(this.active.localBinding) : null; }
  observe(match, settings, raw, matchId, now = Date.now(), localBinding = null) {
    if (!match.map || match.map === 'unknown') return null;
    const final = isFinishedMap(match), phase = match.roundState || match.phase;
    const warmup = !final && ['warmup', 'waiting'].some(v => match.mapPhase === v || match.phase === v);
    if (warmup) { this.reset(); return null; }
    let a = this.active;
    const restart = a && !final && match.roundIndex === 0 && match.score.CT + match.score.T === 0 &&
      (a.finalized || a.currentRound > 1 || (phase === 'freezetime' && a.rounds.get(1)?.live));
    if (!a || normalizeMapName(a.map) !== normalizeMapName(match.map) || restart) {
      this.#begin(match, settings, matchId, now, localBinding); a = this.active;
    }
    // A feed may move on to the next fixture while the current map still sends GSI.
    // A nonempty match ID stays attached to the map it identified at capture time.
    if (!a.matchId && matchId) a.matchId = matchId;
    if (a.finalized || (a.lastReceivedAt && match.receivedAt < a.lastReceivedAt)) return null;
    if (match.mapPhase === 'live') a.sawLiveMap = true;
    a.lastReceivedAt = match.receivedAt;
    const over = phase === 'over' || final;
    const round = over ? Math.max(1, match.score.CT + match.score.T, match.roundIndex || 0,
      a.rounds.get(a.currentRound)?.live ? a.currentRound : 0)
      : Math.max(1, (match.roundIndex || 0) + 1);
    if (!integer(round) || round < 1) return null;
    for (const number of a.rounds.keys()) if (number < round - MAX_ROUNDS + 1) a.rounds.delete(number);
    if (round > a.currentRound) a.currentRound = round;
    if (!a.rounds.has(round)) a.rounds.set(round, { round, freeze: false, live: false, ended: false,
      startedAt: null, endedAt: null, players: new Map(), clutches: new Map() });
    const r = a.rounds.get(round);
    if (!over && phase === 'freezetime') r.freeze = true;
    if (!over && ['live', 'bomb'].includes(phase)) {
      r.live = true;
      r.startedAt ??= now;
      if (round === 1 && r.freeze) a.startedAt ??= now;
    }
    if (over) { r.ended = true; r.endedAt ??= now; }
    for (const player of match.players.slice(0, MAX_PLAYERS)) {
      if (!/^7656119\d{10}$/.test(player.id) || player.teamKnown === false) continue;
      const source = raw.allplayers?.[player.id];
      if (!source) continue;
      const old = a.players.get(player.id);
      if (!old && a.players.size >= MAX_PLAYERS) continue;
      const team = old?.team || this.#slot(player.id, player, match, settings);
      const stats = { ...(old?.gameMatchStats || {}), ...numericFields(source.match_stats) };
      a.players.set(player.id, { steamId: player.id, team, name: text(source.name || player.name),
        gameMatchStats: stats, lastSide: player.team });
      if (!r.players.has(player.id)) r.players.set(player.id, { steamId: player.id, team, side: player.team,
        baseline: null, gameRoundStats: {}, finalRoundFields: [], firstLoadout: loadout(source), lastLoadout: null, healthAtEnd: null });
      const p = r.players.get(player.id);
      if (!r.live && !over && phase === 'freezetime') {
        p.baseline = numericFields(source.match_stats); p.firstLoadout = loadout(source);
      }
      p.lastLoadout = loadout(source);
      for (const [key, value] of Object.entries(numericFields(source.state))) {
        if (key.startsWith('round_')) p.gameRoundStats[key] = Math.max(p.gameRoundStats[key] ?? 0, value);
      }
      if (number(source.state?.health) !== null && (over || (r.live && source.state.health === 0))) {
        p.healthAtEnd = source.state.health;
        p.finalRoundFields = [...new Set([...p.finalRoundFields, ...Object.keys(numericFields(source.state)).filter(k => k.startsWith('round_'))])];
      }
      p.finalStats = stats;
    }
    if (!over && r.live) {
      const alive = match.players.filter(p => p.teamKnown !== false && p.hp > 0 && a.players.has(p.id));
      for (const slot of slots) {
        const team = alive.filter(p => a.players.get(p.id).team === slot);
        const opponents = alive.length - team.length;
        if (team.length === 1 && opponents > 0 && !r.clutches.has(slot))
          r.clutches.set(slot, { steamId: team[0].id, team: slot, opponents });
      }
    }
    if (!final) return null;
    a.finalized = true; this.lastResult = this.#finish(match, settings, now);
    return this.lastResult;
  }
  #finish(match, settings, now) {
    const a = this.active, totals = match.results;
    settings = a.settings;
    const completed = match.score.CT + match.score.T;
    const events = a.events;
    const rounds = totals.rounds.slice(-MAX_ROUNDS).map(outcome => {
      const r = a.rounds.get(outcome.round);
      const kills = events.filter(e => e.round === outcome.round && e.source === 'hlae');
      const players = [...(r?.players.values() || [])].map(p => {
        const delta = key => integer(p.baseline?.[key]) && integer(p.finalStats?.[key]) && p.finalStats[key] >= p.baseline[key]
          ? p.finalStats[key] - p.baseline[key] : null;
        const count = (key, fallback) => integer(p.gameRoundStats[key]) ? p.gameRoundStats[key] : delta(fallback);
        const endKnown = !!r?.ended && p.healthAtEnd !== null;
        const survived = endKnown ? p.healthAtEnd > 0 : null;
        const death = kills.find(e => e.victim?.steamId === p.steamId);
        const traded = death && kills.some(e => e.victim?.steamId === death.attacker?.steamId &&
          e.attacker?.team === p.team && e.timestamp >= death.timestamp && e.timestamp - death.timestamp <= 5000);
        const k = count('round_kills', 'kills'), assists = delta('assists');
        const died = delta('deaths');
        const eventKills = kills.filter(e => e.attacker?.steamId === p.steamId && e.victim?.team !== p.team).length;
        return { steamId: p.steamId, team: p.team, side: p.side, kills: k, deaths: died, assists,
          headshots: p.finalRoundFields.includes('round_killhs') && integer(p.gameRoundStats.round_killhs) ? p.gameRoundStats.round_killhs : null,
          damage: p.finalRoundFields.includes('round_totaldmg') && integer(p.gameRoundStats.round_totaldmg) ? p.gameRoundStats.round_totaldmg : null,
          survived, traded: traded ? true : null,
          kast: k > 0 || assists > 0 || survived === true || traded ? true : null,
          observedFromFreeze: !!p.baseline && !!r?.freeze, complete: !!p.baseline && !!r?.freeze && !!r?.live && endKnown,
          eventKills, gameRoundStats: p.gameRoundStats, startLoadout: p.firstLoadout, endLoadout: p.lastLoadout };
      });
      const eventsComplete = players.length >= 2 && players.every(p => p.complete && p.kills != null && p.kills === p.eventKills) &&
        !a.eventsTruncated;
      for (const p of players) if (eventsComplete) {
        if (p.kast === null && p.assists !== null && p.survived !== null) p.kast = false;
        if (p.traded === null && p.deaths > 0) p.traded = false;
      }
      return { ...outcome, durationMs: r?.startedAt && r.endedAt ? r.endedAt - r.startedAt : null,
        observedFromFreeze: r?.freeze === true, complete: players.length > 0 && players.every(p => p.complete),
        economy: totals.economy.find(e => e.round === outcome.round) || { A: null, B: null }, players,
        kills: kills.map(({ timestamp, ...e }) => e), eventCoverageComplete: eventsComplete,
        clutches: [...(r?.clutches.values() || [])].map(c => ({ ...c, won: outcome.winner ? c.team === outcome.winner : null })) };
    });
    const ids = [...new Set([...a.players.keys(), ...totals.players.map(p => p.id)])].slice(0, MAX_PLAYERS);
    const teamData = slots.map(slot => {
      const config = settings.teams[slot];
      const players = [...ids].flatMap(id => {
        const collected = a.players.get(id), result = totals.players.find(p => p.id === id);
        if ((result?.team || collected?.team) !== slot) return [];
        const profile = settings.library.players.find(p => p.steamId === id) || {};
        if (profile.isCoach) return [];
        const data = collected?.gameMatchStats || {};
        const rows = rounds.map(r => r.players.find(p => p.steamId === id)).filter(Boolean);
        const complete = completed > 0 && rows.length === completed && rows.every(p => p.complete);
        const full = key => complete && rows.every(p => p[key] !== null) ? sum(rows, key) : null;
        const kills = integer(data.kills) ? data.kills : null;
        const deaths = integer(data.deaths) ? data.deaths : null;
        const assists = integer(data.assists) ? data.assists : null;
        const damage = full('damage'), headshots = full('headshots');
        const eventComplete = rounds.length === completed && rounds.every(r => r.eventCoverageComplete) && complete;
        const ownKills = events.filter(e => e.source === 'hlae' && e.attacker?.steamId === id && e.victim?.team !== slot);
        const weapons = Object.fromEntries([...new Set(ownKills.map(e => e.weapon))].map(w => [w, ownKills.filter(e => e.weapon === w).length]));
        return [{ steamId: id, name: settings.players?.[id]?.name || profile.name || collected?.name || result?.name || id,
          gameName: collected?.name || result?.name || '', realName: text(profile.realName), country: text(profile.country, 80),
          team: slot, isCoach: false, stats: { kills, deaths, assists, kdRatio: kills != null && deaths > 0 ? ratio(kills, deaths) : null,
            mvps: integer(data.mvps) ? data.mvps : null, score: number(data.score), roundsPlayed: complete ? completed : null,
            damage, adr: damage !== null ? ratio(damage, completed) : null, headshots,
            headshotPercent: headshots !== null && kills !== null ? percent(headshots, kills) : null,
            survivedRounds: complete && rows.every(p => p.survived !== null) ? rows.filter(p => p.survived).length : null,
            kastPercent: complete && rows.every(p => p.kast !== null) ? percent(rows.filter(p => p.kast).length, completed) : null,
            multiKillRounds: complete && rows.every(p => p.kills != null) ? Object.fromEntries([1,2,3,4,5].map(k => [String(k), rows.filter(p => k === 5 ? p.kills >= k : p.kills === k).length])) : null,
            openingKills: eventComplete ? rounds.filter(r => r.kills[0]?.attacker?.steamId === id).length : null,
            openingDeaths: eventComplete ? rounds.filter(r => r.kills[0]?.victim?.steamId === id).length : null,
            weaponKills: eventComplete ? weapons : null,
            utilityDamage: null, enemiesFlashed: null, accuracyPercent: null, hltvRating: null },
          gameMatchStats: data, coverage: { roundsObserved: rows.length, roundsComplete: rows.filter(p => p.complete).length,
            completeMap: complete, completeKillEvents: eventComplete },
          observed: { damage: sum(rows, 'damage'), headshots: sum(rows, 'headshots'), killsWithEvents: ownKills.length,
            weaponKills: weapons, wallbangKills: ownKills.filter(e => e.wallbang).length,
            noScopeKills: ownKills.filter(e => e.noScope).length, smokeKills: ownKills.filter(e => e.throughSmoke).length,
            blindKills: ownKills.filter(e => e.attackerBlind).length, airborneKills: ownKills.filter(e => e.airborne).length,
            flashAssists: events.filter(e => e.assist?.steamId === id && e.flashAssist).length,
            clutchAttempts: rounds.flatMap(r => r.clutches).filter(c => c.steamId === id).length,
            clutchWins: rounds.flatMap(r => r.clutches).filter(c => c.steamId === id && c.won === true).length } }];
      });
      const coach = settings.broadcast?.coaches?.[slot]?.steamId;
      const coaches = [...new Set([...(config.roster || []).filter(id => settings.library.players.find(p => p.steamId === id)?.isCoach), coach].filter(id => /^7656119\d{10}$/.test(id || '')))]
        .map(id => { const p = settings.library.players.find(p => p.steamId === id); return { steamId: id, name: p?.name || '', isCoach: true }; });
      return { slot, id: config.poolId || slot, name: config.name, gameName: match.teamNames?.[match.teamSides?.[slot] || config.side] || '',
        short: config.short, roster: config.roster || [], players, coaches };
    });
    const sides = match.teamSides || { A: settings.teams.A.side, B: settings.teams.B.side };
    const score = { A: match.score[sides.A], B: match.score[sides.B] };
    const winner = score.A === score.B ? null : score.A > score.B ? 'A' : 'B';
    const veto = resolveVetoRows(settings, match).map(row => ({ map: row.map, action: row.action || 'pick',
      picker: row.pickerKey || row.picker || '', score: row.score, state: row.state, resultKnown: row.resultKnown !== false }));
    return { format: 'fluent-match-result', version: 1, matchId: a.matchId || '', reportId: a.id,
      event: 'map.finished', generatedAt: iso(now), competition: { event: settings.event, stage: settings.stage,
        bestOf: settings.matchRules.bestOf, seriesScore: resolveSeriesScore(settings, match), maps: veto },
      map: { id: a.id, name: match.map, number: (() => { const i = veto.filter(r => r.action !== 'ban').findIndex(r => normalizeMapName(r.map) === normalizeMapName(match.map)); return i < 0 ? null : i + 1; })(),
        score: { ...score, CT: match.score.CT, T: match.score.T }, finalSides: sides, winner,
        roundsPlayed: completed, durationMs: totals.durationMs, firstObservedAt: iso(a.firstObservedAt),
        startedAt: iso(a.startedAt), finishedAt: iso(now) }, teams: teamData, rounds,
      events: events.map(({ timestamp, ...event }) => event),
      coverage: { sawLiveMap: a.sawLiveMap, roundsObserved: rounds.filter(r => r.players.length).length, roundsComplete: rounds.filter(r => r.complete).length,
        completeMap: rounds.length === completed && rounds.every(r => r.complete),
        eventsObserved: events.length, eventsTruncated: a.eventsTruncated,
        unavailableMetrics: ['utilityDamage', 'enemiesFlashed', 'accuracyPercent', 'hltvRating'] } };
  }
}
