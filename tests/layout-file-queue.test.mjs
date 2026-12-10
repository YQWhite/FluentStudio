import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startServer } from '../server/index.mjs';
import { defaults } from '../shared/model.mjs';
import { captureLayout } from '../shared/layout-library.mjs';
import { exportLayoutPackage } from '../server/layout-package.mjs';
const { createLayoutFileQueue, MAX_BYTES } = createRequire(import.meta.url)('../electron/layout-file-queue.cjs');
function fixture() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-layout-queue-')); const filename = path.join(dir, '示例.fluentlayout'); fs.writeFileSync(filename, Buffer.alloc(64)); return { dir, filename, close: () => fsp.rm(dir, { recursive: true, force: true }) }; }
test('file queue accepts only real bounded layout files, deduplicates and never exposes local paths', async () => {
  const f = fixture(); try { const queue = createLayoutFileQueue({ importBytes: async () => ({}) });
    const wrong = path.join(f.dir, 'not.zip'); fs.writeFileSync(wrong, 'data'); const huge = path.join(f.dir, 'huge.fluentlayout'); fs.writeFileSync(huge, ''); fs.truncateSync(huge, MAX_BYTES + 1);
    queue.enqueue([process.execPath, '--inspect', wrong, path.join(f.dir, 'missing.fluentlayout'), huge, f.filename, f.filename]);
    assert.equal(queue.list().length, 1); assert.equal(queue.list()[0].name, '示例.fluentlayout'); assert.equal(JSON.stringify(queue.list()).includes(f.dir), false);
  } finally { await f.close(); }
});
test('authorization is required before file reading and the same pending item can be retried after login', async () => {
  const f = fixture(); let allowed = false, calls = 0; const changes = [];
  try { const queue = createLayoutFileQueue({ isAllowed: () => allowed, onChange: list => changes.push(list[0]?.status), importBytes: async bytes => { calls++; assert.equal(bytes.length, 64); return { version: 2, items: [] }; } }); const [{ id }] = queue.enqueue([f.filename]);
    await assert.rejects(queue.perform(id), /登录/); assert.equal(queue.list()[0].status, 'pending'); assert.equal(calls, 0);
    allowed = true; const result = await queue.perform(id); assert.equal(result.collection.version, 2); assert.equal(calls, 1); assert.equal(queue.list()[0].status, 'imported');
    await assert.rejects(queue.perform(id), /已经导入/); assert.deepEqual(changes, ['pending', 'importing', 'imported']); queue.ack(id); assert.deepEqual(queue.list(), []);
  } finally { await f.close(); }
});
test('changed files fail without import and errors remain visible until acknowledged', async () => {
  const f = fixture(); let calls = 0;
  try { const queue = createLayoutFileQueue({ isAllowed: () => true, importBytes: async () => { calls++; } }); const [{ id }] = queue.enqueue([f.filename]); fs.appendFileSync(f.filename, 'changed');
    await assert.rejects(queue.perform(id), /文件已改变/); assert.equal(calls, 0); assert.equal(queue.list()[0].status, 'error'); assert.match(queue.list()[0].error, /改变/); queue.ack(id); assert.equal(queue.list().length, 0);
  } finally { await f.close(); }
});
test('concurrent duplicate import is rejected and failed imports may be retried without consuming a record', async () => {
  const f = fixture(); let release, rejectFirst = true;
  try { const queue = createLayoutFileQueue({ isAllowed: () => true, importBytes: () => new Promise((resolve, reject) => { release = () => rejectFirst ? reject(new Error('malformed package')) : resolve({ items: [] }); }) }); const [{ id }] = queue.enqueue([f.filename]);
    const first = queue.perform(id); while (!release) await new Promise(resolve => setTimeout(resolve, 1)); await assert.rejects(queue.perform(id), /正在导入/); assert.throws(() => queue.ack(id), /尚未完成/); release(); await assert.rejects(first, /malformed/); assert.equal(queue.list()[0].status, 'error');
    rejectFirst = false; release = null; const second = queue.perform(id); while (!release) await new Promise(resolve => setTimeout(resolve, 1)); release(); await second; assert.equal(queue.list()[0].status, 'imported');
  } finally { await f.close(); }
});
test('a queued desktop file imports through the real local binary API without activating or overwriting the current UI', async () => {
  const f = fixture(); let service;
  try {
    const configuration = captureLayout(structuredClone(defaults)); configuration.teams.A.logo = ''; configuration.teams.B.logo = ''; configuration.stage = 'Imported UI Stage';
    const bytes = await exportLayoutPackage({ layouts: [{ id: 'layout-native', name: '双击导入', createdAt: 1, updatedAt: 1, configuration }], readAsset: async () => { throw new Error('Fixture should not reference external assets'); } });
    fs.writeFileSync(f.filename, bytes);
    service = await startServer({ port: 0, dataDir: path.join(f.dir, 'data'), distDir: path.join(f.dir, 'dist') });
    const before = service.getSettings();
    const queue = createLayoutFileQueue({ isAllowed: () => true, importBytes: async body => {
      const response = await fetch(`http://127.0.0.1:${service.port}/api/layouts/import`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body, redirect: 'error' });
      const result = await response.json(); assert.equal(response.status, 200, result.error); return result;
    } });
    const [{ id }] = queue.enqueue([f.filename]); const result = await queue.perform(id);
    const imported = result.collection.items.find(item => item.name === '双击导入'); assert.ok(imported); assert.equal(imported.configuration.stage, 'Imported UI Stage');
    assert.equal(service.getSettings().stage, before.stage); assert.notEqual(result.collection.activeId, imported.id); assert.equal(queue.list()[0].status, 'imported');
  } finally { await service?.close(); await f.close(); }
});
