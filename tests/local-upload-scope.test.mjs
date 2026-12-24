import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { captureLocalWriteLease, createLocalWriteGuard } from '../server/local-write-guard.mjs';
import { storeFileUpload, inspectImageFile } from '../server/file-upload.mjs';

const image = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(128, 42)]);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-upload-owner-'));
  const uploads = path.join(directory, 'uploads'); fs.mkdirSync(uploads);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let scope = { token: 'copy-a-1', userId: 'owner-a', workspaceId: null, generation: 1 };
  return { directory, uploads, read: () => scope,
    switch: value => { scope = { ...scope, ...value }; },
    lease: () => captureLocalWriteLease(() => scope) };
}

test('an upload begun by A stages outside snapshots and cannot write or clean B after switching while streaming', async t => {
  const h = fixture(t), started = deferred(), resume = deferred();
  const stream = Readable.from((async function* () { yield image.subarray(0, 20); started.resolve(); await resume.promise; yield image.subarray(20); })());
  const result = storeFileUpload(stream, h.uploads, inspectImageFile, { lease: h.lease() });
  const rejected = assert.rejects(result, error => error.status === 409 && error.code === 'WORK_COPY_CONFLICT');
  await started.promise;
  assert.deepEqual(fs.readdirSync(h.uploads), [], 'Unfinished A bytes are outside the account snapshot/upload tree.');
  const before = path.join(h.directory, 'owner-a-snapshot');
  await fsp.rename(h.uploads, before); await fsp.mkdir(h.uploads);
  const bFile = path.join(h.uploads, 'owner-b.png'); fs.writeFileSync(bFile, 'B data');
  h.switch({ token: 'copy-b-2', userId: 'owner-b', generation: 2 });
  resume.resolve(); await rejected;
  assert.deepEqual(fs.readdirSync(h.uploads), ['owner-b.png']); assert.equal(fs.readFileSync(bFile, 'utf8'), 'B data');
  assert.deepEqual(fs.readdirSync(before), []);
  assert.deepEqual(fs.readdirSync(path.join(h.directory, '.pending-uploads')), []);
});

test('scope and physical directory replacement during asynchronous inspection both reject before commit', async t => {
  for (const mode of ['scope', 'directory', 'aba']) await t.test(mode, async t => {
    const h = fixture(t), inspecting = deferred(), resume = deferred();
    const result = storeFileUpload(Readable.from([image]), h.uploads, async source => {
      inspecting.resolve(); await resume.promise; return inspectImageFile(source);
    }, mode === 'directory' ? {} : { lease: h.lease() });
    const rejected = assert.rejects(result, error => error.status === 409);
    await inspecting.promise;
    if (mode === 'directory') { await fsp.rename(h.uploads, h.uploads + '-old'); await fsp.mkdir(h.uploads); }
    else if (mode === 'aba') h.switch({ token: 'copy-a-3', generation: 3 });
    else h.switch({ token: 'copy-workspace-2', workspaceId: 'team', generation: 2 });
    fs.writeFileSync(path.join(h.uploads, 'current-owner.png'), 'current');
    resume.resolve(); await rejected;
    assert.deepEqual(fs.readdirSync(h.uploads), ['current-owner.png']);
    assert.deepEqual(fs.readdirSync(path.join(h.directory, '.pending-uploads')), []);
  });
});

test('successful streamed uploads remain content addressed, deduplicated, unlimited by the JSON body size, and confined', async t => {
  const h = fixture(t), large = Buffer.concat([image, Buffer.alloc(3 * 1024 * 1024)]);
  const upload = () => storeFileUpload(Readable.from([large]), h.uploads, inspectImageFile, { lease: h.lease() });
  const first = await upload(), second = await upload();
  assert.deepEqual(first, second); assert.equal(first.size, large.length); assert.equal(fs.readdirSync(h.uploads).length, 1);
  assert.deepEqual(fs.readFileSync(path.join(h.uploads, path.basename(first.path))), large);
  await assert.rejects(storeFileUpload(Readable.from([image]), h.uploads, async () => ({ extension: '../png', mime: 'image/png' })));
  assert.deepEqual(fs.readdirSync(path.join(h.directory, '.pending-uploads')), []);
});

test('request guards capture before parsing, detect stale parsed settings and reject switching before consuming a body', () => {
  let scope = { token: 'a1', userId: 'a', generation: 1 }, next = 0, status, body;
  const guard = createLocalWriteGuard(() => scope);
  const response = { status(value) { status = value; return this; }, json(value) { body = value; return this; } };
  const req = { method: 'PATCH', path: '/api/settings' };
  guard.capture(req, response, () => { next++; });
  assert.equal(next, 1);
  scope = { token: 'b2', userId: 'b', generation: 2 };
  guard.verify(req, response, () => { next++; });
  assert.equal(next, 1); assert.equal(status, 409); assert.equal(body.code, 'WORK_COPY_CONFLICT');
  scope.switching = true;
  guard.capture({ method: 'POST', path: '/api/client-background' }, response, () => { next++; });
  assert.equal(next, 1); assert.equal(body.code, 'WORK_COPY_SWITCHING');
  assert.throws(() => guard.assertWritable(), error => error.code === 'WORK_COPY_SWITCHING');
  guard.capture({ method: 'POST', path: '/api/account/logout' }, response, () => { next++; });
  assert.equal(next, 2, 'Account actions retain their existing authorization and lifecycle.');
});
