import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import openZip from 'unzipper/lib/Open/directory.js';
import { build } from 'esbuild';
import { createArchive, extractArchiveEntry, readArchiveEntry } from '../server/archive.mjs';
import { PACKAGE_LIMITS, assertPackageBudget } from '../server/package-media.mjs';
import { exportLayoutPackage, importLayoutPackage } from '../server/layout-package.mjs';
import { exportConfigurationPackage, importConfigurationPackage } from '../server/config-package.mjs';
import { defaults, validateSettings } from '../shared/model.mjs';
import { captureLayout } from '../shared/layout-library.mjs';

const MiB = 1024 * 1024;
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-archive-tests-'));
  t.after(() => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('fluent-archive-tests-'));
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return directory;
}
const box = (type, body) => { const bytes = Buffer.alloc(8 + body.length); bytes.writeUInt32BE(bytes.length); bytes.write(type, 4); body.copy(bytes, 8); return bytes; };
// The same structural M4A fixture used by the upload tests, with a sparse mdat.
// It exercises exact byte sizes without retaining a complete input on the main thread.
function audioFile(filename, size, discriminator = 0) {
  const handler = Buffer.alloc(12); handler.write('soun', 8);
  const prefix = Buffer.concat([box('ftyp', Buffer.from('M4A \0\0\0\0')), box('moov', box('trak', box('mdia', box('hdlr', handler))))]);
  const media = Buffer.alloc(8); media.writeUInt32BE(size - prefix.length); media.write('mdat', 4);
  fs.writeFileSync(filename, Buffer.concat([prefix, media])); fs.truncateSync(filename, size);
  const fd = fs.openSync(filename, 'r+'); try { fs.writeSync(fd, Buffer.from([discriminator]), 0, 1, size - 1); } finally { fs.closeSync(fd); }
  return { filename };
}
function settings(references = []) {
  const value = structuredClone(defaults); value.teams.A.logo = ''; value.teams.B.logo = '';
  value.futureExtension = { assets: references }; validateSettings(value); return value;
}
const layouts = references => [{ id: 'layout-archive', name: 'Archive', configuration: captureLayout(settings(references)) }];
const digest = async filename => { const hash = crypto.createHash('sha256'); for await (const chunk of fs.createReadStream(filename)) hash.update(chunk); return hash.digest('hex'); };
const zipDirectory = bytes => openZip({ size: async () => bytes.length, stream: (start, length) => Readable.from([bytes.subarray(start, length ? start + length : undefined)]) });

test('accepted audio at 32/64 MiB minus one and exact boundaries roundtrips; plus one rejects cleanly', async t => {
  const directory = fixture(t), scratch = path.join(directory, 'scratch'); fs.mkdirSync(scratch);
  for (const [format, limit] of [['layout', 32 * MiB], ['configuration', 64 * MiB]]) {
    for (const delta of [-1, 0, 1]) {
      const uploadDir = path.join(directory, `source-${format}-${delta}`);
      fs.mkdirSync(uploadDir); const target = path.join(uploadDir, 'track.m4a'); audioFile(target, limit + delta);
      const exportPackage = format === 'layout'
        ? () => exportLayoutPackage({ layouts: layouts(['/uploads/track.m4a']), readAsset: () => ({ filename: target }), temporaryDirectory: scratch, fileOutput: true })
        : () => exportConfigurationPackage({ settings: settings(['/uploads/track.m4a']), uploadDir, validateConfiguration: validateSettings, temporaryDirectory: scratch, fileOutput: true });
      if (delta > 0) { await assert.rejects(exportPackage, /32 MiB|64 MiB/); assert.deepEqual(fs.readdirSync(scratch), []); continue; }
      const output = await exportPackage();
      assert.ok(output.size > 22); assert.equal(fs.statSync(output.path).size, output.size);
      const bytes = await fsp.readFile(output.path), destination = path.join(directory, `restore-${format}-${delta}`);
      fs.mkdirSync(destination); const restoredUploads = path.join(destination, 'uploads');
      if (format === 'layout') {
        const [restored] = await importLayoutPackage(bytes, { uploadDir: restoredUploads, validateConfiguration: validateSettings });
        assert.equal(restored.configuration.futureExtension.assets.length, 1);
      } else {
        let applied = false;
        await importConfigurationPackage(bytes, { dataDir: destination, uploadDir: restoredUploads, validateConfiguration: validateSettings, readSettings: () => settings(), applySettings: () => { applied = true; } });
        assert.equal(applied, true);
      }
      const [filename] = fs.readdirSync(restoredUploads);
      assert.equal(fs.statSync(path.join(restoredUploads, filename)).size, limit + delta);
      assert.equal(await digest(path.join(restoredUploads, filename)), await digest(target));
      await output.dispose(); await output.dispose(); assert.deepEqual(fs.readdirSync(scratch), []);
    }
  }
});

