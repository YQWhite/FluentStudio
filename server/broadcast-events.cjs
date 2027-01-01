const { createHash, timingSafeEqual } = require('node:crypto');
const { WebSocketServer } = require('ws');

function broadcastToken(gsiToken) {
  return createHash('sha256').update('fluent-hlae-v1:' + gsiToken).digest('hex');
}

// 通过 HTTP upgrade 接收本机 HLAE 的击杀与聊天事件。
function receiveBroadcastEvents(server, gsiToken, onEvent) {
  const token = Buffer.from(broadcastToken(gsiToken));
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  let lastEventAt = 0;
  function upgrade(request, socket, head) {
    if (!request.url?.startsWith('/broadcast-events')) return;
    let endpoint;
    try { endpoint = new URL(request.url, 'http://127.0.0.1'); }
    catch { socket.destroy(); return; }
    const supplied = Buffer.from(endpoint.searchParams.get('token') || '');
    if (endpoint.pathname !== '/broadcast-events' || request.socket.remoteAddress !== '127.0.0.1' ||
        request.headers.origin || supplied.length !== token.length || !timingSafeEqual(token, supplied) ||
        sockets.clients.size >= 2) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, peer => {
      peer.on('error', () => {});
      let hits = 0, windowStarted = Date.now();
      peer.on('message', (bytes, binary) => {
        const now = Date.now();
        if (now - windowStarted >= 1000) {
          windowStarted = now;
          hits = 0;
        }
        if (binary || ++hits > 32) return;
        try {
          const event = JSON.parse(bytes);
          if (!['player_death', 'player_chat', 'player_disconnect'].includes(event?.type) || typeof event.id !== 'string' || !/^hlae-[a-z0-9-]{1,76}$/.test(event.id)) return;
          lastEventAt = now;
          onEvent(event);
        } catch { /* An invalid or stale event is ignored. */ }
      });
    });
  }
  server.on('upgrade', upgrade);
  const close = () => {
    server.off('upgrade', upgrade);
    for (const peer of sockets.clients) peer.terminate();
    sockets.close();
  };
  close.snapshot = () => ({ connected: [...sockets.clients].some(peer => peer.readyState === 1), lastEventAt });
  return close;
}

module.exports = { broadcastToken, receiveBroadcastEvents };
