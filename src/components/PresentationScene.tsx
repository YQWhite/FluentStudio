import { identity, sideColor } from "../hud/identity";
import { useMatch, useSettings, useTeams } from "../state/store";
import { TeamMark } from "./Scoreboard";
// 阵容介绍优先使用赛前配置的队伍名单，未配置名单时才按实时阵营取人。
export function PresentationScene() {
  const s = useSettings(),
    m = useMatch(),
    teams = useTeams();
  return (
    <div
      className={`presentation-scene broadcast-blue scene-${s.broadcast.scene}`}
    >
      <div className="scene-contours" />
      <header>
        <img src="/assets/marks/fluent-white.svg" alt="Fluent" />
        <span>{s.event}</span>
        <b>{s.stage}</b>
      </header>
      <div className="scene-title">
        <span>{s.broadcast.location}</span>
        <strong>{s.broadcast.title}</strong>
        <p>{s.broadcast.subtitle}</p>
      </div>
      <div className="scene-teams">
        {(["A", "B"] as const).map((key) => {
          const team = teams[key],
            players = team.roster?.length
              ? team.roster
                  .slice(0, 5)
                  .map((id) => {
                    const p = s.library.players.find((p) => p.steamId === id);
                    return p ? { id, name: p.name, avatar: p.avatar } : null;
                  })
                  .filter(
                    (p): p is { id: string; name: string; avatar: string } =>
                      p !== null,
                  )
              : m.players
                  .filter((p) => p.team === team.side)
                  .slice(0, 5)
                  .map((p) => ({ id: p.id, ...identity(s, p) }));
          return (
            <section
              key={key}
              style={
                { "--team": sideColor(s, team.side) } as React.CSSProperties
              }
            >
              <div className="scene-team-title">
                <TeamMark team={team} />
                <strong>{team.name}</strong>
              </div>
              {s.broadcast.scene === "lineup" && (
                <div className="lineup-players">
                  {players.map((p, i) => (
                    <div
                      key={p.id}
                      data-steamid={p.id}
                      style={
                        { "--delay": `${i * 70}ms` } as React.CSSProperties
                      }
                    >
                      {p.avatar && <img src={p.avatar} alt="" />}
                      <strong>{p.name}</strong>
                    </div>
                  ))}
                  <span className="lineup-note">
                    {players.length ? "" : "先在战队池关联 SteamID 阵容"}
                  </span>
                </div>
              )}
            </section>
          );
        })}
      </div>
      <footer>
        <span>FLUENT OBSERVER</span>
        <img src="/assets/marks/fluent-white.svg" alt="" />
        <span>{s.broadcast.location}</span>
      </footer>
    </div>
  );
}
