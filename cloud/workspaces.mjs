import crypto from 'node:crypto';
import { tx, audit } from './db.mjs';
import { encrypt, decrypt, keyedHash, timingEqual, verifyPassword, hashPassword } from './crypto.mjs';
import { limiter } from './http.mjs';

const bad = (message, status = 400, code) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const eligible = tier => ['professional', 'developer', 'flagship'].includes(tier);
const ownKeys = (input, allowed) => input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every(key => allowed.includes(key));
const workspaceCode = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 12 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
};
const MAX_AVATAR = 96 * 1024;

export function initWorkspaces(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE,
    owner_id TEXT NOT NULL UNIQUE REFERENCES users(id), name TEXT NOT NULL,
    avatar TEXT, password_hash TEXT, created_at INTEGER NOT NULL,
    sync_revision INTEGER NOT NULL DEFAULT 0, sync_generation INTEGER NOT NULL DEFAULT 0,
    sync_updated_at INTEGER, sync_manifest_key TEXT, sync_manifest_sha256 TEXT,
    sync_device_id TEXT, sync_client_version TEXT, sync_file_count INTEGER NOT NULL DEFAULT 0,
    sync_total_bytes INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS workspace_members (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('admin','member')),
    sync_enabled INTEGER NOT NULL DEFAULT 1, sync_generation INTEGER NOT NULL DEFAULT 0,
    joined_at INTEGER NOT NULL, PRIMARY KEY(workspace_id,user_id)
  );
  CREATE TABLE IF NOT EXISTS workspace_sync_pending (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id), session_hash TEXT NOT NULL,
    base_revision INTEGER NOT NULL, generation INTEGER NOT NULL, device_id TEXT NOT NULL,
    client_version TEXT NOT NULL, files TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS workspace_sync_pending_expiry ON workspace_sync_pending(workspace_id,expires_at)`);
}

function currentUser(db, auth, now = Date.now()) {
  if (!auth?.userId || !auth?.sessionHash) throw bad('请先登录', 401, 'unauthenticated');
  const user = db.prepare('SELECT * FROM users WHERE id=? AND disabled=0').get(auth.userId);
  const session = db.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?').get(auth.sessionHash, now);
  if (!user || session?.user_id !== auth.userId) throw bad('登录已过期，请重新登录', 401, 'session_expired');
  return user;
}
function requireEligible(db, auth, now) {
  const user = currentUser(db, auth, now);
  if (!eligible(user.tier)) throw bad('工作空间需要专业版、开发者版或旗舰版', 403, 'workspace_plan_required');
  return user;
}
function member(db, userId) {
  return db.prepare(`SELECT w.*,m.user_id,m.role,m.sync_enabled,m.sync_generation,u.nickname
    FROM workspace_members m JOIN workspaces w ON w.id=m.workspace_id
    JOIN users u ON u.id=m.user_id WHERE m.user_id=?`).get(userId);
}
function adminMember(db, userId) {
  const row = member(db, userId);
  if (!row) throw bad('你尚未加入工作空间', 404, 'workspace_missing');
  if (row.role !== 'admin') throw bad('只有空间管理员可以进行此操作', 403, 'workspace_admin_required');
  return row;
}
function validName(value) {
  const name = String(value || '').trim();
  if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) throw bad('空间名称需要 1–40 个字符');
  return name;
}
function validAvatar(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > MAX_AVATAR || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) throw bad('空间头像只支持不超过 64 KiB 的 PNG、JPEG 或 WebP 图片');
  const encoded = value.slice(value.indexOf(',') + 1);
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.length > 64 * 1024 || bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) throw bad('空间头像图片无效或过大');
  const mime = value.slice(5, value.indexOf(';'));
  const valid = mime === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    : mime === 'image/jpeg' ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
  if (!valid) throw bad('头像内容与图片格式不匹配');
  return value;
}
function password(value) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) throw bad('空间密码需要 12–128 个字符');
  return value;
}
function publicWorkspace(row, members = []) {
  if (!row) return null;
  return {
    id: row.id, ...(row.role === 'admin' ? { code: row.code } : {}), name: row.name, avatar: row.avatar || null,
    role: row.role, owner: row.owner_id === row.user_id,
    passwordEnabled: !!row.password_hash,
    syncEnabled: !!row.sync_enabled,
    syncReady: row.sync_revision > 0,
    members,
  };
}
function memberList(db, workspaceId) {
  return db.prepare(`SELECT m.user_id AS userId,u.nickname,m.role,m.sync_enabled AS syncEnabled,
    (w.owner_id=m.user_id) AS owner FROM workspace_members m
    JOIN users u ON u.id=m.user_id JOIN workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=? ORDER BY owner DESC, m.joined_at, u.nickname`).all(workspaceId)
    .map(item => ({ userId: item.userId, nickname: item.nickname, role: item.role, syncEnabled: !!item.syncEnabled, owner: !!item.owner }));
}
export function workspaceState(db, auth, now = Date.now()) {
  const user = currentUser(db, auth, now), row = member(db, auth.userId);
  const owned = db.prepare('SELECT id FROM workspaces WHERE owner_id=?').get(auth.userId);
  const data = publicWorkspace(row, row ? memberList(db, row.id) : []);
  return { eligible: eligible(user.tier), canCreate: eligible(user.tier) && !owned && !row, workspace: data };
}
function consumeCreateCode(db, cfg, auth, code, now) {
  const user = requireEligible(db, auth, now), email = user.email;
  const purpose = 'workspace-create';
  const row = db.prepare('SELECT * FROM challenges WHERE email=? AND purpose=?').get(email, purpose);
  if (!row || row.expires_at <= now || row.attempts >= 5) throw bad('验证码无效或过期，请重新发送', 400, 'workspace_code_invalid');
  db.prepare('UPDATE challenges SET attempts=attempts+1 WHERE email=? AND purpose=?').run(email, purpose);
  if (!/^\d{6}$/.test(String(code || '')) || !timingEqual(row.code_hash, keyedHash(cfg.key, `${purpose}:${email}:${code}`))) throw bad('验证码无效或过期，请重新发送', 400, 'workspace_code_invalid');
  const payload = JSON.parse(decrypt(cfg.key, row.payload));
  if (payload.userId !== auth.userId) throw bad('验证码属于其他账号', 400, 'workspace_code_invalid');
  return { user, email, purpose };
}
export function requestWorkspaceVerification(db, cfg, auth, mailer, now = Date.now()) {
  const user = requireEligible(db, auth, now);
  if (db.prepare('SELECT 1 FROM workspaces WHERE owner_id=?').get(user.id)) throw bad('每个账号最多创建一个工作空间', 409, 'workspace_owner_limit');
  if (member(db, user.id)) throw bad('请先退出当前工作空间再创建空间', 409, 'workspace_already_joined');
  const purpose = 'workspace-create', previous = db.prepare('SELECT send_after FROM challenges WHERE email=? AND purpose=?').get(user.email, purpose);
  if (previous && now < previous.send_after) throw bad('请稍候 60 秒再发送验证码', 429, 'workspace_code_rate_limited');
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  db.prepare(`INSERT INTO challenges(email,purpose,code_hash,payload,expires_at,attempts,send_after)
    VALUES(?,?,?,?,?,0,?) ON CONFLICT(email,purpose) DO UPDATE SET code_hash=excluded.code_hash,
    payload=excluded.payload,expires_at=excluded.expires_at,attempts=0,send_after=excluded.send_after`)
    .run(user.email, purpose, keyedHash(cfg.key, `${purpose}:${user.email}:${code}`), encrypt(cfg.key, JSON.stringify({ userId: user.id })), now + 600000, now + 60000);
  mailer.enqueue(user.email, 'Fluent Studio 工作空间创建验证', `工作空间创建验证码是：${code}\n\n验证码 10 分钟内有效。此验证码仅用于确认创建工作空间，不会改变账号身份组或使用时长。\n如果不是您本人操作，请忽略此邮件。`);
  void mailer.drain();
  return { ok: true, expiresAt: now + 600000, email: user.email };
}

// 统一账号沿用已验证的主邮箱，旧账号使用创建验证码。空间和首位管理员同时写入，并在成功时核销验证码。
export async function createWorkspace(db, cfg, auth, input, now = Date.now()) {
  if (!ownKeys(input, ['name','password','avatar','code'])) throw bad('工作空间信息无效');
  const linked = requireEligible(db, auth, now);
  if ((cfg.logtoOnly || linked.sso_sub) && !linked.sso_email_verified)
    throw bad('请在 ShamiroCloud 账户中心验证主邮箱，再重新登录', 403, 'sso_email_unverified');
  const verification = linked.sso_sub ? null : consumeCreateCode(db, cfg, auth, input.code, now);
  const user = verification?.user || linked;
  const name = validName(input.name), avatar = validAvatar(input.avatar);
  const passwordHash = input.password == null || input.password === '' ? null : await hashPassword(password(input.password));
  return tx(db, () => {
    if (db.prepare('SELECT 1 FROM workspaces WHERE owner_id=?').get(user.id)) throw bad('每个账号最多创建一个工作空间', 409, 'workspace_owner_limit');
    if (member(db, user.id)) throw bad('请先退出当前工作空间再创建空间', 409, 'workspace_already_joined');
    let code;
    for (let attempts = 0; attempts < 10; attempts++) {
      const candidate = workspaceCode();
      if (!db.prepare('SELECT 1 FROM workspaces WHERE code=?').get(candidate)) { code = candidate; break; }
    }
    if (!code) throw bad('暂时无法生成空间分享码，请重试', 503);
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO workspaces(id,code,owner_id,name,avatar,password_hash,created_at) VALUES(?,?,?,?,?,?,?)').run(id, code, user.id, name, avatar, passwordHash, now);
    db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,sync_enabled,joined_at)
      VALUES(?,?,'admin',1,?)`).run(id, user.id, now);
    if (verification) db.prepare('DELETE FROM challenges WHERE email=? AND purpose=?').run(verification.email, verification.purpose);
    audit(db, user.id, 'workspace.create', id, { code, name }, null, now);
    const row = member(db, user.id);
    return { ok: true, ...workspaceState(db, auth, now), workspace: publicWorkspace(row, memberList(db, id)) };
  });
}

