import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Clapperboard, Cpu, Crosshair, Download, LayoutDashboard, Monitor, Settings2, Upload, Video } from "lucide-react";
import { DirectorOverview } from "./components/panels/DirectorOverview";
import { KillPredictor } from "./components/panels/KillPredictor";
import { CinematicDirector } from "./components/panels/CinematicDirector";
import { HlaeRecorder } from "./components/panels/HlaeRecorder";
import { ModelTraining } from "./components/panels/ModelTraining";
import { ConnectionSetup } from "./components/panels/ConnectionSetup";
import { connectObserver, observerApi, type ObserverStatus } from "./api";
import type { CinematicPreset, DirectorSnapshot, HlaeStatus, RecorderMenuState, TabId } from "./types";
import "./styles/observer.css";
import { createPortal } from "react-dom";
import { useModalSlot } from "../state/modal-queue";
import { SubpageLayout } from '../design/ui';

const panels = [
  { id: "overview", label: "智能导播总览", description: '运行状态 · 自动切人 · 运镜', icon: LayoutDashboard },
  { id: "predictor", label: "击杀预测切人", description: '预测策略 · 切人时机', icon: Crosshair },
  { id: "cinematic", label: "位置运镜调度", description: '镜头库 · 触发条件 · 路径', icon: Clapperboard },
  { id: "hlae", label: "HLAE 路径录制", description: '航点采集 · 录制 · 试飞', icon: Video },
  { id: "training", label: "模型与 Demo 训练", description: '模型检查点 · Demo 管理', icon: Cpu },
  { id: "setup", label: "导播站与连接", description: '游戏连接 · HLAE 状态', icon: Settings2 },
] as const;

type Strategy = ComponentProps<typeof KillPredictor>["strategy"] & { manualSuppressEnabled?: boolean };
type CineSettings = ComponentProps<typeof CinematicDirector>["settings"];
type TrainingProps = ComponentProps<typeof ModelTraining>;
type Models = {
  checkpoints: TrainingProps["checkpoints"];
  github?: TrainingProps["githubState"];
  training?: boolean;
  downloading?: boolean;
};
type Status = Omit<ObserverStatus, "strategy" | "cinematics"> & {
  strategy: Strategy;
  cinematics: { settings: CineSettings; cinematics: CinematicPreset[] };
};
type PresetLibraryUpdate = { available: boolean; version: string; missing: number; bundled: number };
type ObserverWorkspaceProps = {
  observerHud: boolean;
  onToggleHud: () => Promise<void>;
  onDownloadGsi: () => void;
  notify: (message: string) => void;
};

