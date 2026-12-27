import { validateLibrary } from "./library.mjs";
import { isSteamId } from './library.mjs';
import { matchRuleDefaults } from "./match-rules.mjs";
import { grenadeOwner } from "./radar-utility.mjs";
import { bombPlayerId } from "./bomb-carrier.mjs";
import { canvasDefaults, validateCanvas } from "./canvas-layout.mjs";
import { validateLayoutLibrary } from "./layout-library.mjs";
import { emptyLayoutLibrary } from "./layout-library-defaults.mjs";
import { studioDefaults, validateStudio } from "./studio-fields.mjs";
import { canvasLogicDefaults, validateCanvasLogic, validateCanvasLogicReferences } from './canvas-logic.mjs';
import { mediaDefaults, validateMediaSettings } from './media-control.mjs';
import { programTransitionDefaults, validateProgramScenes } from './program-scenes.mjs';
import { gsiMatchPhase, tacticalTimeoutCount } from './match-pause.mjs';
import { tournamentDefaults, validateTournaments } from './tournaments.mjs';
export const defaults = {
  schemaVersion: 2,
  tournaments: structuredClone(tournamentDefaults),
  logic: structuredClone(canvasLogicDefaults),
  media: structuredClone(mediaDefaults),
  event: "NEO PREMIER LEAGUE",
  stage: "PLAYOFFS · BEST OF 3",
  matchRules: { ...matchRuleDefaults },
  mapScoreSync: true,
  focus: { showAvatar: true, showAvatarBackground: true, showPortrait: true, hideDefaultAvatar: false, hideRosterDefaultAvatars: false, defaultAvatarCT: '', defaultAvatarT: '' },
  canvas: structuredClone(canvasDefaults),
  layoutLibrary: structuredClone(emptyLayoutLibrary),
  studio: structuredClone(studioDefaults),
  sponsors: { enabled: false, interval: 10, items: [] },
  teams: {
    A: {
      name: "G2 ESPORTS",
      short: "G2",
      logo: "/assets/logos/g2.webp",
      side: "CT",
      color: "#b9e7ff",
      series: 1,
    },
    B: {
      name: "FALCONS",
      short: "FLC",
      logo: "/assets/logos/falcons.webp",
      side: "T",
      color: "#e3ff42",
      series: 0,
    },
  },
  visible: {
    scoreboard: true,
    rosters: true,
    radar: true,
    focus: true,
    series: true,
    announcement: true,
    killfeed: false,
  },
  radar: {
    fps: 30,
    effects: true,
    quality: "balanced",
    size: 452,
    opacity: 0.88,
  },
  output: { width: 1920, height: 1080, displayId: "", safeArea: 28 },
  announcement: {
    visible: false,
    title: "MATCH PAUSED",
    subtitle: "TECHNICAL TIMEOUT",
  },
  veto: [
    { map: "Ancient", picker: "G2 PICK", score: "13 : 9", state: "complete" },
    { map: "Mirage", picker: "FALCONS PICK", score: "", state: "live" },
    { map: "Nuke", picker: "DECIDER", score: "", state: "next" },
  ],
  players: {},
  library: { players: [], teams: [] },
  broadcast: {
    showGG: false,
    technicalPauseDefaultUI: false,
    winStreakFlames: false,
    winStreakThreshold: 3,
    clutch1vN: false,
    duel1v1: false,
    autoResults: false,
    economyCurve: false,
    overtimePersistent: true,
    pauseBrowserAudio: true,
    pauseSystemAudio: true,
    overtimeIntroSeconds: 10,
    customScenes: [],
    transition: { ...programTransitionDefaults },
    motion: "full",
    ctColor: "#9bdcf1",
    tColor: "#f2d489",
    scene: "game",
    title: "MATCH STARTING",
    subtitle: "STAND BY FOR THE NEXT MAP",
    coaches: {
      A: { name: "COACH A", avatar: "" },
      B: { name: "COACH B", avatar: "" },
    },
    sponsorLogo: "",
    brandText: "FLUENT\nOBSERVER",
    location: "BROADCAST STUDIO",
  },
};
export const emptyMatch = () => ({
  map: "de_mirage",
  round: 0,
  roundIndex: 0,
  mapPhase: "waiting",
  teamNames: { CT: "", T: "" },
  phase: "waiting",
  countdown: 0,
  clockAt: Date.now(),
  score: { CT: 0, T: 0 },
  players: [],
  grenades: [],
  bomb: null,
  observed: "",
  history: [],
  winner: null,
  roundState: "",
  teamStats: {
    CT: { losses: null, timeouts: null },
    T: { losses: null, timeouts: null },
  },
  receivedAt: 0,
});
export function merge(base, patch) {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    if (["__proto__", "constructor", "prototype"].includes(key)) continue;
    out[key] =
      value && typeof value === "object" && !Array.isArray(value)
        ? merge(base?.[key] || {}, value)
        : value;
  }
  return out;
}
export function position(value) {
  const parts = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",").map(Number)
      : [];
  return parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)
    ? parts.slice(0, 3)
    : null;
}
// 把 CS2 的可选字段整理成节目和导播页面共用的一帧，缺项按字段填默认值。
export function normalizeGsi(data, now = Date.now()) {
  const players = Object.entries(data.allplayers || {})
    .map(([id, p]) => ({
      id,
      name: p.name || "Player",
      team: p.team === "CT" ? "CT" : "T",
      teamKnown: ["CT", "T"].includes(p.team),
      slot: Number(p.observer_slot ?? 0),
      hp: Number(p.state?.health ?? 0),
      armor: Number(p.state?.armor ?? 0),
      helmet: !!p.state?.helmet,
      money: Number(p.state?.money ?? 0),
      // Some observer feeds only include blindness in the focused player's
      // state. An explicit allplayers value (including zero) stays authoritative.
      flashed: (() => {
        const raw = Number(
          p.state?.flashed ??
            (id === String(data.player?.steamid)
              ? data.player?.state?.flashed
              : 0) ??
            0,
        );
        return Number.isFinite(raw) ? Math.max(0, Math.min(255, raw)) : 0;
      })(),
      smoked: Number(p.state?.smoked ?? 0),
      burning: Number(p.state?.burning ?? 0),
      kills: Number(p.match_stats?.kills ?? 0),
      deaths: Number(p.match_stats?.deaths ?? 0),
      assists: Number(p.match_stats?.assists ?? 0),
      damage: Number(p.state?.round_totaldmg ?? 0),
      equipValue: Number.isFinite(p.state?.equip_value)
        ? p.state.equip_value
        : null,
      roundKills: Number(p.state?.round_kills ?? 0),
      defuse: !!p.state?.defusekit,
      position: position(p.position),
      forward: position(p.forward),
      weapons: Object.entries(p.weapons || {}).map(([id, w]) => ({
        id,
        name: String(w.name || "").replace("weapon_", ""),
        type: w.type || "",
        active: w.state === "active",
        ammo: w.ammo_clip ?? 0,
        reserve: w.ammo_reserve ?? 0,
      })),
    }))
    .sort((a, b) => a.slot - b.slot);
  return {
    map:
      String(data.map?.name || "")
        .split("/")
        .pop() || "unknown",
    round: Number(data.map?.round ?? 0) + 1,
    roundIndex: Math.max(0, Number(data.map?.round ?? 0)),
    mapPhase: String(data.map?.phase || ""),
    providerId: bombPlayerId(data.provider?.steamid),
    teamNames: {
      CT: String(data.map?.team_ct?.name || ""),
      T: String(data.map?.team_t?.name || ""),
    },
    phase: gsiMatchPhase(data),
    countdown: Number(data.phase_countdowns?.phase_ends_in ?? 0),
    clockAt: now,
    score: {
      CT: Number(data.map?.team_ct?.score ?? 0),
      T: Number(data.map?.team_t?.score ?? 0),
    },
    players,
    observed: String(data.player?.steamid || ""),
    winner: ["CT", "T"].includes(data.round?.win_team)
      ? data.round.win_team
      : null,
    roundState: String(data.round?.phase || ""),
    teamStats: Object.fromEntries(
      ["CT", "T"].map((side) => {
        const team = data.map?.[side === "CT" ? "team_ct" : "team_t"];
        return [
          side,
          {
            losses: Number.isFinite(team?.consecutive_round_losses)
              ? team.consecutive_round_losses
              : null,
            timeouts: tacticalTimeoutCount(team?.timeouts_remaining),
          },
        ];
      }),
    ),
    receivedAt: now,
    grenades: Object.entries(data.grenades || {})
      .slice(0, 64)
      .map(([id, g]) => ({
        id,
        owner: grenadeOwner(g.owner),
        type: String(g.type || ""),
        position: position(g.position),
        velocity: position(g.velocity),
        detonated: g.detonated === true || g.exploded === true,
        lifetime: Number(g.lifetime ?? 0),
        effecttime: Number(g.effecttime ?? 0),
        lifetimeKnown:
          g.lifetime !== undefined &&
          Number.isFinite(Number(g.lifetime)) &&
          Number(g.lifetime) >= 0,
        effecttimeKnown:
          g.effecttime !== undefined &&
          Number.isFinite(Number(g.effecttime)) &&
          Number(g.effecttime) >= 0,
        flames: Object.values(g.flames || {})
          .slice(0, 24)
          .map(position)
          .filter(Boolean),
      })),
    bomb: data.bomb
      ? {
          state: data.bomb.state,
          position: position(data.bomb.position),
          countdown: Number(data.bomb.countdown ?? 0),
          player: bombPlayerId(data.bomb.player),
        }
      : null,
    history: Object.values(data.map?.round_wins || {})
      .map(String)
      .slice(-24),
  };
}
// 按模块校验传入的配置补丁；未提交的项目仍由原配置保留。
export function validateSettings(patch, { trusted, complete = false, onValidate } = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch))
    throw new Error("配置必须为对象");
  if (trusted?.has(patch) && Object.isFrozen(patch)) return patch;
  const clean = {};
  for (const key of Object.keys(defaults))
    if (Object.hasOwn(patch, key)) clean[key] = patch[key];
  const merged = complete ? { ...defaults, ...clean } : merge(defaults, clean);
  const normalize = (key, validate) => {
    if (!Object.hasOwn(clean, key)) return;
    if (trusted?.has(clean[key]) && Object.isFrozen(clean[key])) return;
    onValidate?.(key); clean[key] = validate(clean[key]);
  };
  if (typeof merged.broadcast?.pauseBrowserAudio !== "boolean" ||
      typeof merged.broadcast?.pauseSystemAudio !== "boolean")
    throw new Error("暂停音乐输出设置无效");
  if (merged.broadcast?.technicalPauseDefaultUI !== undefined && typeof merged.broadcast.technicalPauseDefaultUI !== 'boolean')
    throw new Error('技术暂停显示设置无效');
  normalize('canvas', validateCanvas);
  normalize('tournaments', validateTournaments);
  normalize('layoutLibrary', value => validateLayoutLibrary(value, configuration => validateSettings(configuration, { trusted, onValidate }), { trusted }));
  normalize('studio', validateStudio);
  normalize('logic', validateCanvasLogic);
  normalize('media', validateMediaSettings);
  if (
    !merged.matchRules ||
    ![1, 3, 5].includes(merged.matchRules.bestOf) ||
    typeof merged.matchRules.autoSides !== "boolean" ||
    !Number.isInteger(merged.matchRules.regulationHalf) ||
    merged.matchRules.regulationHalf < 1 ||
    merged.matchRules.regulationHalf > 30 ||
    !Number.isInteger(merged.matchRules.overtimeHalf) ||
    merged.matchRules.overtimeHalf < 1 ||
    merged.matchRules.overtimeHalf > 15
  )
    throw new Error("赛制或换边参数无效");
  const safeAsset = (value) => {
    if (typeof value !== "string" || value.length > 500) return false;
    try {
      const decoded = decodeURIComponent(value);
      return (
        /^\/(assets|uploads)\//.test(decoded) &&
        !/[\\?#\u0000-\u001f]/.test(decoded) &&
        !decoded.split("/").some((part) => part === "." || part === "..")
      );
    } catch {
      return false;
    }
  };
  if (
    !merged.sponsors ||
    typeof merged.sponsors.enabled !== "boolean" ||
    !Number.isFinite(merged.sponsors.interval) ||
    merged.sponsors.interval < 3 ||
    merged.sponsors.interval > 120 ||
    !Array.isArray(merged.sponsors.items) ||
    merged.sponsors.items.length > 24 ||
    merged.sponsors.items.some(
      (item) =>
        !item ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(item.id || "") ||
        typeof item.name !== "string" ||
        item.name.length > 80 ||
        (item.image !== "" && !safeAsset(item.image)),
    ) ||
    new Set(merged.sponsors.items.map((item) => item.id)).size !==
      merged.sponsors.items.length
  )
    throw new Error("赞助商图片或轮播参数无效");
  for (const t of Object.values(merged.teams)) {
    if (!t || !["CT", "T"].includes(t.side) || !/^#[\da-f]{6}$/i.test(t.color))
      throw new Error("队伍阵营或颜色无效");
    if (
      typeof t.name !== "string" ||
      t.name.length > 80 ||
      typeof t.short !== "string" ||
      t.short.length > 12
    )
      throw new Error("队名过长");
    if (
      typeof t.logo !== "string" ||
      (t.logo &&
        !t.logo.startsWith("/assets/") &&
        !t.logo.startsWith("/uploads/"))
    )
      throw new Error("队标必须使用本地素材或上传的图片");
  }
  if (merged.teams.A.side === merged.teams.B.side)
    throw new Error("两个队伍需要分属 CT 和 T");
  if (
    ![15, 30, 60].includes(merged.radar.fps) ||
    !["balanced", "low"].includes(merged.radar.quality)
  )
    throw new Error("雷达性能参数无效");
  if (
    merged.radar.size < 240 ||
    merged.radar.size > 460 ||
    merged.radar.opacity < 0 ||
    merged.radar.opacity > 1
  )
    throw new Error("雷达尺寸或透明度超出范围");
  if (
    ![
      [1920, 1080],
      [2560, 1440],
      [3840, 2160],
    ].some(([w, h]) => w === merged.output.width && h === merged.output.height)
  )
    throw new Error("请选择 1080p、1440p 或 4K");
  if (
    !Number.isFinite(merged.output.safeArea) ||
    merged.output.safeArea < 0 ||
    merged.output.safeArea > 80
  )
    throw new Error("安全边距无效");
  for (const key of Object.keys(defaults.visible))
    if (typeof merged.visible[key] !== "boolean")
      throw new Error("图层开关无效");
  if (typeof merged.radar.effects !== "boolean")
    throw new Error("特效开关无效");
  if (!merged.focus || ["showAvatar", "showAvatarBackground", "showPortrait", "hideDefaultAvatar", "hideRosterDefaultAvatars"].some((key) => typeof merged.focus[key] !== "boolean"))
    throw new Error("观战选手显示开关无效");
  for (const key of ['defaultAvatarCT', 'defaultAvatarT']) {
    const value = merged.focus[key];
    if (typeof value !== 'string' || value.length >= 2000 || (value && !/^\/(assets|uploads)\/[\w./% -]+$/.test(value)) || value.includes('..'))
      throw new Error('观战选手默认半身照必须使用本地素材或上传的图片');
  }
  if (
    typeof merged.event !== "string" ||
    merged.event.length > 100 ||
    typeof merged.stage !== "string" ||
    merged.stage.length > 100
  )
    throw new Error("赛事文字过长");
  if (
    !Array.isArray(merged.veto) ||
    merged.veto.length > 7 ||
    merged.veto.some(
      (v) =>
        !v ||
        typeof v.map !== "string" ||
        typeof v.picker !== "string" ||
        typeof v.score !== "string" ||
        (v.action !== undefined && !["pick", "ban"].includes(v.action)) ||
        (v.action === "ban" && !["A", "B"].includes(v.pickerKey)) ||
        (v.pickerKey !== undefined &&
          !["A", "B", "decider"].includes(v.pickerKey)) ||
        (v.resultKnown !== undefined && typeof v.resultKnown !== "boolean") ||
        !["complete", "live", "next"].includes(v.state),
    )
  )
    throw new Error("地图序列无效");
  if (typeof merged.mapScoreSync !== "boolean")
    throw new Error("地图比分自动同步开关无效");
  if (
    !merged.announcement ||
    typeof merged.announcement.title !== "string" ||
    merged.announcement.title.length > 120 ||
    typeof merged.announcement.subtitle !== "string" ||
    merged.announcement.subtitle.length > 160
  )
    throw new Error("播报文字无效");
  validateLibrary(merged.library);
  if (
    !merged.broadcast ||
    !["full", "reduced", "off"].includes(merged.broadcast.motion) ||
    !/^#[\da-f]{6}$/i.test(merged.broadcast.ctColor) ||
    !/^#[\da-f]{6}$/i.test(merged.broadcast.tColor) ||
    typeof merged.broadcast.title !== "string" ||
    merged.broadcast.title.length > 100 ||
    typeof merged.broadcast.subtitle !== "string" ||
    merged.broadcast.subtitle.length > 160
  )
    throw new Error("转播包装配置无效");
  for (const key of ["A", "B"]) {
    const coach = merged.broadcast.coaches?.[key];
    if (coach?.steamId !== undefined && coach.steamId !== '' && !isSteamId(coach.steamId))
      throw new Error('暂停教练需要选择有效的选手池 SteamID');
    if (
      !coach ||
      typeof coach.name !== "string" ||
      coach.name.length > 60 ||
      typeof coach.avatar !== "string" ||
      (coach.avatar && !/^\/(assets|uploads)\//.test(coach.avatar))
    )
      throw new Error("教练姓名或本地头像路径无效");
    const team = merged.teams[key];
    if (!Number.isInteger(team.series) || team.series < 0 || team.series > 3)
      throw new Error("系列赛胜场应为 0 到 3 的整数");
  }
  if (
    typeof merged.broadcast.brandText !== "string" ||
    merged.broadcast.brandText.length > 80 ||
    typeof merged.broadcast.location !== "string" ||
    merged.broadcast.location.length > 80 ||
    typeof merged.broadcast.sponsorLogo !== "string" ||
    (merged.broadcast.sponsorLogo &&
      !/^\/(assets|uploads)\//.test(merged.broadcast.sponsorLogo))
  )
    throw new Error("品牌文字或赞助图片无效");
  if(typeof merged.broadcast.showGG !== 'boolean') throw new Error('GG 开关无效');
  if (['winStreakFlames','clutch1vN','duel1v1'].some(key => typeof merged.broadcast[key] !== 'boolean') ||
      !Number.isInteger(merged.broadcast.winStreakThreshold) || merged.broadcast.winStreakThreshold < 2 || merged.broadcast.winStreakThreshold > 30)
    throw new Error('连胜与残局布局设置无效，连胜场数应为 2–30 的整数');
  validateProgramScenes(merged.broadcast, safeAsset);
  validateCanvasLogicReferences({...merged,canvas:clean.canvas||merged.canvas,logic:clean.logic||merged.logic});
  return clean;
}
