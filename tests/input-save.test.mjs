import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { setTimeout as delay } from 'node:timers/promises';
async function fixture(invoke = async () => ({ phase: 'synced' })) {
  const notices = [], calls = [];
  globalThis.__saveFeedbackTestToast = Object.fromEntries(['success', 'warning', 'error'].map(level => [level, (message, options) => notices.push({ level, message, ...options })]));
  const output = await build({ entryPoints: ['src/design/save-feedback.ts'], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', plugins: [{ name: 'toast-recorder', setup(build) {
    build.onResolve({ filter: /^sonner$/ }, () => ({ path: 'toast', namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export const toast = globalThis.__saveFeedbackTestToast;' }));
  } }] });
  const module = { exports: {} }, window = { desktop: { invoke: async action => { calls.push(action); return invoke(action); } } };
  new Function('module', 'exports', 'window', output.outputFiles[0].text)(module, module.exports, window);
  const api = module.exports;
  function save(label, action = async () => true) { const input = { value: 'before', getAttribute: name => name === 'aria-label' ? label : null, labels: [] }; api.beginInputEdit(input); input.value = 'after'; return api.withInputCommit(input, () => api.trackInputSave('PATCH', action)); }
  return { ...api, save, notices, calls };
}
test('input notices wait for the actual local write; failures never start a cloud request', async () => {
  const f = await fixture(); let complete;
  const pending = f.save('主标题', () => new Promise(resolve => { complete = resolve; }));
  assert.equal(f.notices.length, 0); complete(true); await pending; assert.equal(f.notices[0].message, '已保存');
  f.setInputSaveCloudEnabled(true, 'personal', 'A'); const failure = new Error('Disk write failed');
  await assert.rejects(f.save('主标题', async () => { throw failure; }), /Disk write failed/);
  assert.equal(f.notices.at(-1).message, '保存失败'); assert.equal(f.saveErrorNotified(failure), true); assert.deepEqual(f.calls, []);
});
test('personal notices wait for the native sync result and consecutive commits retain their own labels', async () => {
  let complete; const f = await fixture(() => new Promise(resolve => { complete = resolve; }));
  f.setInputSaveCloudEnabled(true, 'personal', 'A'); await f.save('主标题'); await f.save('副标题'); await delay(100);
  assert.deepEqual(f.calls, ['cloud-sync-now']); assert.deepEqual(f.notices, []);
  complete({ phase: 'synced' }); await delay(10);
  assert.deepEqual(f.notices.map(notice => [notice.message, notice.description]), [['已保存并同步至云端', '主标题'], ['已保存并同步至云端', '副标题']]);
});
test('workspace edits synchronize the workspace and report cloud failure without claiming a failed local write', async () => {
  const f = await fixture(async () => ({ phase: 'error', error: 'Fixture sync failure' }));
  f.setInputSaveCloudEnabled(true, 'workspace', 'A:workspace'); await f.save('空间设置'); await delay(110);
  assert.deepEqual(f.calls, ['workspace-sync-now']); assert.equal(f.notices[0].message, '已保存，云端同步失败');
});
test('an account or workspace switch cannot synchronize a queued edit into the next context', async () => {
  const f = await fixture(); f.setInputSaveCloudEnabled(true, 'personal', 'A'); await f.save('A 设置');
  f.setInputSaveCloudEnabled(true, 'personal', 'B'); await delay(110);
  assert.deepEqual(f.calls, []); assert.equal(f.notices[0].message, '已保存，云端同步失败');
});
