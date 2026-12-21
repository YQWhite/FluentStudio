#!/usr/bin/env bash
set -euo pipefail
umask 077
archive="${1:?Provide the cloud source tar.gz path}"
website_archive="${2:-}"
[[ "$EUID" -eq 0 ]] || { echo 'Run as root.' >&2; exit 1; }
[[ -f "$archive" ]] || { echo 'Missing source archive.' >&2; exit 1; }
backup_dir="/var/backups/fluentstudio/$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$backup_dir"
chmod 700 "$backup_dir"
cp -p /etc/fluentstudio/service.env "$backup_dir/service.env"
chmod 600 "$backup_dir/service.env"
for secret_file in master.key ui-signing-private.pem ui-signing-public.pem setup.complete setup.token; do
  if [[ -f "/var/lib/fluentstudio/$secret_file" ]]; then cp -p "/var/lib/fluentstudio/$secret_file" "$backup_dir/$secret_file"; fi
done
tar -czf "$backup_dir/cloud-source.tar.gz" --exclude=node_modules --exclude=.data -C /opt/fluentstudio/cloud .
for server_program in api admin website; do
  if [[ -d "/opt/fluentstudio/$server_program" ]]; then tar -czf "$backup_dir/$server_program-source.tar.gz" --exclude=node_modules --exclude=.data -C "/opt/fluentstudio/$server_program" .; fi
done
FLUENT_BACKUP_PATH="$backup_dir/fluent.db" /opt/fluentstudio/runtime/node --input-type=module <<'NODE'
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/var/lib/fluentstudio/fluent.db');
db.exec('PRAGMA busy_timeout=30000');
const target = process.env.FLUENT_BACKUP_PATH.replaceAll("'", "''");
db.exec("VACUUM INTO '" + target + "'");
db.close();
NODE
tar -tzf "$archive" | python3 -c 'import sys,pathlib; names=sys.stdin.read().splitlines(); assert all(not n.startswith("/") and ".." not in pathlib.PurePosixPath(n).parts for n in names), "Unsafe source archive"'
if [[ -n "$website_archive" ]]; then
  [[ -f "$website_archive" ]] || { echo 'Missing website archive.' >&2; exit 1; }
  tar -tzf "$website_archive" | python3 -c 'import sys,pathlib; names=sys.stdin.read().splitlines(); assert all(not n.startswith("/") and ".." not in pathlib.PurePosixPath(n).parts for n in names), "Unsafe website archive"'
fi
# This migration is opt-in for the explicitly requested 2.5.2 policy change.
# Run against the old implementation so its old defaults settle any live lease correctly.
if [[ "${FLUENT_APPLY_252_POLICY:-}" == 1 ]]; then
  /opt/fluentstudio/runtime/node --input-type=module <<'NODE'
import { openDb } from '/opt/fluentstudio/cloud/db.mjs';
import { changePolicy } from '/opt/fluentstudio/cloud/entitlements.mjs';
const db = openDb('/var/lib/fluentstudio');
try { changePolicy(db, { developerQuotaSeconds: 3600, developerPeriodSeconds: 86400 }, 'system:2.5.2-policy'); }
finally { db.close(); }
NODE
fi
restart_site=false
if systemctl is-active --quiet fluentstudio-site.service; then restart_site=true; systemctl stop fluentstudio-site.service; fi
systemctl stop fluentstudio-api.service fluentstudio-admin.service
trap 'systemctl start fluentstudio-api.service fluentstudio-admin.service; if $restart_site; then systemctl start fluentstudio-site.service; fi' EXIT
tar -xzf "$archive" -C /opt/fluentstudio/cloud
cd /opt/fluentstudio/cloud
npm ci --omit=dev --no-audit --no-fund
for server_program in api admin website; do
  server_dir="/opt/fluentstudio/$server_program"
  mkdir -p "$server_dir"
  for source_file in config.mjs crypto.mjs db.mjs entitlements.mjs signin.mjs sync.mjs sync-storage.mjs auth.mjs http.mjs mail.mjs email-template.mjs ui-bundle.mjs client-content.mjs client-gifts.mjs release-storage.mjs promo-media.mjs cli.mjs README.md; do cp "/opt/fluentstudio/cloud/$source_file" "$server_dir/$source_file"; done
  if [[ "$server_program" == website ]]; then cp /opt/fluentstudio/cloud/site.mjs "$server_dir/site.mjs"; else cp "/opt/fluentstudio/cloud/$server_program.mjs" "$server_dir/$server_program.mjs"; fi
  if [[ "$server_program" == api ]]; then cp /opt/fluentstudio/cloud/replay-network.mjs "$server_dir/replay-network.mjs"; cp /opt/fluentstudio/cloud/replay-compatibility.mjs "$server_dir/replay-compatibility.mjs"; fi
  if [[ "$server_program" == admin ]]; then cp /opt/fluentstudio/cloud/admin-auth.mjs "$server_dir/admin-auth.mjs"; cp -a /opt/fluentstudio/cloud/admin-ui "$server_dir/"; fi
  FLUENT_SERVER_PROGRAM="$server_program" /opt/fluentstudio/runtime/node --input-type=module <<'NODE'
