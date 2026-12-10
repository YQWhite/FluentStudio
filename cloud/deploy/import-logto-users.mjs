import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const [filename, mode] = process.argv.slice(2);
assert.ok(filename && ['--preview', '--check', '--apply'].includes(mode));
const preview = mode === '--preview', apply = mode === '--apply';
const db = new DatabaseSync(filename, { readOnly: !apply });
db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=8000');
try {
  if (apply) db.exec('BEGIN IMMEDIATE');
  const local = db.prepare(
    'SELECT id,email,login_id,nickname,password_hash FROM users ' +
    'WHERE sso_sub IS NULL AND sso_merged_into IS NULL AND disabled=0 ORDER BY id',
  ).all();
  // 保留旧密码摘要并转换为 Logto 兼容格式，旧账号 ID 用于重试时匹配已导入的记录。
  const incoming = local.map(row => {
    const match = /^scrypt\$32768\$8\$1\$([A-Za-z0-9+/]{22}==)\$([A-Za-z0-9+/]{86}==)$/.exec(row.password_hash);
    assert.ok(match, 'Unsupported password digest in legacy account');
    assert.match(row.login_id, /^[a-z][a-z0-9_.-]{2,31}$/);
    assert.match(row.email, /^[^@\s]+@[^@\s]+$/);
    assert.ok(row.email.length <= 128 && row.nickname.length <= 128);
    return {
      source: row.id, proposed: crypto.randomBytes(8).toString('hex'),
      username: row.login_id, email: row.email, display: row.nickname,
      digest: JSON.stringify(['fluentstudio-scrypt', [match[1], '@'], match[2]]),
    };
  });
  if (preview) {
    console.log(JSON.stringify({ eligible: incoming.length, supportedDigests: incoming.length }));
  } else if (incoming.length) {
    // Keep passwords and digests off argv, logs, and disk outside the database.
    const records = incoming.map(value => Buffer.from(JSON.stringify(value)).toString('base64')).join('\n');
    const sql = [
      'BEGIN;',
      "SET LOCAL lock_timeout = '5s';",
      'LOCK TABLE public.users IN SHARE ROW EXCLUSIVE MODE;',
      'CREATE TEMP TABLE migration_input(encoded text NOT NULL) ON COMMIT DROP;',
      'COPY migration_input FROM STDIN;',
      records,
      '\\.',
      "CREATE TEMP VIEW imported_users AS SELECT convert_from(decode(encoded,'base64'),'UTF8')::jsonb AS item FROM migration_input;",
      'DO $$ BEGIN IF EXISTS (SELECT 1 FROM imported_users i JOIN public.users u ON u.tenant_id=\'default\'',
      "  AND (lower(u.primary_email)=lower(i.item->>'email') OR lower(u.username)=lower(i.item->>'username'))",
      "  WHERE u.custom_data->>'fluentStudioLegacyUserId' IS DISTINCT FROM i.item->>'source')",
      "THEN RAISE EXCEPTION 'An existing Logto account now conflicts with this migration'; END IF; END $$;",
      'INSERT INTO public.users(tenant_id,id,username,primary_email,name,password_encrypted,password_encryption_method,custom_data,password_updated_at)',
      "SELECT 'default', i.item->>'proposed',i.item->>'username',i.item->>'email',i.item->>'display',i.item->>'digest','Legacy',",
      "  jsonb_build_object('fluentStudioLegacyUserId',i.item->>'source'),now() FROM imported_users i",
      "WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.tenant_id='default' AND u.custom_data->>'fluentStudioLegacyUserId'=i.item->>'source');",
      "SELECT json_agg(json_build_object('source',i.item->>'source','sub',u.id)) FROM imported_users i JOIN public.users u",
      "ON u.tenant_id='default' AND u.custom_data->>'fluentStudioLegacyUserId'=i.item->>'source'",
      "AND lower(u.primary_email)=lower(i.item->>'email') AND NOT u.is_suspended;",
      apply ? 'COMMIT;' : 'ROLLBACK;',
    ].join('\n');
    const child = spawnSync('docker', [
      'exec', '-i', 'logto-postgres', 'sh', '-lc',
      'psql -X -qAt -v ON_ERROR_STOP=1 -v VERBOSITY=terse -U "$POSTGRES_USER" -d logto',
    ], { input: sql, encoding: 'utf8', timeout: 15000, maxBuffer: 65536 });
    if (child.error || child.status !== 0) throw new Error('Logto transaction failed; no Fluent Studio account was changed');
    const mapped = JSON.parse(child.stdout.trim());
    assert.equal(mapped.length, local.length);
    const ids = new Map(mapped.map(item => [item.source, item.sub]));
    assert.equal(ids.size, local.length);
    for (const row of local) assert.match(ids.get(row.id), /^[a-f0-9]{16}$/);
    if (!apply) {
      console.log(JSON.stringify({ eligible: local.length, mappingsVerified: ids.size, changesCommitted: false }));
      process.exit(0);
    }
    const update = db.prepare('UPDATE users SET sso_sub=?,sso_username=login_id,sso_email=email,sso_email_verified=1 WHERE id=? AND sso_sub IS NULL');
    for (const row of local) {
      const subject = ids.get(row.id);
      assert.match(subject, /^[a-f0-9]{16}$/);
      assert.equal(update.run(subject, row.id).changes, 1);
    }
    db.exec('COMMIT');
    console.log(JSON.stringify({ linked: local.length, passwordsPreserved: local.length }));
  } else {
    if (apply) db.exec('COMMIT');
    console.log(JSON.stringify({ linked: 0 }));
  }
} finally { db.close(); }
