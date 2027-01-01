import { normalizeGsi, defaults } from "../shared/model.mjs";
import { demoPlayers } from "../shared/demo-players.mjs";
import { unproject } from "../shared/radar-math.mjs";
import { ruleSides } from "../shared/match-rules.mjs";
const meta = { resolution: 5.02, offset: { x: 3240, y: 3410 } };
const points = [
  [0.25, 0.3],
  [0.39, 0.44],
  [0.57, 0.65],
  [0.58, 0.77],
  [0.51, 0.33],
  [0.74, 0.33],
  [0.85, 0.53],
  [0.83, 0.69],
  [0.63, 0.48],
  [0.46, 0.55],
];
// Dedicated, deterministic tour: both solo sides, dead POV, each survivor, free camera and round reset.
export function clutchLayoutDemo(tick, teams = defaults.teams, matchRules = defaults.matchRules) {
  const step = Math.floor(tick / 50) % 10;
  const base = demoFrame(tick, 'normal', teams, matchRules);
  const states = [
    {a:[0,1,2,3,4],b:[5,6,7,8,9],observed:2},
    {a:[0],b:[5,6,7],observed:0},
    {a:[0],b:[5,6,7],observed:6},
    {a:[0],b:[5],observed:2},
    {a:[0],b:[5],observed:0},
    {a:[0],b:[5],observed:5},
    {a:[0],b:[5],observed:-1},
    {a:[0,1,2],b:[5],observed:5},
    {a:[0,1,2],b:[],observed:0},
    {a:[0,1,2,3,4],b:[5,6,7,8,9],observed:2},
  ];
  const state=states[step],sides=ruleSides({teams,matchRules},{roundIndex:7});
  return {...base,phase:step===9?'freezetime':step===8?'over':'live',roundState:step===9?'freezetime':step===8?'over':'live',mapPhase:'live',
    round:8,roundIndex:7,teamSides:sides,teamNames:{[sides.A]:teams.A.name,[sides.B]:teams.B.name},score:{[sides.A]:5,[sides.B]:2},winStreak:{team:'A',wins:3},
    winner:step===8?sides.A:null,observed:state.observed<0?'':`demo-${state.observed}`,countdown:step===9?15:80,
    hudExample:String(step),players:base.players.map((p,i)=>({...p,team:i<5?sides.A:sides.B,
      hp:(i<5?state.a:state.b).includes(i)?i===0?67:i===5?82:100:0}))};
}
function overtimeDemoFrame(tick, teams, matchRules) {
  // Two consecutive OT rounds, each with a buy period, player losses and a winner.
  const cycle = (tick / 10) % 48;
  const secondRound = cycle >= 24;
  const elapsed = cycle % 24;
  const phase = elapsed < 12 ? "freezetime" : elapsed < 21 ? "live" : "over";
  const half = matchRules.regulationHalf ?? defaults.matchRules.regulationHalf;
  const roundIndex = half * 2 + Number(secondRound);
  const sides = ruleSides({ teams, matchRules }, { roundIndex });
  const winner = secondRound ? sides.B : sides.A;
  const score = { CT: half, T: half };
  if (secondRound) score[sides.A]++;
  if (phase === "over") score[winner]++;
  const base = demoFrame(tick, "normal", teams, matchRules);
  return {
    ...base,
    phase,
    mapPhase: "live",
    round: roundIndex + 1,
    roundIndex,
    roundState: phase,
    countdown: phase === "freezetime" ? 12 - elapsed : phase === "live" ? 104 - (elapsed - 12) : 0,
    winner: phase === "over" ? winner : null,
    score,
    teamNames: { [sides.A]: teams.A.name, [sides.B]: teams.B.name },
    players: base.players.map((player, index) => ({
      ...player,
      hp: (phase === "over" && player.team !== winner ||
        phase === "live" && ((index === 3 && elapsed >= 15) || (index === 8 && elapsed >= 18))) ? 0 : 100,
    })),
  };
}

