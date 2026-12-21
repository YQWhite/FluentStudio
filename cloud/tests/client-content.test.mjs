import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '../config.mjs';
import { openDb } from '../db.mjs';
import { createApi } from '../api.mjs';
import { createAdmin } from '../admin.mjs';
import { createSession } from '../auth.mjs';
import { sha256, keyedHash } from '../crypto.mjs';
import { publishUi } from '../ui-bundle.mjs';
import { initClientContent, publishRelease, latestRelease, setActiveRelease, setReleaseEnabled, releaseList, updateReleaseNotes, announcementStatus, updateAnnouncement, activeAnnouncement, createAnnouncement, announcementList, pendingClientAnnouncements, sanitizeAnnouncementHtml, sanitizeAnnouncementCss, renderAnnouncementBody } from '../client-content.mjs';

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-client-content-'));
  const cfg = config({ dataDir, cookieSecure: false, adminOrigin: 'http://admin.example.test' });
  const db = openDb(dataDir); initClientContent(db);
  t.after(() => { db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { dataDir, cfg, db };
}
function makeZip(filename, content = 'protected release fixture') {
  const name = Buffer.from('Fluent Studio.exe'), bytes = Buffer.from(content); let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  crc = (crc ^ 0xffffffff) >>> 0;
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(bytes.length, 18); local.writeUInt32LE(bytes.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16); central.writeUInt32LE(bytes.length, 20); central.writeUInt32LE(bytes.length, 24); central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(local.length + name.length + bytes.length, 16);
  const zip = Buffer.concat([local, name, bytes, central, name, end]); fs.writeFileSync(filename, zip); return zip;
}
function makeInstaller(filename, content = 'protected installer fixture') {
  const zip = makeZip(filename, content), stub = Buffer.alloc(128), footer = Buffer.alloc(80);
  stub.write('MZ', 'ascii'); footer.write('FLUENT_STUDIO_SETUP_V1', 'ascii');
  footer.writeBigUInt64LE(BigInt(stub.length), 32); footer.writeBigUInt64LE(BigInt(zip.length), 40);
  crypto.createHash('sha256').update(zip).digest().copy(footer, 48);
  const installer = Buffer.concat([stub, zip, footer]); fs.writeFileSync(filename, installer); return installer;
}
function publishFixtureUi(cfg, version) {
  const filename = path.join(cfg.dataDir, `${version}-ui.gz`);
  fs.writeFileSync(filename, zlib.gzipSync(Buffer.from(JSON.stringify({ version, files: [{ path: 'index.html', data: Buffer.from('protected HUD').toString('base64') }] }))));
  return publishUi(cfg, filename);
}
function fakeStorage() {
  const objects = new Map(), calls = [];
  return {
    configured: true, objects, calls, failUpload: false, failVerification: false,
    async putFile(input) { calls.push(['put', input.key, input.contentType]); if (this.failUpload) throw new Error('fake upload failure'); objects.set(input.key, fs.readFileSync(input.filename)); },
    async verify(key, expected) { calls.push(['verify', key]); if (this.failVerification) throw new Error('fake readback failure'); const bytes = objects.get(key); assert.equal(bytes.length, expected.size); assert.equal(sha256(bytes), expected.sha256); },
    async open(key, { range } = {}) { calls.push(['open', key, range]); const original = objects.get(key); if (!original) throw new Error('not found'); let bytes = original; if (range) { const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range); bytes = original.subarray(Number(start), Number(end) + 1); } return { body: Readable.from([bytes]), size: bytes.length }; },
    async presignedGet(key, options) { calls.push(['presign', key, options]); return 'https://download.example.test/private-setup.exe?expires=300&signature=temporary'; },
  };
}
async function serve(app, t) {
  let server;
  do {
    server = await new Promise((resolve) => { const pending = app.listen(0, '127.0.0.1', () => resolve(pending)); });
    if (server.address().port !== 10080) break;
    await new Promise((resolve) => server.close(resolve));
  } while (true);
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return async (route, body, headers = {}, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const bytes = Buffer.from(await response.arrayBuffer());
    const type = response.headers.get('Content-Type') || '';
    return { response, bytes, data: type.startsWith('application/json') ? JSON.parse(bytes.toString()) : null };
  };
}
function validSignature(cfg, envelope) { return crypto.verify(null, Buffer.from(JSON.stringify(envelope.payload)), fs.readFileSync(cfg.publicPath), Buffer.from(envelope.signature, 'base64')); }

