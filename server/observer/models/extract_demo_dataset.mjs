import path from "node:path";
import { buildTickFeatures, MAX_PLAYERS, NUM_FEATURES, wrapDeg } from "./features.mjs";

const TICK_FIELDS = [
  "X",
  "Y",
  "Z",
  "pitch",
  "yaw",
  "health",
  "armor_value",
  "active_weapon_name",
  "flash_duration",
  "team_num",
  "is_alive",
  "is_scoped",
  "is_bomb_planted",
  "is_freeze_period",
];

const VEL_DELTA_TICKS = 8; // 0.125s @ 64Hz
const LOOKBACK_OFFSETS = [96, 64, 32, 16]; // 1.5s, 1.0s, 0.5s, 0.25s prior to kill

// 从击杀前和交战较少的时段取样。更早的帧用于估算速度，标签取样本帧之后的击杀。
export function extractDatasetFromDemos(demoPaths, options) {
  const { parseHeader, parseEvent, parseEvents, parseTicks } = options.parser;
  const lookaheadTicks = Number(options.lookaheadTicks || 112); // 1.75s
  const maxKillsPerDemo = Number(options.maxKillsPerDemo || 450);
  const quietSamplesPerDemo = Number(options.quietSamplesPerDemo || 120);
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : () => {};

  const samplesX = [];
  const samplesAlive = [];
  const samplesTeam = [];
  const samplesY = [];
  const samplesMeta = [];
  const demoSummaries = [];

  for (let dIdx = 0; dIdx < demoPaths.length; dIdx++) {
    const demPath = demoPaths[dIdx];
    const baseName = path.basename(demPath);
    onProgress({
      stage: "parse",
      demoIndex: dIdx,
      totalDemos: demoPaths.length,
      file: baseName,
      message: `正在解析 Demo (${dIdx + 1}/${demoPaths.length}): ${baseName}`,
    });

    const header = parseHeader(demPath);
    const names = ["player_death", "round_announce_match_start", "round_freeze_end"];
    const grouped = typeof parseEvents === "function" ? parseEvents(demPath, names, ["team_num"]) : null;
    const readEvents = (name) => grouped
      ? grouped.filter((event) => event.event_name === name)
      : parseEvent(demPath, name, ["team_num"]) || [];
    const deathsRaw = readEvents(names[0]);
    const matchStarts = readEvents(names[1]);
    const freezeEnds = readEvents(names[2]);

    const matchStartTick =
      matchStarts.length > 0 ? Number(matchStarts[matchStarts.length - 1].tick || 0) : 0;

    // Filter valid PvP kills after match start
    const validKills = deathsRaw
      .filter((d) => {
        const t = Number(d.tick || 0);
        return (
          t > matchStartTick + 128 &&
          d.attacker_steamid &&
          d.user_steamid &&
          String(d.attacker_steamid) !== String(d.user_steamid) &&
          !(d.attacker_team_num != null && d.attacker_team_num === d.user_team_num)
        );
      })
      .slice(0, maxKillsPerDemo);

    const sampleTickSet = new Set();
    const killTickList = [];
    for (const k of validKills) {
      const kt = Number(k.tick);
      killTickList.push({
        tick: kt,
        attacker: String(k.attacker_steamid),
        victim: String(k.user_steamid),
        weapon: String(k.weapon || ""),
        headshot: Boolean(k.headshot),
      });
      for (const off of LOOKBACK_OFFSETS) {
        const st = Math.max(16, kt - off);
        sampleTickSet.add(st);
        sampleTickSet.add(st - VEL_DELTA_TICKS);
      }
    }

    // Add quiet mid-round negative ticks far from kills
    if (freezeEnds.length > 0) {
      const killTicksArr = killTickList.map((k) => k.tick);
      let addedQuiet = 0;
      for (const fe of freezeEnds) {
        const baseT = Number(fe.tick || 0);
        if (baseT <= matchStartTick) continue;
        for (let step = 192; step <= 2600 && addedQuiet < quietSamplesPerDemo; step += 256) {
          const cand = baseT + step;
          const nearKill = killTicksArr.some((kt) => Math.abs(kt - cand) < lookaheadTicks + 32);
          if (!nearKill) {
            sampleTickSet.add(cand);
            sampleTickSet.add(cand - VEL_DELTA_TICKS);
            addedQuiet++;
          }
        }
      }
    }

    const sortedTicks = Array.from(sampleTickSet).sort((a, b) => a - b);
    if (sortedTicks.length === 0) continue;

    onProgress({
      stage: "ticks",
      demoIndex: dIdx,
      totalDemos: demoPaths.length,
      file: baseName,
      message: `正在提取 ${sortedTicks.length} 个帧状态 (${validKills.length} 次击杀)...`,
    });

    const rows = parseTicks(demPath, TICK_FIELDS, sortedTicks) || [];
    const byTick = new Map();
    for (const r of rows) {
      const t = Number(r.tick);
      if (!byTick.has(t)) byTick.set(t, new Map());
      byTick.get(t).set(String(r.steamid), r);
    }

    // Evaluate each primary sample tick (exclude pure prev-velocity ticks unless also sampled)
    const primaryTicks = new Set();
    for (const k of killTickList) {
      for (const off of LOOKBACK_OFFSETS) primaryTicks.add(Math.max(16, k.tick - off));
    }
    if (freezeEnds.length > 0) {
      const killTicksArr = killTickList.map((k) => k.tick);
      let addedQuiet = 0;
      for (const fe of freezeEnds) {
        const baseT = Number(fe.tick || 0);
        if (baseT <= matchStartTick) continue;
        for (let step = 192; step <= 2600 && addedQuiet < quietSamplesPerDemo; step += 256) {
          const cand = baseT + step;
          if (!killTicksArr.some((kt) => Math.abs(kt - cand) < lookaheadTicks + 32)) {
            primaryTicks.add(cand);
            addedQuiet++;
          }
        }
      }
    }

    let demoSamples = 0;
    let demoPositivePlayers = 0;
    const dt = VEL_DELTA_TICKS / 64.0;

    for (const tick of Array.from(primaryTicks).sort((a, b) => a - b)) {
      const curMap = byTick.get(tick);
      if (!curMap || curMap.size < 4) continue;
      const prevMap = byTick.get(tick - VEL_DELTA_TICKS);

      // Skip freeze period ticks
      let anyFreeze = false;
      let bombPlanted = false;
      const players = [];
      for (const [sid, p] of curMap.entries()) {
        if (p.is_freeze_period) anyFreeze = true;
        if (p.is_bomb_planted) bombPlanted = true;
        const prev = prevMap ? prevMap.get(sid) : null;
        const vx = prev ? (Number(p.X) - Number(prev.X)) / dt : 0;
        const vy = prev ? (Number(p.Y) - Number(prev.Y)) / dt : 0;
        const vz = prev ? (Number(p.Z) - Number(prev.Z)) / dt : 0;
        const angVelYaw = prev ? wrapDeg(Number(p.yaw) - Number(prev.yaw)) / dt : 0;
        const angVelPitch = prev ? (Number(p.pitch) - Number(prev.pitch)) / dt : 0;
        players.push({
          steamid: sid,
          name: p.name,
          team_num: p.team_num,
          is_alive: p.is_alive,
          health: p.health,
          armor_value: p.armor_value,
          X: p.X,
          Y: p.Y,
          Z: p.Z,
          pitch: p.pitch,
          yaw: p.yaw,
          vx,
          vy,
          vz,
          angVelYaw,
          angVelPitch,
          active_weapon_name: p.active_weapon_name,
          is_scoped: p.is_scoped,
          flash_duration: p.flash_duration,
        });
      }
      if (anyFreeze) continue;

      // Sort deterministically: CT first then T, by steamid
      players.sort((a, b) => (Number(b.team_num) - Number(a.team_num)) || a.steamid.localeCompare(b.steamid));
      const { features, aliveMask, teamIds, steamIds } = buildTickFeatures(players, bombPlanted);

      const aliveCount = aliveMask.reduce((acc, v) => acc + v, 0);
      if (aliveCount < 2) continue;

      const y = new Array(MAX_PLAYERS).fill(0);
      let hasKillInWindow = false;
      for (const k of killTickList) {
        if (k.tick > tick && k.tick <= tick + lookaheadTicks) {
          const slot = steamIds.indexOf(k.attacker);
          if (slot !== -1 && aliveMask[slot] === 1) {
            y[slot] = 1;
            hasKillInWindow = true;
            demoPositivePlayers++;
          }
        }
      }

      samplesX.push(Array.from(features));
      samplesAlive.push(Array.from(aliveMask));
      samplesTeam.push(Array.from(teamIds));
      samplesY.push(y);
      samplesMeta.push({ demo: baseName, map: header.map_name || "unknown", tick, hasKill: hasKillInWindow });
      demoSamples++;
    }

    demoSummaries.push({
      file: baseName,
      map: header.map_name || "unknown",
      patch: header.patch_version || "",
      kills: validKills.length,
      samples: demoSamples,
      positivePlayers: demoPositivePlayers,
    });
  }

  return {
    version: 1,
    numFeatures: NUM_FEATURES,
    maxPlayers: MAX_PLAYERS,
    lookaheadTicks,
    demos: demoSummaries,
    count: samplesX.length,
    X: samplesX,
    alive: samplesAlive,
    team: samplesTeam,
    y: samplesY,
    meta: samplesMeta,
  };
}

