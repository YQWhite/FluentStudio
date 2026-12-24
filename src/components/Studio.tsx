import {
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Clapperboard,
  Crosshair,
  Frame,
  ExternalLink,
  Film,
  Layers3,
  LayoutDashboard,
  LockKeyhole,
  Minus,
  Monitor,
  AudioLines,
  Radio,
  Settings2,
  Square,
  Users,
  UsersRound,
  X,
  Zap,
} from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import {
  api,
  patchSettings,
  useConnection,
  useMatch,
  useSettings,
  useStatus,
  useClientBackground,
} from "../state/store";
import type { PanelContext, Tab } from "../studio/types";
import LayoutImportNotifications from './LayoutImportNotifications';
import ConfigImportNotifications from './ConfigImportNotifications';
import CampathImportNotifications from './CampathImportNotifications';
import type { LayoutCollection } from '../studio/CanvasLayouts';
import "../styles/studio.css";
import type { DesktopState } from "../types";
import { PerformanceRecordingBanner } from "../studio/PerformanceDiagnostics";
import { AccountUsage, AccountWorkspace, WorkspaceSettings } from "./Account";
import "../styles/studio-polish.css";
import "../styles/client-theme.css";
import "../styles/client-light.css";
import "../styles/client-controls.css";
import "../styles/client-surfaces.css";
import { clientChromeStyle, useClientAppearance } from '../client-appearance';
import { accountAllowed, accountCanvasAllowed, useAccount } from "../state/account";
import { GsiInstallPrompt } from "./GsiInstallPrompt";
import { HlaeQuickLaunch, HlaeStartupPrompt } from "./HlaeSetup";
import { ClientNotifications } from "./ClientNotifications";
import ClientAnnouncementButton from "./ClientAnnouncementButton";
import ClientWelcome from './ClientWelcome';
import DefaultCameraCleanup from './DefaultCameraCleanup';
import { LanConsoleEntry } from "./LanConsoleEntry";
const Overview = lazy(() => import("../studio/panels/Overview"));
const MatchPreparation = lazy(() => import("../studio/panels/MatchPreparation"));
const Tournaments = lazy(() => import('../studio/panels/Tournaments'));
const RadarSettings = lazy(() => import("../studio/panels/RadarSettings"));
const OutputSettings = lazy(() => import("../studio/panels/OutputSettings"));
const ConnectionSettings = lazy(
  () => import("../studio/panels/ConnectionSettings"),
);
const CanvasEditor = lazy(() => import("../studio/panels/CanvasEditor"));
const ObserverWorkspace = lazy(() => import("../observer/ObserverWorkspace"));
const ObserverOnboarding = lazy(() => import("../observer/ObserverOnboarding"));
const Customization = lazy(() => import("../studio/panels/Customization"));
const ReplayControl = lazy(() => import("../studio/panels/ReplayControl"));
const VoiceCapture = lazy(() => import('../studio/panels/VoiceCapture'));
const ListenInPanel = lazy(() => import('../listen-in/CommunicationsPanel'));
const ListenInOnboarding = lazy(() => import('../listen-in/ListenInPanel').then(module => ({ default: module.ListenInOnboarding })));
const ReplayStation = lazy(() => import("../studio/panels/ReplayControl").then(module => ({ default: module.ReplayStation })));
const nav = [
  { id: "overview", label: "导播总览", en: "OVERVIEW", icon: LayoutDashboard },
  { id: "replay", label: "副机击杀回放", en: "INSTANT REPLAY", icon: Film },
  { id: 'voice', label: '语音捕获', en: 'VOICE CAPTURE', icon: AudioLines },
  { id: 'listenin', label: '局内语音与文字', en: 'LISTEN-IN', icon: Radio },
  { id: "observer", label: "AI 导播", en: "FLUENT OBSERVER", icon: Clapperboard },
  { id: "match", label: "比赛准备", en: "MATCH PREPARATION", icon: UsersRound },
  { id: 'tournament', label: '锦标赛管理', en: 'TOURNAMENTS', icon: UsersRound },
  { id: "canvas", label: "画布编辑", en: "CANVAS EDITOR", icon: Frame },
  { id: "customize", label: "自定义", en: "CUSTOMIZATION", icon: Layers3 },
  { id: "radar", label: "原生小地图", en: "NATIVE RADAR", icon: Crosshair },
  { id: "output", label: "输出与捕获", en: "OUTPUT", icon: Monitor },
  { id: "setup", label: "连接与设置", en: "CONNECTION", icon: Settings2 },
  { id: "workspace", label: "团队空间", en: "TEAM WORKSPACE", icon: Users },
] as const;
const layerLabels = {
  scoreboard: "顶部分数板",
  rosters: "双侧选手栏",
  radar: "原生小地图",
  focus: "当前观战选手",
  series: "地图 BP 序列",
  announcement: "赛事播报层",
};
const replayTabs = new Set<Tab>(["replay", "setup"]);
export function Studio({ replay = false }: { replay?: boolean }) {
  const appearance = useClientAppearance();
  const syncedBackground = useClientBackground(), backgroundImage = syncedBackground ?? appearance.backgroundImage;
  const migratedBackground = useRef(false);
  useEffect(() => {
    if (syncedBackground !== null || !appearance.backgroundImage || migratedBackground.current) return;
    migratedBackground.current = true;
    void (async () => {
      try {
        const blob = await (await fetch(appearance.backgroundImage)).blob();
        const response = await fetch('/api/client-background?migrate=1', { method:'POST', headers:{ 'Content-Type':'application/octet-stream' }, body:blob });
        if (!response.ok) migratedBackground.current = false;
      } catch { migratedBackground.current = false; }
    })();
  }, [syncedBackground, appearance.backgroundImage]);
  const appearanceStyle = {
    ...clientChromeStyle(appearance),
    '--client-wallpaper': backgroundImage ? `url("${backgroundImage}")` : 'none',
    '--client-wallpaper-brightness': `${appearance.backgroundBrightness}%`,
    '--client-wallpaper-blur': `${appearance.backgroundBlurMode === 'clear' ? 0 : appearance.backgroundBlur}px`,
    '--client-wallpaper-shade': backgroundImage ? `${appearance.backgroundShade}%` : '0%',
    '--client-frost-blur': appearance.backgroundBlurMode === 'frosted' ? `${Math.max(8, appearance.backgroundBlur)}px` : '0px',
  } as CSSProperties;
  // Portaled dialogs and detached tools inherit the same appearance as the studio.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previousMode = root.getAttribute('data-client-mode');
    const previousTheme = root.getAttribute('data-client-theme');
    const chromeStyle = clientChromeStyle(appearance);
    const previousStyle = Object.fromEntries(Object.keys(chromeStyle).map(key => [key, root.style.getPropertyValue(key)]));
    const previousSurfaces = [root.getAttribute('data-client-navigation'), root.getAttribute('data-client-controls')];
    root.dataset.clientMode = appearance.mode;
    root.dataset.clientTheme = appearance.theme;
    for (const group of ['navigation', 'controls'] as const) root.setAttribute(`data-client-${group}`, appearance.surfaces[`${appearance.theme}-${appearance.mode}`]?.[group] ? 'custom' : 'default');
    for (const [key, value] of Object.entries(chromeStyle)) root.style.setProperty(key, value);
    return () => {
      if (previousMode) root.setAttribute('data-client-mode', previousMode); else root.removeAttribute('data-client-mode');
      if (previousTheme) root.setAttribute('data-client-theme', previousTheme); else root.removeAttribute('data-client-theme');
      for (const [index, group] of ['navigation', 'controls'].entries()) {
        if (previousSurfaces[index]) root.setAttribute(`data-client-${group}`, previousSurfaces[index]!); else root.removeAttribute(`data-client-${group}`);
      }
      for (const [key, value] of Object.entries(previousStyle)) { if (value) root.style.setProperty(key, value); else root.style.removeProperty(key); }
    };
  }, [appearance]);
  const account = useAccount();
  const observerAllowed = !replay && !!window.desktop && account?.deviceRole !== "replay" && account?.user?.tier === "flagship";
  const usageAllowed = accountAllowed(account);
  const workspacePlanAllowed = !replay && !!account?.user && ["professional", "developer", "flagship"].includes(account.user.tier);
  const canvasAllowed = !replay && accountCanvasAllowed(account);
  const [libraryDirty, setLibraryDirty] = useState(false);
  const [customizationDirty, setCustomizationDirty] = useState(false);
  const customizationTarget = useRef<Record<string, unknown> | null>(null);
  useEffect(() => {
    const listener = (event: Event) => setCustomizationDirty((event as CustomEvent<boolean>).detail);
    window.addEventListener("fluent-customization-dirty", listener);
    return () => window.removeEventListener("fluent-customization-dirty", listener);
  }, []);
  const canvasDirty = useRef(false);
  const importedScheme=useRef<(LayoutCollection&{importedIds?:string[]})|null>(null);
  useEffect(()=>{const ready=()=>{if(importedScheme.current){window.dispatchEvent(new CustomEvent('fluent-open-ui-scheme',{detail:importedScheme.current}));importedScheme.current=null;}};window.addEventListener('fluent-canvas-ready',ready);return()=>window.removeEventListener('fluent-canvas-ready',ready);},[]);
  useEffect(() => {
    const listener = (event: Event) => { canvasDirty.current = (event as CustomEvent<boolean>).detail; };
    window.addEventListener("fluent-canvas-dirty", listener);
    return () => window.removeEventListener("fluent-canvas-dirty", listener);
  }, []);
  const [rosterDirty, setRosterDirty] = useState({ A: false, B: false });
  useEffect(() => {
    const listener = (event: Event) => {
      const { slot, dirty } = (
        event as CustomEvent<{ slot: "A" | "B"; dirty: boolean }>
      ).detail;
      setRosterDirty((current) => ({ ...current, [slot]: dirty }));
    };
    window.addEventListener("fluent-roster-dirty", listener);
    return () => window.removeEventListener("fluent-roster-dirty", listener);
  }, []);
  useEffect(() => {
    const listener = (event: Event) =>
      setLibraryDirty((event as CustomEvent<boolean>).detail);
    window.addEventListener("fluent-library-dirty", listener);
    return () => window.removeEventListener("fluent-library-dirty", listener);
  }, []);
  const [requestedTab, setTab] = useState<Tab>(replay ? "replay" : "overview"),
    [desktop, setDesktop] = useState<DesktopState & { observerHud?: boolean }>({
      overlay: false,
      displays: [],
      shortcuts: false,
    }),
    [toast, setToast] = useState(""),
    [busy, setBusy] = useState(false),
    [workspaceBusy, setWorkspaceBusy] = useState(false),
    [scenario, setScenario] = useState("normal");
  const settings = useSettings(),
    status = useStatus(),
    connection = useConnection(),
    match = useMatch();
  const tabLocked = (requestedTab === "workspace" && !workspacePlanAllowed) ||
    (requestedTab === "canvas" && !canvasAllowed) || (requestedTab === "observer" && !observerAllowed);
  const tab = replay && !replayTabs.has(requestedTab) ? "replay" : tabLocked ? "overview" : requestedTab;
  useLayoutEffect(() => { window.scrollTo({ top: 0, left: 0, behavior: "instant" }); }, [tab]);
  useEffect(() => {
    if (!window.desktop) return;
    window.desktop
      .invoke("state")
      .then(setDesktop)
      .catch((e) => setToast(e.message));
    return window.desktop.onState(setDesktop);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 4500);
    return () => clearTimeout(timer);
  }, [toast]);
  // Background workspace switches (joined on the website, removed by an admin, relogin) replace
  // the whole local configuration; tell the operator instead of switching silently.
  const settledWorkspace = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const info = desktop.workspace;
    if (!info || info.phase === "switching") return;
    const id = info.workspace?.id ?? null, previous = settledWorkspace.current;
    settledWorkspace.current = id;
    if (previous === undefined || previous === id || workspaceBusy) return;
    const draft = canvasDirty.current ? " 画布仍有基于之前配置的未保存草稿，请确认后再保存。" : "";
    setToast((id ? `已载入团队空间「${info.workspace!.name}」的配置。` : "已退出团队空间，已恢复个人配置。") + draft);
  }, [desktop.workspace?.workspace?.id, desktop.workspace?.phase, workspaceBusy]);
  const run = async (action: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    try {
      await action();
      if (success) setToast(success);
    } catch (e) {
      setToast(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };
  const runWorkspace = async (action: string, payload?: unknown, success?: string) => {
    if (!window.desktop) { setToast("工作空间需要桌面客户端。"); return false; }
    setWorkspaceBusy(true);
    try {
      const result = await window.desktop.invoke(action, payload);
      if (['workspace-sync-now', 'workspace-use-cloud', 'workspace-use-local'].includes(action) && result?.phase !== 'synced') {
        throw new Error(result?.error || '同步尚未完成，请查看同步状态。');
      }
      if (success) setToast(success);
      return true;
    } catch (error) {
      setToast(error instanceof Error ? error.message : "工作空间操作失败。");
      return false;
    } finally { setWorkspaceBusy(false); }
  };
  const save = (patch: unknown) => void run(() => patchSettings(patch));
  const copy = (value: string) =>
    void run(() => navigator.clipboard.writeText(value), "已复制到剪贴板");
  const port = status.gsiPort || (replay ? 3209 : 3199);
  const url = `http://127.0.0.1:${port}/overlay`;
  const open = (value: string) => {
    if (!usageAllowed) { setToast("UI 输出已停用。配置完成后，点击顶部「启用 UI」开启预览与输出。"); return Promise.resolve(); }
    return window.desktop
      ? window.desktop.invoke("open-url", value)
      : Promise.resolve(window.open(value, "_blank", "noopener"));
  };
  const setMode = (mode: "live" | "demo") =>
    void run(() => api("mode", "POST", { mode }));
  const toggleOverlay = () =>
    void run(async () => {
      if (!usageAllowed && !desktop.overlay) throw new Error("请先在顶部启用 UI，再开启屏幕遮罩。");
      if (!window.desktop)
        throw new Error("屏幕遮罩需要从 Fluent Observer.exe 启动");
      setDesktop(await window.desktop.invoke("toggle-overlay"));
    });
  const toggleObserverHud = async () => {
    if (!observerAllowed || !window.desktop) throw new Error("观察 HUD 仅在旗舰版主机客户端可用。");
    setDesktop(await window.desktop.invoke("toggle-observer-hud"));
  };
  const download = () => {
    if (window.desktop)
      void run(() => window.desktop!.invoke("export-gsi"), "GSI 配置已导出");
    else location.href = "/api/gsi-config";
  };
  const title = nav.find((n) => n.id === tab)!;
  const showOverviewActions = tab === "overview" && !replay && !!window.desktop;
  const navigationLock = (id: Tab) => replay && !replayTabs.has(id) ? "比赛与 HUD 配置由主机同步" :
    id === "observer" && !observerAllowed ? "旗舰版主机客户端可用" :
    id === "canvas" && !canvasAllowed ? "专业版、开发者版和旗舰版可用" :
    id === "workspace" && !workspacePlanAllowed ? "专业版、开发者版和旗舰版可用" : undefined;
  // 切页前检查设备和账号可用范围，并阻止离开有未保存草稿的面板。
  const navigate: PanelContext["setTab"] = (next) => {
    if (replay && (typeof next === "function" || !replayTabs.has(next))) return;
    if (next === "observer" && !observerAllowed) { setToast("AI 导播仅在旗舰版主机客户端开放。"); return; }
    if (next === "workspace" && !workspacePlanAllowed) { setToast("团队空间面向专业版、开发者版和旗舰版开放。"); return; }
    if (next === "canvas" && !canvasAllowed) { setToast("画布编辑面向专业版、开发者版和旗舰版开放。"); return; }
    if (customizationDirty && (typeof next === "function" || next !== "customize")) {
      setToast("自定义素材有未保存修改，请先保存或取消。"); return;
    }
    if (canvasDirty.current && (typeof next === "function" || next !== "canvas")) {
      setToast("画布有未保存修改，请先保存或撤销修改。");
      return;
    }
    if (
      (rosterDirty.A || rosterDirty.B) &&
      (typeof next === "function" || next !== "match")
    ) {
      setToast("阵容有未保存修改，请先保存或取消。");
      return;
    }
    if (libraryDirty && (typeof next === "function" || next !== "match")) {
      setToast("选手池有未保存修改，请先保存或取消编辑。");
      return;
    }
    setTab(next);
  };
  useEffect(() => {
    if (replay) return;
    const listener = (event: Event) => {
      if (canvasDirty.current || customizationDirty || rosterDirty.A || rosterDirty.B || libraryDirty) {
        setToast("当前页面有未保存修改，请先保存或取消后打开自定义。"); return;
      }
      customizationTarget.current = (event as CustomEvent<Record<string, unknown>>).detail || {};
      setTab("customize");
      if (tab === "customize") {
        const target = customizationTarget.current;
        customizationTarget.current = null;
        window.dispatchEvent(new CustomEvent("fluent-customization-target", { detail: target }));
      }
    };
    window.addEventListener("fluent-open-customization", listener);
    return () => window.removeEventListener("fluent-open-customization", listener);
  }, [tab, usageAllowed, customizationDirty, rosterDirty.A, rosterDirty.B, libraryDirty, replay]);
  useEffect(() => {
    // 从其他面板跳转时先暂存自定义目标，等懒加载面板注册监听后再转交。
    const ready = () => {
      const target = customizationTarget.current;
      customizationTarget.current = null;
      if (target) window.dispatchEvent(new CustomEvent("fluent-customization-target", { detail: target }));
    };
    window.addEventListener("fluent-customization-ready", ready);
    return () => window.removeEventListener("fluent-customization-ready", ready);
  }, []);
  const context: PanelContext = {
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
    setTab: navigate,
    url,
    port,
    open,
  };
  return (
    <div className="studio-shell" data-client-mode={appearance.mode} data-client-theme={appearance.theme} data-client-wallpaper={backgroundImage ? "true" : "false"} style={appearanceStyle}>
      <header className="titlebar">
        <div className="titlebar-brand">
          <img src="/icon.svg" alt="" />
          <span>
            FLUENT <b>OBSERVER</b>
          </span>
          <em>{replay ? "REPLAY" : "STUDIO"}</em>
        </div>
        <div className="titlebar-center">
          <i className={connection ? "status-dot" : "status-dot offline"} />
          {connection ? "已就绪" : "正在连接"}
          {replay ? <span>副机 · 主机同步配置</span> : <AccountUsage />}
        </div>
        <div className="window-actions">
          {window.desktop ? (
            <>
              <button
                aria-label="最小化"
                onClick={() => window.desktop!.invoke("minimize")}
              >
                <Minus size={16} />
              </button>
              <button
                aria-label="最大化"
                onClick={() => window.desktop!.invoke("maximize")}
              >
                <Square size={12} />
              </button>
              <button
                aria-label="收起到托盘"
                onClick={() => window.desktop!.invoke("hide")}
              >
                <X size={17} />
              </button>
            </>
          ) : (
            <span>LOCAL BROADCAST STUDIO</span>
          )}
        </div>
      </header>
      {appearance.theme === 'christmas' && appearance.holidayDecor && <div className="client-holiday-trim" aria-hidden="true" />}
      <aside className="sidebar">
      <AccountWorkspace desktop={desktop} replay={replay}/>
        <div className="nav-section">WORKSPACE</div>
        <nav>
          {nav.filter((item) => !replay || item.id !== "observer").map((n) => (
            <button
              key={n.id}
              disabled={!!navigationLock(n.id)}
              title={navigationLock(n.id)}
              aria-label={n.label}
              aria-current={tab === n.id ? "page" : undefined}
              onClick={() => navigate(n.id)}
              className={`${tab === n.id ? "selected" : ""}${n.id === "workspace" ? " workspace-nav-item" : ""}`}
            >
              <n.icon size={18} />
              <span>
                {n.label}
                <small>{n.en}</small>
              </span>
              {navigationLock(n.id) ? <LockKeyhole size={11} className="navigation-lock" /> : tab === n.id && <i />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="engine-badge">
            <div className="engine-icon">
              <Zap size={17} />
            </div>
            <div>
              <strong>FLUENT STUDIO</strong>
              <span>{replay ? "击杀回放副机" : "赛事转播控制台"}</span>
            </div>
            <span className="small-dot" />
          </div>
          <button className="help-button" onClick={() => navigate("setup")}>
            <CircleHelp size={16} />
            使用与连接指南
            <ArrowUpRight size={14} />
          </button>
          <span className="version">
            FLUENT OBSERVER <b>{desktop.update?.currentVersion ? `v${desktop.update.currentVersion} ` : replay ? "" : "v2.8.15 "}{replay ? "REPLAY" : "LTS"}</b>
          </span>
        </div>
      </aside>
      <main className={`studio-main${tab === "canvas" ? " studio-main-canvas-editor" : ""}`}>
        <PerformanceRecordingBanner desktop={desktop} onOpen={() => navigate("setup")}/>
        <div className="breadcrumbs">
          工作空间 <ChevronRight size={12} />
          <span>{title.label}</span>
        </div>
        <div className="page-heading">
          <div>
            <div className="eyebrow">BROADCAST CONTROL / {title.en}</div>
            <h1>
              {title.label}
              <span className="heading-slash">/</span>
            </h1>
            <p>
              {replay ? tab === "replay" ? "连接主机并用 GOTV 2 流抓取击杀回放。" : "配置本机 OBS、GSI 和副机应用更新。"
                : tab === "observer"
                  ? "配置自动观战、第三人称运镜与游戏内路径录制。"
                : tab === 'voice' ? '连接队伍语音，让每一次发言与选手身份对应。'
                : tab === 'listenin' ? '独立录音、语句剪选与多轨语音回放。'
                : tab === "overview"
                ? "画面、数据与每一个关键时刻，尽在掌控。"
                : tab === "radar"
                  ? "调整小地图布局、显示效果与画面流畅度。"
                  : tab === "output"
                    ? "从本地屏幕到 OBS，让每一帧清晰输出。"
                    : tab === 'tournament' ? '管理锦标赛、赛程与参赛名单，一键加载本场转播配置。'
                    : tab === "match"
                      ? "队伍阵容、赛制、地图 BP 与赛事素材，在这里一次准备好。"
                    : tab === "customize"
                      ? "按 SteamID 管理选手图片，让画布元素自动跟随当前选手。"
                      : tab === "workspace"
                        ? "管理成员、共享转播配置与工作空间权限。"
                      : "连接比赛与输出画面，随时进入转播。"}
            </p>
          </div>
          {tab !== "workspace" && tab !== "observer" && tab !== 'voice' && tab !== 'listenin' && <div className={`heading-actions${showOverviewActions ? " heading-actions-overview" : ""}`}>
            {showOverviewActions && <LanConsoleEntry />}
            <button
              className="button secondary"
              disabled={!usageAllowed}
              onClick={() =>
                void open(`${url.replace("/overlay", "/preview")}`)
              }
            >
              <ExternalLink size={15} />
              独立预览
            </button>
            {!replay && <button
              className={`button ${desktop.overlay ? "active" : showOverviewActions ? "secondary" : "primary"}`}
              onClick={toggleOverlay}
              disabled={busy || (!usageAllowed && !desktop.overlay)}
            >
              <Monitor size={16} />
              {desktop.overlay ? "关闭屏幕遮罩" : "开启屏幕遮罩"}
            </button>}
            {showOverviewActions && <HlaeQuickLaunch openSetup={() => navigate("setup")} notify={setToast} />}
          </div>}
        </div>

        {status.settingsReadOnly && <div className="callout settings-compatibility" role="status"><LockKeyhole size={18}/><p>当前配置处于只读模式，原文件已保留。请使用匹配版本或恢复有效配置后再编辑。<br/>{status.settingsCompatibility?.issues[0]?.reason}</p></div>}
        {tab === "overview" && (
          <Suspense
            fallback={<div className="panel-loading">正在加载控制面板…</div>}
          >
            <Overview context={context} />
          </Suspense>
        )}

        {tab === "replay" && <Suspense fallback={<div className="panel-loading">正在加载回放控制…</div>}>{replay ? <ReplayStation desktop={desktop} /> : <ReplayControl />}</Suspense>}
        {tab === 'voice' && <Suspense fallback={<div className="panel-loading">正在加载语音捕获…</div>}><VoiceCapture context={context} state={desktop.voice} /></Suspense>}
        {tab === 'listenin' && <Suspense fallback={<div className="panel-loading">正在加载 Listen-in…</div>}><ListenInPanel /></Suspense>}
        {tab === "observer" && observerAllowed && <Suspense fallback={<div className="panel-loading">正在加载 AI 导播…</div>}>
          <ObserverWorkspace key={account?.user?.id} observerHud={desktop.observerHud === true}
            onToggleHud={toggleObserverHud} onDownloadGsi={download} notify={setToast} />
        </Suspense>}
        {tab === 'tournament' && <Suspense fallback={<div className="panel-loading">正在加载锦标赛管理…</div>}><Tournaments context={context}/></Suspense>}
        {tab === "match" && (
          <Suspense
            fallback={<div className="panel-loading">正在加载控制面板…</div>}
          >
            <MatchPreparation context={context} />
          </Suspense>
        )}

        {tab === "radar" && (
          <Suspense
            fallback={<div className="panel-loading">正在加载控制面板…</div>}
          >
            <RadarSettings context={context} />
          </Suspense>
        )}

        {tab === "output" && (
          <Suspense
            fallback={<div className="panel-loading">正在加载控制面板…</div>}
          >
            <OutputSettings context={context} />
          </Suspense>
        )}

        {tab === "setup" && (
          <Suspense
            fallback={<div className="panel-loading">正在加载控制面板…</div>}
          >
            {replay ? <ReplayStation desktop={desktop} setup /> : <ConnectionSettings context={context} />}
          </Suspense>
        )}
        {tab === "canvas" && (
          <Suspense fallback={<div className="panel-loading">正在加载画布…</div>}>
            <CanvasEditor context={context} />
          </Suspense>
        )}
        {tab === "customize" && (
          <Suspense fallback={<div className="panel-loading">正在加载自定义设置…</div>}>
            <Customization context={context} />
          </Suspense>
        )}
        {tab === "workspace" && (
          <div className="workspace-page-content">
            {!account?.user ? <section className="workspace-page-gate"><Users size={22}/><div><h2>登录后管理团队空间</h2><p>创建或加入空间，与团队共享比赛配置、画布布局和素材。</p></div><button type="button" className="button primary" onClick={() => window.dispatchEvent(new CustomEvent("fluent-account-open", { detail: "login" }))}>登录账号</button></section>
              : !workspacePlanAllowed ? <section className="workspace-page-gate"><LockKeyhole size={22}/><div><h2>团队空间暂不可用</h2><p>专业版、开发者版和旗舰版账号可以创建或加入团队空间。</p></div><button type="button" className="button secondary" onClick={() => window.dispatchEvent(new CustomEvent("fluent-account-open", { detail: "redeem" }))}>激活兑换码</button></section>
                : <WorkspaceSettings desktop={desktop} busy={workspaceBusy} run={runWorkspace}/>}
          </div>
        )}
        <footer className="studio-footer">
          <span>
            <i className={connection ? "small-dot" : "small-dot dim"} />
            FLUENT OBSERVER <b>{replay ? "REPLAY" : "STUDIO"}</b>
          </span>
          <span>
            CRAFTED FOR EVERY CLUTCH.
          </span>
        </footer>
      </main>
      <GsiInstallPrompt replay={replay} observerAccount={observerAllowed ? account?.user?.id : undefined} />
      <HlaeStartupPrompt />
      {!replay && (account?.development || account?.user) && <Suspense fallback={null}><ListenInOnboarding key={account?.user?.id || 'development'} /></Suspense>}
      {observerAllowed && <Suspense fallback={null}>
        <ObserverOnboarding key={account?.user?.id} onOpen={() => navigate("observer")} />
      </Suspense>}
      <ClientNotifications desktop={desktop} replay={replay} suppressAnnouncements/>
      {!replay && (account?.development || account?.user) && <DefaultCameraCleanup key={account?.user?.id || 'development'} onDone={setToast}/>}
      {!replay && <ClientAnnouncementButton desktop={desktop}/>}
      {!replay && <ClientWelcome desktop={desktop} account={account}/>}
      {!replay && <LayoutImportNotifications desktop={desktop} canImport={canvasAllowed} blocked={()=>canvasDirty.current||libraryDirty||customizationDirty||rosterDirty.A||rosterDirty.B} onImported={collection=>{setToast(`已导入 ${collection.importedIds?.length||1} 套 UI，尚未切换正式输出。`);if(tab==='canvas')window.dispatchEvent(new CustomEvent('fluent-open-ui-scheme',{detail:collection}));else{importedScheme.current=collection;setTab('canvas');}}}/>}
      {!replay && <ConfigImportNotifications desktop={desktop}/>}
      {!replay && <CampathImportNotifications desktop={desktop}/>}
      {toast && (
        <div role="status" className="toast">
          <CheckCircle2 size={17} />
          {toast}
          <button aria-label="关闭提示" onClick={() => setToast("")}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