test('public startup endpoints return 204 by default and do not require login', async (t) => {
  const { cfg, db } = fixture(t); const service = createApi({ db, config: cfg }); t.after(() => service.close());
  const call = await serve(service.app, t);
  assert.equal((await call('/v1/client/releases/latest?platform=win32&arch=x64&channel=lts')).response.status, 204);
  assert.equal((await call('/v1/client/announcement')).response.status, 204);
  assert.equal((await call('/v1/client/releases/download-link')).response.status, 204);
  assert.equal((await call('/v1/client/releases/latest?platform=linux')).response.status, 400);
  assert.equal((await call('/v1/client/releases/latest?channel=lts&channel=beta')).response.status, 400);
  assert.equal(announcementStatus(db).enabled, false);
});
test('release is visible only after upload/readback verification and immutable payload is signed with the pinned UI key', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage();
  const filename = path.join(dataDir, 'protected.zip'), zip = makeZip(filename);
  publishFixtureUi(cfg, '2.5.0');
  const verify = storage.verify;
  storage.verify = async function (...args) { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM app_releases').get().n, 0); await verify.apply(this, args); };
  const published = await publishRelease({ db, cfg, filename, version: '2.5.0', notes: 'LTS release\n第二行说明', storage, now: 1777777777777 });
  assert.equal(validSignature(cfg, published), true);
  const legacyPayload = JSON.stringify({
    version: '2.5.0', channel: 'lts', platform: 'win32', arch: 'x64',
    url: cfg.apiOrigin + '/v1/client/releases/download?version=2.5.0',
    sha256: sha256(zip), size: zip.length, publishedAt: 1777777777777, notes: 'LTS release\n第二行说明', packageFormat: 'zip',
  });
  assert.equal(JSON.stringify(published.payload), legacyPayload);
  assert.equal(published.signature, crypto.sign(null, Buffer.from(legacyPayload), fs.readFileSync(cfg.privatePath)).toString('base64'));
  assert.deepEqual(latestRelease(db), { payload: published.payload, signature: published.signature });
  assert.deepEqual(storage.calls.map(([operation]) => operation), ['put', 'verify']);
  assert.doesNotMatch(JSON.stringify(published), /object_key|accessKey|secretAccess|cn-nb2\.rains3|releases\/lts/);
  await assert.rejects(() => publishRelease({ db, cfg, filename, version: '2.5.0', notes: 'cannot mutate', storage }), /不可覆盖/);
  assert.equal(storage.calls.length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit WHERE action=?').get('release.publish').n, 1);
});

test('release update notes can be revised with a fresh client signature while preserving the package', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage();
  const version = '2.5.0', filename = path.join(dataDir, 'notes-setup.exe');
  makeInstaller(filename); publishFixtureUi(cfg, version);
  const published = await publishRelease({ db, cfg, filename, version, notes: '初版说明', storage });
  const original = db.prepare('SELECT sha256,object_key FROM app_releases WHERE id=?').get(published.id);
  const updated = updateReleaseNotes(db, cfg, published.id, { notes: '修订后的说明', expectedNotes: '初版说明' }, 'admin', 1777777777778);
  assert.equal(updated.notes, '修订后的说明');
  assert.equal(latestRelease(db).payload.notes, '修订后的说明');
  assert.equal(validSignature(cfg, latestRelease(db)), true);
  assert.deepEqual(db.prepare('SELECT sha256,object_key FROM app_releases WHERE id=?').get(published.id), original);
  assert.throws(() => updateReleaseNotes(db, cfg, published.id, { notes: '过期内容', expectedNotes: '初版说明' }, 'admin'), { status: 409 });
  assert.throws(() => updateReleaseNotes(db, cfg, published.id, { notes: 'x'.repeat(12001), expectedNotes: '修订后的说明' }, 'admin'));
});
test('signed release selects a matching delta only for explicitly pinned clients; the website always gets Setup.exe', async t => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage();
  const filename = path.join(dataDir, 'setup.exe'), deltaFile = path.join(dataDir, 'delta.zip');
  const installer = makeInstaller(filename, 'target payload'.repeat(100)), delta = makeZip(deltaFile, 'delta payload');
  publishFixtureUi(cfg, '2.5.1');
  const published = await publishRelease({ db, cfg, filename, version: '2.5.1', updatePolicy: 'silent',
    deltas: [{ from: '2.5.0', filename: deltaFile }], storage });
  assert.equal(validSignature(cfg, published), true);
  assert.equal(published.payload.updatePolicy, 'silent');
  assert.deepEqual(published.payload.deltas, [{ from: '2.5.0', size: delta.length, sha256: sha256(delta) }]);
  const service = createApi({ db, config: cfg, releaseStorage: storage });
  t.after(() => service.close());
  const call = await serve(service.app, t);
  const base = '/v1/client/releases/download-link';
  const full = await call(base);
  assert.match(full.data.filename, /Setup\.exe$/);
  assert.equal(full.data.sha256, sha256(installer));
  assert.equal((await call(base + '?from=2.5.0')).response.status, 400);
  assert.equal((await call(base + '?version=2.5.1&from=2.4.9')).response.status, 404);
  const matching = await call(base + '?version=2.5.1&from=2.5.0');
  assert.equal(matching.data.from, '2.5.0');
  assert.equal(matching.data.sha256, sha256(delta));
  assert.equal(storage.calls.at(-1)[1], `releases/lts/win32/x64/2.5.1/delta/2.5.0/${sha256(delta)}.zip`);
});

