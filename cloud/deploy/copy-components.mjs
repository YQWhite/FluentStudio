import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The cloud source distribution keeps production modules at its root. Copy the
// complete module set so newly added startup, sync, SSO or metrics modules cannot
// be omitted by an outdated deployment whitelist. Maintenance probes stay out.
export function copyComponentModules(source, target) {
  const modules = fs.readdirSync(source, { withFileTypes: true }).filter(entry => entry.name.endsWith('.mjs') && !entry.name.startsWith('verify-') && !entry.name.endsWith('.test.mjs'));
  if (!modules.length) throw new Error('Cloud source has no production modules');
  fs.mkdirSync(target, { recursive: true });
  for (const entry of modules) {
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Cloud module must be a regular file: ' + entry.name);
    const destination = path.join(target, entry.name);
    if (fs.existsSync(destination) && fs.lstatSync(destination).isSymbolicLink()) throw new Error('Cloud module target cannot be a link: ' + entry.name);
    fs.copyFileSync(path.join(source, entry.name), destination);
  }
  return modules.map(entry => entry.name).sort();
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw new Error('Usage: node copy-components.mjs <cloud-source> <component-directory>');
  copyComponentModules(path.resolve(process.argv[2]), path.resolve(process.argv[3]));
}
