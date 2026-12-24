import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportDelivery } from './delivery-core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output')) throw new Error('Usage: export-delivery.mjs [--output <delivery directory>]');
const result = await exportDelivery({ root, ...(args.length && { outputRoot: path.resolve(args[1]) }) });
console.log(JSON.stringify({ ok: true, version: result.version, commit: result.commit, dirty: result.dirty, components: result.entries.map(item => path.basename(item.target)), journalPath: result.journalPath }));