// 首份配置同步完成后才开放加入。异步验密结束后，在写事务内复查用户是否已加入空间，以及目标空间是否已满。
export async function joinWorkspace(db, auth, input, now = Date.now()) {
  if (!ownKeys(input, ['code','password'])) throw bad('加入空间信息无效');
  const user = requireEligible(db, auth, now), code = String(input.code || '').trim().toUpperCase();
  if (!/^[A-Z2-9]{8,16}$/.test(code)) throw bad('空间分享码无效');
  if (member(db, user.id)) throw bad('请先退出当前工作空间', 409, 'workspace_already_joined');
  const workspace = db.prepare('SELECT * FROM workspaces WHERE code=?').get(code);
  if (!workspace) throw bad('找不到此工作空间', 404, 'workspace_not_found');
  if (workspace.sync_revision < 1) throw bad('工作空间正在准备初始配置，请稍后再加入', 409, 'workspace_initializing');
  if (workspace.password_hash && !(await verifyPassword(String(input.password || ''), workspace.password_hash))) throw bad('空间密码错误', 403, 'workspace_password_invalid');
  return tx(db, () => {
    if (db.prepare('SELECT 1 FROM workspace_members WHERE user_id=?').get(user.id)) throw bad('请先退出当前工作空间', 409, 'workspace_already_joined');
    const members = db.prepare('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id=?').get(workspace.id).n;
    if (members >= 32) throw bad('此工作空间成员已满', 409, 'workspace_full');
    db.prepare(`INSERT INTO workspace_members(workspace_id,user_id,role,sync_enabled,joined_at)
      VALUES(?,?,'member',1,?)`).run(workspace.id, user.id, now);
    audit(db, user.id, 'workspace.join', workspace.id, { code }, null, now);
    const row = member(db, user.id);
    return { ok: true, workspace: publicWorkspace(row, memberList(db, workspace.id)) };
  });
}

