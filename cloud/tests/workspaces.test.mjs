import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.mjs';
import { openDb } from '../db.mjs';
import { createSession } from '../auth.mjs';
import { createApi } from '../api.mjs';
import { hashPassword } from '../crypto.mjs';
import { emailVerificationCode } from '../email-template.mjs';

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-workspaces-'));
  const cfg = config({ dataDir: dir, cookieSecure: false, workspaceBodyLimit: '64kb' }), db = openDb(dir), inbox = [];
  const api = createApi({ db, config: cfg, mail: { transport: { sendMail: async message => inbox.push(message), verify: async () => true } } });
  const server = await new Promise(resolve => { const value = api.app.listen(0, '127.0.0.1', () => resolve(value)); });
  t.after(async () => { await new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }); api.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  async function addUser(tier = 'professional') {
    const id = cryptoId(), now = Date.now(), email = `${id}@example.test`;
    db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,tier,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, id.slice(0, 16), email, `用户${id.slice(0, 4)}`, await hashPassword('fixture-account-password'), tier, now, now, now);
    return { id, email, token: createSession(db, id), tier };
  }
  async function request(user, route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method, headers: { ...(user ? { Authorization: `Bearer ${user.token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, data: text ? JSON.parse(text) : null };
  }
  async function create(user, options = {}) {
    const result = await request(user, '/v1/workspace/verification-code', {});
    assert.equal(result.status, 200);
    for (let i = 0; i < 50 && !inbox.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    const email = inbox.at(-1);
    assert.equal(email.to, user.email);
    const code = emailVerificationCode(email.subject, email.text);
    assert.ok(code);
    assert.match(email.html, /class="verification-code"/);
    return request(user, '/v1/workspace/create', { name: options.name || '赛事工作室', password: options.password, code, ...(options.avatar ? { avatar: options.avatar } : {}) });
  }
  return { db, inbox, addUser, request, create };
}
function cryptoId() { return globalThis.crypto.randomUUID(); }

test('workspace creation requires login and an email code for every account, creates the owner as admin, and allows an optional password', async t => {
  const h = await fixture(t), personal = await h.addUser('personal');
  assert.equal((await h.request(personal, '/v1/workspace/verification-code', {})).status, 200);
  assert.equal((await h.request(personal, '/v1/workspace/create', { code: '000000', name: 'Nope' })).status, 400);

  const owner = await h.addUser('professional');
  const created = await h.create(owner, { name: 'NEO 赛事转播', password: 'space-password-123' });
  assert.equal(created.status, 200);
  assert.equal(created.data.workspace.name, 'NEO 赛事转播');
  assert.equal(created.data.workspace.role, 'admin');
  assert.equal(created.data.workspace.owner, true);
  assert.equal(created.data.workspace.passwordEnabled, true);
  assert.equal(created.data.workspace.syncEnabled, true);
  assert.equal(created.data.workspace.syncReady, false);
  assert.equal(Object.hasOwn(created.data.workspace, 'code'), true, 'admins can read their invite code');
  assert.match(created.data.workspace.code, /^[A-HJ-NP-Z2-9]{12}$/);
  assert.equal((await h.request(owner, '/v1/workspace/share-link', {})).status, 409, 'sharing waits for the creator snapshot');
  h.db.prepare('UPDATE workspaces SET sync_revision=1 WHERE owner_id=?').run(owner.id);
  assert.equal((await h.request(owner, '/v1/workspace/share-link', {})).data.url, `https://fluent.shamirocloud.cn/workspace/invite?code=${created.data.workspace.code}`);
  assert.equal((await h.request(owner, '/v1/workspace/verification-code', {})).status, 409, 'an account cannot create a second workspace');
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0, 'workspace operations never start usage billing');

  const ownerNoPassword = await h.addUser('developer');
  const open = await h.create(ownerNoPassword, { name: 'Open Studio' });
  assert.equal(open.data.workspace.passwordEnabled, false);
});

test('invitation preview is public and read-only; it exposes no members, credentials or shared configuration', async t => {
  const h = await fixture(t), owner = await h.addUser('flagship');
  const created = await h.create(owner, { name: 'Invitation Studio', password: 'private-workspace-password' });
  const code = created.data.workspace.code, workspaceId = created.data.workspace.id;
  const before = h.db.prepare('SELECT * FROM workspaces WHERE id=?').get(workspaceId);
  const pending = await h.request(null, '/v1/workspace/invitations/' + code.toLowerCase());
  assert.equal(pending.status, 200);
  assert.deepEqual(pending.data, { workspace: { id:workspaceId, name:'Invitation Studio', avatar:null, passwordEnabled:true, syncReady:false, memberCount:1, memberLimit:32, full:false } });
  assert.doesNotMatch(JSON.stringify(pending.data), /password_hash|members|owner_id|email|sync_manifest|device_id|code"/);
  assert.deepEqual(h.db.prepare('SELECT * FROM workspaces WHERE id=?').get(workspaceId), before);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM workspace_members').get().n, 1);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n, 0);
  h.db.prepare('UPDATE workspaces SET sync_revision=1 WHERE id=?').run(workspaceId);
  assert.equal((await h.request(null, '/v1/workspace/invitations/' + code)).data.workspace.syncReady, true);
  for (let i = 0; i < 31; i++) {
    const id = `preview-member-${i}`, now=Date.now();
    h.db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?)').run(id,id,id+'@example.test',id,'unused',now,now,now);
    h.db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,'member',?)").run(workspaceId,id,now);
  }
  assert.equal((await h.request(null, '/v1/workspace/invitations/' + code)).data.workspace.full, true);
  assert.equal((await h.request(null, '/v1/workspace/invitations/not-valid')).status, 400);
  assert.equal((await h.request(null, '/v1/workspace/invitations/ZZZZZZZZZZZZ')).status, 404);
  assert.equal((await h.request(null, '/v1/workspace/state')).status, 401);
  assert.equal((await h.request(null, '/v1/workspace/join', {code})).status, 401);
});

