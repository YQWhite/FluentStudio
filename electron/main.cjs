const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  screen,
  nativeImage,
  ipcMain,
  globalShortcut,
  shell,
  clipboard,
  dialog,
  powerSaveBlocker,
  powerMonitor,
  safeStorage,
  net,
} = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");
const { createDesktopLanConsole } = require("./lan-console.cjs");
const { VOICE_SHUTDOWN_BUDGET_MS } = require('./voice-worker.cjs');
const replayOnly = (typeof __FLUENT_REPLAY__ !== 'undefined' && __FLUENT_REPLAY__) || (!app.isPackaged && process.env.FLUENT_REPLAY === '1');
if (replayOnly) app.setPath('userData', path.join(app.getPath('appData'), 'Fluent Studio Replay'));
if (!app.isPackaged && process.env.FLUENT_INSTANCE_DIR) {
  const instanceDir = path.resolve(process.env.FLUENT_INSTANCE_DIR);
  fs.mkdirSync(instanceDir, { recursive: true });
  app.setPath("userData", instanceDir);
}
let control,
  tray,
  service,
  io,
  quitting = false,
  overlayVisible = false,
  shortcuts = false,
  blocker,
  accountBridge,
  gsiInstaller,
  hlaeService,
  updater,
  clientNotices,
  performanceDiagnostics,
  replayController,
  voiceController,
  versionNotice,
  controlPresentation,
  studioToolWindows,
  observerHud,
  cloudSync,
  workspaceContext,
  configFileQueue,
  cloudConfig,
  controlLoadPromise,
  campathFileQueue;
const layoutFileQueue = require('./layout-file-queue.cjs').createLayoutFileQueue({
  isAllowed: () => Boolean(service && (!accountBridge || (accountBridge.isAllowed() && ['professional', 'developer', 'flagship'].includes(accountBridge.snapshot().user?.tier)))),
  importBytes: async (bytes) => {
    const response = await fetch(`${backendOrigin}/api/layouts/import`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes, redirect: 'error', signal: AbortSignal.timeout(120000) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '布局导入失败');
    return result;
  },
  onChange: () => { if (control && !control.isDestroyed()) notify(); },
});
layoutFileQueue.enqueue(process.argv);
const pendingConfigFiles=[];
const pendingCampathFiles=[];
app.on('open-file', (event, filename) => { event.preventDefault(); const extension=path.extname(filename).toLowerCase(); if(extension==='.fluentconfig'){if(configFileQueue)configFileQueue.enqueue([filename]);else pendingConfigFiles.push(filename);}else if(extension==='.fluentcampath'){if(campathFileQueue)campathFileQueue.enqueue([filename]);else pendingCampathFiles.push(filename);}else layoutFileQueue.enqueue([filename]); if (control) showControl(); });
const layers = new Map();
const serverPort = Number((!app.isPackaged && process.env.FLUENT_PORT) || (replayOnly ? 3209 : 3199));
const backendOrigin = `http://127.0.0.1:${serverPort}`;
const origin = (!app.isPackaged && process.env.FLUENT_DEV_URL) || backendOrigin;
const dataDir =
  (!app.isPackaged && process.env.FLUENT_DATA_DIR) || path.join(app.getPath("userData"), "data");
