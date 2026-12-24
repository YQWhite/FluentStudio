import { useId, type CSSProperties } from "react";
import { Bomb, Clock3, Crosshair, Flag, ShieldCheck, Timer } from "lucide-react";
import { isVetoBan, normalizeMapName, parseMapScore, resolveVetoRows } from "../../shared/map-series.mjs";
import { resolveTeams } from "../../shared/match-rules.mjs";
import type { Match, Settings, Team } from "../types";
import { MapVetoBackdrop } from "./MapVetoBackdrop";
import "../styles/match-results-scene.css";
import { useFinishedMaps } from '../state/store';
import { resolveFinishedMap } from '../../shared/finished-map-cache.mjs';

type Slot = keyof Settings["teams"];
type ResultsPayload = NonNullable<Match["results"]>;
type ResultPlayer = ResultsPayload["players"][number];
type RoundResult = ResultsPayload["rounds"][number];
type Score = [number, number];

const slots = ["A", "B"] as const;
const brand = "/assets/marks/fluent-tight.svg";
const missing = "—";
const posters: Record<string, string> = {
  ancient: "ancient-1", anubis: "anubis-2", cache: "cache-1", dust2: "dust2-1",
  inferno: "inferno-3", mirage: "mirage-1", nuke: "nuke-2", train: "train-1",
};
const mapKey = (name: string) => normalizeMapName(name).replace(/[\s_-]+/g, "").replace(/^dustii$/, "dust2");
const mapName = (name: string) => mapKey(name) === "dust2" ? "Dust II" : normalizeMapName(name).replace(/[_-]+/g, " ");
const teamName = (team: Team, slot: Slot) => team.name.trim() || team.short.trim() || `战队 ${slot}`;
const teamShort = (team: Team, slot: Slot) => team.short.trim() || teamName(team, slot);
const validNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const validRound = (value: number) => Number.isInteger(value) && value > 0;
const pad = (value: number) => String(value).padStart(2, "0");
const formatMapScore = (score: number | undefined) => score === undefined ? missing : pad(score);

