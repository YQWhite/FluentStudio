import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { once } from 'node:events';
import WebSocket from 'ws';
import { io } from 'socket.io-client';
import { defaults } from '../shared/model.mjs';
import { createChatDisplay } from '../server/chat-display.mjs';
import { startServer } from '../server/index.mjs';
import { buildBroadcastEventScript } from '../electron/broadcast-files.cjs';
import { createDesktopLanConsole } from '../electron/lan-console.cjs';

const first = '76561198000000001', second = '76561198000000002';
const frame = { round: 5, players: [{ id: first, name: 'Game A', team: 'CT' }, { id: second, name: 'Game B', team: 'T' }] };
const chat = (id, steamId = first, text = '你好，比赛加油！') => ({ type: 'player_chat', id: 'hlae-chat-' + id, steamId, text });

test('chat remains private until selected, resolves HUD names by SteamID, keeps side colors and original order', t => {
  const settings = structuredClone(defaults), events = [];
  settings.library.players = [{ steamId: first, name: 'Pool A' }, { steamId: second, name: 'Pool B' }];
  settings.players[first] = { name: 'HUD A' };
  const engine = createChatDisplay({ settings: () => settings, match: () => frame, publish: value => events.push(value) });
  t.after(() => engine.close());
  const previous = events.length;
  engine.add({ ...chat('one'), name: 'Spoofed name', side: 'T' });
  engine.add(chat('two', second, '<script>alert(1)</script>'));
  engine.add(chat('one'));
  assert.equal(engine.state().messages.length, 2);
  assert.equal(events.length, previous, 'Receiving chat never publishes a window');
  const state = engine.command({ action: 'show', ids: ['hlae-chat-two', 'hlae-chat-one'], duration: 0 });
  assert.deepEqual(state.program.messages.map(message => [message.name, message.side]), [['HUD A', 'CT'], ['Pool B', 'T']]);
  assert.equal(state.program.messages[1].text, '<script>alert(1)</script>');
  assert.equal(state.program.endAt, null);
  settings.players[first].name = 'Updated HUD A';
  assert.equal(engine.state().messages[0].name, 'Updated HUD A');
  assert.throws(() => engine.command({ action: 'show', ids: ['hlae-missing'] }), /过期/);
  assert.throws(() => engine.command({ action: 'show', ids: ['hlae-chat-one', 'hlae-chat-one'] }), /1 至 6/);
  assert.throws(() => engine.command({ action: 'show', ids: ['hlae-chat-one'], duration: -1 }), /时长/);
  engine.command({ action: 'hide' }); assert.equal(events.at(-1), null);
  assert.equal(engine.add(chat('bad-id', 'not-a-steamid')), null);
  assert.equal(engine.add(chat('absent', '76561198000000003')), null);
  assert.equal(engine.add(chat('blank', first, '\u0001 ')), null);
  assert.equal(engine.add(chat('huge', first, 'x'.repeat(513))), null);
});

test('chat automatically retracts, respects output authorization and discards data on account switch', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  let owner = 'one', allowed = true;
  const engine = createChatDisplay({ settings: () => defaults, match: () => frame, identity: () => owner, canOutput: () => allowed });
  t.after(() => engine.close());
  engine.add(chat('timed')); engine.command({ action: 'show', ids: ['hlae-chat-timed'], duration: 3 });
  t.mock.timers.tick(3001); assert.equal(engine.state().program, null);
  engine.command({ action: 'show', ids: ['hlae-chat-timed'], duration: 0 });
  allowed = false; assert.equal(engine.program(), null);
  assert.throws(() => engine.command({ action: 'show', ids: ['hlae-chat-timed'] }), /UI 输出/);
  owner = 'two'; assert.equal(engine.state().messages.length, 0);
  owner = null; assert.equal(engine.add(chat('signed-out')), null);
  assert.throws(() => engine.command({ action: 'hide' }), /登录/);
});

