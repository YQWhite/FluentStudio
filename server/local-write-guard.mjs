const requestLease = Symbol('local-work-copy-write');
const methods = new Set(['GET', 'HEAD', 'OPTIONS']);
const configurationRoute = /^\/api\/(settings|library|customization|layouts|config|assets|fonts|audio|client-background|director-radar|data-source|result-push|realtime-push|tournaments)(\/|$)/;
const conflict = (message, code) => Object.assign(new Error(message), { status: 409, code });
const identity = scope => JSON.stringify([scope.token ?? null, scope.userId ?? null, scope.workspaceId ?? null, scope.generation ?? null]);
const switching = scope => scope.switching === true || scope.phase === 'switching';

export function captureLocalWriteLease(readScope) {
  const scope = readScope() || {};
  if (switching(scope)) throw conflict('工作副本正在切换', 'WORK_COPY_SWITCHING');
  const expected = identity(scope);
  return { assertCurrent() {
    const current = readScope() || {};
    if (switching(current)) throw conflict('工作副本正在切换', 'WORK_COPY_SWITCHING');
    if (identity(current) !== expected) throw conflict('工作副本已更换，当前草稿未写入。请下载草稿、回到原工作副本另存，或重新加载。', 'WORK_COPY_CONFLICT');
  } };
}

export const getLocalWriteLease = request => request[requestLease];

// Install capture before any body parser; verify again after JSON parsing.
// Streaming handlers keep this same lease through their final file commit.
export function createLocalWriteGuard(readScope) {
  function respond(error, res) { return res.status(error.status || 409).json({ error: error.message, code: error.code }); }
  return {
    capture(req, res, next) {
      if (methods.has(req.method) || !configurationRoute.test(req.path)) return next();
      try { req[requestLease] = captureLocalWriteLease(readScope); next(); }
      catch (error) { respond(error, res); }
    },
    verify(req, res, next) {
      try { req[requestLease]?.assertCurrent(); next(); }
      catch (error) { respond(error, res); }
    },
    assert(req) { req[requestLease]?.assertCurrent(); },
    assertWritable() {
      if (switching(readScope() || {})) throw conflict('工作副本正在切换', 'WORK_COPY_SWITCHING');
    },
  };
}
