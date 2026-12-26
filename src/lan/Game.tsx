import { SliderControl } from '../design/SliderControl';
import { LazyMotion, domAnimation } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Crosshair, List, Settings2, Trophy } from "lucide-react";
import { Radar, type RadarFeed } from "../components/Radar";
import type { StandaloneRadarOptions } from "../radar/engine";
import type { Side } from "../types";
import { message, request, useChannel } from "./api";
import "./game.css";

type GameEvent = {
  id: string | number;
  at: number | string;
  round: number | null;
  kind: string;
  text: string;
  detail?: string;
  kill?: {
    attacker: KillPlayer;
    victim: KillPlayer;
    assist: KillPlayer | null;
    weapon: string;
    flags: string[];
  };
};

type KillPlayer = { name: string; side: Side | null };

const killIcons = {
  headshot: { file: "headshot", label: "爆头" },
  wallbang: { file: "wallbang", label: "穿墙" },
  noScope: { file: "noscope_kill", label: "不开镜" },
  throughSmoke: { file: "smoke_kill", label: "穿烟" },
  attackerBlind: { file: "flashed_kill", label: "致盲击杀" },
  airborne: { file: "", label: "空中击杀" },
};
const killAssets = "/api/lan/game-assets/kill/";

type GameState = {
  connected: boolean;
  mode: "live" | "demo";
  map: string;
  round: number | null;
  teams: Record<Side, { name: string; score: number }>;
  match: RadarFeed["match"] | null;
  settings: RadarFeed["settings"];
  events: GameEvent[];
  radarOptions?: StandaloneRadarOptions | null;
};

const storageKey = "fluent.lan.radar";
const radarDefaults: StandaloneRadarOptions = {
  playerSize: 22,
  iconSize: 20,
  highlightHeldUtility: true,
  showTrajectories: false,
};
const sizes = [
  { field: "playerSize", label: "选手标记大小", min: 12, max: 42 },
  { field: "iconSize", label: "图标大小", min: 10, max: 40 },
] as const;
const eventTime = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

// 兼容浏览器里保存的旧雷达设置。桌面快照提供设置后，以桌面为准。
function readOptions(): StandaloneRadarOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    const size = ({ field, min, max }: typeof sizes[number]) =>
      Number.isFinite(saved?.[field])
        ? Math.min(max, Math.max(min, Math.round(saved[field])))
        : radarDefaults[field];
    return {
      playerSize: size(sizes[0]),
      iconSize: size(sizes[1]),
      highlightHeldUtility: saved?.highlightHeldUtility !== false,
      showTrajectories: saved?.showTrajectories === true,
    };
  } catch {
    return radarDefaults;
  }
}

function RadarControls({ options, onChange }: {
  options: StandaloneRadarOptions;
  onChange: (options: StandaloneRadarOptions) => void;
}) {
  return <details className="game-radar-settings">
    <summary><Settings2 size={17} />雷达设置</summary>
    <div className="game-radar-options">
      {sizes.map(({ field, label, min, max }) => <label className="game-radar-range" key={field}>
        <span>{label}</span>
        <span aria-hidden="true">{options[field]} px</span>
        <LazyMotion features={domAnimation}><SliderControl type="range" min={min} max={max} value={options[field]} aria-label={label}
          onChange={event => onChange({ ...options, [field]: event.currentTarget.valueAsNumber })} /></LazyMotion>
      </label>)}
      <label className="game-radar-toggle">
        <input type="checkbox" checked={options.highlightHeldUtility}
          onChange={event => onChange({ ...options, highlightHeldUtility: event.currentTarget.checked })} />
        高亮手持道具
      </label>
      <label className="game-radar-toggle">
        <input type="checkbox" checked={options.showTrajectories}
          onChange={event => onChange({ ...options, showTrajectories: event.currentTarget.checked })} />
        显示投掷物轨迹
      </label>
    </div>
  </details>;
}

function ScoreTeam({ side, team }: { side: Side; team: GameState["teams"][Side] }) {
  return <div className="game-team" data-side={side}>
    <span className="game-team-side">{side}</span>
    <strong className="game-team-score">{team.score}</strong>
    <span className="game-team-name">{team.name || (side === "CT" ? "反恐精英" : "恐怖分子")}</span>
  </div>;
}

function KillName({ player }: { player: KillPlayer }) {
  return <span className="game-kill-name" data-side={player.side ?? undefined} title={player.name}>{player.name}</span>;
}

function KillBadge({ kill }: { kill: NonNullable<GameEvent["kill"]> }) {
  const weapon = kill.weapon.replace(/^weapon_/, "");
  const statuses = Object.entries(killIcons).filter(([flag]) => kill.flags.includes(flag));
  const [missingIcon, setMissingIcon] = useState(false);
  return <div className="game-kill-badge" data-dense-icons={statuses.length >= 4 || undefined}>
    <div className="game-kill-attackers">
      <KillName player={kill.attacker} />
      {kill.assist && <>
        <span className="game-kill-plus">+</span>
        <span className="game-kill-assist">
          {kill.flags.includes("flashAssist") && (
            <span className="game-kill-flag" title="闪光助攻">
              <img src={`${killAssets}flash_assist.png`} alt="闪光助攻" />
            </span>
          )}
          <KillName player={kill.assist} />
        </span>
      </>}
    </div>
    <div className="game-kill-icons">
      {missingIcon
        ? <span className="game-kill-weapon-text">{weapon.toUpperCase()}</span>
        : <img className="game-kill-weapon" src={`${killAssets}${weapon}.svg`} alt={weapon.toUpperCase()} onError={() => setMissingIcon(true)} />}
      {statuses.map(([flag, { file, label }]) =>
        <span className="game-kill-flag" key={flag} title={label}>
          {file ? <img src={`${killAssets}${file}.png`} alt={label} /> : <ArrowUp size={15} role="img" aria-label={label} />}
        </span>)}
    </div>
    <KillName player={kill.victim} />
  </div>;
}

