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
    assert.deepEqual(await client.check(), { active: null, announcements: [], unread: false, checked:true });
    response = () => Response.json(sign(payload));
    assert.equal((await client.check()).unread, true); client.dismiss(); client.close();
    const restored = createClientNotices(options);
    assert.equal((await restored.check()).unread, false);
    response = () => Response.json(sign({ ...payload, revision: 2 }));
    assert.equal((await restored.check()).unread, true);
    response = () => new Response(null, { status: 204 });
    assert.deepEqual(await restored.check(), { active: null, announcements: [], unread: false, checked:true }); restored.close();
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('announcement startup check settles even when the network fails',async()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-notices-'));
  try{const changes=[],client=createClientNotices({apiUrl:'https://api.example',publicKey:pem,dataDir:directory,onState:state=>changes.push(state),fetchImpl:async()=>{throw new Error('offline');}});await assert.rejects(client.check(),/offline/);assert.equal(client.getState().checked,true);assert.equal(changes.at(-1).checked,true);client.close();}finally{fs.rmSync(directory,{recursive:true,force:true});}
});
test('modified announcements and invalid or unbounded content never reach the client UI', () => {
  const modified = sign(payload); modified.payload = { ...payload, body: 'changed' };
  assert.throws(() => validateAnnouncement(modified, pem));
  for (const patch of [{ revision: 0 }, { title: '' }, { body: 'x'.repeat(100001) }, { publishedAt: Date.now() + 3600000 }, { id: '../unsafe' }]) assert.throws(() => validateAnnouncement(sign({ ...payload, ...patch }), pem));
  assert.equal(validateAnnouncement(sign(payload), pem).body, payload.body);
});

test('logging in immediately fetches the account list and a late startup response cannot hide it', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-notices-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let user = null, finishPublic;
  const client = createClientNotices({ apiUrl: 'https://api.example', publicKey: pem, dataDir: directory,
    getAccount: () => ({ user }), fetchImpl: () => new Promise(resolve => { finishPublic = resolve; }),
    cloudRequest: async route => { assert.equal(route, '/v1/client/announcements'); return { announcements: [{ ...payload, read: false }, { ...payload, id: 'notice-2', read: false }] }; } });
  t.after(() => client.close());
  const startup = client.check();
  user = { id: 'alice' };
  const loggedIn = await client.accountChanged();
  assert.equal(loggedIn.announcements.length, 2);
  assert.equal(loggedIn.unread, true);
  finishPublic(new Response(null, { status: 204 })); await startup;
  assert.equal(client.getState().announcements.length, 2);
});

test('switching accounts clears the old list and discards its in-flight results', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-notices-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let user = { id: 'alice' }, finishAlice;
  const client = createClientNotices({ apiUrl: 'https://api.example', publicKey: pem, dataDir: directory, getAccount: () => ({ user }),
    cloudRequest: () => user.id === 'alice' ? new Promise(resolve => { finishAlice = resolve; }) : Promise.resolve({ announcements: [] }) });
  t.after(() => client.close());
  const pending = client.check(); user = { id: 'bob' };
  await client.accountChanged(); finishAlice({ announcements: [payload] }); await pending;
  assert.equal(client.getState().active, null);
  assert.equal(client.getState().unread, false);
});

test('anonymous read state reaches the launcher and survives refresh without reappearing', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-notices-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const client = createClientNotices({ apiUrl: 'https://api.example', publicKey: pem, dataDir: directory, fetchImpl: async () => Response.json(sign(payload)) });
  t.after(() => client.close());
  await client.check(); await client.dismiss();
  assert.equal(client.getState().announcements[0].read, true);
  await client.check(); assert.equal(client.getState().announcements[0].read, true);
});

test('a poll started before acknowledgement cannot mark an announcement unread again', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-notices-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let reads = 0, finishPoll, acknowledged = false;
  const client = createClientNotices({ apiUrl: 'https://api.example', publicKey: pem, dataDir: directory, getAccount: () => ({ user: { id: 'alice' } }),
    cloudRequest: async (route, body, method) => {
      if (method === 'POST') { acknowledged = true; return { ok: true }; }
      reads++;
      if (reads === 2) return new Promise(resolve => { finishPoll = resolve; });
      return { announcements: acknowledged ? [] : [{ ...payload, read: false }] };
    } });
  t.after(() => client.close());
  await client.check(); const poll = client.check(); await client.dismiss(payload.id);
  finishPoll({ announcements: [{ ...payload, read: false }] }); await poll;
  assert.equal(client.getState().unread, false); assert.deepEqual(client.getState().announcements, []);
});
