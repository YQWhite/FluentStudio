import crypto from 'node:crypto';
import { tx, audit } from './db.mjs';
import { limiter } from './http.mjs';
import { workspaceSyncAccess } from './workspaces.mjs';

export const SYNC_LIMITS = Object.freeze({ files: 1000, totalBytes: Number.MAX_SAFE_INTEGER, fileBytes: Number.MAX_SAFE_INTEGER, settingsBytes: 16 * 1024 * 1024 });
const bad = (message, status = 400, code = 'sync_invalid') => Object.assign(new Error(message), { status, code });
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const conflict = () => bad('云端配置已变化，请先读取最新版本再同步', 409, 'sync_conflict');
const ownKeys = (input, allowed) => input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).every((key) => allowed.includes(key));
export function initSync(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS cloud_sync_preferences (
    user_id TEXT PRIMARY KEY REFERENCES users(id), enabled INTEGER NOT NULL DEFAULT 0,
    decided_at INTEGER, generation INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER, manifest_key TEXT, manifest_sha256 TEXT,
    device_id TEXT, client_version TEXT, file_count INTEGER NOT NULL DEFAULT 0, total_bytes INTEGER NOT NULL DEFAULT 0
  ); CREATE TABLE IF NOT EXISTS cloud_sync_pending (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), session_hash TEXT NOT NULL,
    base_revision INTEGER NOT NULL, generation INTEGER NOT NULL, device_id TEXT NOT NULL,
    client_version TEXT NOT NULL, files TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  ); CREATE INDEX IF NOT EXISTS sync_pending_user ON cloud_sync_pending(user_id,expires_at)`);
}
function preference(db, userId) { return db.prepare('SELECT * FROM cloud_sync_preferences WHERE user_id=?').get(userId); }
export function syncState(db, userId) {
  const row = preference(db, userId);
  return { enabled: !!row?.enabled, decidedAt: row?.decided_at ?? null, revision: row?.revision ?? 0, updatedAt: row?.updated_at ?? null, deviceId: row?.device_id ?? null, clientVersion: row?.client_version ?? null, fileCount: row?.file_count ?? 0, totalBytes: row?.total_bytes ?? 0 };
}
function authenticated(db, auth, now = Date.now()) {
  const row = db.prepare('SELECT sessions.user_id,users.disabled FROM sessions JOIN users ON sessions.user_id=users.id WHERE token_hash=? AND sessions.expires_at>?').get(auth.sessionHash, now);
  if (!row || row.user_id !== auth.userId) throw bad('登录已过期，请重新登录', 401, 'session_expired');
  if (row.disabled) throw bad('账号已停用', 403, 'account_disabled');
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(auth.userId)) throw bad('账号存储标识无效');
}
function enabled(db, auth, now = Date.now()) {
  authenticated(db, auth, now);
  const row = preference(db, auth.userId);
  if (!row?.enabled) throw bad('请先开启云同步', 403, 'sync_disabled');
  return row;
}
// 首次决定或切换同步开关时使未完成上传失效，已提交快照仍可在重新开启后读取。
export function setSyncState(db, auth, input, now = Date.now()) {
  if (!ownKeys(input, ['enabled']) || typeof input.enabled !== 'boolean') throw bad('同步开关无效');
  return tx(db, () => {
    authenticated(db, auth, now);
    db.prepare('INSERT INTO cloud_sync_preferences(user_id) VALUES(?) ON CONFLICT(user_id) DO NOTHING').run(auth.userId);
    const row = preference(db, auth.userId);
    if (row.decided_at === null || !!row.enabled !== input.enabled) {
      db.prepare('UPDATE cloud_sync_preferences SET enabled=?,decided_at=?,generation=generation+1 WHERE user_id=?').run(input.enabled ? 1 : 0, now, auth.userId);
      db.prepare('DELETE FROM cloud_sync_pending WHERE user_id=?').run(auth.userId);
      audit(db, auth.userId, 'sync.preference', auth.userId, { enabled: input.enabled }, null, now);
    }
    return syncState(db, auth.userId);
  });
}
export function syncPath(value) {
  if (typeof value !== 'string' || value.length > 240 || (value !== 'settings.json' && !value.startsWith('uploads/'))) throw bad('只允许同步 settings.json 和 uploads 文件');
  const parts = value.split('/');
  if (parts.length > 6 || parts.some((part) => !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/.test(part) || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) || /^(?:credentials?|account|auth|session|gsi-token|cache)(?:\.|$)/i.test(part))) throw bad('云同步文件路径无效');
  return value;
}
// 按 Windows 路径规则拒绝仅大小写不同的重复项，并生成固定顺序的文件清单。
export function syncFiles(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > SYNC_LIMITS.files) throw bad('同步文件数量需要为 1–1000',400,'sync_file_count');
  const seen = new Set(); let total = 0;
  const files = input.map((file) => {
    if (!ownKeys(file, ['path', 'sha256', 'size'])) throw bad('同步文件信息无效');
    const filePath = syncPath(file.path), lower = filePath.toLowerCase();
    if (seen.has(lower)) throw bad('同步文件路径重复');
    seen.add(lower);
    if (!/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > (filePath === 'settings.json' ? SYNC_LIMITS.settingsBytes : SYNC_LIMITS.fileBytes)) throw bad('同步文件大小或 SHA-256 无效');
    total += file.size;
    return { path: filePath, sha256: file.sha256, size: file.size };
  }).sort((a, b) => a.path.localeCompare(b.path, 'en'));
  if (!seen.has('settings.json') || !Number.isSafeInteger(total)) throw bad('同步清单缺少配置文件或文件总长度无效');
  return files;
}
function prefix(userId) { return `users/${userId}/config-sync/v1/`; }
function assetKey(userId, file) { return `${prefix(userId)}assets/${file.sha256}/${file.path.split('/').at(-1)}`; }
function workspacePrefix(workspaceId) { return `workspaces/${workspaceId}/config-sync/v1/`; }
function workspaceAssetKey(workspaceId, file) { return `${workspacePrefix(workspaceId)}assets/${file.sha256}/${file.path.split('/').at(-1)}`; }
function storageReady(storage) { if (!storage?.configured) throw bad('云同步存储暂时不可用', 503, 'sync_unavailable'); }
function deviceValue(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(value)) throw bad('同步设备标识无效'); return value; }
function versionValue(value) { if (typeof value !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value)) throw bad('客户端版本无效'); return value; }
function pendingReady(db, auth, uploadId, now = Date.now()) {
  const pref = enabled(db, auth, now);
  const pending = db.prepare('SELECT * FROM cloud_sync_pending WHERE id=? AND user_id=?').get(uploadId, auth.userId);
  if (!pending) throw bad('同步上传记录不存在或已取消', 404, 'sync_upload_missing');
  if (pending.session_hash !== auth.sessionHash) throw bad('请从发起上传的登录会话完成同步', 403, 'sync_session_mismatch');
  if (pending.expires_at <= now || pending.generation !== pref.generation || pending.base_revision !== pref.revision) throw conflict();
  return { pending, pref };
}
async function parallelMap(items, fn, concurrency = 6) {
  const result = new Array(items.length); let index = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => { while (index < items.length) { const at = index++; result[at] = await fn(items[at]); } }));
  return result;
}
// 先登记基准版本，再为存储中缺失或校验不匹配的文件签发直传链接。返回前复核待提交记录。
export async function prepareSync(db, auth, input, storage, now = Date.now()) {
  storageReady(storage);
  if (!ownKeys(input, ['baseRevision', 'deviceId', 'clientVersion', 'files']) || !Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0 || input.baseRevision >= Number.MAX_SAFE_INTEGER) throw bad('同步基础版本无效');
  const files = syncFiles(input.files), deviceId = deviceValue(input.deviceId), clientVersion = versionValue(input.clientVersion);
  const uploadId = crypto.randomUUID(), expiresAt = now + 900000;
  tx(db, () => {
    const pref = enabled(db, auth, now);
    if (pref.revision !== input.baseRevision) throw conflict();
    db.prepare('DELETE FROM cloud_sync_pending WHERE expires_at<=?').run(now);
    // A retry from the same device/session supersedes its abandoned attempt.
    db.prepare('DELETE FROM cloud_sync_pending WHERE user_id=? AND session_hash=? AND device_id=?').run(auth.userId,auth.sessionHash,deviceId);
    if (db.prepare('SELECT COUNT(*) AS n FROM cloud_sync_pending WHERE user_id=?').get(auth.userId).n >= 5) throw bad('待完成的同步过多，请稍后重试', 429, 'sync_pending_limit');
    db.prepare('INSERT INTO cloud_sync_pending(id,user_id,session_hash,base_revision,generation,device_id,client_version,files,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(uploadId, auth.userId, auth.sessionHash, input.baseRevision, pref.generation, deviceId, clientVersion, JSON.stringify(files), now, expiresAt);
  });
  try {
    const candidates = await parallelMap(files, async (file) => {
      const key = assetKey(auth.userId, file);
      try {
        const head = await storage.head(key);
        if (head.size === file.size && head.sha256 === file.sha256 && head.checksumSHA256 === Buffer.from(file.sha256, 'hex').toString('base64')) return null;
      } catch { /* Missing assets are uploaded directly to S3. */ }
      return { path: file.path, ...await storage.presignedUpload(key, { ...file, expiresIn: 900 }) };
    });
    const uploads = candidates.filter(Boolean);
    tx(db, () => pendingReady(db, auth, uploadId));
    return { uploadId, baseRevision: input.baseRevision, expiresAt, uploads };
  } catch (error) { db.prepare('DELETE FROM cloud_sync_pending WHERE id=? AND user_id=?').run(uploadId, auth.userId); throw error; }
}
// 对象校验和清单写入在事务外完成，最后在事务内复核基准版本再更新快照指针。
export async function commitSync(db, auth, input, storage) {
  storageReady(storage);
  if (!ownKeys(input, ['uploadId']) || typeof input.uploadId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.uploadId)) throw bad('同步上传标识无效');
  const { pending } = tx(db, () => pendingReady(db, auth, input.uploadId));
  const files = syncFiles(JSON.parse(pending.files));
  await parallelMap(files, async (file) => {
    let head; try { head = await storage.head(assetKey(auth.userId, file)); } catch { throw bad('同步文件尚未上传完整，请重试', 409, 'sync_upload_incomplete'); }
    if (head.size !== file.size || head.sha256 !== file.sha256 || head.checksumSHA256 !== Buffer.from(file.sha256, 'hex').toString('base64')) throw bad('同步文件校验失败，请重新上传', 409, 'sync_checksum_mismatch');
  });
  tx(db, () => pendingReady(db, auth, input.uploadId));
  // Each attempt writes a new immutable metadata key: a losing CAS can never overwrite the winning manifest.
  const snapshotId = crypto.randomUUID(), updatedAt = Date.now(), revision = pending.base_revision + 1;
  const manifest = { schemaVersion: 1, revision, updatedAt, deviceId: pending.device_id, clientVersion: pending.client_version, files };
  const bytes = Buffer.from(JSON.stringify(manifest)), manifestKey = `${prefix(auth.userId)}snapshots/${snapshotId}/manifest.json`;
  await storage.writeManifest(manifestKey, bytes);
  return tx(db, () => {
    pendingReady(db, auth, input.uploadId);
    const changed = db.prepare('UPDATE cloud_sync_preferences SET revision=?,updated_at=?,manifest_key=?,manifest_sha256=?,device_id=?,client_version=?,file_count=?,total_bytes=? WHERE user_id=? AND enabled=1 AND revision=? AND generation=?').run(revision, updatedAt, manifestKey, hash(bytes), pending.device_id, pending.client_version, files.length, files.reduce((sum, file) => sum + file.size, 0), auth.userId, pending.base_revision, pending.generation);
    if (changed.changes !== 1) throw conflict();
    db.prepare('DELETE FROM cloud_sync_pending WHERE id=? AND user_id=?').run(input.uploadId, auth.userId);
    audit(db, auth.userId, 'sync.commit', snapshotId, { revision, fileCount: files.length, totalBytes: files.reduce((sum, file) => sum + file.size, 0) });
    return syncState(db, auth.userId);
  });
}
// 按数据库指针验证清单，生成下载链接后复查开关代次和版本，避免返回已变化的快照。
export async function syncSnapshot(db, auth, storage) {
  storageReady(storage);
  const pref = tx(db, () => enabled(db, auth));
  if (!pref.manifest_key) return { revision: 0, updatedAt: null, deviceId: null, clientVersion: null, expiresAt: Date.now() + 300000, files: [] };
  if (!pref.manifest_key.startsWith(`${prefix(auth.userId)}snapshots/`) || !pref.manifest_key.endsWith('/manifest.json')) throw bad('云同步清单指针无效', 503);
  const bytes = await storage.readManifest(pref.manifest_key);
  if (!Buffer.isBuffer(bytes) || bytes.length > 1024 * 1024 || hash(bytes) !== pref.manifest_sha256) throw bad('云同步清单校验失败', 503);
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.schemaVersion !== 1 || manifest.revision !== pref.revision || manifest.deviceId !== pref.device_id || manifest.clientVersion !== pref.client_version || manifest.updatedAt !== pref.updated_at) throw bad('云同步清单版本无效', 503);
  const files = syncFiles(manifest.files), expiresAt = Date.now() + 300000;
  const downloads = await parallelMap(files, async (file) => ({ ...file, url: await storage.presignedDownload(assetKey(auth.userId, file), { filename: file.path.split('/').at(-1), expiresIn: 300 }), headers: {} }));
  tx(db, () => { const fresh = enabled(db, auth); if (fresh.revision !== pref.revision || fresh.generation !== pref.generation || fresh.manifest_key !== pref.manifest_key) throw conflict(); });
  return { revision: pref.revision, updatedAt: pref.updated_at, deviceId: pref.device_id, clientVersion: pref.client_version, expiresAt, files: downloads };
}
// 账号合并后从原账号的存储前缀读取只读归档，访问范围由合并关系确定。
export async function archivedSyncSnapshot(db, auth, accountId, storage) {
  storageReady(storage);
  authenticated(db, auth);
  const pref = db.prepare('SELECT p.* FROM cloud_sync_preferences p JOIN users u ON u.id=p.user_id WHERE u.sso_merged_into=? AND u.id=?').get(auth.userId, accountId);
  if (!pref?.manifest_key || !pref.manifest_key.startsWith(prefix(accountId) + 'snapshots/') || !pref.manifest_key.endsWith('/manifest.json'))
    throw bad('找不到该账号的同步归档', 404);
  const bytes = await storage.readManifest(pref.manifest_key);
  if (!Buffer.isBuffer(bytes) || bytes.length > 1024 * 1024 || hash(bytes) !== pref.manifest_sha256)
    throw bad('归档清单校验失败', 503);
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.schemaVersion !== 1 || manifest.revision !== pref.revision || manifest.updatedAt !== pref.updated_at)
    throw bad('归档版本无效', 503);
  const files = await parallelMap(syncFiles(manifest.files), async file => ({
    ...file, url: await storage.presignedDownload(assetKey(accountId, file), {
      filename: file.path.split('/').at(-1), expiresIn: 300,
    }),
  }));
  authenticated(db, auth);
  return { revision: pref.revision, files };
}

export function syncRoutes(app, { db, storage, archiveEnabled = false }) {
  if (archiveEnabled) {
    app.get('/v1/sync/archives', (req, res) => res.json({
      archives: db.prepare(`SELECT u.id,u.login_id AS label,p.revision,p.updated_at AS updatedAt,p.file_count AS fileCount
        FROM users u JOIN cloud_sync_preferences p ON u.id=p.user_id
        WHERE u.sso_merged_into=? AND p.manifest_key IS NOT NULL`).all(req.auth.userId),
    }));
    app.get('/v1/sync/archives/:id', limiter(10, 60000), async (req, res) =>
      res.json(await archivedSyncSnapshot(db, req.auth, req.params.id, storage)));
  }
  app.get('/v1/sync/state', (req, res) => res.json(syncState(db, req.auth.userId)));
  app.patch('/v1/sync/state', (req, res) => res.json(setSyncState(db, req.auth, req.body)));
  app.get('/v1/sync/snapshot', limiter(60, 60000), async (req, res) => res.json(await syncSnapshot(db, req.auth, storage)));
  app.post('/v1/sync/prepare', limiter(20, 60000), async (req, res) => res.json(await prepareSync(db, req.auth, req.body, storage)));
  app.post('/v1/sync/commit', limiter(30, 60000), async (req, res) => res.json(await commitSync(db, req.auth, req.body, storage)));
  app.post('/v1/sync/cancel', (req,res)=>res.json(cancelSync(db,req.auth,req.body)));
}

export function cancelSync(db,auth,input,workspace=false) {
  authenticated(db,auth);
  if(!ownKeys(input,['uploadId'])||typeof input.uploadId!=='string'||!/^[a-f0-9-]{36}$/.test(input.uploadId))throw bad('同步上传标识无效');
  const table=workspace?'workspace_sync_pending':'cloud_sync_pending';
  // Session and account are both required; membership may already have been revoked.
  db.prepare(`DELETE FROM ${table} WHERE id=? AND user_id=? AND session_hash=?`).run(input.uploadId,auth.userId,auth.sessionHash);
  return {cancelled:true};
}

function workspaceSyncState(row) {
  return { enabled: true, decidedAt: row.created_at, revision: row.sync_revision, updatedAt: row.sync_updated_at,
    deviceId: row.sync_device_id, clientVersion: row.sync_client_version,
    fileCount: row.sync_file_count, totalBytes: row.sync_total_bytes };
}
function activeWorkspace(db, auth, now = Date.now()) {
  const member = workspaceSyncAccess(db, auth, now);
  return member;
}
function pendingWorkspaceReady(db, auth, uploadId, now = Date.now()) {
  const workspace = activeWorkspace(db, auth, now);
  const pending = db.prepare('SELECT * FROM workspace_sync_pending WHERE id=? AND workspace_id=? AND user_id=?')
    .get(uploadId, workspace.id, auth.userId);
  if (!pending) throw bad('工作空间同步上传不存在或已取消', 404, 'workspace_sync_upload_missing');
  if (pending.session_hash !== auth.sessionHash) throw bad('请从发起上传的登录会话完成空间同步', 403, 'workspace_sync_session_mismatch');
  if (pending.expires_at <= now || pending.generation !== workspace.sync_generation || pending.base_revision !== workspace.sync_revision) throw conflict();
  return { pending, workspace };
}
export function workspaceSyncStateFor(db, auth) { return workspaceSyncState(activeWorkspace(db, auth)); }
export async function prepareWorkspaceSync(db, auth, input, storage, now = Date.now()) {
  storageReady(storage);
  if (!ownKeys(input, ['baseRevision','deviceId','clientVersion','files']) || !Number.isSafeInteger(input.baseRevision) || input.baseRevision < 0 || input.baseRevision >= Number.MAX_SAFE_INTEGER) throw bad('空间同步基础版本无效');
  const files = syncFiles(input.files), deviceId = deviceValue(input.deviceId), clientVersion = versionValue(input.clientVersion);
  const uploadId = crypto.randomUUID(), expiresAt = now + 900000;
  tx(db, () => {
    const workspace = activeWorkspace(db, auth, now);
    if (workspace.sync_revision !== input.baseRevision) throw conflict();
    db.prepare('DELETE FROM workspace_sync_pending WHERE expires_at<=?').run(now);
    db.prepare('DELETE FROM workspace_sync_pending WHERE workspace_id=? AND user_id=? AND session_hash=? AND device_id=?').run(workspace.id,auth.userId,auth.sessionHash,deviceId);
    if (db.prepare('SELECT COUNT(*) AS n FROM workspace_sync_pending WHERE workspace_id=? AND user_id=?').get(workspace.id, auth.userId).n >= 5) throw bad('待完成的空间同步过多，请稍后重试', 429, 'workspace_sync_pending_limit');
    db.prepare(`INSERT INTO workspace_sync_pending(id,workspace_id,user_id,session_hash,base_revision,generation,device_id,client_version,files,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(uploadId, workspace.id, auth.userId, auth.sessionHash, workspace.sync_revision, workspace.sync_generation, deviceId, clientVersion, JSON.stringify(files), now, expiresAt);
  });
  try {
    const workspace = tx(db, () => pendingWorkspaceReady(db, auth, uploadId, now).workspace);
    const candidates = await parallelMap(files, async file => {
      const key = workspaceAssetKey(workspace.id, file);
      try {
        const head = await storage.head(key);
        if (head.size === file.size && head.sha256 === file.sha256 && head.checksumSHA256 === Buffer.from(file.sha256, 'hex').toString('base64')) return null;
      } catch { /* Missing immutable objects are uploaded directly by the client. */ }
      return { path: file.path, ...await storage.presignedUpload(key, { ...file, expiresIn: 900 }) };
    });
    tx(db, () => pendingWorkspaceReady(db, auth, uploadId));
    return { uploadId, baseRevision: input.baseRevision, expiresAt, uploads: candidates.filter(Boolean) };
  } catch (error) {
    db.prepare('DELETE FROM workspace_sync_pending WHERE id=? AND user_id=?').run(uploadId, auth.userId);
    throw error;
  }
}
// 先确认共享对象齐备，再写入独立快照清单。更新空间指针前复核成员同步权限和基准版本。
export async function commitWorkspaceSync(db, auth, input, storage, now = Date.now()) {
  storageReady(storage);
  if (!ownKeys(input, ['uploadId']) || typeof input.uploadId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.uploadId)) throw bad('空间同步上传标识无效');
  const { pending, workspace } = tx(db, () => pendingWorkspaceReady(db, auth, input.uploadId, now));
  const files = syncFiles(JSON.parse(pending.files));
  await parallelMap(files, async file => {
    let head;
    try { head = await storage.head(workspaceAssetKey(workspace.id, file)); }
    catch { throw bad('空间同步文件尚未上传完整，请重试', 409, 'workspace_sync_upload_incomplete'); }
    if (head.size !== file.size || head.sha256 !== file.sha256 || head.checksumSHA256 !== Buffer.from(file.sha256, 'hex').toString('base64')) throw bad('空间同步文件校验失败，请重新上传', 409, 'workspace_sync_checksum_mismatch');
  });
  tx(db, () => pendingWorkspaceReady(db, auth, input.uploadId, now));
  const snapshotId = crypto.randomUUID(), updatedAt = now, revision = pending.base_revision + 1;
  const manifest = { schemaVersion: 1, revision, updatedAt, deviceId: pending.device_id, clientVersion: pending.client_version, files };
  const bytes = Buffer.from(JSON.stringify(manifest)), manifestKey = `${workspacePrefix(workspace.id)}snapshots/${snapshotId}/manifest.json`;
  await storage.writeManifest(manifestKey, bytes);
  return tx(db, () => {
    const current = pendingWorkspaceReady(db, auth, input.uploadId, now);
    if (current.workspace.id !== workspace.id) throw conflict();
    const changed = db.prepare(`UPDATE workspaces SET sync_revision=?,sync_updated_at=?,sync_manifest_key=?,sync_manifest_sha256=?,
      sync_device_id=?,sync_client_version=?,sync_file_count=?,sync_total_bytes=?
      WHERE id=? AND sync_revision=? AND sync_generation=?`)
      .run(revision, updatedAt, manifestKey, hash(bytes), pending.device_id, pending.client_version, files.length,
        files.reduce((sum, file) => sum + file.size, 0), workspace.id, pending.base_revision, workspace.sync_generation);
    if (changed.changes !== 1) throw conflict();
    db.prepare('DELETE FROM workspace_sync_pending WHERE id=?').run(input.uploadId);
    audit(db, auth.userId, 'workspace.sync.commit', snapshotId, { workspaceId: workspace.id, revision, fileCount: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0) }, null, now);
    return workspaceSyncState(db.prepare('SELECT * FROM workspaces WHERE id=?').get(workspace.id));
  });
}
export async function workspaceSyncSnapshot(db, auth, storage, now = Date.now()) {
  storageReady(storage);
  const workspace = tx(db, () => activeWorkspace(db, auth, now));
  if (!workspace.sync_manifest_key) return { revision: 0, updatedAt: null, deviceId: null, clientVersion: null, expiresAt: now + 300000, files: [] };
  if (!workspace.sync_manifest_key.startsWith(`${workspacePrefix(workspace.id)}snapshots/`) || !workspace.sync_manifest_key.endsWith('/manifest.json')) throw bad('工作空间同步清单指针无效', 503);
  const bytes = await storage.readManifest(workspace.sync_manifest_key);
  if (!Buffer.isBuffer(bytes) || bytes.length > 1024 * 1024 || hash(bytes) !== workspace.sync_manifest_sha256) throw bad('工作空间同步清单校验失败', 503);
  const manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.schemaVersion !== 1 || manifest.revision !== workspace.sync_revision || manifest.updatedAt !== workspace.sync_updated_at || manifest.deviceId !== workspace.sync_device_id || manifest.clientVersion !== workspace.sync_client_version) throw bad('工作空间同步清单版本无效', 503);
  const files = syncFiles(manifest.files), expiresAt = now + 300000;
  const downloads = await parallelMap(files, async file => ({ ...file,
    url: await storage.presignedDownload(workspaceAssetKey(workspace.id, file), { filename: file.path.split('/').at(-1), expiresIn: 300 }), headers: {} }));
  tx(db, () => {
    const fresh = activeWorkspace(db, auth, now);
    if (fresh.id !== workspace.id || fresh.sync_revision !== workspace.sync_revision || fresh.sync_generation !== workspace.sync_generation || fresh.sync_manifest_key !== workspace.sync_manifest_key) throw conflict();
  });
  return { revision: workspace.sync_revision, updatedAt: workspace.sync_updated_at, deviceId: workspace.sync_device_id,
    clientVersion: workspace.sync_client_version, expiresAt, files: downloads };
}
export function workspaceSyncRoutes(app, { db, storage }) {
  app.get('/v1/workspace/sync/state', (req, res) => res.json(workspaceSyncStateFor(db, req.auth)));
  app.get('/v1/workspace/sync/snapshot', limiter(60, 60000), async (req, res) => res.json(await workspaceSyncSnapshot(db, req.auth, storage)));
  app.post('/v1/workspace/sync/prepare', limiter(20, 60000), async (req, res) => res.json(await prepareWorkspaceSync(db, req.auth, req.body, storage)));
  app.post('/v1/workspace/sync/commit', limiter(30, 60000), async (req, res) => res.json(await commitWorkspaceSync(db, req.auth, req.body, storage)));
  app.post('/v1/workspace/sync/cancel', (req,res)=>res.json(cancelSync(db,req.auth,req.body,true)));
}