test('Replay and LTS serve independent signed releases and storage objects at the same version', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage();
  const version = '2.5.1', from = '2.5.0';
  const replayFile = path.join(dataDir, 'replay.exe'), ltsFile = path.join(dataDir, 'lts.exe'), deltaFile = path.join(dataDir, 'delta.zip');
  const replayBytes = makeInstaller(replayFile, 'Replay installer bytes');
  const ltsBytes = makeInstaller(ltsFile, 'LTS installer bytes');
  const deltaBytes = makeZip(deltaFile, 'Replay delta');
  publishFixtureUi(cfg, version);
  publishFixtureUi(cfg, version + '-replay');
  const replayOptions = { db, cfg, filename: replayFile, version, channel: 'replay', updatePolicy: 'required',
    deltas: [{ from, filename: deltaFile }], storage };
  const replayKey = `releases/replay/win32/x64/${version}/${sha256(replayBytes)}.exe`;
  const deltaKey = `releases/replay/win32/x64/${version}/delta/${from}/${sha256(deltaBytes)}.zip`;
  const verify = storage.verify;
  storage.verify = async function (key, expected) {
    await verify.call(this, key, expected);
    if (key === deltaKey) throw new Error('fake delta readback failure');
  };
  await assert.rejects(() => publishRelease(replayOptions), /fake delta readback failure/);
  assert.equal(latestRelease(db, { channel: 'replay' }), null);
  assert.deepEqual(releaseList(db, 'replay'), []);
  storage.verify = verify;
  storage.calls.length = 0;

  const replay = await publishRelease(replayOptions);
  assert.deepEqual(storage.calls.map(([operation, key]) => [operation, key]),
    [['put', replayKey], ['verify', replayKey], ['put', deltaKey], ['verify', deltaKey]]);
  assert.equal(latestRelease(db), null, 'Publishing Replay alone leaves LTS empty');
  const lts = await publishRelease({ db, cfg, filename: ltsFile, version, storage });
  assert.notEqual(replay.id, lts.id);
  await assert.rejects(() => publishRelease(replayOptions), { status: 409 });
  assert.equal(replay.payload.channel, 'replay');
  assert.equal(replay.payload.url, cfg.apiOrigin + '/v1/client/releases/download?version=2.5.1&channel=replay');
  assert.equal(replay.payload.updatePolicy, 'required');
  assert.deepEqual(replay.payload.deltas, [{ from, size: deltaBytes.length, sha256: sha256(deltaBytes) }]);

  const service = createApi({ db, config: cfg, releaseStorage: storage });
  t.after(() => service.close());
  const call = await serve(service.app, t);
  const base = '/v1/client/releases', replayQuery = '?channel=replay', pinned = `?version=${version}`;
  const latest = await call(base + '/latest' + replayQuery);
  assert.deepEqual(latest.data, { payload: replay.payload, signature: replay.signature });
  assert.equal(validSignature(cfg, latest.data), true);
  assert.deepEqual((await call(base + '/latest')).data, { payload: lts.payload, signature: lts.signature });
  assert.deepEqual((await call(base + '/latest?channel=lts')).data, { payload: lts.payload, signature: lts.signature });
  const signedUrl = new URL(replay.payload.url);
  assert.deepEqual((await call(signedUrl.pathname + signedUrl.search)).bytes, replayBytes);
  assert.deepEqual((await call(base + '/download' + pinned)).bytes, ltsBytes);
  const range = await call(base + '/download' + pinned + '&channel=replay', undefined, { Range: 'bytes=0-7' });
  assert.equal(range.response.status, 206);
  assert.deepEqual(range.bytes, replayBytes.subarray(0, 8));
  assert.equal(range.response.headers.get('Content-Disposition'), 'attachment; filename="FluentStudio-2.5.1-Replay-win-x64-Setup.exe"');

  const activeLink = await call(base + '/download-link' + replayQuery);
  assert.equal(activeLink.data.sha256, replay.payload.sha256);
  assert.equal(storage.calls.at(-1)[1], replayKey);
  assert.equal((await call(base + '/download-link')).data.sha256, lts.payload.sha256);
  const pinnedLink = await call(base + '/download-link' + pinned + '&channel=replay');
  assert.equal(pinnedLink.data.sha256, replay.payload.sha256);
  assert.equal(pinnedLink.data.size, replay.payload.size);
  assert.equal(storage.calls.at(-1)[1], replayKey);
  const deltaQuery = pinned + `&from=${from}`;
  const delta = await call(base + '/download-link' + deltaQuery + '&channel=replay');
  assert.equal(delta.data.sha256, sha256(deltaBytes));
  assert.equal(delta.data.size, deltaBytes.length);
  assert.equal(storage.calls.at(-1)[1], deltaKey);
  assert.equal((await call(base + '/download-link' + deltaQuery)).response.status, 404);
  assert.equal((await call(base + '/download-link' + replayQuery + `&from=${from}`)).response.status, 400);
  for (const route of ['/latest?channel=Replay', '/download-link?channel=', '/download' + pinned + '&channel=lts&channel=replay']) {
    assert.equal((await call(base + route)).response.status, 400, route);
  }
});

test('publish-release CLI selects Replay even when the same LTS version already exists', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage();
  const version = '2.5.1', filename = path.join(dataDir, 'setup.exe');
  makeInstaller(filename); publishFixtureUi(cfg, version);
  await publishRelease({ db, cfg, filename, version, storage });

  const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
  const env = { ...process.env, FLUENT_DATA_DIR: dataDir, FLUENT_S3_ACCESS_KEY_ID: '', FLUENT_S3_SECRET_ACCESS_KEY: '' };
  for (const [args, expected] of [
    [[], /版本已经发布/],
    [['--channel', 'replay'], /服务器尚未配置发布包存储/],
    [['--channel', 'unknown'], /仅支持 LTS 和 Replay/],
    [['--channel'], /Usage: --channel <lts\|replay>/],
  ]) {
    const result = spawnSync(process.execPath, [cli, 'publish-release', filename, '--version', version, ...args],
      { env, encoding: 'utf8', timeout: 10000 });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
  }
});

test('failed upload or S3 hash readback never publishes or changes the active LTS pointer', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage(), filename = path.join(dataDir, 'release.zip'); makeZip(filename);
  for (const version of ['2.5.0', '2.5.1', '2.5.2']) publishFixtureUi(cfg, version);
  const first = await publishRelease({ db, cfg, filename, version: '2.5.0', storage });
  storage.failUpload = true; await assert.rejects(() => publishRelease({ db, cfg, filename, version: '2.5.1', storage }));
  storage.failUpload = false; storage.failVerification = true; await assert.rejects(() => publishRelease({ db, cfg, filename, version: '2.5.2', storage }));
  assert.equal(releaseList(db).length, 1); assert.equal(latestRelease(db).payload.version, first.payload.version);
  for (const version of ['../secret', '2.5.0-beta', '02.5.0']) await assert.rejects(() => publishRelease({ db, cfg, filename, version, storage }), /版本/);
});

