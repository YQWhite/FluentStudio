const net = require('node:net');
const dgram = require('node:dgram');
const os = require('node:os');
const crypto = require('node:crypto');
const DISCOVERY = 42531;
const CONTROL = 42532;
const MAGIC = 'FLUENT_REPLAY_1';
const LIMIT = 18 * 1024 * 1024;
const b64 = value => Buffer.from(value, 'base64url');
const random = () => crypto.randomBytes(24).toString('base64url');
const privateAddress = ip => /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|169\.254\.)/.test(ip || '') && net.isIPv4(ip);

function verify(identity, message, role, now = Date.now()) {
  const { ticket, nonce } = message || {};
  const payload = ticket?.payload;
  if (!payload || payload.type !== 'fluent-lan-v1' || payload.role !== role ||
      payload.user !== identity.ticket.payload.user || payload.device === undefined ||
      !Number.isSafeInteger(payload.expires) || payload.expires <= now ||
      typeof nonce !== 'string' || !/^[\w-]{32}$/.test(nonce) ||
      typeof payload.key !== 'string' || !crypto.verify(null, Buffer.from(JSON.stringify(payload)), identity.signingKey, b64(ticket.signature || ''))) {
    throw new Error('无法校验配对身份，请确认两台设备登录同一个账号');
  }
  const key = crypto.createPublicKey({ key: b64(payload.key), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'x25519') throw new Error('配对公钥无效');
  return key;
}

function createPeer(socket, { identity, role, selected, onReady, onMessage, onClose }) {
  const outgoing = { ticket: identity.ticket, nonce: random() };
  let bytes = 0, chunks = [], remote, sendKey, receiveKey, sendCounter = 0n, receiveCounter = 0n, ready = false;
  const iv = counter => { const buffer = Buffer.alloc(12); buffer.writeBigUInt64BE(counter, 4); return buffer; };
  function write(object) {
    const text = JSON.stringify(object);
    if (Buffer.byteLength(text) > LIMIT || socket.writableLength > LIMIT) throw new Error('回放控制数据过大');
    socket.write(text + '\n');
  }
  function send(object) {
    if (!sendKey || socket.destroyed) throw new Error('副机尚未完成配对');
    const cipher = crypto.createCipheriv('aes-256-gcm', sendKey, iv(sendCounter++));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(object)), cipher.final(), cipher.getAuthTag()]);
    write(encrypted.toString('base64url'));
  }
  const peer = { send, close: () => socket.destroy(), get remote() { return remote?.ticket.payload; } };
  function consume(text) {
    const value = JSON.parse(text);
    if (!remote) {
      const key = verify(identity, value, role === 'main' ? 'replay' : 'main');
      if (selected && (value.ticket.payload.device !== selected.device || value.ticket.payload.key !== selected.key))
        throw new Error('当前设备与已配对设备不一致');
      remote = value;
      const secret = crypto.diffieHellman({ privateKey: identity.privateKey, publicKey: key });
      const salt = Buffer.concat([b64(role === 'main' ? outgoing.nonce : remote.nonce), b64(role === 'main' ? remote.nonce : outgoing.nonce)]);
      const derive = label => Buffer.from(crypto.hkdfSync('sha256', secret, salt, MAGIC + label, 32));
      sendKey = derive(role);
      receiveKey = derive(role === 'main' ? 'replay' : 'main');
      secret.fill(0);
      send({ type: 'ready', match: selected?.match });
      return;
    }
    if (typeof value !== 'string') throw new Error('回放数据未加密');
    const buffer = b64(value);
    const cipher = crypto.createDecipheriv('aes-256-gcm', receiveKey, iv(receiveCounter++));
    cipher.setAuthTag(buffer.subarray(-16));
    const decoded = JSON.parse(Buffer.concat([cipher.update(buffer.subarray(0, -16)), cipher.final()]).toString('utf8'));
    if (!ready) {
      if (decoded.type !== 'ready' || (selected && decoded.match !== selected.match)) throw new Error('配对握手未完成');
      ready = true;
      clearTimeout(handshake);
      onReady(peer);
    } else onMessage(decoded, peer);
  }
  const handshake = setTimeout(() => socket.destroy(), 5000);
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 4000);
  socket.on('error', () => socket.destroy());
  socket.on('close', () => { clearTimeout(handshake); onClose(peer, ready); });
  socket.on('data', data => {
    try {
      let start = 0;
      for (let end; (end = data.indexOf(10, start)) >= 0; start = end + 1) {
        const part = data.subarray(start, end);
        if (bytes + part.length > (ready ? LIMIT : 8192)) throw new Error('回放控制数据过大');
        const line = chunks.length ? Buffer.concat([...chunks, part]) : part;
        bytes = 0; chunks = [];
        consume(line.toString('utf8'));
      }
      if (start < data.length) { chunks.push(data.subarray(start)); bytes += data.length - start; }
      if (bytes > (ready ? LIMIT : 8192)) throw new Error('回放控制数据过大');
    } catch { socket.destroy(); }
  });
  write(outgoing);
  return peer;
}

