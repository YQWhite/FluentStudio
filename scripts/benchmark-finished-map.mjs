import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { io } from 'socket.io-client';
import { startServer } from '../server/index.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-report-payload-'));
let service;
const clients = [];
try {
  service = await startServer({ port: 0, dataDir });
  const base = `http://127.0.0.1:${service.port}`;
  const command = (route, value) => fetch(base + '/api/' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  await command('mode', { mode: 'demo' }); await command('demo', { scenario: 'results' });
  await new Promise(resolve => setTimeout(resolve, 250)); await command('demo', { scenario: 'normal' });
  const results = [];
  for (const count of [1, 4]) {
    let frames = 0, bytes = 0, reportMessages = 0, reportBytes = 0, legacyBytes = 0, serializationMs = 0, legacySerializationMs = 0;
    const received = [];
    for (let index = 0; index < count; index++) {
      const socket = io(base, { transports: ['websocket'], auth: { scope: 'control' }, autoConnect: false }); clients.push(socket);
      let report;
      socket.on('finished-map', snapshot => { report = snapshot.report; reportMessages++; reportBytes += Buffer.byteLength(JSON.stringify(snapshot)); });
      socket.on('match', frame => {
        if ((received[index] || 0) >= 31) return;
        frames++; received[index] = (received[index] || 0) + 1;
        let started = performance.now(); const serialized = JSON.stringify(frame); serializationMs += performance.now() - started;
        bytes += Buffer.byteLength(serialized);
        const { finishedMapVersion, ...legacy } = frame;
        if (report) legacy.finishedMap = report;
        started = performance.now(); const legacySerialized = JSON.stringify(legacy); legacySerializationMs += performance.now() - started;
        legacyBytes += Buffer.byteLength(legacySerialized);
      });
      socket.connect(); await once(socket, 'connect');
    }
    const started = performance.now();
    while (received.some(value => value < 31) || received.length < count) await new Promise(resolve => setTimeout(resolve, 20));
    const elapsedMs = Math.round(performance.now() - started);
    for (const socket of clients.splice(0)) socket.disconnect();
    results.push({ subscribers: count, frames, frameBytes: bytes, reportMessages, reportBytes, totalBytes: bytes + reportBytes, equivalentLegacyBytes: legacyBytes,
      savedPercent: Math.round((1 - (bytes + reportBytes) / legacyBytes) * 10000) / 100,
      serializationMs: Math.round(serializationMs * 100) / 100, legacySerializationMs: Math.round(legacySerializationMs * 100) / 100, elapsedMs });
  }
  console.log(JSON.stringify({ kind: 'finished-map-payload', results }));
} finally { clients.forEach(socket => socket.disconnect()); await service?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
