import { Shield, Infinity as InfinityIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { identity, lossBonus, sideColor } from "../hud/identity";
import { useMatch, useSettings, useTeams, useVoice } from "../state/store";
import { timeoutCoach } from '../../shared/voice.mjs';
import type { Player, Side } from "../types";
import {
  selectEquipmentWeapons,
  sortRosterGrenades,
  WeaponIcon,
} from "./Roster";
import { SeriesPips, TeamMark } from "./Scoreboard";
import "../styles/timeout-details.css";
import "../styles/equipment.css";
export function TimeoutBoard({
  side: timeoutSide,
  technical,
  countdown,
  clockAt,
}: {
  side: Side | null;
  technical: boolean;
  countdown: number;
  clockAt: number;
}) {
  const m = useMatch(),
    s = useSettings(),
    teams = useTeams();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!timeoutSide) return;
    const t = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(t);
  }, [timeoutSide]);
  const team = Object.values(teams).find((t) => t.side === timeoutSide);
  const remaining = timeoutSide ? m.teamStats[timeoutSide].timeouts : null;
  const seconds = Math.max(
    0,
    Math.ceil(countdown - Math.max(0, now - clockAt) / 1000),
  );
  // 存在存活选手且其装备价值均已采样时才汇总。空阵容和采样缺失都显示未知。
  const info = (side: Side) => {
    const stats = m.teamStats[side];
    const alive = m.players.filter((p) => p.team === side && p.hp > 0);
    return {
      equip:
        alive.length && alive.every((p) => p.equipValue !== null)
          ? alive.reduce((n, p) => n + (p.equipValue || 0), 0)
          : null,
      loss: lossBonus(stats.losses),
      timeouts: stats.timeouts,
    };
  };
  const A = info(teams.A.side),
    B = info(teams.B.side);
  return (
    <>
      <div
        className="timeout-badge broadcast-blue"
        data-kind={timeoutSide ? "tactical" : technical ? "technical" : "unconfirmed"}
        data-side={timeoutSide || "neutral"}
        style={
          {
            "--timeout-color": timeoutSide
              ? sideColor(s, timeoutSide)
              : "#10214d",
          } as React.CSSProperties
        }
      >
        <b>
          {timeoutSide ? (
            seconds
          ) : technical ? (
            <InfinityIcon aria-label="不限时" size={42} />
          ) : "—"}
        </b>
        <div>
          <strong>{timeoutSide ? "TIMEOUT" : technical ? "TECHNICAL" : "PAUSED"}</strong>
          {(timeoutSide || technical) && (
            <span>{remaining === null ? "PAUSED" : `${Math.max(0, 3 - remaining)}/3`}</span>
          )}
        </div>
        {team && <TeamMark team={team} />}
        <i
          style={{
            background: timeoutSide ? sideColor(s, timeoutSide) : "#fff",
          }}
        />
      </div>
      {(["A", "B"] as const).map((key) => {
        const coach = timeoutCoach(s, key);
        return (
        <div
          key={key}
          className={`coach-label ${key === "A" ? "left" : "right"}`}
          style={
            { "--team": sideColor(s, teams[key].side) } as React.CSSProperties
          }
        >
          <span>COACH</span>
          <div>
            <VoiceState steamId={coach?.steamId || ''} teamKey={key} size={34} />
            {coach?.avatar && (
              <img src={coach.avatar} alt="" />
            )}
            <strong>{coach?.name || '—'}</strong>
          </div>
        </div>
      ); })}
      <div className="economy-summary broadcast-blue">
        <Stat
          title="EQUIPMENT VALUE"
          value={A.equip}
          color={sideColor(s, teams.A.side)}
        />
        <Stat
          title="LOSS BONUS"
          value={A.loss}
          color={sideColor(s, teams.A.side)}
        />
        <Timeouts count={A.timeouts} color={sideColor(s, teams.A.side)} />
        <div className="economy-match">
          <TeamMark team={teams.A} />
          <strong>{teams.A.short}</strong>
          <SeriesPips value={teams.A.series} />
          <b>{m.score[teams.A.side]}</b>
          <small>VS</small>
          <b>{m.score[teams.B.side]}</b>
          <SeriesPips value={teams.B.series} />
          <strong>{teams.B.short}</strong>
          <TeamMark team={teams.B} />
        </div>
        <Timeouts count={B.timeouts} color={sideColor(s, teams.B.side)} />
        <Stat
          title="LOSS BONUS"
          value={B.loss}
          color={sideColor(s, teams.B.side)}
        />
        <Stat
          title="EQUIPMENT VALUE"
          value={B.equip}
          color={sideColor(s, teams.B.side)}
        />
      </div>
      <div className="equipment-table left">
        {m.players
          .filter((p) => p.team === teams.A.side)
          .slice(0, 5)
          .map((p) => (
            <EquipmentRow key={p.id} player={p} />
          ))}
      </div>
      <div className="timeout-brand broadcast-blue">
        <img src="/assets/marks/fluent-white.svg" alt="Fluent" />
        <strong>{s.broadcast.brandText}</strong>
        <small>{s.broadcast.location}</small>
      </div>
      <div className="equipment-table right">
        {m.players
          .filter((p) => p.team === teams.B.side)
          .slice(0, 5)
          .map((p) => (
            <EquipmentRow key={p.id} player={p} />
          ))}
      </div>
    </>
  );
}
function Stat({
  title,
  value,
  color,
}: {
  title: string;
  value: number | null;
  color: string;
}) {
  return (
    <div className="economy-stat">
      <span>{title}</span>
      <b style={{ color }}>
        {value === null ? (
          "—"
        ) : (
          <>
            <i>$</i>
            {value.toLocaleString()}
          </>
        )}
      </b>
    </div>
  );
}
function Timeouts({ count, color }: { count: number | null; color: string }) {
  return (
    <div className="economy-timeouts">
      <span>TIMEOUTS REMAINING</span>
      <div>
        {count === null ? (
          <small>—</small>
        ) : (
          Array.from({ length: 3 }, (_, i) => (
            <i
              key={i}
              style={{ background: i < count ? color : "#ffffff30" }}
            />
          ))
        )}
      </div>
    </div>
  );
}
function EquipmentRow({ player: p }: { player: Player }) {
  const s = useSettings(),
    who = identity(s, p);
  const { primary, secondary } = selectEquipmentWeapons(p.weapons);
  return (
    <div
      className="equipment-row"
      data-steamid={p.id}
      style={{ "--team": sideColor(s, p.team) } as React.CSSProperties}
    >
      <VoiceState steamId={p.id} side={p.team} size={26} />
      <div className="equipment-identity">
        <img src={who.avatar} alt="" />
        <strong>{who.name}</strong>
      </div>
      <div className="equipment-weapons">
        <span
          className="equipment-slot equipment-armor"
          data-empty={p.armor <= 0}
        >
          {p.armor > 0 && <Shield size={20} />}
        </span>
        <span className="equipment-slot equipment-grenades">
          {sortRosterGrenades(p.weapons)
            .slice(0, 4)
            .map((w, i) => (
              <WeaponIcon key={i} name={w.name} />
            ))}
        </span>
        <span
          className="equipment-slot equipment-primary"
          data-empty={!primary}
        >
          {primary && <WeaponIcon name={primary.name} className="table-gun" />}
        </span>
        <span
          className="equipment-slot equipment-secondary"
          data-empty={!secondary}
        >
          {secondary && (
            <WeaponIcon name={secondary.name} className="table-gun" />
          )}
        </span>
      </div>
      <b className="equipment-money">${p.money.toLocaleString()}</b>
    </div>
  );
}

