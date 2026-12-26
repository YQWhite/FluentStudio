import fs from 'node:fs';
import crypto from 'node:crypto';
import { signClientPayload } from './client-content.mjs';

// Older released renderers inspect these fields. This is a wire adapter, not a plan system.
export function legacyAccountEnvelope(req, res, next) {
  const modern = req.get('X-Fluent-Client') === 'open-source';
  const json = res.json.bind(res);
  res.json = data => {
    if (!data?.openSource || !data.user) return json(data);
    if (modern) { const { usage, policy, ...account } = data; return json(account); }
    return json({ ...data, user: { ...data.user, tier: 'flagship', tierExpiresAt: null }, usage: { ...data.usage, leaseId: 'open-source-compatibility', leaseExpiresAt: Date.now() + 120000 } });
  };
  next();
}
export function pairingIdentityRoutes(app, { cfg }) {
  app.post('/v1/desktop/identity', (req, res) => {
    const { deviceId, role, replayKey } = req.body || {};
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(deviceId || '') || !['main', 'replay'].includes(role)) throw Object.assign(new Error('设备身份无效'), { status: 400 });
    try { if (typeof replayKey !== 'string' || !/^[\w-]{59}$/.test(replayKey) || crypto.createPublicKey({ key: Buffer.from(replayKey, 'base64url'), format: 'der', type: 'spki' }).asymmetricKeyType !== 'x25519') throw new Error(); }
    catch { throw Object.assign(new Error('配对公钥无效'), { status: 400 }); }
    const replayTicket = signClientPayload(cfg, { type: 'fluent-lan-v1', role, device: deviceId, user: req.auth.userId, key: replayKey, expires: Date.now() + 86400000 });
    const publicKey = crypto.createPublicKey(fs.readFileSync(cfg.privatePath)).export({ format: 'pem', type: 'spki' });
    res.set('Cache-Control', 'no-store').json({ replayTicket, publicKey });
  });
}
