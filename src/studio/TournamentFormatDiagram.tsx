import { useEffect, useRef, useState } from "react";
import type {
  Tournament,
  TournamentMatch,
  TournamentStage,
} from "../../shared/tournaments.mjs";
import { tournamentStandings } from "../../shared/tournaments.mjs";

type Point = { x: number; y: number };
const CARD_W = 260,
  CARD_H = 178;
const formats: Record<string, string> = {
  manual: "手动赛制",
  "single-elimination": "单淘汰赛制图",
  "double-elimination": "双淘汰赛制图",
  "round-robin": "小组循环赛制图",
  swiss: "瑞士轮赛制图",
};
function FlowGuide({ format, stageId }: { format: string; stageId: string }) {
  const arrow = "guide-arrow-" + stageId;
  const box = (x: number, y: number, label: string) => (
    <g key={label} transform={`translate(${x} ${y})`}>
      <rect width="142" height="42" rx="6" />
      <text x="71" y="26" textAnchor="middle">
        {label}
      </text>
    </g>
  );
  const edge = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    loser = false,
  ) => (
    <path
      key={`${x1}-${y1}-${x2}-${y2}`}
      className={loser ? "is-loser" : ""}
      d={`M${x1} ${y1} C${(x1 + x2) / 2} ${y1},${(x1 + x2) / 2} ${y2},${x2} ${y2}`}
      markerEnd={`url(#${arrow})`}
    />
  );
  return (
    <svg
      className="tournament-flow-guide"
      viewBox="0 0 920 210"
      role="img"
      aria-label={formats[format] || formats.manual}
    >
      <defs>
        <marker
          id={arrow}
          markerWidth="8"
          markerHeight="8"
          refX="7"
          refY="4"
          orient="auto"
        >
          <path d="M0 0 L8 4 L0 8" />
        </marker>
      </defs>
      {format === "single-elimination" ? (
        <>
          {edge(172, 51, 300, 100)}
          {edge(172, 151, 300, 100)}
          {edge(442, 100, 600, 100)}
          {box(30, 30, "首轮对阵一")}
          {box(30, 130, "首轮对阵二")}
          {box(300, 79, "胜方晋级")}
          {box(600, 79, "决赛 / 冠军")}
        </>
      ) : format === "double-elimination" ? (
        <>
          {edge(172, 41, 300, 41)}
          {edge(442, 41, 735, 100)}
          {edge(172, 41, 300, 165, true)}
          {edge(442, 165, 540, 165)}
          {edge(442, 41, 540, 165, true)}
          {edge(682, 165, 735, 100)}
          {box(30, 20, "胜者组首轮")}
          {box(300, 20, "胜者组决赛")}
          {box(300, 144, "败者组晋级")}
          {box(540, 144, "败者组决赛")}
          {box(735, 79, "总决赛")}
        </>
      ) : format === "round-robin" ? (
        <>
          {edge(202, 51, 350, 51)}
          {edge(492, 51, 650, 100)}
          {edge(202, 151, 350, 151)}
          {edge(492, 151, 650, 100)}
          {box(60, 30, "组内两两交手")}
          {box(60, 130, "分轮次安排比赛")}
          {box(350, 30, "胜 / 平 / 负积分")}
          {box(350, 130, "地图净胜与同分规则")}
          {box(650, 79, "小组排名 / 晋级")}
        </>
      ) : format === "swiss" ? (
        <>
          {edge(172, 100, 290, 41)}
          {edge(172, 100, 290, 165, true)}
          {edge(432, 41, 550, 41)}
          {edge(432, 41, 550, 100, true)}
          {edge(432, 165, 550, 100)}
          {edge(432, 165, 550, 165, true)}
          {edge(692, 41, 755, 41)}
          {edge(692, 100, 755, 100)}
          {edge(692, 165, 755, 165, true)}
          {box(30, 79, "相同战绩队伍配对")}
          {box(290, 20, "获胜：进入高战绩组")}
          {box(290, 144, "失利：进入低战绩组")}
          {box(550, 20, "继续获胜")}
          {box(550, 79, "按当前战绩重新配对")}
          {box(550, 144, "继续失利")}
          {box(755, 20, "达到晋级条件")}
          {box(755, 79, "下一轮")}
          {box(755, 144, "达到淘汰条件")}
        </>
      ) : (
        <>
          {edge(192, 100, 360, 100)}
          {edge(502, 100, 660, 100)}
          {box(50, 79, "手动设置对阵槽位")}
          {box(360, 79, "胜方 / 负方来源")}
          {box(660, 79, "赛果与下一轮")}
        </>
      )}
    </svg>
  );
}
export default function TournamentFormatDiagram({
  tournament,
  stage,
  group = "",
  readOnly,
  busy,
  activeMatchId,
  live,
  onSelect,
  onEdit,
  onLoad,
  onAssign,
  onPositions,
  onTeamOrder,
}: {
  tournament: Tournament;
  stage: TournamentStage;
  group?: string;
  readOnly: boolean;
  busy: boolean;
  activeMatchId?: string;
  live?: boolean;
  onSelect: (matchId: string) => void;
  onEdit: (match: TournamentMatch) => void;
  onLoad: (matchId: string) => void;
  onAssign: (
    matchId: string,
    slot: "A" | "B",
    teamId: string,
  ) => Promise<boolean>;
  onPositions: (
    positions: { id: string; x: number; y: number }[],
  ) => Promise<boolean>;
  onTeamOrder: (teamIds: string[]) => Promise<boolean>;
}) {
  const [editTeams, setEditTeams] = useState(false),
    [editLayout, setEditLayout] = useState(false),
    [localPositions, setLocalPositions] = useState<Record<string, Point>>({});
  const drag = useRef<{
    id: string;
    clientX: number;
    clientY: number;
    origin: Point;
  } | null>(null);
  const matches = tournament.matches.filter(
    (match) => match.stageId === stage.id && (!group || match.group === group),
  );
  const participants = [
    ...new Set(
      matches
        .flatMap((match) => [match.teamAId, match.teamBId])
        .filter(Boolean),
    ),
  ];
  const teamIds = [
    ...new Set([
      ...(stage.teamOrder || []),
      ...(participants.length
        ? participants
        : tournament.teams.map((team) => team.id)),
    ]),
  ];
  const rounds = [...new Set(matches.map((match) => match.round))].sort(
    (a, b) => a - b,
  );
  const name = (id: string) =>
    tournament.teams.find((team) => team.id === id)?.name || id || "待定";
  useEffect(() => setLocalPositions({}), [stage.diagramPositions]);
  const positions: Record<string, Point> = {};
  const upper = matches.filter(
    (match) =>
      match.bracket !== "lower" &&
      match.bracket !== "grand-final" &&
      !(
        !match.bracket &&
        (match.sourceA?.outcome === "loser" ||
          match.sourceB?.outcome === "loser")
      ),
  );
  const upperHeight = Math.max(
    250,
    ...rounds.map(
      (round) => upper.filter((match) => match.round === round).length * 205,
    ),
  );
  for (const match of matches) {
    const column = rounds.indexOf(match.round),
      lower =
        match.bracket === "lower" ||
        (!match.bracket &&
          (match.sourceA?.outcome === "loser" ||
            match.sourceB?.outcome === "loser"));
    const siblings = matches.filter(
      (row) =>
        row.round === match.round &&
        (stage.format !== "double-elimination" ||
          (lower
            ? row.bracket === "lower" ||
              (!row.bracket &&
                (row.sourceA?.outcome === "loser" ||
                  row.sourceB?.outcome === "loser"))
            : row.bracket !== "lower" &&
              row.bracket !== "grand-final" &&
              !(
                !row.bracket &&
                (row.sourceA?.outcome === "loser" ||
                  row.sourceB?.outcome === "loser")
              ))),
    );
    const index = siblings.findIndex((row) => row.id === match.id),
      count = Math.max(1, siblings.length),
      height = Math.max(upperHeight, count * 205);
    positions[match.id] = {
      x: 24 + column * 310,
      y:
        55 +
        (lower && stage.format === "double-elimination"
          ? upperHeight + 100
          : 0) +
        ((index + 0.5) * height) / count -
        CARD_H / 2,
    };
    if (match.bracket === "grand-final")
      positions[match.id] = {
        x: 24 + rounds.length * 310,
        y: upperHeight + 15,
      };
    const custom = stage.diagramPositions?.find((row) => row.id === match.id);
    if (custom) positions[match.id] = { x: custom.x, y: custom.y };
    if (localPositions[match.id])
      positions[match.id] = localPositions[match.id];
  }
  const width = Math.max(
      850,
      ...Object.values(positions).map((point) => point.x + CARD_W + 40),
    ),
    height = Math.max(
      280,
      ...Object.values(positions).map((point) => point.y + CARD_H + 40),
    );
  const standings = tournamentStandings(tournament, stage.id, group);
  async function finishDrag() {
    const moving = drag.current;
    drag.current = null;
    if (!moving) return;
    const point = localPositions[moving.id];
    if (!point) return;
    const next = (stage.diagramPositions || []).filter(
      (row) => row.id !== moving.id,
    );
    next.push({ id: moving.id, x: point.x, y: point.y });
    if (!(await onPositions(next))) setLocalPositions({});
  }
  function teamSlot(match: TournamentMatch, slot: "A" | "B") {
    const teamId = match[`team${slot}Id`],
      source = match[`source${slot}`];
    return (
      <div className="tournament-diagram-slot">
        <small>{slot}</small>
        {editTeams ? (
          <select
            aria-label={match.id + " " + slot + " 队伍位置"}
            disabled={
              busy ||
              readOnly ||
              (live && activeMatchId === match.id) ||
              match.status === "finished"
            }
            value={teamId || ""}
            onChange={(event) =>
              void onAssign(match.id, slot, event.target.value)
            }
          >
            <option value="">
              {source
                ? source.matchId +
                  " " +
                  (source.outcome === "winner" ? "胜方" : "负方")
                : "待定"}
            </option>
            {tournament.teams.map((team) => (
              <option key={team.id} value={team.id}>
                {team.name}
              </option>
            ))}
          </select>
        ) : (
          <strong>
            {teamId
              ? name(teamId)
              : source
                ? source.matchId +
                  " " +
                  (source.outcome === "winner" ? "胜方" : "负方")
                : "待定"}
          </strong>
        )}
        <b>{match[slot === "A" ? "scoreA" : "scoreB"]}</b>
      </div>
    );
  }
  return (
    <section className="tournament-format-diagram" data-format={stage.format}>
      <div className="tournament-section-heading">
        <h4>{formats[stage.format] || formats.manual}</h4>
        <div>
          <button
            type="button"
            className="button secondary"
            aria-pressed={editTeams}
            disabled={readOnly || busy}
            onClick={() => setEditTeams(!editTeams)}
          >
            调整队伍位置
          </button>
          {stage.format !== "round-robin" && (
            <button
              type="button"
              className="button secondary"
              aria-pressed={editLayout}
              disabled={readOnly || busy}
              onClick={() => setEditLayout(!editLayout)}
            >
              调整图中位置
            </button>
          )}
          {(stage.diagramPositions || []).length > 0 && (
            <button
              type="button"
              className="button secondary"
              disabled={readOnly || busy}
              onClick={() => void onPositions([])}
            >
              恢复自动排布
            </button>
          )}
        </div>
      </div>
      <FlowGuide format={stage.format} stageId={stage.id || "unassigned"} />
      <p className="hint">
        上方显示赛制流程，下方读取本阶段实际赛程与队伍位置。网站可提供对阵槽位、种子顺序和图中坐标。
      </p>
      {editTeams && (
        <div className="tournament-seed-editor">
          <h4>阶段种子 / 队伍顺序</h4>
          <p className="hint">
            调整顺序影响循环矩阵和自动编排种子；已生成比赛的 A / B
            槽位可在图中指定。手动指定队伍会替代该槽位的晋级来源。
          </p>
          <ol>
            {teamIds.map((id, index) => (
              <li key={id}>
                <span>{index + 1}</span>
                <b>{name(id)}</b>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || index === 0}
                  aria-label={"上移种子 " + name(id)}
                  onClick={() => {
                    const next = [...teamIds];
                    [next[index - 1], next[index]] = [
                      next[index],
                      next[index - 1],
                    ];
                    void onTeamOrder(next);
                  }}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || index === teamIds.length - 1}
                  aria-label={"下移种子 " + name(id)}
                  onClick={() => {
                    const next = [...teamIds];
                    [next[index + 1], next[index]] = [
                      next[index],
                      next[index + 1],
                    ];
                    void onTeamOrder(next);
                  }}
                >
                  ↓
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
      {stage.format === "round-robin" ? (
        <div className="tournament-table-wrap">
          <table
            className="tournament-table tournament-round-matrix"
            aria-label="循环赛队伍位置矩阵"
          >
            <thead>
              <tr>
                <th>队伍位置</th>
                {teamIds.map((id, index) => (
                  <th key={id}>
                    {index + 1}. {name(id)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {teamIds.map((a, index) => (
                <tr key={a}>
                  <th>
                    {index + 1}. {name(a)}
                  </th>
                  {teamIds.map((b) => {
                    const fixtures = matches.filter(
                      (match) =>
                        (match.teamAId === a && match.teamBId === b) ||
                        (match.teamAId === b && match.teamBId === a),
                    );
                    return (
                      <td key={b}>
                        {a === b
                          ? "—"
                          : fixtures.length
                            ? fixtures.map((match) => (
                                <button
                                  type="button"
                                  key={match.id}
                                  onClick={() => onSelect(match.id)}
                                >
                                  {match.status === "finished"
                                    ? match.teamAId === a
                                      ? `${match.scoreA}:${match.scoreB}`
                                      : `${match.scoreB}:${match.scoreA}`
                                    : match.name || match.id}
                                </button>
                              ))
                            : "待安排"}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className={`tournament-diagram-scroll${editLayout ? " is-editing-layout" : ""}`}
        >
          <div className="tournament-diagram-board" style={{ width, height }}>
            <svg
              width={width}
              height={height}
              className="tournament-diagram-edges"
              aria-hidden="true"
            >
              <defs>
                <marker
                  id={"match-arrow-" + stage.id}
                  markerWidth="7"
                  markerHeight="7"
                  refX="6"
                  refY="3.5"
                  orient="auto"
                >
                  <path d="M0 0 L7 3.5 L0 7" />
                </marker>
              </defs>
              {matches.flatMap((match) =>
                (["A", "B"] as const).map((slot) => {
                  const source = match[`source${slot}`],
                    from = source && positions[source.matchId],
                    to = positions[match.id];
                  if (!source || !from || !to) return null;
                  const x1 = from.x + CARD_W,
                    y1 = from.y + CARD_H / 2,
                    x2 = to.x,
                    y2 = to.y + (slot === "A" ? 65 : 100);
                  return (
                    <path
                      key={match.id + slot}
                      className={source.outcome === "loser" ? "is-loser" : ""}
                      data-edge-from={source.matchId}
                      data-edge-to={match.id}
                      d={`M${x1} ${y1} C${x1 + 30} ${y1},${x2 - 30} ${y2},${x2} ${y2}`}
                      markerEnd={`url(#match-arrow-${stage.id})`}
                    />
                  );
                }),
              )}
            </svg>
            {stage.format === "double-elimination" && (
              <>
                <span className="tournament-diagram-lane" style={{ top: 8 }}>
                  胜者组
                </span>
                <span
                  className="tournament-diagram-lane"
                  style={{ top: upperHeight + 105 }}
                >
                  败者组
                </span>
              </>
            )}
            {matches.map((match) => (
              <article
                key={match.id}
                data-diagram-match={match.id}
                className={
                  "tournament-diagram-match" +
                  (activeMatchId === match.id ? " loaded" : "")
                }
                style={{
                  left: positions[match.id].x,
                  top: positions[match.id].y,
                  width: CARD_W,
                  height: CARD_H,
                }}
              >
                <header
                  onPointerDown={(event) => {
                    if (
                      !editLayout ||
                      busy ||
                      readOnly ||
                      event.button !== 0 ||
                      (event.target as HTMLElement).closest("button")
                    )
                      return;
                    drag.current = {
                      id: match.id,
                      clientX: event.clientX,
                      clientY: event.clientY,
                      origin: positions[match.id],
                    };
                    event.currentTarget.setPointerCapture(event.pointerId);
                    event.preventDefault();
                  }}
                  onPointerMove={(event) => {
                    const moving = drag.current;
                    if (!moving || moving.id !== match.id) return;
                    setLocalPositions((previous) => ({
                      ...previous,
                      [match.id]: {
                        x: Math.max(
                          8,
                          Math.min(
                            8000,
                            moving.origin.x + event.clientX - moving.clientX,
                          ),
                        ),
                        y: Math.max(
                          8,
                          Math.min(
                            8000,
                            moving.origin.y + event.clientY - moving.clientY,
                          ),
                        ),
                      },
                    }));
                  }}
                  onPointerUp={() => void finishDrag()}
                  onPointerCancel={() => {
                    drag.current = null;
                    setLocalPositions({});
                  }}
                >
                  <span>
                    R{match.round || 1} · {match.name || match.id}
                  </span>
                  <button
                    type="button"
                    aria-label={"编辑图中比赛 " + match.id}
                    onClick={() => onEdit(match)}
                    disabled={readOnly || busy}
                  >
                    编辑
                  </button>
                </header>
                <div onClick={() => !editTeams && onSelect(match.id)}>
                  {teamSlot(match, "A")}
                  {teamSlot(match, "B")}
                </div>
                <footer>
                  <small>
                    BO{match.bestOf} ·{" "}
                    {match.bracket === "grand-final"
                      ? "总决赛"
                      : match.streamId}
                  </small>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={
                      busy ||
                      readOnly ||
                      live ||
                      activeMatchId === match.id ||
                      ["finished", "cancelled"].includes(match.status) ||
                      !tournament.teams.some(
                        (team) => team.id === match.teamAId,
                      ) ||
                      !tournament.teams.some(
                        (team) => team.id === match.teamBId,
                      )
                    }
                    onClick={() => onLoad(match.id)}
                  >
                    {activeMatchId === match.id ? "已加载" : "加载到导播"}
                  </button>
                </footer>
              </article>
            ))}
            {!matches.length && (
              <div className="tournament-diagram-placeholder">
                <b>尚未安排本阶段对阵</b>
                <p>
                  先确认队伍位置，再在设置中自动编排，或手动添加比赛并指定晋级来源。
                </p>
              </div>
            )}
          </div>
        </div>
      )}
      {stage.format === "swiss" && (
        <div className="tournament-swiss-records">
          <h4>队伍当前战绩位置</h4>
          <div>
            {teamIds.map((id) => {
              const record = standings.find((row) => row.teamId === id);
              return (
                <span key={id}>
                  <b>{name(id)}</b>
                  <small>
                    {record?.won || 0} 胜 · {record?.lost || 0} 负
                  </small>
                </span>
              );
            })}
          </div>
          <p className="hint">
            战绩按已录入赛果计算，下一轮对阵由网站或手动配置提供。晋级与淘汰条件按本赛事规则确认。
          </p>
        </div>
      )}
    </section>
  );
}
