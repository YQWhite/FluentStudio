import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { MatchReportCollector } from './match-report.mjs';
import { resultPushDefaults, validateResultPush, resultPushUrl } from '../shared/result-push.mjs';

const MAX_BYTES = 8 * 1024 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');

export function createResultPush({ directory, identity = () => 'development', canWrite = () => true,
  getPulledMatch = () => ({ matchId: '', signature: '' }), onReport = () => {}, fetchImpl = fetch, now = Date.now }) {
  fs.mkdirSync(directory, { recursive: true });
  const collector = new MatchReportCollector();
  let owner, folder, config, records = [], pulled, abort, busy = false, epoch = 0, closed = false, captureError = '';
  function atomic(filename, value) {
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); fs.renameSync(temporary, filename); }
    finally { fs.rmSync(temporary, { force: true }); }
  }
  function saveRecord(record) { atomic(path.join(folder, record.payload.reportId+'.json'), record); }
  function finishSave(record) {
    record.persistencePending = false; record.persistenceError = '';
    try { saveRecord(record); }
    catch (error) {
      record.persistencePending = true;
      record.persistenceError = (record.phase === 'sent' ? '远端已接收，本地回执待保存：' : '本地推送状态待保存：') + error.message;
      throw error;
    }
  }
  function cancel() {
    epoch++; abort?.abort(); abort = null; busy = false;
    for (const record of records) if (record.phase === 'sending') {
      record.phase = 'error'; record.error = '推送已中断，联网后将继续补传';
      record.requested = config.retryOnFailure; record.nextRetryAt = record.requested ? now() + 5000 : 0;
      try { finishSave(record); } catch {}
    }
  }
  function ensureOwner() {
    const next = String(identity() || 'signed-out');
    if (next === owner) return;
    if (owner) cancel();
    owner = next; folder = path.join(directory, hash(owner)); fs.mkdirSync(folder, { recursive: true });
    collector.reset(); config = { ...resultPushDefaults }; records = []; pulled = null; captureError = '';
    try { config = validateResultPush(JSON.parse(fs.readFileSync(path.join(folder, 'config.json'), 'utf8'))); } catch {}
    try { pulled = JSON.parse(fs.readFileSync(path.join(folder, 'pulled-match.json'), 'utf8')); } catch {}
    for (const filename of fs.readdirSync(folder).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))) {
      try {
        const record = JSON.parse(fs.readFileSync(path.join(folder, filename), 'utf8'));
        if (record.payload?.format !== 'fluent-match-result' || record.payload.version !== 1 ||
            record.payload.reportId+'.json' !== filename) continue;
        if (record.phase === 'sending') record.phase = 'error';
        records.push(record);
      } catch {}
    }
    records.sort((a, b) => b.createdAt - a.createdAt);
  }
  function effectiveMatchId(source = getPulledMatch() || {}) {
    if (!config.usePulledMatchId) return config.matchId.trim();
    const signature = hash(String(source.signature || ''));
    if (source.matchId && typeof source.matchId === 'string' && source.matchId.length <= 160) {
      if (pulled?.signature !== signature || pulled?.matchId !== source.matchId) {
        pulled = { signature, matchId: source.matchId }; atomic(path.join(folder, 'pulled-match.json'), pulled);
      }
      return source.matchId.trim();
    }
    return pulled?.signature === signature ? pulled.matchId.trim() : '';
  }
  function find(id) {
    const record = id ? records.find(r => r.payload.reportId === id) : records[0];
    if (!record) throw new Error('尚无可推送的完赛记录');
    return record;
  }
  function snapshot() {
    ensureOwner();
    return { owner, config: { ...config }, effectiveMatchId: effectiveMatchId(), busy, captureError,
      reports: records.slice(0, 30).map(r => ({ reportId: r.payload.reportId, matchId: r.payload.matchId,
        map: r.payload.map.name, score: r.payload.map.score, players: r.payload.teams.reduce((n,t) => n+t.players.length,0),
        phase: r.phase, error: r.persistenceError || r.error, persistencePending: r.persistencePending === true, attempts: r.attempts, deliveredAt: r.deliveredAt || 0,
        createdAt: r.createdAt, nextRetryAt: r.nextRetryAt || 0, complete: r.payload.coverage.completeMap })) };
  }
  function configure(input) {
    ensureOwner();
    if (!canWrite()) throw new Error('当前无法修改完赛推送设置');
    const next = validateResultPush(input);
    cancel();
    {
      const targetChanged = next.url !== config.url || next.token !== config.token;
      for (const r of records.filter(r => r.requested && r.phase !== 'sent' &&
          (targetChanged || (!next.enabled && r.automatic) || (!next.retryOnFailure && r.phase === 'error')))) {
        r.requested = false; r.nextRetryAt = 0; saveRecord(r);
      }
    }
    atomic(path.join(folder, 'config.json'), next); config = next;
    return snapshot();
  }
  async function send(reportId, { automatic = false } = {}) {
    ensureOwner();
    if (!canWrite() || owner === 'signed-out') throw new Error('请登录后推送完赛数据');
    if (busy) throw new Error('已有完赛数据正在推送');
    const record = find(reportId);
    if (record.persistencePending && record.phase === 'sent') { finishSave(record); return snapshot(); }
    if (!config.url) throw new Error('请先保存完赛推送地址');
    if (!record.payload.matchId) {
      const id = effectiveMatchId();
      if (!id) throw new Error('请先设置或拉取有效的比赛 ID');
      record.payload.matchId = id;
    }
    const source = { ...config }, account = owner, generation = epoch, controller = new AbortController();
    const payload = record.payload, body = JSON.stringify(payload);
    if (Buffer.byteLength(body) > MAX_BYTES) throw new Error('完赛数据超过 8 MiB，无法推送');
    const beforeSend = structuredClone(record);
    if (!automatic) { record.attempts = 0; record.automatic = false; }
    record.attempts++; record.phase = 'sending'; record.error = ''; record.requested = true; record.nextRetryAt = 0;
    try { finishSave(record); } catch (error) { Object.assign(record, beforeSend); throw error; }
    busy = true; abort = controller;
    const current = () => !closed && epoch === generation && String(identity() || 'signed-out') === account;
    try {
      const response = await fetchImpl(resultPushUrl(source.url, payload.matchId), { method: 'POST', redirect: 'manual',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(source.timeoutSeconds*1000)]),
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Idempotency-Key': payload.reportId,
          ...(source.token && { Authorization: 'Bearer '+source.token }) }, body });
      if (!response.ok) { await response.body?.cancel(); throw Object.assign(new Error(`完赛服务器返回 HTTP ${response.status}`),
        { retryable: response.status === 429 || response.status >= 500 }); }
      const chunks = []; let length = 0;
      for await (const chunk of response.body || []) {
        length += chunk.length;
        if (length > 65536) { controller.abort(); throw new Error('完赛服务器回执过大'); }
        chunks.push(Buffer.from(chunk));
      }
      let receipt;
      try { receipt = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('完赛服务器需要返回 JSON 回执'); }
      if (receipt?.ok !== true || receipt.matchId !== payload.matchId || receipt.reportId !== payload.reportId)
        throw new Error('完赛服务器回执中的比赛 ID 或报告 ID 不匹配');
      if (!current()) return snapshot();
      record.phase = 'sent'; record.error = ''; record.deliveredAt = now(); record.requested = false;
    } catch (error) {
      if (!current()) return snapshot();
      record.phase = 'error';
      record.error = ['TimeoutError', 'AbortError'].includes(error.name) ? '完赛推送超时或已取消，请重试' : error.message || '完赛数据推送失败';
      const retryable = error.retryable === true || ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name);
      record.nextRetryAt = source.retryOnFailure && retryable
        ? now() + (record.attempts <= 5 ? Math.min(60000, 2000*2**(record.attempts-1)) : 300000) : 0;
      record.requested = record.nextRetryAt > 0;
    } finally {
      try { if (current()) finishSave(record); }
      finally { if (abort === controller) { abort = null; busy = false; } }
    }
    return snapshot();
  }
  function observe(match, settings, raw) {
    ensureOwner();
    if (owner === 'signed-out' || !canWrite()) return;
    const source = getPulledMatch() || {};
    const report = collector.observe(match, settings, raw, effectiveMatchId(source), now(), source);
    if (!report) return;
    const localBinding = collector.binding();
    onReport(report, localBinding);
    if (!report.coverage.sawLiveMap && records.some(r => r.payload.matchId === report.matchId &&
        r.payload.map.name === report.map.name && JSON.stringify(r.payload.map.score) === JSON.stringify(report.map.score))) return;
    const body = JSON.stringify(report);
    const oversized = Buffer.byteLength(body) > MAX_BYTES;
    const requested = !oversized && config.enabled && !!config.url && !!report.matchId;
    const record = { payload: report, localBinding, phase: oversized ? 'error' : 'ready', createdAt: now(), attempts: 0,
      error: oversized ? '完赛数据超过 8 MiB，无法推送' : '', automatic: true,
      requested, nextRetryAt: requested ? now() + 1000 : 0 };
    records.unshift(record); saveRecord(record);
    // Never prune queued/error records. Keep the most recent 30 successful/unsent archives.
    const disposable = records.filter(r => !r.requested && !r.persistencePending && !['sending', 'error'].includes(r.phase)).slice(30);
    for (const old of disposable) {
      fs.rmSync(path.join(folder, old.payload.reportId+'.json'), { force: true });
      records = records.filter(r => r !== old);
    }
    return true;
  }
  const timer = setInterval(() => {
    ensureOwner();
    if (closed || busy || !canWrite() || owner === 'signed-out') return;
    for (const pending of records.filter(r => r.persistencePending)) { try { finishSave(pending); } catch {} }
    const record = records.find(r => r.requested && (!r.automatic || config.enabled) && r.nextRetryAt <= now());
    if (record) void send(record.payload.reportId, { automatic: true }).catch(() => {});
  }, 1000); timer.unref?.();
  ensureOwner();
  return { snapshot, configure, send,
    observe(...args) { try { if (observe(...args)) captureError = ''; } catch (error) { captureError = '完赛记录保存失败：'+error.message; } },
    report(id) { ensureOwner(); return structuredClone(find(id).payload); },
    event(event, match, source) { ensureOwner(); if (owner !== 'signed-out') collector.event(event, match, source); },
    reset() { ensureOwner(); collector.reset(); },
    suspend() { ensureOwner(); cancel(); collector.reset(); },
    close() { closed = true; clearInterval(timer); cancel(); },
  };
}
