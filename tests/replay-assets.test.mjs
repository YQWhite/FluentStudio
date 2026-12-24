import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createReplayAssetCache } from '../electron/replay-assets.cjs';

test('hot replay image manifests read zero bytes, a replacement reads one file, and restored directories invalidate', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-assets-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const refs = new Set(Array.from({ length: 100 }, (_, i) => '/uploads/' + i + '.png'));
  for (const ref of refs) fs.writeFileSync(path.join(directory, path.basename(ref)), Buffer.alloc(1024 * 1024, 50));
  const cache = createReplayAssetCache(directory);
  const first = await cache.manifest(refs), cold = cache.diagnostics();
  assert.equal(cold.reads, 100); assert.equal(cold.readBytes, 100 * 1024 * 1024);
  assert.deepEqual(await cache.manifest(refs), first);
  assert.equal(cache.diagnostics().reads, cold.reads, 'A score-only sync performs no full image reads.');
  fs.writeFileSync(path.join(directory, '1.png'), Buffer.alloc(1024 * 1024, 51));
  const changed = await cache.manifest(refs);
  assert.notEqual(changed['/uploads/1.png'], first['/uploads/1.png']);
  assert.equal(cache.diagnostics().reads - cold.reads, 1);
  assert.ok(cache.diagnostics().retainedBytes <= 12 * 1024 * 1024);
  cache.clear(); await cache.manifest(refs);
  assert.equal(cache.diagnostics().reads, 201);
});

test('concurrent manifest and missing-asset requests share one read and verify file identities', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-assets-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'a.png'), 'image');
  const cache = createReplayAssetCache(directory), refs = new Set(['/uploads/a.png']);
  const [manifest, data] = await Promise.all([cache.manifest(refs), cache.read('/uploads/a.png', true)]);
  assert.equal(data.digest, manifest['/uploads/a.png']); assert.equal(data.bytes.toString(), 'image');
  assert.equal(cache.diagnostics().reads, 1);
  const received = Buffer.from('received image'), digest = crypto.createHash('sha256').update(received).digest('hex');
  fs.writeFileSync(path.join(directory, 'new.png'), received);
  await cache.remember('/uploads/new.png', received, digest);
  assert.equal((await cache.manifest(new Set(['/uploads/new.png'])))['/uploads/new.png'], digest);
  assert.equal(cache.diagnostics().reads, 1, 'A verified incoming image reuses its write-time digest.');
  fs.mkdirSync(path.join(directory, 'link.png'));
  await assert.rejects(cache.read('/uploads/link.png'));
});
