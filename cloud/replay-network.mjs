import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import { replayClient, replayCompatibility } from './replay-compatibility.mjs';
import { tx } from './db.mjs';
import { encrypt, decrypt } from './crypto.mjs';

const lifetime = 45000;
const codeLifetime = 5 * 60000;
const id = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const isId = value => typeof value === 'string' && id.test(value);
const addressNumber = ip => ip.split('.').reduce((value, part) => (value << 8) | Number(part), 0);
const sameSubnet = (a, b, mask) => (addressNumber(a) & mask) === (addressNumber(b) & mask);
const privateIp = ip => net.isIPv4(ip) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
const error = (status, message) => Object.assign(new Error(message), { status });

function interfaces(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 24).filter(nic => nic && net.isIPv4(nic.ip) && net.isIPv4(nic.mask) &&
    /^1+0*$/.test((addressNumber(nic.mask) >>> 0).toString(2).padStart(32, '0')));
}

function publicIp(nics, ip) {
  if (!net.isIPv4(ip) || !nics.some(nic => nic.ip === ip)) return;
  if (privateIp(ip) || /^(0\.|127\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|192\.0\.(0|2)\.|198\.(18|19)\.|198\.51\.100\.|203\.0\.113\.)/.test(ip) ||
      Number(ip.split('.')[0]) >= 224) return;
  return ip;
}

// 局域网候选需共享出口地址，并在双方各自的掩码下都属于同一子网。
function lanAddresses(self, peer) {
  if (self.ip !== peer.ip || !self.ip) return [];
  return peer.nics.filter(remote => privateIp(remote.ip) && self.nics.some(local =>
    local.ip !== remote.ip && privateIp(local.ip) &&
    sameSubnet(local.ip, remote.ip, addressNumber(local.mask)) &&
    sameSubnet(local.ip, remote.ip, addressNumber(remote.mask)))).map(nic => nic.ip);
}

export function createReplayRendezvous({ key, now = Date.now, accounts = new Map() }) {
  function prune(time) {
    for (const [user, room] of accounts) {
      for (const role of ['main', 'replay']) if (room[role]?.deadline <= time) delete room[role];
      if (!room.main || !room.replay) room.match = undefined;
      if (!room.main && !room.replay && (!room.attempts || room.attempts.until <= time)) accounts.delete(user);
    }
  }
  // 按账号保留主机和副机的短期在线状态。任一端的实例更换或离线都会使原配对失效。
  return function rendezvous(user, sourceIp, input) {
    const time = now();
    const ticket = input?.ticket, identity = ticket?.payload;
    if (identity?.type !== 'fluent-lan-v1' || identity.user !== user || !['main', 'replay'].includes(identity.role) ||
        !isId(identity.device) || !Number.isSafeInteger(identity.expires) || identity.expires <= time ||
        typeof identity.key !== 'string' || !/^[\w-]{59}$/.test(identity.key) ||
        typeof ticket.signature !== 'string' || !/^[\w+/-]{86}==$/.test(ticket.signature) ||
        !crypto.verify(null, Buffer.from(JSON.stringify(identity)), key, Buffer.from(ticket.signature, 'base64')))
      throw error(403, '请重新获取客户端启动授权');
    const { role, device } = identity;
    const client = replayClient(input.client);
    const { action, instance } = input;
    if (!['status', 'join', 'leave'].includes(action) || !isId(instance))
      throw error(400, '回放配对请求无效');
    prune(time);
    let room = accounts.get(user);
    if (!room) {
      if (action === 'leave') return {};
      if (accounts.size >= 10000) throw error(503, '配对服务繁忙，请稍后重试');
      accounts.set(user, room = {});
    }
    let self = room[role];
    const sameInstance = self?.device === device && self.instance === instance && self.key === identity.key;
    if (action === 'leave') {
      if (sameInstance) { delete room[role]; room.match = undefined; }
      return {};
    }
    if (action === 'join' && role !== 'replay') throw error(400, '请在副机上输入配对码');
    if (!sameInstance) {
      room.match = undefined;
      room[role] = self = { device, instance, key: identity.key };
    }
    self.deadline = time + lifetime;
    self.client = client;
    self.name = typeof input.name === 'string' ? input.name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 48) : '';
    self.nics = interfaces(input.interfaces);
    self.ip = typeof sourceIp === 'string' ? sourceIp.replace(/^::ffff:/i, '') : '';
    self.publicIp = publicIp(self.nics, self.ip);
    if (role === 'main') {
      self.mode = input.mode === 'p2p' ? 'p2p' : 'lan';
      if (!self.code || (!room.match && self.codeUntil <= time)) {
        self.code = String(crypto.randomInt(1000000)).padStart(6, '0');
        self.codeUntil = time + codeLifetime;
      }
    }
    const { main } = room;
    const compatibility = replayCompatibility(main?.client, room.replay?.client);
    if (compatibility.compatible === false) room.match = undefined;
    const lan = main && room.replay ? lanAddresses(room.replay, main) : [];
    const canJoin = main && (main.mode === 'p2p' || lan.length > 0);
    if (action === 'join') {
      if (compatibility.compatible === false) throw error(409, '主端与 Replay 协议不兼容，请更新不兼容的客户端');
      if (!canJoin || input.device !== main.device) throw error(409, '主机已离线，或两台设备不在同一局域网');
      if (!room.attempts || room.attempts.until <= time) room.attempts = { count: 0, until: time + 60000 };
      if (room.attempts.count >= 5) throw error(429, '配对码输错次数过多，请一分钟后重试');
      if (main.codeUntil <= time || typeof input.code !== 'string' || !/^\d{6}$/.test(input.code) ||
          !crypto.timingSafeEqual(Buffer.from(input.code), Buffer.from(main.code))) {
        room.attempts.count++;
        throw error(403, '配对码无效，请核对主机当前显示的六位数字');
      }
      room.match ??= { id: crypto.randomUUID(), secret: 'FLR1-' + crypto.randomBytes(24).toString('base64url') };
    }
    const peer = role === 'main' ? room.replay : main;
    const plan = room.match && peer && {
      id: room.match.id, mode: main.mode, peerDevice: peer.device, peerKey: peer.key, peerName: peer.name, compatibility,
      ...(main.mode === 'lan' ? { addresses: lanAddresses(self, peer) } :
        { secret: room.match.secret, publicBind: self.publicIp, publicPeer: peer.publicIp,
          peerEgress: net.isIPv4(peer.ip) ? peer.ip : undefined }),
    };
    return { code: role === 'main' ? self.code : undefined, plan, compatibility,
      devices: role === 'replay' && canJoin ? [{ id: main.device, name: main.name || '直播主机', mode: main.mode }] : [] };
  };
}