// 以每秒 10 tick 推进可重复的预览场景，再走正常的 GSI 归一化流程生成帧。
// Ticks are 100 ms. Both the canvas sample and the live rehearsal use these plays.
export const killfeedCycle = 156;
export const demoDisconnect = { tick: 78, playerId: 'demo-6' };
export const killfeedPlays = [
  { tick: 5, attackerSteamId: 'demo-1', victimSteamId: 'demo-9', weapon: 'awp', wallbang: true },
  { tick: 14, attackerSteamId: 'demo-6', victimSteamId: 'demo-3', weapon: 'ak47', airborne: true, headshot: true },
  { tick: 22, attackerSteamId: 'demo-0', assistSteamId: 'demo-1', victimSteamId: 'demo-5', weapon: 'm4a1_silencer', flashAssist: true, headshot: true },
  { tick: 29, attackerSteamId: 'demo-6', victimSteamId: 'demo-4', weapon: 'ak47', throughSmoke: true },
  { tick: 36, attackerSteamId: 'demo-1', victimSteamId: 'demo-7', weapon: 'awp', noScope: true, headshot: true },
  // Fill the five-row window, then roll it four times before the first kill would expire.
  { tick: 44, attackerSteamId: 'demo-8', victimSteamId: 'demo-0', weapon: 'awp' },
  { tick: 51, attackerSteamId: 'demo-2', victimSteamId: 'demo-8', weapon: 'deagle', headshot: true },
  { tick: 58, attackerSteamId: 'demo-6', victimSteamId: 'demo-2', weapon: 'ak47', headshot: true },
  { tick: 65, attackerSteamId: 'demo-1', victimSteamId: 'demo-6', weapon: 'awp' },
];