// 创建者是最后一名成员时退出即解散，普通成员退出时一并取消其待提交同步。
export function leaveWorkspace(db, auth, now = Date.now()) {
  const user = currentUser(db, auth, now), row = member(db, user.id);
  if (!row) throw bad('你尚未加入工作空间', 404, 'workspace_missing');
  if (row.owner_id === user.id) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id=?').get(row.id).n;
    if (count > 1) throw bad('空间创建者需要先移除其他成员，或解散空间', 409, 'workspace_owner_has_members');
    db.prepare('DELETE FROM workspaces WHERE id=?').run(row.id);
    audit(db, user.id, 'workspace.disband', row.id, {}, null, now);
  } else {
    db.prepare('DELETE FROM workspace_members WHERE workspace_id=? AND user_id=?').run(row.id, user.id);
    db.prepare('DELETE FROM workspace_sync_pending WHERE workspace_id=? AND user_id=?').run(row.id, user.id);
    audit(db, user.id, 'workspace.leave', row.id, {}, null, now);
  }
  return { ok: true, workspace: null };
}

export function disbandWorkspace(db, auth, input, now = Date.now()) {
  if (!ownKeys(input, ['confirm']) || input.confirm !== true) throw bad('请确认解散工作空间');
  const user = currentUser(db, auth, now), row = member(db, user.id);
  if (!row || row.owner_id !== user.id) throw bad('只有空间创建者可以解散工作空间', 403, 'workspace_owner_required');
  const count = db.prepare('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id=?').get(row.id).n;
  if (count > 1) throw bad('请先移除其他成员，再解散工作空间', 409, 'workspace_has_members');
  db.prepare('DELETE FROM workspaces WHERE id=?').run(row.id);
  audit(db, user.id, 'workspace.disband', row.id, {}, null, now);
  return { ok: true, workspace: null };
}

