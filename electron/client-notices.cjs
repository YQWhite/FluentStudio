const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function validateAnnouncement(envelope, publicKey) {
  if (!envelope || !envelope.payload || typeof envelope.signature !== 'string' || !crypto.verify(null, Buffer.from(JSON.stringify(envelope.payload)), publicKey, Buffer.from(envelope.signature, 'base64'))) throw new Error('公告签名无效');
  const p = envelope.payload;
  if (typeof p.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(p.id) || !Number.isSafeInteger(p.revision) || p.revision < 1 || typeof p.title !== 'string' || !p.title.trim() || p.title.length > 200 || typeof p.body !== 'string' || p.body.length > 20000 || !Number.isSafeInteger(p.publishedAt) || p.publishedAt > Date.now() + 300000) throw new Error('公告内容格式无效');
  return { id: p.id, revision: p.revision, title: p.title, body: p.body, css: typeof p.css === 'string' ? p.css : '', html: p.html === true, publishedAt: p.publishedAt };
}

function createClientNotices({ apiUrl, publicKey, dataDir, onState = () => {}, fetchImpl = fetch, cloudRequest = null, getAccount = () => null, testOnlyAllowHttp = false }) {
  const origin = new URL(apiUrl);
  if (origin.protocol !== 'https:' && !testOnlyAllowHttp) throw new Error('公告接口必须使用 HTTPS');
  crypto.createPublicKey(publicKey);
  const seenPath = path.join(dataDir, 'announcements-read.json');
  let seen = {}, active = null, announcements = [], unread = false, checked = false, timer, flight, closed = false;
  try { const saved = JSON.parse(fs.readFileSync(seenPath, 'utf8')); if (saved && typeof saved === 'object' && !Array.isArray(saved)) seen = saved; } catch {}
  const getState = () => ({ active, announcements, unread, checked });
  const notify = () => { if (!closed) onState(getState()); };
  // 定时轮询和手动检查共用同一个请求。同一公告发布更高修订号后会再次标为未读。
  function check() {
    if (closed) return Promise.resolve(getState());
    if (flight) return flight;
    flight = (async () => {
      const account = getAccount();
      if (cloudRequest && account?.user?.id) {
        const result = await cloudRequest('/v1/client/announcements');
        const next = Array.isArray(result?.announcements) ? result.announcements.slice(0, 50) : [];
        if (!closed) {
          announcements = next;
          active = next[0] || null;
          unread = next.some(item => !item.read);
          notify();
        }
        return getState();
      }
      const response = await fetchImpl(new URL('/v1/client/announcement', origin), { signal: AbortSignal.timeout(15000), redirect: 'error', headers: { Accept: 'application/json' } });
      if (response.status === 204) { active = null; announcements = []; unread = false; notify(); return getState(); }
      if (!response.ok) throw new Error('暂时无法读取公告');
      const raw = await response.text(); if (Buffer.byteLength(raw) > 65536) throw new Error('公告内容过大');
      const next = validateAnnouncement(JSON.parse(raw), publicKey);
      if (!closed) { active = next; announcements = [next]; unread = Number(seen[next.id] || 0) < next.revision; notify(); }
      return getState();
    })().finally(() => { flight = null; checked = true; notify(); });
    return flight.then(() => getState());
  }
  async function dismiss(id = active?.id) {
    if (cloudRequest && getAccount()?.user?.id && id) {
      await cloudRequest(`/v1/client/announcements/${encodeURIComponent(id)}/read`, {}, 'POST');
      return check();
    }
    if (active) {
      const next = { ...seen, [active.id]: active.revision };
      const entries = Object.entries(next).slice(-200);
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${seenPath}.tmp`; fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(entries)), { mode: 0o600 }); fs.renameSync(tmp, seenPath);
      seen = Object.fromEntries(entries);
    }
    unread = false; notify(); return getState();
  }
  async function claim(id = active?.id) {
    if (!cloudRequest || !getAccount()?.user?.id || !id) throw new Error('领取身份需要登录账号');
    const result = await cloudRequest(`/v1/client/announcements/${encodeURIComponent(id)}/claim`, {}, 'POST');
    await check();
    return result;
  }
  return { getState, check, dismiss, claim, start() { if (timer) return; void check().catch(() => {}); timer = setInterval(() => { void check().catch(() => {}); }, 60000); timer.unref?.(); }, close() { closed = true; clearInterval(timer); } };
}
module.exports = { createClientNotices, validateAnnouncement };