test('native installer publishes signed whole-EXE hash after validating streamed inner ZIP and serves EXE headers/ranges', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage(), filename = path.join(dataDir, 'FluentStudio-Setup.exe');
  const installer = makeInstaller(filename, 'multi-chunk protected installer '.repeat(6000));
  publishFixtureUi(cfg, '2.5.1');
  const published = await publishRelease({ db, cfg, filename, version: '2.5.1', storage, now: 1794698329053 });
  assert.equal(published.payload.packageFormat, 'installer'); assert.equal(validSignature(cfg, published), true);
  assert.equal(published.payload.sha256, sha256(installer)); assert.equal(published.payload.size, installer.length);
  assert.equal(published.payload.publishedAt, 1794698329053);
  const objectKey = db.prepare('SELECT object_key FROM app_releases WHERE id=?').get(published.id).object_key;
  assert.equal(objectKey, `releases/lts/win32/x64/2.5.1/${sha256(installer)}.exe`);
  assert.equal(storage.calls[0][2], 'application/vnd.microsoft.portable-executable');
  const service = createApi({ db, config: cfg, releaseStorage: storage }); t.after(() => service.close()); const call = await serve(service.app, t);
  const full = await call('/v1/client/releases/download?version=2.5.1'); assert.equal(full.response.status, 200); assert.deepEqual(full.bytes, installer);
  assert.equal(full.response.headers.get('Content-Type'), 'application/vnd.microsoft.portable-executable');
  assert.equal(full.response.headers.get('Content-Length'), String(installer.length));
  assert.match(full.response.headers.get('Content-Disposition'), /FluentStudio-2\.5\.1-LTS-win-x64-Setup\.exe/);
  const opensBeforeHead = storage.calls.filter(([operation]) => operation === 'open').length;
  const head = await call('/v1/client/releases/download?version=2.5.1', undefined, {}, 'HEAD');
  assert.equal(head.response.status, 200); assert.equal(head.bytes.length, 0); assert.equal(head.response.headers.get('Content-Type'), full.response.headers.get('Content-Type'));
  assert.equal(head.response.headers.get('Content-Length'), String(installer.length));
  assert.equal(storage.calls.filter(([operation]) => operation === 'open').length, opensBeforeHead, 'HEAD does not fetch the private S3 object');
  const range = await call('/v1/client/releases/download?version=2.5.1', undefined, { Range: 'bytes=64-143' });
  assert.equal(range.response.status, 206); assert.deepEqual(range.bytes, installer.subarray(64, 144));
  assert.equal(range.response.headers.get('Content-Type'), full.response.headers.get('Content-Type'));
  assert.equal(latestRelease(db).payload.packageFormat, 'installer');
  const link = await call('/v1/client/releases/download-link');
  assert.equal(link.response.status, 200); assert.equal(link.data.version, '2.5.1');
  assert.equal(link.data.sha256, sha256(installer)); assert.equal(link.data.size, installer.length);
  assert.equal(link.data.filename, 'FluentStudio-2.5.1-LTS-win-x64-Setup.exe');
  assert.ok(link.data.expiresAt > Date.now() && link.data.expiresAt <= Date.now() + 300000);
  assert.equal(link.data.url, 'https://download.example.test/private-setup.exe?expires=300&signature=temporary');
  assert.doesNotMatch(JSON.stringify(link.data), /secretAccessKey|token_cipher|object_key/);
  const presignCall = storage.calls.find(([operation]) => operation === 'presign');
  assert.equal(presignCall[1], objectKey); assert.equal(presignCall[2].expiresIn, 300);
  assert.equal(latestRelease(db).payload.url, cfg.apiOrigin+'/v1/client/releases/download?version=2.5.1', 'Native signed URL stays the stable API proxy');
});

test('malformed installer footer, bounds, magic and inner hash are rejected before upload or release registration', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage(), filename = path.join(dataDir, 'bad-setup.exe');
  const original = makeInstaller(filename); publishFixtureUi(cfg, '2.5.1');
  const cases = [
    ['missing footer', (bytes) => bytes.subarray(0, bytes.length - 80)],
    ['magic zero padding', (bytes) => { bytes[bytes.length - 80 + 31] = 1; return bytes; }],
    ['zero offset', (bytes) => { bytes.writeBigUInt64LE(0n, bytes.length - 48); return bytes; }],
    ['out of bounds offset', (bytes) => { bytes.writeBigUInt64LE(2n ** 63n, bytes.length - 48); return bytes; }],
    ['payload too large', (bytes) => { bytes.writeBigUInt64LE(1024n ** 3n + 1n, bytes.length - 40); return bytes; }],
    ['payload size mismatch', (bytes) => { bytes.writeBigUInt64LE(22n, bytes.length - 40); return bytes; }],
    ['payload not ZIP', (bytes) => { bytes[128] = 0; return bytes; }],
    ['payload checksum mismatch', (bytes) => { bytes[150] ^= 1; return bytes; }],
    ['footer checksum mismatch', (bytes) => { bytes[bytes.length - 1] ^= 1; return bytes; }],
    ['unrecognized executable', (bytes) => { bytes[0] = 0; return bytes; }],
    ['trailing executable bytes', (bytes) => Buffer.concat([bytes, Buffer.from('unexpected')])],
  ];
  for (const [label, mutate] of cases) {
    fs.writeFileSync(filename, mutate(Buffer.from(original)));
    await assert.rejects(() => publishRelease({ db, cfg, filename, version: '2.5.1', storage }), undefined, label);
    assert.equal(storage.calls.length, 0, label + ' must fail before S3 access');
    assert.equal(latestRelease(db), null, label + ' must not become active');
  }
  assert.equal(releaseList(db).length, 0);
});

