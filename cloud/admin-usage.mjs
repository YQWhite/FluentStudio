const sources = new Set(['legacy', 'desktop']);
const states = new Set(['open', 'closed']);
const bad = () => Object.assign(new Error('使用记录筛选条件无效'), { status: 400 });

// Offline desktop grants are authorizations, not evidence of an online broadcast.
export function usageSummary(db, now = Date.now()) {
  const legacyMs = db.prepare('SELECT COALESCE(SUM(used_ms),0) AS n FROM leases').get().n;
  const desktopMs = db.prepare('SELECT COALESCE(SUM(used_ms),0) AS n FROM desktop_usage').get().n;
  return { usedSeconds: (legacyMs + desktopMs) / 1000, legacyUsedSeconds: legacyMs / 1000, desktopUsedSeconds: desktopMs / 1000,
    legacyActive: db.prepare('SELECT COUNT(*) AS n FROM leases WHERE stopped_at IS NULL AND expires_at>?').get(now).n,
    desktopUnclosed: db.prepare('SELECT COUNT(*) AS n FROM desktop_usage WHERE closed_at IS NULL').get().n,
    replayAuthorized: db.prepare('SELECT COUNT(*) AS n FROM replay_devices WHERE renewed_at>?').get(now - 86400000).n };
}
export function userAuthorizations(db, userId, now = Date.now()) {
  return { desktopUnclosed: db.prepare('SELECT COUNT(*) AS n FROM desktop_usage WHERE user_id=? AND closed_at IS NULL').get(userId).n,
    replayAuthorized: !!db.prepare('SELECT 1 FROM replay_devices WHERE user_id=? AND renewed_at>?').get(userId, now - 86400000) };
}
export function usageEntries(db, { userId = '', source = '', state = '', limit = 25, offset = 0, now = Date.now() } = {}) {
  if ((source && !sources.has(source)) || (state && !states.has(state))) throw bad();
  const cte = `WITH usage AS (
    SELECT id,user_id,device_id,'legacy' AS source,started_at AS authorizedAt,expires_at AS expiresAt,stopped_at AS closedAt,used_ms,
      CASE WHEN stopped_at IS NULL AND expires_at>:now THEN 'open' ELSE 'closed' END AS state FROM leases
    UNION ALL
    SELECT id,user_id,device_id,'desktop' AS source,issued_at AS authorizedAt,NULL AS expiresAt,closed_at AS closedAt,used_ms,
      CASE WHEN closed_at IS NULL THEN 'open' ELSE 'closed' END AS state FROM desktop_usage
  )`;
  const where = 'WHERE (:userId=\'\' OR usage.user_id=:userId) AND (:source=\'\' OR source=:source) AND (:state=\'\' OR state=:state)';
  const filters = { now, userId, source, state };
  const total = db.prepare(`${cte} SELECT COUNT(*) AS n FROM usage ${where}`).get(filters).n;
  const entries = db.prepare(`${cte} SELECT usage.id,usage.user_id AS userId,users.login_id AS loginId,users.nickname,usage.device_id AS deviceId,source,
    authorizedAt,authorizedAt AS startedAt,expiresAt,closedAt,closedAt AS stoppedAt,used_ms/1000.0 AS usedSeconds,state
    FROM usage JOIN users ON users.id=usage.user_id ${where} ORDER BY authorizedAt DESC,source,usage.id LIMIT :limit OFFSET :offset`).all({ ...filters, limit, offset });
  return { entries: entries.map(row => ({ ...row, status: row.source === 'desktop' && row.state === 'open' ? 'unsettled' : row.state === 'open' ? 'authorized' : 'closed', settled: row.source === 'legacy' || row.closedAt !== null })), total, limit, offset };
}
