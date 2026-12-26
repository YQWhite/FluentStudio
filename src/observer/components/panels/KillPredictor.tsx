import { SliderControl } from '../../../design/SliderControl';
import { SwitchControl } from '../../../design/ui';
import React, { useEffect, useState } from "react";
import { Crosshair, Sliders, ShieldCheck } from "lucide-react";
import type { CheckpointInfo } from "../../types";

interface Strategy {
  autoSwitchEnabled: boolean;
  hardMinHoldMs: number;
  minHoldMs: number;
  overrideDelta: number;
  postKillHoldMs: number;
  postCombatHoldMs?: number;
  postDeathHoldMs?: number;
  postCombatBreakThreshold?: number;
  breakHoldOnRealFireOnly?: boolean;
  activeCombatCommitThreshold?: number;
  duelPairLockMs?: number;
  abReturnLockMs?: number;
  asymmetricDuelFlipEnabled?: boolean;
  duelAsymmetricMinProb?: number;
  duelAsymmetricMaxCurrentProb?: number;
  duelAsymmetricMinDelta?: number;
  idleSwitchEnabled?: boolean;
  idleProbThreshold?: number;
  idleSwitchIntervalMs?: number;
  confirmTicks: number;
  emaAlpha: number;
  antiPingpongEnabled: boolean;
  sniperBonus: number;
  clutchBonus: number;
  duelLockThreshold: number;
  utilityPriorityEnabled?: boolean;
  utilityWeight?: number;
  utilityCalmCeiling?: number;
  utilityDwellMs?: number;
  utilityMinHoldMs?: number;
  utilitySwitchCooldownMs?: number;
  utilityRevisitCooldownMs?: number;
  utilityThrowGraceMs?: number;
  featureWeights: {
    aim: number;
    proximity: number;
    duel: number;
    weapon: number;
  };
}

interface Props {
  strategy: Strategy;
  checkpoints: CheckpointInfo[];
  onSaveStrategy: (patch: Partial<Strategy>) => Promise<void>;
  onSelectModel: (filename: string) => Promise<void>;
}

