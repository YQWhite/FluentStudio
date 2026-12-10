import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { createClientNotices, validateAnnouncement } = createRequire(import.meta.url)('../electron/client-notices.cjs');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const payload = { id: 'notice-1', revision: 1, title: '公告', body: '<script>literal text</script>\n第二行', publishedAt: Date.now() };
const sign = p => ({ payload: p, signature: crypto.sign(null, Buffer.from(JSON.stringify(p)), privateKey).toString('base64') });
test('announcements remain hidden when disabled and show once per signed revision across restarts', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-notices-'));
  let response = () => new Response(null, { status: 204 });
  const options = { apiUrl: 'https://api.example', publicKey: pem, dataDir: directory, fetchImpl: async () => response() };
  try {
    const client = createClientNotices(options);
    assert.equal(client.getState().checked,false);
    assert.deepEqual(await client.check(), { active: null, unread: false, checked:true });
    response = () => Response.json(sign(payload));
    assert.equal((await client.check()).unread, true); client.dismiss(); client.close();
    const restored = createClientNotices(options);
    assert.equal((await restored.check()).unread, false);
    response = () => Response.json(sign({ ...payload, revision: 2 }));
    assert.equal((await restored.check()).unread, true);
    response = () => new Response(null, { status: 204 });
    assert.deepEqual(await restored.check(), { active: null, unread: false, checked:true }); restored.close();
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('announcement startup check settles even when the network fails',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-notices-'));
  try{const changes=[],client=createClientNotices({apiUrl:'https://api.example',publicKey:pem,dataDir:directory,onState:state=>changes.push(state),fetchImpl:async()=>{throw new Error('offline');}});await assert.rejects(client.check(),/offline/);assert.equal(client.getState().checked,true);assert.equal(changes.at(-1).checked,true);client.close();}finally{fs.rmSync(directory,{recursive:true,force:true});}
});
test('modified announcements and invalid or unbounded content never reach the client UI', () => {
  const modified = sign(payload); modified.payload = { ...payload, body: 'changed' };
  assert.throws(() => validateAnnouncement(modified, pem));
  for (const patch of [{ revision: 0 }, { title: '' }, { body: 'x'.repeat(20001) }, { publishedAt: Date.now() + 3600000 }, { id: '../unsafe' }]) assert.throws(() => validateAnnouncement(sign({ ...payload, ...patch }), pem));
  assert.equal(validateAnnouncement(sign(payload), pem).body, payload.body);
});
