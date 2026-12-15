import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.mjs';
import { openDb } from '../db.mjs';
import { createApi } from '../api.mjs';
import { sha256 } from '../crypto.mjs';
import { acknowledgeClientGift, grantClientGifts, giftSettings, initClientGifts, pendingClientGift, setGiftBroadcast } from '../client-gifts.mjs';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-gifts-'));
  const db = openDb(directory);
  const addUser = db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?)');
  addUser.run('user-a', 'player-a', 'a@example.test', '选手 A', 'hash', 1000, 1000, 1000);
  addUser.run('user-b', 'player-b', 'b@example.test', '选手 B', 'hash', 1000, 1000, 1000);
  initClientGifts(db);
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return db;
}

test('all-account delivery starts disabled and each enable cycle has a distinct claim', (t) => {
  const db = fixture(t);
  assert.equal(giftSettings(db).broadcastEnabled, false);
  assert.equal(pendingClientGift(db, 'user-a'), null);
  const first = setGiftBroadcast(db, true, 'admin', 2000);
  assert.equal(first.broadcastEnabled, true);
  assert.deepEqual(pendingClientGift(db, 'user-a'), { giftId: first.broadcastId, type: 'broadcast' });
  acknowledgeClientGift(db, 'user-a', { giftId: first.broadcastId, choice: 'opened' }, 3000);
  assert.equal(pendingClientGift(db, 'user-a'), null);
  setGiftBroadcast(db, false, 'admin', 4000);
  const second = setGiftBroadcast(db, true, 'admin', 5000);
  assert.notEqual(second.broadcastId, first.broadcastId);
  assert.deepEqual(pendingClientGift(db, 'user-a'), { giftId: second.broadcastId, type: 'broadcast' });
});

test('each personal issue creates a fresh event and only the target account can claim it', (t) => {
  const db = fixture(t);
  const [first] = grantClientGifts(db, ['user-a'], 'admin', 2000);
  assert.deepEqual(pendingClientGift(db, 'user-a'), { giftId: first.id, type: 'personal' });
  assert.equal(pendingClientGift(db, 'user-b'), null);
  assert.throws(() => acknowledgeClientGift(db, 'user-b', { giftId: first.id, choice: 'opened' }), { status: 404 });
  acknowledgeClientGift(db, 'user-a', { giftId: first.id, choice: 'skipped' }, 3000);
  assert.equal(pendingClientGift(db, 'user-a'), null);
  const [second] = grantClientGifts(db, ['user-a'], 'admin', 4000);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(pendingClientGift(db, 'user-a'), { giftId: second.id, type: 'personal' });
  assert.throws(() => grantClientGifts(db, ['missing'], 'admin'), { status: 404 });
});

test('client gift routes require a user session and record the selected action', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-gifts-api-'));
  const cfg = config({ dataDir: directory, cookieSecure: false });
  const db = openDb(directory);
  db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('user-a', 'player-a', 'a@example.test', '选手 A', 'hash', 1000, 1000, 1000);
  const storage = { configured: false, close() {} };
  const service = createApi({ db, config: cfg, releaseStorage: storage, syncStorage: storage });
  t.after(() => { service.close(); db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const server = await new Promise(resolve => { const current = service.app.listen(0, '127.0.0.1', () => resolve(current)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const anonymous = await fetch(base + '/v1/client/gifts/pending');
  assert.equal(anonymous.status, 401);
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(sha256(token), 'user-a', 1000, Date.now() + 60000);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const gift = { giftId: crypto.randomUUID(), type: 'personal' };
  db.prepare('INSERT INTO client_gift_grants(id,user_id,created_by,created_at) VALUES (?,?,?,?)').run(gift.giftId, 'user-a', 'admin', Date.now());
  const pending = await fetch(base + '/v1/client/gifts/pending', { headers });
  assert.deepEqual(await pending.json(), { gift });
  const ack = await fetch(base + '/v1/client/gifts/ack', { method: 'POST', headers, body: JSON.stringify({ giftId: gift.giftId, choice: 'opened' }) });
  assert.equal(ack.status, 200);
  assert.equal((await (await fetch(base + '/v1/client/gifts/pending', { headers })).json()).gift, null);
});
