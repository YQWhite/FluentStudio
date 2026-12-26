import nodemailer from 'nodemailer';
import crypto from 'node:crypto';
import { tx } from './db.mjs';
import { renderEmail } from './email-template.mjs';
export function enqueueMail(db, recipient, subject, text, now = Date.now()) {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO mail_queue(id,recipient,subject,text_body,created_at,next_at) VALUES (?,?,?,?,?,?)').run(id, recipient, subject, text, now, now);
  return id;
}
export function createMailer(db, { transport: injected, logger = console } = {}) {
  let transport = injected;
  if (!transport && process.env.SMTP_HOST && process.env.SMTP_PASSWORD) {
    const timeout = Number(process.env.SMTP_TIMEOUT_MS || 30000);
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 465),
      secure: process.env.SMTP_SECURE !== 'false',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD },
      connectionTimeout: timeout, greetingTimeout: timeout, socketTimeout: timeout,
      tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
      pool: false,
    });
  }
  let draining = false;
  const idle = new Set();
  // 事务内领取并临时锁定邮件，出事务后再发送。失败按退避时间重试，进程中断后可在锁过期时重新领取。
  async function drain() {
    if (draining || !transport) return;
    draining = true;
    try {
      for (let i = 0; i < 20; i++) {
        const now = Date.now();
        const row = tx(db, () => {
          const item = db.prepare('SELECT * FROM mail_queue WHERE sent_at IS NULL AND next_at<=? AND (locked_until IS NULL OR locked_until<?) ORDER BY created_at LIMIT 1').get(now, now);
          if (!item) return null;
          db.prepare('UPDATE mail_queue SET locked_until=? WHERE id=?').run(now + 90000, item.id);
          return item;
        });
        if (!row) break;
        try {
          await transport.sendMail({
            from: { name: process.env.SMTP_FROM_NAME || 'ShamiroCloud-FluentStudio', address: process.env.SMTP_FROM || 'no-reply@shamirocloud.cn' },
            replyTo: process.env.SMTP_REPLY_TO || process.env.SMTP_FROM || 'no-reply@shamirocloud.cn',
            to: row.recipient, subject: row.subject, ...renderEmail(row.subject, row.text_body),
            messageId: `<${row.id}@shamirocloud.cn>`,
          });
          // OTP text is cleared after delivery to reduce exposure of expired credentials in database backups.
          db.prepare('UPDATE mail_queue SET sent_at=?,attempts=attempts+1,last_error=NULL,locked_until=NULL,text_body=? WHERE id=?').run(Date.now(), '[已发送；正文已清除]', row.id);
        } catch (error) {
          const delay = Math.min(3600000, 30000 * 2 ** Math.min(row.attempts, 7));
          db.prepare('UPDATE mail_queue SET attempts=attempts+1,next_at=?,last_error=?,locked_until=NULL WHERE id=?')
            .run(Date.now() + delay, String(error.code || 'SMTP_SEND_FAILED').slice(0, 120), row.id);
          logger.error('Fluent mail delivery failed:', error.code || 'SMTP_SEND_FAILED');
        }
      }
    } finally { draining = false; for (const resolve of idle) resolve(); idle.clear(); }
  }
  const timer = setInterval(() => void drain(), 5000); timer.unref();
  return {
    enqueue: (to, subject, text) => enqueueMail(db, to, subject, text),
    configured: !!transport,
    drain,
    whenIdle: () => draining ? new Promise(resolve => idle.add(resolve)) : Promise.resolve(),
    verify: async () => { if (!transport) throw new Error('SMTP 未配置'); return transport.verify(); },
    close: () => { clearInterval(timer); transport?.close?.(); },
  };
}
