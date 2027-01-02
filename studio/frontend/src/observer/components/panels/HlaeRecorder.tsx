import { Input } from '@/components/ui/input';
import { SliderControl } from '../../../design/SliderControl';
import React, { useEffect, useState } from "react";
import { Camera, Copy, Crosshair, Keyboard, Play, Plus, Save, Square, Trash2, Video } from "lucide-react";
import type {
  CinematicPreset,
  EaseMode,
  HlaeStatus,
  LookAtMode,
  MapMeta,
  MovementMode,
  RecorderMenuState,
  TriggerType,
  Waypoint,
} from "../../types";
import {
  HLAE_CAMERA_CONTROLS,
  OBSERVER_BOOTSTRAP_COMMAND,
  MANUAL_SPEC_SHORTCUTS,
  RECORDER_MENU_SHORTCUTS,
  RECORDER_SHORTCUTS,
} from "../../constants/shortcuts";
import { TacticalRadar } from "../TacticalRadar";

interface Props {
  hlae: HlaeStatus;
  maps: Record<string, MapMeta>;
  cinematics?: CinematicPreset[];
  recordingMode?: boolean;
  recorderMenu?: RecorderMenuState;
  onUpdateRecorderMenu?: (patch: Partial<RecorderMenuState>) => Promise<void>;
  onToggleRecordingMode?: (next?: boolean) => Promise<void> | void;
  onCopy: (text: string) => void;
  onSyncWaypoints: (wps: Waypoint[]) => Promise<void>;
  onCaptureFromGame: () => Promise<void>;
  onPlayPath: (payload: { duration: number; ease: EaseMode; waypoints: Waypoint[]; camera?: Record<string, unknown> }) => Promise<void>;
  onStopPath: () => Promise<void>;
  onSavePreset: (payload: {
    clipId: string;
    name: string;
    map: string;
    targetZoneId?: string;
    cameraName?: string;
    cameraWeight?: number;
    zoneWeight?: number;
    movementMode?: MovementMode;
    roundTimeMinSec?: number;
    roundTimeMaxSec?: number;
    durationSec: number;
    ease: EaseMode;
    lookAtMode: LookAtMode;
    triggerType: TriggerType;
    team: "CT" | "T" | "ANY";
    minPlayers: number;
    minCTPlayers?: number;
    minTPlayers?: number;
    stopOnPlayerExit?: boolean;
    waypoints: Waypoint[];
  }) => Promise<void>;
}

function makeFreshClipId(mapName = "de_dust2") {
  const shortMap = mapName.replace("de_", "") || "cam";
  const stamp = String(Date.now()).slice(-6);
  const rand = Math.random().toString(36).slice(2, 5);
  return `${shortMap}_cam_${stamp}_${rand}`;
}

