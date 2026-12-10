import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { io } from 'socket.io-client';
import { startServer } from '../server/index.mjs';
import diagnostics from '../electron/performance-diagnostics.cjs';
import presentFps from '../electron/present-fps.cjs';

test('CS2 FPS accepts the actual PresentMon 2.6 v1 CSV header and waits for enough game frames', () => {
  let line;
  const fps = presentFps.createPresentFps('PresentMon.exe', {
    launch(_executable, { onLine, onStatus }) {
      line = onLine;
      onStatus('waiting');
      return { begin() {}, close() {} };
    },
  });
  fps.request();
  line('Application,ProcessID,SwapChainAddress,Runtime,SyncInterval,PresentFlags,Dropped,TimeInSeconds,msInPresentAPI,msBetweenPresents');
  const row = 'cs2.exe,6640,0x000000009017CD00,DXGI,0,512,0,0.00732250000000,1.63780000000000,4.00000000000000';
  line(row, 900);
  line(row, 904);
  assert.equal(fps.sample(920), null);
  assert.equal(fps.status(), 'waiting');
  line(row, 908);
  assert.equal(fps.sample(920), 250);
  assert.equal(fps.status(), 'available');
});

test('diagnostics samples require real GSI and an actual HUD source, and retry stays bound to the original account', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-diagnostics-'));
  const service = await startServer({ port: 0, dataDir });
  const base = 'http://127.0.0.1:' + service.port;
  const token = fs.readFileSync(path.join(dataDir, 'gsi-token'), 'utf8').trim();
  const socket = io(base, { auth: { scope: 'output' }, transports: ['websocket'] });
  const reports = [];
  let fail = true, owner = 'account-1';
  const collector = diagnostics.createPerformanceDiagnostics({
    dataDir, version: '2.8.20', getUser: () => owner, service, getHardware: () => ({ gpu: 'Test GPU' }),
    gpuUsage: async () => 12,
    upload: async data => {
      if (fail) throw Error('disconnected');
      const report = JSON.parse(gunzipSync(Buffer.from(data, 'base64')));
      reports.push(report);
      return { id: report.id };
    },
  });
  const waitUntil = async (predicate) => {
    for (let i = 0; i < 80; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('Timed out waiting for diagnostics state');
  };
  const post = async (route, input) => {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    assert.equal(response.status, 200);
  };
  try {
    await waitUntil(() => socket.connected);
    collector.start();
    await post('/api/mode', { mode: 'demo' });
    socket.emit('diagnostics:sample', { kind: 'obs', fps: 28, rafFps: 60 });
    await waitUntil(() => collector.state().phase === 'waiting');
    assert.equal(service.readDiagnostics().live, false);
    await post('/api/mode', { mode: 'live' });
    const packet = { auth: { token }, provider: { appid: 730 }, map: { name: 'de_mirage', phase: 'live', round: 0 }, phase_countdowns: { phase: 'live' } };
    await post('/gsi', packet);
    assert.equal(service.readDiagnostics().live, false);
    await post('/gsi', packet);
    socket.emit('diagnostics:sample', { kind: 'obs', fps: 28, rafFps: 60, drawMs: 3, rafGap: 34 });
    const hud = setInterval(() => socket.emit('diagnostics:sample', { kind: 'obs', fps: 28, rafFps: 60, drawMs: 3, rafGap: 34 }), 350);
    try { await waitUntil(() => collector.state().phase === 'recording' && collector.state().count >= 7); }
    finally { clearInterval(hud); }
    assert.equal((await collector.finish()).phase, 'failed');
    fail = false;
    owner = 'account-2';
    assert.equal((await collector.retry()).phase, 'failed');
    assert.equal(reports.length, 0);
    owner = 'account-1';
    assert.equal((await collector.retry()).phase, 'uploaded');
    assert.equal(reports[0].samples[0][2], 28);
    assert.equal(reports[0].samples[0][11], 60);
    assert.equal(reports[0].hardware.gpu, 'Test GPU');
    assert.ok(reports[0].cpuCores?.length);
    for (const [time, ...cores] of reports[0].cpuCores) {
      assert.ok(reports[0].samples.some(row => row[0] === time));
      assert.equal(cores.length, Math.min(256, reports[0].hardware.logicalCores));
      assert.ok(cores.some(value => Number.isInteger(value) && value >= 0 && value <= 100));
    }
    assert.equal(fs.existsSync(path.join(dataDir, 'performance-diagnostics-pending.json')), false);
  } finally {
    await collector.finish();
    socket.disconnect();
    await service.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
