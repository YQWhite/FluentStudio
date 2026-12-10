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
          <span className="eyebrow">FIRST-PERSON AUTO OBSERVER · ANTI-FLICKER & RETENTION</span>
          <h2>击杀预测、交火后驻留与空闲轮换策略台</h2>
          <p>
            内置长周期视角驻留（3.2s~5.0s）、交火后与道具出手滞留保护；当他处真实造成敌方伤害或击杀时立刻打破视角锁切向现场，开空枪与纯高概率预测不打破。另支持 AB 悬殊对枪（如背身 &le;25% vs 高概率 &ge;72%）单次反切。
          </p>
        </div>
        <span className="feature-tag">STABILIZED 64HZ ENGINE</span>
      </div>

      <div className="two-columns">
        <section className="card">
          <div className="card-heading">
            <div>
              <span>ANTI-FLICKER, POST-COMBAT HOLD & IDLE ROTATION</span>
              <h3>防闪烁、交火后 2 秒保护与空闲轮换</h3>
            </div>
            <Sliders size={17} />
          </div>

          <div className="setting-row" style={{ marginTop: 0, borderTop: 0 }}>
            <div>
              <strong>启用 AI 自动切第一视角</strong>
              <span>实时锁定最高击杀概率选手并按 SteamID 同步到 HLAE</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={local.autoSwitchEnabled}
              className={`toggle ${local.autoSwitchEnabled ? "on" : ""}`}
              onClick={() => updateField({ autoSwitchEnabled: !local.autoSwitchEnabled })}
            >
              <i />
            </button>
          </div>

          <div className="setting-row">
            <div>
              <strong>开启对枪防乒乓锁 (Anti-Pingpong)</strong>
              <span>两人互瞄对枪期间锁定当前视角，绝不来回闪切 A↔B</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={local.antiPingpongEnabled}
              className={`toggle ${local.antiPingpongEnabled ? "on" : ""}`}
              onClick={() => updateField({ antiPingpongEnabled: !local.antiPingpongEnabled })}
            >
              <i />
            </button>
          </div>

          <div className="setting-row">
            <div>
              <strong>AB 悬殊对枪单次反切（如背身 10% vs 80%）</strong>
              <span>A↔B 锁定期间若当前视角处于背身/劣势低概率，而对手以显著高概率架死，允许单次切至高概率方并锁死防反复切</span>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="toggle-asymmetric-duel-flip"
              aria-checked={local.asymmetricDuelFlipEnabled !== false}
              className={`toggle ${local.asymmetricDuelFlipEnabled !== false ? "on" : ""}`}
              onClick={() =>
                updateField({
                  asymmetricDuelFlipEnabled: !(local.asymmetricDuelFlipEnabled !== false),
                })
              }
            >
              <i />
            </button>
          </div>

          <div className="setting-row">
            <div>
              <strong>空闲期自动轮换视角 (Idle Rotation)</strong>
              <span>全场均无明显交火时每隔一段时间自动切换至最久未观看的存活选手</span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={idleEnabled}
              className={`toggle ${idleEnabled ? "on" : ""}`}
              onClick={() => updateField({ idleSwitchEnabled: !idleEnabled })}
            >
              <i />
            </button>
          </div>

          <div className="setting-row">
            <div>
              <strong>仅实际造成伤害打破交火后/道具视角锁</strong>
              <span>他处真实造成敌方伤害或击杀才立刻打破视角锁切过去；开空枪与纯高概率预测不打破，正常执行视角锁</span>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="toggle-real-fire-break"
              aria-checked={local.breakHoldOnRealFireOnly !== false}
              className={`toggle ${local.breakHoldOnRealFireOnly !== false ? "on" : ""}`}
              onClick={() =>
                updateField({
                  breakHoldOnRealFireOnly: !(local.breakHoldOnRealFireOnly !== false),
                })
              }
            >
              <i />
            </button>
          </div>

          <div className="form-grid" style={{ marginTop: 12 }}>
            <label className="field">
              <span>硬防抖最短锁定 (hardMinHoldMs) <small>{local.hardMinHoldMs} ms</small></span>
              <input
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
              <input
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
              <input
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
              <input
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
              <input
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
              <input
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
              <input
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
                  <input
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
                  <input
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
                <input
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
              <input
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
              <input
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
              <input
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
              <input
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
              <input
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
              <input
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
              <input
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
              <input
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
              <span>仅在低击杀概率平静期生效，绝不抢交火，自动过滤滚轮切枪误闪</span>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="toggle-utility-priority"
              aria-checked={local.utilityPriorityEnabled !== false}
              className={`toggle ${local.utilityPriorityEnabled !== false ? "on" : ""}`}
              onClick={() =>
                updateField({
                  utilityPriorityEnabled: !(local.utilityPriorityEnabled !== false),
                })
              }
            >
              <i />
            </button>
          </div>

          <div className="form-grid" style={{ marginTop: 10 }}>
            <label className="field">
              <span>道具在手模型加权 <small>+{Math.round((local.utilityWeight ?? 0.22) * 100)}%</small></span>
              <input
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
              <input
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
              <input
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
              <input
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
                <input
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