test('version-pinned S3 links match the signed release after the LTS channel advances and never fall back to a newer or withdrawn package', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage();
  const installerFile = path.join(dataDir, 'setup.exe'), zipFile = path.join(dataDir, 'legacy.zip');
  makeInstaller(installerFile); makeZip(zipFile);
  for (const version of ['2.5.0', '2.5.1', '2.5.2']) publishFixtureUi(cfg, version);
  const legacy = await publishRelease({ db, cfg, filename: zipFile, version: '2.5.0', storage });
  const pinned = await publishRelease({ db, cfg, filename: installerFile, version: '2.5.1', storage });
  makeInstaller(installerFile, 'newer installer bytes');
  const newest = await publishRelease({ db, cfg, filename: installerFile, version: '2.5.2', storage });
  const objects = new Map(db.prepare('SELECT version,object_key FROM app_releases').all().map(row => [row.version,row.object_key]));
  const service = createApi({ db, config: cfg, releaseStorage: storage }); t.after(() => service.close()); const call = await serve(service.app, t);
  const website = await call('/v1/client/releases/download-link');
  assert.equal(website.data.version, newest.payload.version);
  const link = await call('/v1/client/releases/download-link?version=2.5.1&platform=win32&arch=x64&channel=lts');
  assert.equal(link.response.status, 200); assert.equal(link.response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(Object.keys(link.data), ['version', 'url', 'expiresAt', 'size', 'sha256', 'filename']);
  for (const key of ['version', 'size', 'sha256']) assert.equal(link.data[key], pinned.payload[key]);
  assert.equal(storage.calls.at(-1)[1], objects.get('2.5.1'));
  assert.equal(storage.calls.at(-1)[2].expiresIn, 300);
  assert.equal(storage.calls.at(-1)[2].contentType, 'application/vnd.microsoft.portable-executable');
  assert.equal(link.data.filename, 'FluentStudio-2.5.1-LTS-win-x64-Setup.exe');
  assert.ok(link.data.expiresAt <= Date.now()+300000 && link.data.expiresAt > Date.now()+295000);
  assert.equal(validSignature(cfg, pinned), true);
  const zipLink = await call('/v1/client/releases/download-link?version=2.5.0');
  assert.equal(zipLink.response.status, 200); assert.equal(zipLink.data.sha256, legacy.payload.sha256);
  assert.equal(zipLink.data.filename, 'FluentStudio-2.5.0-LTS-win-x64.zip');
  assert.equal(storage.calls.at(-1)[1], objects.get('2.5.0')); assert.equal(storage.calls.at(-1)[2].contentType, 'application/zip');
  const count = storage.calls.filter(([operation]) => operation === 'presign').length;
  for (const query of ['version=', 'version=../secret', 'version=2.5.1&version=2.5.2', 'version=2.5.1-beta', 'version=02.5.1', 'version=2.5.1&platform=linux']) {
    assert.equal((await call('/v1/client/releases/download-link?'+query)).response.status, 400, query);
  }
  assert.equal((await call('/v1/client/releases/download-link?version=9.9.9')).response.status, 404);
  setReleaseEnabled(db, pinned.id, false, 'test');
  assert.equal((await call('/v1/client/releases/download-link?version=2.5.1')).response.status, 404);
  assert.equal(storage.calls.filter(([operation]) => operation === 'presign').length, count, 'Rejected versions never reach S3 signing');
  assert.equal(latestRelease(db).payload.version, newest.payload.version);
  assert.equal(db.prepare('SELECT signature FROM app_releases WHERE id=?').get(pinned.id).signature, pinned.signature);
  const full = await call('/v1/client/releases/download?version=2.5.2');
  assert.equal(full.response.status, 200); assert.equal(full.response.headers.get('Location'), null); assert.equal(sha256(full.bytes), newest.payload.sha256);
  const partial = await call('/v1/client/releases/download?version=2.5.2', undefined, { Range:'bytes=0-1' });
  assert.equal(partial.response.status, 206); assert.equal(partial.response.headers.get('Location'), null); assert.equal(partial.bytes.toString('ascii'), 'MZ');
});
test('LTS cloud UI publication is immutable, same-input retry is idempotent and release cannot precede UI', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage(), filename = path.join(dataDir, 'release.zip'); makeZip(filename);
  await assert.rejects(() => publishRelease({ db, cfg, filename, version: '2.5.0', storage }), /先发布/);
  assert.equal(storage.calls.length, 0);
  const first = publishFixtureUi(cfg, '2.5.0');
  const again = publishFixtureUi(cfg, '2.5.0'); assert.equal(again.unchanged, true); assert.equal(again.sha256, first.sha256);
  const changed = path.join(dataDir, 'changed.gz');
  fs.writeFileSync(changed, zlib.gzipSync(Buffer.from(JSON.stringify({ version: '2.5.0', files: [{ path: 'index.html', data: Buffer.from('different HUD').toString('base64') }] }))));
  assert.throws(() => publishUi(cfg, changed), /不可覆盖/);
  const published = await publishRelease({ db, cfg, filename, version: '2.5.0', storage }); assert.equal(published.active, true);
});
test('private S3 objects stream through API with hash/size, ranges, safe headers, activation and withdrawal', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage(), filename = path.join(dataDir, 'release.zip'), zip = makeZip(filename);
  publishFixtureUi(cfg, '2.5.0'); publishFixtureUi(cfg, '2.5.1');
  const first = await publishRelease({ db, cfg, filename, version: '2.5.0', storage });
  const second = await publishRelease({ db, cfg, filename, version: '2.5.1', activate: false, storage });
  assert.equal(latestRelease(db).payload.version, '2.5.0');
  setActiveRelease(db, second.id, 'admin'); assert.equal(latestRelease(db).payload.version, '2.5.1');
  setActiveRelease(db, first.id, 'admin'); assert.equal(latestRelease(db).payload.version, '2.5.0');
  const service = createApi({ db, config: cfg, releaseStorage: storage }); t.after(() => service.close()); const call = await serve(service.app, t);
  const latest = await call('/v1/client/releases/latest'); assert.equal(latest.response.status, 200); assert.equal(validSignature(cfg, latest.data), true);
  const full = await call('/v1/client/releases/download?version=2.5.0'); assert.equal(full.response.status, 200); assert.deepEqual(full.bytes, zip);
  assert.equal((await call('/v1/client/releases/download-link')).response.status, 204, 'Public website download never exposes a legacy ZIP');
  assert.equal(full.response.headers.get('Content-Length'), String(zip.length)); assert.equal(full.response.headers.get('Content-Type'), 'application/zip');
  assert.match(full.response.headers.get('Content-Disposition'), /FluentStudio-2\.5\.0-LTS-win-x64\.zip/);
  const range = await call('/v1/client/releases/download?version=2.5.0', undefined, { Range: 'bytes=5-12' }); assert.equal(range.response.status, 206); assert.deepEqual(range.bytes, zip.subarray(5, 13));
  assert.equal(range.response.headers.get('Content-Range'), `bytes 5-12/${zip.length}`);
  assert.equal((await call('/v1/client/releases/download?version=2.5.0', undefined, { Range: 'bytes=999999-' })).response.status, 416);
  assert.equal((await call('/v1/client/releases/download?version=..%2Fmaster.key')).response.status, 400);
  setReleaseEnabled(db, first.id, false, 'admin'); assert.equal((await call('/v1/client/releases/latest')).response.status, 204); assert.equal((await call('/v1/client/releases/download?version=2.5.0')).response.status, 404);
  setReleaseEnabled(db, first.id, true, 'admin'); assert.equal(latestRelease(db), null, 'Re-enabling alone does not silently select a release');
  assert.equal(storage.objects.size, 2, 'Withdrawal preserves private release archives for audit/explicit reactivation');
});
test('legacy announcement is sanitized, signed, scheduled, revision-checked and withdrawable', (t) => {
  const { cfg, db } = fixture(t); assert.equal(activeAnnouncement(db, cfg), null);
  const hidden = updateAnnouncement(db, { title: '公告 <标题>', body: '正文\n<script>alert(1)</script><b onclick="run()">安全</b>', css: '.notice { color: red; position: fixed; }' }, 'admin', 1000);
  assert.equal(hidden.enabled, false); assert.equal(hidden.revision, 1); assert.equal(activeAnnouncement(db, cfg, 1000), null);
  const enabled = updateAnnouncement(db, { enabled: true, startsAt: 2000, endsAt: 3000, expectedRevision: 1 }, 'admin', 1100);
  assert.equal(enabled.revision, 2); assert.equal(activeAnnouncement(db, cfg, 1999), null);
  const active = activeAnnouncement(db, cfg, 2000); assert.equal(validSignature(cfg, active), true);
  assert.deepEqual(Object.keys(active.payload), ['id', 'revision', 'title', 'body', 'css', 'html', 'publishedAt']);
  assert.equal(active.payload.body, '正文\n<b>安全</b>'); assert.equal(active.payload.html, true);
  assert.equal(active.payload.css, '#client-announcement-content .notice{color:red}');
  assert.equal(activeAnnouncement(db, cfg, 3000), null);
  assert.throws(() => updateAnnouncement(db, { title: 'Stale', expectedRevision: 1 }, 'admin'), /刷新/);
  for (const input of [{ title: 'x'.repeat(121) }, { body: 'x'.repeat(20001) }, { enabled: 'yes' }, { startsAt: NaN }, { startsAt: 5, endsAt: 4 }, { unsupported: true }, { css: '@import url(https://evil.test/a.css)' }]) assert.throws(() => updateAnnouncement(db, input, 'admin'));
  updateAnnouncement(db, { enabled: false }, 'admin', 2100); assert.equal(activeAnnouncement(db, cfg, 2100), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit WHERE action=?').get('announcement.create').n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit WHERE action=?').get('announcement.update').n, 2);
});
test('personal, tier and all-user announcements filter recipients and grant each account once', async (t) => {
  const { cfg, db } = fixture(t), now = Date.now();
  const addUser = (id, tier) => {
    db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,tier,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, id, `${id}@example.test`, id, 'unused', tier, now, now, now);
    return { id, token: createSession(db, id) };
  };
  const alice = addUser('alice', 'personal'), bob = addUser('bob', 'personal'), pro = addUser('pro', 'professional');
  const all = createAnnouncement(db, { title: '全体公告', body: '<p>公开内容</p>', enabled: true, audience: 'all', startsAt: now - 1000, endsAt: now + 60000 }, 'admin', now);
  const personal = createAnnouncement(db, { title: 'Alice 公告', body: '<p>只给 Alice</p>', enabled: true, audience: 'user', targetUser: 'alice', startsAt: now - 1000, endsAt: now + 60000, rewardTier: 'professional', rewardDays: 30, claimLabel: '领取专业版' }, 'admin', now);
  const tier = createAnnouncement(db, { title: '专业组公告', body: '<p>专业组可见</p>', enabled: true, audience: 'tiers', targetTiers: ['professional'], startsAt: now - 1000, endsAt: now + 60000 }, 'admin', now);
  assert.equal(announcementList(db).length, 3);
  const service = createApi({ db, config: cfg }); t.after(() => service.close()); const call = await serve(service.app, t);
  assert.equal((await call('/v1/client/announcements')).response.status, 401);
  const aliceHeaders = { Authorization: `Bearer ${alice.token}` }, bobHeaders = { Authorization: `Bearer ${bob.token}` }, proHeaders = { Authorization: `Bearer ${pro.token}` };
  const aliceItems = (await call('/v1/client/announcements', undefined, aliceHeaders)).data.announcements;
  assert.deepEqual(new Set(aliceItems.map(item => item.id)), new Set([all.id, personal.id]));
  assert.equal(aliceItems.find(item => item.id === personal.id).claim.tier, 'professional');
  const bobItems = (await call('/v1/client/announcements', undefined, bobHeaders)).data.announcements;
  assert.deepEqual(bobItems.map(item => item.id), [all.id]);
  const proItems = (await call('/v1/client/announcements', undefined, proHeaders)).data.announcements;
  assert.deepEqual(new Set(proItems.map(item => item.id)), new Set([all.id, tier.id]));
  assert.equal((await call(`/v1/client/announcements/${personal.id}/read`, {}, aliceHeaders)).response.status, 200);
  const firstRead = db.prepare('SELECT read_at FROM client_announcement_receipts WHERE announcement_id=? AND user_id=?').get(personal.id, alice.id).read_at;
  await call(`/v1/client/announcements/${personal.id}/read`, {}, aliceHeaders);
  assert.equal(db.prepare('SELECT read_at FROM client_announcement_receipts WHERE announcement_id=? AND user_id=?').get(personal.id, alice.id).read_at, firstRead);
  assert.equal((await call(`/v1/client/announcements/${personal.id}/claim`, {}, aliceHeaders)).response.status, 200);
  assert.equal(db.prepare('SELECT tier FROM users WHERE id=?').get(alice.id).tier, 'professional');
  assert.equal((await call(`/v1/client/announcements/${personal.id}/claim`, {}, aliceHeaders)).response.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_announcement_receipts WHERE announcement_id=? AND user_id=? AND claimed_at IS NOT NULL').get(personal.id, alice.id).n, 1);
  assert.ok(pendingClientAnnouncements(db, alice.id, now).some(item => item.id === tier.id), 'tier-targeted notices follow the account tier after a claim');
  assert.equal(sanitizeAnnouncementHtml('<p onclick="x()">ok<script>bad()</script><a href="javascript:alert(1)">link</a></p>'), '<p>ok<a>link</a></p>');
  assert.equal(sanitizeAnnouncementCss('body { color: red; position: fixed; }'), '#client-announcement-content body{color:red}');
});
test('plain text and Markdown announcements retain editable source and render without requiring CSS', t => {
  const { cfg, db } = fixture(t), now = Date.now();
  db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?)')
    .run('reader', 'reader', 'reader@example.test', 'reader', 'unused', now, now, now);
  const text = '第一行\n第二行 <literal> & 原文';
  const plain = createAnnouncement(db, { title: '纯文本', body: text, format: 'text', enabled: true }, 'admin', now);
  assert.equal(plain.body, text); assert.equal(plain.css, ''); assert.equal(plain.format, 'text');
  const markdown = '# Markdown 标题\n\n**粗体** 和 *斜体*\n\n- 第一项\n- 第二项\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js\nconst x = "<tag>";\n```\n\n<script>alert(1)</script>';
  const md = createAnnouncement(db, { title: 'Markdown', body: markdown, format: 'markdown', enabled: true }, 'admin', now + 1);
  assert.equal(md.body, markdown);
  const items = pendingClientAnnouncements(db, 'reader', now + 2);
  assert.equal(items.find(item => item.id === plain.id).body, '第一行<br />第二行 &lt;literal&gt; &amp; 原文');
  const rendered = items.find(item => item.id === md.id);
  assert.match(rendered.body, /<h1>Markdown 标题<\/h1>/);
  assert.match(rendered.body, /<strong>粗体<\/strong>/);
  assert.match(rendered.body, /<table>/); assert.match(rendered.body, /<pre><code/);
  assert.doesNotMatch(rendered.body, /<script|alert\(1\)/);
  assert.equal(rendered.css, ''); assert.equal(rendered.html, true);
  assert.equal(announcementList(db).find(item => item.id === md.id).body, markdown);
  assert.equal(activeAnnouncement(db, cfg, now + 2).payload.id, md.id);
  assert.equal(renderAnnouncementBody('旧公告第一行\n第二行'), '旧公告第一行<br />第二行');
  assert.throws(() => createAnnouncement(db, { title: 'Invalid', body: 'x', format: 'unsupported' }, 'admin'), /格式/);
  assert.equal(renderAnnouncementBody('[坏链接](javascript:alert(1))', 'markdown').includes('href='), false);
});

