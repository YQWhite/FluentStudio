const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function validateAnnouncement(envelope, publicKey) {
  if (!envelope || !envelope.payload || typeof envelope.signature !== 'string' || !crypto.verify(null, Buffer.from(JSON.stringify(envelope.payload)), publicKey, Buffer.from(envelope.signature, 'base64'))) throw new Error('公告签名无效');
  const p = envelope.payload;
  if (typeof p.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(p.id) || !Number.isSafeInteger(p.revision) || p.revision < 1 || typeof p.title !== 'string' || !p.title.trim() || p.title.length > 200 || typeof p.body !== 'string' || p.body.length > 100000 || !Number.isSafeInteger(p.publishedAt) || p.publishedAt > Date.now() + 300000) throw new Error('公告内容格式无效');
  return { id: p.id, revision: p.revision, title: p.title, body: p.body, css: typeof p.css === 'string' ? p.css : '', html: p.html === true, publishedAt: p.publishedAt };
}

function createClientNotices({ apiUrl, publicKey, dataDir, onState = () => {}, fetchImpl = fetch, cloudRequest = null, getAccount = () => null, testOnlyAllowHttp = false }) {
  const origin = new URL(apiUrl);
  if (origin.protocol !== 'https:' && !testOnlyAllowHttp) throw new Error('公告接口必须使用 HTTPS');
  crypto.createPublicKey(publicKey);
  const seenPath = path.join(dataDir, 'announcements-read.json');
  let seen = {}, active = null, announcements = [], unread = false, checked = false, timer, flight, closed = false, scope, generation = 0;
  try { const saved = JSON.parse(fs.readFileSync(seenPath, 'utf8')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) seen = saved; } catch {}
  const getState = () => ({ active, announcements, unread, checked });
  const notify = () => { if (!closed) onState(getState()); };
  const identity = () => cloudRequest ? getAccount()?.user?.id || null : null;
  function reset(accountId) {
    scope = accountId; generation++; flight = null;
    active = null; announcements = []; unread = false; checked = false;
  }
  // 定时轮询和手动检查共用同一个请求。同一公告发布更高修订号后会再次标为未读。
  function check() {
    if (closed) return Promise.resolve(getState());
    const accountId = identity();
    if (scope !== accountId) { reset(accountId); notify(); }
    if (flight) return flight.promise;
    const requestGeneration = generation;
    const current = () => !closed && generation === requestGeneration && accountId === identity();
    const promise = (async () => {
      if (cloudRequest && accountId) {
        const result = await cloudRequest('/v1/client/announcements', undefined, 'GET', AbortSignal.timeout(15000));
        if (!Array.isArray(result?.announcements)) throw new Error('公告响应格式无效');
        const next = Array.isArray(result?.announcements) ? result.announcements.slice(0, 50) : [];
        if (current()) {
          announcements = next;
          active = next[0] || null;
          unread = next.some(item => !item.read);
          notify();
        }
        return getState();
      }
      const response = await fetchImpl(new URL('/v1/client/announcement', origin), { signal: AbortSignal.timeout(15000), redirect: 'error', headers: { Accept: 'application/json' } });
      if (!current()) return getState();
      if (response.status === 204) { active = null; announcements = []; unread = false; notify(); return getState(); }
      if (!response.ok) throw new Error('暂时无法读取公告');
      const raw = await response.text(); if (Buffer.byteLength(raw) > 512000) throw new Error('公告内容过大');
      const next = validateAnnouncement(JSON.parse(raw), publicKey);
      if (current()) { next.read = Number(seen[next.id] || 0) >= next.revision; active = next; announcements = [next]; unread = !next.read; notify(); }
      return getState();
    })().finally(() => { if (current()) { flight = null; checked = true; notify(); } }).then(() => getState());
    flight = { promise, generation: requestGeneration };
    return promise;
  }
  async function dismiss(id = active?.id) {
    if (cloudRequest && getAccount()?.user?.id && id) {
      const accountId = identity();
      await cloudRequest(`/v1/client/announcements/${encodeURIComponent(id)}/read`, {}, 'POST', AbortSignal.timeout(15000));
      if (accountId !== identity() || closed) return getState();
      announcements = announcements.map(item => item.id === id ? { ...item, read: true } : item);
      active = announcements[0] || null; unread = announcements.some(item => !item.read); notify();
      // 不能复用点击“已读”之前发出的轮询，否则旧结果会把刚读过的公告重新显示。
      generation++; flight = null;
      return check().catch(() => getState());
    }
    if (active) {
      const next = { ...seen, [active.id]: active.revision };
      const entries = Object.entries(next).slice(-200);
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${seenPath}.tmp`; fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(entries)), { mode: 0o600 }); fs.renameSync(tmp, seenPath);
      seen = Object.fromEntries(entries);
      active = { ...active, read: true }; announcements = [active];
    }
    unread = false; notify(); return getState();
  }
  async function claim(id = active?.id) {
    if (!cloudRequest || !getAccount()?.user?.id || !id) throw new Error('领取身份需要登录账号');
    const result = await cloudRequest(`/v1/client/announcements/${encodeURIComponent(id)}/claim`, {}, 'POST');
    await check();
    return result;
  }
  return { getState, check, dismiss, claim, accountChanged() { reset(identity()); notify(); return check(); }, start() { if (timer) return; void check().catch(() => {}); timer = setInterval(() => { void check().catch(() => {}); }, 60000); timer.unref?.(); }, close() { closed = true; generation++; clearInterval(timer); } };
}
module.exports = { createClientNotices, validateAnnouncement };