test('40 MiB local WAV is refused by layout export and remains usable by full configuration backup', async t => {
  const directory = fixture(t), uploadDir = path.join(directory, 'source'); fs.mkdirSync(uploadDir);
  const filename = path.join(uploadDir, 'long.wav'), header = Buffer.alloc(44), size = 40 * MiB;
  header.write('RIFF'); header.writeUInt32LE(size - 8, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(8000, 24); header.writeUInt32LE(16000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(size - 44, 40);
  fs.writeFileSync(filename, header); fs.truncateSync(filename, size);
  await assert.rejects(exportLayoutPackage({ layouts: layouts(['/uploads/long.wav']), readAsset: () => ({ filename }) }), /32 MiB/);
  assert.equal(fs.statSync(filename).size, size);
  const bytes = await exportConfigurationPackage({ settings: settings(['/uploads/long.wav']), uploadDir, validateConfiguration: validateSettings });
  const dataDir = path.join(directory, 'restored'); fs.mkdirSync(dataDir);
  await importConfigurationPackage(bytes, { uploadDir: path.join(dataDir, 'uploads'), dataDir, validateConfiguration: validateSettings, readSettings: () => settings(), applySettings: () => {} });
  assert.equal(await digest(path.join(dataDir, 'uploads/long.wav')), await digest(filename));
});

test('dedup keeps all references but counts each physical ZIP entry once and each full restore path', async t => {
  const directory = fixture(t), uploadDir = path.join(directory, 'source'); fs.mkdirSync(uploadDir);
  const first = audioFile(path.join(uploadDir, 'one.m4a'), MiB); fs.copyFileSync(first.filename, path.join(uploadDir, 'two.m4a'));
  for (const format of ['layout', 'configuration']) {
    const bytes = format === 'layout'
      ? await exportLayoutPackage({ layouts: layouts(['/uploads/one.m4a', '/uploads/two.m4a', '/uploads/one.m4a']), readAsset: reference => ({ filename: path.join(uploadDir, path.basename(reference)) }) })
      : await exportConfigurationPackage({ settings: settings(['/uploads/one.m4a', '/uploads/two.m4a']), uploadDir, validateConfiguration: validateSettings });
    const archive = await zipDirectory(bytes), manifest = JSON.parse((await archive.files.find(file => file.path === 'manifest.json').buffer()).toString());
    assert.equal(archive.files.filter(file => file.path.startsWith('assets/')).length, 1); assert.equal(manifest.assets.length, 2);
    const dataDir = path.join(directory, format); fs.mkdirSync(dataDir); const restoredUploads = path.join(dataDir, 'uploads');
    if (format === 'layout') await importLayoutPackage(bytes, { uploadDir: restoredUploads, validateConfiguration: validateSettings });
    else await importConfigurationPackage(bytes, { uploadDir: restoredUploads, dataDir, validateConfiguration: validateSettings, readSettings: () => settings(), applySettings: () => {} });
    assert.equal(fs.readdirSync(restoredUploads).length, format === 'layout' ? 1 : 2);
  }
});

test('all shared capacities accept the exact integer boundary and reject one byte/item over it', () => {
  for (const [format, limits] of Object.entries(PACKAGE_LIMITS)) {
    for (const [key, limit] of Object.entries(limits)) {
      const budget = key === 'fileBytes' ? null : key === 'totalBytes' ? 'uncompressedBytes' : key;
      if (!budget) continue;
      assert.doesNotThrow(() => assertPackageBudget(format, { [budget]: limit - 1 }));
      assert.doesNotThrow(() => assertPackageBudget(format, { [budget]: limit }));
      assert.throws(() => assertPackageBudget(format, { [budget]: limit + 1 }), /容量限制/);
    }
  }
});

test('metadata entry limits fail before publishing an oversized manifest or settings document', async t => {
  const directory = fixture(t);
  for (const format of ['layout', 'configuration']) {
    const archive = await createArchive({ format, directory });
    await assert.rejects(archive.entry('manifest.json', Buffer.alloc(PACKAGE_LIMITS[format].manifestBytes + 1, 32)), /上限/);
    await archive.dispose(); assert.equal(fs.existsSync(archive.temporary), false);
  }
  const archive = await createArchive({ format: 'configuration', directory });
  await assert.rejects(archive.entry('settings.json', Buffer.alloc(PACKAGE_LIMITS.configuration.settingsBytes + 1, 32)), /上限/);
  await archive.dispose(); assert.equal(fs.existsSync(archive.temporary), false);
});

test('actual compressed archive overhead cannot produce an export above 256 MiB', async t => {
  const directory = fixture(t), sources = new Map(), original = path.join(directory, 'random.m4a');
  audioFile(original, 32 * MiB);
  const random = crypto.randomBytes(32 * MiB - 80), fd = fs.openSync(original, 'r+');
  try { fs.writeSync(fd, random, 0, random.length, 80); } finally { fs.closeSync(fd); }
  for (let index = 0; index < 8; index++) {
    const filename = path.join(directory, `${index}.m4a`); fs.copyFileSync(original, filename);
    const handle = fs.openSync(filename, 'r+'); try { fs.writeSync(handle, Buffer.from([index]), 0, 1, 32 * MiB - 1); } finally { fs.closeSync(handle); }
    sources.set(`/uploads/${index}.m4a`, { filename });
  }
  await assert.rejects(exportLayoutPackage({ layouts: layouts([...sources.keys()]), readAsset: reference => sources.get(reference), temporaryDirectory: directory, fileOutput: true }), /archiveBytes.*容量限制/);
  assert.equal(fs.readdirSync(directory).filter(name => name.startsWith('.fluent-archive-')).length, 0);
});

test('layout export includes the manifest in the actual 256 MiB expanded budget', async t => {
  const directory = fixture(t), sources = new Map();
  for (let index = 0; index < 8; index++) sources.set(`/uploads/${index}.m4a`, audioFile(path.join(directory, `${index}.m4a`), 32 * MiB, index));
  await assert.rejects(exportLayoutPackage({ layouts: layouts([...sources.keys()]), readAsset: reference => sources.get(reference), temporaryDirectory: directory, fileOutput: true }), /容量限制/);
  assert.equal(fs.readdirSync(directory).filter(name => name.startsWith('.fluent-archive-')).length, 0);
  audioFile(sources.get('/uploads/7.m4a').filename, 30 * MiB, 7);
  const output = await exportLayoutPackage({ layouts: layouts([...sources.keys()]), readAsset: reference => sources.get(reference), temporaryDirectory: directory, fileOutput: true });
  assert.ok(output.uncompressedBytes > 254 * MiB && output.uncompressedBytes < 256 * MiB);
  const bytes = await fsp.readFile(output.path), restored = path.join(directory, 'restored');
  await importLayoutPackage(bytes, { uploadDir: restored, validateConfiguration: validateSettings });
  assert.equal(fs.readdirSync(restored).length, 8); await output.dispose();
});

test('full configuration expanded budget counts duplicate restore paths plus its metadata', async t => {
  const directory = fixture(t), uploadDir = path.join(directory, 'source'); fs.mkdirSync(uploadDir);
  const original = audioFile(path.join(uploadDir, '0.m4a'), 64 * MiB);
  for (let index = 1; index < 8; index++) fs.linkSync(original.filename, path.join(uploadDir, `${index}.m4a`));
  await assert.rejects(exportConfigurationPackage({ settings: settings(), uploadDir, temporaryDirectory: directory, fileOutput: true }), /expandedBytes.*容量限制/);
  assert.equal(fs.readdirSync(directory).filter(name => name.startsWith('.fluent-archive-')).length, 0);
  assert.equal(fs.readdirSync(uploadDir).length, 8);
});

test('layout export cannot publish a ZIP whose asset entries leave no room for the manifest', async t => {
  const directory = fixture(t), references = Array.from({ length: 3001 }, (_, index) => `/uploads/${index}.png`);
  await assert.rejects(exportLayoutPackage({ layouts: layouts(references), readAsset: reference => {
    const bytes = Buffer.alloc(12); bytes.set([137, 80, 78, 71, 13, 10, 26, 10]); bytes.writeUInt32LE(Number(path.basename(reference, '.png')), 8); return bytes;
  }, temporaryDirectory: directory, fileOutput: true }), /entries.*容量限制/);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('worker failure, cancellation and concurrent calls settle promptly and clean partial output', async t => {
  const directory = fixture(t), source = audioFile(path.join(directory, 'large.m4a'), 32 * MiB);
  const controller = new AbortController(), archive = await createArchive({ format: 'layout', signal: controller.signal, directory });
  const pending = archive.asset('/uploads/large.m4a', source);
  await assert.rejects(archive.entry('manifest.json', Buffer.from('{}')), /逐项等待/);
  controller.abort(); await assert.rejects(pending, { name: 'AbortError' }); await archive.dispose();
  assert.equal(fs.existsSync(archive.temporary), false); await assert.rejects(archive.entry('manifest.json', Buffer.from('{}')), { name: 'AbortError' });
  const failed = await createArchive({ format: 'layout', directory });
  await failed.entry('manifest.json', Buffer.from('{}'));
  await assert.rejects(failed.asset('/uploads/bad.png', Buffer.from('BAD!')), /不符/);
  await failed.dispose(); assert.equal(fs.existsSync(failed.temporary), false);
  await assert.rejects(failed.entry('manifest.json', Buffer.from('{}')), /不符/);
});

test('worker startup errors and unexpected exits reject future requests and remove temporary directories', async t => {
  const directory = fixture(t);
  for (const [index, source] of [123, 'process.exit(0)', 'throw new Error("worker fixture failed")'].entries()) {
    const target = path.join(directory, `helper-${index}.mjs`);
    await build({ entryPoints: [path.resolve('server/archive.mjs')], outfile: target, bundle: true, platform: 'node', format: 'esm', define: { __FLUENT_ARCHIVE_WORKER__: JSON.stringify(source) }, logLevel: 'silent' });
    const { createArchive: create } = await import(pathToFileURL(target).href);
    if (index === 0) await assert.rejects(create({ format: 'layout', directory }), /string|String/);
    else {
      const archive = await create({ format: 'layout', directory });
      await assert.rejects(archive.entry('manifest.json', Buffer.from('{}')), /退出|fixture failed/);
      await assert.rejects(archive.entry('manifest.json', Buffer.from('{}')), /退出|fixture failed/);
      await archive.dispose(); assert.equal(fs.existsSync(archive.temporary), false);
    }
    assert.equal(fs.readdirSync(directory).filter(name => name.startsWith('.fluent-archive-')).length, 0);
  }
});

test('partial extraction is removed after cancellation and metadata reads honor an already aborted signal', async t => {
  const directory = fixture(t), controller = new AbortController(), filename = path.join(directory, 'partial');
  const entry = { uncompressedSize: 8, async *stream() { yield Buffer.from('first'); controller.abort(); yield Buffer.from('end'); } };
  await assert.rejects(extractArchiveEntry(entry, filename, 8, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(fs.existsSync(filename), false);
  await assert.rejects(readArchiveEntry(entry, 8, { signal: controller.signal }), { name: 'AbortError' });
  const oversize = { uncompressedSize: 2, stream: () => Readable.from([Buffer.from('three')]) };
  await assert.rejects(extractArchiveEntry(oversize, filename, 2), /声明大小/); assert.equal(fs.existsSync(filename), false);
});
