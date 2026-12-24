import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { io } from 'socket.io-client';
import { build } from 'esbuild';
import { defaults, merge, validateSettings } from '../shared/model.mjs';
import { timeoutCoach, voiceActivity, voiceTeams } from '../shared/voice.mjs';
import { createVoiceController } from '../electron/voice-controller.cjs';
import { createVoiceWorker, VOICE_SHUTDOWN_BUDGET_MS } from '../electron/voice-worker.cjs';
import { createCredentialCollector, loginNotice } from '../electron/oopz-login.cjs';
import { createListenIn } from '../server/listen-in.mjs';
import { startServer } from '../server/index.mjs';

const playerA = '76561198000000001', playerB = '76561198000000002', coachId = '76561198000000006';
const poolPlayer = (steamId, name, isCoach = false) => ({ steamId, name, isCoach, avatar: '', country: '', realName: '' });
const settings = () => merge(defaults, { teams: { A: { poolId: 'team-a', roster: [playerA, coachId] }, B: { poolId: 'team-b', roster: [playerB] } },
  library: { players: [poolPlayer(playerA, 'Player A'), poolPlayer(playerB, 'Player B'), poolPlayer(coachId, 'Coach A', true)],
    teams: [{ id: 'team-a', name: 'Team A', short: 'A', color: '#ffffff', logo: '', roster: [playerA, coachId] }, { id: 'team-b', name: 'Team B', short: 'B', color: '#ffffff', logo: '', roster: [playerB] }] } });
const track = (uid, changes = {}) => ({ uid, rtc: '1001', name: uid, inChannel: true, connected: true, published: true, micMuted: false, speaking: true, volume: .3, ...changes });
const bot = (id, teamId, steamId, uid = id) => ({ id, teamId, channel: { id: 'room-' + id }, phase: 'connected', updatedAt: Date.now(),
  bindings: [{ uid, channel: 'room-' + id, steamId, teamId }], members: [track(uid)] });

test('voice worker drains final stdout, rejects new commands during close and bounds a stalled shutdown', async () => {
  const recordings = [];
  const worker = createVoiceWorker({ binary: process.execPath, args: ['-e',
    `process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write(JSON.stringify({event:'recording',recording:{id:'final'}})+'\\n'); });`],
    onRecording: clip => recordings.push(clip) });
  const closing = worker.close();
  await assert.rejects(worker.call('ping'), /启动/);
  assert.equal(worker.close(), closing);
  await closing;
  assert.deepEqual(recordings, [{ id: 'final' }]);
  const stalled = createVoiceWorker({ binary: process.execPath, args: ['-e', 'process.stdin.resume(); setInterval(() => {}, 1000);'], shutdownBudgetMs: 40 });
  const started = Date.now(); await stalled.close();
  assert.ok(Date.now() - started < 3000);
  assert.equal(VOICE_SHUTDOWN_BUDGET_MS, 12000);
});

