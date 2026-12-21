import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { marked } from 'marked';
import { tx, audit } from './db.mjs';
import { TIERS, TIER_LABELS, settleUser, stateInTransaction } from './entitlements.mjs';
import { releaseObjectKey, releaseStorage } from './release-storage.mjs';

export const CLIENT_TARGET = Object.freeze({ channel: 'lts', platform: 'win32', arch: 'x64' });
const MAX_RELEASE_SIZE = 1024 * 1024 * 1024;
const ZIP_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const INSTALLER_MAGIC = Buffer.alloc(32);
INSTALLER_MAGIC.write('FLUENT_STUDIO_SETUP_V1', 'ascii');
const PACKAGE_TYPES = Object.freeze({
  zip: { extension: 'zip', contentType: 'application/zip' },
  installer: { extension: 'exe', contentType: 'application/vnd.microsoft.portable-executable' },
});
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const string = (value, limit, label) => {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw bad(`${label}无效`);
  return value;
};
function versionValue(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(value)) throw bad('版本需要正式语义版本号，例如 2.5.0');
  return value;
}
function channelValue(channel = CLIENT_TARGET.channel) {
  if (channel !== 'lts' && channel !== 'replay') throw bad('仅支持 LTS 和 Replay 发布通道');
  return channel;
}
function targetValue(input = {}) {
  const channel = channelValue(input.channel);
  const platform = input.platform ?? CLIENT_TARGET.platform, arch = input.arch ?? CLIENT_TARGET.arch;
  if (platform !== CLIENT_TARGET.platform || arch !== CLIENT_TARGET.arch) throw bad('发布通道仅支持 Windows x64');
  return { channel, platform, arch };
}
export function initClientContent(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_releases (
      id TEXT PRIMARY KEY,version TEXT NOT NULL,channel TEXT NOT NULL,platform TEXT NOT NULL,arch TEXT NOT NULL,
      sha256 TEXT NOT NULL,size INTEGER NOT NULL,object_key TEXT NOT NULL UNIQUE,
      payload TEXT NOT NULL,signature TEXT NOT NULL,published_at INTEGER NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,
      UNIQUE(version,channel,platform,arch)
    );
    CREATE TABLE IF NOT EXISTS release_channels (
      channel TEXT NOT NULL,platform TEXT NOT NULL,arch TEXT NOT NULL,release_id TEXT NOT NULL REFERENCES app_releases(id),
      updated_at INTEGER NOT NULL,PRIMARY KEY(channel,platform,arch)
    );
    CREATE TABLE IF NOT EXISTS client_announcements (
      id TEXT PRIMARY KEY,revision INTEGER NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,starts_at INTEGER,ends_at INTEGER,published_at INTEGER NOT NULL,
      css TEXT NOT NULL DEFAULT '',audience TEXT NOT NULL DEFAULT 'all',target_user_id TEXT,
      target_tiers TEXT NOT NULL DEFAULT '[]',reward_tier TEXT,reward_days INTEGER,
      claim_label TEXT NOT NULL DEFAULT '领取身份',format TEXT NOT NULL DEFAULT 'html'
    );
    CREATE TABLE IF NOT EXISTS client_announcement_receipts (
      announcement_id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),
      read_at INTEGER,claimed_at INTEGER,claim_tier TEXT,claim_expires_at INTEGER,
      PRIMARY KEY(announcement_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS client_announcement_receipts_user ON client_announcement_receipts(user_id,read_at,claimed_at);
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(client_announcements)').all().map(row => row.name));
  const migrations = [
    ['css', "TEXT NOT NULL DEFAULT ''"], ['audience', "TEXT NOT NULL DEFAULT 'all'"], ['target_user_id', 'TEXT'],
    ['target_tiers', "TEXT NOT NULL DEFAULT '[]'"], ['reward_tier', 'TEXT'], ['reward_days', 'INTEGER'],
    ['claim_label', "TEXT NOT NULL DEFAULT '领取身份'"],
    ['format', "TEXT NOT NULL DEFAULT 'html'"],
  ];
  for (const [name, definition] of migrations) if (!columns.has(name)) db.exec(`ALTER TABLE client_announcements ADD COLUMN ${name} ${definition}`);
}
export function signClientPayload(cfg, payload) {
  return { payload, signature: crypto.sign(null, Buffer.from(JSON.stringify(payload)), fs.readFileSync(cfg.privatePath)).toString('base64') };
}
function publicRelease(row) { return row ? { payload: JSON.parse(row.payload), signature: row.signature } : null; }
function activeReleaseRow(db, { channel, platform, arch }) {
  return db.prepare('SELECT app_releases.* FROM release_channels JOIN app_releases ON app_releases.id=release_channels.release_id WHERE release_channels.channel=? AND release_channels.platform=? AND release_channels.arch=? AND app_releases.enabled=1').get(channel, platform, arch);
}
function enabledReleaseRow(db, version, { channel, platform, arch }) {
  return db.prepare('SELECT * FROM app_releases WHERE version=? AND channel=? AND platform=? AND arch=? AND enabled=1').get(version, channel, platform, arch);
}
export function latestRelease(db, input = {}) {
  return publicRelease(activeReleaseRow(db, targetValue(input)));
}
export function releaseList(db, channel) {
  return db.prepare('SELECT app_releases.*,CASE WHEN release_channels.release_id IS NULL THEN 0 ELSE 1 END AS active FROM app_releases LEFT JOIN release_channels ON app_releases.id=release_channels.release_id WHERE app_releases.channel=? ORDER BY published_at DESC').all(channelValue(channel)).map((row) => ({ id: row.id, ...JSON.parse(row.payload), enabled: !!row.enabled, active: !!row.active }));
}
// 按通道、平台和架构切换当前版本指针，历史版本记录保持可供回滚。
export function setActiveRelease(db, id, actor, now = Date.now()) {
  return tx(db, () => {
    const release = db.prepare('SELECT * FROM app_releases WHERE id=? AND enabled=1').get(String(id || ''));
    if (!release) throw bad('发布记录不存在或已停用', 404);
    db.prepare('INSERT INTO release_channels(channel,platform,arch,release_id,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(channel,platform,arch) DO UPDATE SET release_id=excluded.release_id,updated_at=excluded.updated_at').run(release.channel, release.platform, release.arch, release.id, now);
    audit(db, actor, 'release.activate', release.id, { version: release.version }, null, now);
    return publicRelease(release);
  });
}
// 停用时同步清掉该版本的通道指针，重新启用后仍需显式设为当前版本。
export function setReleaseEnabled(db, id, enabled, actor, now = Date.now()) {
  if (typeof enabled !== 'boolean') throw bad('启用状态无效');
  return tx(db, () => {
    const row = db.prepare('SELECT * FROM app_releases WHERE id=?').get(id);
    if (!row) throw bad('发布记录不存在', 404);
    db.prepare('UPDATE app_releases SET enabled=? WHERE id=?').run(enabled ? 1 : 0, id);
    if (!enabled) db.prepare('DELETE FROM release_channels WHERE release_id=?').run(id);
    audit(db, actor, enabled ? 'release.enable' : 'release.disable', id, { version: row.version }, null, now);
    return { ok: true };
  });
}
export function updateReleaseNotes(db, cfg, id, input, actor, now = Date.now()) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['notes', 'expectedNotes'].includes(key)) ||
      typeof input.expectedNotes !== 'string') throw bad('更新说明字段无效');
  const notes = string(input.notes, 12000, '更新说明');
  return tx(db, () => {
    const row = db.prepare('SELECT * FROM app_releases WHERE id=?').get(String(id || ''));
    if (!row) throw bad('发布记录不存在', 404);
    const previous = JSON.parse(row.payload);
    if (input.expectedNotes !== previous.notes) throw bad('更新说明已被其他管理会话修改，请刷新后重试', 409);
    const payload = { ...previous, notes };
    const signature = signClientPayload(cfg, payload).signature;
    db.prepare('UPDATE app_releases SET payload=?,signature=? WHERE id=?').run(JSON.stringify(payload), signature, row.id);
    audit(db, actor, 'release.notes.update', row.id, { version: row.version, notesLength: notes.length }, null, now);
    return { id: row.id, version: row.version, notes, signature };
  });
}
// 兼容独立 ZIP 和内嵌 ZIP 的安装程序。流式计算整包摘要时同时校验安装程序中的 ZIP。
async function inspectReleasePackage(filename) {
  const info = fs.statSync(filename);
  if (!info.isFile() || info.size < 22 || info.size > MAX_RELEASE_SIZE) throw bad('发布包必须为不超过 1 GiB 的安装程序或兼容 ZIP');
  const handle = fs.openSync(filename, 'r'), header = Buffer.alloc(4);
  let packageFormat, inner;
  try {
    fs.readSync(handle, header, 0, 4, 0);
    if (header.equals(ZIP_HEADER)) packageFormat = 'zip';
    else if (header[0] === 0x4d && header[1] === 0x5a) {
      if (info.size < 104) throw bad('安装程序缺少有效的 Fluent Studio 数据尾部');
      const footer = Buffer.alloc(80);
      fs.readSync(handle, footer, 0, 80, info.size - 80);
      if (!footer.subarray(0, 32).equals(INSTALLER_MAGIC)) throw bad('安装程序缺少有效的 Fluent Studio 数据尾部');
      const offset = footer.readBigUInt64LE(32), size = footer.readBigUInt64LE(40);
      if (offset === 0n || size < 22n || size > BigInt(MAX_RELEASE_SIZE) || offset + size !== BigInt(info.size - 80)) throw bad('安装程序内部数据范围无效');
      const zipHeader = Buffer.alloc(4);
      fs.readSync(handle, zipHeader, 0, 4, Number(offset));
      if (!zipHeader.equals(ZIP_HEADER)) throw bad('安装程序内部不是有效的非空 ZIP');
      inner = { offset: Number(offset), size: Number(size), sha256: footer.subarray(48, 80).toString('hex'), hash: crypto.createHash('sha256') };
      packageFormat = 'installer';
    } else throw bad('发布包不是有效的 Fluent Studio 安装程序或非空 ZIP');
  } finally { fs.closeSync(handle); }
  const hash = crypto.createHash('sha256'); let position = 0;
  for await (const chunk of fs.createReadStream(filename)) {
    hash.update(chunk);
    if (inner) {
      const start = Math.max(inner.offset - position, 0), end = Math.min(inner.offset + inner.size - position, chunk.length);
      if (end > start) inner.hash.update(chunk.subarray(start, end));
    }
    position += chunk.length;
    if (position > info.size) throw bad('发布包在校验过程中发生变化');
  }
  if (position !== info.size) throw bad('发布包在校验过程中发生变化');
  if (inner && inner.hash.digest('hex') !== inner.sha256) throw bad('安装程序内部 ZIP 的 SHA-256 校验失败');
  return { packageFormat, ...PACKAGE_TYPES[packageFormat], size: info.size, sha256: hash.digest('hex') };
}
function releaseFilename(row, packageFormat, extension, from) {
  const label = row.channel === 'replay' ? '-Replay' : '';
  if (from) return `FluentStudio-${from}-to-${row.version}${label}-win-x64.zip`;
  return `FluentStudio-${row.version}${label || '-LTS'}-win-x64${packageFormat === 'installer' ? '-Setup' : ''}.${extension}`;
}
const newer = (target, from) => {
  const a = target.split('.').map(Number), b = from.split('.').map(Number);
  const index = a.findIndex((part, i) => part !== b[i]);
  return index >= 0 && a[index] > b[index];
};