export default function ObserverWorkspace({ observerHud, onToggleHud, onDownloadGsi, notify }: ObserverWorkspaceProps) {
  const [tab, setTab] = useState<TabId>("overview");
  const [status, setStatus] = useState<Status | null>(null);
  const [snapshot, setSnapshot] = useState<DirectorSnapshot | null>(null);
  const [hlae, setHlae] = useState<HlaeStatus | null>(null);
  const [connected, setConnected] = useState(false);
  const [draftSocket, setDraftSocket] = useState<ReturnType<typeof connectObserver> | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [switchBusy, setSwitchBusy] = useState(false);
  const [hudBusy, setHudBusy] = useState(false);
  const [models, setModels] = useState<Models>({ checkpoints: [] });
  const [demos, setDemos] = useState<TrainingProps["demos"]>([]);
  const [trainingBusy, setTrainingBusy] = useState(false);
  const [downloadingBusy, setDownloadingBusy] = useState(false);
  const [trainLogs, setTrainLogs] = useState<string[]>([]);
  const [trainHistory, setTrainHistory] = useState<TrainingProps["trainHistory"]>([]);
  const [downloadProgress, setDownloadProgress] = useState<TrainingProps["downloadProgress"]>(null);
  const [presetUpdate, setPresetUpdate] = useState<PresetLibraryUpdate | null>(null);
  const [presetUpdateBusy, setPresetUpdateBusy] = useState(false);
  const presetFile = useRef<HTMLInputElement>(null);

  async function loadModelsAndDemos(refresh = false, signal?: AbortSignal) {
    const [nextModels, nextDemos] = await Promise.all([
      observerApi<Models>("models", "GET", undefined, signal),
      observerApi<{ demos: TrainingProps["demos"] }>(refresh ? "demos?refresh=1" : "demos", "GET", undefined, signal),
    ]);
    if (signal?.aborted) return;
    setModels(nextModels);
    setTrainingBusy(Boolean(nextModels.training));
    setDownloadingBusy(Boolean(nextModels.downloading));
    setDemos(nextDemos.demos || []);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const socket = connectObserver();
    setDraftSocket(socket);
    let receivedSocketSnapshot = false;
    let receivedSocketHlae = false;
    let statusRequest = 0;
    // HTTP 补齐工作区配置，实时快照和 HLAE 状态收到推送后以推送为准。请求序号用于丢弃过期响应。
    async function load() {
      const request = ++statusRequest;
      try {
        const next = await observerApi<Status>("status", "GET", undefined, signal);
        const libraryUpdate = await observerApi<PresetLibraryUpdate>("cinematics/update", "GET", undefined, signal).catch(() => null);
        if (!signal.aborted && request === statusRequest) {
          setStatus(next);
          if (libraryUpdate) setPresetUpdate(libraryUpdate);
          if (!receivedSocketSnapshot) setSnapshot(next.snapshot);
          if (!receivedSocketHlae) setHlae(next.hlae);
          setError("");
        }
      } catch (failure) {
        if (!signal.aborted && request === statusRequest) {
          setError(failure instanceof Error ? failure.message : "AI 导播连接失败");
        }
      }
    }
    function refreshModels() {
      void loadModelsAndDemos(false, signal).catch((failure) => {
        if (!signal.aborted) notify(failure.message);
      });
    }
    socket.on("connect", () => {
      setConnected(true);
      void load();
    });
    socket.on("connect_error", () => setConnected(false));
    socket.on("disconnect", () => setConnected(false));
    socket.on("director:tick", (next: DirectorSnapshot) => {
      receivedSocketSnapshot = true;
      setSnapshot(next);
      if (next.hlae) receiveHlae(next.hlae);
    });
    socket.on("strategy:updated", (strategy: Strategy) =>
      setStatus((current) => current && { ...current, strategy }));
    socket.on("cinematics:updated", (cinematics: Status["cinematics"]) =>
      setStatus((current) => current && { ...current, cinematics }));
    function receiveHlae(next: HlaeStatus) {
      receivedSocketHlae = true;
      setHlae(next);
    }
    socket.on("hlae:status", receiveHlae);
    socket.on("hlae:notice", (notice) => {
      if (notice?.message) notify(notice.key ? `[${notice.key}] ${notice.message}` : notice.message);
    });
    socket.on("models:updated", (next: Models) =>
      setModels((current) => ({ ...current, ...next })));
    socket.on("trainer:progress", (event) => {
      if (event.channel === "github_download") {
        if (event.event === "progress") setDownloadProgress({ label: event.label, ratio: event.ratio });
        if (event.event === "finished") {
          setDownloadingBusy(false);
          setDownloadProgress(null);
          notify(event.ok ? "开源模型下载完成。" : "模型下载失败，请检查网络。");
          refreshModels();
        }
        return;
      }
      if (event.channel !== "train") return;
      const log = (message: string) => setTrainLogs((current) => [message, ...current].slice(0, 30));
      if (["extract_start", "extract_progress", "extract_done"].includes(event.event)) log(event.message);
      if (event.event === "train_init") {
        setTrainHistory([]);
        log(`PyTorch 已启动 · ${event.train_samples} 个训练样本 / ${event.val_samples} 个验证样本`);
      }
      if (event.event === "epoch") {
        setTrainHistory((current) => [...current, event]);
        log(`Epoch ${event.epoch}/${event.total_epochs} · Loss ${event.train_loss} · AUC ${event.val_auc}`);
      }
      if (event.event === "train_done") {
        setTrainingBusy(false);
        notify("模型训练完成，已载入新权重。");
        refreshModels();
      }
      if (event.event === "train_error") {
        setTrainingBusy(false);
        log(event.message || "Demo 训练失败");
      }
    });
    void load();
    refreshModels();
    socket.connect();
    return () => {
      controller.abort();
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [retry, notify]);

  async function run(action: () => Promise<unknown>, success?: string) {
    try {
      await action();
      if (success) notify(success);
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : "AI 导播操作失败");
    }
  }
  const post = <T,>(path: string, body?: unknown) => observerApi<T>(path, "POST", body);
  async function saveCinematic(item: CinematicPreset): Promise<CinematicPreset | void> {
    try {
      const result = await post<{ cinematics: CinematicPreset[] }>("cinematics", item);
      changeCinematics(result.cinematics);
      notify("已保存运镜点位");
      return result.cinematics.find(zone => zone.id === item.id) || item;
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : "AI 导播操作失败");
    }
  }
  async function exportCameraPresets() {
    const pack = await observerApi<Record<string, unknown>>("cinematics/export");
    const url = URL.createObjectURL(new Blob([JSON.stringify(pack, null, 2) + "\n"], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "FluentStudio-CameraPaths.fluentcampath"; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify("镜头配置包已导出。");
  }
  async function importCameraPresets(file: File) {
    const pack = JSON.parse(await file.text()) as unknown;
    const result = await post<{ imported: number; replaced: number; added: number; cinematics: Status["cinematics"]["cinematics"] }>("cinematics/import", pack);
    setStatus(current => current && { ...current, cinematics: { ...current.cinematics, cinematics: result.cinematics } });
    notify(`镜头配置已导入：新增 ${result.added} 条，替换 ${result.replaced} 条。`);
  }
  async function decidePresetUpdate(choice: "replace" | "keep") {
    if (!presetUpdate || presetUpdateBusy) return;
    setPresetUpdateBusy(true);
    try {
      const result = await post<{ update: PresetLibraryUpdate; cinematics: Status["cinematics"] }>("cinematics/update", { choice, version: presetUpdate.version });
      setPresetUpdate(result.update);
      setStatus(current => current && { ...current, cinematics: result.cinematics });
      notify(choice === "replace" ? "已替换镜头预设，其他导播设置已保留。" : "已保留当前镜头预设。");
    } catch (failure) { notify(failure instanceof Error ? failure.message : "无法保存镜头库选择"); }
    finally { setPresetUpdateBusy(false); }
  }
  const showPresetUpdate = useModalSlot("campacks-update", presetUpdate?.available === true, 10);
  const copy = (value: string) => void run(() => navigator.clipboard.writeText(value), "已复制到剪贴板");
  async function saveStrategy(patch: Partial<Strategy>) {
    const strategy = await post<Strategy>("strategy", patch);
    setStatus((current) => current && { ...current, strategy });
  }
  async function saveCineSettings(patch: Partial<CineSettings>) {
    const settings = await post<CineSettings>("cinematics/settings", patch);
    setStatus((current) => current && { ...current, cinematics: { ...current.cinematics, settings } });
  }
  async function changeSwitch(action: () => Promise<void>, message: string) {
    if (switchBusy) return;
    setSwitchBusy(true);
    try { await run(action, message); } finally { setSwitchBusy(false); }
  }
  const changeCinematics = (cinematics: CinematicPreset[]) =>
    setStatus((current) => current && { ...current, cinematics: { ...current.cinematics, cinematics } });
  const selectModel = (filename: string) => run(async () => {
    await post("models/load", { filename });
    await loadModelsAndDemos();
  }, "已切换激活模型权重");
  const adjustCamera = (patch: unknown, persist = false) => run(() => post("cinematics/live-params", { patch, persist }));
  const clearQueue = () => run(() => post("cinematics/queue/clear"), "已清空连续运镜队列");
  const stopCinematic = () => run(() => post("cinematics/stop"), "已停止当前运镜");
  const updateMenu = (patch: Partial<RecorderMenuState>) => post("hlae/recorder-menu", patch);

  const autoSwitch = status?.strategy.autoSwitchEnabled === true;
  const cinematic = status?.cinematics.settings.enabled === true;
  const suppression = status?.strategy.manualSuppressEnabled === true;
  const recordingMode = Boolean(snapshot?.recorder?.recordingMode ?? hlae?.recordingMode);
  // 省略 enabled 交由服务端反转当前状态，文案使用返回的目标状态。
  const toggleRecording = (enabled?: boolean) => run(async () => {
    if (!hlae?.connected) throw new Error("HLAE 未连接。请先启动 CS2 观战。");
    const result = await post<{ recordingMode: boolean; sent: boolean }>("hlae/recording-mode", enabled === undefined ? {} : { enabled });
    if (!result.sent) throw new Error("未能切换打点模式，请检查 HLAE 连接。");
    notify(result.recordingMode ? "已进入 HLAE 打点模式" : "已退出 HLAE 打点模式");
  });

  return <section className="fo-observer-workspace" data-tour="automatic-director" aria-label="AI 导播工作区">
    <SubpageLayout label="AI 导播面板" value={tab} onChange={next => setTab(next as TabId)} items={panels.map(({ icon: Icon, ...item }) => ({ ...item, icon: <Icon size={17}/> }))}>
    <div className="fo-workspace-toolbar">
      <div className="fo-workspace-actions">
        <span className="fo-connection" data-connected={connected}>{connected ? "导播服务已连接" : "等待导播服务"}</span>
        <button className={`button ${observerHud ? "active" : "secondary"}`} type="button"
          aria-pressed={observerHud} disabled={hudBusy || !status} onClick={() => {
            setHudBusy(true);
            void run(onToggleHud).finally(() => setHudBusy(false));
          }}><Monitor size={16} />{observerHud ? "关闭观察 HUD" : "开启观察 HUD"}</button>
        {tab === "cinematic" && <>
          <button className="button secondary" type="button" disabled={!status} onClick={() => void run(exportCameraPresets)}><Download size={15}/>导出镜头</button>
          <button className="button secondary" type="button" disabled={!status} onClick={() => presetFile.current?.click()}><Upload size={15}/>导入镜头</button>
          <input ref={presetFile} type="file" hidden accept=".fluentcampath,application/json" onChange={event => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (file) void run(() => importCameraPresets(file));
          }}/>
        </>}
      </div>
    </div>
    {error ? <div className="panel-loading" role="alert">{error} <button className="button secondary" type="button" onClick={() => {
      setStatus(null);
      setSnapshot(null);
      setHlae(null);
      setError("");
      setRetry((current) => current + 1);
    }}>重试</button></div> : !status || !hlae ? <div className="panel-loading" role="status">正在读取 AI 导播配置…</div> : <>
      {tab === "overview" && <DirectorOverview
        snapshot={snapshot} maps={status.maps} cinematics={status.cinematics.cinematics}
        activeModelName={models.checkpoints.find((item) => item.active)?.name || "FluentKillTransformer"}
        autoSwitchEnabled={autoSwitch} cinematicEnabled={cinematic} manualSuppressEnabled={suppression}
        recordingMode={recordingMode} switchBusy={switchBusy}
        onToggleAutoSwitch={() => changeSwitch(() => saveStrategy({ autoSwitchEnabled: !autoSwitch }), autoSwitch ? "已关闭自动切人" : "已开启击杀预测切人")}
        onToggleCinematic={() => changeSwitch(() => saveCineSettings({ enabled: !cinematic }), cinematic ? "已关闭自动运镜" : "已开启自动第三人称运镜")}
        onToggleManualSuppress={() => changeSwitch(() => saveStrategy({ manualSuppressEnabled: !suppression }), suppression ? "已关闭摄像机抑制" : "已开启摄像机抑制 · 手切保留 1 秒")}
        onToggleRecordingMode={toggleRecording} onCopy={copy}
        onSetMode={(mode) => void run(() => post("mode", { mode }), "已切换导播模式")}
        onStopCinematic={() => void stopCinematic()} onClearQueue={() => void clearQueue()}
        onLiveCameraAdjust={(patch, persist) => void adjustCamera(patch, persist)} onNavigate={setTab}
      />}
      {tab === "predictor" && <KillPredictor strategy={status.strategy} checkpoints={models.checkpoints}
        onSaveStrategy={(patch) => run(() => saveStrategy(patch))} onSelectModel={selectModel} />}
      {tab === "cinematic" && <CinematicDirector socket={draftSocket} settings={status.cinematics.settings} cinematics={status.cinematics.cinematics}
        snapshot={snapshot} maps={status.maps}
        onUpdateSettings={(patch) => run(() => saveCineSettings(patch))}
        onSaveCinematic={saveCinematic}
        onDeleteCinematic={(id) => run(async () => changeCinematics((await observerApi<{ cinematics: CinematicPreset[] }>(`cinematics/${encodeURIComponent(id)}`, "DELETE")).cinematics), "已移除运镜点位")}
        onTriggerCinematic={(id, cameraId) => run(() => post(`cinematics/${encodeURIComponent(id)}/trigger`, { cameraId }), "已在 CS2 开始试飞")}
        onStopCinematic={stopCinematic} onLiveCameraAdjust={adjustCamera} onClearQueue={clearQueue}
        onRecordCameraForZone={(targetZoneId) => run(async () => {
          await updateMenu({ targetZoneId, lockTargetAfterSave: true, menuOpen: true });
          setTab("hlae");
        }, "已选中机位池。按 F4/F5/F8 添加机位。")}
      />}
      {tab === "hlae" && <HlaeRecorder hlae={hlae} maps={status.maps} cinematics={status.cinematics.cinematics}
        recordingMode={recordingMode} recorderMenu={snapshot?.recorder?.menu ?? hlae.recorderMenu} onCopy={copy}
        onUpdateRecorderMenu={(patch) => run(() => updateMenu(patch))}
        onToggleRecordingMode={toggleRecording}
        onSyncWaypoints={(waypoints) => run(() => post("hlae/waypoints", { waypoints }), "已同步航点")}
        onCaptureFromGame={() => run(async () => {
          const result = await post<{ sent: boolean }>("hlae/capture-waypoint");
          if (!result.sent) throw new Error("未能采集航点，请检查 HLAE 连接。");
        }, "已请求采集当前视角")}
        onPlayPath={(payload) => run(async () => {
          const result = await post<{ sent: boolean }>("hlae/play", payload);
          if (!result.sent) throw new Error("HLAE 未连接。请先启动 CS2 观战。");
        }, "已在 CS2 开始试飞")}
        onStopPath={() => run(() => post("hlae/stop"), "已停止试飞")}
        onSavePreset={(payload) => run(async () => {
          const result = await post<{ cinematic: CinematicPreset; cinematics: CinematicPreset[] }>("hlae/record", payload);
          changeCinematics(result.cinematics);
          setTab("cinematic");
          notify(`已保存运镜 · ${result.cinematic.name}`);
        })}
      />}
      {tab === "training" && <ModelTraining demos={demos} checkpoints={models.checkpoints}
        githubState={models.github ?? { checkpoints: [] }} trainingBusy={trainingBusy} downloadingBusy={downloadingBusy}
        trainLogs={trainLogs} trainHistory={trainHistory} downloadProgress={downloadProgress}
        onRefreshDemos={() => void run(() => loadModelsAndDemos(true))} onSelectModel={selectModel}
        onStartTrain={(payload) => run(async () => {
          setTrainingBusy(true);
          setTrainLogs([]);
          try { await post("demos/train", payload); }
          catch (failure) { setTrainingBusy(false); throw failure; }
        }, "已开始训练模型")}
        onDownloadGithub={(checkpointId) => run(async () => {
          setDownloadingBusy(true);
          try { await post("models/github/download", { checkpointId }); }
          catch (failure) { setDownloadingBusy(false); throw failure; }
        }, "正在同步开源模型")}
        onReplayDemo={(demoPath) => run(async () => {
          await post("demos/replay", { demoPath });
          setTab("overview");
        }, "已载入 Demo")}
      />}
      {tab === "setup" && <ConnectionSetup liveConnected={Boolean(snapshot?.liveConnected)} hlae={hlae}
        onCopy={copy} onDownloadGsi={onDownloadGsi} />}
    </>}
    </SubpageLayout>
    {showPresetUpdate && presetUpdate?.available && createPortal(<div className="client-modal-backdrop">
      <section className="client-modal" role="dialog" aria-modal="true" aria-label="更新镜头预设" aria-busy={presetUpdateBusy}>
        <div className="client-modal-icon"><Clapperboard size={28}/></div><small>FLUENT STUDIO / CAMERA PRESETS</small>
        <h2>发现新的运镜预设</h2>
        <p className="client-modal-description">当前镜头库缺少 {presetUpdate.missing} 条新版预设。是否用新版镜头库替换当前镜头预设？</p>
        <div className="client-modal-body">替换时仅更新镜头预设，保留导播策略和开关。选择保留后不再提示。</div>
        <div className="client-modal-actions">
          <button type="button" className="button secondary" disabled={presetUpdateBusy} onClick={() => void decidePresetUpdate("keep")}>保留当前镜头</button>
          <button type="button" className="button primary" disabled={presetUpdateBusy} onClick={() => void decidePresetUpdate("replace")}>{presetUpdateBusy ? "正在应用…" : "替换为新版镜头"}</button>
        </div>
      </section>
    </div>, document.body)}
  </section>;
}