export const KillPredictor: React.FC<Props> = ({
  strategy,
  checkpoints,
  onSaveStrategy,
  onSelectModel,
}) => {
  const [local, setLocal] = useState<Strategy>(strategy);
  useEffect(() => setLocal(strategy), [strategy]);

  const activeCkpt = checkpoints.find((c) => c.active) || checkpoints[0];

  // 输入立即反映在面板，提交只发送本次变更的字段，服务端回传后再同步整份策略。
  const updateField = (patch: Partial<Strategy>) => {
    const next = { ...local, ...patch };
    setLocal(next);
    void onSaveStrategy(patch);
  };

  const postCombatMs = local.postCombatHoldMs ?? local.postKillHoldMs ?? 2200;
  const postDeathMs = local.postDeathHoldMs ?? 1800;
  const commitThresh = local.activeCombatCommitThreshold ?? 0.45;
  const duelLockMs = local.duelPairLockMs ?? 8000;
  const abReturnMs = local.abReturnLockMs ?? 6000;
  const breakThresh = local.postCombatBreakThreshold ?? 0.78;
  const idleEnabled = local.idleSwitchEnabled !== false;
  const idleIntervalMs = local.idleSwitchIntervalMs ?? 8500;
  const idleProb = local.idleProbThreshold ?? 0.25;

  return (
    <div className="settings-layout">
      <div className="feature-banner">
        <Crosshair size={34} />
        <div>
          <span className="eyebrow">FIRST-PERSON AUTO OBSERVER</span>
          <h2>击杀预测与视角策略</h2>
          <p>
            视角驻留 3.2–5 秒；交火或道具期间保持当前视角。真实伤害或击杀可切入，空枪和预测不会打断。劣势对枪只反切一次。
          </p>
        </div>
      </div>

      <div className="two-columns">
        <section className="card">
          <div className="card-heading">
            <div>
              <span>AUTO SWITCH PROTECTION</span>
              <h3>防闪切、交火保护与空闲轮换</h3>
            </div>
            <Sliders size={17} />
          </div>

          <div className="setting-row" style={{ marginTop: 0, borderTop: 0 }}>
            <div>
              <strong>启用 AI 自动切第一视角</strong>
              <span>按 SteamID 将高概率目标同步到 HLAE</span>
            </div>
            <SwitchControl type="button" checked={local.autoSwitchEnabled} onClick={() => updateField({ autoSwitchEnabled: !local.autoSwitchEnabled })} label="启用 AI 自动切第一视角"/>
          </div>

          <div className="setting-row">
            <div>
              <strong>开启对枪防乒乓锁 (Anti-Pingpong)</strong>
              <span>双方对枪时锁定当前视角，避免往返切换。</span>
            </div>
            <SwitchControl type="button" checked={local.antiPingpongEnabled} onClick={() => updateField({ antiPingpongEnabled: !local.antiPingpongEnabled })} label="开启对枪防乒乓锁 (Anti-Pingpong)"/>
          </div>

          <div className="setting-row">
            <div>
              <strong>劣势对枪单次反切</strong>
              <span>当前视角处于劣势时，可单次切向高概率对手并锁定。</span>
            </div>
            <SwitchControl type="button" data-testid="toggle-asymmetric-duel-flip" checked={local.asymmetricDuelFlipEnabled !== false} onClick={() =>
                updateField({
                  asymmetricDuelFlipEnabled: !(local.asymmetricDuelFlipEnabled !== false),
                })
              } label="劣势对枪单次反切"/>
          </div>

          <div className="setting-row">
            <div>
              <strong>空闲时自动轮换视角</strong>
              <span>无交火时，定时切向最久未观看的存活选手。</span>
            </div>
            <SwitchControl type="button" checked={idleEnabled} onClick={() => updateField({ idleSwitchEnabled: !idleEnabled })} label="空闲时自动轮换视角"/>
          </div>

          <div className="setting-row">
            <div>
              <strong>仅实际造成伤害打破交火后/道具视角锁</strong>
              <span>真实伤害或击杀可打断视角锁；空枪和预测不会。</span>
            </div>
            <SwitchControl type="button" data-testid="toggle-real-fire-break" checked={local.breakHoldOnRealFireOnly !== false} onClick={() =>
                updateField({
                  breakHoldOnRealFireOnly: !(local.breakHoldOnRealFireOnly !== false),
                })
              } label="仅实际造成伤害打破交火后/道具视角锁"/>
          </div>

          <div className="form-grid" style={{ marginTop: 12 }}>
            <label className="field">
              <span>硬防抖最短锁定 (hardMinHoldMs) <small>{local.hardMinHoldMs} ms</small></span>
              <SliderControl
                type="range"
                min={1000}
                max={6000}
                step={100}
                value={local.hardMinHoldMs}
                onChange={(e) => updateField({ hardMinHoldMs: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>常规驻留时间 (minHoldMs) <small>{local.minHoldMs} ms</small></span>
              <SliderControl
                type="range"
                min={1500}
                max={10000}
                step={200}
                value={local.minHoldMs}
                onChange={(e) => updateField({ minHoldMs: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>交火存活后保持时长 (postCombatHold) <small>{postCombatMs} ms</small></span>
              <SliderControl
                type="range"
                min={500}
                max={4500}
                step={100}
                value={postCombatMs}
                onChange={(e) =>
                  updateField({
                    postCombatHoldMs: Number(e.target.value),
                    postKillHoldMs: Number(e.target.value),
                  })
                }
              />
            </label>
            <label className="field">
              <span>对枪阵亡后镜头滞留 (postDeathHold) <small>{postDeathMs} ms</small></span>
              <SliderControl
                type="range"
                min={0}
                max={3500}
                step={100}
                value={postDeathMs}
                onChange={(e) => updateField({ postDeathHoldMs: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>多点同时交火保底锁定阈值 <small>&ge; {Math.round(commitThresh * 100)}%</small></span>
              <SliderControl
                type="range"
                min={0.3}
                max={0.75}
                step={0.03}
                value={commitThresh}
                onChange={(e) => updateField({ activeCombatCommitThreshold: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>A↔B 对枪互换锁定时长 <small>{(duelLockMs / 1000).toFixed(1)} s</small></span>
              <SliderControl
                type="range"
                min={2000}
                max={14000}
                step={500}
                value={duelLockMs}
                onChange={(e) => updateField({ duelPairLockMs: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>切走防折返锁定 (abReturnLock) <small>{(abReturnMs / 1000).toFixed(1)} s</small></span>
              <SliderControl
                type="range"
                min={1000}
                max={12000}
                step={500}
                value={abReturnMs}
                onChange={(e) => updateField({ abReturnLockMs: Number(e.target.value) })}
              />
            </label>
            {local.asymmetricDuelFlipEnabled !== false && (
              <>
                <label className="field">
                  <span>
                    AB 反切优势方最低概率 <small>&ge; {Math.round((local.duelAsymmetricMinProb ?? 0.72) * 100)}%</small>
                  </span>
                  <SliderControl
                    type="range"
                    min={0.6}
                    max={0.9}
                    step={0.02}
                    value={local.duelAsymmetricMinProb ?? 0.72}
                    onChange={(e) => updateField({ duelAsymmetricMinProb: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span>
                    AB 反切最小概率差 <small>+{Math.round((local.duelAsymmetricMinDelta ?? 0.45) * 100)}%</small>
                  </span>
                  <SliderControl
                    type="range"
                    min={0.3}
                    max={0.65}
                    step={0.03}
                    value={local.duelAsymmetricMinDelta ?? 0.45}
                    onChange={(e) => updateField({ duelAsymmetricMinDelta: Number(e.target.value) })}
                  />
                </label>
              </>
            )}
            {local.breakHoldOnRealFireOnly === false && (
              <label className="field">
                <span>打断保护极高击杀概率阈值 <small>&ge; {Math.round(breakThresh * 100)}%</small></span>
                <SliderControl
                  type="range"
                  min={0.6}
                  max={0.95}
                  step={0.02}
                  value={breakThresh}
                  onChange={(e) => updateField({ postCombatBreakThreshold: Number(e.target.value) })}
                />
              </label>
            )}
            <label className="field">
              <span>空闲轮切间隔 (idleSwitchInterval) <small>{(idleIntervalMs / 1000).toFixed(1)} s</small></span>
              <SliderControl
                type="range"
                min={4000}
                max={18000}
                step={500}
                value={idleIntervalMs}
                onChange={(e) => updateField({ idleSwitchIntervalMs: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>空闲判定概率上限 (idleProb) <small>&lt; {Math.round(idleProb * 100)}%</small></span>
              <SliderControl
                type="range"
                min={0.1}
                max={0.45}
                step={0.02}
                value={idleProb}
                onChange={(e) => updateField({ idleProbThreshold: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>概率 EMA 平滑系数 <small>{(local.emaAlpha ?? 0.22).toFixed(2)}</small></span>
              <SliderControl
                type="range"
                min={0.1}
                max={1.0}
                step={0.05}
                value={local.emaAlpha ?? 0.22}
                onChange={(e) => updateField({ emaAlpha: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>连续确认帧数 (confirmTicks) <small>{local.confirmTicks ?? 6} 帧</small></span>
              <SliderControl
                type="range"
                min={1}
                max={12}
                step={1}
                value={local.confirmTicks ?? 6}
                onChange={(e) => updateField({ confirmTicks: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>紧急插队概率差 (overrideDelta) <small>+{Math.round(local.overrideDelta * 100)}%</small></span>
              <SliderControl
                type="range"
                min={0.1}
                max={0.5}
                step={0.02}
                value={local.overrideDelta}
                onChange={(e) => updateField({ overrideDelta: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>对枪主动接管阈值 <small>&ge; {Math.round((local.duelLockThreshold ?? 0.62) * 100)}%</small></span>
              <SliderControl
                type="range"
                min={0.4}
                max={0.85}
                step={0.02}
                value={local.duelLockThreshold ?? 0.62}
                onChange={(e) => updateField({ duelLockThreshold: Number(e.target.value) })}
              />
            </label>
          </div>
        </section>

        <section className="card">
          <div className="card-heading">
            <div>
              <span>MODEL & FEATURE WEIGHTS</span>
              <h3>当前推理模型与偏置调节</h3>
            </div>
            <ShieldCheck size={17} />
          </div>

          <label className="field">
            <span>选择当前激活的击杀预测权重 (.json/.pt)</span>
            <select
              value={activeCkpt?.filename || ""}
              onChange={(e) => void onSelectModel(e.target.value)}
            >
              {checkpoints.map((c) => (
                <option key={c.filename} value={c.filename}>
                  {c.name} (AUC: {c.bestAuc} · Top2: {Math.round(c.top2Acc * 100)}%)
                </option>
              ))}
            </select>
          </label>

          <div className="form-grid" style={{ marginTop: 14 }}>
            <label className="field">
              <span>狙击开镜加权 <small>+{Math.round(local.sniperBonus * 100)}%</small></span>
              <SliderControl
                type="range"
                min={0}
                max={0.25}
                step={0.02}
                value={local.sniperBonus}
                onChange={(e) => updateField({ sniperBonus: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>1vN 残局加权 <small>+{Math.round(local.clutchBonus * 100)}%</small></span>
              <SliderControl
                type="range"
                min={0}
                max={0.3}
                step={0.02}
                value={local.clutchBonus}
                onChange={(e) => updateField({ clutchBonus: Number(e.target.value) })}
              />
            </label>
          </div>

          <div className="quick-divider" />
          <span className="eyebrow">CALM-WINDOW UTILITY OBSERVER HEAD (无交火道具观察头)</span>

          <div className="setting-row" style={{ marginTop: 8, borderTop: 0, paddingTop: 4 }}>
            <div>
              <strong>无交火优先观察捏道具选手</strong>
              <span>仅在低击杀概率时观察道具，不抢交火；过滤滚轮切枪误触。</span>
            </div>
            <SwitchControl type="button" data-testid="toggle-utility-priority" checked={local.utilityPriorityEnabled !== false} onClick={() =>
                updateField({
                  utilityPriorityEnabled: !(local.utilityPriorityEnabled !== false),
                })
              } label="无交火优先观察捏道具选手"/>
          </div>

          <div className="form-grid" style={{ marginTop: 10 }}>
            <label className="field">
              <span>道具在手模型加权 <small>+{Math.round((local.utilityWeight ?? 0.22) * 100)}%</small></span>
              <SliderControl
                type="range"
                min={0}
                max={0.35}
                step={0.02}
                value={local.utilityWeight ?? 0.22}
                onChange={(e) => updateField({ utilityWeight: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>平静期击杀率上限 <small>&lt; {Math.round((local.utilityCalmCeiling ?? 0.25) * 100)}%</small></span>
              <SliderControl
                type="range"
                min={0.15}
                max={0.35}
                step={0.02}
                value={local.utilityCalmCeiling ?? 0.25}
                onChange={(e) => updateField({ utilityCalmCeiling: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>捏道具最短确认时长 <small>{local.utilityDwellMs ?? 650} ms</small></span>
              <SliderControl
                type="range"
                min={200}
                max={1500}
                step={50}
                value={local.utilityDwellMs ?? 650}
                onChange={(e) => updateField({ utilityDwellMs: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>道具切人冷却间隔 <small>{((local.utilitySwitchCooldownMs ?? 7000) / 1000).toFixed(1)} s</small></span>
              <SliderControl
                type="range"
                min={3500}
                max={15000}
                step={500}
                value={local.utilitySwitchCooldownMs ?? 7000}
                onChange={(e) => updateField({ utilitySwitchCooldownMs: Number(e.target.value) })}
              />
            </label>
          </div>

          <div className="quick-divider" />
          <span className="eyebrow">FEATURE SENSITIVITY MULTIPLIERS</span>

          <div className="form-grid" style={{ marginTop: 12 }}>
            {(
              [
                ["aim", "准星对齐灵敏度"],
                ["proximity", "敌我距离威胁度"],
                ["duel", "互瞄对枪指数"],
                ["weapon", "武器致死率权重"],
              ] as const
            ).map(([k, lbl]) => (
              <label key={k} className="field">
                <span>
                  {lbl} <small>{local.featureWeights[k].toFixed(2)}x</small>
                </span>
                <SliderControl
                  type="range"
                  min={0.4}
                  max={1.6}
                  step={0.05}
                  value={local.featureWeights[k]}
                  onChange={(e) =>
                    updateField({
                      featureWeights: {
                        ...local.featureWeights,
                        [k]: Number(e.target.value),
                      },
                    })
                  }
                />
              </label>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