test('shutdown and account switch index the draining worker final recording exactly once for its original owner', async t => {
  for (const mode of ['quit', 'switch']) await t.test(mode, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-final-voice-'));
    let owner = 'owner-a', stale, snapshot, final, oldDirectory, callbacks = 0;
    const config = settings();
    const makeListen = () => createListenIn({ directory: path.join(directory, 'listen-in'), identity: () => owner,
      settings: () => config, match: () => ({ players: [], score: { CT: 0, T: 0 } }) });
    let listen = makeListen();
    const controller = createVoiceController({ directory, identity: () => owner, settings: () => config,
      loginWithCode: async () => ({ person_uid: 'person' }), runtimeRecordings: () => listen.directory(),
      onRecording: async (clip, account) => { callbacks++; await sleep(20); listen.add(clip, account); },
      runtime: { state: () => ({ phase: 'ready' }), install: async () => {}, cancel() {}, binary: () => 'fake', assets: () => 'fake' },
      workerFactory({ env, onSnapshot, onRecording }) {
        stale = onRecording; snapshot = onSnapshot; oldDirectory = env.FLUENT_VOICE_RECORDINGS;
        return { async call(action) {
          if (action === 'login') return { credentials: {}, account: { uid: 'person', name: 'Bot' } };
          return {};
        }, async close() {
          await sleep(10);
          final = { id: crypto.randomUUID(), bot: 'A', uid: 'speaker', channel: 'room-A', start: Date.now() - 200, end: Date.now() };
          fs.writeFileSync(path.join(oldDirectory, final.id + '.wav'), Buffer.from([1, 2]));
          onRecording(final); onRecording(final);
        } };
      } });
    t.after(async () => { await controller.close(); listen.close(); fs.rmSync(directory, { recursive: true, force: true }); });
    await controller.invoke('login-sms', { id: 'A' });
    await controller.invoke('join', { id: 'A', teamId: 'team-a', area: { id: 'area' }, channel: { id: 'room-A' } });
    snapshot({ A: { state: 'connected', tracks: [track('speaker')] } });
    await controller.invoke('binding', { id: 'A', uid: 'speaker', teamId: 'team-a', steamId: playerA });
    if (mode === 'switch') { owner = 'owner-b'; await controller.invoke('status'); assert.equal(listen.state().clips.length, 0); }
    else { const close = controller.close(); await assert.rejects(controller.invoke('join', { id: 'A' }), /退出/); await close; }
    const delivered = callbacks;
    stale({ ...final, id: crypto.randomUUID() });
    assert.equal(callbacks, delivered, 'Events arriving after the worker closes cannot attach to a new session.');
    owner = 'owner-a'; listen.close(); listen = makeListen();
    const saved = listen.state().clips.filter(clip => clip.id === final.id);
    assert.equal(saved.length, 1); assert.equal(saved[0].steamId, playerA);
    assert.equal(fs.existsSync(path.join(oldDirectory, 'pending-recordings', final.id + '.json')), false);
    const interrupted = { ...final, id: crypto.randomUUID() };
    fs.writeFileSync(path.join(oldDirectory, interrupted.id + '.wav'), Buffer.from([1, 2]));
    fs.writeFileSync(path.join(oldDirectory, 'pending-recordings', interrupted.id + '.json'), JSON.stringify({ version: 1, recording: interrupted }));
    const recovery = createVoiceController({ directory, identity: () => owner, settings: () => config,
      runtimeRecordings: () => listen.directory(), onRecording: (clip, account) => listen.add(clip, account),
      runtime: { state: () => ({ phase: 'ready' }), cancel() {} } });
    await recovery.invoke('status'); await recovery.close();
    assert.equal(listen.state().clips.filter(clip => clip.id === interrupted.id && clip.steamId === playerA).length, 1,
      'Native metadata left by a hard shutdown is recovered through the saved owner bindings without launching a worker.');
  });
});

test('voice runtime bundles with local ZIP support and no optional S3 transport dependencies', async () => {
  const result = await build({ entryPoints: ['electron/voice-controller.cjs'], bundle: true, write: false,
    platform: 'node', format: 'cjs', metafile: true, logLevel: 'silent' });
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(inputs.some(name => name.endsWith('unzipper/lib/Open/directory.js')));
  assert.ok(!inputs.some(name => name.endsWith('unzipper/lib/Open/index.js') || name.includes('@aws-sdk')));
});