test('the generated HLAE chat hook reaches Studio, publishes only manually and works from a paired phone', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-chat-'));
  const service = await startServer({ port: 0, dataDir: directory });
  const root = 'http://127.0.0.1:' + service.port;
  const lan = createDesktopLanConsole({ readUi: () => '<!doctype html>', getService: () => service, getAccount: () => null });
  const output = io(root, { auth: { scope: 'output' }, forceNew: true });
  let peer;
  t.after(async () => { peer?.terminate(); output.close(); await lan.stop(); await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  await once(output, 'connect');
  const token = (await fs.readFile(path.join(directory, 'gsi-token'), 'utf8')).trim();
  const response = await fetch(root + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    auth: { token }, provider: { appid: 730 }, map: { name: 'de_mirage', round: 4, phase: 'live' },
    round: { phase: 'live' }, allplayers: { [first]: { team: 'CT', name: 'Game A', state: { health: 100 } }, [second]: { team: 'T', name: 'Game B', state: { health: 100 } } },
  }) });
  assert.equal(response.status, 200);
  const hooks = new Map(), deliveries = [];
  vm.runInNewContext(buildBroadcastEventScript({ port: service.port, token }), { mirv: {
    events: { gameEvent: { on: (_key, callback) => hooks.set('event', callback) }, clientFrameStageNotify: { on: (_key, callback) => hooks.set('frame', callback) } },
    message() {}, getEntityFromIndex: index => index === 1 ? { isPlayerController: () => true, getSteamId: () => BigInt(first) } : null,
    async connect_async(url) {
      peer = new WebSocket(url); await once(peer, 'open');
      return { in: { next: () => new Promise(resolve => peer.once('close', () => resolve(null))), drop() {} },
        out: { drop() { peer.terminate(); }, send(payload) { const sent = new Promise((resolve, reject) => peer.send(payload, error => error ? reject(error) : resolve())); deliveries.push(sent); return sent; } } };
    },
  } });
  const outputEvents = []; output.on('chat-display', value => outputEvents.push(value));
  hooks.get('frame')({ curStage: 0, isBefore: true });
  hooks.get('event')({ name: 'player_chat', data: JSON.stringify({ userid: 0, text: '\u0001真的局内文字', teamonly: true }) });
  for (let attempt = 0; !deliveries.length && attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10)); hooks.get('frame')({ curStage: 0, isBefore: true });
  }
  assert.ok(deliveries.length); await Promise.all(deliveries);
  for (let attempt = 0; !service.chatDisplay.state().messages.length && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  const state = await (await fetch(root + '/api/chat-display')).json();
  assert.equal(state.messages[0].text, '真的局内文字'); assert.equal(state.messages[0].teamOnly, true);
  assert.equal(outputEvents.filter(Boolean).length, 0);
  const shown = once(output, 'chat-display');
  const publish = await fetch(root + '/api/chat-display', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'show', ids: [state.messages[0].id], duration: 0 }) });
  assert.equal(publish.status, 200); assert.equal((await shown)[0].messages[0].steamId, first);
  const address = lan.status().addresses[0]?.address;
  if (address) {
    const connection = await lan.start(address);
    assert.equal((await fetch(connection.url + '/api/lan/chat-display')).status, 401);
    const paired = await fetch(connection.url + '/api/lan/pair', { method: 'POST', headers: { Origin: connection.url, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: connection.code }) });
    const cookie = paired.headers.get('set-cookie').split(';')[0];
    const phone = await fetch(connection.url + '/api/lan/chat-display', { headers: { Cookie: cookie } });
    assert.equal((await phone.json()).messages[0].steamId, first);
    const hidden = await fetch(connection.url + '/api/lan/chat-display', { method: 'POST', headers: { Cookie: cookie, Origin: connection.url, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'hide' }) });
    assert.equal(hidden.status, 200); assert.equal((await hidden.json()).program, null);
  }
});