test('password-protected joining is independent per account and admin controls member roles and sync permission', async t => {
  const h = await fixture(t), owner = await h.addUser('flagship');
  const created = await h.create(owner, { name: 'Shared Stage', password: 'space-password-123' });
  const code = created.data.workspace.code, guest = await h.addUser('professional');
  const premature = await h.request(guest, '/v1/workspace/join', { code, password: 'space-password-123' });
  assert.equal(premature.status, 409);
  assert.equal(premature.data.code, 'workspace_initializing');
  h.db.prepare('UPDATE workspaces SET sync_revision=1 WHERE owner_id=?').run(owner.id);
  assert.equal((await h.request(guest, '/v1/workspace/join', { code, password: 'incorrect-password' })).status, 403);
  const joined = await h.request(guest, '/v1/workspace/join', { code, password: 'space-password-123' });
  assert.equal(joined.status, 200);
  assert.equal(joined.data.workspace.role, 'member');
  assert.equal(joined.data.workspace.owner, false);
  assert.equal(Object.hasOwn(joined.data.workspace, 'code'), false, 'members cannot read invite codes from workspace state');
  assert.equal(joined.data.workspace.members.length, 2);
  assert.equal(joined.data.workspace.members.find(item => item.userId === guest.id).syncEnabled, true);
  assert.equal((await h.request(guest, '/v1/workspace/settings', { name: 'forged' }, 'PATCH')).status, 403);
  assert.equal((await h.request(guest, '/v1/workspace/share-link', {})).status, 403);

  const changed = await h.request(owner, `/v1/workspace/members/${guest.id}`, { syncEnabled: false, role: 'member' }, 'PATCH');
  assert.equal(changed.status, 200);
  assert.equal(changed.data.workspace.members.find(item => item.userId === guest.id).syncEnabled, false);
  const workspaceSync = await h.request(guest, '/v1/workspace/sync/state');
  assert.equal(workspaceSync.status, 403);
  assert.equal(workspaceSync.data.code, 'workspace_sync_disabled');
  assert.equal((await h.request(owner, `/v1/workspace/members/${guest.id}`, { role: 'admin', syncEnabled: true }, 'PATCH')).status, 200);
  assert.equal((await h.request(guest, '/v1/workspace/settings', { name: 'Shared Studio' }, 'PATCH')).status, 200);
  assert.equal((await h.request(guest, '/v1/workspace/state', undefined)).data.workspace.name, 'Shared Studio');

  const other = await h.addUser();
  assert.equal((await h.request(other, '/v1/workspace/join', { code, password: 'space-password-123' })).status, 200);
  assert.equal((await h.request(guest, '/v1/workspace/join', { code, password: 'space-password-123' })).status, 409, 'one account has a single active workspace');
  assert.equal((await h.request(owner, `/v1/workspace/members/${guest.id}`, { role: 'owner' }, 'PATCH')).status, 400);
  assert.equal((await h.request(owner, '/v1/workspace/leave', {})).status, 409, 'owner must clear the roster before leaving');
  assert.equal((await h.request(owner, `/v1/workspace/members/${guest.id}`, {}, 'DELETE')).status, 200);
  assert.equal((await h.request(owner, `/v1/workspace/members/${other.id}`, {}, 'DELETE')).status, 200);
  assert.equal((await h.request(owner, '/v1/workspace/leave', {})).data.workspace, null);
  assert.equal((await h.request(owner, '/v1/workspace/state', undefined)).data.workspace, null);
});

