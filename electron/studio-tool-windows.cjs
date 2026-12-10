// about:blank inherits the control's sandbox and context isolation in Electron.
const NAMES = /^studio-tools-(tools|inspector)-(left|right)$/;
const EVENTS = ['move', 'resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'restore', 'show'];
const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));

function toolWindowDetails(details) {
  const match = typeof details?.frameName === 'string' && NAMES.exec(details.frameName);
  if (!match || details.url !== 'about:blank' || details.postBody) return null;
  return { id: match[1], side: match[2] };
}
// 优先贴在父窗外侧，屏幕余量不足或父窗最大化、全屏时移到内侧。
function toolWindowBounds(parent, workArea, { side = 'right', width = 340, height = 760, inside = false, minWidth = 220 } = {}) {
  const gap = 8, inset = 12, top = 60;
  const availableHeight = Math.max(120, Math.min(parent.height - top - inset, workArea.height - 2 * inset));
  const w = Math.round(clamp(width, minWidth, Math.min(460, workArea.width - 2 * inset, inside ? parent.width * .29 : 460)));
  const h = Math.round(clamp(height, 120, availableHeight));
  const outside = side === 'left' ? parent.x - w - gap : parent.x + parent.width + gap;
  const fits = outside >= workArea.x && outside + w <= workArea.x + workArea.width;
  const x = !inside && fits ? outside : side === 'left' ? parent.x + inset : parent.x + parent.width - w - inset;
  return { x: Math.round(clamp(x, workArea.x, workArea.x + workArea.width - w)), y: Math.round(clamp(parent.y + top, workArea.y + inset, workArea.y + workArea.height - h - inset)), width: w, height: h };
}
function createStudioToolWindows({ parent, screen, hidden = false, schedule = (fn) => setTimeout(fn, 0), cancel = clearTimeout }) {
  const windows = new Map();
  let pending, closed = false, htmlFullscreen = false;
  const alive = (win) => win && !win.isDestroyed();
  function sync() {
    pending = undefined;
    if (closed || !alive(parent)) return;
    const bounds = parent.getBounds(), display = screen.getDisplayMatching(bounds), inside = parent.isMaximized() || parent.isFullScreen() || htmlFullscreen;
    const workArea = parent.isFullScreen() || htmlFullscreen ? display.bounds : display.workArea;
    const visible = !hidden && parent.isVisible() && !parent.isMinimized();
    for (const item of windows.values()) {
      if (!alive(item.window)) continue;
      item.window.setBounds(toolWindowBounds(bounds, workArea, { ...item, inside }), false);
      const zoom = parent.webContents.getZoomFactor?.();
      if (Number.isFinite(zoom)) item.window.webContents.setZoomFactor?.(zoom);
      if (visible) { if (!item.window.isVisible()) item.window.showInactive(); } else item.window.hide();
    }
  }
  function queue() { if (!closed && pending === undefined) pending = schedule(sync); }
  function hide() { for (const { window } of windows.values()) if (alive(window)) window.hide(); }
  function clear() { for (const { window } of [...windows.values()]) if (alive(window)) window.destroy(); windows.clear(); }
  function handler(details) {
    const parsed = toolWindowDetails(details);
    if (closed || !parsed || !alive(parent) || alive(windows.get(parsed.id)?.window)) return { action: 'deny' };
    const display = screen.getDisplayMatching(parent.getBounds()), minWidth = parsed.id === 'tools' ? 88 : 220;
    const bounds = toolWindowBounds(parent.getBounds(), parent.isFullScreen() || htmlFullscreen ? display.bounds : display.workArea, { side: parsed.side, minWidth, width: parsed.id === 'tools' ? 112 : 340, inside: parent.isMaximized() || parent.isFullScreen() || htmlFullscreen });
    return { action: 'allow', overrideBrowserWindowOptions: {
      ...bounds, parent, show: false, frame: true, skipTaskbar: true, alwaysOnTop: false,
      autoHideMenuBar: true, minimizable: false, maximizable: false, fullscreenable: false,
      minWidth, minHeight: 180, backgroundColor: '#171b1f', title: parsed.id === 'tools' ? 'Fluent Studio · 工具' : 'Fluent Studio · 属性',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
    } };
  }
  function attach(window, details) {
    const parsed = toolWindowDetails(details);
    if (closed || !parsed || !alive(window)) { if (alive(window)) window.destroy(); return; }
    const item = { ...parsed, window, width: parsed.id === 'tools' ? 112 : 340, minWidth: parsed.id === 'tools' ? 88 : 220, height: 760 };
    windows.set(parsed.id, item);
    window.setMenu?.(null); window.setAlwaysOnTop(false);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const stopNavigation = (event) => event.preventDefault();
    window.webContents.on('will-navigate', stopNavigation);
    window.webContents.on('will-redirect', stopNavigation);
    window.webContents.on('will-attach-webview', stopNavigation);
    window.on('will-resize', (_event, bounds) => { item.width = bounds.width; item.height = bounds.height; });
    window.on('closed', () => { if (windows.get(parsed.id) === item) windows.delete(parsed.id); });
    queue();
  }
  for (const event of EVENTS) parent.on(event, queue);
  parent.on('hide', hide); parent.on('minimize', hide);
  parent.webContents.on('did-create-window', attach);
  // 主页面换文档或渲染进程退出时销毁工具窗，避免遗留上一个页面的界面。
  const navigating = (_event, _url, isInPlace, isMainFrame) => { if (isMainFrame && !isInPlace) clear(); };
  parent.webContents.on('did-start-navigation', navigating); parent.webContents.on('render-process-gone', clear);
  parent.webContents.on('zoom-changed', queue);
  const enterHtml = () => { htmlFullscreen = true; queue(); }, leaveHtml = () => { htmlFullscreen = false; queue(); };
  parent.on('enter-html-full-screen', enterHtml); parent.on('leave-html-full-screen', leaveHtml);
  function close() {
    if (closed) return;
    closed = true;
    if (pending !== undefined) cancel(pending);
    for (const event of EVENTS) parent.removeListener(event, queue);
    parent.removeListener('hide', hide); parent.removeListener('minimize', hide);
    parent.webContents.removeListener('did-create-window', attach);
    parent.webContents.removeListener('did-start-navigation', navigating); parent.webContents.removeListener('render-process-gone', clear);
    parent.webContents.removeListener('zoom-changed', queue);
    parent.removeListener('enter-html-full-screen', enterHtml); parent.removeListener('leave-html-full-screen', leaveHtml);
    clear();
  }
  parent.once('closed', close);
  return { handler, sync, close, count: () => windows.size };
}
module.exports = { createStudioToolWindows, toolWindowDetails, toolWindowBounds };
