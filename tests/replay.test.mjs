import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import dgram from 'node:dgram';
import { setTimeout as sleep } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import { defaults } from '../shared/model.mjs';
import { createReplayController, replayTiming } from '../electron/replay-controller.cjs';
import { createReplayLan } from '../electron/replay-lan.cjs';
import { newPairingCode, pairNetwork, ndiExternalSource } from '../electron/replay-p2p.cjs';
import { createDesktopLanConsole } from '../electron/lan-console.cjs';
import { startServer } from '../server/index.mjs';

const keys = crypto.generateKeyPairSync('ed25519');
// 两端的票据由同一个测试签名方签发，每台设备仍有独立密钥。
function identity(role, user = 'fixture') {
  const pair = crypto.generateKeyPairSync('x25519');
  const payload = { type: 'fluent-lan-v1', role, device: crypto.randomUUID(), user,
    key: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), expires: Date.now() + 60000 };
  return { privateKey: pair.privateKey, signingKey: keys.publicKey,
    ticket: { payload, signature: crypto.sign(null, Buffer.from(JSON.stringify(payload)), keys.privateKey).toString('base64') } };
}
// 先向系统申请这次测试用的 TCP 和 UDP 端口，避免与本机导播台冲突。
async function ports() {
  const tcp = net.createServer(), udp = dgram.createSocket('udp4');
  await Promise.all([new Promise(resolve => tcp.listen(0, '127.0.0.1', resolve)), new Promise(resolve => udp.bind(0, '127.0.0.1', resolve))]);
  const result = { address: '127.0.0.1', controlPort: tcp.address().port, discoveryPort: udp.address().port };
  await Promise.all([new Promise(resolve => tcp.close(resolve)), new Promise(resolve => udp.close(resolve))]);
  return result;
}
async function until(check, label) {
  for (let i = 0; i < 160; i++) { if (await check()) return; await sleep(30); }
  assert.fail(label);
}
const A = '76561198000000001', B = '76561198000000002';

