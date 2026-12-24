import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.mjs';
import { serviceInfo } from './service-info.mjs';
import { openDb, tx, audit } from './db.mjs';
import { httpApp, limiter, errorHandler } from './http.mjs';
import { createMailer } from './mail.mjs';
import { authRoutes, requireUser, nicknameValue } from './auth.mjs';
import { apiLogtoRoutes } from './logto-routes.mjs';
import { accountState, policy, startUsage, heartbeat, stopUsage, redeemCdk, tierCapabilities, TIERS, TIER_LABELS } from './entitlements.mjs';
import { initCheckin, checkinStatus, dailyCheckin } from './signin.mjs';
import { uiRoutes, publicUiRoutes } from './ui-bundle.mjs';
import { initClientContent, publicClientContentRoutes, clientAnnouncementRoutes } from './client-content.mjs';
import { broadcastAssetRoutes } from './broadcast-assets.mjs';
import { releaseStorage } from './release-storage.mjs';
import { syncStorage } from './sync-storage.mjs';
import { initSync, syncRoutes, workspaceSyncRoutes } from './sync.mjs';
import { initWorkspaces, workspaceRoutes, publicWorkspaceRoutes } from './workspaces.mjs';
import { initDiagnostics, diagnosticsUploadRoutes } from './diagnostics.mjs';
import { initDesktopUsage } from './desktop-usage.mjs';
import { replayNetworkRoutes } from './replay-network.mjs';
import { replayCompatibilityRoutes } from './replay-compatibility.mjs';
import { initClientGifts, clientGiftRoutes } from './client-gifts.mjs';

