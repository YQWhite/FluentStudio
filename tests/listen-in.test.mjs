import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { io } from 'socket.io-client';
import { defaults } from '../shared/model.mjs';
import { createListenIn, mixRecordings, wav } from '../server/listen-in.mjs';
import { mixInWorker } from '../server/listen-in-render.mjs';
import { createTemporaryAudioStore } from '../server/listen-in-temporary.mjs';
import { startServer } from '../server/index.mjs';

const signal = (value, seconds = 1) => {
  const pcm = Buffer.alloc(seconds * 96000);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(value, i);
  return pcm;
};
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'listen-in-test-'));

test('preview cleanup survives restart, protects active playback, and leaves retained source WAVs intact', async t => {
  const directory = folder(); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let clock = Date.now();
  const source = crypto.randomUUID() + '.wav'; fs.writeFileSync(path.join(directory, source), 'source');
  let store = createTemporaryAudioStore(directory, () => clock);
  const preview = crypto.randomUUID() + '.wav', active = crypto.randomUUID() + '.wav';
  for (const file of [preview, active]) { fs.writeFileSync(path.join(store.directory, file), 'mix'); store.add(file); }
  store.playing(active); clock += 11 * 60000;
  store.prune(active);
  assert.equal(store.file(preview), undefined); assert.ok(store.file(active));
  store = createTemporaryAudioStore(directory, () => clock);
  assert.equal(store.file(active), undefined, 'Playback occupancy ends when the application restarts.');
  assert.equal(fs.readFileSync(path.join(directory, source), 'utf8'), 'source');
});

test('closing after an external fixture directory cleanup is safe and does not recreate the directory', () => {
  const directory = folder();
  const engine = createListenIn({ directory, settings: () => structuredClone(defaults), match: () => ({ players: [], score: {} }) });
  fs.rmSync(directory, { recursive: true, force: true });
  assert.doesNotThrow(() => engine.close());
  assert.equal(fs.existsSync(directory), false);
});

