import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
// 按路由选择 JSON 解析器，仅对需要大请求体的同步、诊断和工作空间接口提高上限。
export function httpApp(cfg, admin = false) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy);
  app.use(helmet({
    contentSecurityPolicy: admin ? { directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', ...(cfg.cspImageSources || [])], connectSrc: ["'self'"],
      mediaSrc: ["'self'", ...(cfg.cspMediaSources || [])],
      frameSrc: ["'self'"],
      frameAncestors: ["'none'"], objectSrc: ["'none'"], baseUri: ["'self'"],
      formAction: ["'self'"], upgradeInsecureRequests: cfg.cookieSecure ? [] : null,
    } } : false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
  }));
  const normalJson = express.json({ limit: '64kb' });
  const syncJson = cfg.syncBodyLimit ? express.json({ limit: cfg.syncBodyLimit }) : normalJson;
  const diagnosticsJson = cfg.diagnosticsBodyLimit ? express.json({ limit: cfg.diagnosticsBodyLimit }) : normalJson;
  const workspaceJson = express.json({ limit: cfg.workspaceBodyLimit || '256kb' });
  const workspaceSettingsJson = express.json({ limit: cfg.workspaceSettingsBodyLimit || '1mb' });
  app.use((req, res, next) => {
    const parser = /^\/v1\/diagnostics\/?$/.test(req.path) ? diagnosticsJson
      : /^\/v1\/(?:workspace\/)?sync\/prepare\/?$/.test(req.path) ? syncJson
      : /^(?:\/v1|\/portal-api)\/workspace\/settings\/?$/.test(req.path) ? workspaceSettingsJson
        : /^(?:\/v1|\/portal-api)\/workspace\/create\/?$/.test(req.path) ? workspaceJson : normalJson;
    parser(req, res, next);
  });
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.body && (typeof req.body !== 'object' || Array.isArray(req.body))) return res.status(400).json({ error: '请求需要 JSON 对象' });
    if (!req.body) req.body = {};
    next();
  });
  return app;
}
export const limiter = (limit, windowMs = 15 * 60 * 1000) => rateLimit({
  windowMs, limit, standardHeaders: 'draft-8', legacyHeaders: false,
  message: { error: '请求过于频繁，请稍后重试', code: 'rate_limited' },
});
export function errorHandler(error, _req, res, _next) {
  if (res.headersSent) return;
  if(error.type === 'entity.too.large')return res.status(413).json({error:'请求 JSON 字节数超过此接口上限；同步清单字节数与文件数量分别受限',code:'request_body_too_large'});
  const status = error.status || (error.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 409 : 500);
  if (status >= 500) console.error('Fluent API error:', error.stack || error.message);
  res.status(status).json({ error: status >= 500 ? '服务暂时不可用，请稍后再试' : error.message, ...(error.code ? { code: error.code } : {}) });
}
