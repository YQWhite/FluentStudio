import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { createVoiceTranscriber, voiceRecognitionAssets } from '../server/voice-transcriber.mjs';

// Explicit operator acceptance: fetch real S3 artifacts into a disposable empty cache.
for (const asset of Object.values(voiceRecognitionAssets)) {
  const response = await fetch(asset.url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, 302);
  const target = new URL(response.headers.get('location'));
  assert.equal(target.origin, 'https://cn-nb2.rains3.com');
  assert.ok(target.pathname.includes('/' + asset.sha + '/'));
  await response.body?.cancel();
}
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-s3-recognition-')), states = [];
let engine, deadline;
try {
  await new Promise((resolve, reject) => {
    deadline = setTimeout(() => reject(new Error('S3 recognition installation timed out')), 180000);
    let previous = '';
    engine = createVoiceTranscriber({ directory, onResult() {}, onState(state) {
      states.push(state);
      const step = state.phase + ':' + state.component + ':' + Math.floor(state.progress * 10);
      if (step !== previous) { previous = step; console.log(JSON.stringify(state)); }
      if (state.phase === 'ready') resolve();
      if (state.phase === 'error') reject(new Error(state.error));
    } });
    engine.configure(true);
  });
  assert.equal(fs.statSync(path.join(directory, 'ggml-tiny-q5_1.bin')).size, voiceRecognitionAssets.model.size);
  assert.ok(fs.existsSync(path.join(directory, 'whisper-1.8.3', 'whisper-cli.exe')));
  for (const component of ['识别程序', '语音识别模型']) {
    assert.ok(states.some(state => state.phase === 'downloading' && state.component === component));
    assert.ok(states.some(state => state.phase === 'verifying' && state.component === component));
  }
  assert.ok(states.some(state => state.totalBytes === voiceRecognitionAssets.runtime.size + voiceRecognitionAssets.model.size));
  console.log(JSON.stringify({ passed: true, runtimeFromS3: true, modelFromS3: true, freshInstall: true, sizesAndSha256Verified: true }));
} finally {
  clearTimeout(deadline); engine?.close();
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
