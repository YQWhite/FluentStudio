const DISPLAY_EVENTS = ['display-added', 'display-removed', 'display-metrics-changed'];

function observerHudUrl(value) {
  const origin = new URL(value);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.hostname !== '127.0.0.1' || origin.username || origin.password)
    throw new Error('打点覆盖层需要使用本机服务');
  return new URL('/observer-hud', origin).href;
}

function createObserverHud({ BrowserWindow, screen, getOrigin, isAllowed, getDisplayId = () => null, onState = () => {} }) {
  let window = null;
  let phase = 'closed';
  let error = '';
  let disposed = false;
  let accessTimer;
  const getState = () => ({ open: phase !== 'closed', phase, error });
  const notify = () => onState(getState());
  function bounds() {
    const displayId = getDisplayId();
    return (screen.getAllDisplays().find((display) => String(display.id) === String(displayId)) || screen.getPrimaryDisplay()).bounds;
  }
  function close(message = '') {
    if (!window && phase === 'closed' && error === message) return getState();
    const previous = window;
    window = null;
    clearInterval(accessTimer);
    accessTimer = undefined;
    phase = 'closed';
    error = message;
    if (previous && !previous.isDestroyed()) previous.destroy();
    notify();
    return getState();
  }
  function checkAccess() {
    if (window && (disposed || !isAllowed())) close();
  }
  function sync() {
    checkAccess();
    if (window && !window.isDestroyed()) {
      const current = window.getBounds();
      const target = bounds();
      if (Object.keys(target).some((key) => current[key] !== target[key])) window.setBounds(target);
    }
    return getState();
  }
  // 先在后台加载透明窗，加载后重新确认授权及当前窗口实例，再无焦点显示。
  function open() {
    if (disposed || !isAllowed()) {
      close();
      throw new Error('运镜打点覆盖层仅限主机旗舰版账号使用');
    }
    if (window && !window.isDestroyed()) return getState();
    const url = observerHudUrl(getOrigin());
    const next = new BrowserWindow({
      ...bounds(),
      title: 'Fluent Observer · 运镜打点',
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      thickFrame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        partition: 'fluent-observer-recorder-hud',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        devTools: false,
      },
    });
    window = next;
    phase = 'opening';
    error = '';
    accessTimer = setInterval(checkAccess, 1000);
    accessTimer.unref();
    next.setMenu(null);
    next.setAlwaysOnTop(true, 'screen-saver', 1);
    next.setIgnoreMouseEvents(true);
    next.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    const contents = next.webContents;
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const prevent = (event) => event.preventDefault();
    contents.on('will-frame-navigate', prevent);
    contents.on('will-redirect', prevent);
    contents.on('will-attach-webview', prevent);
    contents.on('render-process-gone', () => {
      if (window === next) close('运镜打点覆盖层已关闭，可从导播台重新打开');
    });
    next.on('closed', () => {
      if (window === next) close();
    });
    next.loadURL(url).then(() => {
      checkAccess();
      if (window !== next || next.isDestroyed()) return;
      next.setBounds(bounds());
      next.showInactive();
      phase = 'open';
      notify();
    }).catch(() => {
      if (window === next) close('无法打开运镜打点覆盖层');
    });
    notify();
    return getState();
  }
  function invoke(payload) {
    const action = typeof payload === 'string' ? payload : payload?.action ?? 'state';
    switch (action) {
      case 'state': return sync();
      case 'open': return open();
      case 'close': return close();
      case 'toggle': return window ? close() : open();
      default: throw new Error('不支持的打点覆盖层操作');
    }
  }
  for (const event of DISPLAY_EVENTS) screen.on(event, sync);
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const event of DISPLAY_EVENTS) screen.removeListener(event, sync);
    close();
  }
  return { getState, invoke, sync, dispose };
}

module.exports = { createObserverHud };
