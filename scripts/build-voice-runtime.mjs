import { spawn } from 'node:child_process';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const python = process.env.FLUENT_VOICE_BUILD_PYTHON;
const assets = process.env.FLUENT_VOICE_BUILD_ASSETS;
if (!python || !assets) throw new Error('Set FLUENT_VOICE_BUILD_PYTHON and FLUENT_VOICE_BUILD_ASSETS first.');
const child = spawn(python, [path.join(root, 'native/VoiceWorker/build.py'), '--assets', assets],
  { cwd: root, windowsHide: true, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code || 0; });
