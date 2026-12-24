import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const file = new URL('./component-build.json', import.meta.url);
const build = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
export function serviceInfo(service) {
  return { ok: true, service, version: pkg.version, commit: build.commit || null,
    capabilities: service === 'fluent-api' ? ['desktop-startup-v1', 'desktop-settle-v1', 'workspace-sync-v1', 'replay-compatibility-v1'] : [] };
}