export const HlaeRecorder: React.FC<Props> = ({
  hlae,
  maps,
  cinematics = [],
  recordingMode = false,
  recorderMenu,
  onUpdateRecorderMenu,
  onToggleRecordingMode,
  onCopy,
  onSyncWaypoints,
  onCaptureFromGame,
  onPlayPath,
  onStopPath,
  onSavePreset,
}) => {
  const [mapName, setMapName] = useState("de_dust2");
  const [targetZoneId, setTargetZoneId] = useState(recorderMenu?.targetZoneId || "");
  const [clipId, setClipId] = useState(() => makeFreshClipId("de_dust2"));
  const [clipTitle, setClipTitle] = useState("中路 Xbox 低空扫镜");
  const [cameraWeight, setCameraWeight] = useState(recorderMenu?.cameraWeight ?? 50);
  const [zoneWeight, setZoneWeight] = useState(70);
  const [movementMode, setMovementMode] = useState<MovementMode>("any");
  const [roundTimeMinSec, setRoundTimeMinSec] = useState(5);
  const [roundTimeMaxSec, setRoundTimeMaxSec] = useState(45);
  const [durationSec, setDurationSec] = useState(recorderMenu?.durationSec ?? 5.5);
  const [easeMode, setEaseMode] = useState<EaseMode>("cosine");
  const [lookAtMode, setLookAtMode] = useState<LookAtMode>(recorderMenu?.lookAtMode || "blend");
  const [triggerType, setTriggerType] = useState<TriggerType>(recorderMenu?.triggerType || "zone_entry");
  const [team, setTeam] = useState<"CT" | "T" | "ANY">("T");
  const [minPlayers, setMinPlayers] = useState(2);
  const [minCTPlayers, setMinCTPlayers] = useState(1);
  const [minTPlayers, setMinTPlayers] = useState(1);
  const [stopOnPlayerExit, setStopOnPlayerExit] = useState(Boolean(recorderMenu?.stopOnPlayerExit));
  const [lockTargetAfterSave, setLockTargetAfterSave] = useState(
    recorderMenu?.lockTargetAfterSave !== false
  );
  const [autoClearAfterSave, setAutoClearAfterSave] = useState(
    recorderMenu?.autoClearAfterSave !== false
  );
  const [waypoints, setWaypoints] = useState<Waypoint[]>(hlae.waypoints || []);
  const [savingBusy, setSavingBusy] = useState(false);

  const zonesOnMap = cinematics.filter((c) => c.map === mapName);
  const targetZone = targetZoneId
    ? cinematics.find((c) => c.id === targetZoneId) || null
    : null;
  const nextCamIdx = targetZone ? (targetZone.cameras?.length || 0) + 1 : 1;

  useEffect(() => {
    if (hlae.waypoints) {
      setWaypoints(hlae.waypoints);
    }
  }, [hlae.waypoints]);

  useEffect(() => {
    if (!recorderMenu) return;
    if (recorderMenu.targetZoneId !== undefined) {
      setTargetZoneId(recorderMenu.targetZoneId);
      if (recorderMenu.targetZoneId) {
        const matched = cinematics.find((c) => c.id === recorderMenu.targetZoneId);
        if (matched && matched.map !== mapName) {
          setMapName(matched.map);
        }
      }
    }
    if (recorderMenu.durationSec !== undefined) setDurationSec(recorderMenu.durationSec);
    if (recorderMenu.lookAtMode !== undefined) setLookAtMode(recorderMenu.lookAtMode);
    if (recorderMenu.cameraWeight !== undefined) setCameraWeight(recorderMenu.cameraWeight);
    if (recorderMenu.triggerType !== undefined) setTriggerType(recorderMenu.triggerType);
    if (recorderMenu.stopOnPlayerExit !== undefined) {
      setStopOnPlayerExit(Boolean(recorderMenu.stopOnPlayerExit));
    }
    if (recorderMenu.lockTargetAfterSave !== undefined) {
      setLockTargetAfterSave(Boolean(recorderMenu.lockTargetAfterSave));
    }
    if (recorderMenu.autoClearAfterSave !== undefined) {
      setAutoClearAfterSave(Boolean(recorderMenu.autoClearAfterSave));
    }
  }, [
    recorderMenu?.targetZoneId,
    recorderMenu?.durationSec,
    recorderMenu?.lookAtMode,
    recorderMenu?.cameraWeight,
    recorderMenu?.triggerType,
    recorderMenu?.stopOnPlayerExit,
    recorderMenu?.lockTargetAfterSave,
    recorderMenu?.autoClearAfterSave,
  ]);

  const handleSelectTargetZone = (nextId: string) => {
    setTargetZoneId(nextId);
    void onUpdateRecorderMenu?.({ targetZoneId: nextId });
  };

  // 雷达只提供平面位置，手工航点使用预设高度，朝向由上一航点到新点的方向决定。
  const handleRadarClick = (world: { x: number; y: number; z: number }) => {
    const last = waypoints[waypoints.length - 1];
    const yaw = last
      ? Math.round((Math.atan2(world.y - last.y, world.x - last.x) * 180) / Math.PI)
      : 90;
    const next = [
      ...waypoints,
      { x: world.x, y: world.y, z: 210, rX: 15, rY: yaw, rZ: 0, fov: 90 },
    ];
    setWaypoints(next);
    void onSyncWaypoints(next);
  };

  // 数字输入只改本地航点，点击同步后才写入录制器。
  const updateWp = (idx: number, field: keyof Waypoint, val: number) => {
    const next = waypoints.map((w, i) => (i === idx ? { ...w, [field]: val } : w));
    setWaypoints(next);
  };

  const removeWp = (idx: number) => {
    const next = waypoints.filter((_, i) => i !== idx);
    setWaypoints(next);
    void onSyncWaypoints(next);
  };

  // 选中已有点位时追加编号机位。交火第三视角分别统计两队的最低人数，并把两侧门槛相加作为总人数。
  const handleSave = async () => {
    setSavingBusy(true);
    try {
      await onSavePreset({
        clipId,
        name: clipTitle,
        map: mapName,
        targetZoneId: targetZoneId || undefined,
        cameraName: targetZoneId ? `机位 #${nextCamIdx}` : clipTitle,
        cameraWeight,
        zoneWeight,
        movementMode,
        roundTimeMinSec,
        roundTimeMaxSec,
        durationSec,
        ease: easeMode,
        lookAtMode,
        triggerType,
        team: triggerType === "combat_third_person" ? "ANY" : team,
        minPlayers:
          triggerType === "combat_third_person" ? minCTPlayers + minTPlayers : minPlayers,
        minCTPlayers,
        minTPlayers,
        stopOnPlayerExit,
        waypoints,
      });
      setClipId(makeFreshClipId(mapName));
    } finally {
      setSavingBusy(false);
    }
  };


  return (
    <div className="settings-layout">
      <div className="feature-banner">
        <Video size={34} />
        <div>
          <span className="eyebrow">HLAE CAMERA PATHS</span>
          <h2>HLAE 第三人称运镜录制</h2>
          <p>
            <code>F4</code> 进入打点；<code>F5</code> 采样；<code>F8</code> 保存并继续录制同点位机位；<code>F10</code> 清空并开始新路径。<code>F1–F3</code>、<code>[ ]</code> 和 <code>\</code> 切换目标或参数。
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          {onToggleRecordingMode && (
            <button
              type="button"
              data-testid="toggle-rec-mode-btn"
              className={`button ${recordingMode ? "active" : "primary"}`}
              style={{ minHeight: 30, padding: "5px 12px" }}
              onClick={() => void onToggleRecordingMode(!recordingMode)}
            >
              <Video size={14} />
              {recordingMode ? "退出打点模式 (F4)" : "进 HLAE 打点模式 (F4)"}
            </button>
          )}
          <span className="feature-tag">
            {recordingMode ? "REC MODE · mirv_input" : hlae.connected ? "HLAE LIVE SYNC" : "WAITING HLAE"}
          </span>
        </div>
      </div>

      <div className="director-stage-grid">
        <section className="card">
          <div className="monitor-heading">
            <div>
              <span className={`live-pill ${hlae.connected ? "demo" : ""}`}>
                <i /> {hlae.connected ? "HLAE CONNECTED" : "MAP TRAJECTORY PICKER"}
              </span>
              <span className="monitor-caption">点击雷达添加航点，或直接采集游戏内自由镜头</span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button
                type="button"
                className="button secondary"
                style={{ minHeight: 26, padding: "3px 10px" }}
                disabled={!hlae.connected}
                onClick={() => void onCaptureFromGame()}
                title="需要已连接 CS2 HLAE"
              >
                <Crosshair size={12} /> 采集游戏当前镜头
              </button>
              <select
                value={mapName}
                onChange={(e) => {
                  const nextMap = e.target.value;
                  setMapName(nextMap);
                  if (targetZoneId) {
                    handleSelectTargetZone("");
                  }
                }}
                style={{ width: 135, padding: "4px 8px", fontSize: 10 }}
              >
                {Object.keys(maps).map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="radar-stage">
            <TacticalRadar
              mapName={mapName}
              mapMeta={maps[mapName] || maps.de_dust2}
              cinematics={zonesOnMap}
              selectedZoneId={targetZoneId || undefined}
              waypoints={waypoints}
              onMapClick={handleRadarClick}
            />
          </div>

          <div className="monitor-footer">
            <span>当前共 {waypoints.length} 个 3D 航点 (Catmull-Rom + Quaternion Slerp)</span>
            <button
              type="button"
              className="button secondary"
              style={{ minHeight: 24, padding: "3px 10px" }}
              onClick={() => {
                setWaypoints([]);
                void onSyncWaypoints([]);
              }}
            >
              清空路径点
            </button>
          </div>
        </section>

        <section className="card" style={{ padding: 18 }}>
          <div className="card-heading">
            <div>
              <span>SAVE TO ZONE MULTI-CAMERA POOL</span>
              <h3>单点位多镜头录制池 · 与覆盖层菜单双向同步</h3>
            </div>
            <Camera size={17} />
          </div>

          <div style={{ marginBottom: 6, fontSize: 10.5, color: "var(--nx-muted)" }}>
            点击切换目标点位池（与游戏内 <kbd>[</kbd>/<kbd>]</kbd> 快捷键实时同步）：
          </div>
          <div className="recorder-zone-pills">
            <button
              type="button"
              data-testid="recorder-target-new"
              className={`recorder-zone-pill is-new ${!targetZoneId ? "selected" : ""}`}
              onClick={() => handleSelectTargetZone("")}
            >
              <span>★ 新建独立点位</span>
              <small>+机位 #1</small>
            </button>
            {zonesOnMap.map((z) => (
              <button
                key={z.id}
                type="button"
                className={`recorder-zone-pill ${targetZoneId === z.id ? "selected" : ""}`}
                onClick={() => handleSelectTargetZone(z.id)}
              >
                <span>{z.name}</span>
                <small>
                  {z.cameras?.length || 1}机位 · 下个#{((z.cameras?.length || 0) + 1)}
                </small>
              </button>
            ))}
          </div>

          <div className="recorder-inline-toggles">
            <button
              type="button"
              className={`recorder-inline-toggle ${lockTargetAfterSave ? "is-on" : ""}`}
              onClick={() => {
                const next = !lockTargetAfterSave;
                setLockTargetAfterSave(next);
                void onUpdateRecorderMenu?.({ lockTargetAfterSave: next });
              }}
            >
              <span>多机位连录(新建后锁同点位): {lockTargetAfterSave ? "ON" : "OFF"}</span>
            </button>
            <button
              type="button"
              className={`recorder-inline-toggle ${autoClearAfterSave ? "is-on" : ""}`}
              onClick={() => {
                const next = !autoClearAfterSave;
                setAutoClearAfterSave(next);
                void onUpdateRecorderMenu?.({ autoClearAfterSave: next });
              }}
            >
              <span>F8 保存后自动清航点: {autoClearAfterSave ? "ON" : "OFF"}</span>
            </button>
            <button
              type="button"
              className={`recorder-inline-toggle ${stopOnPlayerExit ? "is-on" : ""}`}
              onClick={() => {
                const next = !stopOnPlayerExit;
                setStopOnPlayerExit(next);
                void onUpdateRecorderMenu?.({ stopOnPlayerExit: next });
              }}
            >
              <span>本机位离区即停: {stopOnPlayerExit ? "ON" : "OFF"}</span>
            </button>
          </div>

          {targetZone && (
            <div className="recorder-pool-preview">
              <div className="recorder-pool-preview-head">
                <strong>目标点位「{targetZone.name}」已有 {(targetZone.cameras || []).length} 条镜头路径</strong>
                <span>按 F8 或点击下方保存 → 自动追加 +机位 #{nextCamIdx}</span>
              </div>
              <div className="recorder-pool-items">
                {(targetZone.cameras || []).map((c, idx) => (
                  <span key={c.id} className="recorder-pool-chip">
                    #{idx + 1} {c.name} · W{c.weight} · {c.camera.durationSec}s · {c.waypoints.length}pt
                    {c.stopOnPlayerExit ? " · 离停" : ""}
                  </span>
                ))}
                <span className="recorder-pool-chip is-next">
                  + 机位 #{nextCamIdx} · W{cameraWeight} · {durationSec}s · {waypoints.length}pt
                </span>
              </div>
            </div>
          )}

          <div className="form-grid">
            <label className="field">
              <span>{targetZoneId ? "新追加机位名称" : "新建点位显示名称"}</span>
              <Input value={clipTitle} onChange={(e) => setClipTitle(e.target.value)} />
            </label>
            <label className="field">
              <span>轨迹 ID (Preset / Camera ID)</span>
              <Input value={clipId} onChange={(e) => setClipId(e.target.value)} />
            </label>
            <label className="field">
              <span>镜头随机抽取权重 <small>{cameraWeight}</small></span>
              <SliderControl
                type="range"
                min={5}
                max={100}
                step={5}
                value={cameraWeight}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setCameraWeight(v);
                  void onUpdateRecorderMenu?.({ cameraWeight: v });
                }}
              />
            </label>
            <label className="field">
              <span>飞行时长 <small>{durationSec} s</small></span>
              <div className="duration-input-row">
                <SliderControl
                  type="range"
                  min={0.5}
                  max={60}
                  step={0.1}
                  value={Math.min(60, Math.max(0.5, durationSec))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setDurationSec(v);
                    void onUpdateRecorderMenu?.({ durationSec: v });
                  }}
                />
                <div className="duration-num-wrap">
                  <Input
                    type="number"
                    min={0.3}
                    max={180}
                    step={0.1}
                    value={durationSec}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v) && v >= 0.3 && v <= 180) {
                        const rounded = Number(v.toFixed(2));
                        setDurationSec(rounded);
                        void onUpdateRecorderMenu?.({ durationSec: rounded });
                      }
                    }}
                  />
                  <em>s</em>
                </div>
              </div>
            </label>
            <label className="field">
              <span>加减速曲线</span>
              <select value={easeMode} onChange={(e) => setEaseMode(e.target.value as EaseMode)}>
                <option value="cosine">Cosine Ease-In-Out (慢启慢停)</option>
                <option value="cubic">Cubic (加速推进)</option>
                <option value="ease_out">Ease-Out (顺滑切入)</option>
                <option value="linear">Linear (匀速轨道)</option>
              </select>
            </label>
            <label className="field">
              <span>镜头朝向模式 (LookAt)</span>
              <select
                value={lookAtMode}
                onChange={(e) => {
                  const next = e.target.value as LookAtMode;
                  setLookAtMode(next);
                  void onUpdateRecorderMenu?.({ lookAtMode: next });
                }}
              >
                <option value="blend">混合模式 (路径角度 + 自动追踪)</option>
                <option value="track_centroid">自动追踪选手群体中心</option>
                <option value="track_lead">自动锁焦领头选手</option>
                <option value="path">严格按路径点预设角度</option>
              </select>
            </label>

            {!targetZoneId && (
              <>
                <label className="field">
                  <span>触发条件 & 行动姿态模式</span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <select
                      value={triggerType}
                      onChange={(e) => {
                        const next = e.target.value as TriggerType;
                        setTriggerType(next);
                        void onUpdateRecorderMenu?.({ triggerType: next });
                        if (next === "zone_empty") {
                          setTeam("ANY");
                          setZoneWeight(95);
                          setMovementMode("any");
                          setRoundTimeMinSec(6);
                          setRoundTimeMaxSec(105);
                        } else if (next === "combat_third_person") {
                          setTeam("ANY");
                          setZoneWeight(90);
                          setMovementMode("any");
                          setRoundTimeMinSec(5);
                          setRoundTimeMaxSec(105);
                        } else if (next === "match_pause") {
                          setTeam("ANY");
                          setZoneWeight(80);
                          setMovementMode("any");
                          setRoundTimeMinSec(0);
                          setRoundTimeMaxSec(115);
                        }
                      }}
                    >
                      <option value="zone_entry">点位进入/架枪</option>
                      <option value="zone_empty">指定区域无人 (高概率 ×2.5)</option>
                      <option value="combat_third_person">交火第三视角 (双向入区锁视角)</option>
                      <option value="match_pause">暂停时运镜 (战术/技术暂停)</option>
                      <option value="round_freeze_start">开局全景</option>
                      <option value="bomb_planted">下包后环绕</option>
                      <option value="site_retake">CT 回防</option>
                      <option value="mid_standoff">中路对峙</option>
                    </select>
                    <select
                      value={triggerType === "zone_empty" || triggerType === "combat_third_person" || triggerType === "match_pause" ? "any" : movementMode}
                      disabled={triggerType === "zone_empty" || triggerType === "combat_third_person" || triggerType === "match_pause"}
                      onChange={(e) => setMovementMode(e.target.value as MovementMode)}
                    >
                      <option value="any">任意方向</option>
                      <option value="directional">指定方向</option>
                      <option value="stationary_hold">原地架枪</option>
                      <option value="trajectory">行动轨迹</option>
                    </select>
                  </div>
                </label>
                <label className="field">
                  <span>
                    {triggerType === "zone_empty"
                      ? "空区检测阵营 (要求 0 人)"
                      : triggerType === "combat_third_person"
                        ? "双方分别入区人数 (CT / T)"
                        : triggerType === "match_pause"
                          ? "暂停触发说明"
                          : "触发阵营 & 最少人数"}
                  </span>
                  {triggerType === "match_pause" ? (
                    <span className="badge cyan" style={{ alignSelf: "flex-start" }}>
                      战术 / 技术暂停全局自动按权重抽取
                    </span>
                  ) : triggerType === "combat_third_person" ? (
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span className="badge cyan">CT≥</span>
                      <Input
                        type="number"
                        min={1}
                        max={5}
                        value={minCTPlayers}
                        onChange={(e) => setMinCTPlayers(Math.max(1, Math.min(5, Number(e.target.value) || 1)))}
                        style={{ width: 54, textAlign: "center" }}
                      />
                      <span className="badge warn">T≥</span>
                      <Input
                        type="number"
                        min={1}
                        max={5}
                        value={minTPlayers}
                        onChange={(e) => setMinTPlayers(Math.max(1, Math.min(5, Number(e.target.value) || 1)))}
                        style={{ width: 54, textAlign: "center" }}
                      />
                    </div>
                  ) : (
                    <div style={{ display: "flex", gap: 8 }}>
                      <select
                        style={{ flex: 1, minWidth: 0 }}
                        value={team}
                        onChange={(e) => setTeam(e.target.value as "CT" | "T" | "ANY")}
                      >
                        <option value="T">T 方</option>
                        <option value="CT">CT 方</option>
                        <option value="ANY">双方 (全场)</option>
                      </select>
                      {triggerType === "zone_empty" ? (
                        <span className="badge lime" style={{ alignSelf: "center", whiteSpace: "nowrap" }}>
                          0 人 · ×2.5
                        </span>
                      ) : (
                        <Input
                          type="number"
                          min={1}
                          max={5}
                          value={minPlayers}
                          onChange={(e) => setMinPlayers(Number(e.target.value) || 2)}
                          style={{ width: 68, textAlign: "center" }}
                        />
                      )}
                    </div>
                  )}
                </label>
                <label className="field">
                  <span>新建点位权重 <small>{zoneWeight}</small></span>
                  <SliderControl
                    type="range"
                    min={1}
                    max={100}
                    step={1}
                    value={zoneWeight}
                    onChange={(e) => setZoneWeight(Number(e.target.value))}
                  />
                </label>
                <label className="field">
                  <span>回合时间范围标记 (秒) <small>{roundTimeMinSec}–{roundTimeMaxSec}s</small></span>
                  <div style={{ display: "flex", gap: 8 }}>
                    <Input
                      type="number"
                      min={0}
                      max={115}
                      value={roundTimeMinSec}
                      onChange={(e) => setRoundTimeMinSec(Number(e.target.value) || 0)}
                    />
                    <Input
                      type="number"
                      min={0}
                      max={115}
                      value={roundTimeMaxSec}
                      onChange={(e) => setRoundTimeMaxSec(Number(e.target.value) || 45)}
                    />
                  </div>
                </label>
              </>
            )}
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 8 }}>
            <button
              type="button"
              className="button secondary"
              disabled={waypoints.length < 2}
              onClick={() =>
                void onPlayPath({
                  duration: durationSec,
                  ease: easeMode,
                  waypoints,
                  camera: { durationSec, easeMode, lookAtMode },
                })
              }
            >
              <Play size={14} /> 游戏内第三人称试飞
            </button>
            <button
              type="button"
              className="button secondary"
              onClick={() => void onStopPath()}
            >
              <Square size={14} /> 停止试飞
            </button>
            <button
              type="button"
              className="button primary"
              disabled={waypoints.length < 2 || savingBusy}
              onClick={() => void handleSave()}
            >
              <Save size={14} />
              {savingBusy
                ? "正在保存…"
                : targetZoneId
                  ? `追加为该点位 机位 #${nextCamIdx}`
                  : "新建点位并保存镜头"}
            </button>
          </div>
        </section>
      </div>

      <section className="card shortcuts-panel-card" data-testid="hlae-shortcuts-card">
        <div className="section-inline-heading" style={{ marginBottom: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <Keyboard size={14} className="cyan-text" />
            <strong style={{ fontSize: 12 }}>全部录制快捷键与保存提示 (F4–F12)</strong>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="button secondary"
              style={{ minHeight: 26, padding: "3px 9px" }}
              onClick={() => onCopy(OBSERVER_BOOTSTRAP_COMMAND)}
            >
              <Copy size={11} /> 复制广播配置命令
            </button>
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
          <span className="flight-strip-title">mirv_input camera 飞行控制：</span>
          {HLAE_CAMERA_CONTROLS.map((fk) => (
            <span key={fk.key} className="flight-key-chip">
              <kbd>{fk.key}</kbd>
              <em>{fk.label}</em>
            </span>
          ))}
        </div>
      </section>

      <section className="card" style={{ padding: 18 }}>
        <div className="card-heading">
          <div>
            <span>WAYPOINT SPLINE TABLE</span>
            <h3>3D 路径点精修表 (支持双向同步 HLAE mirv_campath)</h3>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                const next = [
                  ...waypoints,
                  { x: 0, y: 0, z: 220, rX: 15, rY: 90, rZ: 0, fov: 90 },
                ];
                setWaypoints(next);
              }}
            >
              <Plus size={13} /> 手动加点
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => void onSyncWaypoints(waypoints)}
            >
              同步路径至 HLAE
            </button>
          </div>
        </div>

        <table className="waypoint-table">
          <thead>
            <tr>
              <th>#</th>
              <th>X</th>
              <th>Y</th>
              <th>Z</th>
              <th>Pitch (rX)</th>
              <th>Yaw (rY)</th>
              <th>Roll (rZ)</th>
              <th>FOV</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {waypoints.map((w, idx) => (
              <tr key={idx}>
                <td style={{ color: "var(--lime)", fontWeight: 700 }}>{idx + 1}</td>
                {(["x", "y", "z", "rX", "rY", "rZ", "fov"] as const).map((field) => (
                  <td key={field}>
                    <Input
                      type="number"
                      value={w[field]}
                      onChange={(e) => updateWp(idx, field, Number(e.target.value) || 0)}
                    />
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    className="button secondary"
                    style={{ minHeight: 26, padding: "3px 8px" }}
                    onClick={() => removeWp(idx)}
                  >
                    <Trash2 size={12} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
};
