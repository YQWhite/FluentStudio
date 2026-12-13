import fs from 'node:fs';
import path from 'node:path';
import { wav } from '../server/listen-in.mjs';

// Original, deterministic notification sounds; no external samples or downloads.
const rate = 48000, directory = path.resolve('public/assets/audio');
fs.mkdirSync(directory, { recursive: true });
function cue(notes, length = .22) {
  const pcm = Buffer.alloc(Math.ceil(length * rate) * 2);
  for (let index = 0; index < pcm.length / 2; index++) {
    const time = index / rate;
    let value = 0;
    for (const [start, frequency, duration] of notes) {
      const elapsed = time - start;
      if (elapsed < 0 || elapsed >= duration) continue;
      const attack = Math.min(1, elapsed / .005), release = Math.min(1, (duration - elapsed) / .018);
      const envelope = attack * release;
      const phase = 2 * Math.PI * frequency * elapsed;
      value += .26 * envelope * (Math.sin(phase) + .10 * Math.sin(phase * 2));
    }
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), index * 2);
  }
  return wav(pcm);
}
const connect = cue([[0, 659.255, .075], [.10, 880, .095]]);
const disconnect = cue([[0, 880, .075], [.10, 659.255, .095]]);
fs.writeFileSync(path.join(directory, 'listen-in-connect.wav'), connect);
fs.writeFileSync(path.join(directory, 'listen-in-disconnect.wav'), disconnect);
console.log('Generated original Listen-in connect / disconnect cues (0.22 seconds each).');
