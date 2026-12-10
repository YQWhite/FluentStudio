import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
export function openDb(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'fluent.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, login_id TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE, nickname TEXT NOT NULL,
      password_hash TEXT NOT NULL, tier TEXT NOT NULL DEFAULT 'personal', tier_expires_at INTEGER,
      credit_ms INTEGER NOT NULL DEFAULT 0 CHECK(credit_ms>=0), cycle_anchor_ms INTEGER NOT NULL,
      cycle_used_ms INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, password_changed_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS challenges (
      email TEXT NOT NULL, purpose TEXT NOT NULL, code_hash TEXT NOT NULL,
      payload TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      send_after INTEGER NOT NULL, PRIMARY KEY(email,purpose)
    );
    CREATE TABLE IF NOT EXISTS leases (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), session_hash TEXT NOT NULL,
      device_id TEXT NOT NULL, started_at INTEGER NOT NULL, last_settled_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, used_ms INTEGER NOT NULL DEFAULT 0, stopped_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS leases_active_user ON leases(user_id) WHERE stopped_at IS NULL;
    CREATE INDEX IF NOT EXISTS leases_expiry ON leases(expires_at) WHERE stopped_at IS NULL;
    CREATE TABLE IF NOT EXISTS cdk (
      id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, preview TEXT NOT NULL,
      kind TEXT NOT NULL, seconds INTEGER, tier TEXT, role_days INTEGER, expires_at INTEGER,
      revoked INTEGER NOT NULL DEFAULT 0, redeemed_by TEXT REFERENCES users(id), redeemed_at INTEGER,
      created_at INTEGER NOT NULL, batch_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admins (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
      totp_secret TEXT NOT NULL, last_totp_step INTEGER NOT NULL DEFAULT -1, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES admins(id), csrf_hash TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS recovery_codes (hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES admins(id), used_at INTEGER);
    CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT NOT NULL DEFAULT '{}', ip TEXT);
    CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
    CREATE TABLE IF NOT EXISTS mail_queue (
      id TEXT PRIMARY KEY, recipient TEXT NOT NULL, subject TEXT NOT NULL, text_body TEXT NOT NULL,
      created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL,
      sent_at INTEGER, last_error TEXT, locked_until INTEGER
    );
  `);
  return db;
}
// 先获取 SQLite 写锁再执行读改写。回调必须同步完成，提交时机取决于回调返回。
export function tx(db, callback) {
  db.exec('BEGIN IMMEDIATE');
  try { const value = callback(); db.exec('COMMIT'); return value; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
export function audit(db, actor, action, target, detail = {}, ip = null, now = Date.now()) {
  db.prepare('INSERT INTO audit(at,actor,action,target,detail,ip) VALUES (?,?,?,?,?,?)').run(now, actor, action, target || null, JSON.stringify(detail), ip);
}
