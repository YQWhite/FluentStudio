import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const modulePath = require.resolve('../electron/replay-environment.cjs');
const mirror = 'https://fluentapi.shamirocloud.cn/v1/client/replay/distroav';
const objectPath = '/fluentstudio/dependencies/distroav/6.2.2/distroav-6.2.2-windows-x64-Installer.exe';
const upstream = 'https://github.com/DistroAV/DistroAV/releases/download/6.2.2/distroav-6.2.2-windows-x64-Installer.exe';

// 分别模拟 OBS 运行状态和已安装组件，测试环境准备时不安装任何软件。
function environment(t, { obsRunning = false, pluginInstalled = false } = {}) {
  t.mock.property(process, 'platform', 'win32');
  t.mock.property(process, 'arch', 'x64');
  let didElevate = false;
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    if (options.env.FLUENT_REPLAY_INSTALLER) didElevate = true;
    callback(null, JSON.stringify({
      obsRunning, obsX64: true, legacyPlugin: false,
      components: {
        obs: { installed: true, version: '32.1.2' },
        distroav: { installed: pluginInstalled, version: pluginInstalled ? '6.2.0' : null },
        ndiRuntime: { installed: true, version: '6.3.2.0' },
      },
    }));
  });
  return { ...require(modulePath), elevated: () => didElevate };
}

test('installation preserves existing components and defers missing components while OBS is running', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected installer download'));
  await t.test('both dependencies already installed', async t => {
    const replay = environment(t, { obsRunning: true, pluginInstalled: true });
    const status = await replay.installReplayEnvironment();
    assert.equal(status.code, 'ready');
    assert.deepEqual(status.installedThisRun, []);
    assert.equal(replay.elevated(), false);
  });
  await t.test('a dependency is missing', async t => {
    const replay = environment(t, { obsRunning: true });
    const status = await replay.installReplayEnvironment();
    assert.equal(status.code, 'obs_running');
    assert.equal(status.components.distroav.installed, false);
    assert.equal(replay.elevated(), false);
  });
  assert.equal(fetch.mock.callCount(), 0);
});

test('an untrusted mirror redirect is rejected and a same-size modified official EXE never elevates', async t => {
  const replay = environment(t);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'manual');
    if (url === mirror) return Response.redirect('https://cn-nb2.rains3.com' + objectPath + '.other', 302);
    assert.equal(url, upstream);
    return new Response(Buffer.alloc(3329790));
  });
  const status = await replay.installReplayEnvironment();
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [mirror, upstream]);
  assert.equal(status.code, 'verification_failed');
  assert.equal(replay.elevated(), false);
});

test('a trusted mirror is fetched without forwarding redirects and still requires the pinned hash', async t => {
  const replay = environment(t);
  const target = 'https://cn-nb2.rains3.com' + objectPath + '?X-Amz-Signature=fixture';
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === mirror) return Response.redirect(target, 307);
    if (String(url) === target) {
      assert.equal(options.redirect, 'error');
      return new Response(Buffer.alloc(3329790));
    }
    assert.equal(url, upstream);
    return new Response(null, { status: 503 });
  });
  const status = await replay.installReplayEnvironment();
  assert.deepEqual(fetch.mock.calls.map(call => String(call.arguments[0])), [mirror, target, upstream]);
  assert.equal(status.code, 'download_failed');
  assert.equal(replay.elevated(), false);
});
