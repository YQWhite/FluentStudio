import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createVoiceTranscriber, recognitionScheduling } from '../server/voice-transcriber.mjs';
import { wav } from '../server/listen-in.mjs';

const directory = path.resolve('.local/listen-in/recognizer');
assert.ok(fs.existsSync(path.join(directory, 'ggml-tiny-q5_1.bin')), 'Install the recognition fixture first.');
const recordings = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-recognition-priority-'));
const id = crypto.randomUUID(), pcm = Buffer.alloc(48000 * 2 * 4);
for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 48000 * Math.PI * 440) * 4000), i * 2);
fs.writeFileSync(path.join(recordings, id + '.wav'), wav(pcm));
let resolve, reject, observed;
const completion = new Promise((ok, no) => { resolve = ok; reject = no; });
const engine = createVoiceTranscriber({ directory,
  spawnImpl(file, args, options) {
    assert.equal(args[args.indexOf('-t') + 1], '1');
    assert.equal(options.env.OMP_THREAD_LIMIT, '1');
    assert.equal(options.env.OPENBLAS_NUM_THREADS, '1');
    const process = spawn(file, args, options);
    process.once('spawn', () => {
      try { observed = os.getPriority(process.pid); assert.equal(observed, recognitionScheduling.priority); }
      catch (error) { reject(error); }
    });
    return process;
  },
  onState(event) { if (event.phase === 'error') reject(new Error(event.error)); },
  onResult(event) { event.error ? reject(new Error(event.error)) : resolve(event); },
});
const timer = setTimeout(() => reject(new Error('Recognition fixture timed out')), 95000);
try {
  engine.configure(true); engine.enqueue({ id, start: Date.now(), directory: recordings, owner: 'fixture' });
  const result = await completion;
  assert.equal(result.id, id);
  assert.equal(observed, recognitionScheduling.priority);
  console.log(JSON.stringify({ passed: true, actualWhisperProcess: true, priority: observed, threads: 1, mathLibraryThreads: 1 }));
} finally { clearTimeout(timer); engine.close(); fs.rmSync(recordings, { recursive: true, force: true }); }
