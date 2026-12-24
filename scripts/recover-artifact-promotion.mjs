import path from 'node:path';
import { recoverArtifactPromotion } from './artifact-promotion.mjs';
const args = process.argv.slice(2);
const argument = name => { const at = args.indexOf(name); if (at < 0 || !args[at + 1]) throw new Error(`Missing ${name}`); return args[at + 1]; };
try {
  const result = recoverArtifactPromotion({ root: path.resolve(argument('--root')), journalPath: path.resolve(argument('--journal')) });
  console.log(JSON.stringify({ ...result, remoteState: 'Local artifacts recovered only. Inspect any publication events and remote active versions before retrying.' }, null, 2));
} catch (error) { console.error(error.message); process.exitCode = 1; }
