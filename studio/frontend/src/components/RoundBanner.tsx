import { useEffect, useState } from "react";
import { identity, sideColor } from "../hud/identity";
import { Presence } from "../hud/motion";
import { useMatch, useSettings, useTeams } from "../state/store";
import { TeamMark } from "./Scoreboard";
import "../styles/broadcast-panels.css";
// 先展示回合胜方，再延迟揭示选手表现。回合或胜方变化时重新开始这段展示。
export function RoundBanner({visible:override}:{visible?:boolean} = {}) {
  const m = useMatch(),
    s = useSettings(),
    teams = useTeams();
  const [impact, setImpact] = useState(false);
  const visible = (override ?? m.roundState === "over") && !!m.winner;
  useEffect(() => {
    setImpact(false);
    if (!visible) return;
    const timer = setTimeout(() => setImpact(true), 1900);
    return () => clearTimeout(timer);
  }, [visible, m.round, m.winner]);
  const slot = teams.A.side === m.winner ? "A" : "B";
  const team = m.winner ? teams[slot] : undefined;
  const player = m.players
    .filter((p) => p.team === m.winner)
    .sort((a, b) => b.roundKills - a.roundKills || b.damage - a.damage)[0];
  const opponent = team?.side === "CT" ? "T" : "CT";
  const score = team ? m.roundDisplayScore?.[slot] ?? m.score[team.side] : 0;
  const opponentScore = team ? m.roundDisplayScore?.[slot === "A" ? "B" : "A"] ?? m.score[opponent] : 0;
  const playerIdentity = player ? identity(s, player) : null;
  return (
    <Presence visible={visible} className="round-result" duration={450}>
      <div
        className={`winner-panel ${impact ? "show-impact" : ""}`}
        style={
          {
            "--team": team ? sideColor(s, team.side) : "#fff",
          } as React.CSSProperties
        }
      >
        <i className="winner-sweep" />
        {team && (
          <>
            <div className="winner-team">
              <header className="winner-heading">
                <span>ROUND {String(m.round).padStart(2, "0")}</span>
                <b>ROUND WINNER</b>
              </header>
              <section className="winner-team-body">
                <span className="winner-mark">
                  <TeamMark team={team} />
                </span>
                <div className="winner-copy">
                  <strong title={team.name}>{team.short}</strong>
                  <span title={team.name}>{team.name}</span>
                </div>
                <div
                  className="winner-score"
                  aria-label={`${team.name} ${score} : ${opponentScore}`}
                >
                  <b>{score}</b>
                  <span className="score-separator">:</span>
                  <span className="score-opponent">{opponentScore}</span>
                </div>
              </section>
            </div>
            {player && playerIdentity && (
              <div className="winner-impact" data-steamid={player.id}>
                <header className="winner-heading">
                  <span>ROUND IMPACT</span>
                  <b>ROUND {String(m.round).padStart(2, "0")}</b>
                </header>
                <section className="winner-impact-body">
                  <img
                    className="impact-portrait"
                    src={playerIdentity.avatar}
                    alt=""
                  />
                  <div className="impact-copy">
                    <strong title={playerIdentity.name}>
                      {playerIdentity.name}
                    </strong>
                    <span>{team.short}</span>
                  </div>
                  <div className="impact-stats">
                    <div>
                      <b>{player.roundKills}</b>
                      <span>KILLS</span>
                    </div>
                    <div>
                      <b>{player.damage}</b>
                      <span>DAMAGE</span>
                    </div>
                  </div>
                </section>
              </div>
            )}
          </>
        )}
      </div>
    </Presence>
  );
}
