import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { sha256, encrypt, decrypt } from './crypto.mjs';
import { accountState } from './entitlements.mjs';
import { authorizeDesktop, authorizeReplayDevice, releaseReplayDevice, settleDesktop } from './desktop-usage.mjs';
import { signClientPayload } from './client-content.mjs';
const safeVersion = (version) => typeof version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(version);
// 对不可覆盖的版本，仅允许相同源包重试并复用发布结果。写入时先替换密文，再替换签名清单。
export function publishUi(cfg, filename) {
  const packed = fs.readFileSync(filename);
  const decoded = zlib.gunzipSync(packed, { maxOutputLength: 1024 * 1024 * 1024 });
  const bundle = JSON.parse(decoded.toString('utf8'));
  if (!safeVersion(bundle.version) || !Array.isArray(bundle.files) || bundle.files.length < 1 || bundle.files.length > 100000) throw new Error('Invalid UI bundle');
  const names = new Set();
  for (const file of bundle.files) {
    if (typeof file.path !== 'string' || file.path.startsWith('/') || file.path.includes('\\') || file.path.split('/').includes('..') || file.path.endsWith('.map') || names.has(file.path)) throw new Error(`Invalid/duplicate UI path: ${file.path}`);
    if (typeof file.data !== 'string') throw new Error('Missing UI file data');
    names.add(file.path);
  }
  if (!names.has('index.html')) throw new Error('UI bundle has no index.html');
  const dir = path.join(cfg.dataDir, 'ui', bundle.version);
  const versionParts = bundle.version.split('.').map(Number);
  const immutable = versionParts[0] > 2 || (versionParts[0] === 2 && versionParts[1] >= 5);
  const sourceSha256 = sha256(packed);
  if (immutable && fs.existsSync(path.join(dir, 'meta.json'))) {
    const previous = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    if (previous.sourceSha256 === sourceSha256) return { version: bundle.version, size: previous.payload.size, sha256: previous.payload.sha256, files: previous.fileCount || bundle.files.length, unchanged: true };
    throw new Error('此 LTS 界面版本已发布且不可覆盖，请增加版本号后重新发布');
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(packed), cipher.final()]);
  const payload = { version: bundle.version, sha256: sha256(encrypted), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), size: encrypted.length };
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(payload)), fs.readFileSync(cfg.privatePath)).toString('base64');
  const metadata = { payload, signature, encryptedKey: encrypt(cfg.key, key.toString('base64')), sourceSha256, fileCount: bundle.files.length };
  const nonce = crypto.randomBytes(8).toString('hex');
  fs.writeFileSync(path.join(dir, `bundle-${nonce}.tmp`), encrypted, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, `meta-${nonce}.tmp`), JSON.stringify(metadata), { mode: 0o600 });
  fs.renameSync(path.join(dir, `bundle-${nonce}.tmp`), path.join(dir, 'bundle.enc'));
  fs.renameSync(path.join(dir, `meta-${nonce}.tmp`), path.join(dir, 'meta.json'));
  return { version: bundle.version, size: encrypted.length, sha256: payload.sha256, files: bundle.files.length };
}
function bundleMeta(cfg, req) {
  const version = req.query.version || req.body?.version;
  if (!safeVersion(version)) throw Object.assign(new Error('客户端版本无效'), { status: 400 });
  const dir = path.join(cfg.dataDir, 'ui', version);
  if (!fs.existsSync(path.join(dir, 'meta.json'))) throw Object.assign(new Error('该客户端界面尚未发布，请联系管理员'), { status: 503 });
  const metadata = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  return { metadata, dir };
}
function sendManifest(cfg, req, res) {
  const { metadata } = bundleMeta(cfg, req);
  // Deliberately select the public envelope; never spread metadata, which contains the encrypted server-side key.
  res.set('Cache-Control', 'no-store').json({ payload: metadata.payload, signature: metadata.signature });
}
function sendCiphertext(cfg, req, res) {
  const { dir } = bundleMeta(cfg, req);
  res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'application/octet-stream' }).sendFile(path.join(dir, 'bundle.enc'));
}
export function publicUiRoutes(app, { cfg }) {
  // Safe pre-login prefetch: this namespace has no key route and never returns decrypted assets.
  app.get('/v1/client/ui/manifest', (req, res) => sendManifest(cfg, req, res));
  app.get('/v1/client/ui/bundle', (req, res) => sendCiphertext(cfg, req, res));
}
export function uiRoutes(app, { db, cfg }) {
  app.post('/v1/desktop/startup', (req, res) => {
    const { metadata } = bundleMeta(cfg, req);
    const { role = 'main', replayKey } = req.body;
    if (!['main', 'replay'].includes(role) || (role === 'replay' && replayKey === undefined))
      throw Object.assign(new Error('客户端类型无效'), { status: 400 });
    if (replayKey !== undefined) {
      try {
        if (typeof replayKey !== 'string' || !/^[\w-]{59}$/.test(replayKey) ||
            crypto.createPublicKey({ key: Buffer.from(replayKey, 'base64url'), format: 'der', type: 'spki' }).asymmetricKeyType !== 'x25519') throw new Error();
      } catch { throw Object.assign(new Error('配对公钥无效'), { status: 400 }); }
    }
    const state = role === 'replay'
      ? authorizeReplayDevice(db, req.auth.userId, req.auth.sessionHash, req.body)
      : authorizeDesktop(db, req.auth.userId, req.auth.sessionHash, req.body);
    const key = state.desktopGrant && (state.usage.allowed || state.capabilities.canvas)
      ? decrypt(cfg.key, metadata.encryptedKey) : undefined;
    const replayTicket = key && state.usage.allowed && replayKey ? signClientPayload(cfg, {
      type: 'fluent-lan-v1', role, device: req.body.deviceId, user: req.auth.userId, key: replayKey,
      expires: Math.min(Date.now() + 86400000, state.user.tierExpiresAt || Infinity),
    }) : undefined;
    res.set('Cache-Control', 'no-store').json({ ...state, key, replayTicket });
  });
  app.post('/v1/desktop/settle', (req, res) => {
    res.json(req.body.role === 'replay' ? releaseReplayDevice(db, req.auth.userId, req.body)
      : settleDesktop(db, req.auth.userId, req.auth.sessionHash, req.body));
  });
  function authorize(req) {
    const expected = req.get('X-Fluent-Lease') || req.body?.leaseId;
    const state = accountState(db, req.auth.userId, req.auth.sessionHash);
    if (!expected || state.usage.leaseId !== expected || !state.usage.allowed || state.usage.leaseExpiresAt <= Date.now())
      throw Object.assign(new Error('需要有效的在线授权会话'), { status: 403, code: 'lease_required' });
  }
  // Editing uses the same signed assets, but never opens a broadcast lease.
  // The local editor transport is separately limited to simulated match data.
  app.post('/v1/client/ui/editor-key', (req, res) => {
    const state = accountState(db, req.auth.userId, req.auth.sessionHash);
    if (!state.capabilities?.canvas)
      throw Object.assign(new Error('画布编辑需要专业版、开发者版或旗舰版'), { status: 403, code: 'canvas_plan_required' });
    const { metadata } = bundleMeta(cfg, req);
    res.set('Cache-Control', 'no-store').json({ key: decrypt(cfg.key, metadata.encryptedKey) });
  });
  app.get('/v1/ui/manifest', (req, res) => {
    authorize(req); sendManifest(cfg, req, res);
  });
  app.post('/v1/ui/key', (req, res) => {
    authorize(req); const { metadata } = bundleMeta(cfg, req);
    res.set('Cache-Control', 'no-store').json({ key: decrypt(cfg.key, metadata.encryptedKey) });
  });
  app.get('/v1/ui/bundle', (req, res) => {
    authorize(req); sendCiphertext(cfg, req, res);
  });
}