// 先挂载公开接口，再为其余 v1 路由挂载用户认证。仅启用 SSO 时，旧认证入口返回客户端升级提示。
export function createApi(options = {}) {
  const cfg = config(options.config || {}), db = options.db || openDb(cfg.dataDir);
  const mailer = createMailer(db, options.mail || {});
  initClientContent(db); initCheckin(db); initSync(db); initWorkspaces(db); initDiagnostics(db); initDesktopUsage(db); initClientGifts(db);
  const storage = options.releaseStorage || releaseStorage();
  const userStorage = options.syncStorage || syncStorage();
  const app = httpApp({ ...cfg, syncBodyLimit: '1mb', diagnosticsBodyLimit: '700kb' });
  app.get('/healthz', (_req, res) => res.json(serviceInfo('fluent-api')));
  app.use('/v1', limiter(240, 60000));
  app.use('/v1/auth', limiter(40));
  app.use(['/v1/auth/register', '/v1/auth/resend', '/v1/auth/forgot'], limiter(10, 3600000));
  if (cfg.logtoOnly && !cfg.logtoUser) throw new Error('SSO-only mode requires a Logto application');
  if (cfg.logtoUser) apiLogtoRoutes(app, { cfg, db });
  if (cfg.logtoOnly) {
    app.post(['/v1/auth/register','/v1/auth/login','/v1/auth/verify','/v1/auth/resend','/v1/auth/forgot','/v1/auth/reset'], (_req, res) =>
      res.status(410).json({ code: 'sso_required', error: '请更新客户端并使用 ShamiroCloud 统一认证登录。' }));
  } else authRoutes(app, { db, cfg, mailer });
  app.use('/v1/client/ui', limiter(30, 60000));
  publicUiRoutes(app, { cfg });
  app.use(['/v1/client/releases/download', '/v1/client/releases/download-link'], limiter(30));
  publicClientContentRoutes(app, { db, cfg, storage });
  replayCompatibilityRoutes(app);
  app.use('/v1/client/broadcast-assets', limiter(30));
  broadcastAssetRoutes(app, storage);
  app.get('/v1/plans', (_req, res) => {
    const rules = policy(db);
    res.json({ policy: rules, plans: TIERS.map((tier) => ({ tier, name: TIER_LABELS[tier], unlimited: tier === 'flagship', recurringQuotaSeconds: tier === 'developer' ? rules.developerQuotaSeconds : 0, recurringPeriodSeconds: tier === 'developer' ? rules.developerPeriodSeconds : null, ...tierCapabilities(tier), checkinRewardSeconds: tier === 'personal' ? rules.personalCheckinSeconds : 0 })) });
  });
  publicWorkspaceRoutes(app, { db });
  app.use('/v1', requireUser(db));
  clientGiftRoutes(app, { db });
  clientAnnouncementRoutes(app, { db });
  replayNetworkRoutes(app, cfg);
  const closeDiagnostics = diagnosticsUploadRoutes(app, { db, key: cfg.key, storage: userStorage });
  syncRoutes(app, { db, storage: userStorage, archiveEnabled: !!cfg.logtoUser });
  workspaceRoutes(app, { db, cfg, mailer });
  workspaceSyncRoutes(app, { db, storage: userStorage });
  app.get('/v1/me', (req, res) => res.json(accountState(db, req.auth.userId, req.auth.sessionHash)));
  app.patch('/v1/me', (req, res) => {
    if (cfg.logtoOnly || (cfg.logtoUser && db.prepare('SELECT sso_sub FROM users WHERE id=?').get(req.auth.userId)?.sso_sub))
      return res.status(409).json({ error: '请在 ShamiroCloud 账户中心更新个人资料。' });
    const nickname = nicknameValue(req.body.nickname);
    db.prepare('UPDATE users SET nickname=? WHERE id=?').run(nickname, req.auth.userId);
    audit(db, req.auth.userId, 'account.nickname', req.auth.userId, { nickname }, req.ip);
    res.json(accountState(db, req.auth.userId, req.auth.sessionHash));
  });
  app.post('/v1/auth/logout', (req, res) => {
    const current = accountState(db, req.auth.userId, req.auth.sessionHash);
    if (current.usage.leaseId) stopUsage(db, req.auth.userId, req.auth.sessionHash, current.usage.leaseId);
    db.prepare('DELETE FROM sessions WHERE token_hash=?').run(req.auth.sessionHash);
    res.json({ ok: true });
  });
  app.post('/v1/usage/start', (req, res) => res.json(startUsage(db, req.auth.userId, req.auth.sessionHash, req.body.deviceId)));
  app.post('/v1/usage/heartbeat', (req, res) => res.json(heartbeat(db, req.auth.userId, req.auth.sessionHash, req.body.leaseId)));
  app.post('/v1/usage/stop', (req, res) => res.json(stopUsage(db, req.auth.userId, req.auth.sessionHash, req.body.leaseId)));
  app.post('/v1/redeem', limiter(15), (req, res) => {
    const state = redeemCdk(db, cfg.key, req.auth.userId, req.auth.sessionHash, req.body.code, mailer.enqueue);
    void mailer.drain(); res.json(state);
  });
  app.get('/v1/checkin', (req, res) => {
    const state = accountState(db, req.auth.userId, req.auth.sessionHash);
    res.json({ ...state, checkin: checkinStatus(db, req.auth.userId) });
  });
  app.post('/v1/checkin', limiter(30, 60000), (req, res) => res.json(dailyCheckin(db, req.auth.userId, req.auth.sessionHash)));
  uiRoutes(app, { db, cfg });
  app.use((req, res) => res.status(404).json({ error: '接口不存在' }));
  app.use(errorHandler);
  return { app, db, cfg, mailer, storage, syncStorage: userStorage, close: () => { closeDiagnostics(); mailer.close(); if (!options.releaseStorage) storage.close?.(); if (!options.syncStorage) userStorage.close?.(); if (!options.db) db.close(); } };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = createApi();
  const server = service.app.listen(Number(process.env.FLUENT_API_PORT || 32100), process.env.FLUENT_API_HOST || '127.0.0.1', () => console.log('Fluent API ready'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => { service.close(); process.exit(0); }));
}
