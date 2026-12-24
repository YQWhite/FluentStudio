import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const directory = path.resolve(process.argv[2]);
const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'component-build.json'), 'utf8'));
const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'fluent-delivery-probe-'));
let service, listener;
try {
  const exported = await import(pathToFileURL(path.join(directory, manifest.entry)));
  const factory = exported[{ 'api.mjs': 'createApi', 'admin.mjs': 'createAdmin', 'site.mjs': 'createSite' }[manifest.entry]];
  service = factory({ config: { dataDir: temporary, cookieSecure: false, testOnlyAllowHttp: true }, releaseStorage: { configured: false }, syncStorage: { configured: false }, diagnosticsStorage: { configured: false }, promoStorage: { configured: false } });
  listener = service.app.listen(0, '127.0.0.1'); await new Promise(resolve => listener.once('listening', resolve));
  const base = 'http://127.0.0.1:' + listener.address().port;
  const health = await (await fetch(base + '/healthz')).json(); assert.equal(health.ok, true); assert.equal(health.version, manifest.version);
  let startup = null, settle = null;
  if (manifest.entry === 'api.mjs') {
    assert.ok(health.capabilities.includes('desktop-startup-v1'));
    const { publishUi } = await import(pathToFileURL(path.join(directory, 'ui-bundle.mjs')));
    const bundle = path.join(temporary, 'probe.gz'); fs.writeFileSync(bundle, zlib.gzipSync(JSON.stringify({ version: '9.0.0', files: [{ path: 'index.html', data: Buffer.from('<html></html>').toString('base64') }] })));
    publishUi(service.cfg, bundle);
    const now = Date.now(), token = crypto.randomBytes(32).toString('base64url'), deviceId = crypto.randomUUID();
    service.db.prepare("INSERT INTO users(id,login_id,email,nickname,password_hash,credit_ms,cycle_anchor_ms,created_at,password_changed_at) VALUES('delivery-probe','delivery-probe','probe@example.test','Probe','-',60000,?,?,?)").run(now, now, now);
    service.db.prepare("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,'delivery-probe',?,?)").run(crypto.createHash('sha256').update(token).digest('hex'), now, now + 60000);
    const request = (route, body) => fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
    const response = await request('/v1/desktop/startup', { version: '9.0.0', deviceId }); startup = response.status;
    const grant = (await response.json()).desktopGrant; assert.equal(startup, 200); assert.ok(grant?.id);
    const end = await request('/v1/desktop/settle', { deviceId, grant: { id: grant.id, usedMs: 0 } }); settle = end.status; assert.equal(settle, 200); await end.arrayBuffer();
  }
  if (manifest.entry === 'site.mjs') { const response = await fetch(base + '/'); assert.equal(response.status, 200); assert.match(await response.text(), /<html/i); }
  console.log(JSON.stringify({ ok: true, component: manifest.component, version: health.version, startup, settle }));
} finally {
  if (listener) { listener.closeAllConnections(); await new Promise(resolve => listener.close(resolve)); }
  service?.close();
  assert.equal(path.dirname(temporary), path.resolve(os.tmpdir())); assert.ok(path.basename(temporary).startsWith('fluent-delivery-probe-'));
  await fsp.rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
