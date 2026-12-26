import { spawn } from 'node:child_process';
import { build, createServer } from 'vite';
import electron from 'electron';
import path from 'node:path';
await build({ configFile: 'vite.lan.config.ts' });
const vite = await createServer({ server: { host: '127.0.0.1' } });
await vite.listen();
const env = { ...process.env, FLUENT_DEV_URL: 'http://127.0.0.1:5173', FLUENT_DATA_DIR: path.resolve('.local') };
delete env.ELECTRON_RUN_AS_NODE; delete env.FLUENT_EXTERNAL_SERVER;
// Use the production desktop bridge and backend in development as well.
const child = spawn(electron, ['.'], { windowsHide: true, stdio: 'inherit', env });
let closing = false;
async function close() { if (closing) return; closing = true; child.kill(); await vite.close(); process.exit(0); }
child.on('exit', close); process.on('SIGINT', close); process.on('SIGTERM', close);
