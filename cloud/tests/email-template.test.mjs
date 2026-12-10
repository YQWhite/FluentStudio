import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderEmail, emailVerificationCode, escapeEmailText, EMAIL_BRAND_CID } from '../email-template.mjs';
import { createMailer } from '../mail.mjs';
import { openDb } from '../db.mjs';
import { config } from '../config.mjs';
import { createApi } from '../api.mjs';
import { generateCdks } from '../entitlements.mjs';
import { createAdmin } from '../admin.mjs';
import { totp } from '../crypto.mjs';
import nodemailer from 'nodemailer';

test('email has an unchanged plain alternative, responsive presentation tables and an embedded PNG', () => {
  const text = '第一段\n第二行\n\n最后一段。';
  const message = renderEmail('Fluent Studio 账户已创建', text);
  assert.equal(message.text, text);
  assert.match(message.html, /<html lang="zh-CN"/);
  assert.match(message.html, /role="presentation"/);
  assert.match(message.html, /@media only screen and \(max-width:620px\)/);
  assert.match(message.html, /<h1[^>]*>账户已创建<\/h1>/);
  assert.match(message.html, /第一段<br>第二行/);
  assert.equal(message.attachments.length, 1);
  const brand = message.attachments[0];
  assert.equal(brand.cid, EMAIL_BRAND_CID); assert.equal(brand.contentType, 'image/png');
  assert.equal(brand.contentDisposition, 'inline');
  assert.equal(brand.content.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(brand.content.readUInt32BE(16), 880); assert.equal(brand.content.readUInt32BE(20), 200);
  assert.deepEqual([...message.html.matchAll(/<img\b[^>]*src="([^"]+)"/g)].map((item) => item[1]), ['cid:' + EMAIL_BRAND_CID]);
  assert.doesNotMatch(message.html, /<script|<iframe|<form|<svg|src="https?:|@font-face|url\(/i);
});

test('subjects, nicknames, JSON and all dynamic text are escaped without activating links or HTML', () => {
  const subject = 'Fluent Studio <img src=x onerror="alert(1)"> & "test"';
  const text = '<script>alert("secret")</script>\n<img src=x onerror=alert(1)>\n\n{"name":"<b>A&B</b>"}\nhttps://evil.test/\'"';
  const message = renderEmail(subject, text);
  assert.equal(message.text, text);
  assert.ok(message.html.includes(escapeEmailText(subject)));
  assert.ok(message.html.includes('&lt;script&gt;alert(&quot;secret&quot;)&lt;/script&gt;'));
  assert.ok(message.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(message.html.includes('{&quot;name&quot;:&quot;&lt;b&gt;A&amp;B&lt;/b&gt;&quot;}'));
  assert.doesNotMatch(message.html, /<script|<img src=x|<b>A|href="https:\/\/evil/);
  assert.equal(escapeEmailText('&<>"\''), '&amp;&lt;&gt;&quot;&#39;');
  assert.throws(() => renderEmail('subject', null), TypeError);
});

test('only the labelled six-digit code in existing verification messages receives a code box', () => {
  const cases = [
    ['Fluent Studio 注册验证', '您的注册验证码是：123456\n\n10 分钟内有效，请勿透露给任何人。'],
    ['Fluent Studio 密码重置验证', '您的重置密码验证码是：345678\n\n10 分钟内有效。'],
    ['Fluent Studio 管理员邮箱验证', '管理员初始化邮箱验证码：456789\n\n10 分钟内有效。请同时输入 Google Authenticator 动态验证码完成初始化。'],
  ];
  for (const [subject, text] of cases) {
    const code = emailVerificationCode(subject, text), message = renderEmail(subject, text);
    assert.ok(code); assert.equal(message.text, text);
    assert.match(message.html, new RegExp('class="verification-code"[^>]*>' + code + '<'));
    assert.equal(message.html.split(code).length - 1, 1, 'HTML does not repeat the verification code');
    assert.ok(message.html.includes('10 分钟内有效'));
  }
  for (const [subject, text] of [
    ['Fluent Studio 兑换成功', '已增加 123456 秒。'],
    ['Fluent Studio 账户已创建', '登录 ID 为 123456。'],
    ['Fluent Studio 管理员登录提醒', '当前时间 2026-11-15，恢复码：123456。'],
    ['Fluent Studio 注册验证', '验证码：1234567'],
    ['Fluent Studio 注册验证', '验证码：12345'],
    ['自定义邮件', '验证码：123456'],
  ]) assert.equal(emailVerificationCode(subject, text), null);
  const combined = renderEmail('Fluent Studio 注册验证', '您好\r\n您的注册验证码是：123456\r\n10 分钟内有效。');
  assert.ok(combined.html.includes('您好</p><table'));
});

test('every account and administrator notification uses the same brand without changing its content', () => {
  const subjects = ['注册验证', '密码重置验证', '账户已创建', '账户登录提醒', '密码已重置', '兑换成功', '账户权益已调整', '邮件服务测试', '管理员邮箱验证', '管理员已初始化', '管理员登录提醒', '管理员密码已重置', '管理员密码已更新'];
  for (const title of subjects) {
    const text = `${title} 的原始通知内容\n<动态昵称> & 安全提醒`;
    const message = renderEmail('Fluent Studio ' + title, text);
    assert.equal(message.text, text); assert.ok(message.html.includes('>' + title + '</h1>'));
    assert.ok(message.html.includes('cid:' + EMAIL_BRAND_CID));
    assert.ok(message.html.includes('&lt;动态昵称&gt; &amp; 安全提醒'));
  }
});

test('Nodemailer emits a real multipart plain/HTML message with a related inline CID image', async () => {
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  const rendered = renderEmail('Fluent Studio 注册验证', '您的注册验证码是：123456\n\n10 分钟内有效。');
  const result = await transport.sendMail({ from: 'no-reply@example.test', to: 'player@example.test', subject: 'Fluent Studio 注册验证', ...rendered });
  const mime = result.message.toString('utf8');
  assert.match(mime, /Content-Type: multipart\/alternative/);
  assert.match(mime, /Content-Type: text\/plain; charset=utf-8/);
  assert.match(mime, /Content-Type: text\/html; charset=utf-8/);
  assert.match(mime, /Content-Type: multipart\/related/);
  assert.match(mime, /Content-Type: image\/png/);
  assert.match(mime, new RegExp('Content-ID: <' + EMAIL_BRAND_CID + '>'));
  assert.match(mime, /Content-Disposition: inline; filename=FluentStudio.png/);
});

function database(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-email-test-'));
  const cfg = config({ dataDir, cookieSecure: false }), db = openDb(dataDir);
  t.after(() => { db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return { cfg, db };
}
test('central queue adds HTML for injected transports and still retries safely and clears delivered OTPs', async (t) => {
  const { db } = database(t), inbox = [], logged = [];
  let fail = true;
  const mailer = createMailer(db, { logger: { error: (...parts) => logged.push(parts.join(' ')) }, transport: { sendMail: async (message) => { if (fail) throw Object.assign(new Error('secret 123456 must not be logged'), { code: 'ECONNECTION' }); inbox.push(message); } } });
  t.after(() => mailer.close());
  const text = '您的注册验证码是：123456\n\n10 分钟内有效。';
  const id = mailer.enqueue('player@example.test', 'Fluent Studio 注册验证', text);
  await mailer.drain();
  let row = db.prepare('SELECT * FROM mail_queue WHERE id=?').get(id);
  assert.equal(row.sent_at, null); assert.equal(row.text_body, text); assert.equal(row.last_error, 'ECONNECTION');
  assert.doesNotMatch(logged.join('\n'), /123456|secret/);
  fail = false; db.prepare('UPDATE mail_queue SET next_at=0 WHERE id=?').run(id);
  await mailer.drain(); row = db.prepare('SELECT * FROM mail_queue WHERE id=?').get(id);
  assert.ok(row.sent_at); assert.equal(row.text_body, '[已发送；正文已清除]');
  assert.equal(row.attempts, 2); assert.equal(row.locked_until, null);
  assert.equal(inbox[0].text, text); assert.match(inbox[0].html, /verification-code/);
  assert.equal(inbox[0].to, 'player@example.test'); assert.equal(inbox[0].subject, 'Fluent Studio 注册验证');
  assert.match(inbox[0].messageId, new RegExp(id));
  assert.equal(db.prepare('PRAGMA table_info(mail_queue)').all().some((item) => /html|attachment/.test(item.name)), false, 'Rendered credentials are never persisted as extra HTML or attachment records');
});

test('real register, login, reset and redemption API emails all reach the branded transport', async (t) => {
  const { cfg, db } = database(t), inbox = [];
  const service = createApi({ db, config: cfg, mail: { transport: { sendMail: async (message) => inbox.push(message) } } });
  const server = await new Promise((resolve) => { const pending = service.app.listen(0, '127.0.0.1', () => resolve(pending)); });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); service.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function post(route, body, token) {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
    const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data));
    await service.mailer.drain(); return data;
  }
  const email = 'player@example.test', firstPassword = 'test-password-over-12', nickname = '<b>Demo & Crew</b>';
  await post('/v1/auth/register', { loginId: 'mail_player', email, nickname, password: firstPassword });
  const registration = inbox.find((message) => message.subject.endsWith('注册验证'));
  const code = /验证码是：(\d{6})/.exec(registration.text)[1];
  await post('/v1/auth/verify', { email, code });
  const login = await post('/v1/auth/login', { loginId: 'mail_player', password: firstPassword });
  const cdk = generateCdks(db, cfg.key, { kind: 'time', seconds: 600, count: 1 }, 'test');
  await post('/v1/redeem', { code: cdk.codes[0] }, login.token);
  await post('/v1/auth/forgot', { email });
  const reset = inbox.find((message) => message.subject.endsWith('密码重置验证'));
  await post('/v1/auth/reset', { email, code: /验证码是：(\d{6})/.exec(reset.text)[1], password: 'new-test-password-over-12' });
  for (const expected of ['注册验证', '账户已创建', '账户登录提醒', '兑换成功', '密码重置验证', '密码已重置']) {
    const message = inbox.find((value) => value.subject.endsWith(expected)); assert.ok(message, expected);
    assert.ok(message.html.includes('cid:' + EMAIL_BRAND_CID)); assert.ok(message.attachments[0].content.length > 1000);
    if (message.text.includes(nickname)) assert.ok(message.html.includes('&lt;b&gt;Demo &amp; Crew&lt;/b&gt;'));
    assert.doesNotMatch(message.html, /<b>Demo/);
  }
  const delivered = db.prepare('SELECT text_body FROM mail_queue WHERE sent_at IS NOT NULL').all();
  assert.ok(delivered.length >= 6); assert.ok(delivered.every((row) => row.text_body === '[已发送；正文已清除]'));
});

test('administrator email verification, TOTP setup, recovery login and reset use the central branded sender', async (t) => {
  const { cfg, db } = database(t), inbox = [];
  cfg.adminOrigin = 'http://127.0.0.1';
  const service = createAdmin({ db, config: cfg, mail: { transport: { sendMail: async (message) => inbox.push(message) } } });
  const server = await new Promise((resolve) => { const pending = service.app.listen(0, '127.0.0.1', () => resolve(pending)); });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); service.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function post(route, body) {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: cfg.adminOrigin }, body: JSON.stringify(body) });
    const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data));
    await service.mailer.drain(); return data;
  }
  const email = 'admin@example.test', password = 'administrator-test-password';
  const prepared = await post('/api/setup/prepare', { setupToken: fs.readFileSync(cfg.setupPath, 'utf8'), email, password });
  const verification = inbox.find((message) => message.subject.endsWith('管理员邮箱验证'));
  assert.match(verification.html, /verification-code/);
  const emailCode = /验证码：(\d{6})/.exec(verification.text)[1];
  const completed = await post('/api/setup/complete', { setupId: prepared.setupId, code: totp(prepared.secret), emailCode });
  await post('/api/auth/login', { email, password, code: completed.recoveryCodes[0] });
  await post('/api/auth/forgot', { email });
  const resetMail = inbox.find((message) => message.subject.endsWith('密码重置验证'));
  await post('/api/auth/reset', { email, emailCode: /验证码是：(\d{6})/.exec(resetMail.text)[1], code: completed.recoveryCodes[1], password: 'administrator-updated-password' });
  for (const expected of ['管理员邮箱验证', '管理员已初始化', '管理员登录提醒', '密码重置验证', '管理员密码已重置']) {
    const message = inbox.find((value) => value.subject.endsWith(expected)); assert.ok(message, expected);
    assert.ok(message.html.includes('cid:' + EMAIL_BRAND_CID));
    assert.equal(message.attachments[0].contentType, 'image/png');
    assert.doesNotMatch(message.html, new RegExp(prepared.secret), 'TOTP secrets are never introduced by the template');
  }
});
