const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

function createDesktopMeter(dataDir) {
  const filename = path.join(dataDir, 'desktop-usage.json');
  let pending = [], current, runningSince, lastSaved, checkpointAt = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (Array.isArray(saved)) pending = saved.filter(item => typeof item.owner === 'string' &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.id) &&
      Number.isSafeInteger(item.usedMs) && item.usedMs >= 0);
  } catch (issue) { if (issue.code !== 'ENOENT') console.error('无法读取本地用量记录:', issue.code || issue.name); }
  const elapsed = () => current ? Math.floor(Math.min(current.budgetMs ?? Infinity,
    current.usedMs + (runningSince === undefined ? 0 : Math.max(0, Math.min(performance.now(), current.expires) - runningSince)))) : 0;
  // 周期性落盘限制异常退出后的用量损失，主动停止时立即保存最后一次变化。
  function checkpoint(force = false) {
    if (!current) return;
    const usedMs = elapsed();
    if ((!force && performance.now() < checkpointAt) || usedMs === lastSaved) return;
    const record = { owner: current.owner, id: current.id, usedMs };
    const next = [...pending.filter(item => item.id !== current.id), record];
    fs.writeFileSync(filename + '.tmp', JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(filename + '.tmp', filename);
    pending = next;
    lastSaved = usedMs;
    checkpointAt = performance.now() + 2000;
  }
  function stop() {
    if (current) current.usedMs = elapsed();
    runningSince = undefined;
    checkpoint(true);
  }
  function forget(ids) {
    const remaining = pending.filter(item => !ids.has(item.id));
    if (remaining.length === pending.length) return;
    fs.writeFileSync(filename + '.tmp', JSON.stringify(remaining), { mode: 0o600 });
    fs.renameSync(filename + '.tmp', filename);
    pending = remaining;
  }
  return {
    // 身份到期时间按服务端时间差换算为本机单调时钟的截止点，避免系统时钟调整影响计量。
    begin(grant, owner, usage, tierExpiresAt) {
      current = { ...grant, owner, usedMs: 0, expires: tierExpiresAt
        ? performance.now() + Math.max(0, tierExpiresAt - usage.serverNow) : Infinity };
      lastSaved = runningSince = undefined;
      checkpoint(true);
    },
    get current() { return current; },
    pending() { return pending.map(({ id, usedMs }) => ({ id, usedMs })).slice(0, 32); },
    // 只清理本次提交且归当前账号所有的记录，文件里可能还有其他账号的待结算用量。
    acknowledge(owner, submitted) { forget(new Set(pending.filter(item => item.owner === owner && submitted.some(grant => grant.id === item.id)).map(item => item.id))); },
    consumed: elapsed,
    canStart: () => !!current && performance.now() < current.expires && elapsed() < (current.budgetMs ?? Infinity),
    unexpired: () => !!current && performance.now() < current.expires,
    start() { if (runningSince === undefined) runningSince = performance.now(); },
    checkpoint, stop,
    clear() { current = runningSince = undefined; },
  };
}
module.exports = { createDesktopMeter };