// 关闭密码保护时清除旧密码，启用时可沿用已有密码，首次开启需提供新密码。
export async function updateWorkspace(db, auth, input, now = Date.now()) {
  if (!ownKeys(input, ['name','passwordEnabled','password','avatar'])) throw bad('空间设置无效');
  requireEligible(db, auth, now);
  const row = adminMember(db, auth.userId);
  const name = Object.hasOwn(input, 'name') ? validName(input.name) : row.name;
  const avatar = Object.hasOwn(input, 'avatar') ? validAvatar(input.avatar) : row.avatar;
  if (Object.hasOwn(input, 'passwordEnabled') && typeof input.passwordEnabled !== 'boolean') throw bad('密码保护开关无效');
  let passwordHash = row.password_hash;
  const passwordEnabled = input.passwordEnabled ?? !!row.password_hash;
  if (!passwordEnabled) passwordHash = null;
  else if (Object.hasOwn(input, 'password') && input.password !== '') passwordHash = await hashPassword(password(input.password));
  else if (!passwordHash) throw bad('启用密码保护时需要设置新密码');
  db.prepare('UPDATE workspaces SET name=?,avatar=?,password_hash=? WHERE id=?').run(name, avatar, passwordHash, row.id);
  audit(db, auth.userId, 'workspace.settings', row.id, { name, passwordEnabled }, null, now);
  const fresh = member(db, auth.userId);
  return { workspace: publicWorkspace(fresh, memberList(db, row.id)) };
}

// 成员的同步开关变化后递增同步代次并清除待提交记录，使旧上传失效。
export function updateWorkspaceMember(db, auth, targetUserId, input, now = Date.now()) {
  if (!ownKeys(input, ['role','syncEnabled']) || !Object.keys(input).length) throw bad('成员设置无效');
  requireEligible(db, auth, now);
  const workspace = adminMember(db, auth.userId);
  const target = db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND user_id=?').get(workspace.id, targetUserId);
  if (!target) throw bad('找不到此空间成员', 404, 'workspace_member_missing');
  if (workspace.owner_id !== auth.userId && (target.role === 'admin' || target.user_id === workspace.owner_id)) throw bad('只有空间创建者可以修改其他管理员', 403, 'workspace_owner_required');
  if (input.role !== undefined && !['admin','member'].includes(input.role)) throw bad('成员角色无效');
  if (input.syncEnabled !== undefined && typeof input.syncEnabled !== 'boolean') throw bad('同步开关无效');
  if (target.user_id === workspace.owner_id && input.role === 'member') throw bad('空间创建者必须保留管理员身份');
  const role = input.role ?? target.role, syncEnabled = input.syncEnabled ?? !!target.sync_enabled;
  db.prepare('UPDATE workspace_members SET role=?,sync_enabled=?,sync_generation=sync_generation+? WHERE workspace_id=? AND user_id=?')
    .run(role, syncEnabled ? 1 : 0, syncEnabled === !!target.sync_enabled ? 0 : 1, workspace.id, targetUserId);
  if (syncEnabled !== !!target.sync_enabled) db.prepare('DELETE FROM workspace_sync_pending WHERE workspace_id=? AND user_id=?').run(workspace.id, targetUserId);
  audit(db, auth.userId, 'workspace.member.settings', targetUserId, { role, syncEnabled }, null, now);
  const fresh = member(db, auth.userId);
  return { workspace: publicWorkspace(fresh, memberList(db, workspace.id)) };
}

