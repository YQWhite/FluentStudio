import React from "react";
import {
  Activity,
  Clapperboard,
  Copy,
  Crosshair,
  Film,
  Hand,
  Keyboard,
  Radio,
  ShieldAlert,
  Target,
  Video,
  Zap,
} from "lucide-react";
import type {
  CameraParams,
  CinematicPreset,
  DirectorSnapshot,
  MapMeta,
  TabId,
} from "../../types";
import {
  HLAE_CAMERA_CONTROLS,
  OBSERVER_BOOTSTRAP_COMMAND,
  MANUAL_SPEC_SHORTCUTS,
  RECORDER_MENU_SHORTCUTS,
  RECORDER_SHORTCUTS,
} from "../../constants/shortcuts";
import { formatZoneSuppressionText } from "../../utils/conditionDiagnostics";
import { TacticalRadar } from "../TacticalRadar";

interface Props {
  snapshot: DirectorSnapshot | null;
  maps: Record<string, MapMeta>;
  cinematics: CinematicPreset[];
  activeModelName: string;
  autoSwitchEnabled: boolean;
  cinematicEnabled: boolean;
  manualSuppressEnabled?: boolean;
  recordingMode?: boolean;
  switchBusy?: boolean;
  onToggleAutoSwitch: () => void | Promise<void>;
  onToggleCinematic: () => void | Promise<void>;
  onToggleManualSuppress?: () => void | Promise<void>;
  onToggleRecordingMode?: (next?: boolean) => void | Promise<void>;
  onCopy?: (text: string) => void;
  onSetMode: (m: "live" | "demo_replay") => void;
  onStopCinematic: () => void;
  onClearQueue?: () => void;
  onLiveCameraAdjust: (patch: Partial<CameraParams>, persist?: boolean) => void;
  onNavigate: (tab: TabId) => void;
}

