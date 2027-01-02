import { Input } from '@/components/ui/input';
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import maps from "../../../shared/maps.json";
import {
  isVetoBan,
  normalizeMapName,
  pickerFor,

} from "../../../shared/map-series.mjs";
import type { Settings } from "../../types";
import { programFor } from "../../hud/program";
import { useMatch } from "../../state/store";
import { Card, Toggle } from "../controls";
import type { PanelContext } from "../types";
import "../../styles/map-veto.css";

type Veto = Settings["veto"][number];
const mapNames = Object.keys(maps).map((key) => {
  const name = key.replace(/^de_/, "");
  return name.charAt(0).toUpperCase() + name.slice(1);
});
const formatMap = (name: string) => name.replace(/^de_/i, "");

function MapScore({
  value,
  index,
  teams,
  onSave,
  first = "A",
  disabled = false,
  unconfirmed = false,
  onConfirm,
}: {
  value: string;
  index: number;
  teams: Settings["teams"];
  onSave: (value: string) => void;
  first?: "A" | "B";
  disabled?: boolean;
  unconfirmed?: boolean;
  onConfirm?: () => void;
}) {
  const [score, setScore] = useState(["", ""]);
  const [dirty, setDirty] = useState(false);
  const parsed = /^\s*(\d+)\s*[:：-]\s*(\d+)\s*$/.exec(value || "");
  useEffect(() => {
    const next = /^\s*(\d+)\s*[:：-]\s*(\d+)\s*$/.exec(value || "");
    setScore(next ? [next[1], next[2]] : ["", ""]);
    setDirty(false);
  }, [value]);
  // 离开两个比分框组成的区域后一起提交。两侧都留空表示清除手填比分。
  const commit = () => {
    if (!dirty || disabled) return;
    const next = score.every((part) => part === "")
      ? ""
      : score
          .map((part) => String(Math.max(0, Math.min(999, Number(part) || 0))))
          .join(" : ");
    if (next !== value) onSave(next);
    setDirty(false);
  };
  return (
    <div
      className="map-score-editor"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commit();
      }}
    >
      <span>
        比分 · {teams[first].short} : {teams[first === "A" ? "B" : "A"].short}
      </span>
      <div>
        {(first === "B" ? [1, 0] : [0, 1]).map((teamIndex) => (
          <label key={teamIndex}>
            <Input
              title={teamIndex === 0 ? teams.A.short : teams.B.short}
              aria-label={`地图 ${index + 1} 队伍 ${teamIndex === 0 ? "A" : "B"} 比分`}
              type="number"
              min={0}
              max={999}
              disabled={disabled}
              placeholder="—"
              value={score[teamIndex]}
              onChange={(e) => {
                setScore((current) =>
                  current.map((v, i) => (i === teamIndex ? e.target.value : v)),
                );
                setDirty(true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
            />
          </label>
        ))}
        <button
          type="button"
          className="map-score-clear"
          aria-label={`清除地图 ${index + 1} 比分`}
          disabled={disabled || (!value && score.every((part) => !part))}
          onClick={() => {
            setScore(["", ""]);
            setDirty(false);
            onSave("");
          }}
        >
          清空
        </button>
      </div>
      {disabled && <small>自动跟随顶栏</small>}
      {!disabled && unconfirmed && (
        <button className="map-score-clear" type="button" onClick={onConfirm}>
          确认此图结果
        </button>
      )}
      {value && !parsed && <small>保留原比分：{value}</small>}
    </div>
  );
}

export default function MapVetoEditor({ context }: { context: PanelContext }) {
  const { settings, save } = context;
  const { veto, teams, matchRules } = settings;
  const displayed = programFor(useMatch())?.scoreboard.bp;
  // 实时推导结果只用于显示，编辑始终基于原始 BP 设置，避免写回实时比分。
  const update = (index: number, patch: Partial<Veto>) =>
    save({
      veto: veto.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  const playable = veto.filter((row) => !isVetoBan(row)).length;
  const pickerValue = (row: Veto) => {
    const picker = pickerFor(row, teams);
    return isVetoBan(row) ? `ban-${picker}` : picker || "saved";
  };
  // 禁图和比赛图共享七条上限。补全时优先选尚未出现在 BP 序列里的地图。
  const append = (count: number, ban = false) => {
    const next = [...veto];
    for (let i = 0; i < count && next.length < 7; i++) {
      const map =
        mapNames.find(
          (name) =>
            !next.some(
              (row) => normalizeMapName(row.map) === normalizeMapName(name),
            ),
        ) || mapNames[next.length % mapNames.length];
      next.push({
        map,
        picker: ban ? `${teams.A.name} BAN` : "DECIDER",
        pickerKey: ban ? "A" : "decider",
        ...(ban ? { action: "ban" as const } : {}),
        score: "",
        state: "next",
      });
    }
    save({ veto: next });
  };
  const move = (index: number, offset: number) => {
    const next = [...veto];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    save({ veto: next });
  };
  return (
    <Card title="地图 BP 序列" kicker="MAP SERIES">
      <div className="map-veto-toolbar">
        <p>
          BO{matchRules.bestOf} · {playable} 张比赛地图 ·{" "}
          {veto.length - playable} 张禁图
        </p>
        <div>
          <button
            type="button"
            className="button secondary"
            disabled={playable >= matchRules.bestOf || veto.length >= 7}
            onClick={() => append(matchRules.bestOf - playable)}
          >
            补齐 BO{matchRules.bestOf} 地图
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={veto.length >= 7}
            onClick={() => append(1)}
          >
            <Plus size={14} /> 添加地图
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={veto.length >= 7}
            onClick={() => append(1, true)}
          >
            <Plus size={14} /> 添加禁图
          </button>
        </div>
      </div>
      <div className="map-score-sync">
        <Toggle
          label="自动同步当前地图比分"
          checked={settings.mapScoreSync}
          onChange={(value) => save({ mapScoreSync: value })}
        />
        <span>自动同步当前地图比分</span>
      </div>
      <p className="hint">
        按实际禁选顺序排列。全屏 BP 播出全部操作；雷达上方只显示选图和决胜图。
        自动同步开启时，顶栏按已确认的地图结果计算系列赛胜场。选图方比分排在前，决胜图按 A / B 排列。
      </p>
      <div className="map-veto-editor">
        {veto.map((row, index) => {
          const banned = isVetoBan(row);
          const current = displayed?.[index];
          const effective = current?.map === row.map ? { ...row, score: current.editorScore, state: current.state } : row;
          const automatic = current?.map === row.map && current.automatic;
          return (
            <div className="map-veto-row" data-ban={banned} key={index}>
              <span className="map-veto-number">
                {String(index + 1).padStart(2, "0")}
              </span>
              <label className="field">
                <span>地图</span>
                <select
                  aria-label={`地图 ${index + 1} 名称`}
                  value={row.map}
                  onChange={(e) => update(index, { map: e.target.value })}
                >
                  {!mapNames.includes(row.map) && (
                    <option value={row.map}>
                      {formatMap(row.map) || "未命名地图"} · 已保存
                    </option>
                  )}
                  {mapNames.map((map) => (
                    <option key={map} value={map}>
                      {map}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>操作 / 队伍</span>
                <select
                  aria-label={`地图 ${index + 1} 选择方`}
                  value={pickerValue(row)}
                  onChange={(e) => {
                    const choice = e.target.value;
                    if (choice === "saved") return;
                    const ban = choice.startsWith("ban-");
                    const key = choice.replace(/^ban-/, "") as
                      "A" | "B" | "decider";
                    update(index, {
                      action: ban ? "ban" : "pick",
                      pickerKey: key,
                      picker:
                        key === "decider"
                          ? "DECIDER"
                          : `${teams[key].name} ${ban ? "BAN" : "PICK"}`,
                    });
                  }}
                >
                  {pickerValue(row) === "saved" && (
                    <option value="saved">
                      {row.picker || "未指定"} · 已保存
                    </option>
                  )}
                  <option value="A">
                    PICK · {teams.A.short || teams.A.name}
                  </option>
                  <option value="B">
                    PICK · {teams.B.short || teams.B.name}
                  </option>
                  <option value="decider">DECIDER · 决胜图</option>
                  <option value="ban-A">
                    BAN · {teams.A.short || teams.A.name}
                  </option>
                  <option value="ban-B">
                    BAN · {teams.B.short || teams.B.name}
                  </option>
                </select>
              </label>
              {banned ? (
                <span className="map-veto-ban-note">禁图不计比分</span>
              ) : (
                <>
                  <label className="field">
                    <span>状态</span>
                    <select
                      aria-label={`地图 ${index + 1} 状态`}
                      value={effective.state}
                      disabled={!!automatic}
                      onChange={(e) =>
                        update(index, {
                          state: e.target.value,
                          resultKnown: e.target.value === "complete",
                        })
                      }
                    >
                      <option value="next">待开始</option>
                      <option value="live">进行中</option>
                      <option value="complete">已结束</option>
                    </select>
                  </label>
                  <MapScore
                    value={effective.score}
                    index={index}
                    teams={teams}
                    first={pickerFor(row, teams) === "B" ? "B" : "A"}
                    disabled={!!automatic}
                    unconfirmed={
                      row.state === "complete" && row.resultKnown === false
                    }
                    onConfirm={() => update(index, { resultKnown: true })}
                    onSave={(score) =>
                      update(index, {
                        score,
                        resultKnown: row.state === "complete",
                      })
                    }
                  />
                </>
              )}
              <div className="map-veto-actions">
                <button
                  type="button"
                  aria-label={`上移地图 ${index + 1}`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp size={15} />
                </button>
                <button
                  type="button"
                  aria-label={`下移地图 ${index + 1}`}
                  disabled={index === veto.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown size={15} />
                </button>
                <button
                  type="button"
                  aria-label={`删除地图 ${index + 1}`}
                  onClick={() =>
                    save({ veto: veto.filter((_, i) => i !== index) })
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {!veto.length && (
        <p className="hint">
          尚未配置地图，点击「补齐 BO{matchRules.bestOf} 地图」开始。
        </p>
      )}
      {playable > matchRules.bestOf && (
        <p className="hint">
          比赛地图多于 BO{matchRules.bestOf}，可将多余地图设为禁图或移除。
        </p>
      )}
      {veto.length === 7 && playable < matchRules.bestOf && (
        <p className="hint">已达到 7 张地图上限，可将部分禁图改为比赛地图。</p>
      )}
    </Card>
  );
}
