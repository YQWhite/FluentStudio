import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import { config } from '../cloud/config.mjs';
import { openDb } from '../cloud/db.mjs';
import { createApi } from '../cloud/api.mjs';
import { publishUi } from '../cloud/ui-bundle.mjs';
import { initClientContent, publishRelease, latestRelease } from '../cloud/client-content.mjs';

const require = createRequire(import.meta.url);
const native = require('../electron/updater.cjs');
const apiUrl = 'https://updates.example.test';
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const setupMagic = Buffer.alloc(32);
setupMagic.write('FLUENT_STUDIO_SETUP_V1', 'ascii');

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}

// The fixture is a real nonempty ZIP, including its central directory and CRCs.
// It deliberately contains no runnable application or installer instructions.
function applicationZip(additionalEntries = []) {
  const entries = [
    ['Fluent Studio.exe', Buffer.from('MZ protected application fixture')],
    ['resources/app.asar', Buffer.from('protected native bytecode fixture')],
    ['locales/zh-CN.pak', Buffer.from('locale fixture')],
    ...additionalEntries,
  ];
  const locals = [], records = [];
  let offset = 0;
  for (const [filename, bytes] of entries) {
    const name = Buffer.from(filename), crc = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x314, 4);
    record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8);
    record.writeUInt32LE(crc, 16); record.writeUInt32LE(bytes.length, 20);
    record.writeUInt32LE(bytes.length, 24); record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE((0o100644 << 16) >>> 0, 38); record.writeUInt32LE(offset, 42);
    locals.push(local, name, bytes); records.push(record, name);
    offset += local.length + name.length + bytes.length;
  }
  const central = Buffer.concat(records), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return { bytes: Buffer.concat([...locals, central, end]), entries };
}

// 生成带安装器标记和内嵌 ZIP 的最小包，用于验证下载器读取真实文件格式。
function installer(zip) {
  const stub = Buffer.alloc(512);
  stub.write('MZ', 'ascii');
  const footer = Buffer.alloc(80);
  setupMagic.copy(footer); footer.writeBigUInt64LE(BigInt(stub.length), 32);
  footer.writeBigUInt64LE(BigInt(zip.length), 40);
  crypto.createHash('sha256').update(zip).digest().copy(footer, 48);
  return Buffer.concat([stub, zip, footer]);
}

