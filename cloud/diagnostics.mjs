import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { sha256, keyedHash } from './crypto.mjs';
import { tx } from './db.mjs';
import { limiter } from './http.mjs';

const unpack = promisify(gunzip);
const day = 86400000;
const retention = 30 * day;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fail = (status, message) => Object.assign(new Error(message), { status });
const upper = [86400000, 60000, 240, 10000, 10000, 100, 100, 100, 2000, 60000, 100, 240, 60000, 5000];
const text = (input, limit) => typeof input === 'string' ? input.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, limit) : '';

export function initDiagnostics(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS diagnostics_reports (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), received_at INTEGER NOT NULL,
    object_key TEXT NOT NULL, digest TEXT NOT NULL, metadata TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS diagnostics_recent ON diagnostics_reports(received_at);
  CREATE INDEX IF NOT EXISTS diagnostics_by_user ON diagnostics_reports(user_id, received_at);`);
}

// 总采样按相对时间严格递增，逐核采样须对应已有的总采样时刻。汇总统计跳过缺失值。
function reportFrom(raw) {
  const { id, version, createdAt, durationMs, samples, cpuCores, hardware, platform } = raw || {};
  if (typeof id !== 'string' || !uuid.test(id) || typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ||
      !Number.isSafeInteger(createdAt) || createdAt < Date.now() - retention || createdAt > Date.now() + 300000 ||
      !Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > upper[0] ||
      !Array.isArray(samples) || !samples.length || samples.length > 7200) {
    throw fail(400, '诊断报告格式无效');
  }
  let last = -1;
  for (const row of samples) {
    if (!Array.isArray(row) || row.length !== upper.length || !Number.isSafeInteger(row[0]) || row[0] <= last ||
        row[0] > durationMs || row.some((value, index) => value !== null && (!Number.isFinite(value) || value < 0 || value > upper[index]))) {
      throw fail(400, '诊断样本格式无效');
    }
    last = row[0];
  }
  const cleanHardware = Object.fromEntries(['cpu', 'gpu', 'os', 'arch', 'display', 'drivers', 'frameCapture'].map(key => [key, text(hardware?.[key], 256)]));
  if (['obs', 'native', 'browser'].includes(hardware?.sourceKind)) cleanHardware.sourceKind = hardware.sourceKind;
  for (const key of ['ramBytes', 'logicalCores']) {
    if (Number.isSafeInteger(hardware?.[key]) && hardware[key] > 0) cleanHardware[key] = hardware[key];
  }
  if (cpuCores !== undefined) {
    const count = Math.min(cleanHardware.logicalCores ?? 0, 256);
    if (!Array.isArray(cpuCores) || cpuCores.length > 1200 || (cpuCores.length && !count)) throw fail(400, 'CPU 核心采样格式无效');
    const timestamps = new Set(samples.map(row => row[0]));
    let coreTime = -1;
    for (const row of cpuCores) {
      if (!Array.isArray(row) || row.length !== count + 1 || !timestamps.has(row[0]) || row[0] <= coreTime ||
          row.slice(1).some(value => value !== null && (!Number.isInteger(value) || value < 0 || value > 100))) {
        throw fail(400, 'CPU 核心采样格式无效');
      }
      coreTime = row[0];
    }
  }
  const values = index => samples.map(row => row[index]).filter(value => value !== null);
  const stat = (index, calculate) => {
    const list = values(index);
    return list.length ? Math.round(calculate(list) * 10) / 10 : null;
  };
  const p95 = list => list.sort((a, b) => a - b)[Math.ceil(list.length * .95) - 1];
  const mean = list => list.reduce((sum, value) => sum + value, 0) / list.length;
  const peak = list => Math.max(...list);
  return {
    id, version, createdAt, durationMs, platform: text(platform, 20), hardware: cleanHardware, sampleCount: samples.length,
    summary: { gsiP95: stat(1, p95), radarAvg: stat(2, mean), rafP95: stat(4, p95), cpuPeak: stat(5, peak), gpuPeak: stat(7, peak) },
    samples, ...(cpuCores?.length ? { cpuCores } : {}),
  };
}

export function diagnosticsUploadRoutes(app, { db, key, storage }) {
  let cleaning = false;
  // 先删对象再删索引，存储删除失败时保留索引供下一轮清理。
  const cleanup = async () => {
    if (cleaning || !storage.configured) return;
    cleaning = true;
    try {
      const expired = db.prepare('SELECT id,object_key FROM diagnostics_reports WHERE received_at<? LIMIT 200').all(Date.now() - retention);
      for (const item of expired) {
        await storage.deleteDiagnostics(item.object_key);
        db.prepare('DELETE FROM diagnostics_reports WHERE id=?').run(item.id);
      }
    } finally { cleaning = false; }
  };
  const timer = setInterval(() => void cleanup().catch(() => {}), 60 * 60 * 1000);
  timer.unref();
  // 先用报告编号和摘要登记待写入记录，存储写入后才对后台可见。同内容重试可补完中断的写入。
  app.post('/v1/diagnostics', limiter(20, 60000), async (req, res) => {
    if (!storage.configured) throw fail(503, '诊断存储暂时不可用');
    const data = req.body.data;
    if (typeof data !== 'string' || data.length < 16 || data.length > 700000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw fail(400, '诊断报告无效或过大');
    const compressed = Buffer.from(data, 'base64');
    let decoded;
    try { decoded = JSON.parse((await unpack(compressed, { maxOutputLength: 1024 * 1024 })).toString('utf8')); }
    catch { throw fail(400, '无法读取诊断报告'); }
    const report = reportFrom(decoded);
    const { samples, cpuCores, ...metadata } = report;
    const bytes = Buffer.from(JSON.stringify(report));
    const digest = sha256(bytes);
    const userId = req.auth.userId;
    const objectKey = `diagnostics/v1/${keyedHash(key, userId)}/${report.id}.json`;
    const ready = tx(db, () => {
      const existing = db.prepare('SELECT user_id,digest,ready FROM diagnostics_reports WHERE id=?').get(report.id);
      if (existing) {
        if (existing.user_id !== userId || existing.digest !== digest) throw fail(409, '诊断报告编号已使用');
        return existing.ready;
      }
      if (db.prepare('SELECT COUNT(*) AS n FROM diagnostics_reports WHERE user_id=? AND received_at>?').get(userId, Date.now() - day).n >= 20) {
        throw fail(429, '今日诊断报告数量已达上限');
      }
      db.prepare('INSERT INTO diagnostics_reports(id,user_id,received_at,object_key,digest,metadata) VALUES (?,?,?,?,?,?)')
        .run(report.id, userId, Date.now(), objectKey, digest, JSON.stringify(metadata));
      return false;
    });
    if (!ready) {
      await storage.writeManifest(objectKey, bytes, AbortSignal.timeout(10000));
      db.prepare('UPDATE diagnostics_reports SET ready=1 WHERE id=? AND user_id=?').run(report.id, userId);
    }
    res.json({ id: report.id });
  });
  return () => clearInterval(timer);
}

export function diagnosticsAdminRoutes(app, { db, storage }) {
  app.get('/api/diagnostics', (req, res) => {
    const userId = typeof req.query.userId === 'string' && req.query.userId.length <= 128 ? req.query.userId : '';
    const args = [Date.now() - retention, ...(userId ? [userId] : [])];
    const rows = db.prepare(`SELECT r.metadata,u.id AS userId,u.nickname,u.login_id FROM diagnostics_reports r
      JOIN users u ON u.id=r.user_id WHERE r.ready=1 AND r.received_at>?${userId ? ' AND r.user_id=?' : ''}
      ORDER BY r.received_at DESC LIMIT 500`).all(...args);
    res.json({ reports: rows.map(row => ({
      ...JSON.parse(row.metadata), userId: row.userId, userName: row.nickname || row.login_id,
    })) });
  });
  async function readReport(id) {
    const item = db.prepare('SELECT object_key,digest FROM diagnostics_reports WHERE id=? AND ready=1 AND received_at>?')
      .get(id, Date.now() - retention);
    if (!item) throw fail(404, '诊断报告不存在或已过期');
    if (!storage.configured) throw fail(503, '诊断存储暂时不可用');
    const bytes = await storage.readManifest(item.object_key, AbortSignal.timeout(10000));
    if (sha256(bytes) !== item.digest) throw fail(503, '诊断报告校验失败');
    return bytes;
  }
  app.get('/api/diagnostics/:id', async (req, res) => {
    const bytes = await readReport(req.params.id);
    res.json({ report: JSON.parse(bytes.toString('utf8')) });
  });
  app.get('/api/diagnostics/:id/download', async (req, res) => {
    const bytes = await readReport(req.params.id);
    res.set('Cache-Control', 'no-store');
    res.attachment(`fluent-diagnostics-${req.params.id}.json`).type('application/json').send(bytes);
  });
}
