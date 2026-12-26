import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../../config.mjs';
import { openDb } from '../../db.mjs';
import { createApi } from '../../api.mjs';
import { createAdmin } from '../../admin.mjs';
import { createSession } from '../../auth.mjs';
import { hashPassword, keyedHash, sha256 } from '../../crypto.mjs';
import { listenForFetch } from './listen.mjs';
export async function freeFixture(t, { admin = false } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-free-cloud-'));
  const cfg = config({ dataDir: directory, cookieSecure: false, adminOrigin: 'http://127.0.0.1' }), db = openDb(directory), inbox = [];
  const options = { db, config: cfg, releaseStorage: { configured: false }, syncStorage: { configured: false }, diagnosticsStorage: { configured: false }, mail: { transport: { sendMail: async mail => inbox.push(mail) } } };
  const service = admin ? createAdmin(options) : createApi(options);
  const server = await listenForFetch(service.app);
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); service.close(); db.close(); if (path.dirname(directory) !== os.tmpdir()) throw Error('Invalid test directory'); fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(route, body, headers = {}, method = body === undefined ? 'GET' : 'POST') { const response = await fetch(origin + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const data = await response.json(); return { status: response.status, data }; }
  async function user(tier = 'personal') { const id = crypto.randomUUID(), now = Date.now(), password = 'fixture-password-long-enough'; db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,tier,tier_expires_at,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, 'u-' + id, id + '@example.invalid', 'Fixture user', await hashPassword(password), tier, now - 86400000, now, now, now); const token = createSession(db, id); return { id, token, password, headers: { Authorization: 'Bearer ' + token } }; }
  function administrator() { const id = crypto.randomUUID(), now = Date.now(), token = crypto.randomBytes(32).toString('base64url'), csrf = keyedHash(cfg.key, 'admin-csrf:' + token); db.prepare('INSERT INTO admins(id,email,password_hash,totp_secret,created_at) VALUES(?,?,?,?,?)').run(id, id + '@example.invalid', 'unused', 'unused', now); db.prepare('INSERT INTO admin_sessions(token_hash,admin_id,csrf_hash,created_at,expires_at) VALUES(?,?,?,?,?)').run(sha256(token), id, sha256(csrf), now, now + 60000); return { Cookie: 'fluent_admin=' + token, Origin: cfg.adminOrigin, 'X-CSRF-Token': csrf }; }
  return { directory, cfg, db, service, inbox, origin, request, user, administrator };
}