test('OBS disconnect recovery retains replay until safe return, preserves manual scenes and releases a replay only once', async t => {
  const options = await ports(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-replay-recovery-'));
  const mainIdentity = identity('main'), replayIdentity = identity('replay');
  const config = structuredClone(defaults);
  const service = { port: 0, replayEvents: new EventEmitter(), hasRecentLiveInput: () => false,
    getSettings: () => config, getDefaultUserConfiguration: () => structuredClone(defaults) };
  let event, scene = 'Original live', saved = '', connected = true, stopCount = 0, returnCount = 0, playId;
  const main = createReplayController({ role: 'main', dataDir: dir, identity: () => mainIdentity, service, autoDiscover: false,
    lanOptions: options, launcher: (_binary, onEvent) => {
      event = onEvent;
      return { async call(action, data) {
        if (action === 'connect') { connected = true; return {}; }
        if (!connected) throw new Error('OBS disconnected');
        if (action === 'switch') { saved = scene; scene = 'Replay'; return { returnScene: saved }; }
        if (action === 'inspect-main') return { replay: scene === 'Replay', scene };
        if (action === 'return') { returnCount++; await sleep(15); if (scene === 'Replay') scene = data.returnScene || saved; }
      }, close() {} };
    } });
  const replay = createReplayLan({ ...options, role: 'replay', identity: () => replayIdentity, onMessage(message) {
    if (message.type !== 'command') return;
    if (message.action === 'stop') stopCount++;
    if (message.action === 'play-timeline') playId = message.id;
    replay.send({ type: 'response', id: message.id, ok: true, data: { durationMs: 10000, kills: [] } });
  } });
  t.after(async () => { await main.close(); replay.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  await main.invoke('wait'); replay.start(); replay.dial('127.0.0.1');
  await until(() => main.state().paired && replay.status().paired, 'replay not paired');
  replay.send({ type: 'status', ready: true, transport: true });
  const clip = crypto.randomUUID(); replay.send({ type: 'clip', clip: { id: clip, player: 'Player' } });
  await until(() => main.state().peerReady && main.state().clips.length, 'replay not ready');
  await main.invoke('setup');
  await main.invoke('play', { id: clip });
  for (let i = 0; i < 100; i++) replay.send({ type: 'clock', id: playId, durationMs: 10000, positionMs: i * 10, rate: i % 2 ? .5 : 1 });
  await until(() => main.state().transport.positionMs === 990, 'playback clock did not update');
  assert.equal(main.diagnostics().timers, 1, 'Rescheduling playback holds only its current timer.');
  connected = false; event('disconnected');
  assert.equal(main.diagnostics().timers, 0);
  await main.invoke('stop');
  assert.equal(main.state().playing, true); assert.equal(main.state().recoveryRequired, true); assert.equal(stopCount, 0);
  await assert.rejects(main.invoke('disconnect'), /恢复直播/);
  await main.invoke('reconnect-obs');
  assert.equal(scene, 'Replay'); assert.equal(stopCount, 0, 'Reconnection alone cannot cut off a visible replay.');
  await Promise.all([main.invoke('stop'), main.invoke('stop'), main.invoke('stop')]);
  assert.equal(scene, 'Original live'); assert.equal(stopCount, 1); assert.equal(returnCount, 1);
  assert.equal(main.state().playing, false); assert.equal(main.diagnostics().timers, 0);

  await main.invoke('play', { id: clip }); connected = false; event('disconnected');
  scene = 'Manual live';
  await main.invoke('reconnect-obs');
  assert.equal(scene, 'Manual live'); assert.equal(main.state().playing, false); assert.equal(stopCount, 2);
  await main.invoke('play', { id: clip }); connected = false; event('disconnected');
  scene = 'Operator restored live';
  await main.invoke('confirm-live');
  assert.equal(scene, 'Operator restored live'); assert.equal(stopCount, 3); assert.equal(main.state().playing, false);
});
function frame(token, observed, kills, round = 5, phase = 'live', otherKills = 0) {
  return { auth: { token }, provider: { appid: 730 }, map: { name: 'de_nuke', phase: 'live', round, team_ct: { score: 3 }, team_t: { score: 2 } },
    round: { phase }, player: { steamid: observed },
    allplayers: {
      [A]: { observer_slot: 0, name: 'Player A', team: 'CT', state: { health: 100, round_kills: otherKills } },
      [B]: { observer_slot: 1, name: 'Player B', team: 'T', state: { health: 100, round_kills: kills } },
    } };
}

test('2流时间差只移动录制触发时刻，保留相同击杀前后窗口', () => {
  assert.deepEqual(replayTiming({ gotvDelay: 7.5, pre: 3, post: 2 }, 100000), { due: 107500, save: 109500, tailMs: 5000 });
  assert.deepEqual(replayTiming({ gotvDelay: 0, pre: 3, post: 2 }, 100000), { due: 100000, save: 102000, tailMs: 5000 });
});

test('same-account encrypted connection rejects another account and a second incoming device', async () => {
  const options = await ports();
  const mainIdentity = identity('main'), replayIdentity = identity('replay'), stranger = identity('replay', 'other');
  const goodData = [];
  const main = createReplayLan({ ...options, role: 'main', identity: () => mainIdentity, onMessage: () => {} });
  const wrong = createReplayLan({ ...options, role: 'replay', identity: () => stranger, onMessage: () => {} });
  const good = createReplayLan({ ...options, role: 'replay', identity: () => replayIdentity, onMessage: value => goodData.push(value) });
  const second = createReplayLan({ ...options, role: 'replay', identity: () => identity('replay'), onMessage: () => {} });
  try {
    main.start(); wrong.start(); wrong.dial('127.0.0.1'); await sleep(180);
    assert.equal(main.status().paired, false); wrong.stop();
    good.start(); good.dial('127.0.0.1');
    await until(() => good.status().paired && main.status().paired, 'peer was not paired');
    main.send({ type: 'fixture', payload: 42 });
    await until(() => goodData.length > 0, 'encrypted message was not delivered');
    assert.deepEqual(goodData, [{ type: 'fixture', payload: 42 }]);
    second.start(); second.dial('127.0.0.1'); await sleep(200);
    assert.equal(second.status().paired, false);
    assert.equal(main.status().paired, true);
  } finally { second.stop(); good.stop(); wrong.stop(); main.stop(); }
});

test('direct-only replay accepts the overlay peer without advertising on the LAN', async () => {
  const options = await ports();
  const mainIdentity = identity('main'), replayIdentity = identity('replay'), delivered = [];
  const main = createReplayLan({ ...options, role: 'main', identity: () => mainIdentity, directHost: '127.0.0.2', onMessage: () => {} });
  const notOverlay = createReplayLan({ ...options, role: 'replay', identity: () => replayIdentity, onMessage: () => {} });
  const replay = createReplayLan({ ...options, address: '127.0.0.2', directHost: '127.0.0.1',
    role: 'replay', identity: () => replayIdentity, onMessage: value => delivered.push(value) });
  // An occupied discovery port would fail to bind if direct mode still used broadcast.
  const originalDiscovery = dgram.createSocket('udp4');
  await new Promise(resolve => originalDiscovery.bind(options.discoveryPort, options.address, resolve));
  try {
    main.start();
    notOverlay.start();
    notOverlay.dial(options.address);
    await sleep(200);
    assert.equal(main.status().paired, false);
    assert.equal(main.status().error, '');
    notOverlay.stop();
    replay.start();
    await until(() => main.status().paired && replay.status().paired, 'overlay handshake failed');
    main.send({ type: 'fixture', value: 'via overlay' });
    await until(() => delivered.length, 'overlay message not delivered');
    assert.deepEqual(delivered, [{ type: 'fixture', value: 'via overlay' }]);
  } finally { main.stop(); notOverlay.stop(); replay.stop(); originalDiscovery.close(); }
});

test('paired LAN control accepts only the selected device and current pairing', async () => {
  const options = await ports();
  const mainIdentity = identity('main'), replayIdentity = identity('replay'), anotherReplay = identity('replay');
  const match = crypto.randomUUID();
  const selected = (peer, link = match) => ({ device: peer.ticket.payload.device, key: peer.ticket.payload.key, match: link });
  const shared = { ...options, addresses: ['127.0.0.1'], onMessage() {} };
  const main = createReplayLan({ ...shared, role: 'main', identity: () => mainIdentity, selected: selected(replayIdentity) });
  const replay = (self, link) => createReplayLan({ ...shared, role: 'replay', identity: () => self, selected: selected(mainIdentity, link) });
  const unselected = replay(anotherReplay);
  const stale = replay(replayIdentity, crypto.randomUUID());
  const paired = replay(replayIdentity);
  const occupiedDiscovery = dgram.createSocket('udp4');
  await new Promise(resolve => occupiedDiscovery.bind(options.discoveryPort, options.address, resolve));
  try {
    main.start();
    unselected.start();
    await sleep(170);
    assert.equal(main.status().paired, false);
    unselected.stop();
    stale.start();
    await sleep(170);
    assert.equal(main.status().paired, false);
    assert.equal(stale.status().paired, false);
    stale.stop();
    paired.start();
    await until(() => main.status().paired && paired.status().paired, 'selected LAN peer did not connect');
    assert.equal(main.status().error, '');
  } finally {
    main.stop(); paired.stop(); stale.stop(); unselected.stop(); occupiedDiscovery.close();
  }
});

test('remote pair assigns matching peer addresses and leaves unrelated NDI sources intact', () => {
  const code = newPairingCode();
  const main = pairNetwork(code, 'main'), replay = pairNetwork(code, 'replay');
  assert.equal(main.name, replay.name);
  assert.equal(main.ip, replay.peer);
  assert.equal(main.peer, replay.ip);
  assert.notEqual(main.secret, pairNetwork(newPairingCode(), 'main').secret);
  assert.throws(() => pairNetwork('not a code', 'replay'), /配对码/);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-ndi-'));
  const file = path.join(folder, 'ndi-config.v1.json');
  try {
    const original = { ndi: { networks: { ips: '192.168.1.5', discovery: '192.168.1.8' }, groups: { receive: 'Public' } } };
    fs.writeFileSync(file, JSON.stringify(original));
    assert.equal(ndiExternalSource(file, main.peer, true), true);
    assert.equal(ndiExternalSource(file, main.peer, true), false);
    assert.ok(JSON.parse(fs.readFileSync(file)).ndi.networks.ips.includes(main.peer));
    assert.equal(ndiExternalSource(file, main.peer, false), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), original);
  } finally { fs.rmSync(file, { force: true }); fs.rmdirSync(folder); }
});

test('main watches A while replay captures two kills from B, skips a conflicting POV, and restores OBS', async () => {
  const options = await ports();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-replay-'));
  const mainDir = path.join(dir, 'main'), subDir = path.join(dir, 'sub');
  let main;
  const mainService = await startServer({
    port: 0,
    dataDir: mainDir,
    readReplayPackageSettings: () => main.getPortableSettings(),
    applyReplayPackageSettings: settings => main.applyPortableSettings(settings),
  });
  const subService = await startServer({ port: 0, dataDir: subDir, replayOnly: true });
  const calls = [], clipId = crypto.randomUUID();
  let subEvent;
  const launcher = role => (_binary, onEvent) => {
    if (role === 'replay') subEvent = onEvent;
    return { async call(action, data) {
      calls.push({ role, action, data, at: Date.now() });
      if (action === 'spectate') return true;
      if (action === 'save') return { clip: clipId };
      if (action === 'prepare') return { durationMs: 5000 };
    }, close() {} };
  };
  function make(role, service, dataDir) {
    const self = identity(role);
    return createReplayController({ role, service, dataDir, identity: () => self, isOnAir: () => true,
      launcher: launcher(role), lanOptions: options, autoDiscover: false });
  }
  main = make('main', mainService, mainDir);
  const sub = make('replay', subService, subDir);
  async function gsi(service, dataDir, observed, kills, round, phase, otherKills) {
    const token = fs.readFileSync(path.join(dataDir, 'gsi-token'), 'utf8');
    const resp = await fetch('http://127.0.0.1:' + service.port + '/gsi', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(frame(token, observed, kills, round, phase, otherKills)),
    });
    assert.equal(resp.status, 200);
  }
  try {
    const configRoute = 'http://127.0.0.1:' + mainService.port + '/api/config';
    await main.invoke('save-config', { gotvDelay: 2, pre: 1, post: 1, ndiName: 'Source machine', retentionRounds: 3 });
    const exported = await fetch(configRoute + '/export');
    assert.equal(exported.status, 200);
    const archive = await exported.arrayBuffer();
    await main.invoke('save-config', { gotvDelay: 7, pre: 3, post: 2, ndiName: 'Destination machine' });
    const imported = await fetch(configRoute + '/import', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: archive,
    });
    assert.equal(imported.status, 200, await imported.text());
    assert.deepEqual(main.state().config, { gotvDelay: 2, pre: 1, post: 1, ndiName: 'Destination machine', retentionRounds: 3 });
    await main.invoke('save-config', { ...main.state().config, ndiName: '' });
    await main.invoke('wait');
    await sub.invoke('discover', { host: '127.0.0.1' });
    await until(() => sub.state().synchronized, 'main settings were not pushed');
    const edited = await fetch('http://127.0.0.1:' + subService.port + '/api/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{ "event": "should not change" }',
    });
    assert.equal(edited.status, 403);
    await sub.invoke('setup');
    await until(() => main.state().peerReady, 'main did not see recording readiness');
    await main.invoke('setup');
    await gsi(mainService, mainDir, A, 0);
    await gsi(subService, subDir, A, 0);
    const first = Date.now();
    await gsi(mainService, mainDir, A, 1);
    await sleep(200);
    await gsi(mainService, mainDir, A, 1, 5, 'live', 1);
    await sleep(300);
    await gsi(mainService, mainDir, A, 2, 6, 'over', 1);
    await until(() => calls.some(call => call.action === 'spectate'), 'the unseen killer was not selected');
    assert.equal(calls.find(call => call.action === 'spectate').data.slot, 2);
    await gsi(subService, subDir, B, 0);
    await sleep(Math.max(0, first + 1930 - Date.now()));
    await gsi(subService, subDir, B, 1);
    await sleep(200);
    await gsi(subService, subDir, B, 1, 5, 'live', 1);
    await sleep(300);
    await gsi(subService, subDir, B, 2, 6, 'over', 1);
    assert.equal(calls.some(call => call.action === 'save'), false);
    await until(() => main.state().clips.length === 1, 'saved clip was not offered');
    await until(() => main.state().latestRecordedRound?.count === 1, 'delayed final save did not complete its round');
    assert.equal(main.state().latestRecordedRound.label, 'de_nuke:6');
    assert.equal(main.state().clips[0].player, 'Player B');
    assert.equal(main.state().clips[0].confirmed, true);
    assert.equal(main.state().clips[0].count, 2);
    assert.equal(calls.filter(call => call.action === 'save').length, 1);
    assert.deepEqual(calls.filter(call => call.action === 'spectate').map(call => call.data.slot), [2]);
    assert.ok(calls.find(call => call.action === 'save').at - first >= 4400);
    await main.invoke('play-last-round');
    assert.deepEqual(calls.filter(call => ['prepare', 'switch', 'play'].includes(call.action)).map(call => [call.role, call.action]),
      [['replay', 'prepare'], ['main', 'switch'], ['replay', 'play']]);
    subEvent('ended');
    await until(() => calls.some(call => call.action === 'return') && calls.some(call => call.action === 'restore'), 'OBS did not return to live scenes');
  } finally {
    await main.close(); await sub.close(); await mainService.close(); await subService.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('latest recorded round stays selectable while the next round saves, then plays its clips in order with one OBS scene switch', async () => {
  const options = await ports();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-replay-round-'));
  const service = await startServer({ port: 0, dataDir: dir });
  const mainIdentity = identity('main'), replayIdentity = identity('replay');
  const obsActions = [], commands = [];
  const main = createReplayController({ role: 'main', service, dataDir: dir, identity: () => mainIdentity, isOnAir: () => true,
    launcher: () => ({ async call(action) { obsActions.push(action); }, close() {} }),
    lanOptions: options, autoDiscover: false });
  const replay = createReplayLan({ ...options, role: 'replay', identity: () => replayIdentity, onMessage(value) {
    if (value.type !== 'command') return;
    commands.push(value);
    replay.send({ type: 'response', id: value.id, ok: true, data: { durationMs: 6000 } });
  } });
  const firstRound = crypto.randomUUID(), nextRound = crypto.randomUUID(), olderRound = crypto.randomUUID();
  const phone = createDesktopLanConsole({
    readUi: () => '<!doctype html>', getAccount: () => null,
    getReplay: () => main, getUpdatePhase: () => 'idle',
  });
  let before, first, second;
  function addClip(id, roundNo, order) {
    const clip = { id: crypto.randomUUID(), roundId: id, round: 'de_nuke:' + roundNo, roundOrder: order, player: 'Fixture', confirmed: true };
    replay.send({ type: 'clip', clip });
    return clip.id;
  }
  function finish(id) { replay.send({ type: 'round-recorded', id }); }
  const count = action => commands.filter(command => command.action === action).length;
  try {
    await main.invoke('wait');
    replay.start(); replay.dial('127.0.0.1');
    await until(() => replay.status().paired && main.state().paired, 'not paired');
    replay.send({ type: 'status', ready: true, roundReplay: true, ndiName: 'Fixture NDI' });
    await main.invoke('setup');
    before = addClip(firstRound, 6, 2);
    finish(firstRound);
    await until(() => main.state().latestRecordedRound?.id === firstRound, 'round 6 was not ready');
    first = addClip(nextRound, 7, 3);
    await until(() => main.state().clips[0]?.id === first, 'round 7 first clip did not arrive');
    assert.equal(main.state().latestRecordedRound.id, firstRound);

    second = addClip(nextRound, 7, 3);
    finish(nextRound);
    addClip(olderRound, 5, 1);
    finish(olderRound);
    await until(() => main.state().clips.length === 4, 'round clips did not arrive');
    assert.deepEqual(main.state().latestRecordedRound, { id: nextRound, label: 'de_nuke:7', order: 3, count: 2 });
    const ongoing = addClip(crypto.randomUUID(), 8, 4);
    await until(() => main.state().clips[0]?.id === ongoing, 'round 8 clip did not arrive');
    const address = phone.status().addresses[0]?.address;
    if (address) {
      const { url, code } = await phone.start(address);
      const headers = { 'Content-Type': 'application/json', Origin: url };
      const post = (route, body) => fetch(`${url}/api/lan/${route}`, {
        method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(2000),
      });
      const paired = await post('pair', { code });
      assert.equal(paired.status, 204);
      headers.Cookie = paired.headers.get('set-cookie').split(';')[0];
      const snapshot = await (await fetch(`${url}/api/lan/replay`, { headers })).json();
      assert.equal(snapshot.latestRecordedRound.id, nextRound);
      const intentId = crypto.randomBytes(16).toString('hex');
      const receipt = await (await post('replay', { action: 'play-last-round', intentId })).json();
      assert.deepEqual(receipt, { intentId, status: 'pending' });
      await until(async () => {
        const status = await (await post('replay', { action: 'intent-status', intentId })).json();
        assert.ok(['pending', 'succeeded'].includes(status.status), JSON.stringify(status));
        return status.status === 'succeeded';
      }, 'LAN replay start did not complete');
    } else await main.invoke('play-last-round');
    const start = commands.find(command => command.action === 'play');
    assert.ok(start);
    assert.equal(commands[0].clip, first);
    assert.equal(commands[0].sequence, true);
    replay.send({ type: 'ended', id: start.id });
    await until(() => count('play') === 2, 'did not advance to the second clip');
    assert.deepEqual(commands.filter(command => command.action === 'prepare').map(command => command.clip), [first, second]);
    assert.equal(obsActions.filter(action => action === 'switch').length, 1);
    assert.equal(obsActions.includes('return'), false);
    replay.send({ type: 'ended', id: start.id });
    await sleep(80);
    assert.equal(main.state().playing, true, 'an earlier completion interrupted playback');
    replay.send({ type: 'ended', id: commands.filter(command => command.action === 'play').at(-1).id });
    await until(() => count('stop') === 1 && !main.state().playing, 'round playback did not return to live');
    assert.equal(obsActions.filter(action => action === 'return').length, 1);
    assert.ok(!commands.some(command => command.clip === before || command.clip === ongoing));
  } finally {
    await phone.stop();
    await main.close(); replay.stop(); await service.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay covers a rapid trade, drops an overlapping POV, and prepares the saved round before clicking play', async () => {
  const options = await ports();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-replay-trade-'));
  const mainService = await startServer({ port: 0, dataDir: path.join(dir, 'main') });
  const replayService = await startServer({ port: 0, dataDir: path.join(dir, 'sub'), replayOnly: true });
  const calls = [], preprocessed = [], joins = [];
  let playerUrl, revision, timer, releaseReturn, releaseSwitch, failReturn = false;
  const forRole = role => {
    const sub = role === 'replay', self = identity(role);
    return createReplayController({
      role, dataDir: path.join(dir, sub ? 'sub' : 'main'), service: sub ? replayService : mainService,
      identity: () => self, isOnAir: () => true, lanOptions: options, autoDiscover: false,
      ...(!sub && { prepareStinger: async () => 'test-stinger.webm' }),
      ...(sub && { ffmpeg: 'fixture', ffprobe: 'fixture', encodeMedia: {
        async encodeReplay({ segments, output }) {
          preprocessed.push(...segments);
          fs.writeFileSync(output, 'test media');
          return segments.map(clip => clip.tailMs);
        },
        async joinReplay({ segments, output }) {
          joins.push(segments);
          fs.writeFileSync(output, 'joined media');
          return segments.map(clip => clip.durationMs);
        },
      } }),
      launcher: () => ({ async call(action, data) {
        calls.push({ role, action, data });
        if (action === 'setup-replay') playerUrl = data.playerUrl;
        if (action === 'return') {
          if (failReturn) throw new Error('OBS return failed');
          if (releaseReturn) await new Promise(resolve => { releaseReturn = resolve; });
        }
        if (action === 'switch') {
          if (releaseSwitch) await new Promise(resolve => { releaseSwitch = resolve; });
          return { transition: true };
        }
        if (action === 'save') {
          const clip = crypto.randomUUID(), file = path.join(data.folder, clip + '.mkv');
          fs.mkdirSync(data.folder, { recursive: true });
          fs.writeFileSync(file, 'OBS fixture');
          return { clip, file };
        }
        if (action === 'spectate') return true;
      }, close() {} }),
    });
  };
  const main = forRole('main'), sub = forRole('replay');
  const C = '76561198000000003';
  function packet(service, observed, a, b, c, over = false) {
    service.replayEvents.emit('frame', { map: 'de_nuke', round: 12, mapPhase: 'live',
      phase: over ? 'over' : 'live', roundState: over ? 'over' : 'live', observed,
      players: [A, B, C].map((id, index) => ({ id, name: 'ABC'[index], slot: index, roundKills: [a,b,c][index] })) });
  }
  async function clock() {
    const response = await fetch(playerUrl + '/clock', {
      method: 'POST', body: JSON.stringify({ revision, state: 'ready', positionMs: 0, durationMs: null }),
    });
    ({ revision } = await response.json());
  }
  try {
    await main.invoke('save-config', { gotvDelay: 1.2, pre: 1, post: 1 });
    await main.invoke('wait');
    await sub.invoke('discover', { host: '127.0.0.1' });
    await until(() => sub.state().synchronized, 'not synchronized');
    await sub.invoke('setup');
    await main.invoke('setup');
    await until(() => main.state().peerReady, 'replay not armed');
    packet(replayService, A, 0, 0, 0);
    packet(mainService, A, 0, 0, 0);
    packet(mainService, A, 1, 0, 0);
    await sleep(80);
    packet(mainService, A, 1, 1, 0); // Too close to the first kill to confirm B's POV.
    await sleep(1000);
    packet(mainService, A, 1, 1, 1, true);
    await sleep(120);
    packet(replayService, A, 1, 0, 0);
    await until(() => calls.some(call => call.action === 'spectate'), 'C was never selected');
    assert.deepEqual(calls.filter(call => call.action === 'spectate').map(call => call.data.slot), [3]);
    for (let index = 0; index < 4; index++) {
      packet(replayService, C, 1, 1, 0);
      await sleep(180);
    }
    packet(replayService, C, 1, 1, 1, true);
    await until(() => main.state().latestRecordedRound?.count === 2 && preprocessed.length === 2, 'round was not preprocessed');
    assert.equal(calls.filter(call => call.action === 'save').length, 1);
    assert.deepEqual(main.state().clips.map(clip => [clip.player, clip.confirmed]), [['C', true], ['A', true]]);
    assert.equal(preprocessed.length, 2);
    assert.equal(preprocessed[0].file, preprocessed[1].file);
    assert.ok(preprocessed[0].endOffsetMs > 800);
    assert.ok(preprocessed[1].endOffsetMs < 100);
    timer = setInterval(() => void clock().catch(() => {}), 30);
    await main.invoke('play-last-round');
    assert.equal(joins.length, 0, 'one buffer must not require an extra join');
    assert.equal(preprocessed.length, 2, 'clicking play should reuse the prepared file');
    assert.deepEqual(main.state().transport.kills.map(kill => kill.player), ['A', 'C']);
    assert.equal(calls.filter(call => call.action === 'switch').length, 1);
    assert.deepEqual(calls.find(call => call.action === 'install-transitions').data, { file: 'test-stinger.webm' });
    // 自然结束前预留尾帧，切回未完成时副机继续输出画面。
    clearInterval(timer);
    releaseReturn = true;
    const duration = main.state().transport.durationMs;
    await fetch(playerUrl + '/clock', { method: 'POST', body: JSON.stringify({ revision, state: 'playing', positionMs: duration - 450 }) });
    await until(() => typeof releaseReturn === 'function', 'tail did not trigger the return transition');
    const ended = await fetch(playerUrl + '/clock', { method: 'POST', body: JSON.stringify({ revision, state: 'ended', positionMs: duration }) });
    assert.equal((await ended.json()).revision, revision, 'the ended frame must stay loaded');
    assert.equal(sub.state().playing, true);
    assert.equal(calls.filter(call => call.action === 'restore').length, 0);
    releaseReturn(); releaseReturn = undefined;
    await until(() => !sub.state().playing && !main.state().playing, 'replay did not stop after return completed');
    assert.equal(calls.filter(call => call.action === 'restore').length, 1);

    timer = setInterval(() => void clock().catch(() => {}), 30);
    await main.invoke('play-last-round');
    failReturn = true;
    await main.invoke('stop');
    assert.equal(main.state().playing, true);
    assert.equal(sub.state().playing, true);
    assert.equal(calls.filter(call => call.action === 'restore').length, 1);
    failReturn = false;
    await main.invoke('stop');
    assert.equal(calls.filter(call => call.action === 'restore').length, 2);
    clearInterval(timer);

    // 切入过程中点击停止，也要等切入和切回全部结束后再停副机。
    releaseSwitch = true;
    timer = setInterval(() => void clock().catch(() => {}), 30);
    const next = main.invoke('play-last-round');
    await until(() => typeof releaseSwitch === 'function', 'second entry transition did not start');
    releaseReturn = true;
    const stop = main.invoke('stop');
    await sleep(80);
    assert.equal(calls.filter(call => call.action === 'return').length, 3);
    assert.equal(sub.state().playing, true);
    releaseSwitch(); releaseSwitch = undefined;
    await until(() => typeof releaseReturn === 'function', 'cancel did not start the return transition');
    assert.equal(calls.filter(call => call.action === 'restore').length, 2);
    releaseReturn(); releaseReturn = undefined;
    await Promise.all([next, stop]);
    assert.equal(calls.filter(call => call.action === 'restore').length, 3);
    assert.equal(sub.state().playing, false);
  } finally {
    if (typeof releaseSwitch === 'function') releaseSwitch();
    if (typeof releaseReturn === 'function') releaseReturn();
    clearInterval(timer);
    await main.close(); await sub.close(); await mainService.close(); await replayService.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
