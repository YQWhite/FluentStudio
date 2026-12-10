import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { createConfigFileQueue, MAX_BYTES } = createRequire(import.meta.url)('../electron/config-file-queue.cjs');

async function temporary(t) {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'fluent-config-queue-'));
  t.after(async () => { assert.equal(path.dirname(directory), os.tmpdir()); assert.ok(path.basename(directory).startsWith('fluent-config-queue-')); await fsp.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  return directory;
}

test('queues only bounded regular .fluentconfig files and returns IDs rather than filesystem paths', async t => {
  const directory = await temporary(t), file = path.join(directory, '工作台.fluentconfig'), oversized = path.join(directory, 'large.fluentconfig');
  fs.writeFileSync(file, Buffer.from('PK\x03\x04 fixture config package'));
  fs.writeFileSync(oversized, Buffer.alloc(22)); fs.truncateSync(oversized, MAX_BYTES + 1);
  const queue = createConfigFileQueue({ importBytes: async () => ({ ok: true }) });
  const added = queue.enqueue(['--start-hidden', path.join(directory, 'wrong.txt'), path.join(directory, 'missing.fluentconfig'), oversized, file, file]);
  assert.equal(added.length, 1); assert.equal(added[0].name, '工作台.fluentconfig'); assert.equal(Object.hasOwn(added[0], 'filename'), false); assert.equal(JSON.stringify(added).includes(directory), false);
  assert.deepEqual(queue.list(), added);
});

test('revalidates file identity, hashes bytes and permits one successful import per queue item', async t => {
  const directory = await temporary(t), file = path.join(directory, 'release.fluentconfig'); fs.writeFileSync(file, Buffer.from('PK\x03\x04complete settings archive'));
  let receivedHash = '', changes = 0;
  const queue = createConfigFileQueue({ importBytes: async (bytes, checksum) => { receivedHash = checksum; assert.equal(bytes.toString(), 'PK\x03\x04complete settings archive'); return { ok: true, backupName: 'config-package-backups/current' }; }, onChange: () => changes++ });
  const [item] = queue.enqueue([file]); const result = await queue.perform(item.id);
  assert.equal(result.result.backupName, 'config-package-backups/current'); assert.match(receivedHash, /^[a-f0-9]{64}$/); assert.equal(queue.list()[0].status, 'imported'); assert.ok(changes >= 2);
  await assert.rejects(queue.perform(item.id), /已经导入/); assert.deepEqual(queue.ack(item.id), { ok: true }); assert.equal(queue.list().length, 0);
});

test('rejects a replaced file and reports import errors without exposing source paths', async t => {
  const directory = await temporary(t), file = path.join(directory, 'config.fluentconfig'); fs.writeFileSync(file, Buffer.from('PK\x03\x04initial settings bytes'));
  const queue = createConfigFileQueue({ importBytes: async () => { throw new Error('bad manifest'); } });
  const [item] = queue.enqueue([file]); fs.writeFileSync(file, Buffer.from('PK\x03\x04replacement settings bytes'));
  await assert.rejects(queue.perform(item.id), /已改变/); assert.equal(queue.list()[0].status, 'error'); assert.equal(JSON.stringify(queue.list()).includes(directory), false);
  assert.deepEqual(queue.ack(item.id), { ok: true });
});
