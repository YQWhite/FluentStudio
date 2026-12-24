import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { defaults } from '../shared/model.mjs';
import { canvasHistoryLimit, recordCanvasHistory, canvasSaveDisposition } from '../shared/canvas-editor-state.mjs';

async function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-layout-context-'));
  let scope = { userId: 'user-A', workspaceId: null, generation: 1, switching: false };
  const service = await startServer({ port: 0, dataDir, getWorkspaceContext: () => scope });
  t.after(async () => { await service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${service.port}`;
  async function request(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(base + '/api/' + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }
  const save = (library, canvas = { version: 1, nodes: { scoreboard: { x: .2 } }, groups: [], elements: [] }) => request(`layouts/${library.activeId}/save`, {
    canvas, expectedWorkCopy: library.workCopy.token, expectedRevision: library.items.find(item => item.id === library.activeId).revision,
  });
  return { service, request, save, switchScope: patch => { scope = { ...scope, ...patch }; } };
}

test('empty default layouts receive real leases; missing and stale revisions cannot write output', async t => {
  const h = await fixture(t), first = (await h.request('layouts')).data;
  assert.match(first.workCopy.token, /^[0-9a-f-]{36}$/);
  assert.match(first.items[0].revision, /^[0-9a-f-]{36}$/);
  assert.equal((await h.request(`layouts/${first.activeId}/save`, { canvas: defaults.canvas })).status, 409);
  const saved = await h.save(first); assert.equal(saved.status, 200);
  assert.notEqual(saved.data.items[0].revision, first.items[0].revision);
  const stale = await h.save(first, defaults.canvas);
  assert.equal(stale.status, 409); assert.equal(stale.data.code, 'LAYOUT_REVISION_CONFLICT');
  assert.equal((await h.request('settings')).data.canvas.nodes.scoreboard.x, .2);
  // A separate settings writer also advances the actual active-layout revision.
  await h.request('settings', { event: 'External change' }, 'PATCH');
  assert.equal((await h.save(saved.data)).status, 409);
});

test('same default ID cannot cross workspaces, account switches, ABA switches or full configuration replacement', async t => {
  const h = await fixture(t), original = (await h.request('layouts')).data;
  h.switchScope({ workspaceId: 'workspace-B', generation: 2 });
  const b = (await h.request('layouts')).data;
  assert.equal(b.activeId, original.activeId); assert.notEqual(b.workCopy.token, original.workCopy.token);
  assert.equal((await h.save(original)).data.code, 'WORK_COPY_CONFLICT');
  h.switchScope({ workspaceId: null, generation: 3 });
  assert.equal((await h.save(original)).status, 409);
  const aAgain = (await h.request('layouts')).data;
  h.switchScope({ userId: 'user-B', generation: 4 });
  assert.equal((await h.save(aAgain)).status, 409);
  const beforeReplacement = (await h.request('layouts')).data;
  h.service.importUserConfiguration(structuredClone(defaults));
  assert.equal((await h.save(beforeReplacement)).status, 409);
  assert.deepEqual((await h.request('settings')).data.canvas, defaults.canvas);
});

test('in-progress replacements reject commits; recovery requires original owner and creates an inactive layout', async t => {
  const h = await fixture(t), original = (await h.request('layouts')).data;
  const finish = h.service.beginWorkCopyReplacement();
  assert.equal((await h.save(original)).data.code, 'WORK_COPY_SWITCHING');
  finish(); finish();
  const current = (await h.request('layouts')).data;
  assert.equal((await h.save(original)).data.code, 'WORK_COPY_CONFLICT');
  const configuration = { ...(await h.request('settings')).data, event: 'Recovered draft' };
  delete configuration.layoutLibrary;
  const body = { name: 'Recovered', expectedWorkCopy: current.workCopy.token, sourceScope: original.workCopy, recoveryConfiguration: configuration };
  const recovered = await h.request('layouts', body); assert.equal(recovered.status, 200);
  assert.notEqual(recovered.data.createdId, current.activeId);
  assert.equal((await h.request('settings')).data.event, defaults.event);
  h.switchScope({ workspaceId: 'other', generation: 2 });
  const other = (await h.request('layouts')).data;
  const rejected = await h.request('layouts', { ...body, expectedWorkCopy: other.workCopy.token });
  assert.equal(rejected.status, 409); assert.equal(rejected.data.code, 'DRAFT_OWNER_CONFLICT');
});

test('one history entry path bounds gestures, resets and ordinary edits; later edits survive save completion', () => {
  const history = { past: [], future: [] };
  for (let index = 0; index < 200; index++) recordCanvasHistory(history, { canvas: { index }, configuration: { index } });
  assert.equal(history.past.length, canvasHistoryLimit); assert.equal(history.past[0].canvas.index, 120);
  history.future.push({ canvas: { index: 201 }, configuration: {} });
  recordCanvasHistory(history, { canvas: { index: 200 }, configuration: {} }, false);
  assert.equal(history.past.length, 80); assert.equal(history.future.length, 1);
  assert.deepEqual(canvasSaveDisposition(7, 8), { replaceDraft: false, clearHistory: false });
  assert.deepEqual(canvasSaveDisposition(7, 7), { replaceDraft: true, clearHistory: true });
});