test('official code login collects only a complete SDK session and sanitizes login errors', () => {
  const a = createCredentialCollector(), b = createCredentialCollector();
  a.headers({ 'OOPZ-Person': 'user-a', 'oopz-device-id': 'device-a', 'oopz-signature': 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhIn0.fixture-signature' });
  assert.equal(a.result(), null, 'A signing key is required before accepting a login');
  a.key('invalid-key'); assert.equal(a.result(), null);
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  a.key(privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n'));
  assert.equal(a.result().person_uid, 'user-a');
  assert.equal(b.result(), null, 'Another BOT never inherits the first BOT session');
  assert.equal(a.response({ status: false, data: { uid: 'wrong' } }), false);
  assert.equal(a.result().person_uid, 'user-a');
  assert.match(loginNotice({ message: '验证码错误', code: 'SMS_INVALID' }), /验证码错误.*SMS_INVALID/);
  assert.ok(!loginNotice({ message: 'phone 13800000000 code 123456' }).includes('13800000000'));
  assert.ok(!loginNotice({ message: 'token=secret' }).includes('secret'));
});

test('voice activity uses confirmed Oopz identities and PCM speech, isolates matching RTC IDs, and clears on loss', () => {
  const config = settings(), a = bot('A', 'team-a', playerA), b = bot('B', 'team-b', playerB);
  assert.deepEqual(voiceActivity([a, b], config), { [playerA]: { speaking: true, team: 'A', level: .3 }, [playerB]: { speaking: true, team: 'B', level: .3 } });
  for (const change of [{ speaking: false }, { micMuted: true }, { inChannel: false }, { published: false }, { connected: false }, { identityConflict: true }, { uid: '' }]) {
    assert.deepEqual(voiceActivity([{ ...a, members: [track('A', change)] }], config), {});
  }
  assert.ok(voiceActivity([{ ...a, members: [track('A', { micMuted: null })] }], config)[playerA], 'Unknown mic signal must not hide real detected speech');
  assert.deepEqual(voiceActivity([{ ...a, phase: 'disconnected' }], config), {});
  assert.deepEqual(voiceActivity([a], config, a.updatedAt + 1801), {});
  assert.deepEqual(voiceActivity([{ ...a, channel: { id: 'another-channel' } }], config), {});
  const swapped = merge(config, { teams: { A: config.teams.B, B: config.teams.A } });
  assert.equal(voiceActivity([a], swapped)[playerA].team, 'B');
  assert.equal(voiceTeams(config).length, 2);
});

test('pause coach is a coach pool profile and follows name/avatar overrides rather than legacy free text', () => {
  const config = settings();
  assert.equal(timeoutCoach(config, 'A').steamId, coachId);
  assert.equal(timeoutCoach(config, 'B'), null);
  config.broadcast.coaches.A = { steamId: coachId, name: 'old free text', avatar: '' };
  config.players[coachId] = { name: 'Live Coach' };
  assert.equal(timeoutCoach(config, 'A').name, 'Live Coach');
  config.library.players.find(player => player.steamId === coachId).isCoach = false;
  assert.equal(timeoutCoach(config, 'A'), null);
  assert.throws(() => validateSettings({ broadcast: { coaches: { A: { steamId: 'not-a-steamid' } } } }));
});

test('code login can be cancelled, stops on account switch, and distinguishes SDK failure after verification', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-code-login-'));
  let owner = 'one', announce, mode = 'waiting', loginCalls = 0;
  let waiting = new Promise(resolve => { announce = resolve; });
  const controller = createVoiceController({ directory, identity: () => owner, settings,
    runtime: { state: () => ({ phase: 'ready' }), install: async () => {}, cancel() {}, binary: () => 'fake', assets: () => 'fake' },
    loginWithCode: async ({ signal, onMessage }) => {
      if (mode === 'complete') return { person_uid: 'verified-user' };
      onMessage('验证码错误，请在官方窗口重试。'); announce();
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('已取消验证码登录。')), { once: true }));
    },
    workerFactory: () => ({ async call(action) { if (action === 'login') { loginCalls++; throw new Error('连接失败'); } return {}; }, async close() {} }),
  });
  t.after(async () => { await controller.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const first = controller.invoke('login-sms', { id: 'A' });
  await waiting;
  assert.equal(controller.state().bots[0].phase, 'awaiting-code');
  assert.match(controller.state().bots[0].loginMessage, /验证码错误/);
  const cancelled = assert.rejects(first, /取消/);
  await controller.invoke('cancel-login', { id: 'A' }); await cancelled;
  assert.equal(loginCalls, 0);
  assert.equal(controller.state().bots[0].busy, false);
  waiting = new Promise(resolve => { announce = resolve; });
  const second = controller.invoke('login-sms', { id: 'A' });
  await waiting;
  const switched = assert.rejects(second, /取消|切换/);
  owner = 'two'; await controller.invoke('status'); await switched;
  assert.ok(controller.state().bots.every(bot => !bot.account && !bot.busy));
  mode = 'complete';
  await assert.rejects(controller.invoke('login-sms', { id: 'A' }), /验证码已验证.*资料失败/);
  assert.equal(loginCalls, 1);
});

test('voice controller keeps two encrypted logins isolated, validates binding, retains room identity, and drops stale activity', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-voice-'));
  const key = crypto.randomBytes(32), iv = crypto.randomBytes(16);
  const vault = { isEncryptionAvailable: () => true,
    encryptString(value) { const cipher = crypto.createCipheriv('aes-256-ctr', key, iv); return Buffer.concat([cipher.update(value), cipher.final()]); },
    decryptString(value) { const cipher = crypto.createDecipheriv('aes-256-ctr', key, iv); return Buffer.concat([cipher.update(value), cipher.final()]).toString(); } };
  const config = settings(), activities = [], calls = [];
  let emit, emitRecording, owner = 'operator-a', closed = 0;
  const listenIn = createListenIn({ directory: path.join(directory, 'listen-in'), identity: () => owner,
    settings: () => config, match: () => ({ players: [], score: { CT: 0, T: 0 } }) });
  const make = () => createVoiceController({ directory, settings: () => config, identity: () => owner, safeStorage: vault,
    loginWithCode: async ({ botId }) => ({ person_uid: 'bot-' + botId, jwt_token: 'secret-token-' + botId }),
    runtime: { state: () => ({ phase: 'ready' }), install: async () => {}, cancel() {}, binary: () => 'fake', assets: () => 'fake' },
    runtimeRecordings: () => listenIn.directory(), onRecording: (recording, account) => listenIn.add(recording, account),
    onActivity: bots => activities.push(voiceActivity(bots, config)),
    workerFactory({ onSnapshot, onRecording }) { emit = onSnapshot; emitRecording = onRecording; return { async call(action, id, data) {
      calls.push([action, id]);
      if (action === 'login') {
        assert.equal(data.password, undefined); assert.equal(data.phone, undefined);
        assert.equal(data.credentials.person_uid, 'bot-' + id);
        return { account: { uid: 'bot-' + id, name: 'Bot ' + id }, credentials: data.credentials };
      }
      return {};
    }, async close() { closed++; } }; } });
  let controller = make();
  t.after(async () => { await controller.close(); listenIn.close(); fs.rmSync(directory, { force: true, recursive: true }); });
  for (const id of ['A', 'B']) {
    await controller.invoke('login-sms', { id });
    await controller.invoke('join', { id, teamId: id === 'A' ? 'team-a' : 'team-b', area: { id: 'area', name: 'Area' }, channel: { id: 'room-' + id, name: 'Room ' + id } });
  }
  emit({ A: { state: 'connected', tracks: [track('oopz-a'), track('oopz-coach', { rtc: '1006' }),
    track('unmatched-rtc-track', { rtc: '99001', inChannel: false }),
    track('conflicting-rtc-track', { rtc: '99002', identityConflict: true })] }, B: { state: 'connected', tracks: [track('oopz-b')] } });
  assert.deepEqual(controller.state().bots[0].members.map(member => member.uid), ['oopz-a', 'oopz-coach'],
    'The member list includes only unique OOPZ identities confirmed in this voice channel.');
  const five = Array.from({ length: 5 }, (_, i) => ({ uid: 'member-' + i, name: 'Member ' + i, inChannel: true }));
  for (let missing = 0; missing < 5; missing++) {
    emit({ A: { state: 'connected', members: five, tracks: five.flatMap((person, i) => i === missing ? [] : [track(person.uid)]) } });
    assert.equal(controller.state().bots[0].members.length, 5, 'The independently confirmed channel roster survives any missing RTC profile.');
    assert.ok(controller.state().bots[0].members.some(person => person.uid === five[missing].uid));
  }
  emit({ A: { state: 'connected', members: five, tracks: [track('member-0', { published: false, connected: false }),
    track('member-0', { rtc: '999', identitySource: 'profile+stream' })] } });
  assert.equal(controller.state().bots[0].members[0].speaking, true, 'An obsolete profile-only track cannot hide the independently confirmed live stream.');
  emit({ A: { state: 'connected', tracks: [track('oopz-a'), track('oopz-coach', { rtc: '1006' })] }, B: { state: 'connected', tracks: [track('oopz-b')] } });
  await controller.invoke('binding', { id: 'A', uid: 'oopz-a', steamId: playerA, teamId: 'team-a' });
  await controller.invoke('binding', { id: 'A', uid: 'oopz-coach', steamId: coachId, teamId: 'team-a' });
  await controller.invoke('binding', { id: 'B', uid: 'oopz-b', steamId: playerB, teamId: 'team-b' });
  const emitClip = data => {
    const recording = { id: crypto.randomUUID(), start: Date.now() - 1000, end: Date.now(), ...data };
    fs.writeFileSync(path.join(listenIn.directory(), recording.id + '.wav'), Buffer.from([1, 2]));
    emitRecording(recording);
    return recording;
  };
  emitClip({ bot: 'A', uid: 'oopz-a', channel: 'room-A', name: 'OOPZ name' });
  assert.deepEqual({ steamId: listenIn.state().clips.at(-1).steamId, teamId: listenIn.state().clips.at(-1).teamId,
    name: listenIn.state().clips.at(-1).name }, { steamId: playerA, teamId: 'team-a', name: 'Player A' },
    'A finalized speech clip reaches the replay list through its saved player binding.');
  const channelLessClip = emitClip({ bot: 'A', uid: 'oopz-a', name: 'OOPZ name' });
  assert.ok(listenIn.state().clips.some(clip => clip.id === channelLessClip.id), 'Capture metadata can use the BOT current channel when the clip omits it.');
  assert.equal(Object.keys(activities.at(-1)).length, 3);
  const lateUid = 'oopz-late-binding', lateSteamId = '76561198000000007';
  emit({ A: { state: 'connected', tracks: [track('oopz-a'), track('oopz-coach', { rtc: '1006' }), track(lateUid)] }, B: { state: 'connected', tracks: [track('oopz-b')] } });
  const lateClip = emitClip({ bot: 'A', uid: lateUid, channel: 'room-A', name: 'Late OOPZ name' });
  assert.ok(!listenIn.state().clips.some(clip => clip.id === lateClip.id), 'Unmatched clips wait briefly for their binding instead of being discarded.');
  await controller.invoke('binding', { id: 'A', uid: lateUid, steamId: lateSteamId, teamId: 'team-a' });
  assert.equal(listenIn.state().clips.find(clip => clip.id === lateClip.id)?.steamId, lateSteamId);
  await assert.rejects(controller.invoke('binding', { id: 'B', uid: 'oopz-b', steamId: playerA, teamId: 'team-b' }), /已绑定/);
  await assert.rejects(controller.invoke('binding', { id: 'A', uid: 'unknown', steamId: playerA, teamId: 'team-a' }), /确认/);
  await assert.rejects(controller.invoke('binding', { id: 'A', uid: 'oopz-a', steamId: 76561198000000001, teamId: 'team-a' }), /17 位/);
  await assert.rejects(controller.invoke('join', { id: 'B', teamId: 'team-b', area: { id: 'area' }, channel: { id: 'room-A' } }), /不同/);
  const disk = fs.readdirSync(directory).filter(name => name.endsWith('.json')).map(name => fs.readFileSync(path.join(directory, name), 'utf8')).join();
  assert.ok(!disk.includes('secret-token') && !disk.includes('PASSWORD-MUST-NOT-PERSIST'));
  assert.ok(!JSON.stringify(controller.state()).includes('secret-token'));
  await sleep(2400);
  assert.deepEqual(activities.at(-1), {});
  await controller.close(); controller = make();
  assert.ok(controller.state().bots.every(bot => bot.saved));
  await controller.invoke('resume', { id: 'A' });
  assert.equal(controller.state().bots[0].phase, 'selecting');
  owner = 'operator-b';
  await controller.invoke('status');
  assert.ok(controller.state().bots.every(bot => !bot.account && !bot.members.length && !bot.bindings.length));
  assert.ok(closed >= 2);
});

