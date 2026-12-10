import { useEffect, useState, type ComponentProps } from "react";
import { Clapperboard, Cpu, Crosshair, LayoutDashboard, Monitor, Settings2, Video } from "lucide-react";
import { DirectorOverview } from "./components/panels/DirectorOverview";
import { KillPredictor } from "./components/panels/KillPredictor";
import { CinematicDirector } from "./components/panels/CinematicDirector";
import { HlaeRecorder } from "./components/panels/HlaeRecorder";
import { ModelTraining } from "./components/panels/ModelTraining";
import { ConnectionSetup } from "./components/panels/ConnectionSetup";
import { connectObserver, observerApi, type ObserverStatus } from "./api";
import type { CinematicPreset, DirectorSnapshot, HlaeStatus, RecorderMenuState, TabId } from "./types";
import "./styles/observer.css";

const panels = [
  { id: "overview", label: "智能导播总览", icon: LayoutDashboard },
  { id: "predictor", label: "击杀预测切人", icon: Crosshair },
  { id: "cinematic", label: "位置运镜调度", icon: Clapperboard },
  { id: "hlae", label: "HLAE 路径录制", icon: Video },
  { id: "training", label: "模型与 Demo 训练", icon: Cpu },
  { id: "setup", label: "导播站与连接", icon: Settings2 },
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
    let receivedSocketSnapshot = false;
    let receivedSocketHlae = false;
    let statusRequest = 0;
    // HTTP 补齐工作区配置，实时快照和 HLAE 状态收到推送后以推送为准。请求序号用于丢弃过期响应。
    async function load() {
      const request = ++statusRequest;
      try {
        const next = await observerApi<Status>("status", "GET", undefined, signal);
        if (!signal.aborted && request === statusRequest) {
          setStatus(next);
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
    if (!hlae?.connected) throw new Error("HLAE 尚未连接，请使用一键启动 CS2 观战。");
    const result = await post<{ recordingMode: boolean; sent: boolean }>("hlae/recording-mode", enabled === undefined ? {} : { enabled });
    if (!result.sent) throw new Error("未能切换打点模式，请检查 HLAE 连接。");
    notify(result.recordingMode ? "已进入 HLAE 打点模式" : "已退出 HLAE 打点模式");
  });

  return <section className="fo-observer-workspace" aria-label="AI 导播工作区">
    <div className="fo-workspace-toolbar">
      <nav className="fo-panel-nav" aria-label="AI 导播面板">
        {panels.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
            <Icon size={16} />{label}
          </button>
        ))}
      </nav>
      <div className="fo-workspace-actions">
        <span className="fo-connection" data-connected={connected}>{connected ? "导播服务已连接" : "等待导播服务"}</span>
        <button className={`button ${observerHud ? "active" : "secondary"}`} type="button"
          aria-pressed={observerHud} disabled={hudBusy || !status} onClick={() => {
            setHudBusy(true);
            void run(onToggleHud).finally(() => setHudBusy(false));
          }}><Monitor size={16} />{observerHud ? "关闭观察 HUD" : "开启观察 HUD"}</button>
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
      {tab === "cinematic" && <CinematicDirector settings={status.cinematics.settings} cinematics={status.cinematics.cinematics}
        snapshot={snapshot} maps={status.maps}
        onUpdateSettings={(patch) => run(() => saveCineSettings(patch))}
        onSaveCinematic={(item) => run(async () => changeCinematics((await post<{ cinematics: CinematicPreset[] }>("cinematics", item)).cinematics), "已保存运镜点位")}
        onDeleteCinematic={(id) => run(async () => changeCinematics((await observerApi<{ cinematics: CinematicPreset[] }>(`cinematics/${encodeURIComponent(id)}`, "DELETE")).cinematics), "已移除运镜点位")}
        onTriggerCinematic={(id, cameraId) => run(() => post(`cinematics/${encodeURIComponent(id)}/trigger`, { cameraId }), "已在 CS2 开始试飞")}
        onStopCinematic={stopCinematic} onLiveCameraAdjust={adjustCamera} onClearQueue={clearQueue}
        onRecordCameraForZone={(targetZoneId) => run(async () => {
          await updateMenu({ targetZoneId, lockTargetAfterSave: true, menuOpen: true });
          setTab("hlae");
        }, "已选中机位池 · 在游戏内按 F4 / F5 / F8 追加机位")}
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
          if (!result.sent) throw new Error("HLAE 尚未连接，请使用一键启动 CS2 观战。");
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
  </section>;
}