async function fixture(t, { serve = false } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-update-contract-'));
  const cfg = config({ dataDir, apiOrigin: apiUrl, cookieSecure: false });
  const db = openDb(dataDir); initClientContent(db);
  const objects = new Map(), calls = [];
  let service, server;
  const storage = {
    configured: true, failVerification: false,
    async putFile(input) {
      calls.push(['put', input.key]);
      const bytes = fs.readFileSync(input.filename);
      assert.equal(input.size, bytes.length); assert.equal(input.sha256, sha256(bytes));
      assert.equal(latestRelease(db), null, 'Publication must wait for remote verification');
      objects.set(input.key, bytes);
    },
    async verify(key, expected) {
      calls.push(['verify', key]);
      assert.equal(latestRelease(db), null, 'Unverified bytes cannot become the active release');
      if (this.failVerification) throw new Error('fixture readback mismatch');
      assert.equal(objects.get(key).length, expected.size);
      assert.equal(sha256(objects.get(key)), expected.sha256);
    },
    async open(key, { range } = {}) {
      calls.push(['open', key, range]);
      const original = objects.get(key); assert.ok(original, 'Download addresses the published object');
      const bounds = range && /^bytes=(\d+)-(\d+)$/.exec(range);
      const bytes = bounds ? original.subarray(Number(bounds[1]), Number(bounds[2]) + 1) : original;
      return { body: Readable.from([bytes]), size: bytes.length };
    },
  };
  t.after(async () => {
    if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
    service?.close(); db.close();
    assert.equal(path.dirname(dataDir), os.tmpdir());
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  let base;
  if (serve) {
    service = createApi({ db, config: cfg, releaseStorage: storage });
    server = await new Promise((resolve) => { const pending = service.app.listen(0, '127.0.0.1', () => resolve(pending)); });
    base = `http://127.0.0.1:${server.address().port}`;
  }
  const publishInterface = (version) => {
    const filename = path.join(dataDir, `ui-${version}.gz`);
    fs.writeFileSync(filename, zlib.gzipSync(Buffer.from(JSON.stringify({
      version, files: [{ path: 'index.html', data: Buffer.from('<div>protected HUD fixture</div>').toString('base64') }],
    }))));
    return publishUi(cfg, filename);
  };
  const options = { apiUrl, publicKey: fs.readFileSync(cfg.publicPath), currentVersion: '2.5.0' };
  const nativeFetch = (url, options) => {
    const remote = new URL(url); assert.equal(remote.origin, apiUrl);
    return fetch(base + remote.pathname + remote.search, options);
  };
  return { dataDir, cfg, db, storage, calls, objects, publishInterface, options, base, nativeFetch };
}

for (const format of ['zip', 'installer']) {
  test(`real ${format} publication reaches the native verifier, downloader and safe ZIP extractor`, async (t) => {
    const f = await fixture(t, { serve: true }), version = '2.5.1';
    const zip = applicationZip(), bytes = format === 'installer' ? installer(zip.bytes) : zip.bytes;
    const source = path.join(f.dataDir, format === 'installer' ? 'FluentStudio-Setup.exe' : 'FluentStudio.zip');
    fs.writeFileSync(source, bytes); f.publishInterface(version);
    const before = Date.now();
    const published = await publishRelease({ db: f.db, cfg: f.cfg, filename: source, version, notes: 'LTS 更新\n保留本地设置', storage: f.storage });
    assert.equal(published.payload.packageFormat, format);
    assert.equal(typeof published.payload.publishedAt, 'number', 'The actual producer emits epoch milliseconds');
    assert.ok(published.payload.publishedAt >= before && published.payload.publishedAt <= Date.now());
    assert.deepEqual(f.calls.map((row) => row[0]), ['put', 'verify']);
    assert.deepEqual(latestRelease(f.db), { payload: published.payload, signature: published.signature });

    // Consume the real public endpoint rather than synthesizing a client manifest.
    const response = await fetch(f.base + '/v1/client/releases/latest?channel=lts&platform=win32&arch=x64');
    assert.equal(response.status, 200);
    const envelope = await response.json(), release = native.validateReleaseEnvelope(envelope, f.options);
    assert.deepEqual(release, { ...published.payload, updatePolicy: 'optional', deltas: [] });
    assert.equal(release.sha256, sha256(bytes)); assert.equal(release.size, bytes.length);
    const route = new URL(release.url);
    const head = await fetch(f.base + route.pathname + route.search, { method: 'HEAD' });
    assert.equal(head.status, 200); assert.equal(Number(head.headers.get('content-length')), bytes.length);
    assert.equal(head.headers.get('content-type'), format === 'installer' ? 'application/vnd.microsoft.portable-executable' : 'application/zip');
    assert.match(head.headers.get('content-disposition'), format === 'installer' ? /\.exe"$/ : /\.zip"$/);
    const ranged = await fetch(f.base + route.pathname + route.search, { headers: { Range: `bytes=${bytes.length - 80}-` } });
    assert.equal(ranged.status, 206);
    assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), bytes.subarray(-80));

    const downloaded = path.join(f.dataDir, 'downloaded.' + (format === 'installer' ? 'exe' : 'zip'));
    await native.downloadVerifiedRelease(release, downloaded, { fetchImpl: f.nativeFetch });
    assert.deepEqual(fs.readFileSync(downloaded), bytes);
    let payload = downloaded;
    if (format === 'installer') {
      assert.equal(typeof native.extractInstallerPayload, 'function');
      payload = path.join(f.dataDir, 'payload.zip');
      const extracted = await native.extractInstallerPayload(downloaded, payload);
      assert.deepEqual(extracted, { size: zip.bytes.length, sha256: sha256(zip.bytes), offset: 512 });
      assert.deepEqual(fs.readFileSync(payload), zip.bytes);
      await assert.rejects(() => native.extractInstallerPayload(downloaded, payload), /exist|EEXIST|已存在/i);
      assert.deepEqual(fs.readFileSync(payload), zip.bytes, 'An existing destination is never overwritten');
    }
    const stage = path.join(f.dataDir, 'stage');
    const extracted = await native.extractUpdateZip(payload, stage);
    assert.equal(extracted.files, zip.entries.length);
    for (const [relative, expected] of zip.entries) assert.deepEqual(fs.readFileSync(path.join(stage, relative)), expected);

    const tampered = structuredClone(envelope); tampered.payload.notes += ' altered';
    assert.throws(() => native.validateReleaseEnvelope(tampered, f.options), /签名/);
    const corrupt = Buffer.from(bytes); corrupt[Math.floor(corrupt.length / 2)] ^= 0x01;
    await assert.rejects(() => native.downloadVerifiedRelease(release, path.join(f.dataDir, 'corrupt-download'), {
      fetchImpl: async () => new Response(corrupt, { headers: { 'content-length': String(corrupt.length) } }),
    }), /完整性/);
  });
}

