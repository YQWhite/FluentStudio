import { useEffect, useRef, useState } from "react";
import { isTimeout, sideColor } from "../hud/identity";
import { Presence, RollingNumber } from "../hud/motion";
import { useMatch, useSettings, useTeams, gsiStore } from "../state/store";
import type { Settings, Team } from "../types";
import { BombAction } from "./BombAction";
import { C4Icon, c4Color } from "./C4Icon";
import "../styles/scoreboard-motion.css";
import { BombClock } from "../../shared/bomb-clock.mjs";
import { canvasMatchOutcome, createCanvasLogicContext, resolveNodeVisibility } from '../../shared/canvas-logic.mjs';
import '../styles/scoreboard-gg.css';
import { currentMapScore, isVetoBan, mapScoreView, normalizeMapName, resolveSeriesScore, resolveVetoRows } from "../../shared/map-series.mjs";
import "../styles/map-series.css";
import { useSeriesCarousel } from '../hud/series-carousel';
import { SERIES_VISIBLE_COUNT } from '../../shared/series-carousel.mjs';
import { overtimeTarget } from '../../shared/round-display.mjs';
import { StreakFlow } from './StreakFlow';
import { TechnicalPauseClock } from './TechnicalPauseClock';
type BombVisual = {
  round: string;
  state: "planting" | "planted" | "defusing" | "defused";
  plantProgress: number;
  defuseProgress: number;
  defuseDuration: number;
  actionEndsAt: number;
  explosionEndsAt: number;
  explosionDuration: number;
};
const clampProgress = (value: number) => Math.min(1, Math.max(0, value));
export function TeamMark({ team }: { team: Team }) {
  return team.logo ? (
    <img className="team-mark" src={team.logo} alt={team.short} />
  ) : (
    <b className="team-monogram">{team.short}</b>
  );
}
export function SeriesPips({ value }: { value: number }) {
  const settings = useSettings();
  const count = Math.ceil(settings.matchRules.bestOf / 2);
  const wins = Math.max(0, Math.min(count, value));
  return (
    <span className="series-pips" data-total={count}>
      {Array.from({ length: count }, (_, i) => (
        <i key={i} className={i < wins ? "won" : ""} />
      ))}
    </span>
  );
}
// 用 GSI 的采样时间推算包间倒计时，暂停期间保持包内读数。
export function Scoreboard({ roundBannerVisible = false }: { roundBannerVisible?: boolean } = {}) {
  const m = useMatch(),
    s = useSettings(),
    teams = useTeams();
  const liveScore = currentMapScore(s, m);
  const scoreA = m.roundDisplayScore?.A ?? liveScore[0];
  const scoreB = m.roundDisplayScore?.B ?? liveScore[1];
  const series = resolveSeriesScore(s, m);
  const [, redrawClock] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => redrawClock((tick) => tick + 1), 100);
    return () => clearInterval(timer);
  }, []);
  const now = Date.now();
  const bomb = ["planted", "defusing"].includes(m.bomb?.state || ""),
    paused = isTimeout(m.phase);
  const countdown = Math.max(
    0,
    (bomb ? m.bomb!.countdown : m.countdown) -
      (paused ? 0 : (now - m.clockAt) / 1000),
  );
  const clock = `${Math.floor(countdown / 60)}:${Math.floor(countdown % 60)
    .toString()
    .padStart(2, "0")}`;
  const logicContext = createCanvasLogicContext({settings:s,match:m,gsi:gsiStore.get(),layer:new URLSearchParams(location.search).get('layer')||'all'});
  const gg = resolveNodeVisibility('scoreboard.gg', logicContext), outcome = canvasMatchOutcome(s,m,gsiStore.get());
  const a = teams.A,
    b = teams.B,
    aliveA = m.players.filter((p) => p.team === a.side && p.hp > 0).length,
    aliveB = m.players.filter((p) => p.team === b.side && p.hp > 0).length;
  const [aliveVisible, setAliveVisible] = useState(false);
  const previousAlive = useRef({ round: "", counts: "", ready: false });
  const aliveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const roundKey = `${m.map}:${m.round}:${a.side}:${b.side}`;
  const bombRoundKey = `${m.map}:${m.round}`;
  const counts = `${aliveA}:${aliveB}`;
  const combat =
    ["live", "bomb", "defuse"].includes(m.phase) && m.roundState !== "over";
  const target = overtimeTarget(s.matchRules, m);
  const [bannerLeaving, setBannerLeaving] = useState(roundBannerVisible);
  useEffect(() => {
    if (roundBannerVisible) {
      setBannerLeaving(true);
      return;
    }
    const timer = setTimeout(() => setBannerLeaving(false), 450);
    return () => clearTimeout(timer);
  }, [roundBannerVisible]);
  // 等待回合胜负横幅退场后再展示加时提示，避免两层画面同时出现。
  const overtimeVisible = target !== null && !outcome.gameOver && !gg && !roundBannerVisible && !bannerLeaving &&
    m.roundState !== "over" && (combat || m.phase === "freezetime") &&
    (s.broadcast.overtimePersistent || (m.phase === "freezetime" && countdown <= s.broadcast.overtimeIntroSeconds)) &&
    resolveNodeVisibility('scoreboard.overtime', logicContext);
  useEffect(() => {
    const previous = previousAlive.current;
    if (
      previous.round !== roundKey ||
      !previous.ready ||
      !combat ||
      !m.players.length
    ) {
      clearTimeout(aliveTimer.current);
      setAliveVisible(false);
    } else if (previous.counts !== counts) {
      clearTimeout(aliveTimer.current);
      setAliveVisible(true);
      aliveTimer.current = setTimeout(() => setAliveVisible(false), 3500);
    }
    previousAlive.current = {
      round: roundKey,
      counts,
      ready: combat && m.players.length > 0,
    };
  }, [roundKey, counts, combat, m.players.length]);
  useEffect(() => () => clearTimeout(aliveTimer.current), []);
  const defuser = m.players.find((p) => p.id === m.bomb?.player);
  const heldBomb = useRef<BombVisual | null>(null);
  const explosionClock = useRef(new BombClock());
  const timedBomb = explosionClock.current.apply(m).bomb;
  const missingBombSince = useRef<number | null>(null);
  const staleDefusedPacket = useRef(false);
  const matchReset =
    m.round <= 0 ||
    ["waiting", "warmup"].includes(m.phase) ||
    (m.phase === "freezetime" && m.roundState !== "over");
  const terminal =
    m.roundState === "over" ||
    paused ||
    ["freezetime", "waiting", "warmup", "gameover", "intermission"].includes(
      m.phase,
    );
  const activeBomb =
    !terminal &&
    ["planting", "planted", "defusing"].includes(m.bomb?.state || "");
  if (heldBomb.current?.round !== bombRoundKey) {
    // A trailing success packet from the previous round must not relatch after
    // the round number advances. A later active bomb state arms success again.
    if (heldBomb.current?.state === "defused" && m.bomb?.state === "defused")
      staleDefusedPacket.current = true;
    heldBomb.current = null;
    missingBombSince.current = null;
  }
  if (m.bomb && m.bomb.state !== "defused") staleDefusedPacket.current = false;
  if (matchReset) {
    heldBomb.current = null;
    missingBombSince.current = null;
    staleDefusedPacket.current = m.bomb?.state === "defused";
  } else if (m.bomb?.state === "defused" && !staleDefusedPacket.current) {
    // Latch only an explicit success from GSI. A zero kit countdown, CT round
    // win or a missing bomb packet can also mean cancellation and are not proof.
    heldBomb.current = {
      round: bombRoundKey,
      state: "defused",
      plantProgress: 1,
      defuseProgress: 1,
      defuseDuration: heldBomb.current?.defuseDuration || 5,
      actionEndsAt: now,
      explosionEndsAt: now,
      explosionDuration: 40,
    };
    missingBombSince.current = null;
  } else if (heldBomb.current?.state === "defused") {
    // Keep the successful green tool through over/null packets until the next
    // round/map/reset; a late live snapshot cannot undo a confirmed defuse.
    missingBombSince.current = null;
  } else if (activeBomb && m.bomb) {
    const state = m.bomb.state as BombVisual["state"];
    const remaining = Math.max(
      0,
      m.bomb.countdown - Math.max(0, now - m.clockAt) / 1000,
    );
    const defuseDuration = defuser?.defuse ? 5 : 10;
    heldBomb.current = {
      round: bombRoundKey,
      state,
      plantProgress:
        state === "planting" ? clampProgress(1 - remaining / 3.2) : 1,
      defuseProgress:
        state === "defusing"
          ? clampProgress(1 - remaining / defuseDuration)
          : 0,
      defuseDuration,
      actionEndsAt: m.clockAt + m.bomb.countdown * 1000,
      explosionEndsAt: timedBomb?.explosionEndsAt || 0,
      explosionDuration: timedBomb?.explosionDuration || 40,
    };
    missingBombSince.current = null;
  } else if (terminal || m.bomb) {
    // Explicit carried/dropped/exploded states are cancellations, not gaps.
    heldBomb.current = null;
    missingBombSince.current = null;
  } else if (heldBomb.current) {
    missingBombSince.current ??= now;
    if (now - missingBombSince.current >= 180) heldBomb.current = null;
  }
  // Preserve the complete last visual during a brief null GSI packet, including
  // its colour and keypad step. Recreating only the state could flash solid red.
  const technicalPause = logicContext.state.defaultTechnicalPause === true;
  const visual = technicalPause ? null : heldBomb.current;
  const displayBomb = !!visual;
  const visualBombState = visual?.state || "";
  const planting = visualBombState === "planting";
  const installed =
    visualBombState === "planted" || visualBombState === "defusing";
  const actionRemaining = Math.max(
    0,
    ((visual?.actionEndsAt || now) - now) / 1000,
  );
  const explosionRemaining = Math.max(
    0,
    ((visual?.explosionEndsAt || now) - now) / 1000,
  );
  return (
    <div
      className="scoreboard"
      data-round-over={m.roundState === "over"}
      data-defusing={visualBombState === "defusing"}
      data-defused={visualBombState === "defused"}
      data-overtime-visible={overtimeVisible}
      style={
        {
          "--a": sideColor(s, a.side),
          "--b": sideColor(s, b.side),
          "--team-logo-a": a.color,
          "--team-logo-b": b.color,
        } as React.CSSProperties
      }
    >
      <div className="score-event broadcast-blue">
        <span>{s.event}</span>
        <img
          src="/assets/marks/fluent-tight.svg"
          className="event-emblem"
          alt="Fluent"
        />
        <span>{s.stage}</span>
      </div>
      <div className="score-main broadcast-blue">
        <div className="score-logo a">
          <TeamMark team={a} />
        </div>
        <SeriesPips value={series.A} />
        <b className="score-number a" data-win-streak={m.winStreak?.team==='A'?m.winStreak.wins:0} style={{'--streak-tone':sideColor(s,a.side)} as React.CSSProperties}>
          <StreakFlow visible={s.broadcast.winStreakFlames && m.winStreak?.team==='A' && m.winStreak.wins>=s.broadcast.winStreakThreshold} motion={s.broadcast.motion}/>
          <span className="score-value"><RollingNumber value={scoreA} /></span>
        </b>
        <div
          className={`score-clock ${displayBomb && !gg ? "bomb" : ""}`}
          data-bomb-state={visualBombState}
          data-phase={m.phase}
          data-technical-pause={technicalPause}
        >
          {technicalPause ? <TechnicalPauseClock /> : gg ? <div key={outcome.matchKey} className="score-gg" data-ui-node="scoreboard.gg" aria-label="GG"><span aria-hidden="true">G</span><span aria-hidden="true">G</span></div> : displayBomb ? (
            <span
              key={bombRoundKey}
              className="bomb-arrival"
              role="img"
              aria-label={
                visualBombState === "defused"
                  ? "炸弹已拆除"
                  : visualBombState === "defusing"
                    ? "正在拆除炸弹"
                    : planting
                      ? "正在安放炸弹"
                      : "炸弹已安放"
              }
            >
              <span className="bomb-pulse">
                <span className="bomb-sway">
                  <span
                    className="bomb-symbols"
                    data-defusing={visualBombState === "defusing"}
                    data-defused={visualBombState === "defused"}
                  >
                    <span className="bomb-symbol-c4">
                      <C4Icon
                        planting={planting}
                        progress={visual?.plantProgress || 0}
                      />
                    </span>
                    <span
                      className="bomb-defuse-icon"
                      aria-hidden="true"
                      style={{
                        color:
                          visualBombState === "defused"
                            ? "#70d58b"
                            : c4Color(1 - (visual?.defuseProgress || 0)),
                      }}
                    />
                  </span>
                </span>
              </span>
            </span>
          ) : (
            <>
              <small>
                {paused
                  ? "TIMEOUT"
                  : m.phase === "freezetime"
                    ? "FREEZE TIME"
                    : `ROUND ${m.round}`}
              </small>
              <strong
                key={m.phase === "freezetime" ? `freeze:${clock}` : "clock"}
                className={
                  m.phase === "freezetime" ? "freeze-digit" : undefined
                }
              >
                {clock}
              </strong>
            </>
          )}
        </div>
        <b className="score-number b" data-win-streak={m.winStreak?.team==='B'?m.winStreak.wins:0} style={{'--streak-tone':sideColor(s,b.side)} as React.CSSProperties}>
          <StreakFlow visible={s.broadcast.winStreakFlames && m.winStreak?.team==='B' && m.winStreak.wins>=s.broadcast.winStreakThreshold} motion={s.broadcast.motion}/>
          <span className="score-value"><RollingNumber value={scoreB} /></span>
        </b>
        <SeriesPips value={series.B} />
        <div className="score-logo b">
          <TeamMark team={b} />
        </div>
        <span className="side-marker a" />
        <span className="side-marker b" />
      </div>
      {installed && !!visual?.explosionEndsAt && (
        <div
          className="bomb-countdown"
          role="progressbar"
          aria-label="炸弹爆炸倒计时"
          aria-valuemin={0}
          aria-valuemax={visual.explosionDuration}
          aria-valuenow={Math.round(explosionRemaining)}
        >
          <span
            style={{
              transform: `scaleX(${Math.min(1, explosionRemaining / visual.explosionDuration)})`,
            }}
          />
        </div>
      )}
      {visualBombState === "defusing" && (
        <BombAction
          remaining={actionRemaining}
          duration={visual?.defuseDuration || 10}
        />
      )}
      <Presence visible={overtimeVisible} className="score-overtime broadcast-blue" duration={180}>
        <div className="score-overtime-copy" aria-label={`Overtime, first to ${target}`}>
          <strong>OVERTIME</strong><span>FIRST TO {target}</span>
        </div>
      </Presence>
      <Presence
        visible={aliveVisible && combat}
        className={`alive-counter ${Math.min(aliveA, aliveB) === 1 ? "clutch" : ""}`}
      >
        <div style={{ color: sideColor(s, a.side) }}>
          <RollingNumber value={aliveA} />
        </div>
        <small>VS</small>
        <div style={{ color: sideColor(s, b.side) }}>
          <RollingNumber value={aliveB} />
        </div>
      </Presence>
    </div>
  );
}
export function SeriesBar() {
  const s = useSettings(),
    m = useMatch();
  const vetoRows: Settings["veto"] = resolveVetoRows(s, m);
  const rows = vetoRows.filter((row) => !isVetoBan(row));
  const strip = useRef<HTMLDivElement>(null);
  // 切图或 BP 顺序、选图方变化时重置轮播。比分更新沿用当前播放位置。
  const resetKey = JSON.stringify([normalizeMapName(m.map), rows.map(row => [normalizeMapName(row.map), row.pickerKey || row.picker])]);
  const carousel = useSeriesCarousel(strip, rows.length, resetKey, s.broadcast.motion);
  return (
    <div ref={strip} className="veto-strip" data-count={rows.length} data-carousel={rows.length > SERIES_VISIBLE_COUNT} data-carousel-index={carousel.index} data-carousel-direction={carousel.direction}>
      {rows.map((v, i) => {
        const view = mapScoreView(v, s.teams);
        const chosen =
          view.picker === "A" || view.picker === "B"
            ? s.teams[view.picker as "A" | "B"]
            : null;
        return (
          <div
            key={i}
            className={`veto-item ${v.state}`}
            data-map={normalizeMapName(v.map)}
            data-picker={view.picker || "unknown"}
            aria-current={v.state === "live" ? "true" : undefined}
          >
            {chosen?.logo ? (
              <img
                className="veto-logo"
                src={chosen.logo}
                alt={chosen.short}
                style={{ backgroundColor: chosen.color }}
              />
            ) : (
              <span className="veto-order">
                {String(i + 1).padStart(2, "0")}
              </span>
            )}
            <strong>{v.map.toUpperCase()}</strong>
            {view.score ? (
              <small data-result={view.result}>{view.score}</small>
            ) : (
              <span className="map-next">▶</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