test('legacy startup endpoint selects a new all-user announcement without leaking private audiences or rewards', t => {
  const { cfg, db } = fixture(t), now = Date.now();
  const visible = createAnnouncement(db, { title: '全体', body: '正文', format: 'text', enabled: true }, 'admin', now);
  createAnnouncement(db, { title: '身份组专用', body: 'private', enabled: true, audience: 'tiers', targetTiers: ['professional'] }, 'admin', now + 1);
  createAnnouncement(db, { title: '领取', body: 'reward', enabled: true, rewardTier: 'professional' }, 'admin', now + 2);
  createAnnouncement(db, { title: '尚未开始', body: 'future', enabled: true, startsAt: now + 1000 }, 'admin', now + 3);
  assert.equal(activeAnnouncement(db, cfg, now + 4).payload.id, visible.id);
  updateAnnouncement(db, { id: visible.id, enabled: false }, 'admin', now + 5);
  assert.equal(activeAnnouncement(db, cfg, now + 6), null);
});

test('announcement and release management require administrator session, same origin and CSRF', async (t) => {
  const { cfg, db, dataDir } = fixture(t), storage = fakeStorage();
  const service = createAdmin({ db, config: cfg, releaseStorage: storage }); t.after(() => service.close()); const call = await serve(service.app, t);
  assert.equal((await call('/api/announcement')).response.status, 401); assert.equal((await call('/api/announcements')).response.status, 401); assert.equal((await call('/api/releases')).response.status, 401);
  assert.equal((await call('/api/gifts')).response.status, 401);
  assert.equal((await call('/api/releases?channel=replay')).response.status, 401);
  const token = crypto.randomBytes(32).toString('base64url'), csrf = keyedHash(cfg.key, `admin-csrf:${token}`), adminId = 'test-admin';
  db.prepare('INSERT INTO admins(id,email,password_hash,totp_secret,created_at) VALUES (?,?,?,?,?)').run(adminId, 'admin@example.test', 'not-used', 'encrypted-test-secret', Date.now());
  db.prepare('INSERT INTO admin_sessions(token_hash,admin_id,csrf_hash,created_at,expires_at) VALUES (?,?,?,?,?)').run(sha256(token), adminId, sha256(csrf), Date.now(), Date.now() + 60000);
  const headers = { Cookie: `fluent_admin=${token}`, Origin: cfg.adminOrigin, 'X-CSRF-Token': csrf };
  assert.equal((await call('/api/announcements/preview', { body: '**hello**', format: 'markdown' })).response.status, 403);
  const preview = await call('/api/announcements/preview', { body: '**hello**', format: 'markdown' }, headers);
  assert.equal(preview.response.status, 200); assert.match(preview.data.body, /<strong>hello<\/strong>/); assert.equal(preview.data.css, '');
  assert.equal((await call('/api/announcement', { title: 'Draft', body: 'Plain text', enabled: false }, { ...headers, 'X-CSRF-Token': 'bad' }, 'PATCH')).response.status, 403);
  assert.equal((await call('/api/announcement', { title: 'Draft', body: 'Plain text', enabled: false }, { ...headers, Origin: 'https://evil.test' }, 'PATCH')).response.status, 403);
  const saved = await call('/api/announcement', { title: 'Draft', body: 'Plain text', enabled: false }, headers, 'PATCH'); assert.equal(saved.response.status, 200); assert.equal(saved.data.enabled, false);
  const giftState = await call('/api/gifts', undefined, headers);
  assert.equal(giftState.data.broadcastEnabled, false);
  assert.equal((await call('/api/gifts/broadcast', { enabled: true }, { ...headers, 'X-CSRF-Token': 'bad' }, 'PATCH')).response.status, 403);
  assert.equal((await call('/api/gifts/broadcast', { enabled: true }, headers, 'PATCH')).data.broadcastEnabled, true);
  db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('gift-user', 'gift-player', 'gift@example.test', '礼物测试账号', 'hash', 1000, 1000, 1000);
  const grant = await call('/api/gifts/grants', { userIds: ['gift-user'] }, headers);
  assert.equal(grant.response.status, 200);
  assert.equal(grant.data.grants.length, 1);
  assert.equal((await call('/api/gifts', undefined, headers)).data.grants[0].userId, 'gift-user');
  const version = '2.5.1', filename = path.join(dataDir, 'setup.exe');
  makeInstaller(filename); publishFixtureUi(cfg, version);
  const lts = await publishRelease({ db, cfg, filename, version, storage });
  const replay = await publishRelease({ db, cfg, filename, version, channel: 'replay', updatePolicy: 'silent', activate: false, storage });
  const releases = await call('/api/releases', undefined, headers);
  assert.equal(releases.response.status, 200);
  assert.deepEqual(releases.data, { storageConfigured: true, releases: [{ id: lts.id, ...lts.payload, enabled: true, active: true }] });
  const editedNotes = await call(`/api/releases/${lts.id}/notes`, { notes: '后台修订后的说明', expectedNotes: lts.payload.notes }, headers, 'PATCH');
  assert.equal(editedNotes.response.status, 200);
  assert.equal(latestRelease(db).payload.notes, '后台修订后的说明');
  assert.equal(validSignature(cfg, latestRelease(db)), true);
  const replayList = await call('/api/releases?channel=replay', undefined, headers);
  assert.deepEqual(replayList.data, { storageConfigured: true, releases: [{ id: replay.id, ...replay.payload, enabled: true, active: false }] });
  assert.equal(replayList.data.releases[0].updatePolicy, 'silent');
  assert.equal((await call('/api/releases?channel=lts&channel=replay', undefined, headers)).response.status, 400);
  assert.equal((await call(`/api/releases/${replay.id}/activate`, {}, headers)).response.status, 200);
  assert.equal(latestRelease(db, { channel: 'replay' }).signature, replay.signature);
  assert.equal((await call(`/api/releases/${replay.id}`, { enabled: false }, headers, 'PATCH')).response.status, 200);
  assert.equal(latestRelease(db, { channel: 'replay' }), null);
  assert.equal(latestRelease(db).payload.notes, '后台修订后的说明');
  assert.equal(validSignature(cfg, latestRelease(db)), true);
  assert.equal((await call('/api/releases/unknown/activate', {}, headers)).response.status, 404);
});