test('producer and native both reject malformed installer footers before publishing or expanding bytes', async (t) => {
  const f = await fixture(t), zip = applicationZip().bytes;
  f.publishInterface('2.5.1');
  const invalid = [
    ['magic', (bytes) => { bytes[bytes.length - 80] ^= 1; return bytes; }],
    ['MZ', (bytes) => { bytes[0] = 0; return bytes; }],
    ['zero-offset', (bytes) => { bytes.writeBigUInt64LE(0n, bytes.length - 48); return bytes; }],
    ['wrong-size', (bytes) => { bytes.writeBigUInt64LE(BigInt(zip.length - 1), bytes.length - 40); return bytes; }],
    ['u64-overflow', (bytes) => { bytes.writeBigUInt64LE(0xffffffffffffffffn, bytes.length - 48); return bytes; }],
    ['payload-hash', (bytes) => { bytes[512 + 35] ^= 1; return bytes; }],
    ['truncated', (bytes) => bytes.subarray(0, bytes.length - 1)],
    ['appended', (bytes) => Buffer.concat([bytes, Buffer.from([0])])],
  ];
  assert.equal(typeof native.extractInstallerPayload, 'function');
  for (const [name, change] of invalid) {
    const source = path.join(f.dataDir, name + '.exe');
    fs.writeFileSync(source, change(installer(zip)));
    await assert.rejects(() => publishRelease({ db: f.db, cfg: f.cfg, filename: source, version: '2.5.1', storage: f.storage }), undefined, `Publisher rejects ${name}`);
    const target = path.join(f.dataDir, name + '.zip');
    await assert.rejects(() => native.extractInstallerPayload(source, target), undefined, `Native rejects ${name}`);
    assert.equal(fs.existsSync(target), false, 'Rejected payloads leave no partial destination');
    assert.equal(latestRelease(f.db), null); assert.equal(f.calls.length, 0, 'Malformed installers never reach object storage');
  }
});

test('installer readback failure is never activated, and cancelled native extraction cannot continue', async (t) => {
  const f = await fixture(t), zip = applicationZip().bytes;
  f.publishInterface('2.5.1');
  const source = path.join(f.dataDir, 'setup.exe'); fs.writeFileSync(source, installer(zip));
  f.storage.failVerification = true;
  await assert.rejects(() => publishRelease({ db: f.db, cfg: f.cfg, filename: source, version: '2.5.1', storage: f.storage }), /readback/);
  assert.equal(latestRelease(f.db), null);
  assert.deepEqual(f.calls.map((row) => row[0]), ['put', 'verify']);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(() => native.extractInstallerPayload(source, path.join(f.dataDir, 'cancelled.zip'), { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(fs.existsSync(path.join(f.dataDir, 'cancelled.zip')), false);
});

test('a genuinely signed installer still cannot extract ZIP paths outside its staging directory', async (t) => {
  const f = await fixture(t, { serve: true });
  f.publishInterface('2.5.1');
  const zip = applicationZip([['../escaped.txt', Buffer.from('must never be written')]]).bytes;
  const source = path.join(f.dataDir, 'unsafe-setup.exe'); fs.writeFileSync(source, installer(zip));
  await publishRelease({ db: f.db, cfg: f.cfg, filename: source, version: '2.5.1', storage: f.storage });
  const release = native.validateReleaseEnvelope(latestRelease(f.db), f.options);
  const downloaded = path.join(f.dataDir, 'downloaded.exe'), payload = path.join(f.dataDir, 'payload.zip');
  await native.downloadVerifiedRelease(release, downloaded, { fetchImpl: f.nativeFetch });
  await native.extractInstallerPayload(downloaded, payload);
  const stage = path.join(f.dataDir, 'stage');
  await assert.rejects(() => native.extractUpdateZip(payload, stage), /不安全路径/);
  assert.equal(fs.existsSync(stage), false, 'Validate all paths before creating the staging directory');
  assert.equal(fs.existsSync(path.join(f.dataDir, 'escaped.txt')), false);
});
