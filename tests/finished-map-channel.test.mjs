import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { createFinishedMapChannel } from '../server/finished-map-channel.mjs';
import { receiveFinishedMap, resolveFinishedMap } from '../shared/finished-map-cache.mjs';
import { startServer } from '../server/index.mjs';

test('immutable reports serialize once and frames carry only the exact report version', () => {
  const channel = createFinishedMapChannel(), report = { map: 'de_mirage', results: { rounds: [1, 2] } };
  const first = channel.frame({ id: 1, finishedMap: { stale: true } }, report), snapshot = channel.snapshot();
  assert.equal(first.finishedMap, undefined); assert.equal(first.finishedMapVersion, snapshot.version);
  for (let index = 0; index < 100; index++) channel.frame({ id: index }, report);
  assert.equal(channel.metrics.reportSerializations, 1); assert.equal(channel.metrics.changes, 1);
  channel.frame({}, structuredClone(report)); assert.equal(channel.snapshot(), snapshot);
  assert.deepEqual(channel.fullFrame(first).finishedMap, report);
  const changed = channel.frame({}, { ...report, map: 'de_nuke' });
  assert.notEqual(changed.finishedMapVersion, first.finishedMapVersion);
  assert.equal(channel.fullFrame(first).finishedMap, undefined);
  assert.equal(channel.frame({}, null).finishedMapVersion, null);
});

test('reordered snapshots never substitute another map and the report cache stays bounded', () => {
  let cache = new Map(); const a = { map: 'de_mirage' }, b = { map: 'de_nuke' };
  cache = receiveFinishedMap(cache, { version: 'a', report: a });
  cache = receiveFinishedMap(cache, { version: 'b', report: b });
  assert.equal(resolveFinishedMap({ finishedMapVersion: 'a' }, cache), a);
  assert.equal(resolveFinishedMap({ finishedMapVersion: 'missing', finishedMap: a }, cache), undefined);
  assert.equal(resolveFinishedMap({ finishedMapVersion: null, finishedMap: a }, cache), undefined);
  assert.equal(resolveFinishedMap({ finishedMap: a }, cache), a);
  for (const bad of [null, {}, { version: '' }, { version: 'bad', report: null }]) assert.equal(receiveFinishedMap(cache, bad), cache);
  for (const version of ['c', 'd', 'e']) cache = receiveFinishedMap(cache, { version, report: { map: version } });
  assert.equal(cache.size, 3); assert.equal(resolveFinishedMap({ finishedMapVersion: 'a' }, cache), undefined);
  assert.equal(receiveFinishedMap(cache, { version: null, report: null }).size, 0);
});

test('real sockets seed reports before frames on connect, reconnect and output re-enable; API keeps its full report', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-report-protocol-'));
  const service = await startServer({ port: 0, dataDir });
  const base = `http://127.0.0.1:${service.port}`, clients = [];
  t.after(async () => { clients.forEach(socket => socket.disconnect()); await service.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const command = async (route, body, method = 'POST') => {
    const response = await fetch(base + '/api/' + route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200); return response.json();
  };
  async function until(read, predicate) {
    for (let index = 0; index < 150; index++) { const value = read(); if (predicate(value)) return value; await delay(20); }
    assert.fail('report protocol did not converge');
  }
  function client(scope) {
    const state = { messages: [], cache: new Map(), frame: null, mismatches: [] };
    const socket = io(base, { transports: ['websocket'], auth: { scope }, autoConnect: false, reconnectionDelay: 20, reconnectionDelayMax: 20 });
    clients.push(socket); state.socket = socket;
    socket.on('finished-map', snapshot => { state.messages.push(['report', snapshot.version]); state.cache = receiveFinishedMap(state.cache, snapshot); });
    socket.on('match', frame => {
      state.messages.push(['frame', frame.finishedMapVersion]); state.frame = frame;
      if (frame.finishedMapVersion && !resolveFinishedMap(frame, state.cache)) state.mismatches.push(frame.finishedMapVersion);
      assert.equal(frame.finishedMap, undefined);
    });
    return state;
  }
  const control = client('control'); control.socket.connect(); await once(control.socket, 'connect');
  await until(() => control.frame, Boolean);
  await command('mode', { mode: 'demo' }); await command('demo', { scenario: 'results' });
  await until(() => control.frame, frame => frame?.finishedMapVersion && frame.mapPhase === 'gameover');
  await command('demo', { scenario: 'normal' });
  await until(() => control.frame, frame => frame && !frame.results && frame.phase !== 'gameover');
  const version = control.frame.finishedMapVersion;
  const state = await fetch(base + '/api/state').then(response => response.json());
  assert.equal(state.match.finishedMapVersion, version);
  assert.deepEqual(state.match.finishedMap, control.cache.get(version));
  const reports = control.messages.filter(([type]) => type === 'report').length;
  const frames = control.messages.length; await until(() => control.messages.length, count => count >= frames + 5);
  assert.equal(control.messages.filter(([type]) => type === 'report').length, reports);
  const output = client('output'); output.socket.connect(); await once(output.socket, 'connect'); await until(() => output.frame, Boolean);
  assert.deepEqual(output.messages.slice(0, 2), [['report', version], ['frame', version]]);
  const reconnected = once(control.socket, 'connect'); control.cache = new Map(); control.messages = [];
  service.io.sockets.sockets.get(control.socket.id).conn.close(); await reconnected;
  await until(() => control.messages.length, count => count >= 2);
  assert.deepEqual(control.messages.slice(0, 2), [['report', version], ['frame', version]]);
  await command('hud-output', { enabled: false }, 'PUT'); output.cache = new Map(); output.messages = [];
  await command('hud-output', { enabled: true }, 'PUT'); await until(() => output.messages.length, count => count >= 2);
  assert.deepEqual(output.messages.slice(0, 2), [['report', version], ['frame', version]]);
  await command('mode', { mode: 'live' }); await until(() => control.frame, frame => frame?.finishedMapVersion === null);
  assert.equal(control.cache.size, 0); assert.deepEqual(control.mismatches, []); assert.deepEqual(output.mismatches, []);
});
