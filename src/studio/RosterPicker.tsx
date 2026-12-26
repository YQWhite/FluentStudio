import { InputGroup, InputGroupInput, InputGroupAddon } from '@/components/ui/input-group';
import { Input } from '@/components/ui/input';
import { ArrowDown, ArrowUp, Search, UserRound, X } from "lucide-react";
import { useState } from "react";
import type { PoolPlayer } from "../types";
import "../styles/roster-picker.css";

export default function RosterPicker({
  players,
  value,
  onChange,
  label = "绑定选手",
  disabled = false,
}: {
  players: PoolPlayer[];
  value: string[];
  onChange: (ids: string[]) => void;
  label?: string;
  disabled?: boolean;
}) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const visible = players.filter((p) =>
    `${p.name} ${p.realName} ${p.steamId}`.toLowerCase().includes(query),
  );
  const move = (index: number, delta: number) => {
    const next = [...value];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    onChange(next);
  };
  return (
    <section className="lineup-picker" aria-label={label}>
      <header>
        <strong>{label}</strong>
        <span>{value.length} / 10 人</span>
      </header>
      {!!value.length && (
        <ol className="lineup-selected">
          {value.map((id, index) => {
            const player = players.find((p) => p.steamId === id);
            return (
              <li key={id} data-player-id={id}>
                <b>{index + 1}</b>
                <span title={id}>
                  {player?.name || id}
                  <small>{index < 5 ? "首发" : "替补"}</small>
                </span>
                <button
                  type="button"
                  disabled={disabled || index === 0}
                  aria-label={`上移选手 ${id}`}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp size={12} />
                </button>
                <button
                  type="button"
                  disabled={disabled || index === value.length - 1}
                  aria-label={`下移选手 ${id}`}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown size={12} />
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`移除选手 ${id}`}
                  onClick={() => onChange(value.filter((x) => x !== id))}
                >
                  <X size={12} />
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <InputGroup className="lineup-search">
        <InputGroupAddon><Search size={14} /></InputGroupAddon>
        <InputGroupInput
          aria-label={`${label}搜索`}
          placeholder="搜索昵称 / SteamID"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </InputGroup>
      <div className="roster-picker lineup-candidates">
        {visible.map((p) => (
          <label key={p.steamId}>
            <input
              type="checkbox"
              checked={value.includes(p.steamId)}
              disabled={
                disabled || (value.length >= 10 && !value.includes(p.steamId))
              }
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...value, p.steamId]
                    : value.filter((id) => id !== p.steamId),
                )
              }
            />
            <i>
              {p.avatar ? (
                <img src={p.avatar} alt="" />
              ) : (
                <UserRound size={19} />
              )}
            </i>
            <span>
              {p.name}
              <code>{p.steamId}</code>
            </span>
          </label>
        ))}
        {!visible.length && (
          <p className="hint">
            {players.length
              ? "没有匹配的选手。"
              : "选手池为空，请先添加选手或从当前 GSI 收录。"}
          </p>
        )}
      </div>
      <p className="hint">
        以 SteamID64 绑定；前 5 人为首发，其余为替补。用箭头调整顺序。
      </p>
    </section>
  );
}
