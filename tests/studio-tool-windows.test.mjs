import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const { createStudioToolWindows, toolWindowDetails, toolWindowBounds } = createRequire(import.meta.url)('../electron/studio-tool-windows.cjs');
const work = { x: -1920, y: 0, width: 1920, height: 1040 };
function windowFixture(bounds) {
  const win = new EventEmitter(), contents = new EventEmitter();
  let destroyed = false;
  Object.assign(win, { webContents: contents, visible: false, minimized: false, maximized: false, fullscreen: false, bounds, shown: 0,
    isDestroyed: () => destroyed, isVisible: () => win.visible, isMinimized: () => win.minimized,
    isMaximized: () => win.maximized, isFullScreen: () => win.fullscreen, getBounds: () => win.bounds,
    setBounds(value) { win.bounds = value; }, hide() { win.visible = false; }, showInactive() { win.shown++; win.visible = true; },
    setAlwaysOnTop(value) { win.topmost = value; }, setMenu() {}, destroy() { destroyed = true; win.emit('closed'); },
  });
  contents.setWindowOpenHandler = (handler) => { contents.handler = handler; };
  return win;
}
function fixture() {
  const parent = windowFixture({ x: -1600, y: 70, width: 1000, height: 850 }), queue = [];
  const manager = createStudioToolWindows({ parent, screen: { getDisplayMatching: () => ({ workArea: work, bounds: { ...work, height: 1080 } }) }, schedule: fn => { queue.push(fn); return fn; }, cancel: fn => { const i = queue.indexOf(fn); if (i >= 0) queue.splice(i, 1); } });
  const flush = () => { for (const fn of queue.splice(0)) fn(); };
  const add = (id = 'tools', side = 'left') => { const child = windowFixture({}); parent.webContents.emit('did-create-window', child, { url: 'about:blank', frameName: `studio-tools-${id}-${side}` }); flush(); return child; };
  return { parent, manager, flush, add };
}
test('only the two named about:blank tool documents are accepted', () => {
  for (const frameName of ['studio-tools-tools-left', 'studio-tools-inspector-right']) assert.ok(toolWindowDetails({ url: 'about:blank', frameName }));
  for (const url of ['https://example.test', 'file:///tmp/x', 'javascript:alert(1)', 'about:blank#x']) assert.equal(toolWindowDetails({ url, frameName: 'studio-tools-tools-left' }), null);
  for (const frameName of ['_blank', 'studio-tools-tools', 'studio-tools-other-left', 'studio-tools-tools-left-extra']) assert.equal(toolWindowDetails({ url: 'about:blank', frameName }), null);
  assert.equal(toolWindowDetails({ url: 'about:blank', frameName: 'studio-tools-tools-left', postBody: {} }), null);
});
test('narrow tools attach outside a normal window, while maximized panels fit inside without covering the center', () => {
  const parent = { x: -1600, y: 70, width: 1000, height: 850 };
  const tools = toolWindowBounds(parent, work, { side: 'left', width: 112, minWidth: 88 });
  assert.equal(tools.width, 112); assert.equal(tools.x + tools.width, parent.x - 8);
  const left = toolWindowBounds(work, work, { side: 'left', width: 112, minWidth: 88, inside: true });
  const right = toolWindowBounds(work, work, { side: 'right', width: 340, inside: true });
  assert.ok(left.x >= work.x && right.x + right.width <= 0); assert.ok(right.x - (left.x + left.width) > 1000);
  for (const side of ['left', 'right']) { const rect = toolWindowBounds({ x: -1920, y: 0, width: 1920, height: 1040 }, work, { side }); assert.ok(rect.x >= work.x && rect.x + rect.width <= 0 && rect.y + rect.height <= work.height); }
});
test('hidden parent never exposes a native tool, restore uses showInactive and minimization/hide stay in sync', () => {
  const f = fixture(), child = f.add();
  assert.equal(child.isVisible(), false); assert.equal(child.shown, 0); assert.equal(child.topmost, false);
  f.parent.visible = true; f.parent.emit('show'); f.flush(); assert.equal(child.shown, 1);
  f.parent.minimized = true; f.parent.emit('minimize'); assert.equal(child.visible, false);
  f.parent.minimized = false; f.parent.emit('restore'); f.flush(); assert.equal(child.shown, 2);
  f.parent.visible = false; f.parent.emit('hide'); assert.equal(child.visible, false); f.manager.close();
});
test('children follow parent geometry, preserve resized dimensions, deny all nested windows and navigation', () => {
  const f = fixture(), child = f.add('inspector', 'right');
  assert.deepEqual(child.webContents.handler({ url: 'about:blank' }), { action: 'deny' });
  let stopped = 0; for (const event of ['will-navigate', 'will-redirect', 'will-attach-webview']) child.webContents.emit(event, { preventDefault: () => stopped++ }); assert.equal(stopped, 3);
  child.emit('will-resize', {}, { width: 300, height: 500 }); f.parent.bounds = { x: -1500, y: 30, width: 1000, height: 900 }; f.parent.emit('move'); f.flush();
  assert.equal(child.bounds.width, 300); assert.equal(child.bounds.height, 500); assert.equal(child.bounds.x, -492);
  f.parent.fullscreen = true; f.parent.emit('enter-full-screen'); f.flush(); assert.ok(child.bounds.x + child.bounds.width <= f.parent.bounds.x + f.parent.bounds.width); f.manager.close();
});
test('creation uses safe web preferences and duplicate tools are rejected until closed', () => {
  const f = fixture(), details = { url: 'about:blank', frameName: 'studio-tools-tools-left' };
  const allowed = f.manager.handler(details); assert.equal(allowed.action, 'allow');
  assert.equal(allowed.overrideBrowserWindowOptions.show, false); assert.equal(allowed.overrideBrowserWindowOptions.skipTaskbar, true); assert.equal(allowed.overrideBrowserWindowOptions.width, 112);
  assert.deepEqual(allowed.overrideBrowserWindowOptions.webPreferences, { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true });
  const child = f.add(); assert.equal(f.manager.handler(details).action, 'deny'); child.destroy(); assert.equal(f.manager.handler(details).action, 'allow');
  f.add(); f.parent.webContents.emit('render-process-gone'); assert.equal(f.manager.count(), 0); f.manager.close(); assert.equal(f.manager.handler(details).action, 'deny');
});
test('parent destruction tears down tool windows and event subscriptions', () => {
  const f = fixture(), one = f.add(), two = f.add('inspector', 'right'); f.parent.destroy();
  assert.equal(one.isDestroyed(), true); assert.equal(two.isDestroyed(), true); assert.equal(f.parent.listenerCount('move'), 0); assert.equal(f.manager.count(), 0);
});
test('HTML fullscreen keeps tools inside the display and control zoom propagates without focusing them', () => {
  const f = fixture(), child = f.add('tools', 'left'); let zoom;
  f.parent.webContents.getZoomFactor = () => 1.25; child.webContents.setZoomFactor = value => { zoom = value; };
  f.parent.webContents.emit('zoom-changed'); f.flush(); assert.equal(zoom, 1.25); assert.equal(child.shown, 0);
  f.parent.emit('enter-html-full-screen'); f.flush(); assert.equal(child.bounds.x, f.parent.bounds.x + 12);
  f.parent.emit('leave-html-full-screen'); f.flush(); assert.equal(child.bounds.x + child.bounds.width, f.parent.bounds.x - 8); f.manager.close();
});