function VoiceState({ steamId, teamKey, side, size }: { steamId: string; teamKey?: 'A' | 'B'; side?: Side; size: number }) {
  const voices = useVoice(), teams = useTeams();
  const voice = voices[steamId];
  const speaking = voice?.speaking === true && (teamKey ? voice.team === teamKey : teams[voice.team]?.side === side);
  return (
    <span
      className="voice-state"
      data-speaking={speaking}
      title={speaking ? '正在说话' : '未检测到发言'}
      aria-label={speaking ? '正在说话' : '未检测到发言'}
    >
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path
          d="M14.5 4.6a1.7 1.7 0 0 1 2.8 1.3v20.2a1.7 1.7 0 0 1-2.8 1.3L7.8 22H4.5A2.5 2.5 0 0 1 2 19.5v-7A2.5 2.5 0 0 1 4.5 10h3.3z"
          fill="currentColor"
        />
        {speaking ? (
          <g stroke="currentColor" strokeWidth="2.7" strokeLinecap="round">
            <path d="M21.4 10.1a9 9 0 0 1 0 11.8" />
            <path d="M25.4 6.3a14.5 14.5 0 0 1 0 19.4" />
          </g>
        ) : (
          <path d="m22.2 12.5 7 7m0-7-7 7" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        )}
      </svg>
    </span>
  );
}