function createReplayLan({ role, identity, onState, onMessage, address = '0.0.0.0', discoveryPort = DISCOVERY, controlPort = CONTROL, directHost, selected, addresses }) {
  if (directHost && (!privateAddress(address) || !privateAddress(directHost) || directHost === address))
    throw new Error('远程回放需要两台设备各自的虚拟地址');
  let peer, connected = false, listener, udp, timer, remembered, error = '', wanted = false;
  const connections = new Set();
  const emit = () => onState?.();
  const allowed = ip => directHost ? ip === directHost : privateAddress(ip) && (!selected || addresses?.includes(ip));
  function attach(socket) {
    if (!wanted || !allowed(socket.remoteAddress) || peer || connections.size >= 8) { socket.destroy(); return; }
    const self = identity();
    if (!self) { socket.destroy(); return; }
    connections.add(socket);
    createPeer(socket, {
      identity: self, role, selected,
      onReady(link) {
        if (peer && peer !== link) { link.close(); return; }
        peer = link; connected = true; error = '';
        if (role === 'replay') remembered = socket.remoteAddress;
        emit();
      },
      onMessage(message, link) { if (peer === link) onMessage(message); },
      onClose(link) {
        connections.delete(socket);
        if (peer === link) { peer = undefined; connected = false; emit(); }
      },
    });
  }
  function dial(ip) {
    if (!wanted || connected || !allowed(ip) || connections.size) return;
    const socket = net.createConnection({ host: ip, port: controlPort, family: 4, ...(directHost && { localAddress: address }) });
    connections.add(socket);
    const failed = setTimeout(() => socket.destroy(), 2500);
    socket.on('error', () => {});
    socket.on('close', () => { clearTimeout(failed); connections.delete(socket); });
    socket.once('connect', () => { clearTimeout(failed); connections.delete(socket); attach(socket); });
  }
  function targets() {
    const result = new Set(['255.255.255.255']);
    for (const list of Object.values(os.networkInterfaces())) for (const nic of list || []) {
      if (nic.family !== 'IPv4' || nic.internal || !privateAddress(nic.address)) continue;
      const mask = nic.netmask.split('.').map(Number);
      result.add(nic.address.split('.').map((part, i) => Number(part) | (255 ^ mask[i])).join('.'));
    }
    return result;
  }
  function stop() {
    wanted = false;
    clearInterval(timer); timer = undefined;
    for (const socket of connections) socket.destroy();
    peer?.close(); peer = undefined; connected = false;
    listener?.close(); listener = undefined;
    if (udp) { try { udp.close(); } catch {} udp = undefined; }
    emit();
  }
  // 已指定对端时由副机轮询连接候选地址，未指定对端时才启用局域网广播发现。
  function start() {
    if (wanted || !identity()) return;
    error = ''; wanted = true;
    if (role === 'main') {
      listener = net.createServer(attach);
      listener.on('error', () => { error = (directHost ? '无法绑定虚拟网卡的回放端口 ' : '无法监听回放连接端口 ') + controlPort; emit(); });
      listener.listen(controlPort, address);
    }
    if (directHost || selected) {
      if (role === 'replay') {
        const candidates = directHost ? [directHost] : addresses || [];
        let index = 0;
        const search = () => {
          if (candidates.length && !peer && !connections.size) dial(candidates[index++ % candidates.length]);
        };
        search();
        timer = setInterval(search, 1000);
      }
      emit();
      return;
    }
    udp = dgram.createSocket('udp4');
    const socket = udp;
    socket.on('error', () => { error = '局域网发现端口不可用，可检查防火墙或手动输入主机 IP。'; emit(); });
    if (role === 'main') {
      socket.on('message', (message, remote) => {
        if (wanted && !peer && privateAddress(remote.address) && message.toString() === MAGIC)
          socket.send(MAGIC + ':host', remote.port, remote.address, () => {});
      });
      socket.bind(discoveryPort, address);
    } else {
      socket.on('message', (message, remote) => { if (message.toString() === MAGIC + ':host') dial(remote.address); });
      socket.bind(0, address, () => {
        if (udp !== socket) return;
        socket.setBroadcast(true);
        function search() {
          if (peer || !identity()) return;
          if (remembered) dial(remembered);
          for (const target of targets()) socket.send(MAGIC, discoveryPort, target, () => {});
        }
        search(); timer = setInterval(search, 2000);
      });
    }
    emit();
  }
  return { start, stop, dial(ip) { if (directHost || !privateAddress(ip)) throw new Error('请输入主机的局域网 IPv4 地址'); remembered = ip; dial(ip); },
    status: () => ({ waiting: wanted, paired: connected, error, host: remembered || '' }),
    send(message) { if (!peer) throw new Error('副机尚未配对'); peer.send(message); },
  };
}
module.exports = { createReplayLan };