test('startup cleans expired mixes for prior accounts, and switching releases previews without deleting source recordings', async t => {
  const directory = folder(); let owner = 'first', clock = Date.now(), engine;
  const make = () => createListenIn({ directory, identity: () => owner, now: () => clock,
    settings: () => structuredClone(defaults), match: () => ({ players: [], score: {} }) });
  t.after(() => { engine?.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  engine = make(); const first = engine.directory();
  await engine.command({ action: 'preferences', retentionMinutes: 0 });
  const source = crypto.randomUUID(), start = clock - 1000;
  fs.writeFileSync(path.join(first, source + '.wav'), wav(signal(1)));
  engine.add({ id: source, start, end: start + 1000, steamId: 'player', teamId: 'A' });
  const preview = await engine.command({ action: 'preview', teamId: 'A', start, end: start + 500 });
  const rendered = engine.audio(preview.url.split('/').at(-1));
  assert.equal(path.dirname(rendered), path.join(first, 'temporary-audio'));
  owner = 'second'; engine.state();
  assert.equal(fs.existsSync(rendered), false); assert.ok(fs.existsSync(path.join(first, source + '.wav')));
  engine.close();
  // Leave an explicitly generated mix behind as an interrupted old process would.
  const temporary = createTemporaryAudioStore(first, () => clock), stale = crypto.randomUUID() + '.wav';
  fs.writeFileSync(path.join(temporary.directory, stale), 'mix'); temporary.add(stale);
  clock += 11 * 60000; engine = make();
  assert.equal(fs.existsSync(path.join(temporary.directory, stale)), false);
  assert.ok(fs.existsSync(path.join(first, source + '.wav')));
  assert.equal(engine.state().clips.length, 0);
});

test('finalized sidecar recovery retries interrupted indexing and deduplicates repeated callbacks', t => {
  const directory = folder(); let engine;
  const make = () => createListenIn({ directory, settings: () => structuredClone(defaults), match: () => ({ players: [], score: {} }) });
  t.after(() => { engine?.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  engine = make(); const root = engine.directory(); engine.close();
  const id = crypto.randomUUID(), start = Date.now() - 1000;
  const recording = { id, start, end: start + 300, bot: 'A', uid: 'speaker', steamId: 'player', teamId: 'A' };
  fs.writeFileSync(path.join(root, id + '.wav'), wav(signal(1, .3)));
  fs.mkdirSync(path.join(root, 'pending-recordings'), { recursive: true });
  const pending = path.join(root, 'pending-recordings', id + '.json');
  fs.writeFileSync(pending, JSON.stringify({ version: 1, recording }));
  engine = make(); engine.add(recording); engine.add(recording);
  assert.equal(engine.state().clips.filter(clip => clip.id === id).length, 1);
  assert.equal(fs.existsSync(pending), false);
  assert.equal(fs.readFileSync(path.join(root, 'segments', new Date(start).toISOString().slice(0, 10) + '.jsonl'), 'utf8').trim().split('\n').length, 1);
});

test('mix aligns overlapping players and silence, respects the selected edges and prevents clipping', async t => {
  const directory = folder(); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const one = path.join(directory, 'a.wav'), two = path.join(directory, 'b.wav');
  fs.writeFileSync(one, wav(signal(20000))); fs.writeFileSync(two, wav(signal(20000)));
  const clips = [{ start: 0, end: 1000, file: one }, { start: 500, end: 1500, file: two }];
  const result = await mixInWorker(clips, 0, 2000), audio = Buffer.from(result.audio);
  assert.equal(result.duration, 2); assert.equal(audio.length, 192044);
  assert.equal(result.peaks.length, 20);
  const solo = audio.readInt16LE(44 + 4800 * 2), overlap = audio.readInt16LE(44 + 36000 * 2);
  assert.ok(overlap > solo * 1.9); assert.ok(overlap <= 31457);
  assert.equal(audio.readInt16LE(44 + 84000 * 2), 0, 'No invented audio during silence');
  const cropped = await mixInWorker(clips, 750, 1250);
  assert.equal(cropped.duration, .5); assert.equal(cropped.audio.length, 48044);
  assert.deepEqual(Buffer.from(result.audio), mixRecordings(clips, 0, 2000).audio);
});

test('preview is private, team/player selection isolates tracks, play auto-hides, account switches discard recordings', async t => {
  const directory = folder(), events = [];
  let owner = 'first';
  const engine = createListenIn({ directory, settings: () => structuredClone(defaults), match: () => ({ players: [], score: { CT: 0, T: 0 } }), identity: () => owner, publish: value => events.push(value) });
  t.after(() => { engine.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  await engine.command({ action: 'preferences', recognition: false });
  const base = Date.now() - 3000;
  for (const [teamId, steamId, value] of [['A', 'player-one', 4000], ['A', 'coach', 6000], ['B', 'player-two', -10000]]) {
    const id = crypto.randomUUID(); fs.writeFileSync(path.join(engine.directory(), id + '.wav'), wav(signal(value)));
    engine.add({ id, start: base, end: base + 1000, bot: teamId, uid: steamId, steamId, teamId, name: steamId, isCoach: steamId === 'coach', peaks: [.3] });
  }
  const originalEvents = events.length;
  const preview = await engine.command({ action: 'preview', teamId: 'A', players: ['player-one', 'coach'], start: base, end: base + 1000 });
  assert.equal(engine.state().program, null); assert.equal(events.length, originalEvents, 'Audition never emits an output event');
  assert.ok(fs.readFileSync(engine.audio(preview.url.split('/').at(-1))).readInt16LE(44) > 9900, 'Team B never leaks into Team A');
  const solo = await engine.command({ action: 'preview', teamId: 'A', players: ['coach'], start: base, end: base + 1000 });
  assert.ok(Math.abs(fs.readFileSync(engine.audio(solo.url.split('/').at(-1))).readInt16LE(44) - 6000) < 3);
  const playing = await engine.command({ action: 'play', teamId: 'A', players: [], start: base, end: base + 250, label: 'DURING HALFTIME' });
  assert.equal(playing.program.label, 'DURING HALFTIME'); assert.equal(events.at(-1).team.id, 'A');
  assert.equal(playing.program.sourceStart, base); assert.equal(playing.program.sourceEnd, base + 250);
  await assert.rejects(engine.command({ action: 'play', teamId: 'A', start: base, end: base + 250 }), /正在播出/);
  await new Promise(resolve => setTimeout(resolve, 1400));
  assert.equal(engine.state().program, null); assert.equal(events.at(-1), null);
  const before = engine.directory(); owner = 'second'; assert.equal(engine.state().clips.length, 0); assert.notEqual(engine.directory(), before);
  assert.throws(() => engine.audio('../index.json'), /无效/);
  await assert.rejects(engine.command({ action: 'preview', teamId: 'A', start: base, end: base + 181000 }), /180/);
});

test('output sockets receive only manual publication; HTTP supports audio ranges and survives server restart', async t => {
  const directory = folder(); let service = await startServer({ port: 0, dataDir: directory });
  const socket = io('http://127.0.0.1:' + service.port, { auth: { scope: 'output' }, forceNew: true });
  t.after(async () => { socket.close(); await service.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  await once(socket, 'connect');
  const id = crypto.randomUUID(), base = Date.now() - 2000;
  fs.writeFileSync(path.join(service.listenIn.directory(), id + '.wav'), wav(signal(1234)));
  service.listenIn.add({ id, start: base, end: base + 1000, bot: 'A', uid: 'user', steamId: 'steam', teamId: 'A', name: 'Player', peaks: [.5] });
  const url = 'http://127.0.0.1:' + service.port;
  const response = await fetch(url + '/api/listenin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'preview', teamId: 'A', start: base, end: base + 500 }) });
  assert.equal(response.status, 200); const preview = await response.json();
  const ranged = await fetch(url + preview.url, { headers: { Range: 'bytes=0-43' } });
  assert.equal(ranged.status, 206); assert.equal((await ranged.arrayBuffer()).byteLength, 44);
  const published = once(socket, 'listenin');
  await service.listenIn.command({ action: 'play', teamId: 'A', start: base, end: base + 300 });
  assert.equal((await published)[0].team.id, 'A');
  socket.close(); await service.close(); service = await startServer({ port: 0, dataDir: directory });
  assert.equal(service.listenIn.state().clips[0].id, id); assert.equal(service.listenIn.state().program, null);
});

test('custom retention expires only old recordings and permanent history survives restarts with playable audio', async t => {
  const directory = folder(); let clock = Date.now();
  const make = () => createListenIn({ directory, settings: () => structuredClone(defaults), match: () => ({ players: [], score: { CT: 0, T: 0 } }), now: () => clock });
  let engine = make(); t.after(() => { engine.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  await engine.command({ action: 'preferences', retentionMinutes: 0, recognition: false });
  const start = clock - 40 * 86400000, id = crypto.randomUUID();
  fs.writeFileSync(path.join(engine.directory(), id + '.wav'), wav(signal(3210)));
  engine.add({ id, start, end: start + 1000, bot: 'A', uid: 'old', steamId: 'player', teamId: 'A', name: 'Archive', peaks: [.3] });
  clock += 365 * 86400000; assert.equal(engine.state().clips.length, 1);
  engine.close(); engine = make();
  assert.equal(engine.state().retentionMinutes, 0); assert.equal(engine.state().clips[0].id, id);
  const day = new Date(start).toISOString().slice(0, 10);
  assert.deepEqual(engine.state().recordingDays, [day]);
  assert.equal((await engine.command({ action: 'history', day })).clips[0].id, id);
  const preview = await engine.command({ action: 'preview', teamId: 'A', players: ['player'], start, end: start + 1000 });
  assert.ok(fs.readFileSync(engine.audio(preview.url.split('/').at(-1))).readInt16LE(44) > 3200);
  await engine.command({ action: 'preferences', retentionMinutes: 60 });
  assert.equal(engine.state().clips.length, 0); assert.equal(fs.existsSync(path.join(engine.directory(), id + '.wav')), false);
  await assert.rejects(engine.command({ action: 'preferences', retentionMinutes: -1 }));
});

test('recording pages keep all permanent clips beyond 3000 and load earlier clips without deleting WAVs', async t => {
  const { createRecordingStore } = await import('../server/voice-recordings.mjs');
  const directory = folder(); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = createRecordingStore(directory), base = Date.now() - 600000;
  const ids = [];
  for (let i = 0; i < 3005; i++) {
    const id = crypto.randomUUID(); ids.push(id);
    fs.writeFileSync(path.join(directory, id + '.wav'), Buffer.from([1, 2]));
    store.write({ id, start: base + Math.floor(i / 14) * 100, end: base + Math.floor(i / 14) * 100 + 50, steamId: 'player', teamId: 'A' });
  }
  store.prune(-Infinity);
  const recent = store.recent(); assert.equal(recent.length, 3000);
  const earlier = store.recent(3000, undefined, recent[0].start, recent[0].id);
  assert.equal(earlier.length, 5);
  assert.equal(new Set([...recent, ...earlier].map(clip => clip.id)).size, 3005, 'Simultaneous players at a page boundary remain accessible.');
  assert.ok(fs.existsSync(path.join(directory, ids[0] + '.wav')));
  assert.equal(store.between(base, base + 200).length, 28);
});
