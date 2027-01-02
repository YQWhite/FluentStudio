import { useCallback, useEffect, useState } from "react";
import { api } from "../state/store";
import type { Settings } from "../types";
import "../styles/tournaments.css";

export interface TournamentState {
  active: null | {
    kind: string;
    tournamentId?: string;
    matchId: string;
    streamId?: string;
    event?: string;
    teamA?: string;
    teamB?: string;
    loadedAt: number;
  };
  next: null | { tournamentId: string; matchId: string };
  pendingSelection: null | { tournamentId: string; matchId: string };
  busy: boolean;
  warnings: string[];
  error: string;
  matchActive: boolean;
}
export function useTournamentState() {
  const [state, setState] = useState<TournamentState | null>(null),
    [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const value = await api<TournamentState>("tournaments");
    setState(value);
    return value;
  }, []);
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const value = await api<TournamentState>("tournaments");
        if (active) {
          setState(value);
          setError("");
        }
      } catch (issue) {
        if (active)
          setError(
            issue instanceof Error ? issue.message : "无法读取锦标赛状态",
          );
      }
    };
    void poll();
    const timer = setInterval(poll, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  return { state, setState, refresh, error };
}
export function TournamentStatus({
  settings,
  state,
  onOpen,
  onLoad,
  disabled = false,
  compact = false,
}: {
  settings: Settings;
  state: TournamentState | null;
  onOpen: () => void;
  onLoad?: (tournamentId: string, matchId: string) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const active = state?.active;
  const cup = settings.tournaments?.items.find(
    (item) => item.id === state?.next?.tournamentId,
  );
  const next = cup?.matches.find((item) => item.id === state?.next?.matchId);
  const label = next
    ? `${cup?.teams.find((team) => team.id === next.teamAId)?.name || "待定"} vs ${cup?.teams.find((team) => team.id === next.teamBId)?.name || "待定"}`
    : "";
  return (
    <section className={`tournament-status${compact ? " tournament-status-compact" : ""}`} aria-label="当前已加载比赛">
      <div>
        {!compact && <small>{active ? "当前已加载" : "比赛加载"}</small>}
        <strong>
          {active?.teamA && active?.teamB
            ? `${active.teamA} vs ${active.teamB}`
            : active?.matchId || "尚未加载比赛"}
        </strong>
        <span>
          {active
            ? [
                ...(compact ? [] : [active.event, active.matchId]),
                state?.matchActive ? "比赛进行中" : "已就绪",
              ]
                .filter(Boolean)
                .join(" · ")
            : compact ? "等待从锦标赛加载比赛。" : "在锦标赛中选择一场比赛，一键应用配置。"}
        </span>
      </div>
      {next && (
        <div className="tournament-status-next">
          <small>即将进行</small>
          <strong>{label}</strong>
          <span>
            {next.id}
            {next.scheduledAt
              ? " · " + new Date(next.scheduledAt).toLocaleString()
              : ""}
          </span>
        </div>
      )}
      <div className="tournament-status-actions">
        {next && onLoad && (
          <button
            className="button secondary"
            disabled={
              disabled || state?.matchActive || !next.teamAId || !next.teamBId
            }
            onClick={() => onLoad(cup!.id, next.id)}
          >
            加载下一场
          </button>
        )}
        <button className="button secondary" onClick={onOpen}>
          锦标赛管理
        </button>
      </div>
    </section>
  );
}
export default function CurrentTournament({
  settings,
  onOpen,
  readOnly = false,
  compact = false,
}: {
  settings: Settings;
  onOpen: () => void;
  readOnly?: boolean;
  compact?: boolean;
}) {
  const { state, refresh } = useTournamentState();
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function load(tournamentId: string, matchId: string) {
    setBusy(true);
    setError("");
    try {
      await api(
        `tournaments/${encodeURIComponent(tournamentId)}/load`,
        "POST",
        { matchId },
      );
      await refresh();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "无法加载下一场");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <TournamentStatus
        settings={settings}
        state={state}
        onOpen={onOpen}
        onLoad={load}
        disabled={readOnly || busy}
        compact={compact}
      />
      {error && (
        <p className="tournament-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