// 先校验同版本签名界面，再逐个上传并回读完整包与差量包，最后事务性登记版本及通道指针。
export async function publishRelease({ db, cfg, filename, version, channel, notes = '', updatePolicy = 'optional', deltas = [], activate = true, actor = 'server-cli', storage = releaseStorage(), now = Date.now() }) {
  initClientContent(db); versionValue(version);
  const target = targetValue({ channel });
  notes = string(notes, 12000, '更新说明');
  if (!['optional', 'silent', 'required'].includes(updatePolicy) || !Array.isArray(deltas) || deltas.length > 12)
    throw bad('更新策略或差量版本数量无效');
  if (db.prepare('SELECT id FROM app_releases WHERE version=? AND channel=? AND platform=? AND arch=?').get(version, target.channel, target.platform, target.arch)) throw bad('此版本已经发布，版本记录不可覆盖，请使用新版本号', 409);
  if (!storage.configured) throw bad('服务器尚未配置发布包存储', 503);
  const origin = new URL(cfg.apiOrigin);
  if (origin.protocol !== 'https:' && !cfg.testOnlyAllowHttp) throw bad('发布地址必须使用 HTTPS');
  const namespaced = target.channel === 'replay' ? version + '-replay' : version;
  const uiVersion = fs.existsSync(path.join(cfg.dataDir, 'ui', namespaced, 'meta.json')) ? namespaced : version;
  const uiMetadataPath = path.join(cfg.dataDir, 'ui', uiVersion, 'meta.json');
  if (!fs.existsSync(uiMetadataPath)) throw bad('请先发布此版本的签名云端界面，再发布安装包');
  const ui = JSON.parse(fs.readFileSync(uiMetadataPath, 'utf8'));
  if (ui.payload?.version !== uiVersion || !crypto.verify(null, Buffer.from(JSON.stringify(ui.payload)), fs.readFileSync(cfg.publicPath), Buffer.from(ui.signature || '', 'base64'))) throw bad('同版本云端界面签名校验失败');
  const uiFile = path.join(cfg.dataDir, 'ui', uiVersion, 'bundle.enc');
  if (!fs.existsSync(uiFile)) throw bad('同版本云端界面加密包缺失');
  const uiCipher = fs.readFileSync(uiFile);
  if (uiCipher.length !== ui.payload.size || crypto.createHash('sha256').update(uiCipher).digest('hex') !== ui.payload.sha256) throw bad('同版本云端界面加密包校验失败');
  const { packageFormat, extension, contentType, size, sha256 } = await inspectReleasePackage(filename);
  const artifacts = [];
  for (const item of deltas) {
    const from = versionValue(item.from);
    if (!newer(version, from) || artifacts.some(delta => delta.from === from))
      throw bad('差量基线版本无效或重复');
    const delta = await inspectReleasePackage(item.filename);
    if (delta.packageFormat !== 'zip' || delta.size < 100 || delta.size >= size)
      throw bad('差量包必须是小于完整包的 ZIP');
    artifacts.push({ from, size: delta.size, sha256: delta.sha256, filename: item.filename });
  }
  const objectKey = releaseObjectKey(target, version, sha256, extension);
  await storage.putFile({ key: objectKey, filename, size, sha256, contentType });
  await storage.verify(objectKey, { size, sha256 });
  for (const artifact of artifacts) {
    const key = releaseObjectKey(target, version, artifact.sha256, 'zip', artifact.from);
    await storage.putFile({ key, ...artifact, contentType: PACKAGE_TYPES.zip.contentType });
    await storage.verify(key, artifact);
  }
  const url = new URL('/v1/client/releases/download?version=' + encodeURIComponent(version), origin);
  if (target.channel !== CLIENT_TARGET.channel) url.searchParams.set('channel', target.channel);
  const payload = { version, ...target, url: url.toString(), sha256, size, publishedAt: now, notes, packageFormat, ...(updatePolicy !== 'optional' && { updatePolicy }), ...(artifacts.length && { deltas: artifacts.map(({ from, size, sha256 }) => ({ from, size, sha256 })) }) };
  const envelope = signClientPayload(cfg, payload), id = crypto.randomUUID();
  tx(db, () => {
    db.prepare('INSERT INTO app_releases(id,version,channel,platform,arch,sha256,size,object_key,payload,signature,published_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id, version, target.channel, target.platform, target.arch, sha256, size, objectKey, JSON.stringify(payload), envelope.signature, now);
    if (activate) db.prepare('INSERT INTO release_channels(channel,platform,arch,release_id,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(channel,platform,arch) DO UPDATE SET release_id=excluded.release_id,updated_at=excluded.updated_at').run(target.channel, target.platform, target.arch, id, now);
    audit(db, actor, 'release.publish', id, { version, sha256, size, packageFormat, updatePolicy, deltaBases: artifacts.map(item => item.from), active: activate }, null, now);
  });
  return { id, ...envelope, active: activate };
}
const ANNOUNCEMENT_TAGS = new Set(['a','b','strong','i','em','u','s','del','p','br','hr','ul','ol','li','h1','h2','h3','h4','h5','h6','blockquote','code','pre','span','table','thead','tbody','tr','th','td']);
const DROP_CONTENT_TAGS = new Set(['script','style','iframe','object','embed','svg','math','template','noscript']);
const VOID_TAGS = new Set(['br','hr']);
const CSS_PROPERTIES = new Set(['color','background','background-color','font','font-size','font-family','font-weight','font-style','line-height','letter-spacing','text-align','text-decoration','text-transform','white-space','word-break','overflow-wrap','display','flex','flex-direction','flex-wrap','align-items','justify-content','gap','row-gap','column-gap','width','max-width','min-width','height','max-height','margin','margin-top','margin-right','margin-bottom','margin-left','padding','padding-top','padding-right','padding-bottom','padding-left','border','border-color','border-style','border-width','border-radius','box-shadow','opacity','list-style','list-style-type']);
const escapeAttribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// 公告只允许少量结构标签和无执行能力的属性；未知标签被移除，危险标签连内容一起丢弃。
export function sanitizeAnnouncementHtml(input, maxLength = 20000) {
  const source = String(input || '');
  if (source.length > maxLength) throw bad('公告正文过长');
  const tokens = source.match(/<!--[\s\S]*?-->|<[^>]*>|[^<]+|</g) || [];
  const output = []; const skipped = [];
  for (const token of tokens) {
    if (token.startsWith('<!--') || /^<!|^<\?/.test(token)) continue;
    const match = /^<\s*(\/?)\s*([a-z][a-z0-9-]*)\b([^>]*)>$/i.exec(token);
    if (!match) { if (!skipped.length) output.push(token === '<' ? '&lt;' : token); continue; }
    const closing = !!match[1], tag = match[2].toLowerCase();
    if (DROP_CONTENT_TAGS.has(tag)) {
      if (closing) { const index = skipped.lastIndexOf(tag); if (index >= 0) skipped.splice(index); }
      else if (!VOID_TAGS.has(tag)) skipped.push(tag);
      continue;
    }
    if (skipped.length || !ANNOUNCEMENT_TAGS.has(tag)) continue;
    if (closing) { if (!VOID_TAGS.has(tag)) output.push(`</${tag}>`); continue; }
    const attrs = [];
    const rawAttrs = match[3];
    const attrPattern = /\s+([a-z][a-z0-9-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gi;
    for (const attr of rawAttrs.matchAll(attrPattern)) {
      const name = attr[1].toLowerCase(), value = String(attr[2] ?? attr[3] ?? attr[4] ?? '').trim();
      if (name === 'class' && /^[A-Za-z0-9 _-]{1,200}$/.test(value)) attrs.push(`class="${escapeAttribute(value)}"`);
      if (name === 'title' && value.length <= 240 && !/[\u0000-\u001f]/.test(value)) attrs.push(`title="${escapeAttribute(value)}"`);
      if (tag === 'a' && name === 'href' && value.length <= 1000 && /^(?:https:\/\/|mailto:|#)/i.test(value) && !/[\u0000-\u0020"'<>]/.test(value)) attrs.push(`href="${escapeAttribute(value)}"`);
    }
    output.push(`<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}${VOID_TAGS.has(tag) ? ' /' : ''}>`);
  }
  return output.join('').slice(0, maxLength);
}

// 客户端统一收到安全 HTML，旧版客户端也能显示 Markdown；后台保留可再次编辑的原文。
export function renderAnnouncementBody(body, format = 'html') {
  const source = string(body, 20000, '公告正文');
  if (!['text', 'html', 'markdown'].includes(format)) throw bad('公告正文格式无效');
  if (format === 'text') return escapeAttribute(source).replace(/\r\n?|\n/g, '<br />');
  if (format === 'markdown') return sanitizeAnnouncementHtml(marked.parse(source, { async: false, gfm: true, breaks: true }), 100000);
  // 旧公告有不少直接填写的纯文本，保留它们的换行。
  if (!/<\/?[a-z][^>]*>/i.test(source)) return escapeAttribute(source).replace(/\r\n?|\n/g, '<br />');
  return sanitizeAnnouncementHtml(source);
}
function clientAnnouncementContent(row) {
  return { body: renderAnnouncementBody(row.body, row.format || 'html'), css: sanitizeAnnouncementCss(row.css), html: true, format: row.format || 'html' };
}

// CSS 只接受普通声明块，并自动加公告容器前缀；无法定位到桌面窗口或外部站点。
export function sanitizeAnnouncementCss(input) {
  const source = String(input || '').replace(/#client-announcement-content\s+/g, '');
  if (source.length > 10000) throw bad('公告 CSS 最多 10000 字');
  if (/@|\\|url\s*\(|expression\s*\(|javascript\s*:|behavior\s*:|-moz-binding/i.test(source)) throw bad('公告 CSS 包含不支持的内容');
  const rules = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  if (source.replace(/([^{}]+)\{([^{}]*)\}/g, '').trim()) throw bad('公告 CSS 规则格式无效');
  if (rules.length > 100) throw bad('公告 CSS 规则过多');
  const safeRules = [];
  for (const rule of rules) {
    const selectors = rule[1].split(',').map(item => item.trim());
    const validSelector = /^(?:[A-Za-z][A-Za-z0-9-]*|\.[A-Za-z0-9_-]+|\*)?(?:\s*(?:>|\+|~)\s*(?:[A-Za-z][A-Za-z0-9-]*|\.[A-Za-z0-9_-]+|\*)|\s+(?:[A-Za-z][A-Za-z0-9-]*|\.[A-Za-z0-9_-]+|\*))*$/;
    if (!selectors.length || selectors.some(item => !item || !validSelector.test(item))) continue;
    const declarations = [];
    for (const declaration of rule[2].split(';')) {
      const split = declaration.indexOf(':'); if (split < 1) continue;
      const name = declaration.slice(0, split).trim().toLowerCase(), value = declaration.slice(split + 1).trim();
      if (!CSS_PROPERTIES.has(name) || !value || value.length > 240 || !/^[A-Za-z0-9_#.,()%+\-/\s'\"]+$/.test(value)) continue;
      declarations.push(`${name}:${value}`);
    }
    if (declarations.length) safeRules.push(selectors.map(selector => `#client-announcement-content ${selector}`).join(',') + `{${declarations.join(';')}}`);
  }
  return safeRules.join('\n');
}

function announcementFromRow(db, row) {
  const target = row.target_user_id ? db.prepare('SELECT login_id AS loginId,email,nickname FROM users WHERE id=?').get(row.target_user_id) : null;
  let targetTiers = []; try { targetTiers = JSON.parse(row.target_tiers || '[]'); } catch {}
  return { id: row.id, revision: row.revision, title: row.title, body: (row.format || 'html') === 'html' ? sanitizeAnnouncementHtml(row.body) : row.body, format: row.format || 'html', css: sanitizeAnnouncementCss(row.css), enabled: !!row.enabled,
    startsAt: row.starts_at, endsAt: row.ends_at, publishedAt: row.published_at, audience: row.audience || 'all', targetUserId: row.target_user_id,
    targetUser: target ? { ...target } : null, targetTiers, rewardTier: row.reward_tier, rewardDays: row.reward_days, claimLabel: row.claim_label || '领取身份' };
}
export function announcementStatus(db) {
  const row = db.prepare("SELECT * FROM client_announcements WHERE id='main'").get();
  return row ? announcementFromRow(db, row) : { id: 'main', revision: 0, title: '', body: '', format: 'text', css: '', enabled: false, startsAt: null, endsAt: null, publishedAt: null, audience: 'all', targetUserId: null, targetUser: null, targetTiers: [], rewardTier: null, rewardDays: null, claimLabel: '领取身份' };
}
export function announcementList(db) {
  return db.prepare('SELECT * FROM client_announcements ORDER BY published_at DESC,id').all().map(row => {
    const value = announcementFromRow(db, row);
    const counts = db.prepare('SELECT COUNT(*) AS total,SUM(read_at IS NOT NULL) AS reads,SUM(claimed_at IS NOT NULL) AS claims FROM client_announcement_receipts WHERE announcement_id=?').get(row.id);
    return { ...value, receipts: { total: counts.total, read: counts.reads || 0, claimed: counts.claims || 0 } };
  });
}
const ANNOUNCEMENT_FIELDS = ['id','title','body','format','css','enabled','startsAt','endsAt','audience','targetUser','targetTiers','rewardTier','rewardDays','claimLabel','expectedRevision'];
function saveAnnouncement(db, input, actor, id, now = Date.now(), creating = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !ANNOUNCEMENT_FIELDS.includes(key))) throw bad('公告字段无效');
  return tx(db, () => {
    const previousRow = creating ? null : db.prepare('SELECT * FROM client_announcements WHERE id=?').get(id);
    if (!creating && !previousRow) throw bad('公告不存在', 404);
    const previous = previousRow ? announcementFromRow(db, previousRow) : { id, revision: 0, title: '', body: '', css: '', enabled: false, startsAt: null, endsAt: null, audience: 'all', targetTiers: [], rewardTier: null, rewardDays: null, claimLabel: '领取身份' };
    if (input.expectedRevision !== undefined && input.expectedRevision !== previous.revision) throw bad('公告已被其他管理会话修改，请刷新后重试', 409);
    const title = string(input.title ?? previous.title, 120, '公告标题').trim();
    const format = input.format ?? previous.format ?? 'html';
    if (!['text','html','markdown'].includes(format)) throw bad('公告正文格式无效');
    const source = string(input.body ?? previous.body, 20000, '公告正文').trim();
    const body = format === 'html' ? sanitizeAnnouncementHtml(source) : source;
    const renderedBody = renderAnnouncementBody(body, format);
    const css = sanitizeAnnouncementCss(input.css === undefined ? previous.css : input.css);
    const enabled = input.enabled ?? previous.enabled;
    if (typeof enabled !== 'boolean' || (enabled && (!title || !renderedBody.replace(/<[^>]*>/g, '').trim()))) throw bad('启用公告前请填写标题与正文');
    const startsAt = input.startsAt === undefined ? previous.startsAt : input.startsAt;
    const endsAt = input.endsAt === undefined ? previous.endsAt : input.endsAt;
    for (const timestamp of [startsAt, endsAt]) if (timestamp !== null && (!Number.isSafeInteger(timestamp) || timestamp < 0)) throw bad('公告显示时间无效');
    if (endsAt !== null && startsAt !== null && endsAt <= startsAt) throw bad('公告结束时间需要晚于开始时间');
    const audience = input.audience ?? previous.audience ?? 'all';
    if (!['all','user','tiers'].includes(audience)) throw bad('公告受众类型无效');
    let targetUserId = null;
    if (audience === 'user') {
      const targetUser = string(input.targetUser ?? previous.targetUser?.loginId ?? '', 254, '目标账号').trim();
      if (!targetUser) throw bad('请填写目标账号的登录 ID 或邮箱');
      const target = db.prepare('SELECT id FROM users WHERE id=? OR login_id=? COLLATE NOCASE OR email=? COLLATE NOCASE').get(targetUser, targetUser, targetUser);
      if (!target) throw bad('找不到目标账号，请检查登录 ID 或邮箱', 404);
      targetUserId = target.id;
    }
    let targetTiers = [];
    if (audience === 'tiers') {
      targetTiers = input.targetTiers ?? previous.targetTiers ?? [];
      if (!Array.isArray(targetTiers) || !targetTiers.length || targetTiers.some(tier => !TIERS.includes(tier))) throw bad('请选择至少一个有效身份组');
      targetTiers = [...new Set(targetTiers)];
    }
    const rewardTier = input.rewardTier === undefined ? previous.rewardTier : input.rewardTier;
    if (rewardTier !== null && rewardTier !== '' && !TIERS.includes(rewardTier)) throw bad('发放身份组无效');
    const normalizedRewardTier = rewardTier || null;
    const rewardDays = input.rewardDays === undefined ? previous.rewardDays : input.rewardDays;
    if (rewardDays !== null && (!Number.isSafeInteger(rewardDays) || rewardDays < 1 || rewardDays > 3650)) throw bad('身份有效期需要 1 至 3650 天，留空为长期');
    if (!normalizedRewardTier && rewardDays !== null) throw bad('设置身份有效期前请先选择身份组');
    const claimLabel = string(input.claimLabel ?? previous.claimLabel ?? '领取身份', 32, '领取按钮').trim() || '领取身份';
    const revision = previous.revision + 1;
    db.prepare(`INSERT INTO client_announcements(id,revision,title,body,enabled,starts_at,ends_at,published_at,css,audience,target_user_id,target_tiers,reward_tier,reward_days,claim_label,format)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,title=excluded.title,body=excluded.body,format=excluded.format,enabled=excluded.enabled,
      starts_at=excluded.starts_at,ends_at=excluded.ends_at,published_at=excluded.published_at,css=excluded.css,audience=excluded.audience,
      target_user_id=excluded.target_user_id,target_tiers=excluded.target_tiers,reward_tier=excluded.reward_tier,reward_days=excluded.reward_days,claim_label=excluded.claim_label`)
      .run(id, revision, title, body, enabled ? 1 : 0, startsAt, endsAt, now, css, audience, targetUserId, JSON.stringify(targetTiers), normalizedRewardTier, rewardDays, claimLabel, format);
    audit(db, actor, creating ? 'announcement.create' : 'announcement.update', id, { revision, enabled, startsAt, endsAt, audience, targetTiers, rewardTier: normalizedRewardTier, rewardDays }, null, now);
    return announcementFromRow(db, db.prepare('SELECT * FROM client_announcements WHERE id=?').get(id));
  });
}
export function createAnnouncement(db, input, actor, now = Date.now()) { return saveAnnouncement(db, input, actor, crypto.randomUUID(), now, true); }
export function updateAnnouncement(db, input, actor, now = Date.now()) {
  const id = input?.id || 'main';
  const legacyMainBootstrap = id === 'main' && !db.prepare('SELECT 1 FROM client_announcements WHERE id=?').get(id);
  return saveAnnouncement(db, input, actor, id, now, legacyMainBootstrap);
}
function eligible(row, userId, userTier) {
  if (row.audience === 'user') return row.target_user_id === userId;
  if (row.audience === 'tiers') { try { return JSON.parse(row.target_tiers || '[]').includes(userTier); } catch { return false; } }
  return row.audience === 'all';
}
export function activeAnnouncement(db, cfg, now = Date.now()) {
  const row = db.prepare(`SELECT * FROM client_announcements WHERE enabled=1 AND audience='all' AND reward_tier IS NULL
    AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>?) ORDER BY published_at DESC,id LIMIT 1`).get(now, now);
  if (!row) return null;
  const content = clientAnnouncementContent(row);
  return signClientPayload(cfg, { id: row.id, revision: row.revision, title: row.title, body: content.body, css: content.css, html: true, publishedAt: row.published_at });
}
export function pendingClientAnnouncements(db, userId, now = Date.now()) {
  const { user } = settleUser(db, userId, now);
  const rows = db.prepare(`SELECT a.*,r.read_at,r.claimed_at FROM client_announcements a LEFT JOIN client_announcement_receipts r ON r.announcement_id=a.id AND r.user_id=?
    WHERE a.enabled=1 AND (a.starts_at IS NULL OR a.starts_at<=?) AND (a.ends_at IS NULL OR a.ends_at>?)
      AND (r.read_at IS NULL OR (a.reward_tier IS NOT NULL AND r.claimed_at IS NULL)) ORDER BY a.published_at DESC,a.id`).all(userId, now, now);
  return rows.filter(row => eligible(row, userId, user.tier)).map(row => ({ id: row.id, revision: row.revision, title: row.title, ...clientAnnouncementContent(row), publishedAt: row.published_at,
    read: row.read_at !== null, claim: row.reward_tier ? { tier: row.reward_tier, tierLabel: TIER_LABELS[row.reward_tier], days: row.reward_days, label: row.claim_label || '领取身份', claimed: row.claimed_at !== null } : null }));
}
export function acknowledgeAnnouncement(db, userId, id, now = Date.now()) {
  if (typeof id !== 'string' || id.length > 120) throw bad('公告编号无效');
  return tx(db, () => {
    const { user } = settleUser(db, userId, now);
    const row = db.prepare('SELECT * FROM client_announcements WHERE id=?').get(id);
    if (!row || !row.enabled || (row.starts_at !== null && now < row.starts_at) || (row.ends_at !== null && now >= row.ends_at) || !eligible(row, userId, user.tier)) throw bad('公告不存在或当前账号不可查看', 404);
    db.prepare(`INSERT INTO client_announcement_receipts(announcement_id,user_id,read_at) VALUES (?,?,?) ON CONFLICT(announcement_id,user_id) DO UPDATE SET read_at=COALESCE(client_announcement_receipts.read_at,excluded.read_at)`).run(id, userId, now);
    return { ok: true };
  });
}
export function claimAnnouncement(db, userId, sessionHash, id, now = Date.now()) {
  if (typeof id !== 'string' || id.length > 120) throw bad('公告编号无效');
  return tx(db, () => {
    const { user } = settleUser(db, userId, now);
    if (user.disabled) throw bad('账号已停用', 403);
    const row = db.prepare('SELECT * FROM client_announcements WHERE id=?').get(id);
    if (!row || !row.enabled || (row.starts_at !== null && now < row.starts_at) || (row.ends_at !== null && now >= row.ends_at) || !eligible(row, userId, user.tier)) throw bad('公告不存在或当前账号不可领取', 404);
    if (!row.reward_tier) throw bad('此公告没有附带身份权益');
    const receipt = db.prepare('SELECT claimed_at FROM client_announcement_receipts WHERE announcement_id=? AND user_id=?').get(id, userId);
    if (receipt?.claimed_at) throw bad('此公告的身份权益已经领取', 409);
    const rank = { personal: 0, professional: 1, developer: 2, flagship: 3 };
    let upgraded = false;
    let expiresAt = user.tier_expires_at;
    if (rank[row.reward_tier] > rank[user.tier]) {
      expiresAt = row.reward_days === null ? null : now + row.reward_days * 86400000;
      db.prepare('UPDATE users SET tier=?,tier_expires_at=?,cycle_anchor_ms=?,cycle_used_ms=0 WHERE id=?').run(row.reward_tier, expiresAt, now, userId);
      upgraded = true;
    } else if (row.reward_tier === user.tier && user.tier_expires_at !== null) {
      expiresAt = row.reward_days === null ? null : Math.max(user.tier_expires_at, now) + row.reward_days * 86400000;
      db.prepare('UPDATE users SET tier_expires_at=? WHERE id=?').run(expiresAt, userId);
      upgraded = true;
    }
    const finalTier = upgraded ? row.reward_tier : user.tier;
    db.prepare(`INSERT INTO client_announcement_receipts(announcement_id,user_id,read_at,claimed_at,claim_tier,claim_expires_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(announcement_id,user_id) DO UPDATE SET read_at=COALESCE(client_announcement_receipts.read_at,excluded.read_at),claimed_at=excluded.claimed_at,claim_tier=excluded.claim_tier,claim_expires_at=excluded.claim_expires_at`)
      .run(id, userId, now, now, finalTier, expiresAt);
    audit(db, userId, 'announcement.claim', id, { tier: finalTier, expiresAt, upgraded }, null, now);
    return { ok: true, announcementId: id, tier: finalTier, tierLabel: TIER_LABELS[finalTier], expiresAt, upgraded, state: stateInTransaction(db, userId, sessionHash, now) };
  });
}
export function publicClientContentRoutes(app, { db, cfg, storage }) {
  // Mirror the unchanged upstream installer alongside its corresponding source.
  app.get(['/v1/client/replay/distroav', '/v1/client/replay/distroav/source', '/v1/client/replay/distroav/license'], async (req, res) => {
    if (!storage.configured || !storage.presignedGet) return res.status(503).end();
    const source = req.path.endsWith('/source');
    const license = req.path.endsWith('/license');
    const filename = source ? 'distroav-6.2.2-source.tar.xz' : license ? 'LICENSE.txt' : 'distroav-6.2.2-windows-x64-Installer.exe';
    const contentType = source ? 'application/x-xz' : license ? 'text/plain; charset=utf-8' : 'application/vnd.microsoft.portable-executable';
    const url = await storage.presignedGet('dependencies/distroav/6.2.2/' + filename, { filename, contentType, expiresIn: 300 });
    const target = new URL(url);
    if (target.protocol !== 'https:') return res.status(503).end();
    res.set('Cache-Control', 'no-store');
    res.links({ 'https://fluentapi.shamirocloud.cn/v1/client/replay/distroav/source': 'source', 'https://fluentapi.shamirocloud.cn/v1/client/replay/distroav/license': 'license' });
    res.redirect(302, target.toString());
  });
  app.get('/v1/client/releases/latest', (req, res) => {
    const release = latestRelease(db, req.query);
    if (!release) return res.status(204).end();
    res.json(release);
  });
  app.get('/v1/client/announcement', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const announcement = activeAnnouncement(db, cfg);
    if (!announcement) return res.status(204).end();
    res.json(announcement);
  });
  app.get('/v1/client/releases/download-link', async (req, res) => {
    const target = targetValue(req.query);
    const pinnedVersion = req.query.version === undefined ? null : versionValue(req.query.version);
    const from = req.query.from === undefined ? null : versionValue(req.query.from);
    if (from && !pinnedVersion) throw bad('差量下载需要指定目标版本');
    // A client pins the signed manifest it already verified. Never silently swap that archive for a newer release.
    const row = pinnedVersion
      ? enabledReleaseRow(db, pinnedVersion, target)
      : activeReleaseRow(db, target);
    if (!row) return pinnedVersion ? res.status(404).json({ error: '发布包不存在或已停用' }) : res.status(204).end();
    const payload = JSON.parse(row.payload);
    const delta = from ? payload.deltas?.find(item => item.from === from) : null;
    if (from && !delta) return res.status(404).json({ error: '没有匹配的差量包' });
    const packageFormat = delta ? 'zip' : (payload.packageFormat || 'zip'), packageType = PACKAGE_TYPES[packageFormat];
    if (!packageType) throw bad('发布包格式暂时不可用', 503);
    if (!pinnedVersion && packageFormat !== 'installer') return res.status(204).end();
    if (!storage?.configured || !storage.presignedGet) throw bad('安装程序下载暂时不可用', 503);
    const filename = releaseFilename(row, packageFormat, packageType.extension, from);
    const expiresIn = 300, expiresAt = Date.now() + expiresIn * 1000;
    const key = delta ? releaseObjectKey(target, row.version, delta.sha256, 'zip', from) : row.object_key;
    const url = await storage.presignedGet(key, { filename, contentType: packageType.contentType, expiresIn });
    if (new URL(url).protocol !== 'https:') throw bad('安装程序下载地址无效', 503);
    res.json({ version: row.version, ...(target.channel === 'replay' && { channel: target.channel }), ...(delta && { from }), url, expiresAt, size: delta?.size ?? row.size, sha256: delta?.sha256 ?? row.sha256, filename });
  });
  // 断点续传绑定发布包摘要。响应提前关闭时取消上游对象读取，停止传输剩余内容。
  app.get('/v1/client/releases/download', async (req, res, next) => {
    const version = versionValue(req.query.version), target = targetValue(req.query);
    const row = enabledReleaseRow(db, version, target);
    if (!row) return res.status(404).json({ error: '发布包不存在或已停用' });
    if (!storage?.configured) throw bad('发布包存储暂时不可用', 503);
    const packageFormat = JSON.parse(row.payload).packageFormat || 'zip';
    const packageType = PACKAGE_TYPES[packageFormat];
    if (!packageType) throw bad('发布包格式暂时不可用', 503);
    const filename = releaseFilename(row, packageFormat, packageType.extension);
    const downloadHeaders = { 'Content-Type': packageType.contentType, 'Content-Disposition': `attachment; filename="${filename}"`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const etag = '"' + row.sha256 + '"';
    const requested = req.get('Range'); let range, start = 0, end = row.size - 1;
    if (requested && (!req.get('If-Range') || req.get('If-Range') === etag)) {
      const match = /^bytes=(\d+)-(\d*)$/.exec(requested);
      if (!match) return res.status(416).set('Content-Range', `bytes */${row.size}`).end();
      start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), end) : end;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= row.size) return res.status(416).set('Content-Range', `bytes */${row.size}`).end();
      range = `bytes=${start}-${end}`;
    }
    const controller = new AbortController();
    const abort = () => { if (!res.writableFinished) controller.abort(); }; res.once('close', abort);
    try {
      if (req.method === 'HEAD') {
        res.set({ ...downloadHeaders, 'Content-Length': String(end - start + 1), ETag: etag });
        if (range) res.status(206).set('Content-Range', `bytes ${start}-${end}/${row.size}`);
        return res.end();
      }
      const object = await storage.open(row.object_key, { range, signal: controller.signal });
      if (!object.body || (object.size !== undefined && object.size !== end - start + 1)) throw bad('发布包长度校验失败', 503);
      res.set({ ...downloadHeaders, 'Content-Length': String(end - start + 1), ETag: etag });
      if (range) res.status(206).set('Content-Range', `bytes ${start}-${end}/${row.size}`);
      const body = typeof object.body.pipe === 'function' ? object.body : Readable.from(object.body);
      await pipeline(body, res);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (res.headersSent) res.destroy(); else next(bad('发布包下载暂时不可用，请稍后重试', 503));
    } finally { res.removeListener('close', abort); }
  });
}
export function adminClientContentRoutes(app, { db, cfg, storage }) {
  app.get('/api/releases', (req, res) => res.json({ storageConfigured: !!storage?.configured, releases: releaseList(db, req.query.channel) }));
  app.post('/api/releases/:id/activate', (req, res) => res.json(setActiveRelease(db, req.params.id, req.admin.id)));
  app.patch('/api/releases/:id', (req, res) => res.json(setReleaseEnabled(db, req.params.id, req.body.enabled, req.admin.id)));
  app.patch('/api/releases/:id/notes', (req, res) => res.json(updateReleaseNotes(db, cfg, req.params.id, req.body, req.admin.id)));
  app.get('/api/announcement', (_req, res) => res.json(announcementStatus(db)));
  app.patch('/api/announcement', (req, res) => res.json(updateAnnouncement(db, req.body, req.admin.id)));
  app.get('/api/announcements', (_req, res) => res.json({ announcements: announcementList(db) }));
  app.post('/api/announcements/preview', (req, res) => res.json({ body: renderAnnouncementBody(req.body.body || '', req.body.format || 'text'), css: sanitizeAnnouncementCss(req.body.css) }));
  app.post('/api/announcements', (req, res) => res.status(201).json(createAnnouncement(db, req.body, req.admin.id)));
  app.patch('/api/announcements/:id', (req, res) => res.json(updateAnnouncement(db, { ...req.body, id: req.params.id }, req.admin.id)));
}

export function clientAnnouncementRoutes(app, { db }) {
  app.get('/v1/client/announcements', (req, res) => res.set('Cache-Control', 'no-store').json({ announcements: pendingClientAnnouncements(db, req.auth.userId) }));
  app.post('/v1/client/announcements/:id/read', (req, res) => res.set('Cache-Control', 'no-store').json(acknowledgeAnnouncement(db, req.auth.userId, req.params.id)));
  app.post('/v1/client/announcements/:id/claim', (req, res) => res.set('Cache-Control', 'no-store').json(claimAnnouncement(db, req.auth.userId, req.auth.sessionHash, req.params.id)));
}
