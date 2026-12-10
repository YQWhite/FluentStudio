import { RefreshCw } from "lucide-react";
import { identity } from "../../hud/identity";
import { api, useTeams } from "../../state/store";
import { AssetField, Card, Field, TeamPreview, Toggle } from "../controls";
import type { PanelContext } from "../types";
import TeamRosterBinding from "../TeamRosterBinding";
import StudioPageSlots from '../StudioPageSlots';
const layerLabels = {
  scoreboard: "顶部分数板",
  rosters: "双侧选手栏",
  radar: "原生小地图",
  focus: "当前观战选手",
  series: "地图 BP 序列",
  announcement: "赛事播报层",
};
export default function MatchSetup({ context }: { context: PanelContext }) {
  const teams = useTeams();
  const {
    settings,
    status,
    connection,
    match,
    desktop,
    scenario,
    save,
    run,
    copy,
    setMode,
    toggleOverlay,
    download,
    setScenario,
    setTab,
    url,
    port,
    open,
  } = context;
  return (
    <div className="settings-layout">
      <StudioPageSlots section="match" settings={settings}>
      <Card title="赛事标识" kicker="EVENT IDENTITY">
        <div className="form-grid">
          <Field
            label="赛事名称"
            value={settings.event}
            onSave={(v) => save({ event: v })}
          />
          <Field
            label="比赛阶段"
            value={settings.stage}
            onSave={(v) => save({ stage: v })}
          />
        </div>
      </Card>
      <Card title="赛制与阵营" kicker="MATCH RULES">
        <div className="form-grid">
          <label className="field">
            <span>系列赛规则</span>
            <select
              aria-label="系列赛规则"
              value={settings.matchRules.bestOf}
              onChange={(e) => {
                // 切换赛制时同步限制两队已有胜场，并只替换阶段文案中的 BO 标记。
                const bestOf = Number(e.target.value);
                const wins = Math.ceil(bestOf / 2);
                const stage = settings.stage
                  .replace(/\bBEST\s+OF\s+[135]\b/gi, `BEST OF ${bestOf}`)
                  .replace(/\bBO[135]\b/gi, `BO${bestOf}`);
                save({
                  stage,
                  matchRules: { bestOf },
                  teams: {
                    A: { series: Math.min(wins, settings.teams.A.series) },
                    B: { series: Math.min(wins, settings.teams.B.series) },
                  },
                });
              }}
            >
              <option value={1}>BO1 · 一图决胜</option>
              <option value={3}>BO3 · 三图两胜</option>
              <option value={5}>BO5 · 五图三胜</option>
            </select>
          </label>
          <div className="field">
            <span>自动跟随换边</span>
            <Toggle
              label="自动跟随换边"
              checked={settings.matchRules.autoSides}
              onChange={(v) => save({ matchRules: { autoSides: v } })}
            />
          </div>
          <Field
            label="常规半场回合数"
            type="number"
            value={settings.matchRules.regulationHalf}
            onSave={(v) =>
              save({
                matchRules: {
                  regulationHalf: Math.max(
                    1,
                    Math.min(30, Math.round(Number(v)) || 12),
                  ),
                },
              })
            }
          />
          <Field
            label="加时半场回合数"
            type="number"
            value={settings.matchRules.overtimeHalf}
            onSave={(v) =>
              save({
                matchRules: {
                  overtimeHalf: Math.max(
                    1,
                    Math.min(15, Math.round(Number(v)) || 3),
                  ),
                },
              })
            }
          />
        </div>
        <p className="hint">
          按选手身份跟随实际阵营；缺少数据时使用半场规则。加时开始保持上一半场阵营，在加时中场换边。
        </p>
      </Card>
      <div className="two-columns">
        {(["A", "B"] as const).map((key) => (
          <Card
            key={key}
            title={`队伍 ${key}`}
            kicker={`TEAM ${key} / ${teams[key].side}`}
          >
            <div className="team-editor-brand">
              <TeamPreview team={teams[key]} />
              <span className="side-tag">{teams[key].side}</span>
            </div>
            <div className="form-grid">
              <label className="field">
                <span>从战队池套用</span>
                <select
                  aria-label={`队伍 ${key} 战队池`}
                  value={settings.teams[key].poolId || ""}
                  onChange={(e) => {
                    if (e.target.value)
                      void run(() =>
                        api("library/apply", "POST", {
                          id: e.target.value,
                          slot: key,
                        }),
                      );
                  }}
                >
                  <option value="">选择已保存战队…</option>
                  {settings.library.teams.map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name} · {team.roster.length} 人
                    </option>
                  ))}
                </select>
              </label>
              <Field
                label="完整队名"
                value={settings.teams[key].name}
                onSave={(v) => save({ teams: { [key]: { name: v } } })}
              />
              <Field
                label="队伍缩写"
                value={settings.teams[key].short}
                onSave={(v) => save({ teams: { [key]: { short: v } } })}
              />
              <AssetField
                label={`队伍 ${key} 队标`}
                value={settings.teams[key].logo}
                onSave={(v) => save({ teams: { [key]: { logo: v } } })}
              />
              <label className="field">
                <span>
                  {settings.matchRules.autoSides ? "开局阵营" : "当前阵营"}
                </span>
                <select
                  aria-label={`队伍 ${key} 阵营`}
                  value={settings.teams[key].side}
                  onChange={(e) =>
                    save({
                      teams: {
                        [key]: { side: e.target.value },
                        [key === "A" ? "B" : "A"]: {
                          side: e.target.value === "CT" ? "T" : "CT",
                        },
                      },
                    })
                  }
                >
                  <option value="CT">CT</option>
                  <option value="T">T</option>
                </select>
              </label>
              <Field
                label="系列赛胜场"
                type="number"
                value={settings.teams[key].series}
                onSave={(v) =>
                  save({
                    teams: {
                      [key]: {
                        series: Math.max(
                          0,
                          Math.min(
                            Math.ceil(settings.matchRules.bestOf / 2),
                            Math.round(Number(v)) || 0,
                          ),
                        ),
                      },
                    },
                  })
                }
              />
            </div>
            <label className="color-field">
              队伍强调色
              <input
                aria-label={`队伍 ${key} 颜色`}
                type="color"
                value={settings.teams[key].color}
                onChange={(e) =>
                  save({ teams: { [key]: { color: e.target.value } } })
                }
              />
              <code>{settings.teams[key].color}</code>
            </label>
            <TeamRosterBinding
              key={settings.teams[key].poolId || "unbound"}
              context={context}
              slot={key}
            />
          </Card>
        ))}
      </div>
      <button
        className="button secondary fit"
        onClick={() =>
          save({
            teams: {
              A: { side: settings.teams.B.side },
              B: { side: settings.teams.A.side },
            },
          })
        }
      >
        <RefreshCw size={15} />
        {settings.matchRules.autoSides
          ? "交换开局 CT / T 阵营"
          : "交换当前 CT / T 阵营"}
      </button>
      <Card title="选手名称" kicker="PLAYER IDENTITY">
        {match.players.length ? (
          <div className="player-edit-grid">
            {match.players.map((p) => (
              <Field
                key={p.id}
                label={`${p.team} · ${p.id}`}
                value={identity(settings, p).name}
                onSave={(v) => save({ players: { [p.id]: { name: v } } })}
              />
            ))}
          </div>
        ) : (
          <p className="hint">连接游戏或开启模拟对局后可编辑选手显示名。</p>
        )}
      </Card>
      </StudioPageSlots>
    </div>
  );
}