export function createPersistentRendezvous({ db, key, signingKey, now = Date.now }) {
  db.exec('CREATE TABLE IF NOT EXISTS replay_rooms (user_id TEXT PRIMARY KEY REFERENCES users(id), expires_at INTEGER NOT NULL, body TEXT NOT NULL)');
  return (user, sourceIp, input) => tx(db, () => {
    const time = now(); db.prepare('DELETE FROM replay_rooms WHERE expires_at<=?').run(time);
    const stored = db.prepare('SELECT body FROM replay_rooms WHERE user_id=?').get(user);
    if (!stored && db.prepare('SELECT COUNT(*) AS n FROM replay_rooms').get().n >= 10000) throw error(503, '配对服务繁忙，请稍后重试');
    const accounts = new Map(stored ? [[user, JSON.parse(decrypt(key, stored.body))]] : []);
    let result, failure;
    try { result = createReplayRendezvous({ key: signingKey, now, accounts })(user, sourceIp, input); } catch (caught) { failure = caught; }
    const room = accounts.get(user);
    if (room) db.prepare('INSERT INTO replay_rooms(user_id,expires_at,body) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET expires_at=excluded.expires_at,body=excluded.body').run(user, Math.max(room.main?.deadline || 0, room.replay?.deadline || 0, room.attempts?.until || 0), encrypt(key, JSON.stringify(room)));
    else db.prepare('DELETE FROM replay_rooms WHERE user_id=?').run(user);
    return { result, failure }; // Commit failed-code counters before reporting the error.
  });
}
export function replayNetworkRoutes(app, cfg, { db }) {
  const rendezvous = createPersistentRendezvous({ db, key: cfg.key, signingKey: crypto.createPublicKey(fs.readFileSync(cfg.publicPath)) });
  app.post('/v1/desktop/replay-network', (req, res) =>
    { const { result, failure } = rendezvous(req.auth.userId, req.ip, req.body); if (failure) throw failure; res.set('Cache-Control', 'no-store').json(result); });
}
