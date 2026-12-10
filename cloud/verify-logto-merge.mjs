import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { openDb } from './db.mjs';
import { initLogtoIdentity, mergeLogtoAccounts } from './logto-identity.mjs';
import { syncFiles } from './sync.mjs';
import { syncStorage } from './sync-storage.mjs';

const [directory, primary, secondary, input] = process.argv.slice(2);
assert.ok(directory && primary && secondary && input);
const info = JSON.parse(Buffer.from(input, 'base64url').toString('utf8'));
const db = openDb(directory), storage = syncStorage();
const digest = bytes => crypto.hash('sha256', bytes);
const accounts = [primary, secondary];
try {
  initLogtoIdentity(db);
  assert.ok(storage.configured, 'Missing sync storage');
  const before = accounts.map(id => db.prepare('SELECT * FROM cloud_sync_preferences WHERE user_id=?').get(id));
  for (const row of before.filter(Boolean)) {
    if (!row.manifest_key) continue;
    const prefix = 'users/' + row.user_id + '/config-sync/v1/';
    assert.ok(row.manifest_key.startsWith(prefix + 'snapshots/'));
    const manifest = await storage.readManifest(row.manifest_key);
    assert.equal(digest(manifest), row.manifest_sha256);
    const value = JSON.parse(manifest);
    assert.equal(value.revision, row.revision);
    assert.equal(value.updatedAt, row.updated_at);
    for (const file of syncFiles(value.files)) {
      const key = prefix + 'assets/' + file.sha256 + '/' + file.path.split('/').at(-1);
      const head = await storage.head(key);
      assert.equal(head.size, file.size);
      assert.equal(head.sha256, file.sha256);
      assert.equal(head.checksumSHA256, Buffer.from(file.sha256, 'hex').toString('base64'));
    }
  }
  // Reject a changed sync pointer between the remote checks and the allocation of the write lock.
  const result = mergeLogtoAccounts(db, { primary, secondary, info, expectedSync: before });
  assert.deepEqual(accounts.map(id => db.prepare('SELECT * FROM cloud_sync_preferences WHERE user_id=?').get(id)), before);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  console.log(JSON.stringify({ ...result, verifiedSync: before.map(row => row?.file_count || 0), foreignKeys: 'ok' }));
} finally { storage.close(); db.close(); }
