import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import { defaults, emptyMatch } from '../shared/model.mjs';
import { createListenIn } from '../server/listen-in.mjs';
import { voiceRecognitionAssets } from '../server/voice-transcriber.mjs';
import { broadcastAssets, broadcastAssetRoutes } from '../cloud/broadcast-assets.mjs';

test('recognition downloads resolve through stable API routes to the matching pinned S3 artifacts', async t => {
  const app = express(), calls = [];
  broadcastAssetRoutes(app, { configured: true, async presignedGet(key, options) {
    calls.push({ key, options }); return 'https://cn-nb2.rains3.com/fluentstudio/' + key + '?signature=fixture';
  } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port;
  for (const download of Object.values(voiceRecognitionAssets)) {
    const endpoint = new URL(download.url);
    assert.equal(endpoint.origin, 'https://fluentapi.shamirocloud.cn');
    const asset = broadcastAssets.find(asset => asset.route === endpoint.pathname);
    assert.ok(asset); assert.equal(asset.size, download.size); assert.equal(asset.sha256, download.sha);
    const head = await fetch(root + asset.route, { method: 'HEAD' });
    assert.equal(head.status, 200); assert.equal(Number(head.headers.get('content-length')), download.size);
    const get = await fetch(root + asset.route, { redirect: 'manual' });
    assert.equal(get.status, 302);
    const location = new URL(get.headers.get('location'));
    assert.equal(location.origin, 'https://cn-nb2.rains3.com');
    assert.equal(location.pathname, '/fluentstudio/' + asset.key);
    assert.equal(calls.at(-1).options.expiresIn, 300);
  }
});

test('download byte counts, current component and verification status survive the Listen-in state bridge', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-recognition-progress-'));
  const engine = createListenIn({ directory, settings: () => defaults, match: emptyMatch });
  t.after(() => { engine.close(); fs.rmSync(directory, { force: true, recursive: true }); });
  const event = { phase: 'downloading', component: '语音识别模型', progress: .4, downloadedBytes: 14448539, totalBytes: 36121347 };
  engine.recognized(event);
  assert.deepEqual(engine.state().recognition, { ...event, error: '' });
  engine.recognized({ ...event, phase: 'verifying', progress: 1, downloadedBytes: event.totalBytes });
  assert.equal(engine.state().recognition.phase, 'verifying');
  assert.equal(engine.state().recognition.downloadedBytes, event.totalBytes);
  engine.recognized({ phase: 'ready', progress: 1 });
  assert.equal(engine.state().recognition.phase, 'ready');
});