test('Studio publishes only Steam speech state to HUD and retains GSI coach identities for the capture picker', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-voice-server-'));
  const service = await startServer({ port: 0, dataDir: directory });
  const socket = io('http://127.0.0.1:' + service.port, { auth: { scope: 'output' }, forceNew: true });
  t.after(async () => { socket.close(); await service.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  await once(socket, 'connect');
  const url = 'http://127.0.0.1:' + service.port;
  await fetch(url + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings()) });
  const incoming = once(socket, 'voice');
  service.setVoiceBots([bot('A', 'team-a', playerA, 'private-oopz-id')]);
  const [value] = await incoming;
  assert.equal(value[playerA].speaking, true);
  assert.ok(!JSON.stringify(value).includes('oopz'));
  const token = fs.readFileSync(path.join(directory, 'gsi-token'), 'utf8');
  await fetch(url + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auth: { token }, provider: { appid: 730 }, allplayers: {
    [playerA]: { name: 'GSI Player', team: 'CT' }, [coachId]: { name: 'GSI Coach', team: 'CT' } } }) });
  assert.deepEqual(service.getVoicePlayers().map(player => player.name), ['GSI Player', 'GSI Coach']);
  const cleared = once(socket, 'voice'); service.setVoiceBots([]);
  assert.deepEqual((await cleared)[0], {});
});