function Timestamp({ at }: { at: GameEvent["at"] }) {
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? <time dateTime={date.toISOString()}>{eventTime.format(date)}</time> : null;
}

// 每回合只取最新的开始和结束事件放在标题区，无回合编号的事件归入「其他比赛事件」。
function groupRounds(events: GameEvent[]) {
  const rounds = new Map<number, { round: number; start?: GameEvent; end?: GameEvent; activity: GameEvent[] }>();
  const latestFirst = events.slice().sort((a, b) => Number(new Date(b.at)) - Number(new Date(a.at)));
  for (const event of latestFirst) {
    const round = event.round || 0;
    let group = rounds.get(round);
    if (!group) {
      group = { round, activity: [] };
      rounds.set(round, group);
    }
    if (event.kind === "round-start") group.start ??= event;
    else if (event.kind === "round-end") group.end ??= event;
    else group.activity.push(event);
  }
  return Array.from(rounds.values()).sort((a, b) => b.round - a.round);
}

function Events({ events }: { events: GameEvent[] }) {
  const rounds = useMemo(() => groupRounds(events), [events]);
  return <section className="console-card" aria-labelledby="game-events-heading">
    <header className="card-title"><div><List size={18} /><h2 id="game-events-heading">比赛事件</h2></div></header>
    {rounds.length ? <ol className="game-rounds">
      {rounds.map(({ round, start, end, activity }) => <li className="game-round-group" key={round}>
        <header className="game-round-header">
          <h3>{round ? `第 ${round} 回合` : "其他比赛事件"}</h3>
          {(start || end) && <div className="game-round-times">
            {start && <span>开始 <Timestamp at={start.at} /></span>}
            {end && <span>结束 <Timestamp at={end.at} /></span>}
          </div>}
        </header>
        {activity.length > 0 && <ol className="game-events">
          {activity.map(({ id, at, kind, text, detail, kill }) => <li key={id}>
            <div className="game-event-meta"><Timestamp at={at} /></div>
            {kill ? <KillBadge kill={kill} /> : kind === "kill"
              ? <div className="game-kill-badge game-kill-inferred"><span>{text}</span>{detail && <small>{detail}</small>}</div>
              : <><p>{text}</p>{detail && <small>{detail}</small>}</>}
          </li>)}
        </ol>}
      </li>)}
    </ol> : <p className="card-detail">暂无比赛事件。</p>}
  </section>;
}

export function Game({ onUnpaired }: { onUnpaired: () => void }) {
  const { state, fault } = useChannel<GameState>("game", true, 250, onUnpaired);
  const [options, setOptions] = useState(readOptions);
  const [radarError, setRadarError] = useState("");
  const saving = useRef(false);
  const queued = useRef<StandaloneRadarOptions | null>(null);
  useEffect(() => {
    if (state && !saving.current) setOptions(state.radarOptions || readOptions());
  }, [state?.radarOptions]);

  // 拖动滑块时先更新预览，串行写入桌面。请求期间只保留最新一份待写设置。
  async function changeRadar(next: StandaloneRadarOptions) {
    setOptions(next);
    queued.current = next;
    if (saving.current) return;
    saving.current = true;
    setRadarError("");
    try {
      while (queued.current) {
        const pending = queued.current;
        queued.current = null;
        await request("radar", pending);
      }
      try { localStorage.removeItem(storageKey); } catch { /* Optional legacy storage. */ }
    } catch (issue) {
      queued.current = null;
      setRadarError(message(issue));
    } finally { saving.current = false; }
  }

  if (!state) return <p className={fault ? "feedback error" : "feedback"} role="status">{fault || "正在读取比赛状态…"}</p>;
  const { connected, mode, map, round, teams, match, settings, events } = state;
  const hasMap = map && map !== "unknown";
  return <div className="panel-stack game-panel">
    {fault && <p className="feedback error" role="status">比赛数据更新中断 · {fault}</p>}
    <section className="console-card" aria-labelledby="game-heading">
      <header className="card-title">
        <div><Trophy size={18} /><h2 id="game-heading">{connected && hasMap ? map : "比赛状态"}</h2></div>
        <span className={connected && !fault ? "pill active" : "pill"}>
          {fault ? "正在重连" : connected ? mode === "demo" ? "演示" : "直播" : "等待比赛"}
        </span>
      </header>
      {connected ? <div className="game-scoreboard">
        <ScoreTeam side="CT" team={teams.CT} />
        <span className="game-round">{round !== null && round > 0 ? `第 ${round} 回合` : "等待开局"}</span>
        <ScoreTeam side="T" team={teams.T} />
      </div> : <p className="card-detail" role="status">等待桌面 Studio 收到 CS2 比赛数据。</p>}
    </section>
    {connected && <section className="console-card" aria-labelledby="game-map-heading">
      <header className="card-title"><div><Crosshair size={18} /><h2 id="game-map-heading">战术地图</h2></div></header>
      {match?.map && match.map !== "unknown"
        ? <>
          <div className="game-map"><Radar key={mode} standalone={options} feed={{ match, settings }} /></div>
          <RadarControls options={options} onChange={next => void changeRadar(next)} />
          {radarError && <p className="feedback error" role="alert">{radarError}</p>}
        </>
        : <p className="card-detail">等待地图数据。</p>}
    </section>}
    <Events events={events} />
  </div>;
}