export const DirectorOverview: React.FC<Props> = ({
  snapshot,
  maps,
  cinematics,
  activeModelName,
  autoSwitchEnabled,
  cinematicEnabled,
  manualSuppressEnabled = false,
  recordingMode = false,
  switchBusy = false,
  onToggleAutoSwitch,
  onToggleCinematic,
  onToggleManualSuppress,
  onToggleRecordingMode,
  onCopy,
  onSetMode,
  onStopCinematic,
  onClearQueue,
  onLiveCameraAdjust,
  onNavigate,
}) => {
  const frame = snapshot?.frame;
  const mapName = frame?.map || "de_dust2";
  const mapMeta = maps[mapName] || maps.de_dust2;
  const killEval = snapshot?.killEval;
  const cineEval = snapshot?.cineEval;
  const observed = killEval?.observed;
  const activeCine = cineEval?.activePlayback;
  const players = frame?.players || [];
  const isStandby = !frame || frame.source === "standby" || players.length === 0;
  const suppressActive = Boolean(snapshot?.switches?.manualSuppressActive);
  const suppressRemainingMs = Number(snapshot?.switches?.manualSuppressRemainingMs || 0);
  const suppressSlot = Number(snapshot?.switches?.manualSuppressSlot || 0);

  return (
    <div>
      {/* Prominent Home Master Switches: Strictly Guard Auto POV Switching & Auto 3D Cinematics */}
      <div className="master-switches-grid">
        <div className={`master-switch-card ${autoSwitchEnabled ? "is-on-kill" : "is-off"}`}>
          <div className="master-switch-info">
            <div className="master-switch-icon">
              <Crosshair size={20} />
            </div>
            <div>
              <div className="master-switch-title">
                <strong>自动击杀预测切人</strong>
                <span className={`badge ${autoSwitchEnabled ? "lime" : "warn"}`}>
                  {autoSwitchEnabled ? "已开启 · 自动切第一视角" : "已关闭"}
                </span>
              </div>
              <div className="master-switch-desc">
                {autoSwitchEnabled
                  ? "按 AI 击杀概率、防乒乓锁与交火后驻留规则自动切换 HLAE 观战选手"
                  : "保留导播手动选择的观战视角。"}
              </div>
            </div>
          </div>
          <div className="master-toggle-wrap">
            <span className="master-toggle-state">{autoSwitchEnabled ? "ON" : "OFF"}</span>
            <button
              type="button"
              role="switch"
              data-testid="home-toggle-kill-switch"
              aria-label="自动击杀预测切人总开关"
              aria-checked={autoSwitchEnabled}
              className={`master-toggle ${autoSwitchEnabled ? "on-kill" : ""}`}
              disabled={switchBusy}
              onClick={() => void onToggleAutoSwitch()}
            >
              <i />
            </button>
          </div>
        </div>

        <div className={`master-switch-card ${cinematicEnabled ? "is-on-cine" : "is-off"}`}>
          <div className="master-switch-info">
            <div className="master-switch-icon">
              <Clapperboard size={20} />
            </div>
            <div>
              <div className="master-switch-title">
                <strong>自动第三人称运镜 (Cinematic)</strong>
                <span className={`badge ${cinematicEnabled ? "cyan" : "warn"}`}>
                  {cinematicEnabled ? "已开启 · 安全窗口自动运镜" : "已关闭自动运镜 · 可自由手动试飞"}
                </span>
              </div>
              <div className="master-switch-desc">
                {cinematicEnabled
                  ? "无高危交火且冷却就绪时，自动触发对应地图预设第三人称 3D 摄像机轨迹"
                  : "已关闭自动触发：绝不自动切入运镜，但随时可手动试飞、预览与录制镜头"}
              </div>
            </div>
          </div>
          <div className="master-toggle-wrap">
            <span className="master-toggle-state">{cinematicEnabled ? "ON" : "OFF"}</span>
            <button
              type="button"
              role="switch"
              data-testid="home-toggle-cine-switch"
              aria-label="自动第三人称运镜总开关"
              aria-checked={cinematicEnabled}
              className={`master-toggle ${cinematicEnabled ? "on-cine" : ""}`}
              disabled={switchBusy}
              onClick={() => void onToggleCinematic()}
            >
              <i />
            </button>
          </div>
        </div>

        <div className={`master-switch-card ${manualSuppressEnabled ? "is-on-suppress" : "is-off"}`}>
          <div className="master-switch-info">
            <div className="master-switch-icon">
              <Hand size={20} />
            </div>
            <div>
              <div className="master-switch-title">
                <strong>摄像机抑制功能</strong>
                <span className={`badge ${manualSuppressEnabled ? "amber" : "warn"}`}>
                  {!manualSuppressEnabled
                    ? "已关闭 · 手切不抑制"
                    : suppressActive
                      ? `抑制中 ${Math.max(50, Math.round(suppressRemainingMs))}ms${
                          suppressSlot > 0 ? ` (键 ${suppressSlot === 10 ? 0 : suppressSlot})` : ""
                        }`
                      : "已开启 · 手切抑制 1 秒"}
                </span>
              </div>
              <div className="master-switch-desc">
                {manualSuppressEnabled
                  ? "每次手动切到另一名选手，暂停自动切人和自动运镜 1 秒。"
                  : "已关闭：按 1–9/0 手切观战选手不会被保护，AI 可能下一帧立即切回预测目标"}
              </div>
            </div>
          </div>
          <div className="master-toggle-wrap">
            <span className="master-toggle-state">{manualSuppressEnabled ? "ON" : "OFF"}</span>
            <button
              type="button"
              role="switch"
              data-testid="home-toggle-camera-suppression"
              aria-label="摄像机抑制功能总开关"
              aria-checked={manualSuppressEnabled}
              className={`master-toggle ${manualSuppressEnabled ? "on-suppress" : ""}`}
              disabled={switchBusy}
              onClick={() => void onToggleManualSuppress?.()}
            >
              <i />
            </button>
          </div>
        </div>
      </div>

      {!autoSwitchEnabled && !cinematicEnabled && (
        <div className="config-mode-banner" data-testid="config-mode-banner">
          <Film size={16} />
          <span style={{ flex: 1 }}>
            <strong>配置模式已开启</strong> · 当前完全由你掌控视角：不会自动切人、不会自动触发运镜，按{" "}
            <code>F4</code> 可直接进 HLAE 运镜打点模式，游戏内 <code>F7</code> / 面板「试飞选中镜头」及{" "}
            <code>F9</code> 停止后均保持自由视角（不强制切回第一人称）。
          </span>
          {onToggleRecordingMode && (
            <button
              type="button"
              className={`button ${recordingMode ? "active" : "secondary"}`}
              style={{ minHeight: 28, padding: "4px 10px", flexShrink: 0 }}
              onClick={() => void onToggleRecordingMode(!recordingMode)}
            >
              <Video size={13} />
              {recordingMode ? "退出打点模式 (F4)" : "进 HLAE 打点模式 (F4)"}
            </button>
          )}
        </div>
      )}

      <div className="director-session-bar">
        <span className="session-tag">
          {snapshot?.liveConnected
            ? "CS2 LIVE TELEMETRY"
            : snapshot?.mode === "demo_replay"
              ? "REAL DEMO REPLAY"
              : "LIVE STANDBY"}
        </span>
        <div className="session-score-pill">
          <span className="ct-text">CT {frame?.score.CT ?? 0}</span>
          <span style={{ color: "#606b60" }}>:</span>
          <span className="t-text">{frame?.score.T ?? 0} T</span>
        </div>
        <span style={{ color: "#8c9a84", fontSize: 11 }}>
          {mapName.toUpperCase()} · {isStandby ? "WAIT FOR CS2" : `ROUND ${frame?.round ?? 1} · ${frame?.elapsedSec ?? 0}s`}
          {!isStandby && frame?.roundPhase === "freezetime"
            ? " · FREEZETIME"
            : !isStandby && frame?.roundPhase === "over"
              ? " · ROUND OVER"
              : ""}
        </span>
        {!isStandby && frame?.isPaused && (
          <span className="badge cyan">
            {frame.pauseType === "timeout_ct"
              ? "CT 战术暂停"
              : frame.pauseType === "timeout_t"
                ? "T 战术暂停"
                : "技术暂停"}
            {frame.pauseEndsIn != null ? ` (${frame.pauseEndsIn}s)` : ""}
          </span>
        )}
        {activeCine ? (
          <span className="badge cyan">
            游戏内第三人称运镜中: {activeCine.name}
          </span>
        ) : !autoSwitchEnabled ? (
          <span className="badge warn">自动切人总开关已关闭</span>
        ) : (
          <span className="badge">
            第一视角锁定: {observed?.name || "STANDBY"}
          </span>
        )}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          {snapshot?.mode === "demo_replay" && (
            <button
              type="button"
              className="button secondary"
              onClick={() => onSetMode("live")}
            >
              <Radio size={13} /> 返回 CS2 实时待命
            </button>
          )}
          <button
            type="button"
            className="button secondary"
            onClick={() => onNavigate("setup")}
          >
            <Radio size={13} />
            {snapshot?.liveConnected ? "GSI / HLAE 已接入" : "配置 GSI / HLAE 接入"}
          </button>
        </div>
      </div>

      <div className="director-stage-grid">
        <section className="card">
          <div className="monitor-heading">
            <div>
              <span className="live-pill">
                <i />
                {snapshot?.mode === "demo_replay"
                  ? "REAL DEMO REPLAY"
                  : snapshot?.liveConnected
                    ? "LIVE TELEMETRY"
                    : "WAITING CS2 GSI / HLAE"}
              </span>
              <span className="monitor-caption">
                {mapName.replace("de_", "").toUpperCase()} · 真实对局战术轨迹与 3D 运镜热区
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span
                className={
                  activeCine
                    ? "lime-text"
                    : !cinematicEnabled || !cineEval?.combatSafe || cineEval?.onGlobalCooldown
                      ? "t-text"
                      : "lime-text"
                }
              >
                {!cinematicEnabled
                  ? !autoSwitchEnabled
                    ? "配置模式 · 可自由试飞与录制（不切 POV）"
                    : "自动运镜已关闭 · 仅手动试飞可用"
                  : cineEval?.onGlobalCooldown
                    ? `全局运镜冷却中 (${cineEval.globalCooldownRemainingSec ?? 0}s)`
                    : cineEval?.combatSafe
                      ? "3D 运镜安全窗口"
                      : cineEval?.blockReason === "ROUND_END_WAIT_SPAWN"
                        ? "回合结束 · 等待开局出生点慢镜"
                        : cineEval?.blockReason === "IMMINENT_CONTACT"
                          ? `即将交火警戒 (${cineEval.minEnemyDist ?? "--"}u) · 禁用运镜`
                          : cineEval?.blockReason === "RISING_PROB"
                            ? "交火概率急升 · 禁用运镜"
                            : cineEval?.combatLockRemainingSec && cineEval.combatLockRemainingSec > 0
                              ? `交火后运镜禁用冷却 (${cineEval.combatLockRemainingSec}s)`
                              : "高危交火禁用运镜 · 锁定 POV"}
              </span>
            </div>
          </div>

          <div className="radar-stage">
            <TacticalRadar
              mapName={mapName}
              mapMeta={mapMeta}
              players={players}
              predictions={killEval?.predictions}
              predictedPositions={cineEval?.predictedPositions}
              observedSteamId={observed?.steamid}
              cinematics={cinematics}
              activeCameraPose={activeCine?.cameraPose}
              activeTrajectoryWaypoints={activeCine?.waypoints}
            />

            {activeCine && (
              <div className="cine-live-hud">
                <div className="cine-live-hud-top">
                  <div>
                    <strong>
                      游戏内第三人称平滑运镜中 · {activeCine.name} (
                      {Math.round((activeCine.progress || 0) * 100)}%)
                      {(activeCine.chainDepth || 0) > 0 && (
                        <span className="badge cyan" style={{ marginLeft: 8 }}>
                          连续套娃 第 {activeCine.chainDepth} 环
                        </span>
                      )}
                    </strong>
                    <small>
                      {activeCine.reason} · LookAt: {activeCine.camera?.lookAtMode || "blend"} ·
                      速度 {(activeCine.camera?.speedMultiplier || 1).toFixed(2)}x · Z偏移{" "}
                      {activeCine.camera?.zOffset || 0}u
                    </small>
                    {(cineEval?.dynamicQueue?.length || 0) > 0 && (
                      <div style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span className="badge lime">
                          动态队列下一镜: {cineEval!.dynamicQueue![0].zoneName} (
                          {cineEval!.dynamicQueue![0].handoffMode === "immediate" ? "检测到直接切换" : "播完无缝接续"})
                        </span>
                        {onClearQueue && (
                          <button
                            type="button"
                            className="radar-mode-btn"
                            style={{ padding: "1px 7px", fontSize: 9 }}
                            onClick={onClearQueue}
                          >
                            清空队列
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <button type="button" className="button secondary" onClick={onStopCinematic}>
                    立即切回第一视角
                  </button>
                </div>

                <div className="cine-progress-track">
                  <div
                    className="cine-progress-fill"
                    style={{ width: `${Math.round((activeCine.progress || 0) * 100)}%` }}
                  />
                </div>

                <div className="cine-quick-tuner">
                  <span>运行中微调:</span>
                  <button
                    type="button"
                    onClick={() =>
                      onLiveCameraAdjust({
                        zOffset: (activeCine.camera?.zOffset || 0) + 40,
                      })
                    }
                  >
                    机位 +40u
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onLiveCameraAdjust({
                        zOffset: (activeCine.camera?.zOffset || 0) - 40,
                      })
                    }
                  >
                    机位 -40u
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onLiveCameraAdjust({
                        speedMultiplier: Math.max(
                          0.4,
                          Number(((activeCine.camera?.speedMultiplier || 1) - 0.2).toFixed(2))
                        ),
                      })
                    }
                  >
                    减速 0.2x
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onLiveCameraAdjust({
                        speedMultiplier: Math.min(
                          2.2,
                          Number(((activeCine.camera?.speedMultiplier || 1) + 0.2).toFixed(2))
                        ),
                      })
                    }
                  >
                    加速 0.2x
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onLiveCameraAdjust({
                        lookAtMode:
                          activeCine.camera?.lookAtMode === "track_centroid" ? "path" : "track_centroid",
                      })
                    }
                  >
                    切换 LookAt ({activeCine.camera?.lookAtMode === "track_centroid" ? "贴合轨道" : "追踪选手中心"})
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="monitor-footer">
            <span>
              <i className={snapshot?.hlae?.connected ? "small-dot" : "small-dot dim"} />
              {snapshot?.hlae?.connected
                ? "HLAE WebSocket 已连接 (严格受主页总开关门控)"
                : "等待 HLAE · 请使用「一键启动 CS2 观战」"}
            </span>
            <span>模型: {activeModelName || "FluentKillTransformer"}</span>
          </div>
        </section>

        <section className="card prob-panel">
          <div className="card-heading" style={{ marginBottom: 4 }}>
            <div>
              <span>KILL PREDICTION ENGINE</span>
              <h3>实时击杀预测 & 第一视角切人</h3>
            </div>
            <Crosshair size={17} />
          </div>

          <div className="observed-spotlight">
            <div>
              <div className="obs-kicker">
                <Target size={12} />{" "}
                {!autoSwitchEnabled
                  ? "AUTO SWITCH OFF · 绝对禁止自动切人"
                  : `CURRENT POV · ${observed?.reason || "STANDBY"}`}
                {autoSwitchEnabled && observed?.postDeathRemainingMs && observed.postDeathRemainingMs > 0
                  ? ` · 阵亡滞留 ${(observed.postDeathRemainingMs / 1000).toFixed(1)}s`
                  : autoSwitchEnabled && observed?.postCombatRemainingMs && observed.postCombatRemainingMs > 0
                    ? ` · 交火余韵 ${(observed.postCombatRemainingMs / 1000).toFixed(1)}s`
                    : ""}
              </div>
              <div className="obs-name">
                <span className={observed?.team === "CT" ? "ct-text" : "t-text"}>
                  [{observed?.team || "--"}]
                </span>
                <span>
                  {!autoSwitchEnabled
                    ? "自动切人已暂停（保留当前游戏视角）"
                    : observed?.name || "等待 CS2 真实选手数据"}
                </span>
              </div>
              <div className="obs-meta">
                武器: {observed?.weapon || "-"}
                {observed?.holdingUtility && (
                  <span className="badge cyan" style={{ marginLeft: 6, padding: "1px 6px" }}>
                    捏道具 · {observed.utilityLabel || "投掷物"}
                  </span>
                )}
                {" · "}对位目标: {observed?.duelOpponent || "无近点交火"}
                {observed?.nearestDist ? ` (${observed.nearestDist}u)` : ""}
              </div>
            </div>
            <div className="obs-prob">
              <strong>{Math.round((observed?.killProb || killEval?.maxKillProb || 0) * 100)}%</strong>
              <span>1.75s 击杀率</span>
            </div>
          </div>

          <div className="prob-list">
            {players.length === 0 ? (
              <div className="standby-empty-box">
                <Radio size={20} style={{ color: "#85967e" }} />
                <strong>等待 CS2 真实 GSI / HLAE 数据接入</strong>
                <span>请通过「一键启动 CS2 观战」连接游戏，或到「模型与 Demo 训练」载入录像。</span>
                <button type="button" className="button secondary" onClick={() => onNavigate("setup")}>
                  查看接入配置 →
                </button>
              </div>
            ) : (
              (killEval?.predictions || []).slice(0, 10).map((p, idx) => {
                const pct = Math.round(p.killProb * 100);
                const isObs = autoSwitchEnabled && p.steamid === observed?.steamid;
                return (
                  <div
                    key={p.steamid}
                    className={`prob-row ${isObs ? "is-observed" : ""} ${!p.alive ? "is-dead" : ""}`}
                  >
                    <span style={{ color: "#6c7b64", fontFamily: "Oswald, sans-serif" }}>
                      #{idx + 1}
                    </span>
                    <div
                      style={{
                        minWidth: 0,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <span className={p.team === "CT" ? "ct-text" : "t-text"} style={{ marginRight: 6 }}>
                        {p.team}
                      </span>
                      <strong>{p.name}</strong>
                      <span style={{ color: "#73826b", fontSize: 9, marginLeft: 6 }}>
                        {p.alive ? p.weapon : "ELIMINATED"}
                      </span>
                      {p.alive && p.holdingUtility && (
                        <span
                          className="badge cyan"
                          style={{ marginLeft: 6, padding: "0px 5px", fontSize: 9 }}
                        >
                          {p.utilityLabel || "道具"}
                          {p.utilityBonus && p.utilityBonus > 0
                            ? ` +${Math.round(p.utilityBonus * 100)}%`
                            : ""}
                        </span>
                      )}
                    </div>
                    <div className="prob-bar-track">
                      <div
                        className={`prob-bar-fill ${pct >= 55 ? "danger" : ""}`}
                        style={{ width: `${Math.max(2, pct)}%` }}
                      />
                    </div>
                    <div className="prob-val">{p.alive ? `${pct}%` : "0%"}</div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      <div className="metrics-grid">
        <div className="card metric">
          <div className="metric-heading">
            <span>
              <Zap size={16} /> 全场最高击杀预测
            </span>
            <small>{autoSwitchEnabled ? "EMA SMOOTHED" : "SWITCH OFF"}</small>
          </div>
          <strong>{Math.round((killEval?.maxKillProb || 0) * 100)}%</strong>
          <p>
            {!autoSwitchEnabled
              ? "击杀预测切人总开关已关闭"
              : killEval && killEval.maxKillProb >= 0.55
                ? "高危对枪中，优先锁定第一视角"
                : "实时推理已就绪，仅处理真实对战坐标"}
          </p>
        </div>

        <div className="card metric">
          <div className="metric-heading">
            <span>
              <Clapperboard size={16} /> 游戏内 3D 运镜
            </span>
            <small>
              {activeCine
                ? "FLYING"
                : !cinematicEnabled
                  ? !autoSwitchEnabled
                    ? "CONFIG"
                    : "MANUAL"
                  : cineEval?.onGlobalCooldown
                    ? "COOLDOWN"
                    : "STANDBY"}
            </small>
          </div>
          <strong>
            {activeCine
              ? "第三人称运镜中"
              : !cinematicEnabled
                ? !autoSwitchEnabled
                  ? "配置模式 · 自由试飞"
                  : "自动运镜已关闭"
                : "POV 观战中"}
          </strong>
          <p>
            {activeCine
              ? activeCine.name
              : !cinematicEnabled
                ? "自动触发已关闭，面板与 F7 试飞保持自由视角"
                : `已激活 ${cinematics.filter((c) => c.enabled && c.map === mapName).length} 条当前地图预设`}
          </p>
        </div>

        <div className="card metric">
          <div className="metric-heading">
            <span>
              <Film size={16} /> 导播角标层
            </span>
            <small>TRANSPARENT</small>
          </div>
          <strong>观察 HUD</strong>
          <p>在游戏画面叠加运镜状态、打点菜单与当前视角。</p>
        </div>

        <div className="card metric">
          <div className="metric-heading">
            <span>
              <Activity size={16} /> HLAE mirv-script
            </span>
            <small>{snapshot?.hlae?.connected ? "CONNECTED" : "OFFLINE"}</small>
          </div>
          <strong>{snapshot?.hlae?.connected ? "已接管游戏视角" : "等待脚本连入"}</strong>
          <p>ws://127.0.0.1:{snapshot?.hlae?.port ?? 31337}/mirv</p>
        </div>
      </div>

      <div className="bottom-grid">
        <div className="card scene-card">
          <div className="section-inline-heading">
            <span className="eyebrow">LIVE ZONE & COOLDOWN MONITOR ({mapName.toUpperCase()})</span>
            <button type="button" onClick={() => onNavigate("cinematic")}>
              预设轨迹与冷却设置 →
            </button>
          </div>
          <div className="log-list" style={{ marginTop: 14 }}>
            {(cineEval?.zoneScores || []).slice(0, 6).map((z) => (
              <div key={z.id} className="log-item">
                <div>
                  <strong>{z.name}</strong>
                  <span style={{ color: "#7f8f76", marginLeft: 6 }}>
                    {z.triggerType === "zone_empty"
                      ? `${z.team === "ANY" ? "全场" : z.team}无人 · 占用 ${z.occupantCount ?? 0} 人 · 权重 ${z.effectiveWeight} (×2.5)`
                      : z.triggerType === "combat_third_person"
                        ? `交火3P · CT ${z.ctCount ?? 0}/${z.minCTPlayers ?? 1} vs T ${z.tCount ?? 0}/${z.minTPlayers ?? 1} · 锁第一视角`
                        : z.triggerType === "match_pause"
                          ? `暂停运镜 · 权重 ${z.effectiveWeight} · 暂停即播`
                          : `${z.team} · 命中 ${z.matchedCount}/${z.required} · 权重 ${z.effectiveWeight}`}
                  </span>
                </div>
                <span
                  className={`badge ${
                    z.isPlaying
                      ? "cyan"
                      : z.onCooldown || z.roundCapReached || z.dwellLocked || z.suppressedBlocked
                        ? "warn"
                        : ""
                  }`}
                >
                  {z.isPlaying
                    ? "运镜中"
                    : z.onCooldown
                      ? `冷却 ${z.cooldownRemainingSec ?? 0}s`
                      : z.roundCapReached
                        ? "本回合已播"
                        : z.suppressedBlocked
                          ? formatZoneSuppressionText(z) || "已抑制"
                          : z.dwellLocked
                            ? "同人防重播"
                            : formatZoneSuppressionText(z)
                              ? `${Math.round(z.readiness * 100)}% (${formatZoneSuppressionText(z)})`
                              : `${Math.round(z.readiness * 100)}%`}
                </span>
              </div>
            ))}
            {(!cineEval?.zoneScores || cineEval.zoneScores.length === 0) && (
              <div style={{ color: "#687662", fontSize: 11, padding: 12 }}>
                当前地图 ({mapName}) 暂无启用的运镜预设点位，可前往「位置运镜调度」添加或从 HLAE 录制。
              </div>
            )}
          </div>
        </div>

        <div className="card session-card">
          <div className="section-inline-heading">
            <span className="eyebrow">DIRECTOR DECISION LOG</span>
            <button type="button" onClick={() => onNavigate("cinematic")}>
              预设轨迹与细节调控 →
            </button>
          </div>
          <div className="log-list" style={{ marginTop: 14 }}>
            {(cineEval?.logs || []).slice(0, 4).map((l, idx) => (
              <div key={`c-${idx}`} className="log-item">
                <div>
                  <span
                    className={`badge ${l.event === "COMBAT_INTERRUPT" ? "warn" : "cyan"}`}
                    style={{ marginRight: 8 }}
                  >
                    {l.event === "COMBAT_INTERRUPT"
                      ? "交火打断"
                      : l.event === "TRIGGERED"
                        ? "3D运镜"
                        : l.event === "COMBAT3P_EXIT_STOP"
                          ? "3P离区停镜"
                          : l.event === "COMBAT3P_DEATH_DONE"
                            ? "3P减员停镜"
                            : l.event === "ZONE_EXIT_STOP"
                              ? "离区即停"
                              : l.event === "PAUSE_END_STOP"
                                ? "暂停结束停镜"
                                : "轨迹完成"}
                  </span>
                  <span>{l.reason}</span>
                </div>
                <code>{l.at}</code>
              </div>
            ))}
            {(killEval?.history || []).slice(0, 5).map((h, idx) => (
              <div key={`k-${idx}`} className="log-item">
                <div>
                  <span className="badge" style={{ marginRight: 8 }}>
                    切视角
                  </span>
                  <strong>{h.player}</strong>
                  <span style={{ color: "#7f8f76", marginLeft: 6 }}>
                    ({Math.round(h.prob * 100)}% · {h.reason})
                  </span>
                </div>
                <code>{h.at}</code>
              </div>
            ))}
            {!cineEval?.logs?.length && !killEval?.history?.length && (
              <div style={{ color: "#687662", fontSize: 11, padding: 12 }}>
                <ShieldAlert size={14} style={{ verticalAlign: "middle", marginRight: 6 }} />
                导播决策日志将在此实时滚动显示…
              </div>
            )}
          </div>
        </div>
      </div>

      <section className="card shortcuts-panel-card" data-testid="overview-shortcuts-card" style={{ marginTop: 14 }}>
        <div className="section-inline-heading">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Keyboard size={15} className="cyan-text" />
            <span className="eyebrow">CS2 / HLAE 快捷键与手切抑制速查表 (F1–F12 / [ ] \ / 1–0)</span>
            {recordingMode && (
              <span className="badge cyan">打点模式激活中 (mirv_input camera) · 屏幕覆盖层已展开快捷键</span>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {onToggleRecordingMode && (
              <button
                type="button"
                className={`button ${recordingMode ? "active" : "secondary"}`}
                style={{ minHeight: 28, padding: "4px 10px" }}
                onClick={() => void onToggleRecordingMode(!recordingMode)}
              >
                <Video size={13} />
                {recordingMode ? "退出打点模式 (F4)" : "进入打点模式 (F4)"}
              </button>
            )}
            {onCopy && (
              <>
                <button
                  type="button"
                  className="button secondary"
                  style={{ minHeight: 28, padding: "4px 10px" }}
                  onClick={() => onCopy(OBSERVER_BOOTSTRAP_COMMAND)}
                >
                  <Copy size={12} /> 复制广播配置命令
                </button>
              </>
            )}
          </div>
        </div>

        <div className="shortcut-grid">
          {[...RECORDER_SHORTCUTS, ...RECORDER_MENU_SHORTCUTS, ...MANUAL_SPEC_SHORTCUTS].map((sc) => (
            <div key={sc.key} className={`shortcut-card group-${sc.group}`}>
              <div className="shortcut-card-top">
                <kbd className="keycap">{sc.key}</kbd>
                <strong>{sc.label}</strong>
                <code>{sc.cmd}</code>
              </div>
              <p>{sc.desc}</p>
            </div>
          ))}
        </div>

        <div className="flight-controls-strip">
          <span className="flight-strip-title">HLAE 自由运镜操控 (按 F4 进入后生效)：</span>
          {HLAE_CAMERA_CONTROLS.map((fk) => (
            <span key={fk.key} className="flight-key-chip">
              <kbd>{fk.key}</kbd>
              <em>{fk.label}</em>
            </span>
          ))}
        </div>
      </section>
    </div>
  );
};
