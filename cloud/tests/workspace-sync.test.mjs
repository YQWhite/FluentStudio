import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.mjs';
import { openDb } from '../db.mjs';
import { createSession } from '../auth.mjs';
import { sha256 } from '../crypto.mjs';
import { createApi } from '../api.mjs';
import { initWorkspaces } from '../workspaces.mjs';

// 在内存中保存素材和上传对象，保留同步接口实际使用的内容哈希。
function storageFixture() {
  const objects = new Map(), calls = [];
  return {
    configured: true, objects, calls,
    async head(key) { calls.push(['head', key]); const value = objects.get(key); if (!value) throw new Error('NotFound'); return { size: value.body.length, sha256: value.sha256, checksumSHA256: value.checksum }; },
    async presignedUpload(key, { size, sha256: digest, expiresIn }) {
      calls.push(['sign-put', key, expiresIn]);
      return { url: `https://cn-nb2.rains3.com/fluentstudio/${key}`, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size), 'x-amz-meta-sha256': digest, 'x-amz-checksum-sha256': Buffer.from(digest, 'hex').toString('base64') } };
    },
    upload(item, body) {
      const bytes = Buffer.from(body), digest = sha256(bytes), key = new URL(item.url).pathname.slice('/fluentstudio/'.length);
      assert.equal(bytes.length, Number(item.headers['Content-Length'])); assert.equal(digest, item.headers['x-amz-meta-sha256']);
      const checksum = crypto.createHash('sha256').update(bytes).digest('base64'); assert.equal(checksum, item.headers['x-amz-checksum-sha256']);
      objects.set(key, { body: bytes, sha256: digest, checksum });
    },
    async writeManifest(key, bytes) { calls.push(['manifest', key]); objects.set(key, { body: Buffer.from(bytes) }); },
    async readManifest(key) { calls.push(['read-manifest', key]); return objects.get(key)?.body; },
    async presignedDownload(key, { expiresIn }) { calls.push(['sign-get', key, expiresIn]); return `https://cn-nb2.rains3.com/fluentstudio/${key}?temporary=fixture`; },
  };
}
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-workspace-sync-'));
  const cfg = config({ dataDir: dir, cookieSecure: false }), db = openDb(dir), storage = storageFixture();
  initWorkspaces(db);
  const api = createApi({ db, config: cfg, releaseStorage: { configured: false, close() {} }, syncStorage: storage });
  const server = await new Promise(resolve => { const value = api.app.listen(0, '127.0.0.1', () => resolve(value)); });
  t.after(async () => { await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); api.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  function user(tier = 'professional') {
    const id = crypto.randomUUID(), now = Date.now();
    db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,tier,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id, id, `${id}@example.test`, '空间成员', 'unused', tier, now, now, now);
    return { id, token: createSession(db, id) };
  }
  function installWorkspace(owner, member) {
    const id = crypto.randomUUID(), now = Date.now();
    db.prepare("INSERT INTO workspaces(id,code,owner_id,name,created_at) VALUES(?,?,?,?,?)").run(id, 'ABCDEFGHJKLM', owner.id, '共享舞台', now);
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,sync_enabled,joined_at) VALUES(?,?,'admin',1,?)").run(id, owner.id, now);
    db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,sync_enabled,joined_at) VALUES(?,?,'member',1,?)").run(id, member.id, now);
    return id;
  }
  async function request(user, route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { method,
      headers: { Authorization: `Bearer ${user.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text(); return { status: response.status, data: text ? JSON.parse(text) : null };
  }
  return { db, storage, user, installWorkspace, request };
}
function filesFor(label) {
  const bytes = { 'settings.json': Buffer.from(JSON.stringify({ event: label, canvas: { text: '保留GSI/自定义UI' } })), 'uploads/players/avatar.png': Buffer.from(`player-image-${label}`) };
  const files = Object.entries(bytes).map(([file, body]) => ({ path: file, sha256: sha256(body), size: body.length }));
  return { bytes, files };
}
async function prepare(h, user, files, baseRevision) {
  const result = await h.request(user, '/v1/workspace/sync/prepare', { baseRevision, deviceId: `device-${user.id}`, clientVersion: '2.8.1', files: files.files });
  assert.equal(result.status, 200);
  for (const upload of result.data.uploads) h.storage.upload(upload, files.bytes[upload.path]);
  return result.data.uploadId;
}

test('workspace prepare accepts large metadata up to 1000 files while ordinary requests keep their byte limit',async t=>{
  const h=await fixture(t),owner=h.user('flagship'),member=h.user();h.installWorkspace(owner,member);
  const files=Array.from({length:1000},(_,i)=>({path:i?'uploads/'+i+'-'+('a'.repeat(75))+'.png':'settings.json',size:1,sha256:'a'.repeat(64)}));
  const payload=files=>({baseRevision:0,deviceId:'large-manifest-device',clientVersion:'2.8.1',files});
  assert.ok(Buffer.byteLength(JSON.stringify(payload(files.slice(0,601))))>65536);
  const large=await h.request(owner,'/v1/workspace/sync/prepare',payload(files.slice(0,601)));assert.equal(large.status,200);assert.equal(large.data.uploads.length,601);
  assert.equal((await h.request(owner,'/v1/workspace/sync/prepare',payload(files))).status,200);
  const tooMany=await h.request(owner,'/v1/workspace/sync/prepare',payload([...files,{path:'uploads/1001.png',size:1,sha256:'a'.repeat(64)}]));
  assert.equal(tooMany.status,400);assert.equal(tooMany.data.code,'sync_file_count');
  const normal=await h.request(owner,'/v1/me',{nickname:'x'.repeat(70000)},'PATCH');assert.equal(normal.status,413);assert.equal(normal.data.code,'request_body_too_large');
  const tooLarge=await h.request(owner,'/v1/workspace/sync/prepare',{padding:'x'.repeat(1024*1024)});assert.equal(tooLarge.status,413);assert.equal(tooLarge.data.code,'request_body_too_large');
});

test('workspace retries supersede abandoned device sessions and cancellation remains possible after membership loss',async t=>{
  const h=await fixture(t),owner=h.user('flagship'),member=h.user();h.installWorkspace(owner,member);
  let latest;
  for(let i=0;i<7;i++)latest=await prepare(h,owner,filesFor('retry'),0);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM workspace_sync_pending').get().n,1);
  await h.request(member,'/v1/workspace/sync/cancel',{uploadId:latest});assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM workspace_sync_pending').get().n,1);
  h.db.prepare('DELETE FROM workspace_members WHERE user_id=?').run(owner.id);
  assert.equal((await h.request(owner,'/v1/workspace/sync/cancel',{uploadId:latest})).status,200);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM workspace_sync_pending').get().n,0);
});

test('workspace sync uses its own direct-S3 namespace and every member reads the same committed snapshot', async t => {
  const h = await fixture(t), owner = h.user('flagship'), member = h.user('professional'), workspaceId = h.installWorkspace(owner, member);
  const initial = await h.request(owner, '/v1/workspace/sync/state');
  assert.equal(initial.status, 200); assert.equal(initial.data.enabled, true); assert.equal(initial.data.revision, 0);
  const firstFiles = filesFor('owner initial data'), uploadId = await prepare(h, owner, firstFiles, 0);
  const committed = await h.request(owner, '/v1/workspace/sync/commit', { uploadId });
  assert.equal(committed.status, 200); assert.equal(committed.data.revision, 1); assert.equal(committed.data.fileCount, 2);
  const row = h.db.prepare('SELECT * FROM workspaces WHERE id=?').get(workspaceId);
  assert.match(row.sync_manifest_key, new RegExp(`^workspaces/${workspaceId}/config-sync/v1/snapshots/`));
  assert.ok(h.storage.calls.filter(call => call[0] === 'sign-put').every(call => call[1].startsWith(`workspaces/${workspaceId}/config-sync/v1/assets/`)));
  assert.equal(h.storage.objects.has(`users/${owner.id}/config-sync/v1/assets/${firstFiles.files[0].sha256}/settings.json`), false);

  const snapshot = await h.request(member, '/v1/workspace/sync/snapshot');
  assert.equal(snapshot.status, 200); assert.equal(snapshot.data.revision, 1); assert.equal(snapshot.data.files.length, 2);
  assert.ok(snapshot.data.files.every(file => new URL(file.url).pathname.includes(`/workspaces/${workspaceId}/config-sync/v1/assets/`)));
  const memberUpload = await prepare(h, member, filesFor('member edit'), 1);
  const next = await h.request(member, '/v1/workspace/sync/commit', { uploadId: memberUpload });
  assert.equal(next.status, 200); assert.equal(next.data.revision, 2);
  const ownerReads = await h.request(owner, '/v1/workspace/sync/snapshot');
  assert.equal(ownerReads.data.revision, 2, 'changes from any authorized member advance the shared snapshot');
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
});

test('workspace sync rejects nonmembers, personal tier members, disabled members, and stale commits', async t => {
  const h = await fixture(t), owner = h.user('developer'), guest = h.user('professional'), outsider = h.user('professional');
  const workspaceId = h.installWorkspace(owner, guest);
  assert.equal((await h.request(outsider, '/v1/workspace/sync/state')).status, 404);
  const prepared = await prepare(h, owner, filesFor('initial'), 0);
  assert.equal((await h.request(owner, '/v1/workspace/sync/commit', { uploadId: prepared })).status, 200);
  const memberPrepared = await prepare(h, guest, filesFor('pending edit'), 1);
  const ownerPrepared = await prepare(h, owner, filesFor('winning edit'), 1);
  assert.equal((await h.request(owner, '/v1/workspace/sync/commit', { uploadId: ownerPrepared })).status, 200);
  assert.equal((await h.request(guest, '/v1/workspace/sync/commit', { uploadId: memberPrepared })).status, 409);
  h.db.prepare('UPDATE users SET tier=? WHERE id=?').run('personal', guest.id);
  assert.equal((await h.request(guest, '/v1/workspace/sync/state')).data.code, 'workspace_plan_required');
  h.db.prepare('UPDATE users SET tier=? WHERE id=?').run('professional', guest.id);
  h.db.prepare('UPDATE workspace_members SET sync_enabled=0,sync_generation=sync_generation+1 WHERE workspace_id=? AND user_id=?').run(workspaceId, guest.id);
  assert.equal((await h.request(guest, '/v1/workspace/sync/state')).data.code, 'workspace_sync_disabled');
  assert.equal((await h.request(guest, '/v1/workspace/sync/snapshot')).status, 403);
});
