import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Download,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
  CalendarDays,
  GitBranch,
  LayoutDashboard,
  Settings2,
  UsersRound,
} from "lucide-react";
import { api } from "../../state/store";
import { useStandings } from "../useStandings";
import { Modal as DialogSurface, SubpageLayout } from '../../design/ui';
import type { PanelContext } from "../types";
import { AssetField } from "../controls";
import DataSourceSettings from "../DataSourceSettings";
import TournamentFormatDiagram from "../TournamentFormatDiagram";
import { TournamentStatus, useTournamentState } from "../TournamentStatus";
import {
  validateTournament,


  type Tournament,
  type TournamentMatch,
} from "../../../shared/tournaments.mjs";
import maps from "../../../shared/maps.json";
import "../../styles/tournaments.css";

const statusNames: Record<string, string> = {
  scheduled: "未开始",
  live: "进行中",
  finished: "已结束",
  postponed: "延期",
  cancelled: "已取消",
};
const formatNames: Record<string, string> = {
  manual: "手动编排",
  "single-elimination": "单淘汰",
  "double-elimination": "双淘汰",
  "round-robin": "小组循环",
  swiss: "瑞士轮",
};
const tabs = [
  { id: 'overview', label: '总览', description: '赛事进度 · 当前与下一场', icon: <LayoutDashboard size={17}/> },
  { id: 'schedule', label: '赛程', description: '比赛安排 · 加载比赛配置', icon: <CalendarDays size={17}/> },
  { id: 'bracket', label: '对阵与积分', description: '赛制图 · 晋级 · 积分榜', icon: <GitBranch size={17}/> },
  { id: 'teams', label: '队伍与选手', description: '参赛名单 · 队伍位置', icon: <UsersRound size={17}/> },
  { id: 'settings', label: '设置与同步', description: '赛事信息 · 网站数据', icon: <Settings2 size={17}/> },
];
const copy = <T,>(value: T): T => structuredClone(value);
const mapNames = Object.keys(maps).map((key) => {
  const name = key.replace(/^de_/, "");
  return name.charAt(0).toUpperCase() + name.slice(1);
});
const freshId = (prefix: string) =>
  prefix + "-" + crypto.randomUUID().slice(0, 8);
