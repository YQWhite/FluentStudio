import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { exportLayoutPackage, importLayoutPackage } from '../server/layout-package.mjs';
import { exportConfigurationPackage, importConfigurationPackage } from '../server/config-package.mjs';
import { defaults, validateSettings } from '../shared/model.mjs';
import { captureLayout } from '../shared/layout-library.mjs';

const root = path.resolve(import.meta.dirname, '..'), parent = path.join(root, '.local'); fs.mkdirSync(parent, { recursive: true });
const directory = fs.mkdtempSync(path.join(parent, 'archive-compatibility-'));
try {
  const baseline = path.join(directory, 'baseline'); fs.mkdirSync(path.join(baseline, 'server'), { recursive: true });
  fs.cpSync(path.join(root, 'shared'), path.join(baseline, 'shared'), { recursive: true });
  for (const name of ['config-package.mjs', 'layout-package.mjs', 'audio-upload.mjs']) fs.writeFileSync(path.join(baseline, 'server', name), execFileSync('git', ['show', `a50ef53:server/${name}`], { cwd: root, maxBuffer: 10 * 1024 * 1024 }));
  const previousLayout = await import(pathToFileURL(path.join(baseline, 'server/layout-package.mjs')).href), previousConfiguration = await import(pathToFileURL(path.join(baseline, 'server/config-package.mjs')).href);
  const uploadDir = path.join(directory, 'source'); fs.mkdirSync(uploadDir);
  const wav = Buffer.alloc(108); wav.write('RIFF'); wav.writeUInt32LE(100, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(64, 40); fs.writeFileSync(path.join(uploadDir, 'track.wav'), wav);
  const settings = structuredClone(defaults); settings.teams.A.logo = ''; settings.teams.B.logo = ''; settings.media.pause.enabled = true; settings.media.pause.asset = '/uploads/track.wav'; validateSettings(settings);
  const layouts = [{ id: 'layout-compatibility', name: 'Compatibility', configuration: captureLayout(settings) }], results = [];
  for (const [direction, exporter, importer] of [['old-to-new', previousLayout.exportLayoutPackage, importLayoutPackage], ['new-to-old', exportLayoutPackage, previousLayout.importLayoutPackage]]) {
    const bytes = await exporter({ layouts, readAsset: () => wav }), destination = path.join(directory, 'layout-' + direction);
    const [restored] = await importer(bytes, { uploadDir: destination, validateConfiguration: validateSettings });
    assert.equal(restored.configuration.media.pause.enabled, true); assert.deepEqual(fs.readFileSync(path.join(destination, path.basename(restored.configuration.media.pause.asset))), wav);
    results.push({ format: 'layout', direction, restored: true });
  }
  for (const [direction, exporter, importer] of [['old-to-new', previousConfiguration.exportConfigurationPackage, importConfigurationPackage], ['new-to-old', exportConfigurationPackage, previousConfiguration.importConfigurationPackage]]) {
    const bytes = await exporter({ settings, uploadDir, validateConfiguration: validateSettings }), dataDir = path.join(directory, 'configuration-' + direction); fs.mkdirSync(dataDir);
    let applied;
    await importer(bytes, { uploadDir: path.join(dataDir, 'uploads'), dataDir, validateConfiguration: validateSettings, readSettings: () => settings, applySettings: value => { applied = value; } });
    assert.equal(applied.media.pause.asset, '/uploads/track.wav'); assert.deepEqual(fs.readFileSync(path.join(dataDir, 'uploads/track.wav')), wav);
    results.push({ format: 'configuration', direction, restored: true });
  }
  process.stdout.write(JSON.stringify({ ok: true, baseline: 'a50ef53', results }) + '\n');
} finally {
  if (path.dirname(directory) !== parent || !path.basename(directory).startsWith('archive-compatibility-')) throw new Error('Unsafe archive compatibility cleanup');
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
