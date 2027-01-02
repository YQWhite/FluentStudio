import { useEffect, useRef, useState } from "react";
import { sideColor } from "../hud/identity";
import { Presence, RollingNumber } from "../hud/motion";
import { useMatch, useSettings, useTeams } from "../state/store";
import type { Team } from "../types";
import { BombAction } from "./BombAction";
import { C4Icon, c4Color } from "./C4Icon";
import "../styles/scoreboard-motion.css";
import { isVisible, programFor } from '../hud/program';
import '../styles/scoreboard-gg.css';
import "../styles/map-series.css";
import { useSeriesCarousel } from '../hud/series-carousel';
import { SERIES_VISIBLE_COUNT } from '../../shared/series-carousel.mjs';

import { StreakFlow } from './StreakFlow';
import { TechnicalPauseClock } from './TechnicalPauseClock';
const clampProgress = (value: number) => Math.min(1, Math.max(0, value));
export function TeamMark({ team }: { team: Team }) {
  return team.logo ? (
    <img className="team-mark" src={team.logo} alt={team.short} />
  ) : (
    <b className="team-monogram">{team.short}</b>
  );
}
export function SeriesPips({ value }: { value: number }) {
  const count = programFor(useMatch())?.scoreboard.needed ?? 0;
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
  const program = programFor(m);
  const board = program?.scoreboard;
  const scoreA = board?.A ?? 0, scoreB = board?.B ?? 0;
  const series = board?.series ?? { A: 0, B: 0 };
  const [, redrawClock] = useState(0);
  useEffect(() => {
    if (!program?.state.connected || program.state.timeout) return;
    const timer = setInterval(() => {
      if (!document.hidden) redrawClock((tick) => tick + 1);
    }, 100);
    return () => clearInterval(timer);
  }, [program?.state.connected, program?.state.timeout]);
  const now = Date.now();
  const bomb = ["planted", "defusing"].includes(m.bomb?.state || ""),
    paused = !!program?.state.timeout;
  const countdown = Math.max(
    0,
    (bomb ? m.bomb!.countdown : m.countdown) -
      (paused ? 0 : (now - m.clockAt) / 1000),
  );
  const clock = `${Math.floor(countdown / 60)}:${Math.floor(countdown % 60)
    .toString()
    .padStart(2, "0")}`;
  const layer = new URLSearchParams(location.search).get('layer') || 'all';
  const gg = isVisible(program, 'scoreboard.gg', layer), outcome = program?.outcome;
  const a = teams.A, b = teams.B, aliveA = board?.aliveA ?? 0, aliveB = board?.aliveB ?? 0;
  const [aliveVisible, setAliveVisible] = useState(false);
  const previousAlive = useRef({ round: "", counts: "", ready: false });
  const aliveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const roundKey = `${m.map}:${m.round}:${a.side}:${b.side}`;
  const bombRoundKey = `${m.map}:${m.round}`;
  const counts = `${aliveA}:${aliveB}`;
  const combat = !!board?.combat, target = board?.target ?? null;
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
  const overtimeVisible = target !== null && !outcome?.gameOver && !gg && !roundBannerVisible && !bannerLeaving &&
    m.roundState !== "over" && (combat || m.phase === "freezetime") &&
    (s.broadcast.overtimePersistent || (m.phase === "freezetime" && countdown <= s.broadcast.overtimeIntroSeconds)) &&
    isVisible(program, 'scoreboard.overtime', layer);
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
  const technicalPause = program?.state.defaultTechnicalPause === true;
  const visual = technicalPause ? null : program?.bomb;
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
          {technicalPause ? <TechnicalPauseClock /> : gg ? <div key={outcome?.matchKey} className="score-gg" data-ui-node="scoreboard.gg" aria-label="GG"><span aria-hidden="true">G</span><span aria-hidden="true">G</span></div> : displayBomb ? (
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
                        progress={planting ? clampProgress(1 - actionRemaining / 3.2) : 1}
                      />
                    </span>
                    <span
                      className="bomb-defuse-icon"
                      aria-hidden="true"
                      style={{
                        color:
                          visualBombState === "defused"
                            ? "#70d58b"
                            : c4Color(clampProgress(actionRemaining / (visual?.defuseDuration || 10))),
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
  const board = programFor(m)?.scoreboard;
  const rows = board?.rows ?? [], resetKey = board?.resetKey ?? '';
  const strip = useRef<HTMLDivElement>(null);
  const carousel = useSeriesCarousel(strip, rows.length, resetKey, s.broadcast.motion);
  return (
    <div ref={strip} className="veto-strip" data-count={rows.length} data-carousel={rows.length > SERIES_VISIBLE_COUNT} data-carousel-index={carousel.index} data-carousel-direction={carousel.direction}>
      {rows.map((v, i) => {
        const view = v;
        const chosen =
          view.picker === "A" || view.picker === "B"
            ? s.teams[view.picker as "A" | "B"]
            : null;
        return (
          <div
            key={i}
            className={`veto-item ${v.state}`}
            data-map={v.key}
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