export function demoFrame(
  tick = 0,
  scenario = "normal",
  teams = defaults.teams,
  matchRules = defaults.matchRules,
) {
  if (scenario === "overtime") return overtimeDemoFrame(tick, teams, matchRules);
  if (scenario === 'clutch-layouts') return clutchLayoutDemo(tick, teams, matchRules);
  if (scenario === 'killfeed') {
    const frame = demoFrame(tick, 'normal', teams, matchRules);
    if (tick % killfeedCycle >= demoDisconnect.tick) {
      frame.players = frame.players.filter(p => p.id !== demoDisconnect.playerId);
    }
    const plays = killfeedPlays.filter(play => play.tick <= tick % killfeedCycle);
    for (const player of frame.players) {
      const dead = plays.some(play => play.victimSteamId === player.id);
      player.hp = dead ? 0 : 100;
      player.roundKills = plays.filter(play => play.attackerSteamId === player.id).length;
      player.kills += player.roundKills;
      player.deaths += Number(dead);
      player.assists += plays.filter(play => play.assistSteamId === player.id).length;
    }
    return frame;
  }
  const second = Math.floor(tick / 10),
    cycle = second % 30,
    motion = scenario === "motion";
  const ended = scenario === "round" || (motion && cycle >= 23 && cycle < 26);
  const defused = motion && cycle >= 23 && cycle < 26;
  const planting =
    (scenario === "plant" && tick % 90 < 32) ||
    (motion && cycle >= 9 && cycle < 12);
  const defusing =
    scenario === "defuse" || (motion && cycle >= 18 && cycle < 23);
  const bomb =
    (scenario === "plant" && tick % 90 < 70) ||
    scenario === "bomb" ||
    defusing ||
    planting ||
    (motion && cycle >= 12 && cycle < 23);
  const paused = scenario === "pause";
  const technical = scenario === "technical";
  const cycleTime = (tick % 300) / 10;
  const explosionTime = motion
    ? Math.max(0, 40 - Math.max(0, cycleTime - 12))
    : scenario === "plant"
      ? 40 - Math.max(0, (tick % 90) / 10 - 3.2)
      : 40 - ((tick / 10) % 40);
  const allplayers = Object.fromEntries(
    points.map((p, i) => {
      const pos = unproject(
        [
          p[0] + Math.sin(tick / 34 + i) * 0.012,
          p[1] + Math.cos(tick / 43 + i) * 0.01,
        ],
        meta,
        -100,
      );
      return [
        demoPlayers[i].id,
        {
          name: demoPlayers[i].name,
          team: i < 5 ? "CT" : "T",
          observer_slot: i,
          position: pos.join(", "),
          forward: `${Math.cos(i + tick / 90)},${Math.sin(i + tick / 90)},0`,
          state: {
            health: motion
              ? i === 2 && cycle >= 5
                ? 0
                : i === 2 && cycle >= 3
                  ? cycle >= 4
                    ? 52
                    : 76
                  : i >= 5 && ended
                    ? 0
                    : 100
              : scenario !== 'normal' && (i === 4 || i === 8)
                ? 0
                : i === 2
                  ? 46
                  : i === 7
                    ? 78
                    : 100,
            armor: 100,
            helmet: true,
            burning: motion && i === 5 && cycle >= 8 && cycle < 11 ? 170 : 0,
            flashed:
              motion && i === 1 && cycle >= 13 && cycle < 15
                ? cycle === 13
                  ? 255
                  : 100
                : 0,
            smoked:
              (motion && i === 3 && cycle >= 6 && cycle < 10) ||
              (scenario === "plant" && i === 2)
                ? 220
                : 0,
            money: [3250, 1450, 650, 3100, 200, 4200, 800, 1700, 950, 2300][i],
            defusekit: i < 3,
            round_totaldmg: 89,
            round_kills: scenario === 'normal' ? 0 : i === 1 ? 3 : i === 6 ? 1 : 0,
            equip_value: [
              4950, 5750, 4200, 3900, 1850, 4500, 5300, 2750, 1100, 2100,
            ][i],
          },
          match_stats: {
            kills: [18, 24, 15, 11, 9, 21, 16, 12, 17, 8][i],
            deaths: 10 + i,
            assists: 3,
          },
          weapons: {
            weapon_0: {
              name:
                i % 3 === 1
                  ? "weapon_awp"
                  : i < 5
                    ? "weapon_m4a1_silencer"
                    : "weapon_ak47",
              type: i % 3 === 1 ? "SniperRifle" : "Rifle",
              state:
                motion && i === 6 && cycle >= 14 && cycle < 16
                  ? "holstered"
                  : "active",
              ammo_clip: motion
                ? Math.max(
                    0,
                    (i % 3 === 1 ? 5 : 30) - Math.floor((tick % 80) / 8),
                  )
                : i % 3 === 1
                  ? 5
                  : 24,
              ammo_reserve: 90,
            },
            weapon_1: {
              name: "weapon_smokegrenade",
              type: "Grenade",
              state: "holstered",
            },
            weapon_2: {
              name: "weapon_flashbang",
              type: "Grenade",
              state: "holstered",
            },
            weapon_3: {
              name: i < 5 ? "weapon_usp_silencer" : "weapon_glock",
              type: "Pistol",
              state:
                motion && i === 6 && cycle >= 14 && cycle < 16
                  ? "active"
                  : "holstered",
              ammo_clip: i < 5 ? 12 : 20,
              ammo_reserve: 48,
            },
            weapon_4: {
              name: "weapon_hegrenade",
              type: "Grenade",
              state: "holstered",
            },
            weapon_5: {
              name: i < 5 ? "weapon_incgrenade" : "weapon_molotov",
              type: "Grenade",
              state: "holstered",
            },
            ...(i === 6 && (!bomb || planting) && !defused
              ? {
                  weapon_6: {
                    name: "weapon_c4",
                    type: "C4",
                    state: "holstered",
                  },
                }
              : {}),
          },
        },
      ];
    }),
  );
  const grenades = {};
  const count = scenario === "stress" ? 40 : 4;
  for (let i = 0; i < count; i++) {
    const duration = i % 3 ? 20 : i % 10 < 5 ? 5.5 : 7;
    const time = tick / 10 + (i * duration) / count;
    const generation = Math.floor(time / duration);
    const age = time % duration;
    grenades[`fx-${i}-${generation}`] = {
      type: i % 3 ? "smoke" : "inferno",
      owner: `demo-${i % 10}`,
      position: unproject(
        [0.35 + (i % 5) * 0.1, 0.36 + Math.floor(i / 5) * 0.045],
        meta,
        -100,
      ).join(", "),
      lifetime: i % 3 ? age + 1.6 : age,
      effecttime: i % 3 ? Math.max(0.01, age) : 0,
      ...(i % 3 === 0
        ? {
            flames: Object.fromEntries(
              [
                [0, 0],
                [0.015, 0.007],
                [-0.012, 0.012],
              ].map(([x, y], cell) => [
                `flame-${cell}`,
                unproject(
                  [
                    0.35 + (i % 5) * 0.1 + x,
                    0.36 + Math.floor(i / 5) * 0.045 + y,
                  ],
                  meta,
                  -100,
                ).join(","),
              ]),
            ),
          }
        : {}),
    };
  }
  if (motion && cycleTime >= 6 && cycleTime < 7.6) {
    const t = (cycleTime - 6) / 1.6;
    grenades["demo-he"] = {
      type: "frag",
      owner: "demo-1",
      lifetime: cycleTime - 6,
      effecttime: 0,
      position: unproject([0.31 + 0.12 * t, 0.58 + 0.05 * t], meta, -100).join(
        ",",
      ),
    };
  }
  if (motion && cycleTime >= 7.8 && cycleTime < 15) {
    const t = Math.min(1, (cycleTime - 7.8) / 1.6);
    grenades["demo-fire"] = {
      type: t < 1 ? "firebomb" : "inferno",
      owner: "demo-6",
      lifetime: cycleTime - (t < 1 ? 7.8 : 9.4),
      effecttime: t < 1 ? 0 : cycleTime - 9.4,
      position: unproject([0.66 - 0.1 * t, 0.59 + 0.05 * t], meta, -100).join(
        ",",
      ),
      ...(t >= 1
        ? {
            flames: Object.fromEntries(
              [
                [0, 0],
                [0.016, 0.006],
                [-0.01, 0.015],
              ].map(([x, y], cell) => [
                `flame-${cell}`,
                unproject([0.56 + x, 0.64 + y], meta, -100).join(","),
              ]),
            ),
          }
        : {}),
    };
  }
  return normalizeGsi({
    map: {
      name: "de_mirage",
      round: motion && cycle >= 26 ? 19 : 18,
      team_ct: {
        name: Object.values(teams).find((t) => t.side === "CT")?.name || "",
        score: ended ? 12 : 11,
        consecutive_round_losses: 0,
        timeouts_remaining: 3,
      },
      team_t: {
        name: Object.values(teams).find((t) => t.side === "T")?.name || "",
        score: 7,
        consecutive_round_losses: 2,
        timeouts_remaining: 2,
      },
      round_wins: {
        1: "ct_win_elimination",
        2: "t_win_bomb",
        3: "ct_win_defuse",
        4: "ct_win_time",
        5: "t_win_elimination",
        6: "ct_win_elimination",
        7: "t_win_bomb",
        8: "ct_win_elimination",
      },
    },
    round: {
      phase: ended ? "over" : "live",
      ...(ended ? { win_team: "CT" } : {}),
    },
    phase_countdowns: {
      phase: technical
        ? "paused"
        : paused
          ? "timeout_t"
          : ended
            ? "over"
            : bomb
              ? "bomb"
              : motion && cycle >= 26
                ? "freezetime"
                : "live",
      phase_ends_in: technical
        ? 0
        : paused
          ? 30 - (second % 30)
          : bomb
            ? explosionTime
            : ended
              ? 5
              : motion && cycle >= 26
                ? 30 - cycleTime
                : 104 - (second % 100),
    },
    allplayers,
    player: {
      steamid: motion && cycle >= 7 && cycle < 23 ? "demo-6" : "demo-1",
    },
    grenades,
    ...(bomb || defused
      ? {
          bomb: {
            state: defused
              ? "defused"
              : planting
                ? "planting"
                : defusing
                  ? "defusing"
                  : "planted",
            countdown: defused
              ? 0
              : planting
                ? Math.max(
                    0.1,
                    3.2 -
                      (scenario === "plant"
                        ? (tick % 90) / 10
                        : (tick % 300) / 10 - 9),
                  )
                : defusing
                  ? Math.max(
                      0.1,
                      motion ? 5 - (cycleTime - 18) : 5 - (tick % 50) / 10,
                    )
                  : explosionTime,
            player: defusing ? "demo-1" : "demo-6",
            position: unproject([0.56, 0.77], meta, -100).join(","),
          },
        }
      : {}),
  });
}
