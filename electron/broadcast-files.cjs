const { broadcastToken } = require('../server/broadcast-events.cjs');

// 按当前 GSI 实例生成击杀与聊天事件脚本。连接信息随安装配置生成，脚本只上报事件。
function buildBroadcastEventScript({ port, token }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9_-]{16,256}$/.test(token))
    throw new Error('击杀脚本缺少当前客户端的 GSI 连接信息');
  const endpoint = JSON.stringify('ws://127.0.0.1:' + port + '/broadcast-events?token=' + broadcastToken(token));
  return `// Fluent Studio - HLAE CS2 broadcast events
const endpoint = ${endpoint};
const hook = 'FluentStudio.BroadcastEvents';
const session = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
let sequence = 0;
let connection, connecting = false, sending = false, reconnectAt = 0;
const queue = [];

function drop(peer) {
  if (connection === peer) {
    connection = undefined;
    reconnectAt = Date.now() + 1500;
  }
  try { peer.in.drop(); } catch {}
  try { peer.out.drop(); } catch {}
}

async function connect() {
  connecting = true;
  try {
    const peer = await mirv.connect_async(endpoint);
    connection = peer;
    while (await peer.in.next() !== null) {
      // This connection only publishes events. It does not accept commands.
    }
    drop(peer);
  } catch {
    if (connection) drop(connection);
    reconnectAt = Date.now() + 1500;
  } finally { connecting = false; }
}

async function send(peer) {
  sending = true;
  try {
    while (connection === peer && queue.length) {
      const next = queue[0];
      if (Date.now() - next.at < 3000) await peer.out.send(next.payload);
      if (queue[0] === next) queue.shift();
    }
  } catch { if (connection === peer) drop(peer); }
  finally { sending = false; }
}

function frame(event) {
  if (event.curStage !== 0 || !event.isBefore) return;
  if (!connection && !connecting && Date.now() >= reconnectAt) void connect();
  if (connection && queue.length && !sending) void send(connection);
}

function steamId(index) {
  if (!Number.isInteger(index) || index < 0 || index >= 65535) return undefined;
  const player = mirv.getEntityFromIndex(index + 1);
  if (!player?.isPlayerController()) return undefined;
  const id = String(player.getSteamId());
  return /^7656119[0-9]{10}$/.test(id) ? id : undefined;
}

function gameEvent(event) {
  if (!['player_death', 'player_chat', 'player_disconnect', 'player_team'].includes(event.name)) return;
  try {
    const data = JSON.parse(event.data);
    if (event.name === 'player_disconnect' || event.name === 'player_team') {
      if (event.name === 'player_team' && data.disconnect !== true && data.disconnect !== 1) return;
      if (data.isbot || data.ever_fully_connected === false) return;
      // Read uint64 from the original JSON before a JS number can lose precision.
      const xuid = /"xuid"\\s*:\\s*"?(7656119[0-9]{10})"?(?=\\s*[,}])/.exec(event.data);
      const id = xuid?.[1] || (typeof data.networkid === 'string' && /^7656119[0-9]{10}$/.test(data.networkid)
        ? data.networkid : steamId(data.userid));
      if (!id) return;
      const payload = JSON.stringify({ type: 'player_disconnect', id: 'hlae-' + session + '-' + ++sequence, steamId: id });
      if (queue.length >= 32) queue.shift();
      queue.push({ at: Date.now(), payload });
      return;
    }
    if (event.name === 'player_chat') {
      const id = steamId(data.userid);
      const text = typeof data.text === 'string' ? data.text.slice(0, 512) : '';
      if (!id || !text.trim()) return;
      const payload = JSON.stringify({ type: 'player_chat', id: 'hlae-' + session + '-' + ++sequence,
        steamId: id, text, teamOnly: data.teamonly === true || data.teamonly === 1 });
      if (queue.length >= 32) queue.shift();
      queue.push({ at: Date.now(), payload });
      return;
    }
    const attackerSteamId = steamId(data.attacker);
    const victimSteamId = steamId(data.userid);
    const assistSteamId = steamId(data.assister);
    const weapon = typeof data.weapon === 'string' ? data.weapon.toLowerCase().replace(/^weapon_/, '') : '';
    if (!attackerSteamId || !victimSteamId || attackerSteamId === victimSteamId || !/^[a-z0-9_]{1,40}$/.test(weapon)) return;
    const flag = value => value === true || value === 1;
    const payload = JSON.stringify({ type: 'player_death', id: 'hlae-' + session + '-' + ++sequence,
      attackerSteamId, victimSteamId, assistSteamId, weapon, headshot: flag(data.headshot),
      wallbang: Number(data.penetrated) > 0, noScope: flag(data.noscope), throughSmoke: flag(data.thrusmoke),
      attackerBlind: flag(data.attackerblind), flashAssist: flag(data.assistedflash), airborne: flag(data.attackerinair) });
    if (queue.length >= 32) queue.shift();
    queue.push({ at: Date.now(), payload });
  } catch {}
}

mirv.events.gameEvent.on(hook, gameEvent);
mirv.events.clientFrameStageNotify.on(hook, frame);
mirv.message('[Fluent Studio] Broadcast event script loaded.\\n');
`;
}

module.exports = { buildBroadcastEventScript };
