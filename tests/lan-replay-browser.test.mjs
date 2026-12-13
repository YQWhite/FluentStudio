import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { build } from 'vite';
import { createDesktopLanConsole } from '../electron/lan-console.cjs';

test('built mobile Replay recovers lost requests and bounds confirmation when the desktop goes quiet', { timeout: 30_000 }, async t => {
  if (!existsSync(chromium.executablePath())) return t.skip('Playwright Chromium is not installed');
  const assets = new Map();
  const calls = [];
  let prepare = Promise.withResolvers();
  const restore = Promise.withResolvers();
  const state = {
    configured: true, paired: true, obsReady: true, peerReady: true, playing: false, busy: '', config: {},
    latestRecordedRound: { id: 'recorded', label: 'de_nuke:6', count: 1 },
    clips: [{ id: 'current', player: 'Current round', round: 'de_nuke:7' }],
  };
  const controller = {
    state: () => ({ ...state }),
    async invoke(action, payload) {
      calls.push({ action, payload });
      if (action === 'play-last-round') {
        Object.assign(state, { playing: true, busy: action });
        await prepare.promise;
        state.busy = '';
      } else if (action === 'stop') {
        await restore.promise;
        state.playing = false;
      }
    },
  };
  const lan = createDesktopLanConsole({
    readUi: filename => assets.get(filename), getAccount: () => null,
    getReplay: () => controller, getUpdatePhase: () => 'idle',
    getService: () => ({ getDirectorState: () => ({
      visible: {}, scenes: [], sponsors: { names: [] }, announcement: { title: '', subtitle: '' },
    }) }),
  });
  const address = lan.status().addresses[0]?.address;
  if (!address) return t.skip('No private IPv4 interface for the LAN listener');
  const built = await build({
    configFile: fileURLToPath(new URL('../vite.lan.config.ts', import.meta.url)),
    build: { write: false }, logLevel: 'error',
  });
  for (const result of Array.isArray(built) ? built : [built]) {
    for (const item of result.output)
      assets.set(item.fileName, Buffer.from(item.type === 'asset' ? item.source : item.code));
  }
  const session = await lan.start(address);
  t.after(() => lan.stop());
  const browser = await chromium.launch({ args: ['--no-proxy-server'] });
  t.after(() => browser.close());

  const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN' });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(session.url);
  await page.locator('[data-language-confirm]').tap();
  assert.equal(await page.evaluate(() => isSecureContext), false);
  await page.getByLabel('六位配对码').fill(session.code);
  const paired = page.waitForResponse(response => response.url().endsWith('/api/lan/pair'));
  await page.getByRole('button', { name: '连接 Studio' }).tap();
  assert.equal((await paired).status(), 204);
  await page.getByRole('button', { name: '回放', exact: true }).tap();
  await page.getByText('de_nuke · 第 6 回合 · 1 段', { exact: true }).waitFor();

  const plays = [], stops = [], origins = [];
  let timeOutReceipts = false, timedOutReceipts = 0;
  const heldResponse = Promise.withResolvers();
  t.after(() => { heldResponse.resolve(); prepare.resolve(); restore.resolve(); });
  await page.route('**/api/lan/replay', async route => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const { action, intentId } = request.postDataJSON();
    origins.push(await request.headerValue('origin'));
    if (action === 'play-last-round') {
      plays.push(intentId);
      if (plays.length > 1) return route.continue();
      // The listener accepts playback; the browser never receives this POST response.
      await route.fetch();
      await heldResponse.promise;
      return route.abort().catch(() => {});
    }
    if (action === 'stop') {
      stops.push(intentId);
      if (stops.length === 1) return route.abort();
    }
    if (action === 'intent-status' && timeOutReceipts) {
      timedOutReceipts++;
      return route.fulfill({ status: 504 });
    }
    return route.continue();
  });

  const prepared = page.getByText('正在准备回放…', { exact: true });
  await page.getByRole('button', { name: '播放最后一回合' }).tap();
  await prepared.waitFor();
  assert.deepEqual(calls, [{ action: 'play-last-round', payload: {} }]);
  assert.equal(plays.length, 1);
  assert.equal(await page.getByText('等待桌面 Studio 响应超时', { exact: true }).count(), 0);
  heldResponse.resolve();

  // Stop while the backend still holds the play preparation open.
  await page.getByRole('button', { name: '返回直播', exact: true }).tap();
  await page.getByText('正在返回直播…', { exact: true }).waitFor();
  assert.equal(stops.length, 2);
  assert.equal(stops[0], stops[1]);
  assert.notEqual(stops[0], plays[0]);
  prepare.resolve();
  restore.resolve();
  await page.getByText('回放已结束', { exact: true }).waitFor();
  assert.deepEqual(calls.map(call => call.action), ['play-last-round', 'stop']);
  assert.ok(origins.length > 2 && origins.every(origin => origin === session.url));

  prepare = Promise.withResolvers();
  timeOutReceipts = true;
  await page.clock.install();
  await page.getByRole('button', { name: '播放最后一回合' }).tap();
  await prepared.waitFor();
  await page.getByText('正在确认桌面是否收到指令…', { exact: true }).waitFor();
  await page.clock.fastForward(21_000);
  await page.getByRole('alert').getByText('未能确认回放操作，请查看当前状态或在桌面检查').waitFor();
  const polls = timedOutReceipts;
  await page.clock.fastForward(5000);
  assert.equal(timedOutReceipts, polls);
  assert.equal(plays.length, 2, 'an accepted operation must never be resubmitted');
  assert.deepEqual(calls.map(call => call.action), ['play-last-round', 'stop', 'play-last-round']);
  assert.equal(await page.getByRole('button', { name: '返回直播', exact: true }).isEnabled(), true);
  assert.deepEqual(errors, []);
});
