import React, { useEffect, useState } from "react";
import { io } from "socket.io-client";
import type { DirectorSnapshot, RecorderNotice } from "../types";
import {
  HLAE_CAMERA_CONTROLS,
  RECORDER_MENU_SHORTCUTS,
  RECORDER_SHORTCUTS,
} from "../constants/shortcuts";
import "../styles/observer.css";

function fmtCoord(v: unknown, digits = 0): string {
  return typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : "--";
}

const MENU_LOOKAT_LABELS: Record<string, string> = {
  blend: "混合追踪",
  path: "纯路径角",
  track_centroid: "群体中心",
  track_lead: "锁焦领头",
};

const MENU_TRIGGER_LABELS: Record<string, string> = {
  zone_entry: "点位进入/架枪",
  zone_empty: "区域无人空镜",
  combat_third_person: "交火第三视角",
  match_pause: "暂停时运镜",
  round_freeze_start: "开局慢镜全景",
  bomb_planted: "下包残局环绕",
  site_retake: "CT 回防包点",
  mid_standoff: "中路对峙扫镜",
};

const noticeDurationMs = 3600;
const keyHighlightMs = 1800;
const recorderNotice = (notice: RecorderNotice | null | undefined): notice is RecorderNotice =>
  !!notice && !!notice.message && Number.isFinite(notice.at) &&
  (/^(F(?:[1-9]|1[0-2])|\[|\]|\\)$/.test(notice.key ?? "") ||
    /^(recorder_|waypoint|path_rec_|preset_|preview_|entered_recording_mode$|exited_recording_mode$)/.test(notice.action));

function CameraSuppression({ switches }: { switches: NonNullable<DirectorSnapshot["switches"]> }) {
  const [now, setNow] = useState(Date.now);
  const deadline = switches.manualSuppressUntil || switches.cinematicTakeoverUntil || 0;
  useEffect(() => {
    setNow(Date.now());
    if (deadline <= Date.now()) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= deadline) window.clearInterval(timer);
    }, 32);
    return () => window.clearInterval(timer);
  }, [deadline]);

  const duration = switches.manualSuppressMs || 1000;
  const remaining = Math.max(0, Math.min(duration, deadline - now));
  const active = remaining > 0;
  const label = active
    ? switches.manualSuppressUntil ? "摄像机抑制中" : "自动运镜已暂停"
    : switches.manualSuppressEnabled ? "摄像机抑制待触发" : "摄像机抑制已关闭";
  return <div className={`program-camera-suppression${active ? " is-active" : ""}`} data-testid="observer-camera-suppression">
    <div className="program-suppression-line">
      <span className="program-suppression-dot" aria-hidden="true" />
      <strong role="status">{label}</strong>
      {active && <span className="program-suppression-time">{(Math.ceil(remaining / 100) / 10).toFixed(1)} s</span>}
    </div>
    {active && <div className="program-suppression-track" role="progressbar" aria-label="抑制剩余时间"
      aria-valuemin={0} aria-valuemax={duration} aria-valuenow={remaining}>
      <div style={{ transform: `scaleX(${remaining / duration})` }} />
    </div>}
  </div>;
}