test('email verification is account-bound and optional password changes cannot silently disable protection', async t => {
  const h = await fixture(t), owner = await h.addUser('developer'), attacker = await h.addUser('professional');
  const issued = await h.request(owner, '/v1/workspace/verification-code', {});
  assert.equal(issued.status, 200);
  await new Promise(resolve => setTimeout(resolve, 10));
  const code = emailVerificationCode(h.inbox.at(-1).subject, h.inbox.at(-1).text);
  assert.equal((await h.request(attacker, '/v1/workspace/create', { code, name: 'Other' })).status, 400);
  const wrong = await h.request(owner, '/v1/workspace/create', { code: '000000', name: 'Nope' });
  assert.equal(wrong.status, 400);
  const created = await h.request(owner, '/v1/workspace/create', { code, name: 'Secure', password: 'long-space-password' });
  assert.equal(created.status, 200);
  assert.equal((await h.request(owner, '/v1/workspace/settings', { passwordEnabled: false }, 'PATCH')).data.workspace.passwordEnabled, false);
  assert.equal((await h.request(owner, '/v1/workspace/settings', { passwordEnabled: true }, 'PATCH')).status, 400);
  assert.equal((await h.request(owner, '/v1/workspace/settings', { passwordEnabled: true, password: 'replacement-space-password' }, 'PATCH')).data.workspace.passwordEnabled, true);
});

test('exact workspace settings parser accepts a 64 KiB image avatar without loosening other API JSON limits', async t => {
  const h = await fixture(t), owner = await h.addUser('professional');
  const created = await h.create(owner, { name: 'Avatar Test' });
  assert.equal(created.status, 200);
  const png = Buffer.alloc(64 * 1024);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(png);
  const avatar = `data:image/png;base64,${png.toString('base64')}`;
  assert.ok(Buffer.byteLength(JSON.stringify({ avatar })) > 64 * 1024);
  const saved = await h.request(owner, '/v1/workspace/settings', { avatar }, 'PATCH');
  assert.equal(saved.status, 200);
  assert.equal(saved.data.workspace.avatar, avatar);
  const tooLargeElsewhere = await h.request(owner, '/v1/me', { nickname: 'n'.repeat(70000) }, 'PATCH');
  assert.equal(tooLargeElsewhere.status, 413, 'the settings parser does not widen the normal API JSON limit');
});
