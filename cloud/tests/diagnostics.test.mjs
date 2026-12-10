import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import express from 'express';
import { createApi } from '../api.mjs';
import { config } from '../config.mjs';
import { createSession } from '../auth.mjs';
import { openDb } from '../db.mjs';
import { diagnosticsAdminRoutes } from '../diagnostics.mjs';
import { errorHandler } from '../http.mjs';

test('diagnostics require authentication, store samples only in object storage, and group repeat reports by account', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-test-diagnostics-'));
  const cfg = config({ dataDir, cookieSecure: false, logtoOnly: false, logtoUser: null });
  const db = openDb(dataDir);
  const objects = new Map();
  const storage = {
    configured: true,
    async writeManifest(key, data) { objects.set(key, data); },
    async readManifest(key) { return objects.get(key); },
  };
  const api = createApi({ config: cfg, db, syncStorage: storage, releaseStorage: { configured: false } });
  const admin = express();
  diagnosticsAdminRoutes(admin, { db, storage });
  admin.use(errorHandler);
  const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
  const [apiServer, adminServer] = await Promise.all([listen(api.app), listen(admin)]);
  t.after(async () => {
    await Promise.all([apiServer, adminServer].map(server => new Promise(resolve => server.close(resolve))));
    api.close();
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const add = (id, name) => {
    const now = Date.now();
    db.prepare(`INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(id, id, id+'@example.test', name, 'fixture', now, now, now);
    return createSession(db, id);
  };
  const first = add('first', 'First User'), second = add('second', 'Second User');
  const payload = {
    id: randomUUID(), createdAt: Date.now(), durationMs: 250, platform: 'win32', version: '2.8.20',
    hardware: { cpu: 'CPU fixture', logicalCores: 2, privateFiles: 'never store' },
    samples: [[250, 101, 29, 3, 17, 62, 26, 89, null, 1, 1, 60, 80, 3]],
  };
  const upload = (report, token) => fetch('http://127.0.0.1:' + apiServer.address().port + '/v1/diagnostics', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ data: gzipSync(JSON.stringify(report)).toString('base64') }),
  });
  const adminFetch = route => fetch('http://127.0.0.1:' + adminServer.address().port + '/api/diagnostics' + route);
  const read = route => adminFetch(route).then(r => r.json());
  assert.equal((await upload(payload)).status, 401);
  assert.equal((await upload(payload, first)).status, 200);
  assert.equal((await upload(payload, first)).status, 200);
  assert.equal((await upload(payload, second)).status, 409);
  const newer = { ...payload, id: randomUUID(), version: '2.8.21', cpuCores: [[250, 19, 96]] };
  assert.equal((await upload(newer, first)).status, 200);
  assert.equal((await upload({ ...newer, id: randomUUID(), cpuCores: [[250, 19, 101]] }, first)).status, 400);
  assert.equal((await upload({ ...payload, id: randomUUID() }, second)).status, 200);
  assert.equal(objects.size, 3);
  const { reports } = await read('?userId=first');
  assert.equal(reports.length, 2);
  assert.equal(reports[0].userName, 'First User');
  assert.equal(reports[0].summary.gsiP95, 101);
  assert.equal(Object.hasOwn(reports[0], 'samples'), false);
  assert.equal(Object.hasOwn(reports[0], 'cpuCores'), false);
  assert.equal(Object.hasOwn(reports[0].hardware, 'privateFiles'), false);
  const { report } = await read('/' + payload.id);
  assert.deepEqual(report.samples, payload.samples);
  assert.equal(Object.hasOwn(report, 'cpuCores'), false);
  const download = await adminFetch('/' + newer.id + '/download');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-disposition').replaceAll('"', ''), `attachment; filename=fluent-diagnostics-${newer.id}.json`);
  const downloaded = await download.json();
  assert.deepEqual(downloaded, (await read('/' + newer.id)).report);
  assert.deepEqual(downloaded.cpuCores, newer.cpuCores);
  assert.equal((await adminFetch('/' + randomUUID() + '/download')).status, 404);
});