const nativeLanguage = require('../shared/native-i18n.cjs');
const clientWelcome = require('./client-welcome.cjs').createClientWelcome({ directory: app.getPath('userData') });
const languagePreferences = require('./language-preferences.cjs').createLanguagePreferences({
  directory: app.getPath('userData'), version: app.getVersion(), languages: nativeLanguage.languages,
  preferred: () => app.getPreferredSystemLanguages?.() || [app.getLocale()],
  onChange: locale => { nativeLanguage.setLocale(locale); updateTray(); },
});
if (app.isPackaged) {
  for (const name of ["remote-debugging-port", "remote-debugging-pipe", "inspect", "inspect-brk"]) app.commandLine.removeSwitch(name);
  app.on("web-contents-created", (_event, contents) => {
    contents.on("devtools-opened", () => contents.closeDevTools());
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
}
app.setName(replayOnly ? "Fluent Studio Replay" : "Fluent Observer");
const locked = app.requestSingleInstanceLock();
if (!locked) app.quit();
function state() {
  return {
    overlay: overlayVisible,
    observerHud: observerHud?.getState().open === true,
    shortcuts,
    fullscreen: Boolean(control && !control.isDestroyed() && control.isFullScreen()),
    update: updater?.getState(),
    announcement: clientNotices?.getState(),
    performanceDiagnostics: performanceDiagnostics?.state(),
    whatsNew: versionNotice?.getState(),
    clientWelcome: clientWelcome.snapshot(),
    cloudSync: cloudSync?.getState(),
    workspace: workspaceContext?.getState(),
    workspaceSync: workspaceContext?.workspaceSync?.getState(),
    voice: voiceController?.state(),
    layoutImports: layoutFileQueue.list(),
    configImports: configFileQueue?.list()||[],
    cameraPresetImports: campathFileQueue?.list()||[],
    displays: screen.getAllDisplays().map((d, i) => ({
      id: String(d.id),
      label: `${d.label || `显示器 ${i + 1}`} · ${Math.round(d.size.width * d.scaleFactor)} × ${Math.round(d.size.height * d.scaleFactor)} (${Math.round(d.scaleFactor * 100)}%)`,
    })),
  };
}
function notify() {
  if (quitting) return;
  if (control && !control.isDestroyed())
    control.webContents.send("desktop-state", state());
  updateTray();
}
function showControl() {
  if (quitting || !control || control.isDestroyed()) return;
  control.show();
  if (control.isMinimized()) control.restore();
  control.focus();
}
function secure(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
}
// 控制台关闭时退到托盘，只有应用退出时才销毁窗口。
function createControl() {
  control = new BrowserWindow({
    width: 1480,
    height: 1000,
    minWidth: 1000,
    minHeight: 730,
    frame: false,
    show: false,
    backgroundColor: "#101214",
    title: "Fluent Observer · Broadcast Studio",
    icon: path.join(__dirname, "icon.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Keep the system audio lease and game events responsive while in the tray.
      backgroundThrottling: false,
      devTools: !app.isPackaged,
    },
  });
  controlPresentation = require('./startup-presentation.cjs').createStartupPresentation({
    getWindow: () => control,
    startHidden: app.commandLine.hasSwitch('start-hidden'),
  });
  secure(control);
  studioToolWindows = require('./studio-tool-windows.cjs').createStudioToolWindows({ parent: control, screen });
  control.webContents.setWindowOpenHandler(studioToolWindows.handler);
  control.on("enter-full-screen", notify);
  control.on("leave-full-screen", notify);
  controlLoadPromise = require("./main-load-gate.cjs").captureMainFrameLoad(control.webContents);
  control.loadURL(replayOnly ? origin + '/?device=replay' : origin);
  control.once("ready-to-show", () => {
    controlPresentation.ready();
    if (!app.isPackaged && process.env.FLUENT_SMOKE === "1")
      control.webContents.openDevTools({ mode: "detach" });
  });
  control.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      control.hide();
    }
  });
}
function display() {
  const id = service.getSettings().output.displayId;
  return (
    screen.getAllDisplays().find((d) => String(d.id) === id) ||
    screen.getPrimaryDisplay()
  );
}
function geometry() {
  const bounds = display().bounds;
  for (const item of layers.values())
    if (!item.win.isDestroyed()) item.win.setBounds(bounds);
}
function createLayer(name) {
  const win = new BrowserWindow({
    x: display().bounds.x,
    y: display().bounds.y,
    width: display().bounds.width,
    height: display().bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: false,
    show: false,
    alwaysOnTop: true,
    title: `Fluent · ${name}`,
    // One composited output preserves arbitrary canvas z-order across all HUD elements.
    webPreferences: {
      partition: `fluent-layer-${name}`,
      preload: path.join(__dirname, "overlay-preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      devTools: !app.isPackaged,
    },
  });
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  secure(win);
  const item = { win, failures: 0, lastPing: Date.now(), pending: false };
  layers.set(name, item);
  const load = () => win.loadURL(`${origin}/overlay?layer=${name}`);
  win.webContents.on("render-process-gone", () => {
    if (quitting || win.isDestroyed()) return;
    setTimeout(() => {
      if (!win.isDestroyed()) {
        item.lastPing = Date.now();
        load();
      }
    }, 1000);
  });
  win.webContents.on("did-finish-load", () => {
    item.lastPing = Date.now();
    if (overlayVisible) win.showInactive();
    win.webContents.send(
      "output-visibility",
      overlayVisible && win.isVisible(),
    );
  });
  win.on("show", () => win.webContents.send("output-visibility", true));
  win.on("hide", () => win.webContents.send("output-visibility", false));
  load();
  return item;
}
// 显示输出时才持有阻止显示器休眠的句柄，隐藏时及时释放。
function toggleOverlay() {
  if (replayOnly) return state();
  if (!overlayVisible && accountBridge && !accountBridge.isAllowed()) {
    showControl();
    return state();
  }
  overlayVisible = !overlayVisible;
  if (overlayVisible) {
    if (!layers.size) createLayer("all");
    geometry();
    for (const { win } of layers.values())
      if (!win.isDestroyed()) win.showInactive();
    if (blocker === undefined)
      blocker = powerSaveBlocker.start("prevent-display-sleep");
  } else {
    for (const { win } of layers.values()) if (!win.isDestroyed()) win.hide();
    if (blocker !== undefined) {
      powerSaveBlocker.stop(blocker);
      blocker = undefined;
    }
  }
  notify();
  return state();
}
function updateTray() {
  if (quitting || !tray || tray.isDestroyed()) return;
  tray.setToolTip(
    `Fluent Observer · ${overlayVisible ? "遮罩已开启" : "控制台待命"}`,
  );
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "打开导播控制台", click: showControl },
      {
        label: overlayVisible ? "隐藏屏幕遮罩" : "显示屏幕遮罩",
        click: toggleOverlay,
      },
      {
        label: "刷新遮罩图层",
        enabled: layers.size > 0,
        click: () => {
          for (const { win } of layers.values()) win.webContents.reload();
        },
      },
      { type: "separator" },
      {
        label: "退出 Fluent Observer",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}
const lanConsole = replayOnly ? null : createDesktopLanConsole({
  uiDir: path.join(__dirname, "../dist/lan-console"),
  readUi: (typeof __FLUENT_PROTECTED__ !== "undefined" && __FLUENT_PROTECTED__)
    ? filename => accountBridge?.readLanUiAsset(filename)
    : undefined,
  getService: () => service,
  localBackend: !app.isPackaged && process.env.FLUENT_EXTERNAL_SERVER === "1" ? backendOrigin : undefined,
  getAccount: () => accountBridge,
  getReplay: () => replayController,
  getUpdatePhase: () => updater?.getState().phase,
});
ipcMain.handle("desktop", async (event, action, payload) => {
  if (!control || event.sender !== control.webContents)
    throw new Error("非法 IPC 来源");
  switch (action) {
    case 'language-state':
      return languagePreferences.snapshot();
    case 'language-set':
      if (event.senderFrame !== control.webContents.mainFrame) throw new Error('请在软件主窗口选择语言');
      return languagePreferences.select(payload?.selection);
    case 'client-welcome-decide': {
      if (replayOnly || event.senderFrame !== control.webContents.mainFrame) throw new Error('Please use the main Studio window');
      const result = clientWelcome.decide(payload);
      notify();
      return result;
    }
    case 'client-gift-check':
      if (replayOnly || event.senderFrame !== control.webContents.mainFrame) throw new Error('Please use the main Studio window');
      if (!accountBridge?.snapshot().user) return { gift: null };
      return accountBridge.cloudRequest('/v1/client/gifts/pending');
    case 'client-gift-ack':
      if (replayOnly || event.senderFrame !== control.webContents.mainFrame || !accountBridge?.snapshot().user) throw new Error('请先登录桌面 Studio');
      return accountBridge.cloudRequest('/v1/client/gifts/ack', payload, 'POST');
    case "state":
      return state();
    case 'voice':
      if (!voiceController || quitting || event.senderFrame !== control.webContents.mainFrame)
        throw new Error('请在主机语音捕获页面操作。');
      if (['ready', 'installing'].includes(updater?.getState().phase) && !['status', 'leave', 'logout', 'cancel-install'].includes(payload?.action))
        throw new Error('软件正在安装更新，请在重启后操作。');
      if (payload?.action === 'gsi-players') return service.getVoicePlayers();
      return voiceController.invoke(payload?.action, payload);
    case 'observer-hud':
    case 'toggle-observer-hud':
      if (!observerHud || quitting || event.senderFrame !== control.webContents.mainFrame)
        throw new Error('运镜打点覆盖层需要在主机 Studio 中操作');
      observerHud.invoke(action === 'toggle-observer-hud' ? 'toggle' : payload);
      return state();
    case "lan-console":
      if (!lanConsole || quitting || event.senderFrame !== control.webContents.mainFrame)
        throw new Error("随身控制台需要在主机 Studio 中操作");
      switch (payload?.action) {
        case "status": return lanConsole.status();
        case "start": return lanConsole.start(payload.address);
        case "rotate": return lanConsole.rotate();
        case "stop": await lanConsole.stop(); return lanConsole.status();
        default: throw new Error("未知随身控制台操作");
      }
    case "replay":
      if (!replayController) throw new Error('本地回放服务尚未启动');
      if (payload?.action === 'set-network' && (quitting || event.senderFrame !== control.webContents.mainFrame))
        throw new Error('请在击杀回放页面配置网络');
      if (['setup', 'play', 'wait', 'discover', 'install-environment', 'set-network'].includes(payload?.action) && ['ready', 'installing'].includes(updater?.getState().phase))
        throw new Error('软件正在安装更新，请在重启后操作');
      return replayController.invoke(payload?.action, payload);
    case "replay-download":
      if (replayOnly) throw new Error('请在主应用下载副机');
      await shell.openExternal('https://fluent.shamirocloud.cn/portal-api/download/replay');
      return;
    case 'performance-start':
    case 'performance-stop':
    case 'performance-retry':
    case 'performance-discard': {
      if (!performanceDiagnostics) throw new Error('性能诊断暂不可用');
      const operations = { 'performance-start': 'start', 'performance-stop': 'finish', 'performance-retry': 'retry', 'performance-discard': 'discard' };
      return performanceDiagnostics[operations[action]]();
    }
    case 'sso-begin': {
      if (!accountBridge) throw new Error('统一认证服务尚未就绪');
      const { url, ...handoff } = await accountBridge.perform('sso-begin');
      let copied = false;
      try {
        clipboard.writeText(handoff.code);
        copied = true;
      } catch {}
      await shell.openExternal(url);
      return { ...handoff, copied };
    }
    case 'sso-poll':
    case 'sso-cancel':
      if (!accountBridge) throw new Error('统一认证服务尚未就绪');
      return accountBridge.perform(action);
    case 'sso-profile':
      await shell.openExternal('https://profile.shamirocloud.cn');
      return;
    case 'sso-archives':
      await shell.openExternal('https://fluent.shamirocloud.cn/?account=1');
      return;
    case 'layout-import-pending':
      return { pending: layoutFileQueue.list() };
    case 'layout-import-file':
      return layoutFileQueue.perform(payload?.id);
    case 'layout-import-ack':
      return layoutFileQueue.ack(payload?.id);
    case 'campath-import-pending':
      return campathFileQueue?.list() || [];
    case 'campath-import-file':
      return campathFileQueue?.perform(payload?.id);
    case 'campath-import-ack':
      return campathFileQueue?.ack(payload?.id);
    case "updater-state":
      return updater?.getState();
    case "updater-check":
      if (!updater) throw new Error("请从正式客户端检查更新");
      return updater.check();
    case "updater-install":
      if (!updater) throw new Error("更新服务尚未就绪");
      return updater.install();
    case "updater-cancel":
      return updater?.cancel();
    case "announcement-check":
      return clientNotices?.check();
    case "announcement-dismiss":
      return clientNotices?.dismiss(payload?.id);
    case "announcement-claim":
      return clientNotices?.claim(payload?.id);
    case "whats-new-dismiss": {
      const result = versionNotice?.dismiss();
      notify();
      return result;
    }
    case 'cloud-sync-set-enabled':
      if(!cloudSync)throw new Error('云同步尚未就绪');
      return cloudSync.setEnabled(payload?.enabled);
    case 'cloud-sync-now':
      return cloudSync?.syncNow();
    case 'cloud-sync-use-cloud':
      return cloudSync?.useCloud();
    case 'cloud-sync-use-local':
      return cloudSync?.useLocal();
    case 'workspace-state':
    case 'workspace-verification-code':
    case 'workspace-create':
    case 'workspace-join':
    case 'workspace-settings':
    case 'workspace-share-link':
    case 'workspace-member':
    case 'workspace-sync-now':
    case 'workspace-leave':
    case 'workspace-disband':
    case 'workspace-use-cloud':
    case 'workspace-use-local':
    case 'local-work-copy-import':
    case 'workspace-restore-backup':
      if(!workspaceContext)throw new Error('工作空间尚未就绪');
      {
        const result = await workspaceContext.invoke(action,payload);
        if (['local-work-copy-import', 'workspace-restore-backup'].includes(action)) service?.dataSource?.invalidate();
        return result;
      }
    case 'config-import-pending':
      return configFileQueue?.list()||[];
    case 'config-import-file':
      return configFileQueue?.perform(payload?.id);
    case 'config-import-ack':
      return configFileQueue?.ack(payload?.id);
    case 'config-export': {
      const result=await dialog.showSaveDialog(control,{title:'导出 Fluent Studio 配置',defaultPath:'FluentStudio-Configuration.fluentconfig',filters:[{name:'Fluent Studio 配置包',extensions:['fluentconfig']}]});
      if(result.canceled||!result.filePath)return {canceled:true};
      const response=await fetch(`${backendOrigin}/api/config/export`,{redirect:'error',signal:AbortSignal.timeout(120000)});
      const data=response.ok?Buffer.from(await response.arrayBuffer()):await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||'导出配置失败');
      fs.writeFileSync(result.filePath,data);return {saved:true,filePath:result.filePath};
    }
    case 'config-import': {
      const result=await dialog.showOpenDialog(control,{title:'导入 Fluent Studio 配置',properties:['openFile'],filters:[{name:'Fluent Studio 配置包',extensions:['fluentconfig']}]});
      if(result.canceled||!result.filePaths[0])return {canceled:true};
      const info=fs.lstatSync(result.filePaths[0]);
      if(!info.isFile()||info.isSymbolicLink()||info.size<22||info.size>require('./config-file-queue.cjs').MAX_BYTES)throw new Error('配置包无效或超过 256 MiB');
      const bytes=fs.readFileSync(result.filePaths[0]);
      const response=await fetch(`${backendOrigin}/api/config/import`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes,redirect:'error',signal:AbortSignal.timeout(120000)});
      const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'导入配置失败');return data;
    }
    case "toggle-overlay":
      return toggleOverlay();
    case "minimize":
      control.minimize();
      break;
    case "maximize":
      control.isMaximized() ? control.unmaximize() : control.maximize();
      break;
    case "toggle-fullscreen":
      control.setFullScreen(!control.isFullScreen());
      return state();
    case "exit-fullscreen":
      control.setFullScreen(false);
      return state();
    case "hide":
      control.hide();
      break;
    case "open-data":
      await shell.openPath(dataDir);
      break;
    case "gsi-scan":
      if (!gsiInstaller) throw new Error("GSI 检测服务尚未准备好");
      return gsiInstaller.scan({ preferredId: typeof payload?.preferredId === "string" ? payload.preferredId : undefined });
    case "gsi-install":
      if (!gsiInstaller) throw new Error("GSI 安装服务尚未准备好");
      return gsiInstaller.install({ candidateId: payload?.candidateId });
    case "gsi-select-directory": {
      if (!gsiInstaller) throw new Error("GSI 安装服务尚未准备好");
      const result = await dialog.showOpenDialog(control, { title: "选择 CS2 游戏目录或 Steam 库", properties: ["openDirectory"] });
      if (result.canceled || !result.filePaths[0]) return { canceled: true };
      return gsiInstaller.scan({ directory: result.filePaths[0] });
    }
    case "hlae":
      if (!hlaeService || quitting || event.senderFrame !== control.webContents.mainFrame)
        throw new Error("HLAE 需要在本机 Studio 中操作");
      return hlaeService.invoke(payload?.action, payload?.extraOptions);
    case "open-url": {
      const url = new URL(payload);
      if (
        ![origin, backendOrigin].includes(url.origin) ||
        !["/preview", "/overlay"].includes(url.pathname)
      )
        throw new Error("仅允许打开本地捕获页面");
      await shell.openExternal(url.toString());
      break;
    }
    case "export-gsi": {
      const result = await dialog.showSaveDialog(control, {
        title: "导出 CS2 GSI 配置",
        defaultPath: "gamestate_integration_fluent.cfg",
        filters: [{ name: "CS2 Config", extensions: ["cfg"] }],
      });
      if (result.canceled) return { canceled: true };
      const content = service.getGsiConfig ? service.getGsiConfig() : await (async () => {
        const response = await fetch(`${backendOrigin}/api/gsi-config`);
        if (!response.ok) throw new Error("无法导出配置");
        return response.text();
      })();
      fs.writeFileSync(result.filePath, content);
      return { saved: true };
    }
    default:
      throw new Error("未知桌面操作");
  }
});
if (locked)
  app.whenReady().then(async () => {
    try {
      languagePreferences.snapshot();
      if (!app.isPackaged && process.env.FLUENT_EXTERNAL_SERVER === "1") {
        let settings = await (
          await fetch(`${backendOrigin}/api/settings`)
        ).json();
        const socket = require("socket.io-client").io(backendOrigin);
        socket.on("settings", (next) => {
          settings = next;
        });
        service = {
          getSettings: () => settings,
          close: async () => {
            socket.disconnect();
          },
        };
      } else {
        const { startServer } = (typeof __FLUENT_PROTECTED__ !== "undefined" && __FLUENT_PROTECTED__)
          ? require("../server/index.mjs")
          : await import(pathToFileURL(path.join(__dirname, "../server/index.mjs")).href);
        const configPath = path.join(__dirname, "../client/config.json");
        if (app.isPackaged || fs.existsSync(configPath)) {
          if (!fs.existsSync(configPath)) throw new Error("缺少服务器连接配置，请重新执行保护构建");
          const { createAccountBridge } = require("../server/account-bridge.cjs");
          cloudConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
          accountBridge = createAccountBridge({
            config: { ...cloudConfig, startupAuthorization: true, replayEnabled: true, role: replayOnly ? 'replay' : 'main' },
            dataDir,
            bootstrapDir: path.join(__dirname, "../client/bootstrap"),
            safeStorage,
            onAccountChange: () => { service?.invalidateWorkCopy?.(); observerHud?.invoke('close'); void lanConsole?.stop(); void cloudSync?.accountChanged(); void workspaceContext?.accountChanged(); queueMicrotask(() => { void clientNotices?.accountChanged().catch(() => {}); }); },
            onBeforeLogout: async () => workspaceContext?.prepareLogout(),
            localUi: typeof __FLUENT_LOCAL_UI__ !== "undefined"
              ? { metadata: __FLUENT_LOCAL_UI__, path: path.join(__dirname, "../client/ui.enc") }
              : undefined,
            onAuthorizationChange: (allowed) => {
              if (allowed) return;
              overlayVisible = false;
              for (const { win } of layers.values()) if (!win.isDestroyed()) win.destroy();
              layers.clear();
              if (blocker !== undefined) { powerSaveBlocker.stop(blocker); blocker = undefined; }
              notify();
            },
          });
        }
        service = await startServer({
          dataDir,
          distDir: path.join(__dirname, "../dist"),
          port: serverPort,
          accountBridge,
          replayOnly,
          getWorkspaceContext: () => workspaceContext?.getLocalScope?.() || { userId: accountBridge?.snapshot()?.user?.id || null, workspaceId: null, generation: 0, switching: !!accountBridge && !replayOnly },
          onConfigurationChanged: () => workspaceContext?.markDirty(),
          onAssetsRestored: () => replayController?.invalidateAssets(),
          observerResourcesDir: replayOnly ? undefined : path.join(app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..'), 'observer-assets'),
          withConfigurationPackage: task => workspaceContext ? workspaceContext.withConfigurationPackage(task) : task(),
          readReplayPackageSettings: () => replayController?.getPortableSettings?.(),
          applyReplayPackageSettings: settings => replayController.applyPortableSettings(settings),
          readLegacyHlaeOptions: () => hlaeService?.readOptions(),
        });
        io = service.io;
        if (accountBridge && !replayOnly) {
          const { createPerformanceDiagnostics } = require('./performance-diagnostics.cjs');
          performanceDiagnostics = createPerformanceDiagnostics({
            dataDir, service, version: app.getVersion(), getUser: () => accountBridge.snapshot().user?.id,
            presentMon: process.platform === 'win32' && app.isPackaged ? path.join(process.resourcesPath, 'diagnostics', 'PresentMon.exe') : undefined,
            getHardware: async () => {
              const info = await app.getGPUInfo('complete');
              return {
                gpu: info.auxAttributes?.glRenderer || info.gpuDevice?.map(item => item.deviceString).filter(Boolean).join(' / '),
                drivers: info.gpuDevice?.map(item => item.driverVersion).filter(Boolean).join(' / '),
                display: screen.getAllDisplays().map(item => `${item.size.width}×${item.size.height} @ ${item.displayFrequency}Hz (${item.scaleFactor}×)`).join(' / '),
              };
            },
            upload: data => accountBridge.uploadDiagnostics(data, AbortSignal.timeout(12000)),
            onChange: notify,
          });
        }
      }
      const { createGsiInstaller } = require("./gsi-install.cjs");
      gsiInstaller = createGsiInstaller({ ...(replayOnly && { filename: 'gamestate_integration_fluent_replay.cfg' }), getObserverAssets: () => service.getObserverAssets?.(), getConfigContent: async () => {
        if (service.getGsiConfig) return service.getGsiConfig();
        const response = await fetch(`${backendOrigin}/api/gsi-config`);
        if (!response.ok) throw new Error("无法读取本地 GSI 配置");
        return response.text();
      } });
      const { createHlaeService } = require("./hlae-launch.cjs");
      hlaeService = createHlaeService({
        dataDir,
        getLaunchTarget: () => gsiInstaller.getLaunchTarget(),
        fetchFile: (url, options) => net.fetch(url, options),
        readSavedOptions: service.readHlaeOptions,
        persistOptions: service.saveHlaeOptions,
      });
      if (!replayOnly) {
        observerHud = require('./observer-hud.cjs').createObserverHud({
          BrowserWindow, screen, getOrigin: () => origin,
          isAllowed: () => service.canAccessObserver?.() ?? !app.isPackaged,
          getDisplayId: () => service.getSettings().output.displayId,
          onState: notify,
        });
      }
      if (!replayOnly && service.replayEvents && (!app.isPackaged || accountBridge)) {
        const { createVoiceController } = require('./voice-controller.cjs');
        const { createOopzLogin } = require('./oopz-login.cjs');
        const developmentRuntime = !app.isPackaged && process.env.FLUENT_VOICE_RUNTIME;
        voiceController = createVoiceController({ directory: path.join(app.getPath('userData'), 'voice'), safeStorage,
          loginWithCode: createOopzLogin({ BrowserWindow, session: require('electron').session, parent: () => control, icon: path.join(__dirname, 'icon.png') }),
          identity: () => accountBridge?.snapshot()?.user?.id || (!app.isPackaged ? 'development' : null),
          settings: service.getSettings, onActivity: service.setVoiceBots, notify,
          runtimeRecordings: () => service.listenIn.directory(),
          onRecording: (recording, owner) => service.listenIn.add(recording, owner),
          onCaptureError: error => service.listenIn.recognized({ phase: 'error', error }),
          ...(developmentRuntime && { runtime: { state: () => ({ phase: 'ready', progress: 1, error: '' }), install: async () => {}, cancel() {},
            binary: () => path.join(developmentRuntime, 'Fluent.VoiceWorker.exe'), assets: () => developmentRuntime } }),
        });
      }
      if (accountBridge && service.replayEvents) {
        const { createReplayController } = require('./replay-controller.cjs');
        replayController = createReplayController({
          prepareStinger: app.isPackaged ? require('./replay-stinger.cjs').ensureReplayStinger : undefined,
          role: replayOnly ? 'replay' : 'main', dataDir, service, gsiInstaller, notify, clientVersion: app.getVersion(),
          identity: accountBridge.replayIdentity, isOnAir: accountBridge.isAllowed,
          rendezvous: accountBridge.replayRendezvous,
          binary: path.join(app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../.local/replay-native'), 'replay', 'Fluent.ReplayWorker.exe'),
          p2pDirectory: app.isPackaged ? path.join(process.resourcesPath, 'easytier')
            : path.resolve(__dirname, '../.local/easytier-2.6.4/win/easytier-windows-x86_64'),
          ...(replayOnly && app.isPackaged && {
            ffmpeg: path.join(process.resourcesPath, 'replay', 'ffmpeg.exe'),
            ffprobe: path.join(process.resourcesPath, 'replay', 'ffprobe.exe'),
          }),
        });
      }
      createControl();
      if (cloudConfig) {
        if (!replayOnly) {
          const { createClientNotices } = require("./client-notices.cjs");
          clientNotices = createClientNotices({ ...cloudConfig, dataDir, onState: notify, cloudRequest: (route, body, method, signal) => accountBridge.cloudRequest(route, body, method, signal), getAccount: () => accountBridge.snapshot() });
        }
        if (app.isPackaged) {
          const { createUpdater } = require("./updater.cjs");
          const replayIdle = () => {
            const replay = replayController?.state();
            return !replay?.recording && !replay?.playing && !replay?.busy;
          };
          const installationIdle = () => replayOnly ? replayIdle() : replayIdle() && (!voiceController || voiceController.idle()) && !overlayVisible && !accountBridge?.isAllowed();
          const outputIdle = () => installationIdle() && (replayOnly || !service.hasRecentLiveInput());
          updater = createUpdater({
            apiUrl: cloudConfig.apiUrl, publicKey: cloudConfig.publicKey,
            currentVersion: app.getVersion(), appDir: path.dirname(process.execPath), dataDir,
            ...(replayOnly && { channel: 'replay', exeName: 'Fluent Studio Replay.exe' }),
            canInstall: installationIdle,
            installBlockedMessage: replayOnly ? '请先停止副机录制和回放，再安装更新' : '请先关闭 UI 输出、结束回放并断开语音 BOT，再安装更新',
            canPromptRequired: outputIdle,
            canAutoInstall: () => outputIdle() && powerMonitor.getSystemIdleTime() >= 120,
            // An aborted update quit leaves sync settled; let the workspace context decide which
            // engine may run (resuming personal sync inside a workspace would upload team files).
            onState: update => { if(['error','available'].includes(update.phase))workspaceContext?.resumeSync();notify(); },
            prepareToQuit: async () => {
              await workspaceContext?.settle();
              await cloudSync?.settle();
              overlayVisible = false;
              for (const { win } of layers.values()) if (!win.isDestroyed()) win.destroy();
              layers.clear();
              if (accountBridge) await accountBridge.perform('stop').catch(() => {});
            },
            quit: () => { quitting = true; app.quit(); },
          });
          updater.start();
          clientNotices?.start();
          // 主页面成功加载后才确认更新，避免未完成启动的版本被标记为可用。
          void controlLoadPromise.then(async () => {
            try {
              if (control && !control.isDestroyed() && new URL(control.webContents.getURL()).origin === origin) {
                const acknowledged = await updater.acknowledgeStartup();
                if (replayOnly) {
                  if (acknowledged) controlPresentation.updated();
                  const uninstaller = path.join(path.dirname(process.execPath), 'Uninstall Fluent Studio Replay.exe');
                  if (acknowledged && fs.existsSync(uninstaller)) {
                    const refresh = require('node:child_process').spawn(uninstaller, ['/refresh-registration', '/silent'], { windowsHide: true, stdio: 'ignore', cwd: path.dirname(uninstaller) });
                    refresh.on('error', () => {}); refresh.unref();
                  }
                  return;
                }
                const { createVersionNotice } = require('./whats-new.cjs');
                let previousVersion;
                const historyPath = path.join(path.dirname(process.execPath), '.fluent-install-history.json');
                try {
                  if (fs.statSync(historyPath).size <= 16 * 1024) {
                    const installed = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
                    if (installed.currentVersion === app.getVersion()) previousVersion = installed.previousVersion;
                  }
                } catch {}
                const notes = typeof __FLUENT_RELEASE_NOTES__ !== 'undefined' ? __FLUENT_RELEASE_NOTES__ : '';
                versionNotice = createVersionNotice({ currentVersion: app.getVersion(), dataDir, notes, previousVersion, updated: acknowledged });
                if (acknowledged) controlPresentation.updated();
                const uninstall = path.join(path.dirname(process.execPath), 'Uninstall Fluent Studio.exe');
                if (acknowledged && fs.existsSync(uninstall)) {
                  const refresh = require('node:child_process').spawn(uninstall, ['/refresh-registration', '/silent'], { windowsHide: true, stdio: 'ignore', cwd: path.dirname(uninstall) });
                  refresh.on('error', () => {}); refresh.unref();
                }
              }
            } catch {}
            if(!versionNotice)versionNotice={getState:()=>({version:app.getVersion(),notes:'',visible:false}),dismiss:()=>({version:app.getVersion(),notes:'',visible:false})};
            notify();
          });
        } else clientNotices?.start();
      }
      configFileQueue=require('./config-file-queue.cjs').createConfigFileQueue({importBytes:async bytes=>{const response=await fetch(`${backendOrigin}/api/config/import`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes,redirect:'error',signal:AbortSignal.timeout(120000)});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'导入配置失败');return data;},onChange:()=>notify()});
      configFileQueue.enqueue(process.argv);
      if(pendingConfigFiles.length)configFileQueue.enqueue(pendingConfigFiles.splice(0));
      campathFileQueue=require('./campath-file-queue.cjs').createCampathFileQueue({importBytes:async bytes=>{const response=await fetch(`${backendOrigin}/api/observer/cinematics/import-file`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes,redirect:'error',signal:AbortSignal.timeout(120000)});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'镜头配置导入失败');return data;},onChange:()=>notify()});
      campathFileQueue.enqueue(process.argv);
      if(pendingCampathFiles.length)campathFileQueue.enqueue(pendingCampathFiles.splice(0));
      if(accountBridge){
        await accountBridge.initialize();
      }
      if(!replayOnly)clientNotices?.start();
      if(accountBridge && !replayOnly){
        const {createCloudSync}=require('./cloud-sync.cjs');
        const configurationAccess = {
          readSettings: service.readCompleteConfiguration,
          applySettings: (input, options) => service.applyCompleteConfiguration(input, { ...options, invalidateDataSource: !workspaceContext?.getLocalScope?.().switching }),
          defaultSettings: service.getDefaultCompleteConfiguration,
        };
        cloudSync=createCloudSync({dataDir,clientVersion:app.getVersion(),getAccount:()=>accountBridge.snapshot(),cloudRequest:(route,body,method,signal)=>accountBridge.cloudRequest(route,body,method,signal),...configurationAccess,onState:notify});
        await cloudSync.pause();
        cloudSync.start();
        const {createWorkspaceContext}=require('./workspace-context.cjs');
        workspaceContext=createWorkspaceContext({dataDir,clientVersion:app.getVersion(),getAccount:()=>accountBridge.snapshot(),cloudRequest:(route,body,method,signal)=>accountBridge.cloudRequest(route,body,method,signal),...configurationAccess,personalSync:cloudSync,onState:notify,onScopeChange:()=>{service?.invalidateWorkCopy?.();replayController?.invalidateAssets();}});
        workspaceContext.start();
      }
      tray = new Tray(
        nativeImage
          .createFromPath(path.join(__dirname, "icon.png"))
          .resize({ width: 32, height: 32 }),
      );
      tray.on("double-click", showControl);
      updateTray();
      const overlayKey = globalShortcut.register(
          "CommandOrControl+Shift+O",
          toggleOverlay,
        ),
        controlKey = globalShortcut.register(
          "CommandOrControl+Shift+H",
          showControl,
        );
      shortcuts = overlayKey && controlKey;
      screen.on("display-metrics-changed", () => {
        geometry();
        notify();
      });
      screen.on("display-added", notify);
      screen.on("display-removed", () => {
        geometry();
        notify();
      });
      // Keep geometry in sync with settings without coupling renderer updates to Electron IPC.
      let displayId = service.getSettings().output.displayId;
      const timer = setInterval(() => {
        if (quitting) return;
        const next = service.getSettings().output.displayId;
        if (next !== displayId) {
          displayId = next;
          geometry();
          observerHud?.sync();
        }
        if (observerHud?.getState().open && service.canAccessObserver && !service.canAccessObserver()) observerHud.sync();
        if (!overlayVisible) return;
        for (const item of layers.values()) {
          if (item.win.isDestroyed()) continue;
          if (Date.now() - item.lastPing > 12000) {
            item.lastPing = Date.now();
            item.pending = false;
            item.win.webContents.forcefullyCrashRenderer();
            continue;
          }
          if (item.pending) continue;
          item.pending = true;
          item.win.webContents
            .executeJavaScript("Date.now()")
            .then(() => {
              item.lastPing = Date.now();
              item.pending = false;
            })
            .catch(() => {
              item.pending = false;
            });
        }
      }, 3000);
      timer.unref();
      if (!app.isPackaged && process.env.FLUENT_DIAGNOSTICS === "1")
        ipcMain.handle("diagnostics", () =>
          [...layers].map(([name, item]) => ({
            name,
            pid: item.win.webContents.getOSProcessId(),
            bounds: item.win.getBounds(),
          })),
        );
    } catch (error) {
      if (app.commandLine.hasSwitch("start-hidden")) {
        process.stderr.write(`Fluent Observer startup failed: ${error.stack || error}\n`);
        quitting = true;
        app.exit(1);
        return;
      }
      dialog.showErrorBox(
        "Fluent Observer 启动失败",
        `${error.message}\n请确认端口 ${serverPort} 未被其他实例占用。`,
      );
      quitting = true;
      app.quit();
    }
  });