import fs from 'node:fs';
const program = process.env.FLUENT_SERVER_PROGRAM;
const target = '/opt/fluentstudio/' + program;
const pkg = JSON.parse(fs.readFileSync('/opt/fluentstudio/cloud/package.json', 'utf8'));
pkg.name = 'fluentstudio-' + program;
pkg.scripts = { start: 'node ' + (program === 'website' ? 'site' : program) + '.mjs', init: 'node cli.mjs init' };
const lock = JSON.parse(fs.readFileSync('/opt/fluentstudio/cloud/package-lock.json', 'utf8'));
lock.name = pkg.name; lock.packages[''].name = pkg.name;
fs.writeFileSync(target + '/package.json', JSON.stringify(pkg, null, 2) + '\n');
fs.writeFileSync(target + '/package-lock.json', JSON.stringify(lock, null, 2) + '\n');
NODE
  (cd "$server_dir" && npm ci --omit=dev --no-audit --no-fund)
  chmod -R go-w "$server_dir"
  chmod -R a+rX "$server_dir"
done
if [[ -n "$website_archive" ]]; then
  mkdir -p /opt/fluentstudio/website/public
  tar -xzf "$website_archive" -C /opt/fluentstudio/website/public
fi
chmod -R go-w /opt/fluentstudio/website
chmod -R a+rX /opt/fluentstudio/website
cp /opt/fluentstudio/cloud/deploy/fluent-site.service /etc/systemd/system/fluentstudio-site.service
systemctl daemon-reload
chmod -R go-w /opt/fluentstudio/cloud
chmod -R a+rX /opt/fluentstudio/cloud
chown -R fluentstudio:fluentstudio /var/lib/fluentstudio
chmod 700 /var/lib/fluentstudio
chmod 600 /etc/fluentstudio/service.env
if [[ "${FLUENT_APPLY_252_POLICY:-}" == 1 ]]; then
  /opt/fluentstudio/runtime/node --input-type=module <<'NODE'
import { openDb } from '/opt/fluentstudio/cloud/db.mjs';
import { changePolicy } from '/opt/fluentstudio/cloud/entitlements.mjs';
const db = openDb('/var/lib/fluentstudio');
try {
  const row = db.prepare("SELECT value FROM settings WHERE key='policy'").get();
  if (!row || !Object.hasOwn(JSON.parse(row.value), 'personalCheckinSeconds')) changePolicy(db, { personalCheckinSeconds: 1800 }, 'system:2.5.2-checkin-default');
} finally { db.close(); }
NODE
  chown -R fluentstudio:fluentstudio /var/lib/fluentstudio
fi
systemctl start fluentstudio-api.service fluentstudio-admin.service
if [[ -n "$website_archive" ]] || $restart_site; then systemctl enable --now fluentstudio-site.service; fi
trap - EXIT
echo "Cloud upgrade complete. Protected backup: $backup_dir"
