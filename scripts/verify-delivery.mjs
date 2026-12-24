import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { deliveryPrograms, prepareDelivery, verifyDeliveryDirectory } from './delivery-core.mjs';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2), position = args.indexOf('--directory');
const directory = position < 0 ? null : path.resolve(args[position + 1]);
const install = args.includes('--install-production');
function run(command, argv, cwd, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argv, { cwd, env, windowsHide: true, stdio: 'inherit' });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error('Delivery verification process failed: ' + code)));
  });
}
let output;
try {
  let stage = directory;
  if (!stage) { output = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-delivery-test-')); stage = (await prepareDelivery({ root, outputRoot: output })).stage; }
  else {
    output = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-delivery-test-'));
    for (const program of deliveryPrograms) {
      const source = path.join(stage, program.folder), manifest = await verifyDeliveryDirectory(source), target = path.join(output, program.folder); fs.mkdirSync(target);
      for (const relative of [...Object.keys(manifest.files), 'component-build.json']) { const destination = path.join(target, relative); fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.copyFileSync(path.join(source, relative), destination); }
    }
    stage = output;
  }
  for (const program of deliveryPrograms) {
    const current = path.join(stage, program.folder); await verifyDeliveryDirectory(current);
    if (install) {
      if (process.platform === 'win32') await run('cmd.exe', ['/d', '/s', '/c', 'npm ci --omit=dev --ignore-scripts --no-audit --no-fund'], current);
      else await run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], current);
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^FLUENT_|^LOGTO_|^SMTP_|^NODE_PATH$/.test(name)));
    await run(process.execPath, [path.join(root, 'scripts/delivery-probe.mjs'), current], current, env);
    const local = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-delivery-cli-'));
    try { await run(process.execPath, ['cli.mjs', 'help'], current, { ...env, FLUENT_DATA_DIR: local }); }
    finally { if (path.dirname(local) !== path.resolve(os.tmpdir()) || !path.basename(local).startsWith('fluent-delivery-cli-')) throw new Error('Invalid CLI test cleanup'); fs.rmSync(local, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
} finally {
  if (output) { if (path.dirname(output) !== path.resolve(os.tmpdir()) || !path.basename(output).startsWith('fluent-delivery-test-')) throw new Error('Invalid delivery test cleanup'); fs.rmSync(output, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