function duration(ms: number | null | undefined) {
  if (!validNumber(ms)) return missing;
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}:${pad(minutes % 60)}:${pad(seconds % 60)}` : `${pad(minutes)}:${pad(seconds % 60)}`;
}

// 终局帧优先采用换算到 A/B 队位的比分，其次使用 BP 中已确认的结果。有效的实时比分要求已知地图且已离开等待或热身阶段。
function matchSummary(settings: Settings, match: Match, hasResults: boolean) {
  const rows: Settings["veto"] = (settings.veto.length ? resolveVetoRows(settings, match) : match.mapSeries) ?? [];
  const maps = rows.filter((row) => row.map && !isVetoBan(row));
  const waiting = match.phase === "waiting" || match.mapPhase === "waiting";
  const warmup = match.phase === "warmup" || match.mapPhase === "warmup";
  const key = mapKey(match.map);
  const knownMap = Boolean(key && key !== "unknown" && (!waiting || hasResults));
  const mapIndex = knownMap ? maps.findIndex((row) => mapKey(row.map) === key) : -1;
  const current = maps[mapIndex];
  const explicitFinal = match.phase === "gameover" || match.mapPhase === "gameover";
  const completed = (row: Settings["veto"][number] | undefined): Score | null => {
    const result = row?.state === "complete" && row.resultKnown !== false ? parseMapScore(row.score) : null;
    return result ? [result[0], result[1]] : null;
  };
  const recordedScore = completed(current);
  const isFinal = Boolean(knownMap && (explicitFinal || (recordedScore && !warmup)));
  const sides: Settings["teams"] = resolveTeams(settings, match);
  const scores = [match.score?.[sides.A.side], match.score?.[sides.B.side]];
  const frameScore: Score | null = knownMap && !waiting && !warmup && scores.every(validNumber)
    ? [scores[0], scores[1]] : null;
  const score = explicitFinal ? frameScore ?? recordedScore : isFinal ? recordedScore : frameScore;

  // Veto scores are stored in A/B order, including maps picked by team B.
  const series: Score = [0, 0];
  let completedCount = 0;
  maps.forEach((row, index) => {
    const result = index === mapIndex && explicitFinal && score ? score : completed(row);
    if (!result || result[0] === result[1]) return;
    series[result[0] > result[1] ? 0 : 1]++;
    completedCount++;
  });
  const winner: Slot | null = isFinal && score && score[0] !== score[1] ? score[0] > score[1] ? "A" : "B" : null;
  return {
    map: knownMap ? mapName(match.map) : "地图待定",
    poster: knownMap && Object.hasOwn(posters, key) ? `/assets/maps/${posters[key]}.jpg` : null,
    score, isFinal, winner,
    series: completedCount ? series : [settings.teams.A.series, settings.teams.B.series],
    seriesSource: completedCount ? "已完成地图" : "控制台设置",
  };
}

function TeamIdentity({ team, slot, won }: { team: Team; slot: Slot; won: boolean }) {
  return (
    <div className="mr-identity" data-team={slot} data-winner={won}>
      <div className="mr-team-badge">
        <img key={team.logo} className="mr-team-logo" src={team.logo || brand} alt="" onError={(event) => {
          if (event.currentTarget.getAttribute("src") !== brand) event.currentTarget.src = brand;
        }} />
      </div>
      <div className="mr-team-copy">
        <span className="mr-team-kicker">{won && <Flag aria-hidden="true" />}<span>{won ? "地图胜方" : `战队 ${slot}`}</span></span>
        <strong className="mr-team-name" title={teamName(team, slot)}>{teamName(team, slot)}</strong>
      </div>
    </div>
  );
}

function PanelTitle({ index, title, english }: { index: string; title: string; english: string }) {
  return <h2 className="mr-panel-title"><span className="mr-panel-index">{index}</span><span className="mr-panel-label">{title}</span><small>{english}</small></h2>;
}

function PlayerTable({ team, slot, players }: { team: Team; slot: Slot; players: ResultPlayer[] }) {
  const ordered = [...players].sort((a, b) =>
    (validNumber(b.rating) ? b.rating : -1) - (validNumber(a.rating) ? a.rating : -1) || b.kills - a.kills,
  );
  return (
    <div className="mr-roster" data-team={slot}>
      <div className="mr-roster-head">
        <strong title={teamName(team, slot)}><i className="mr-swatch" /><span>{teamName(team, slot)}</span></strong>
        <span>{players.length ? `${players.length} 人` : "暂无统计"}</span>
      </div>
      <table className="mr-player-table" aria-label={`${teamName(team, slot)}选手数据`}>
        <thead><tr>{[["name", "选手"], ["kills", "K", "击杀"], ["deaths", "D", "死亡"], ["assists", "A", "助攻"], ["rating", "RATING"]].map(([field, label, title]) => (
          <th key={field} scope="col" title={title}><span data-field={field}>{label}</span></th>
        ))}</tr></thead>
        <tbody>
          {Array.from({ length: Math.max(5, ordered.length) }, (_, index) => {
            const player = ordered[index];
            const rating = validNumber(player?.rating) ? player.rating.toFixed(2) : missing;
            const tone = rating === missing ? undefined : Number(rating) > 1 ? "above" : Number(rating) < 1 ? "below" : "even";
            return (
              <tr className={player ? "mr-player-row" : "mr-player-placeholder"} key={index} data-slot={index + 1} aria-hidden={player ? undefined : true}>
                <th scope="row" title={player?.name}><span className="mr-player-name">{player ? player.name.trim() || "未知选手" : missing}</span></th>
                <td><span className="mr-player-kills">{validNumber(player?.kills) ? player.kills : missing}</span></td>
                <td><span className="mr-player-deaths">{validNumber(player?.deaths) ? player.deaths : missing}</span></td>
                <td><span className="mr-player-assists">{validNumber(player?.assists) ? player.assists : missing}</span></td>
                <td><span className="mr-rating" data-tone={tone}>{rating}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TeamLegend({ teams }: { teams: Settings["teams"] }) {
  return (
    <div className="mr-legend">
      {slots.map((slot) => <span key={slot} data-team={slot} title={teamName(teams[slot], slot)}><i className="mr-swatch" /><b>{teamShort(teams[slot], slot)}</b></span>)}
    </div>
  );
}

function smoothEconomyPath(points: { x: number; y: number }[]) {
  const slopes = points.slice(1).map((point, i) => (point.y - points[i].y) / (point.x - points[i].x));
  // Monotone tangents keep each curve segment within its two sampled values.
  const tangents = points.map((_, i) => {
    if (i === 0) return slopes[0];
    if (i === points.length - 1) return slopes[i - 1];
    const before = slopes[i - 1], after = slopes[i];
    return before * after > 0 ? 2 / (1 / before + 1 / after) : 0;
  });
  const segments = points.slice(1).map((point, i) => {
    const previous = points[i];
    const dx = (point.x - previous.x) / 3;
    return `C ${previous.x + dx},${previous.y + dx * tangents[i]} ${point.x - dx},${point.y - dx * tangents[i + 1]} ${point.x},${point.y}`;
  });
  return [`M ${points[0].x},${points[0].y}`, ...segments].join(' ');
}

// 每回合保留最后一条记录，每队只在连续且有有效采样的回合间连线。
function EconomyChart({ economy, roundCount, teams, smooth }: { economy: ResultsPayload["economy"]; roundCount: number; teams: Settings["teams"]; smooth: boolean }) {
  const id = useId();
  const records = [...new Map(economy.filter(({ round }) => validRound(round)).map((row) => [row.round, row])).values()]
    .sort((a, b) => a.round - b.round);
  const values = records.flatMap((row) => slots.map((slot) => row[slot]).filter(validNumber));
  const chartRounds = Math.max(1, roundCount || 24);
  const max = Math.max(1, ...values);
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1000, max / 3)));
  const step = values.length ? ([1, 2, 5, 10].find((factor) => factor * magnitude * 3 >= max) ?? 10) * magnitude : 10000;
  const top = 14, bottom = 194, start = 65, end = 730;
  const x = (round: number) => chartRounds === 1 ? (start + end) / 2 : start + (round - 1) / (chartRounds - 1) * (end - start);
  const y = (value: number) => bottom - value / (step * 3) * (bottom - top);
  const tickEvery = Math.ceil(chartRounds / 24) * 4;
  const tickRounds = [1];
  for (let r = tickEvery; r <= chartRounds - 2; r += tickEvery) tickRounds.push(r);
  if (chartRounds > 1) tickRounds.push(chartRounds);
  return (
    <section className="mr-panel mr-economy" aria-label="战队经济走势">
      <div className="mr-panel-head"><PanelTitle index="02" title="经济走势" english="TEAM ECONOMY" /><TeamLegend teams={teams} /></div>
      <div className="mr-chart" data-empty={!values.length}>
        <svg viewBox="0 0 748 224" role={values.length ? "img" : undefined} aria-hidden={values.length ? undefined : true} aria-label="按回合显示两支战队的经济金额，缺失采样处断线" className="mr-chart-svg">
          <defs>
            {slots.map((slot) => <linearGradient key={slot} id={`${id}-${slot}`} data-team={slot} x1="0" x2="0" y1={top} y2={bottom} gradientUnits="userSpaceOnUse"><stop stopColor="var(--mr-team)" stopOpacity=".23" /><stop offset="1" stopColor="var(--mr-team)" stopOpacity=".015" /></linearGradient>)}
          </defs>
          {[3, 2, 1, 0].map((multiple) => {
            const value = multiple * step;
            return <g key={multiple}><line className="mr-chart-grid" x1={start} y1={y(value)} x2={end} y2={y(value)} /><text x={start - 12} y={y(value) + 4} textAnchor="end">{value ? `$${value / 1000}k` : "$0"}</text></g>;
          })}
          {tickRounds.map((round) => <g key={round}><line className="mr-chart-tick" x1={x(round)} y1={bottom} x2={x(round)} y2={bottom + 5} /><text x={x(round)} y={bottom + 22} textAnchor="middle">{pad(round)}</text></g>)}
          {slots.map((slot) => {
            const runs: { round: number; value: number }[][] = [];
            for (const row of records) {
              const value = row[slot];
              if (!validNumber(value)) continue;
              const run = runs.at(-1);
              const point = { round: row.round, value };
              if (run?.at(-1)?.round === row.round - 1) run.push(point);
              else runs.push([point]);
            }
            return (
              <g className="mr-chart-series" key={slot} data-team={slot}>
                {runs.map((run) => {
                  const points = run.map(({ round, value }) => ({ x: x(round), y: y(value) }));
                  const line = run.length < 2 ? '' : smooth ? smoothEconomyPath(points) : `M ${points.map(point => `${point.x},${point.y}`).join(' L ')}`;
                  const first = run[0], last = run[run.length - 1];
                  return <g key={first.round}>
                    {line && <><path d={`${line} L ${x(last.round)},${bottom} ${x(first.round)},${bottom} Z`} fill={`url(#${id}-${slot})`} /><path className="mr-chart-line" d={line} /></>}
                    <circle className="mr-chart-point" cx={x(last.round)} cy={y(last.value)} r={run.length === 1 ? 3.6 : 3.1} />
                  </g>;
                })}
              </g>
            );
          })}
        </svg>
        {!values.length && <div className="mr-chart-empty"><strong>暂无经济数据</strong><span>收到逐回合经济后将在此绘制</span></div>}
      </div>
      <div className="mr-panel-note"><span>{values.length ? "缺失采样处断线" : "等待数据"}</span><span>逐回合装备总值</span></div>
    </section>
  );
}

