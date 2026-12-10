import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
// 多次启动复用数据目录中的密钥，完成管理员初始化后停止生成初始化令牌。
export function initialize(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const masterPath = path.join(dataDir, 'master.key');
  if (!fs.existsSync(masterPath)) fs.writeFileSync(masterPath, crypto.randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
  const privatePath = path.join(dataDir, 'ui-signing-private.pem');
  const publicPath = path.join(dataDir, 'ui-signing-public.pem');
  if (!fs.existsSync(privatePath)) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(privatePath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(publicPath, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o644, flag: 'wx' });
  }
  const setupPath = path.join(dataDir, 'setup.token');
  if (!fs.existsSync(setupPath) && !fs.existsSync(path.join(dataDir, 'setup.complete')))
    fs.writeFileSync(setupPath, crypto.randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' });
  return { masterPath, privatePath, publicPath, setupPath };
}
export function config(overrides = {}) {
  const dataDir = overrides.dataDir || process.env.FLUENT_DATA_DIR || path.resolve('.data');
  const paths = initialize(dataDir);
  const key = Buffer.from(fs.readFileSync(paths.masterPath, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error('Invalid master key');
  return {
    dataDir, ...paths, key,
    apiOrigin: process.env.FLUENT_API_ORIGIN || 'https://fluentapi.shamirocloud.cn',
    adminOrigin: process.env.FLUENT_ADMIN_ORIGIN || 'https://fluentadmin.shamirocloud.cn',
    siteOrigin: process.env.FLUENT_SITE_ORIGIN || 'https://fluent.shamirocloud.cn',
    cookieSecure: process.env.FLUENT_COOKIE_SECURE !== 'false',
    trustProxy: process.env.FLUENT_TRUST_PROXY || 'loopback',
    logtoUser: process.env.FLUENT_LOGTO_USER_ID ? {
      issuer: 'https://auth.shamirocloud.cn/oidc',
      clientId: process.env.FLUENT_LOGTO_USER_ID,
      clientSecret: process.env.FLUENT_LOGTO_USER_SECRET,
    } : null,
    logtoAdmin: process.env.FLUENT_LOGTO_ADMIN_ID ? {
      issuer: 'https://auth.shamirocloud.cn/oidc',
      clientId: process.env.FLUENT_LOGTO_ADMIN_ID,
      clientSecret: process.env.FLUENT_LOGTO_ADMIN_SECRET,
      subject: process.env.FLUENT_LOGTO_ADMIN_SUB,
      email: process.env.FLUENT_LOGTO_ADMIN_EMAIL,
    } : null,
    logtoOnly: process.env.FLUENT_LOGTO_ONLY === '1',
    logtoAdminOnly: process.env.FLUENT_LOGTO_ADMIN_ONLY === '1',
    logtoSyncToken: process.env.FLUENT_LOGTO_SYNC_TOKEN || '',
    ...overrides,
  };
}