app.on("second-instance", (_event, argv, workingDirectory) => { configFileQueue?.enqueue(argv,workingDirectory);campathFileQueue?.enqueue(argv,workingDirectory);layoutFileQueue.enqueue(argv, workingDirectory); showControl(); });
app.on("window-all-closed", () => {});
let closingService = false, serviceClosed = false;
// 首次退出先清理回放、诊断和同步服务；完成或超时后再次退出，避免后台任务无限阻塞。
app.on("before-quit", (event) => {
  quitting = true;
  if (serviceClosed) return;
  if (closingService) { event.preventDefault(); return; }
  closingService = true;
  const closingLan = lanConsole?.stop();
  updater?.close();
  studioToolWindows?.close();
  observerHud?.dispose();
  clientNotices?.close();
  const closingWorkspace=workspaceContext?.close();
  const closingCloudSync=cloudSync?.close();
  globalShortcut.unregisterAll();
  for (const { win } of layers.values()) if (!win.isDestroyed()) win.destroy();
  const closingTray = tray;
  tray = undefined;
  if (closingTray && !closingTray.isDestroyed()) closingTray.destroy();
  if (service && !serviceClosed) {
    event.preventDefault();
    Promise.race([
      Promise.allSettled([closingLan, closingWorkspace, closingCloudSync, (async () => {
        try { await voiceController?.close(); await replayController?.close(); await performanceDiagnostics?.finish(); }
        finally { await service.close(); }
      })()]),
      new Promise((resolve) => setTimeout(resolve, VOICE_SHUTDOWN_BUDGET_MS + 2000)),
    ]).catch(() => {}).finally(() => { serviceClosed = true; app.quit(); });
  } else serviceClosed = true;
});
