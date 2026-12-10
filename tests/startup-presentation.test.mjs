import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { createStartupPresentation } = createRequire(import.meta.url)('../electron/startup-presentation.cjs');

function fixture({ hidden = false, minimized = false } = {}) {
  const queued = [], calls = [];
  let visible = false, destroyed = false, first = true;
  const window = { isDestroyed: () => destroyed, isMinimized: () => minimized,
    show() { calls.push('show'); if (!hidden || !first) visible = true; first = false; },
    hide() { calls.push('hide'); visible = false; }, restore() { calls.push('restore'); minimized = false; }, focus() { calls.push('focus'); } };
  return { calls, queued, window, visible: () => visible, destroy: () => { destroyed = true; }, flush: () => { for (const work of queued.splice(0)) work(); } };
}
for (const order of ['ready-first', 'verified-first']) test(`an older SW_HIDE helper is overridden after validated startup (${order})`, () => {
  const f = fixture({ hidden: true, minimized: true });
  const presentation = createStartupPresentation({ getWindow: () => f.window, schedule: work => f.queued.push(work) });
  if (order === 'ready-first') { presentation.ready(); assert.equal(f.visible(), false); presentation.updated(); }
  else { presentation.updated(); assert.deepEqual(f.calls, []); presentation.ready(); }
  f.flush(); assert.equal(f.visible(), true); assert.deepEqual(f.calls, ['show', 'restore', 'hide', 'show', 'focus']);
  presentation.updated(); presentation.ready(); f.flush(); assert.equal(f.calls.length, 5, 'do not keep stealing focus after startup');
});
test('ordinary hidden launch remains hidden; an authenticated update takes precedence', () => {
  const f = fixture({ hidden: true }), presentation = createStartupPresentation({ getWindow: () => f.window, startHidden: true, schedule: work => f.queued.push(work) });
  presentation.ready(); f.flush(); assert.deepEqual(f.calls, []);
  presentation.updated(); f.flush(); assert.deepEqual(f.calls, ['show', 'hide', 'show', 'focus']); assert.equal(f.visible(), true);
});
test('normal launch displays once and a destroyed window is ignored during deferred presentation', () => {
  const f = fixture(), presentation = createStartupPresentation({ getWindow: () => f.window, schedule: work => f.queued.push(work) });
  presentation.ready(); assert.deepEqual(f.calls, ['show']);
  presentation.updated(); f.destroy(); f.flush(); assert.deepEqual(f.calls, ['show']);
});