const roundReasons = [
  { pattern: /defus/i, label: "拆除炸弹", Icon: ShieldCheck },
  { pattern: /bomb|explod/i, label: "炸弹引爆", Icon: Bomb },
  { pattern: /elimin|kill/i, label: "淘汰对手", Icon: Crosshair },
  { pattern: /time/i, label: "时间耗尽", Icon: Timer },
];

function RoundHistory({ rounds, count, half, overtime, teams }: { rounds: RoundResult[]; count: number; half: number; overtime: number; teams: Settings["teams"] }) {
  const byRound = new Map(rounds.filter(({ round }) => validRound(round)).map((row) => [row.round, row]));
  const logged = Array.from(byRound.values()).filter((row) => row.winner === "A" || row.winner === "B").length;
  const visible = Math.min(count || half * 2, 42);
  const first = count ? count - visible + 1 : 1;
  const groups = new Map<string, number[]>();
  for (let round = first; round < first + visible; round++) {
    const label = round <= half ? "上半场" : round <= half * 2 ? "下半场" : `加时 ${pad(Math.ceil((round - half * 2) / (overtime * 2)))}`;
    const group = groups.get(label) ?? [];
    group.push(round);
    groups.set(label, group);
  }
  return (
    <section className="mr-panel mr-history" data-dense={visible > 32} aria-label="回合历史">
      <div className="mr-panel-head">
        <PanelTitle index="03" title="回合历史" english="ROUND HISTORY" />
        <div className="mr-history-meta"><span>{count > visible ? `最近 ${visible} 回合 · ` : ""}{logged ? `已记录 ${logged} / ${count} 回合` : "暂无胜负记录"}</span><TeamLegend teams={teams} /></div>
      </div>
      <div className="mr-round-groups">
        {Array.from(groups, ([label, numbers], index) => (
          <div className="mr-round-group" key={label} data-segment={index + 1} style={{ "--mr-rounds": numbers.length } as CSSProperties}>
            <h3>{label}</h3>
            <ol start={numbers[0]}>
              {numbers.map((round) => {
                const result = byRound.get(round);
                const winner = result?.winner;
                const side = result?.side;
                const reason = roundReasons.find(({ pattern }) => pattern.test(result?.reason ?? ""));
                const Icon = reason?.Icon;
                const detail = winner ? `${teamName(teams[winner], winner)} 胜${side ? ` · ${side}` : ""}${reason ? ` · ${reason.label}` : ""}` : "暂无结果";
                return (
                  <li className="mr-round" key={round} data-round={round} data-slot={round - first + 1} data-team={winner || undefined} title={`第 ${round} 回合 · ${detail}`}>
                    <span className="mr-round-number" aria-hidden="true">{pad(round)}</span>
                    <span className="mr-round-result" aria-hidden="true">
                      {winner && (Icon ? <Icon /> : <i />)}{(!winner || side) && <b>{winner ? side : missing}</b>}
                    </span>
                    <span className="mr-sr-only">第 {round} 回合 · {detail}</span>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}

// 有完赛快照时一起恢复该地图的数据和当时的展示配置，避免下一张地图的设置进入上一场战报。
export function MatchResultsScene({ settings: currentSettings, match: currentMatch }: { settings: Settings; match: Match }) {
  const reports = useFinishedMaps();
  const report = resolveFinishedMap(currentMatch, reports) as Match['finishedMap'];
  const match = report ? { ...currentMatch, ...report, mapSeries: report.mapSeries } : currentMatch;
  const settings = report ? { ...currentSettings, ...report.presentation } : currentSettings;
  const { teams, matchRules } = settings;
  const { durationMs, rounds = [], economy = [], players = [] } = match.results ?? {};
  const hasResults = validNumber(durationMs) || !!(rounds.length || economy.length || players.length);
  const summary = matchSummary(settings, match, hasResults);
  const roundCount = Math.max(0, ...(summary.score ? [summary.score[0] + summary.score[1]] : []),
    ...rounds.map((row) => row.round).filter(validRound), ...economy.map((row) => row.round).filter(validRound));
  const economyRounds = new Set(economy.filter((row) => validRound(row.round) && slots.every((slot) => validNumber(row[slot]))).map((row) => row.round));
  const partial = !summary.isFinal || !summary.score || !validNumber(durationMs) || slots.some((slot) =>
    players.filter((player) => player.team === slot && validNumber(player.rating)).length < 5,
  ) || !roundCount || economyRounds.size < roundCount ||
    new Set(rounds.filter((row) => row.winner && validRound(row.round)).map((row) => row.round)).size < roundCount;
  const state = !hasResults && !summary.score ? "waiting" : partial ? "partial" : "ready";
  const status = { waiting: "等待对局数据", partial: "数据未齐", ready: "赛后数据" }[state];
  return (
    <section className="mr-scene" data-state={state} aria-label="CS2 赛后战报">
      <div className="mr-frame">
        <MapVetoBackdrop />
        <div className="mr-layout">
          <header className="mr-masthead">
            <div className="mr-brand"><img src={brand} alt="" /><span>FLUENT / STUDIO</span></div>
            <div className="mr-event"><strong title={settings.event}>{settings.event.trim() || "COUNTER-STRIKE 2"}</strong><span title={settings.stage}>{settings.stage}</span></div>
            <div className="mr-edition">CS2 / MATCH DESK</div>
          </header>
          <div className="mr-titlebar">
            <div className="mr-title"><span aria-hidden="true" /><h1>赛后战报</h1><p>{"POST-MATCH\nREPORT"}</p></div>
            <div className="mr-title-meta">
              <span className="mr-state" data-ready={!partial}><i /><span>{status}</span></span>
              <div className="mr-duration"><Clock3 aria-hidden="true" /><div><span>地图用时</span><strong>{duration(durationMs)}</strong></div></div>
            </div>
          </div>
          <section className="mr-hero" aria-label="地图比分与系列赛总比分">
            <div className="mr-poster" style={summary.poster ? { "--mr-poster": `url("${summary.poster}")` } as CSSProperties : undefined} aria-hidden="true" />
            <TeamIdentity team={teams.A} slot="A" won={summary.winner === "A"} />
            <div className="mr-scoreboard">
              <div className="mr-map"><strong title={summary.map}>{summary.map}</strong></div>
              <div className="mr-map-score" aria-label={summary.score ? `${summary.isFinal ? "地图终场" : "地图当前"}比分 ${summary.score.join(" 比 ")}` : "地图比分待定"}>
                <strong className="mr-score-value" data-team="A" data-winner={summary.winner === "A"}>{formatMapScore(summary.score?.[0])}</strong>
                <span className="mr-score-divider" aria-hidden="true">:</span>
                <strong className="mr-score-value" data-team="B" data-winner={summary.winner === "B"}>{formatMapScore(summary.score?.[1])}</strong>
              </div>
              <div className="mr-series" role="group" aria-label={`系列赛总比分 ${summary.series.join(" 比 ")}`} title={`来源：${summary.seriesSource}`}>
                <b data-team="A">{summary.series[0]}</b><i aria-hidden="true">:</i><b data-team="B">{summary.series[1]}</b>
              </div>
            </div>
            <TeamIdentity team={teams.B} slot="B" won={summary.winner === "B"} />
          </section>
          <div className="mr-analysis">
            <section className="mr-panel mr-players" aria-label="选手表现">
              <div className="mr-panel-head"><PanelTitle index="01" title="选手表现" english="PLAYER STATS" /></div>
              <div className="mr-rosters">{slots.map((slot) => <PlayerTable key={slot} team={teams[slot]} slot={slot} players={players.filter((player) => player.team === slot)} />)}</div>
              <div className="mr-panel-note"><span>K 击杀 / D 死亡 / A 助攻</span><span>Fluent Rating</span></div>
            </section>
            <EconomyChart economy={economy} roundCount={roundCount} teams={teams} smooth={settings.broadcast.economyCurve} />
          </div>
          <RoundHistory rounds={rounds} count={roundCount} half={matchRules.regulationHalf || 12} overtime={matchRules.overtimeHalf || 3} teams={teams} />
          <footer className="mr-footer"><span><i /><span>FLUENT OBSERVER</span></span><span>赛后数据台 / COUNTER-STRIKE 2</span></footer>
        </div>
      </div>
    </section>
  );
}