type Dialog = {
  kind:
    | "event"
    | "match"
    | "team"
    | "player"
    | "stage"
    | "generate"
    | "result"
    | "map";
  value: Record<string, any>;
  base: Tournament;
  original?: string;
};
function Modal({
  title,
  children,
  onClose,
  busy,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy: boolean;
}) {
  return <DialogSurface open onOpenChange={open => { if (!open && !busy) onClose(); }} title={title} description="编辑本地赛事信息，确认后保存到当前工作区。" className="nx-tournament-modal">{children}</DialogSurface>;
}
function localDate(value: string) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
function sourceValue(match: TournamentMatch, slot: "A" | "B") {
  const source = match[`source${slot}`];
  return source
    ? source.outcome + ":" + encodeURIComponent(source.matchId)
    : match[`team${slot}Id`]
      ? "team:" + encodeURIComponent(match[`team${slot}Id`])
      : "";
}
export default function Tournaments({ context }: { context: PanelContext }) {
  const items = context.settings.tournaments?.items || [];
  const { state, setState, refresh, error: statusError } = useTournamentState();
  const [selectedId, setSelectedId] = useState(""),
    [tab, setTab] = useState("overview");
  const [stageFilter, setStageFilter] = useState(""),
    [statusFilter, setStatusFilter] = useState(""),
    [streamFilter, setStreamFilter] = useState(""),
    [groupFilter, setGroupFilter] = useState("");
  const [selectedMatch, setSelectedMatch] = useState(""),
    [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const upload = useRef<HTMLInputElement>(null);
  const [pendingSelection, setPendingSelection] = useState("");
  const tournament = items.find((item) => item.id === selectedId),
    match = tournament?.matches.find((row) => row.id === selectedMatch);
  const table = useStandings(tournament,stageFilter,groupFilter);
  const readOnly = !!context.status.settingsReadOnly,
    disabled = readOnly || busy || !!state?.busy;
  useEffect(() => {
    if (pendingSelection) {
      if (items.some((row) => row.id === pendingSelection)) {
        setSelectedId(pendingSelection);
        setPendingSelection("");
      }
      return;
    }
    if (!items.some((row) => row.id === selectedId))
      setSelectedId(
        items.find((row) => row.id === state?.active?.tournamentId)?.id ||
          items[0]?.id ||
          "",
      );
  }, [items, selectedId, state?.active?.tournamentId, pendingSelection]);
  useEffect(() => {
    setStageFilter("");
    setStatusFilter("");
    setStreamFilter("");
    setGroupFilter("");
    setSelectedMatch("");
  }, [selectedId]);
  async function perform(action: () => Promise<any>, message = "") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const value = await action();
      if (value && "active" in value) setState(value);
      await refresh();
      setNotice(message);
      return true;
    } catch (issue) {
      setPendingSelection("");
      setError(issue instanceof Error ? issue.message : "锦标赛操作失败");
      return false;
    } finally {
      setBusy(false);
    }
  }
  function teamName(id: string, cup = tournament) {
    return cup?.teams.find((team) => team.id === id)?.name || "待定";
  }
  function participant(row: TournamentMatch, slot: "A" | "B") {
    const team = row[`team${slot}Id`],
      source = row[`source${slot}`];
    return team
      ? teamName(team)
      : source
        ? `${source.matchId} ${source.outcome === "winner" ? "胜方" : "负方"}`
        : "待定";
  }
  async function load(tournamentId: string, matchId: string, reload = false) {
    if (
      state?.active?.kind === "tournament" &&
      state.active.matchId !== matchId
    ) {
      const current = items
        .find((cup) => cup.id === state.active?.tournamentId)
        ?.matches.find((row) => row.id === state.active?.matchId);
      if (
        current?.status === "live" &&
        !window.confirm("当前系列赛尚未结束，确定切换到另一场比赛吗？")
      )
        return;
    }
    await perform(
      () =>
        api(`tournaments/${encodeURIComponent(tournamentId)}/load`, "POST", {
          matchId,
          force: true,
          reload,
        }),
      "比赛配置已加载，实时状态、击杀与完赛数据跟随本场比赛 ID。",
    );
  }
  const save = (
    value: Tournament,
    base: Tournament,
    mode: "create" | "update" = "update",
  ) =>
    api(`tournaments/${encodeURIComponent(value.id)}`, "PUT", {
      tournament: value,
      expectedUpdatedAt: base.updatedAt,
      mode,
      originalId: base.id,
    });
  function open(
    kind: Dialog["kind"],
    value: Record<string, any>,
    original?: string,
  ) {
    const base =
      kind === "event" && !original
        ? validateTournament({ id: value.id })
        : tournament
          ? copy(tournament)
          : validateTournament({ id: value.id });
    setError("");
    setDialog({ kind, value: copy(value), base, original });
  }
  function edit(patch: Record<string, any>) {
    setDialog((previous) =>
      previous ? { ...previous, value: { ...previous.value, ...patch } } : null,
    );
  }
  async function saveDialog() {
    if (!dialog) return;
    const { kind, value, original, base } = dialog;
    let action: () => Promise<any>;
    try {
      if (kind === "generate")
        action = () =>
          api(
            `tournaments/${encodeURIComponent(base.id)}/generate`,
            "POST",
            value,
          );
      else if (kind === "result") {
        if (
          value.resultMode === "adjudication" &&
          value.status === "finished" &&
          !window.confirm(
            `确认以弃权或判罚指定 ${teamName(value.winnerId)} 获胜？\n裁决原因：${value.resultReason || "未填写"}`,
          )
        )
          return;
        action = () =>
          api(
            `tournaments/${encodeURIComponent(base.id)}/result`,
            "POST",
            value,
          );
      } else if (kind === "map")
        action = () =>
          api(
            `tournaments/${encodeURIComponent(base.id)}/map-result`,
            "POST",
            value,
          );
      else {
        let next = copy(base);
        if (kind === "event") {
          next = validateTournament({ ...next, ...value });
          setPendingSelection(next.id);
        } else {
          const collection =
            kind === "match"
              ? "matches"
              : kind === "team"
                ? "teams"
                : kind === "player"
                  ? "players"
                  : "stages";
          const key = kind === "player" ? "steamId" : "id";
          let row = { ...value };
          if (kind === "team") {
            row.roster = [
              ...new Set(
                String(row.rosterText || "")
                  .split(/[\s,;，；]+/)
                  .filter(Boolean),
              ),
            ];
            delete row.rosterText;
          }
          const list = next[collection] as Record<string, any>[];
          if (original)
            next[collection] = list.map((item) =>
              item[key] === original ? row : item,
            ) as any;
          else next[collection] = [...list, row] as any;
          next = validateTournament(next);
        }
        action = () =>
          save(next, base, kind === "event" && !original ? "create" : "update");
      }
      if (await perform(action, "已保存")) setDialog(null);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "数据无效");
    }
  }
  async function remove(
    kind: "match" | "team" | "player" | "stage",
    id: string,
  ) {
    if (
      !tournament ||
      !window.confirm("确定删除此条目吗？比赛引用的队伍和选手请先检查。")
    )
      return;
    const next = copy(tournament),
      key = kind === "player" ? "steamId" : "id",
      collection =
        kind === "match"
          ? "matches"
          : kind === "team"
            ? "teams"
            : kind === "player"
              ? "players"
              : "stages";
    next[collection] = (next[collection] as Record<string, any>[]).filter(
      (row) => row[key] !== id,
    ) as any;
    if (await perform(() => save(next, tournament), "已删除"))
      if (kind === "match") setSelectedMatch("");
  }
  async function importFile(file?: File) {
    if (!file) return;
    if (file.size > 12 * 1024 ** 2) {
      setError("锦标赛 JSON 超过 12 MiB");
      return;
    }
    await perform(async () => {
      const input = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
      const result = await api<any>("tournaments/import", "POST", input);
      setPendingSelection(result.tournamentId);
      return result;
    }, "锦标赛已导入");
  }
  function exportFile() {
    if (!tournament) return;
    const { id, ...data } = tournament,
      url = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify(
              {
                format: "fluent-tournament-data",
                version: 1,
                tournamentId: id,
                ...data,
              },
              null,
              2,
            ),
          ],
          { type: "application/json" },
        ),
      );
    const link = document.createElement("a");
    link.href = url;
    link.download = id.replace(/[^\w.-]/g, "_") + ".fluenttournament.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const sortedMatches = tournament
    ? [...tournament.matches].sort(
        (a, b) =>
          (Date.parse(a.scheduledAt) || Infinity) -
            (Date.parse(b.scheduledAt) || Infinity) ||
          a.round - b.round ||
          a.order - b.order ||
          a.id.localeCompare(b.id),
      )
    : [];
  const filtered = sortedMatches.filter(
    (row) =>
      (!stageFilter || row.stageId === stageFilter) &&
      (!statusFilter || row.status === statusFilter) &&
      (!streamFilter || row.streamId === streamFilter) &&
      (!groupFilter || row.group === groupFilter),
  );
  const stageRows = tournament?.stages.length
    ? tournament.stages
    : [
        {
          id: "",
          name: "未分阶段",
          format: "manual",
          order: 0,
          pointsWin: 3,
          pointsDraw: 1,
          teamOrder: [],
          diagramPositions: [],
        },
      ];
  function loadButton(row: TournamentMatch) {
    const current =
      !!state?.active &&
      state.active.tournamentId === tournament?.id &&
      state.active.matchId === row.id;
    return (
      <button
        type="button"
        className={`button ${current ? "secondary" : "primary"}`}
        disabled={
          disabled ||
          current ||
          state?.matchActive ||
          ["finished", "cancelled"].includes(row.status) ||
          !row.teamAId ||
          !row.teamBId ||
          !tournament?.teams.some((team) => team.id === row.teamAId) ||
          !tournament?.teams.some((team) => team.id === row.teamBId)
        }
        onClick={(event) => {
          event.stopPropagation();
          void load(tournament!.id, row.id);
        }}
      >
        {current ? "已加载" : "加载到导播"}
      </button>
    );
  }
  function matchCard(row: TournamentMatch) {
    return (
      <article
        className={`tournament-match-card${selectedMatch === row.id ? " selected" : ""}`}
        key={row.id}
        onClick={() => setSelectedMatch(row.id)}
      >
        <header>
          <span>{row.name || row.id}</span>
          <b data-status={row.status}>{statusNames[row.status]}</b>
        </header>
        <div>
          <strong>{participant(row, "A")}</strong>
          <b>{row.scoreA}</b>
        </div>
        <div>
          <strong>{participant(row, "B")}</strong>
          <b>{row.scoreB}</b>
        </div>
        <small>
          BO{row.bestOf} · {row.streamId}
          {row.scheduledAt
            ? " · " + new Date(row.scheduledAt).toLocaleString()
            : ""}
        </small>
        {loadButton(row)}
      </article>
    );
  }
  const dialogTitle = {
    event: "编辑锦标赛",
    match: "编辑单场比赛",
    team: "编辑参赛队伍",
    player: "编辑参赛选手",
    stage: "编辑赛事阶段",
    generate: "自动编排赛程",
    result: "录入系列赛结果",
    map: "录入地图结果",
  };
  return (
    <div className="tournament-page" data-tour="tournament-management">
      <TournamentStatus
        settings={context.settings}
        state={state}
        onOpen={() => setTab("schedule")}
        onLoad={load}
        disabled={disabled}
      />
      <div className="tournament-toolbar">
        <button
          className="button secondary"
          disabled={disabled}
          onClick={() =>
            void perform(async () => {
              const input = await (
                await fetch("/examples/tournament-formats.example.json")
              ).json();
              const result = await api<any>(
                "tournaments/import",
                "POST",
                input,
              );
              setPendingSelection(result.tournamentId);
              setTab("bracket");
              return result;
            }, "四种赛制图示例已导入")
          }
        >
          四种赛制图示例
        </button>
        {state?.active && (
          <button
            className="button secondary"
            disabled={disabled || state.matchActive}
            onClick={() => {
              if (
                window.confirm(
                  "卸载当前比赛配置关联？已保存的赛程与赛果会保留。",
                )
              )
                void perform(
                  () => api("tournaments/unload", "POST", {}),
                  "已卸载当前比赛",
                );
            }}
          >
            卸载当前比赛
          </button>
        )}
        <select
          aria-label="选择锦标赛"
          value={selectedId}
          onChange={(event) => setSelectedId(event.target.value)}
        >
          <option value="">选择锦标赛</option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <button
          className="button primary"
          disabled={disabled}
          onClick={() =>
            open(
              "event",
              validateTournament({ id: freshId("cup"), name: "新锦标赛" }),
            )
          }
        >
          <Plus size={15} />
          新建锦标赛
        </button>
        <button
          className="button secondary"
          disabled={disabled}
          onClick={() => upload.current?.click()}
        >
          <Upload size={15} />
          导入 JSON
        </button>
        <input
          hidden
          ref={upload}
          type="file"
          accept=".json,application/json"
          onChange={(event) => {
            void importFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <button
          className="button secondary"
          disabled={!tournament || busy}
          onClick={exportFile}
        >
          <Download size={15} />
          导出锦标赛
        </button>
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => void perform(refresh)}
          aria-label="刷新锦标赛状态"
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {(error || statusError) && (
        <p className="tournament-error" role="alert">
          {error || statusError}
        </p>
      )}
      {notice && (
        <p className="tournament-notice" role="status">
          {notice}
        </p>
      )}
      {state?.error && <p className="tournament-error">{state.error}</p>}
      {state?.warnings.map((warning, index) => (
        <p className="tournament-warning" key={index}>
          {warning}
        </p>
      ))}
      {state?.pendingSelection && (
        <div className="tournament-pending">
          <span>网站指定的下一场已就绪：{state.pendingSelection.matchId}</span>
          <button
            className="button secondary"
            disabled={disabled || state.matchActive}
            onClick={() =>
              void load(
                state.pendingSelection!.tournamentId,
                state.pendingSelection!.matchId,
              )
            }
          >
            加载指定比赛
          </button>
        </div>
      )}
      <SubpageLayout label="锦标赛分区" value={tab} onChange={setTab} items={tabs}>
      {!tournament && tab !== "settings" && (
        <section className="tournament-empty">
          <h2>从一份赛程开始</h2>
          <p>
            新建锦标赛、导入
            JSON，或在设置中拉取网站赛程。队伍、图片与未确定的对阵可以稍后补齐。
          </p>
          <button
            className="button secondary"
            disabled={disabled}
            onClick={() =>
              void perform(async () => {
                const input = await (
                  await fetch("/examples/tournament-data.example.json")
                ).json();
                const result = await api<any>(
                  "tournaments/import",
                  "POST",
                  input,
                );
                setPendingSelection(result.tournamentId);
                return result;
              }, "示例锦标赛已导入")
            }
          >
            载入锦标赛示例
          </button>
        </section>
      )}
      {tournament && tab === "overview" && (
        <>
          <section className="tournament-summary">
            <div>
              {tournament.logo && <img src={tournament.logo} alt="" />}
              <h2>{tournament.name}</h2>
              <p>
                {tournament.description || "在此管理赛程、队伍和每一场转播。"}
              </p>
            </div>
            <button
              className="button secondary"
              disabled={disabled}
              onClick={() => open("event", tournament, tournament.id)}
            >
              编辑锦标赛
            </button>
          </section>
          <div className="tournament-metrics">
            {[
              ["参赛队伍", tournament.teams.length],
              ["比赛总数", tournament.matches.length],
              [
                "已结束",
                tournament.matches.filter((row) => row.status === "finished")
                  .length,
              ],
              [
                "进行中",
                tournament.matches.filter((row) => row.status === "live")
                  .length,
              ],
            ].map(([label, value]) => (
              <div key={label}>
                <small>{label}</small>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
          <div className="tournament-section-heading">
            <h3>即将进行</h3>
            <button
              className="button secondary"
              onClick={() => setTab("schedule")}
            >
              查看全部赛程
            </button>
          </div>
          <div className="tournament-card-grid">
            {sortedMatches
              .filter((row) => ["scheduled", "postponed"].includes(row.status))
              .slice(0, 6)
              .map(matchCard)}
          </div>
          {!tournament.matches.length && (
            <p className="hint">先添加队伍和阶段，再新建比赛或自动编排赛程。</p>
          )}
        </>
      )}
      {tournament && tab === "schedule" && (
        <>
          <div className="tournament-filters">
            <select
              aria-label="筛选赛事阶段"
              value={stageFilter}
              onChange={(event) => setStageFilter(event.target.value)}
            >
              <option value="">全部阶段</option>
              {tournament.stages.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
            <select
              aria-label="筛选比赛状态"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
            >
              <option value="">全部状态</option>
              {Object.entries(statusNames).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="筛选直播线路"
              value={streamFilter}
              onChange={(event) => setStreamFilter(event.target.value)}
            >
              <option value="">全部直播线路</option>
              {[...new Set(tournament.matches.map((row) => row.streamId))].map(
                (id) => (
                  <option key={id}>{id}</option>
                ),
              )}
            </select>
            <Input
              aria-label="筛选小组"
              placeholder="筛选小组"
              value={groupFilter}
              onChange={(event) => setGroupFilter(event.target.value)}
            />
            <button
              className="button primary"
              disabled={disabled}
              onClick={() =>
                open("match", {
                  id: freshId(tournament.id + "-m"),
                  bestOf: 3,
                  status: "scheduled",
                  sideA: "CT",
                  streamId: "main",
                  veto: [],
                  round: 1,
                  order: tournament.matches.length + 1,
                })
              }
            >
              <Plus size={15} />
              新建比赛
            </button>
          </div>
          <div className="tournament-table-wrap">
            <table className="tournament-table">
              <thead>
                <tr>
                  <th>时间 / 比赛</th>
                  <th>阶段</th>
                  <th>双方队伍</th>
                  <th>系列赛比分</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => (
                  <tr
                    key={row.id}
                    className={selectedMatch === row.id ? "selected" : ""}
                    onClick={() => setSelectedMatch(row.id)}
                  >
                    <td>
                      <b>{row.name || row.id}</b>
                      <small>
                        {row.scheduledAt
                          ? new Date(row.scheduledAt).toLocaleString()
                          : "时间待定"}{" "}
                        · {row.streamId}
                      </small>
                    </td>
                    <td>
                      {tournament.stages.find(
                        (stage) => stage.id === row.stageId,
                      )?.name || "未分阶段"}
                      <small>
                        {row.group}
                        {row.round ? " · ROUND " + row.round : ""}
                      </small>
                    </td>
                    <td>
                      {participant(row, "A")}
                      <small>vs {participant(row, "B")}</small>
                    </td>
                    <td>
                      {row.scoreA} : {row.scoreB}
                      <small>BO{row.bestOf}</small>
                    </td>
                    <td>
                      <span data-status={row.status}>
                        {statusNames[row.status]}
                      </span>
                    </td>
                    <td>
                      <div className="tournament-row-actions">
                        {loadButton(row)}
                        <button
                          className="button secondary"
                          disabled={disabled}
                          onClick={(event) => {
                            event.stopPropagation();
                            open("match", row, row.id);
                          }}
                        >
                          编辑
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!filtered.length && <p className="hint">暂无符合条件的比赛。</p>}
        </>
      )}
      {tournament && tab === "bracket" && (
        <>
          <div className="tournament-filters">
            <select
              aria-label="查看对阵阶段"
              value={stageFilter}
              onChange={(event) => setStageFilter(event.target.value)}
            >
              <option value="">全部阶段</option>
              {tournament.stages.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
            <Input
              aria-label="积分榜小组"
              placeholder="小组，可留空"
              value={groupFilter}
              onChange={(event) => setGroupFilter(event.target.value)}
            />
          </div>
          {stageRows
            ?.filter((row) => !stageFilter || row.id === stageFilter)
            .map((stage) => (
              <section className="tournament-stage" key={stage.id}>
                <h3>
                  {stage.name}
                  <small>{formatNames[stage.format]}</small>
                </h3>
                <TournamentFormatDiagram
                  tournament={tournament}
                  stage={stage}
                  group={groupFilter}
                  readOnly={readOnly}
                  busy={busy}
                  activeMatchId={
                    state?.active?.tournamentId === tournament.id
                      ? state.active.matchId
                      : ""
                  }
                  live={state?.matchActive}
                  onSelect={setSelectedMatch}
                  onEdit={(row) => open("match", row, row.id)}
                  onLoad={(id) => void load(tournament.id, id)}
                  onAssign={(id, slot, teamId) => {
                    const next = copy(tournament);
                    const row = next.matches.find((row) => row.id === id)!;
                    const oldTeamId = row[`team${slot}Id`];
                    if (teamId && oldTeamId && teamId !== oldTeamId)
                      for (const other of next.matches) {
                        if (
                          other.id === id ||
                          other.stageId !== row.stageId ||
                          other.round !== row.round ||
                          other.group !== row.group ||
                          other.bracket !== row.bracket
                        )
                          continue;
                        for (const otherSlot of ["A", "B"] as const)
                          if (
                            !other[`source${otherSlot}`] &&
                            other[`team${otherSlot}Id`] === teamId
                          )
                            other[`team${otherSlot}Id`] = oldTeamId;
                      }
                    row[`team${slot}Id`] = teamId;
                    row[`source${slot}`] = null;
                    return perform(
                      () => save(next, tournament),
                      "队伍位置已保存",
                    );
                  }}
                  onPositions={(positions) => {
                    const next = copy(tournament);
                    const entry = next.stages.find(
                      (row) => row.id === stage.id,
                    );
                    if (!entry) return Promise.resolve(false);
                    entry.diagramPositions = positions;
                    return perform(
                      () => save(next, tournament),
                      "赛制图位置已保存",
                    );
                  }}
                  onTeamOrder={(teamOrder) => {
                    const next = copy(tournament);
                    const entry = next.stages.find(
                      (row) => row.id === stage.id,
                    );
                    if (!entry) return Promise.resolve(false);
                    entry.teamOrder = teamOrder;
                    return perform(
                      () => save(next, tournament),
                      "阶段队伍顺序已保存",
                    );
                  }}
                />
              </section>
            ))}
          <h3>积分榜</h3>
          <p className="hint">
            按积分、地图净胜、地图胜数排序；完全同分时按队伍 ID
            稳定显示，最终晋级需按赛事同分规则处理。
          </p>
          <div className="tournament-table-wrap">
            <table className="tournament-table">
              <thead>
                <tr>
                  <th>队伍</th>
                  <th>场次</th>
                  <th>胜 / 平 / 负</th>
                  <th>地图比分</th>
                  <th>积分</th>
                </tr>
              </thead>
              <tbody>
                {table.map(
                  (row) => (
                    <tr key={row.teamId}>
                      <td>{row.name}</td>
                      <td>{row.played}</td>
                      <td>
                        {row.won} / {row.drawn} / {row.lost}
                      </td>
                      <td>
                        {row.mapsFor} : {row.mapsAgainst}
                      </td>
                      <td>{row.points}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      {tournament && tab === "teams" && (
        <>
          <div className="tournament-section-heading">
            <h3>参赛队伍</h3>
            <div>
              <button
                className="button secondary"
                disabled={disabled}
                onClick={() =>
                  void perform(() => {
                    const next = copy(tournament);
                    const players = context.settings.library.players.filter(
                      (row) =>
                        !next.players.some(
                          (player) => player.steamId === row.steamId,
                        ),
                    );
                    const teams = context.settings.library.teams.filter(
                      (row) => !next.teams.some((team) => team.id === row.id),
                    );
                    return save(
                      validateTournament({
                        ...next,
                        players: [...next.players, ...players],
                        teams: [...next.teams, ...teams],
                      }),
                      tournament,
                    );
                  }, "已从战队与选手池导入")
                }
              >
                从本机资料库导入
              </button>
              <button
                className="button primary"
                disabled={disabled}
                onClick={() =>
                  open("team", {
                    id: freshId("team"),
                    name: "",
                    short: "",
                    color: "#b9e7ff",
                    logo: "",
                    rosterText: "",
                    coachSteamId: "",
                  })
                }
              >
                <Plus size={15} />
                添加队伍
              </button>
            </div>
          </div>
          <div className="tournament-team-grid">
            {tournament.teams.map((team) => (
              <article key={team.id}>
                <div className="tournament-team-mark">
                  {team.logo ? (
                    <img src={team.logo} alt="" />
                  ) : (
                    <b>{team.short}</b>
                  )}
                </div>
                <div>
                  <h3>{team.name}</h3>
                  <small>
                    {team.roster.length} 位选手
                    {team.coachSteamId ? " · 已配置教练" : ""}
                  </small>
                </div>
                <button
                  className="button secondary"
                  disabled={disabled}
                  onClick={() =>
                    open(
                      "team",
                      { ...team, rosterText: team.roster.join("\n") },
                      team.id,
                    )
                  }
                >
                  编辑
                </button>
                <button
                  className="button secondary"
                  disabled={disabled}
                  aria-label={"删除队伍 " + team.name}
                  onClick={() => void remove("team", team.id)}
                >
                  <Trash2 size={14} />
                </button>
              </article>
            ))}
          </div>
          <div className="tournament-section-heading">
            <h3>选手与教练</h3>
            <button
              className="button primary"
              disabled={disabled}
              onClick={() =>
                open("player", {
                  steamId: "",
                  name: "",
                  avatar: "",
                  portrait: "",
                  realName: "",
                  country: "",
                  isCoach: false,
                })
              }
            >
              <Plus size={15} />
              添加选手
            </button>
          </div>
          <div className="tournament-table-wrap">
            <table className="tournament-table">
              <thead>
                <tr>
                  <th>选手</th>
                  <th>SteamID64</th>
                  <th>队伍</th>
                  <th>身份</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {tournament.players.map((player) => (
                  <tr key={player.steamId}>
                    <td>{player.name}</td>
                    <td>{player.steamId}</td>
                    <td>
                      {tournament.teams
                        .filter(
                          (team) =>
                            team.roster.includes(player.steamId) ||
                            team.coachSteamId === player.steamId,
                        )
                        .map((team) => team.name)
                        .join(" / ") || "待分队"}
                    </td>
                    <td>{player.isCoach ? "教练" : "选手"}</td>
                    <td>
                      <div className="tournament-row-actions">
                        <button
                          className="button secondary"
                          disabled={disabled}
                          onClick={() => open("player", player, player.steamId)}
                        >
                          编辑
                        </button>
                        <button
                          className="button secondary"
                          disabled={disabled}
                          onClick={() => void remove("player", player.steamId)}
                          aria-label={"删除选手 " + player.name}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {tab === "settings" && (
        <>
          {tournament && (
            <section className="tournament-settings">
              <div className="tournament-section-heading">
                <h3>赛事阶段</h3>
                <button
                  className="button primary"
                  disabled={disabled}
                  onClick={() =>
                    open("stage", {
                      id: freshId("stage"),
                      name: "",
                      format: "manual",
                      order: tournament.stages.length + 1,
                      pointsWin: 3,
                      pointsDraw: 1,
                    })
                  }
                >
                  <Plus size={15} />
                  添加阶段
                </button>
              </div>
              {tournament.stages.map((stage) => (
                <div className="tournament-stage-row" key={stage.id}>
                  <div>
                    <b>{stage.name}</b>
                    <small>
                      {stage.id} · {formatNames[stage.format]}
                    </small>
                  </div>
                  <button
                    className="button secondary"
                    disabled={disabled}
                    onClick={() => open("stage", stage, stage.id)}
                  >
                    编辑
                  </button>
                  <button
                    className="button secondary"
                    disabled={
                      disabled ||
                      !["single-elimination", "round-robin"].includes(
                        stage.format,
                      )
                    }
                    onClick={() =>
                      open("generate", {
                        stageId: stage.id,
                        teamIds: stage.teamOrder.length
                          ? stage.teamOrder
                          : tournament.teams.map((team) => team.id),
                        bestOf: 3,
                      })
                    }
                  >
                    自动编排
                  </button>
                  <button
                    className="button secondary"
                    disabled={disabled}
                    onClick={() => void remove("stage", stage.id)}
                    aria-label={"删除阶段 " + stage.name}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
              <p className="hint">
                单淘汰与小组单循环支持自动编排；双淘汰、瑞士轮可手动建立赛程和胜方
                / 负方晋级关系。自动编排不会覆盖已有比赛。
              </p>
              <div className="tournament-section-heading">
                <button
                  className="button secondary"
                  disabled={disabled}
                  onClick={() => open("event", tournament, tournament.id)}
                >
                  赛事信息与时区
                </button>
                <button
                  className="button secondary tournament-danger"
                  disabled={disabled}
                  onClick={() => {
                    if (window.confirm("确定删除此锦标赛及其赛程记录吗？"))
                      void perform(
                        () =>
                          api(
                            `tournaments/${encodeURIComponent(tournament.id)}`,
                            "DELETE",
                          ),
                        "锦标赛已删除",
                      );
                  }}
                >
                  删除锦标赛
                </button>
              </div>
            </section>
          )}
          <DataSourceSettings readOnly={readOnly} />
          <p className="hint">
            赛事、赛程、名单、赛果和已下载素材跟随配置云同步；本机已加载比赛与拉取地址单独保存。切换画布方案保留锦标赛管理数据。
          </p>
        </>
      )}
      {tournament &&
        match &&
        ["schedule", "bracket", "overview"].includes(tab) && (
          <section className="tournament-match-detail">
            <div className="tournament-section-heading">
              <h3>{match.name || match.id} · 比赛详情</h3>
              <button
                className="button secondary"
                onClick={() => setSelectedMatch("")}
              >
                <X size={14} />
                收起
              </button>
            </div>
            <p>
              {participant(match, "A")} vs {participant(match, "B")} · BO
              {match.bestOf} · {statusNames[match.status]}
            </p>
            <p className="hint">{match.notes || "此场没有额外备注。"}</p>
            <div className="tournament-detail-actions">
              {loadButton(match)}
              {state?.active?.tournamentId === tournament.id &&
                state.active.matchId === match.id && (
                  <button
                    className="button secondary"
                    disabled={
                      disabled ||
                      state.matchActive ||
                      ["finished", "cancelled"].includes(match.status)
                    }
                    onClick={() => void load(tournament.id, match.id, true)}
                  >
                    重新应用本场配置
                  </button>
                )}
              <button
                className="button secondary"
                disabled={disabled}
                onClick={() => open("match", match, match.id)}
              >
                编辑比赛
              </button>
              <button
                className="button secondary"
                disabled={disabled || !match.teamAId || !match.teamBId}
                onClick={() =>
                  open("map", {
                    matchId: match.id,
                    id: freshId("manual"),
                    map: "Mirage",
                    scoreA: 13,
                    scoreB: 0,
                    players: [],
                    playedAt: new Date().toISOString(),
                  })
                }
              >
                录入地图结果
              </button>
              <button
                className="button secondary"
                disabled={disabled || !match.teamAId || !match.teamBId}
                onClick={() =>
                  open("result", {
                    matchId: match.id,
                    scoreA: match.scoreA,
                    scoreB: match.scoreB,
                    winnerId: match.winnerId,
                    resultMode: "score",
                    resultReason: match.resultReason || "",
                    status: "finished",
                  })
                }
              >
                录入系列赛结果
              </button>
              <button
                className="button secondary tournament-danger"
                disabled={disabled}
                onClick={() => void remove("match", match.id)}
              >
                删除比赛
              </button>
            </div>
            <h4>地图与选手数据</h4>
            {!match.mapResults.length && (
              <p className="hint">
                真实 GSI 检测到地图结束后自动归档；一张地图结束不会直接结束 BO3
                / BO5 系列赛。
              </p>
            )}
            {match.mapResults.map((result) => (
              <details key={result.id} className="tournament-map-result">
                <summary>
                  {result.map} · {teamName(match.teamAId)} {result.scoreA} :{" "}
                  {result.scoreB} {teamName(match.teamBId)}
                  <small>
                    {result.playedAt
                      ? new Date(result.playedAt).toLocaleString()
                      : ""}
                  </small>
                </summary>
                <table className="tournament-table">
                  <thead>
                    <tr>
                      <th>选手</th>
                      <th>队伍</th>
                      <th>K / D / A</th>
                      <th>伤害</th>
                      <th>ADR</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.players.map((player) => (
                      <tr key={player.steamId}>
                        <td>
                          {player.name}
                          <small>{player.steamId}</small>
                        </td>
                        <td>
                          {teamName(
                            player.team === "A" ? match.teamAId : match.teamBId,
                          )}
                        </td>
                        <td>
                          {player.kills ?? "—"} / {player.deaths ?? "—"} /{" "}
                          {player.assists ?? "—"}
                        </td>
                        <td>{player.damage ?? "—"}</td>
                        <td>{player.adr ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!result.players.length && (
                  <p className="hint">此地图未提供选手统计。</p>
                )}
              </details>
            ))}
          </section>
        )}
      </SubpageLayout>
      {dialog && (
        <Modal
          title={dialogTitle[dialog.kind]}
          onClose={() => setDialog(null)}
          busy={busy}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveDialog();
            }}
          >
            <fieldset disabled={busy || readOnly} className="tournament-form">
              {dialog.kind === "event" && (
                <>
                  <label className="field">
                    锦标赛 ID
                    <Input
                      aria-label="锦标赛 ID"
                      value={dialog.value.id}
                      disabled={!!dialog.original}
                      onChange={(event) => edit({ id: event.target.value })}
                      required
                    />
                  </label>
                  <label className="field">
                    锦标赛名称
                    <Input
                      aria-label="锦标赛名称"
                      value={dialog.value.name}
                      onChange={(event) => edit({ name: event.target.value })}
                      required
                    />
                  </label>
                  <label className="field">
                    赛事简介
                    <Textarea
                      value={dialog.value.description}
                      onChange={(event) =>
                        edit({ description: event.target.value })
                      }
                    />
                  </label>
                  <label className="field">
                    时区
                    <Input
                      value={dialog.value.timeZone}
                      onChange={(event) =>
                        edit({ timeZone: event.target.value })
                      }
                      placeholder="local / Asia/Shanghai"
                    />
                  </label>
                  <AssetField
                    label="锦标赛 Logo"
                    value={dialog.value.logo || ""}
                    onSave={(logo) => edit({ logo })}
                  />
                </>
              )}
              {["match", "team", "stage"].includes(dialog.kind) && (
                <>
                  <label className="field">
                    唯一 ID
                    <Input
                      aria-label="条目 ID"
                      value={dialog.value.id}
                      disabled={!!dialog.original}
                      onChange={(event) => edit({ id: event.target.value })}
                      required
                    />
                  </label>
                  <label className="field">
                    名称
                    <Input
                      aria-label="条目名称"
                      value={dialog.value.name || ""}
                      onChange={(event) => edit({ name: event.target.value })}
                    />
                  </label>
                </>
              )}
              {dialog.kind === "match" && (
                <>
                  <div className="tournament-form-grid">
                    {(["A", "B"] as const).map((slot) => (
                      <label className="field" key={slot}>
                        {slot} 队 / 晋级来源
                        <select
                          aria-label={slot + " 队 / 晋级来源"}
                          value={sourceValue(
                            dialog.value as TournamentMatch,
                            slot,
                          )}
                          onChange={(event) => {
                            const value = event.target.value,
                              kind = value.split(":")[0];
                            edit(
                              ["winner", "loser"].includes(kind)
                                ? {
                                    ["source" + slot]: {
                                      matchId: decodeURIComponent(
                                        value.slice(kind.length + 1),
                                      ),
                                      outcome: kind,
                                    },
                                    ["team" + slot + "Id"]: "",
                                  }
                                : {
                                    ["source" + slot]: null,
                                    ["team" + slot + "Id"]: value
                                      ? decodeURIComponent(value.slice(5))
                                      : "",
                                  },
                            );
                          }}
                        >
                          <option value="">待定</option>
                          {dialog.base.teams.map((team) => (
                            <option
                              key={team.id}
                              value={"team:" + encodeURIComponent(team.id)}
                            >
                              {team.name}
                            </option>
                          ))}
                          {dialog.base.matches
                            .filter((row) => row.id !== dialog.value.id)
                            .map((row) => (
                              <optgroup key={row.id} label={row.name || row.id}>
                                <option
                                  value={"winner:" + encodeURIComponent(row.id)}
                                >
                                  {row.id} 胜方
                                </option>
                                <option
                                  value={"loser:" + encodeURIComponent(row.id)}
                                >
                                  {row.id} 负方
                                </option>
                              </optgroup>
                            ))}
                        </select>
                      </label>
                    ))}
                  </div>
                  <div className="tournament-form-grid">
                    <label className="field">
                      所属阶段
                      <select
                        aria-label="比赛所属阶段"
                        value={dialog.value.stageId || ""}
                        onChange={(event) =>
                          edit({ stageId: event.target.value })
                        }
                      >
                        <option value="">未分阶段</option>
                        {dialog.base.stages.map((stage) => (
                          <option key={stage.id} value={stage.id}>
                            {stage.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      小组
                      <Input
                        value={dialog.value.group || ""}
                        onChange={(event) =>
                          edit({ group: event.target.value })
                        }
                      />
                    </label>
                    <label className="field">
                      轮次
                      <Input
                        aria-label="比赛轮次"
                        type="number"
                        min="0"
                        value={dialog.value.round || 0}
                        onChange={(event) =>
                          edit({ round: Number(event.target.value) })
                        }
                      />
                    </label>
                    <label className="field">
                      顺序
                      <Input
                        type="number"
                        min="0"
                        value={dialog.value.order || 0}
                        onChange={(event) =>
                          edit({ order: Number(event.target.value) })
                        }
                      />
                    </label>
                    <label className="field">
                      BO 数
                      <select
                        aria-label="比赛 BO 数"
                        value={dialog.value.bestOf || 3}
                        onChange={(event) =>
                          edit({ bestOf: Number(event.target.value) })
                        }
                      >
                        {[1, 3, 5].map((value) => (
                          <option key={value} value={value}>
                            BO{value}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      A 队起始阵营
                      <select
                        value={dialog.value.sideA || "CT"}
                        onChange={(event) =>
                          edit({ sideA: event.target.value })
                        }
                      >
                        <option>CT</option>
                        <option>T</option>
                      </select>
                    </label>
                    <label className="field">
                      开赛时间（本机时区）
                      <Input
                        aria-label="比赛开赛时间"
                        type="datetime-local"
                        value={localDate(dialog.value.scheduledAt || "")}
                        onChange={(event) =>
                          edit({
                            scheduledAt: event.target.value
                              ? new Date(event.target.value).toISOString()
                              : "",
                          })
                        }
                      />
                    </label>
                    <label className="field">
                      直播线路
                      <Input
                        aria-label="比赛直播线路"
                        value={dialog.value.streamId || "main"}
                        onChange={(event) =>
                          edit({ streamId: event.target.value })
                        }
                      />
                    </label>
                    <label className="field">
                      比赛状态
                      <select
                        value={dialog.value.status || "scheduled"}
                        onChange={(event) =>
                          edit({ status: event.target.value })
                        }
                      >
                        {Object.entries(statusNames).map(([id, name]) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      双淘汰分区
                      <select
                        aria-label="比赛对阵分区"
                        value={dialog.value.bracket || ""}
                        onChange={(event) =>
                          edit({ bracket: event.target.value })
                        }
                      >
                        <option value="">自动 / 不适用</option>
                        <option value="upper">胜者组</option>
                        <option value="lower">败者组</option>
                        <option value="grand-final">总决赛</option>
                      </select>
                    </label>
                  </div>
                  <label className="field">
                    比赛备注
                    <Textarea
                      value={dialog.value.notes || ""}
                      onChange={(event) => edit({ notes: event.target.value })}
                    />
                  </label>
                  <div className="tournament-section-heading">
                    <h4>地图 BP（可留空）</h4>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={(dialog.value.veto || []).length >= 7}
                      onClick={() =>
                        edit({
                          veto: [
                            ...(dialog.value.veto || []),
                            {
                              map: "Mirage",
                              action: "pick",
                              pickerKey: "A",
                              state: "next",
                              score: "",
                            },
                          ],
                        })
                      }
                    >
                      添加地图
                    </button>
                  </div>
                  {(dialog.value.veto || []).map(
                    (row: Record<string, any>, index: number) => (
                      <div className="tournament-veto-row" key={index}>
                        <select
                          aria-label={"BP 地图 " + (index + 1)}
                          value={row.map}
                          onChange={(event) =>
                            edit({
                              veto: dialog.value.veto.map(
                                (item: any, i: number) =>
                                  i === index
                                    ? { ...item, map: event.target.value }
                                    : item,
                              ),
                            })
                          }
                        >
                          {mapNames.map((map) => (
                            <option key={map}>{map}</option>
                          ))}
                        </select>
                        <select
                          value={row.action || "pick"}
                          onChange={(event) =>
                            edit({
                              veto: dialog.value.veto.map(
                                (item: any, i: number) =>
                                  i === index
                                    ? { ...item, action: event.target.value }
                                    : item,
                              ),
                            })
                          }
                        >
                          <option value="pick">PICK</option>
                          <option value="ban">BAN</option>
                        </select>
                        <select
                          value={row.pickerKey || "decider"}
                          onChange={(event) =>
                            edit({
                              veto: dialog.value.veto.map(
                                (item: any, i: number) =>
                                  i === index
                                    ? { ...item, pickerKey: event.target.value }
                                    : item,
                              ),
                            })
                          }
                        >
                          <option value="A">A 队</option>
                          <option value="B">B 队</option>
                          <option value="decider">决胜图</option>
                        </select>
                        <button
                          className="button secondary"
                          type="button"
                          onClick={() =>
                            edit({
                              veto: dialog.value.veto.filter(
                                (_: any, i: number) => i !== index,
                              ),
                            })
                          }
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ),
                  )}
                </>
              )}
              {dialog.kind === "team" && (
                <>
                  <div className="tournament-form-grid">
                    <label className="field">
                      队伍简称
                      <Input
                        aria-label="队伍简称"
                        value={dialog.value.short || ""}
                        maxLength={12}
                        onChange={(event) =>
                          edit({ short: event.target.value })
                        }
                      />
                    </label>
                    <label className="field">
                      队伍颜色
                      <input
                        type="color"
                        value={dialog.value.color || "#b9e7ff"}
                        onChange={(event) =>
                          edit({ color: event.target.value })
                        }
                      />
                    </label>
                  </div>
                  <AssetField
                    label="参赛队标"
                    value={dialog.value.logo || ""}
                    onSave={(logo) => edit({ logo })}
                  />
                  <label className="field">
                    阵容 SteamID64（每行一位，最多 10 人）
                    <Textarea
                      aria-label="队伍阵容 SteamID"
                      value={dialog.value.rosterText || ""}
                      onChange={(event) =>
                        edit({ rosterText: event.target.value })
                      }
                    />
                  </label>
                  <label className="field">
                    教练 SteamID64（可留空）
                    <Input
                      value={dialog.value.coachSteamId || ""}
                      onChange={(event) =>
                        edit({ coachSteamId: event.target.value })
                      }
                    />
                  </label>
                  <p className="hint">
                    名单中的选手资料可稍后补齐；未提供头像和立绘时使用默认显示。
                  </p>
                </>
              )}
              {dialog.kind === "player" && (
                <>
                  <label className="field">
                    SteamID64
                    <Input
                      aria-label="选手 SteamID64"
                      disabled={!!dialog.original}
                      value={dialog.value.steamId}
                      onChange={(event) =>
                        edit({ steamId: event.target.value })
                      }
                      required
                    />
                  </label>
                  <label className="field">
                    显示名称
                    <Input
                      aria-label="选手显示名称"
                      value={dialog.value.name}
                      onChange={(event) => edit({ name: event.target.value })}
                    />
                  </label>
                  <label className="field">
                    真实姓名
                    <Input
                      value={dialog.value.realName || ""}
                      onChange={(event) =>
                        edit({ realName: event.target.value })
                      }
                    />
                  </label>
                  <label className="field">
                    国家 / 地区
                    <Input
                      value={dialog.value.country || ""}
                      onChange={(event) =>
                        edit({ country: event.target.value })
                      }
                    />
                  </label>
                  <label className="tournament-check">
                    <input
                      type="checkbox"
                      checked={!!dialog.value.isCoach}
                      onChange={(event) =>
                        edit({ isCoach: event.target.checked })
                      }
                    />
                    教练身份
                  </label>
                  <AssetField
                    label="选手头像"
                    value={dialog.value.avatar || ""}
                    onSave={(avatar) => edit({ avatar })}
                  />
                  <AssetField
                    label="选手立绘"
                    value={dialog.value.portrait || ""}
                    onSave={(portrait) => edit({ portrait })}
                  />
                </>
              )}
              {dialog.kind === "stage" && (
                <>
                  <label className="field">
                    阶段赛制
                    <select
                      aria-label="阶段赛制"
                      value={dialog.value.format}
                      onChange={(event) => edit({ format: event.target.value })}
                    >
                      {Object.entries(formatNames).map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="tournament-form-grid">
                    <label className="field">
                      显示顺序
                      <Input
                        type="number"
                        min="0"
                        value={dialog.value.order}
                        onChange={(event) =>
                          edit({ order: Number(event.target.value) })
                        }
                      />
                    </label>
                    <label className="field">
                      获胜积分
                      <Input
                        type="number"
                        min="0"
                        max="100"
                        value={dialog.value.pointsWin}
                        onChange={(event) =>
                          edit({ pointsWin: Number(event.target.value) })
                        }
                      />
                    </label>
                    <label className="field">
                      平局积分
                      <Input
                        type="number"
                        min="0"
                        max="100"
                        value={dialog.value.pointsDraw}
                        onChange={(event) =>
                          edit({ pointsDraw: Number(event.target.value) })
                        }
                      />
                    </label>
                  </div>
                </>
              )}
              {dialog.kind === "generate" && (
                <>
                  <p>
                    按下方队伍顺序编排，单淘汰支持轮空。此操作仅允许用于尚无比赛的阶段。
                  </p>
                  <label className="field">
                    BO 数
                    <select
                      value={dialog.value.bestOf}
                      onChange={(event) =>
                        edit({ bestOf: Number(event.target.value) })
                      }
                    >
                      {[1, 3, 5].map((value) => (
                        <option key={value} value={value}>
                          BO{value}
                        </option>
                      ))}
                    </select>
                  </label>
                  {dialog.base.teams.map((team) => (
                    <label className="tournament-check" key={team.id}>
                      <input
                        type="checkbox"
                        checked={dialog.value.teamIds.includes(team.id)}
                        onChange={(event) =>
                          edit({
                            teamIds: event.target.checked
                              ? [...dialog.value.teamIds, team.id]
                              : dialog.value.teamIds.filter(
                                  (id: string) => id !== team.id,
                                ),
                          })
                        }
                      />
                      {team.name}
                    </label>
                  ))}
                </>
              )}
              {["map", "result"].includes(dialog.kind) && (
                <>
                  {dialog.kind === "map" && (
                    <label className="field">
                      地图
                      <select
                        aria-label="赛果地图"
                        value={dialog.value.map}
                        onChange={(event) => edit({ map: event.target.value })}
                      >
                        {mapNames.map((map) => (
                          <option key={map}>{map}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="tournament-form-grid">
                    <label className="field">
                      A 队比分
                      <Input
                        aria-label="赛果 A 队比分"
                        type="number"
                        min="0"
                        max={dialog.kind === "map" ? 100 : 5}
                        value={dialog.value.scoreA}
                        onChange={(event) =>
                          edit({ scoreA: Number(event.target.value) })
                        }
                      />
                    </label>
                    <label className="field">
                      B 队比分
                      <Input
                        aria-label="赛果 B 队比分"
                        type="number"
                        min="0"
                        max={dialog.kind === "map" ? 100 : 5}
                        value={dialog.value.scoreB}
                        onChange={(event) =>
                          edit({ scoreB: Number(event.target.value) })
                        }
                      />
                    </label>
                  </div>
                  {dialog.kind === "result" && (
                    <>
                      <label className="field">
                        判定方式
                        <select
                          aria-label="系列赛判定方式"
                          value={dialog.value.resultMode}
                          onChange={(event) =>
                            edit({ resultMode: event.target.value })
                          }
                        >
                          <option value="score">按比分判断</option>
                          <option value="adjudication">
                            弃权 / 判罚指定胜者
                          </option>
                        </select>
                      </label>
                      {dialog.value.resultMode === "adjudication" && (
                        <>
                          <label className="field">
                            获胜队伍
                            <select
                              aria-label="系列赛获胜队伍"
                              required={dialog.value.status === "finished"}
                              value={dialog.value.winnerId}
                              onChange={(event) =>
                                edit({ winnerId: event.target.value })
                              }
                            >
                              <option value="">请选择获胜队伍</option>
                              {(() => {
                                const row = dialog.base.matches.find(
                                  (row) => row.id === dialog.value.matchId,
                                );
                                return row
                                  ? [row.teamAId, row.teamBId].map((id) => (
                                      <option key={id} value={id}>
                                        {teamName(id)}
                                      </option>
                                    ))
                                  : [];
                              })()}
                            </select>
                          </label>
                          <label className="field">
                            裁决原因
                            <Textarea
                              aria-label="系列赛裁决原因"
                              required={dialog.value.status === "finished"}
                              maxLength={2000}
                              value={dialog.value.resultReason}
                              onChange={(event) =>
                                edit({ resultReason: event.target.value })
                              }
                            />
                          </label>
                        </>
                      )}
                      <label className="field">
                        结果状态
                        <select
                          value={dialog.value.status}
                          onChange={(event) =>
                            edit({ status: event.target.value })
                          }
                        >
                          <option value="finished">系列赛已结束</option>
                          <option value="scheduled">恢复未开始</option>
                          <option value="postponed">延期</option>
                          <option value="cancelled">取消</option>
                        </select>
                      </label>
                      <p className="hint">
                        地图比分与系列赛比分分别记录。弃权时可指定获胜队伍，晋级更正不会覆盖已开赛的下游比赛。
                      </p>
                    </>
                  )}
                </>
              )}
            </fieldset>
            {error && (
              <p className="tournament-error" role="alert">
                {error}
              </p>
            )}
            <footer>
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => setDialog(null)}
              >
                取消
              </button>
              <button
                type="submit"
                className="button primary"
                disabled={busy || readOnly}
              >
                <Save size={15} />
                {busy ? "正在保存…" : "保存"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </div>
  );
}