export const ProgramOutput: React.FC = () => {
  const [snapshot, setSnapshot] = useState<DirectorSnapshot | null>(null);
  const [liveNotice, setLiveNotice] = useState<RecorderNotice | null>(null);
  const [activeKey, setActiveKey] = useState("");

  useEffect(() => {
    const socket = io("/observer", { autoConnect: false });
    let fetchStatus: AbortController | undefined;
    let seenTick = false;
    // 状态快照和实时事件都可能携带同一条录制提示，只显示仍在有效期内且更新的提示。
    const updateNotice = (notice?: RecorderNotice | null) => {
      if (!recorderNotice(notice) || Date.now() - notice.at >= noticeDurationMs) return;
      setLiveNotice((previous) => !previous || notice.at > previous.at ? notice : previous);
    };
    const updateSnapshot = (next: DirectorSnapshot) => {
      setSnapshot(next);
      updateNotice(next.recorder?.lastNotice);
    };
    const clear = () => {
      fetchStatus?.abort();
      setSnapshot(null);
      setLiveNotice(null);
    };
    socket.on("director:tick", (next: DirectorSnapshot) => {
      seenTick = true;
      updateSnapshot(next);
    });
    socket.on("hlae:notice", updateNotice);
    // 每次连接先补一份状态，首个实时帧到达后丢弃尚未返回的 HTTP 快照。
    socket.on("connect", () => {
      seenTick = false;
      fetchStatus?.abort();
      const request = new AbortController();
      fetchStatus = request;
      void fetch("/api/observer/status", { cache: "no-store", signal: request.signal })
        .then(async (response) => {
          if (!response.ok) return;
          const data = await response.json();
          if (request.signal.aborted || seenTick) return;
          if (data.snapshot) updateSnapshot(data.snapshot);
          else if (data.recorder?.lastNotice) updateNotice(data.recorder.lastNotice);
        })
        .catch(() => {});
    });
    socket.on("disconnect", clear);
    socket.connect();
    return () => {
      fetchStatus?.abort();
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!liveNotice) {
      setActiveKey("");
      return;
    }
    const age = Math.max(0, Date.now() - liveNotice.at);
    setActiveKey(age < keyHighlightMs ? liveNotice.key || "" : "");
    const highlight = setTimeout(() => setActiveKey(""), Math.max(0, keyHighlightMs - age));
    const expiry = setTimeout(() => setLiveNotice((current) => current === liveNotice ? null : current), Math.max(0, noticeDurationMs - age));
    return () => {
      clearTimeout(highlight);
      clearTimeout(expiry);
    };
  }, [liveNotice]);

  const playback = snapshot?.cineEval?.activePlayback;
  const activeCine = playback?.isManual ? playback : null;
  const recordingMode = Boolean(
    snapshot?.recorder?.recordingMode ?? snapshot?.hlae?.recordingMode
  );
  const pathRecActive = Boolean(snapshot?.recorder?.pathRecActive);
  const wpCount = Number(
    snapshot?.recorder?.waypointsCount ?? snapshot?.hlae?.waypoints?.length ?? 0
  );
  const waypointsList = snapshot?.recorder?.waypoints ?? snapshot?.hlae?.waypoints ?? [];
  const pathLength = Number(snapshot?.recorder?.pathLength ?? 0);
  const estSpeed = Number(snapshot?.recorder?.estimatedSpeed ?? 0);
  const recMap = snapshot?.recorder?.map || snapshot?.frame?.map || "待同步";
  const recMenu = snapshot?.recorder?.menu ?? snapshot?.hlae?.recorderMenu;
  const camView = snapshot?.recorder?.view;
  const cineProgress = Math.max(0, Math.min(100, Math.round((activeCine?.progress || 0) * 100)));

  const targetZoneId = recMenu?.targetZoneId || "";
  const targetZoneName = recMenu?.targetZoneName || "";
  const targetCameras = recMenu?.targetZoneCameras || [];
  const nextCamIdx = recMenu?.nextCameraIndex || targetCameras.length + 1;
  const availableZones = recMenu?.availableZones || [];
  const menuOpen = recMenu ? recMenu.menuOpen !== false : true;
  const selectedRow = Number(recMenu?.selectedRow ?? 0);

  const readinessStep = wpCount === 0 ? 1 : wpCount === 1 ? 2 : 3;
  const readinessText =
    wpCount === 0
      ? "① 飞往起飞点 → 按 F5 打第 1 点（或 F11 连续采样）"
      : wpCount === 1
        ? "② 已打起点 → 飞往下一机位再按 F5（至少 2 点才可试飞/保存）"
        : `③ 路径就绪 (${wpCount}点 · 约${Math.round(pathLength)}u · ${Math.round(estSpeed)}u/s) → 按 F7 试飞 / 按 F8 ${
            targetZoneId ? `追加机位 #${nextCamIdx}` : "保存为新点位"
          }`;

  const menuRows = [
    {
      idx: 0,
      label: "保存目标 [ ]",
      value: targetZoneId
        ? `${targetZoneName || targetZoneId} (+机位#${nextCamIdx})`
        : "★ 新建独立点位 (#1)",
      accent: targetZoneId ? "cyan" : "lime",
    },
    {
      idx: 1,
      label: "多机位连录",
      value: recMenu?.lockTargetAfterSave ? "ON · 新建后锁同点位" : "OFF · 每次独立点位",
      accent: recMenu?.lockTargetAfterSave ? "cyan" : "muted",
    },
    {
      idx: 2,
      label: "F8后清航点",
      value: recMenu?.autoClearAfterSave ? "ON · 存完自动清空" : "OFF · 保留当前航点",
      accent: recMenu?.autoClearAfterSave ? "lime" : "muted",
    },
    {
      idx: 3,
      label: "轨迹时长",
      value: `${Number(recMenu?.durationSec ?? 5.2).toFixed(1)}s`,
      accent: "default",
    },
    {
      idx: 4,
      label: "朝向 LookAt",
      value: MENU_LOOKAT_LABELS[recMenu?.lookAtMode || "blend"] || (recMenu?.lookAtMode || "blend"),
      accent: "default",
    },
    targetZoneId
      ? {
          idx: 5,
          label: "机位随机权重",
          value: `W = ${recMenu?.cameraWeight ?? 50}`,
          accent: "default",
        }
      : {
          idx: 5,
          label: "新建触发类型",
          value: MENU_TRIGGER_LABELS[recMenu?.triggerType || "zone_entry"] || "入区前瞻",
          accent: recMenu?.triggerType === "combat_third_person" ? "amber" : "default",
        },
    {
      idx: 6,
      label: "离区即停",
      value: recMenu?.stopOnPlayerExit ? "ON · 离开区域立即停镜" : "OFF · 播完当前轨迹",
      accent: recMenu?.stopOnPlayerExit ? "amber" : "muted",
    },
  ];

  const getDynamicShortcutMeta = (sc: (typeof RECORDER_SHORTCUTS)[number]) => {
    const primary = sc.key === "F5" || sc.key === "F8" || sc.key === "F10";
    let label = sc.label;
    let disabled = false;
    if (sc.key === "F5") {
      label = wpCount === 0 ? "打起点 (#1)" : `加航点 (#${wpCount + 1})`;
    } else if (sc.key === "F6") {
      disabled = wpCount < 1;
      label = wpCount >= 1 ? `删点 #${wpCount}` : "无点可撤";
    } else if (sc.key === "F7") {
      disabled = wpCount < 2;
      label = wpCount >= 2 ? `试飞 ${Number(recMenu?.durationSec ?? 5.2).toFixed(1)}s` : "试飞(需≥2点)";
    } else if (sc.key === "F8") {
      disabled = wpCount < 2;
      label =
        wpCount < 2
          ? "保存(需≥2点)"
          : targetZoneId
            ? `追加 机位#${nextCamIdx}`
            : "保存为新点位";
    } else if (sc.key === "F10") {
      disabled = wpCount === 0;
      label = wpCount > 0 ? `清空 ${wpCount} 点` : "已清空";
    }
    return { primary, label, disabled };
  };

  return (
    <div className="fo-program-hud">
      <div className="program-stage" aria-label="AI 导播屏幕覆盖层">
        {snapshot?.switches && <CameraSuppression switches={snapshot.switches} />}
        {liveNotice && (
          <div
            className={`program-action-toast tone-${liveNotice.tone || "info"}`}
            data-testid="overlay-action-toast"
          >
            {liveNotice.key && <kbd className="toast-key">{liveNotice.key}</kbd>}
            <div className="toast-body">
              <strong>
                {liveNotice.action === "preset_saved"
                  ? "预设保存成功"
                  : liveNotice.action === "entered_recording_mode"
                    ? "进入运镜打点模式"
                    : liveNotice.action === "exited_recording_mode"
                      ? "退出运镜打点模式"
                      : liveNotice.action === "recorder_menu"
                        ? "打点菜单调整"
                        : "HLAE 录镜操作"}
              </strong>
              <span>{liveNotice.message}</span>
            </div>
          </div>
        )}

        {/* Dynamic HLAE Recording Mode HUD — ONLY mounted when F4 Recording Mode is active */}
        {recordingMode && (
          <>
            <div className="program-rec-topbar" data-testid="overlay-recording-hud">
              <div className="rec-status-pill">
                <span className="rec-dot" />
                <div>
                  <div className="rec-title-badges">
                    <strong>HLAE 运镜打点</strong>
                    <span className="rec-map-chip">{recMap}</span>
                    <span className={`rec-target-chip ${targetZoneId ? "append" : "new"}`}>
                      {targetZoneId
                        ? `目标: ${targetZoneName || targetZoneId} → +机位#${nextCamIdx}`
                        : "目标: 新建独立点位 (#1)"}
                    </span>
                  </div>
                  <div className={`rec-readiness-pill step-${readinessStep}`}>{readinessText}</div>
                </div>
              </div>

              <div className="rec-metrics-strip">
                <div className="rec-metric-cell">
                  <small>已记录航点 · 估算行程</small>
                  <b>
                    {wpCount} PTS · {Math.round(pathLength)}u
                  </b>
                </div>
                {pathRecActive && (
                  <div className="rec-sampling-badge">
                    <span className="rec-dot" />
                    <span>连续采样中 · F12 结束抽稀</span>
                  </div>
                )}
                <div className="rec-metric-cell mono">
                  <small>CAMERA POS (X,Y,Z) / PITCH·YAW·ROLL / FOV</small>
                  <b>
                    {camView
                      ? `(${fmtCoord(camView.x)}, ${fmtCoord(camView.y)}, ${fmtCoord(camView.z)}) · P ${fmtCoord(camView.rX, 1)}° Y ${fmtCoord(camView.rY, 1)}° R ${fmtCoord(camView.rZ, 1)}° · FOV ${fmtCoord(camView.fov, 0)}`
                      : "WAITING VIEW TELEMETRY"}
                  </b>
                </div>
              </div>
            </div>

            {/* Left-Docked Interactive Recording Menu (Controlled by F1/F2/F3/[/]/\) */}
            <div
              className={`program-rec-menu ${menuOpen ? "is-open" : "is-collapsed"}`}
              data-testid="overlay-recording-menu"
            >
              <div className="rec-menu-header">
                <div className="rec-menu-title">
                  <span className="dot-cyan" />
                  <strong>单点多机位录制菜单</strong>
                </div>
                <span className="rec-menu-toggle-hint">
                  <kbd>\</kbd> {menuOpen ? "折叠" : "展开"}
                </span>
              </div>

              {menuOpen ? (
                <>
                  <div className="rec-menu-keys-bar">
                    <span><kbd>F1</kbd>/<kbd>F2</kbd> 选行</span>
                    <span><kbd>F3</kbd> 改值</span>
                    <span><kbd>[</kbd>/<kbd>]</kbd> 切点位池</span>
                  </div>

                  <div className="rec-menu-rows">
                    {menuRows.map((row) => (
                      <div
                        key={row.idx}
                        className={`rec-menu-row ${selectedRow === row.idx ? "is-selected" : ""}`}
                      >
                        <span className="rm-label">{row.label}</span>
                        <span className={`rm-value accent-${row.accent}`}>{row.value}</span>
                      </div>
                    ))}
                  </div>

                  <div className="rec-menu-cameras">
                    <div className="rmc-head">
                      <span>
                        {targetZoneId
                          ? `当前点位机位池 (${targetCameras.length} → 下次 +机位#${nextCamIdx})`
                          : `地图 ${recMap} 已有 ${availableZones.length} 个点位`}
                      </span>
                    </div>
                    {targetZoneId ? (
                      <div className="rmc-list">
                        {targetCameras.map((c, idx) => (
                          <div key={c.id} className="rmc-item">
                            <span className="rmc-name">
                              #{idx + 1} {c.name}
                            </span>
                            <span className="rmc-meta">
                              W{c.weight} · {c.durationSec.toFixed(1)}s · {c.waypointsCount}pt
                              {c.stopOnPlayerExit ? " · 离停" : ""}
                            </span>
                          </div>
                        ))}
                        <div className="rmc-item is-next">
                          <span className="rmc-name">+ 机位 #{nextCamIdx} (本次 F8 保存)</span>
                          <span className="rmc-meta">
                            W{recMenu?.cameraWeight ?? 50} · {Number(recMenu?.durationSec ?? 5.2).toFixed(1)}s · {wpCount}pt
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="rmc-empty-hint">
                        按 <kbd>]</kbd> 可直接选中已有某点位继续录制第 2/3/... 条镜头路径；保持此项则 F8 新建独立点位
                      </div>
                    )}
                  </div>

                  {waypointsList.length > 0 && (
                    <div className="rec-waypoints-mini">
                      <div className="rwm-head">
                        <span>最近航点轨迹 ({waypointsList.length})</span>
                        <span>{estSpeed > 0 ? `均速 ${Math.round(estSpeed)} u/s` : "等待第 2 点"}</span>
                      </div>
                      <div className="rwm-list">
                        {waypointsList.slice(-4).map((wp, i, arr) => {
                          const realIdx = waypointsList.length - arr.length + i + 1;
                          return (
                            <div key={realIdx} className="rwm-row">
                              <span className="rwm-idx">#{realIdx}</span>
                              <span className="rwm-coord">
                                ({Math.round(wp.x)}, {Math.round(wp.y)}, {Math.round(wp.z)})
                              </span>
                              <span className="rwm-fov">FOV {Math.round(wp.fov)}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="rec-menu-collapsed-summary">
                  目标: {targetZoneId ? `${targetZoneName} (+#${nextCamIdx})` : "新建点位"} · {wpCount}pt ·{" "}
                  {Number(recMenu?.durationSec ?? 5.2).toFixed(1)}s
                </div>
              )}
            </div>

            <div className="program-rec-dock" data-testid="overlay-recording-shortcuts">
              <div className="rec-shortcuts-row">
                {RECORDER_SHORTCUTS.map((sc) => {
                  const isTriggered = activeKey === sc.key;
                  const meta = getDynamicShortcutMeta(sc);
                  return (
                    <div
                      key={sc.key}
                      className={`hud-key-pill group-${sc.group} ${meta.primary ? "is-primary" : ""} ${
                        meta.disabled ? "is-disabled" : ""
                      } ${isTriggered ? "is-triggered" : ""}`}
                    >
                      <kbd>{sc.key}</kbd>
                      <span>{meta.label}</span>
                    </div>
                  );
                })}
              </div>
              <div className="rec-menu-keys-strip">
                <span className="flight-label">菜单切换</span>
                {RECORDER_MENU_SHORTCUTS.map((mc) => {
                  const isTriggered =
                    activeKey === mc.key || (mc.key === "[ / ]" && (activeKey === "[" || activeKey === "]"));
                  return (
                    <span
                      key={mc.key}
                      className={`hud-flight-item ${isTriggered ? "is-triggered" : ""}`}
                    >
                      <kbd>{mc.key}</kbd>
                      <em>{mc.label}</em>
                    </span>
                  );
                })}
              </div>
              <div className="rec-flight-row">
                <span className="flight-label">飞行操控</span>
                {HLAE_CAMERA_CONTROLS.map((fk) => (
                  <span key={fk.key} className="hud-flight-item">
                    <kbd>{fk.key}</kbd>
                    <em>{fk.label}</em>
                  </span>
                ))}
              </div>
            </div>
          </>
        )}

        {activeCine && (
          <div className={`program-cine-topbar ${recordingMode ? "in-recording" : ""}`}>
            <div className="cine-topbar-row">
              <div className="cine-topbar-text">
                <div className="cine-kicker-row">
                  <span className="cine-mode-pill preview">自由试飞</span>
                </div>
                <strong>{activeCine.zoneName || activeCine.name}</strong>
                <span>LookAt {activeCine.camera?.lookAtMode || "blend"} · {cineProgress}%</span>
              </div>
            </div>
            <div className="cine-progress-track">
              <div className="cine-progress-fill" style={{ width: `${cineProgress}%` }} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