export function removeWorkspaceMember(db, auth, targetUserId, now = Date.now()) {
  const workspace = adminMember(db, auth.userId);
  const target = db.prepare('SELECT * FROM workspace_members WHERE workspace_id=? AND user_id=?').get(workspace.id, targetUserId);
  if (!target) throw bad('找不到此空间成员', 404, 'workspace_member_missing');
  if (target.user_id === workspace.owner_id) throw bad('不能移除空间创建者');
  if (workspace.owner_id !== auth.userId && target.role === 'admin') throw bad('只有空间创建者可以移除其他管理员', 403, 'workspace_owner_required');
  db.prepare('DELETE FROM workspace_members WHERE workspace_id=? AND user_id=?').run(workspace.id, targetUserId);
  db.prepare('DELETE FROM workspace_sync_pending WHERE workspace_id=? AND user_id=?').run(workspace.id, targetUserId);
  audit(db, auth.userId, 'workspace.member.remove', targetUserId, { workspaceId: workspace.id }, null, now);
  const fresh = member(db, auth.userId);
  return { workspace: publicWorkspace(fresh, memberList(db, workspace.id)) };
}

export function workspaceSyncAccess(db, auth, now = Date.now()) {
  const user = requireEligible(db, auth, now), row = member(db, user.id);
  if (!row) throw bad('你尚未加入工作空间', 404, 'workspace_missing');
  if (!row.sync_enabled) throw bad('空间管理员已为你关闭空间云同步', 403, 'workspace_sync_disabled');
  return row;
}

export function shareWorkspaceLink(db, auth, now = Date.now()) {
  const user = requireEligible(db, auth, now), row = adminMember(db, user.id);
  if (row.sync_revision < 1) throw bad('工作空间正在准备初始配置，请稍后再分享', 409, 'workspace_initializing');
  return { url: `https://fluent.shamirocloud.cn/workspace/invite?code=${encodeURIComponent(row.code)}` };
}

// A share code grants only this invitation preview. Membership and configuration
// remain behind account authentication and the explicit join POST.
export function workspaceInvitation(db, value) {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^[A-Z2-9]{8,16}$/.test(code)) throw bad('空间邀请链接无效，请向管理员索取新的链接', 400, 'workspace_invitation_invalid');
  const row = db.prepare('SELECT id,name,avatar,password_hash,sync_revision FROM workspaces WHERE code=?').get(code);
  if (!row) throw bad('这份邀请已失效，或工作空间已解散', 404, 'workspace_not_found');
  const memberCount = db.prepare('SELECT COUNT(*) AS n FROM workspace_members WHERE workspace_id=?').get(row.id).n;
  return { workspace: { id: row.id, name: row.name, avatar: row.avatar || null, passwordEnabled: !!row.password_hash, syncReady: row.sync_revision > 0, memberCount, memberLimit: 32, full: memberCount >= 32 } };
}

export function publicWorkspaceRoutes(app, { db }) {
  app.get('/v1/workspace/invitations/:code', limiter(40, 60000), (req, res) => res.json(workspaceInvitation(db, req.params.code)));
}

export function workspaceRoutes(app, { db, cfg, mailer }) {
  app.get('/v1/workspace/state', (req, res) => res.json(workspaceState(db, req.auth)));
  app.post('/v1/workspace/verification-code', limiter(4, 60 * 60 * 1000), (req, res) => {
    const user = requireEligible(db, req.auth, Date.now());
    if (cfg.logtoOnly || user.sso_sub) {
      if (!user.sso_email_verified) throw bad('请使用 ShamiroCloud 登录并确认主邮箱已验证', 403, 'sso_email_unverified');
      return res.json({ ok: true, sso: true, emailVerified: true });
    }
    res.json(requestWorkspaceVerification(db, cfg, req.auth, mailer));
  });
  app.post('/v1/workspace/create', async (req, res) => res.json(await createWorkspace(db, cfg, req.auth, req.body)));
  app.post('/v1/workspace/join', async (req, res) => res.json(await joinWorkspace(db, req.auth, req.body)));
  app.post('/v1/workspace/leave', (req, res) => res.json(leaveWorkspace(db, req.auth)));
  app.delete('/v1/workspace', (req, res) => res.json(disbandWorkspace(db, req.auth, req.body)));
  app.patch('/v1/workspace/settings', async (req, res) => res.json(await updateWorkspace(db, req.auth, req.body)));
  app.patch('/v1/workspace/members/:userId', (req, res) => res.json(updateWorkspaceMember(db, req.auth, req.params.userId, req.body)));
  app.delete('/v1/workspace/members/:userId', (req, res) => res.json(removeWorkspaceMember(db, req.auth, req.params.userId)));
  app.post('/v1/workspace/share-link', (req, res) => res.json(shareWorkspaceLink(db, req.auth)));
}
