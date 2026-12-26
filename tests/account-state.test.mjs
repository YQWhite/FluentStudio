import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
async function fixture() {
  let respond;
  const result = await build({ entryPoints: ['src/state/account.ts'], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent', plugins: [{ name: 'account-reader', setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'fixture' }));
    build.onResolve({ filter: /i18n\/runtime$/ }, () => ({ path: 'locale', namespace: 'fixture' }));
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'react' ? 'export const useSyncExternalStore = (_subscribe, get) => get();' : 'export const errorText = value => typeof value === "string" ? value : value.message;' }));
  } }] });
  const module = { exports: {} };
  new Function('module', 'exports', 'fetch', result.outputFiles[0].text)(module, module.exports, () => new Promise(resolve => { respond = resolve; }));
  return { api: module.exports, respond: data => respond(Response.json(data)) };
}
test('a restored native account supersedes an older HTTP snapshot', async () => {
  const { api, respond } = await fixture(); const pending = api.refreshAccount();
  api.receiveAccount({ user: { id: 'restored', nickname: 'Restored' }, cloudConfigured: true });
  respond({ user: null, cloudConfigured: true });
  assert.equal((await pending).user.id, 'restored'); assert.equal(api.useAccount().user.id, 'restored');
});
test('a stale account response cannot undo a native logout', async () => {
  const { api, respond } = await fixture(); api.receiveAccount({ user: { id: 'old', nickname: 'Old' } });
  const pending = api.refreshAccount(); api.receiveAccount({ user: null, cloudConfigured: true });
  respond({ user: { id: 'old', nickname: 'Old' } }); assert.equal((await pending).user, null); assert.equal(api.useAccount().user, null);
});
