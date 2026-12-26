import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { listenService } from '../graceful-server.mjs';
import { createPersistentRendezvous } from '../replay-network.mjs';
import { openDb } from '../db.mjs';
import { createMailer } from '../mail.mjs';

test('graceful shutdown completes an active streamed response before closing its service', async () => {
  let finish, closed = 0;
  const running = listenService({ app: (_req, res) => { res.writeHead(200); res.write('first\n'); finish = () => res.end('last\n'); }, close: () => { closed++; } }, { port: 0 });
  await once(running.server, 'listening');
  const response = await fetch('http://127.0.0.1:' + running.server.address().port);
  assert.equal(response.status, 200); const body = response.text();
  const stopped = running.stop(); assert.equal(running.draining, true); assert.equal(closed, 0);
  assert.equal(running.stop(), stopped, 'shutdown is idempotent');
  finish(); assert.equal(await body, 'first\nlast\n'); await stopped; assert.equal(closed, 1);
});

test('two API instances share pairing codes, plans and failed-code limits across a rolling deployment', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-rolling-pair-'));
  const first = openDb(directory), second = openDb(directory);
  t.after(() => { first.close(); second.close(); assert.equal(path.dirname(directory), os.tmpdir()); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const user = crypto.randomUUID();
  first.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?)').run(user, 'pair-test', 'pair@example.invalid', 'Pair test', 'unused', Date.now(), Date.now(), Date.now());
  const signing = crypto.generateKeyPairSync('ed25519'), key = crypto.randomBytes(32);
  const a = createPersistentRendezvous({ db: first, key, signingKey: signing.publicKey }), b = createPersistentRendezvous({ db: second, key, signingKey: signing.publicKey });
  const identity = role => { const device = crypto.randomUUID(), pair = crypto.generateKeyPairSync('x25519'); const payload = { type: 'fluent-lan-v1', user, device, role, key: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), expires: Date.now() + 3600000 }; return { ticket: { payload, signature: crypto.sign(null, Buffer.from(JSON.stringify(payload)), signing.privateKey).toString('base64') }, instance: crypto.randomUUID(), mode: 'p2p' }; };
  const main = identity('main'), replay = identity('replay');
  const invoke = (server, input) => { const { result, failure } = server(user, '203.0.113.1', input); if (failure) throw failure; return result; };
  const initial = invoke(a, { ...main, action: 'status' }); assert.match(initial.code, /^\d{6}$/);
  assert.equal(invoke(b, { ...main, action: 'status' }).code, initial.code);
  assert.equal(invoke(b, { ...replay, action: 'status' }).devices[0].id, main.ticket.payload.device);
  const joined = invoke(a, { ...replay, action: 'join', code: initial.code, device: main.ticket.payload.device }); assert.ok(joined.plan);
  assert.equal(invoke(b, { ...main, action: 'status' }).plan.id, joined.plan.id);
  assert.ok(!first.prepare('SELECT body FROM replay_rooms').get().body.includes(initial.code), 'stored pairing data is encrypted');
  invoke(a, { ...replay, action: 'leave' });
  const incorrect = initial.code === '000000' ? '000001' : '000000';
  for (let index = 0; index < 5; index++) assert.throws(() => invoke(index % 2 ? a : b, { ...replay, action: 'join', code: incorrect, device: main.ticket.payload.device }), error => error.status === 403);
  assert.throws(() => invoke(b, { ...replay, action: 'join', code: initial.code, device: main.ticket.payload.device }), error => error.status === 429);
});

test('service draining waits for an active email delivery before closing its database', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-drain-mail-')), db = openDb(directory);
  let finish, closed = false, sent = false;
  const mailer = createMailer(db, { transport: { sendMail: () => new Promise(resolve => { finish = resolve; }) } });
  mailer.enqueue('fixture@example.invalid', 'Fixture mail', 'Fixture body'); const delivery = mailer.drain();
  const running = listenService({ app: (_req, res) => res.end('queued'), settle: () => mailer.whenIdle(), close: () => { sent = !!db.prepare('SELECT sent_at FROM mail_queue').get().sent_at; mailer.close(); db.close(); closed = true; } }, { port: 0 });
  try {
    await once(running.server, 'listening'); await (await fetch('http://127.0.0.1:' + running.server.address().port)).text();
    const stopped = running.stop(); await new Promise(resolve => setImmediate(resolve)); assert.equal(closed, false);
    finish({ messageId: 'fixture' }); await delivery; await stopped; assert.equal(sent, true); assert.equal(closed, true);
  } finally { finish?.({}); await delivery; await running.stop(); assert.equal(path.dirname(directory), os.tmpdir()); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});
