import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { build } from 'vite';
import { chromium } from 'playwright';
import { freeFixture } from '../cloud/tests/helpers/open-source.mjs';
import { startServer } from '../server/index.mjs';
const { createAccountBridge } = createRequire(import.meta.url)('../server/account-bridge.cjs');

test('real UI keeps logout visible, translates settings and contains search fields across window sizes', { timeout: 90000 }, async t => {
  const h = await freeFixture(t), user = await h.user();
  const version = JSON.parse(await fs.readFile('package.json', 'utf8')).version;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-account-popover-'));
  let service, browser, bridge;
  t.after(async () => { await browser?.close(); await service?.close(); await bridge?.close(); assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const distDir = path.join(directory, 'dist');
  await build({ configFile: path.resolve('vite.config.ts'), logLevel: 'error', build: { outDir: distDir, sourcemap: false } });
  bridge = createAccountBridge({ config: { apiUrl: h.origin }, dataDir: path.join(directory, 'data'), testOnlyAllowHttp: true });
  await bridge.initialize();
  await bridge.perform('login', { loginId: h.db.prepare('SELECT login_id FROM users WHERE id=?').get(user.id).login_id, password: user.password });
  service = await startServer({ port: 0, distDir, dataDir: path.join(directory, 'data'), accountBridge: bridge });
  await service.listenIn.command({ action: 'preferences', recognition: false });
  browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'] });
  const page = await browser.newPage({ viewport: { width: 1100, height: 500 }, locale: 'zh-CN', reducedMotion: 'reduce' }), errors = [];
  page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
  const avatarUrl = 'https://profile.shamirocloud.cn/media/avatar/fixture';
  let avatar = avatarUrl;
  await page.route(avatarUrl, route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#5577aa"/></svg>' }));
  await page.route(avatarUrl + '-broken', route => route.fulfill({ status: 404 }));
  await page.route('**/api/account', route => { const account = bridge.snapshot(); if (account.user) { account.user.avatar = avatar; account.error = '测试云服务暂不可用。'.repeat(50); } return route.fulfill({ json: account }); });
  await page.goto('http://127.0.0.1:' + service.port);
  await page.locator('[data-language-selection]').selectOption('zh-CN'); await page.locator('[data-language-confirm]').click();
  await page.locator('.nx-app').waitFor();
  await page.locator('.nx-statusbar').getByRole('button', { name: '云服务连接异常', exact: true }).waitFor();
  await page.locator('.account-identity').click();
  const panel = page.locator('#nx-account-panel'), logout = panel.getByRole('button', { name: '退出登录', exact: true });
  await logout.waitFor({ state: 'visible' });
  await page.waitForFunction(() => [...document.querySelectorAll('.account-identity .workspace-icon > img,.nx-account-avatar > img')].filter(image => image.complete && image.naturalWidth > 0).length === 2);
  const actions = await panel.locator('.nx-account-actions button').evaluateAll(buttons => buttons.map(button => { const bounds = button.getBoundingClientRect(); return { top: bounds.top, width: bounds.width, height: bounds.height }; }));
  assert.equal(actions.length, 2); assert.ok(Math.abs(actions[0].top - actions[1].top) < 1); assert.ok(Math.abs(actions[0].width - actions[1].width) < 1); assert.ok(Math.abs(actions[0].height - actions[1].height) < 1);
  assert.equal(await logout.evaluate(button => button.closest('.nx-account-footer') !== null), true);
  const geometry = await logout.evaluate(button => { const target = button.getBoundingClientRect(), panel = button.closest('#nx-account-panel').getBoundingClientRect(); return { top: target.top, bottom: target.bottom, panelTop: panel.top, panelBottom: panel.bottom, viewport: innerHeight }; });
  assert.ok(geometry.top >= geometry.panelTop && geometry.bottom <= geometry.panelBottom && geometry.bottom <= geometry.viewport, JSON.stringify(geometry));
  await page.keyboard.press('Escape'); await panel.waitFor({ state: 'detached' });
  avatar = avatarUrl + '-broken';
  const refreshed = page.waitForResponse(response => response.url().endsWith('/api/account/refresh') && response.request().method() === 'POST');
  await page.locator('.account-identity').click(); assert.equal((await refreshed).status(), 200);
  await page.waitForFunction(() => !document.querySelector('.account-identity .workspace-icon > img') && !document.querySelector('.nx-account-avatar > img'));
  assert.equal(await page.locator('.nx-account-avatar').innerText(), 'F');
  assert.equal(await page.locator('.account-identity .workspace-icon').textContent(), 'F');
  const response = page.waitForResponse(response => response.url().endsWith('/api/account/logout') && response.request().method() === 'POST');
  await logout.click(); assert.equal((await response).status(), 200);
  await panel.getByRole('button', { name: '登录 ShamiroCloud', exact: true }).waitFor();
  assert.equal(bridge.snapshot().user, null);
  await service.listenIn.command({ action: 'preferences', recognition: false });
  await page.keyboard.press('Escape');
  await page.locator('.nx-statusbar').getByRole('button', { name: '云服务未登录', exact: true }).waitFor();
  await page.locator('.nx-navigation').getByRole('button', { name: '软件设置', exact: true }).click();
  await page.getByRole('tab', { name: '语言与地区', exact: true }).click();
  await page.getByRole('combobox', { name: '界面显示语言', exact: true }).selectOption('en-US');
  await page.waitForFunction(() => document.documentElement.lang === 'en-US'); await page.locator('.nx-app').waitFor();
  for (const id of ['connection','data','appearance','language','configuration','advanced']) {
    await page.locator('.nx-panel-content [role="tab"][data-section-id="' + id + '"]').first().click();
    const untranslated = await page.locator('.nx-panel-content').evaluate(root => { const text = [], walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); while (walker.nextNode()) { const node = walker.currentNode, parent = node.parentElement, value = node.textContent.trim(); if (parent?.getClientRects().length && getComputedStyle(parent).visibility !== 'hidden' && /[\u3400-\u9fff]/u.test(value) && !/^(简体中文|繁體中文|日本語)$/.test(value)) text.push(value); } return text; });
    assert.deepEqual(untranslated, [], id + ': remaining fixed Chinese text');
  }
  for (const locale of ['zh-TW','ja-JP','ko-KR','ru-RU','en-US']) {
    await page.locator('.nx-panel-content [role="tab"][data-section-id="language"]').first().click();
    await page.locator('.nx-panel-content').getByRole('combobox').selectOption(locale);
    await page.waitForFunction(locale => document.documentElement.lang === locale, locale); await page.locator('.nx-app').waitFor();
    const catalog = JSON.parse(await fs.readFile('public/locales/' + locale + '.json', 'utf8'));
    for (const [id, key] of [['connection','游戏与连接'],['data','网站与数据'],['appearance','客户端外观'],['language','语言与地区'],['configuration','配置与素材'],['advanced','诊断与更新']]) {
      assert.equal(await page.locator('.nx-panel-content [role="tab"][data-section-id="' + id + '"]').first().getAttribute('aria-label'), catalog.messages[key], locale + ': ' + id);
    }
  }
  for (const size of [{ width: 1100, height: 500 }, { width: 880, height: 700 }, { width: 1480, height: 1000 }]) {
    await page.setViewportSize(size);
    for (const collapsed of [false, true]) {
      if (await page.locator('.nx-app').getAttribute('data-collapsed') !== String(collapsed)) await page.locator('.nx-sidebar-collapse').click();
      await page.locator('.nx-search-button').click();
      const input = page.locator('#nx-control-search [data-slot="input-group"]'); await input.waitFor();
      await page.waitForFunction(() => { const field = document.querySelector('#nx-control-search [data-slot="input-group"]')?.getBoundingClientRect(), panel = document.querySelector('#nx-control-search')?.getBoundingClientRect(); return field && panel && field.left >= panel.left && field.right <= panel.right && panel.right <= innerWidth; });
      const geometry = await input.evaluate(input => { const field = input.getBoundingClientRect(), panel = input.closest('#nx-control-search').getBoundingClientRect(); return { fieldLeft: field.left, fieldRight: field.right, panelLeft: panel.left, panelRight: panel.right, viewport: innerWidth }; });
      assert.ok(geometry.fieldLeft >= geometry.panelLeft && geometry.fieldRight <= geometry.panelRight && geometry.panelRight <= geometry.viewport, JSON.stringify({ size, collapsed, geometry }));
      await page.keyboard.press('Escape'); await page.locator('#nx-control-search').waitFor({ state: 'detached' });
    }
  }
  await bridge.perform('login', { loginId: h.db.prepare('SELECT login_id FROM users WHERE id=?').get(user.id).login_id, password: user.password });
  await service.listenIn.command({ action: 'preferences', recognition: false });
  service.hudOutput.configure({ enabled: false });
  const teamAvatar = 'https://profile.shamirocloud.cn/media/avatar/team-fixture';
  const context = await browser.newContext({ viewport: { width: 1100, height: 700 }, locale: 'zh-CN', reducedMotion: 'reduce' });
  await context.addInitScript(({ teamAvatar, version }) => {
    const sync = { phase: 'synced', enabled: true, prompt: false, decidedAt: 1, revision: 1, lastSyncedAt: 1, progress: 1, error: '' };
    window.__teamDesktop = { overlay: false, displays: [], shortcuts: false, cloudSync: { ...sync, localRecovery: [{ id: 'fixture-backup', path: 'C:\\fixture\\legacy', savedAt: 1 }] }, workspaceSync: sync, workspace: { eligible: true, canCreate: false, active: true, phase: 'active', error: '', workspace: { id: 'fixture-team', name: 'Fixture team', code: 'FIXTURE', avatar: teamAvatar, role: 'member', owner: false, passwordEnabled: false, syncEnabled: true, syncReady: true, members: [] } } };
    window.desktop = { kind: 'browser-preview', invoke: async action => action === 'state' ? window.__teamDesktop : action === 'language-state' ? { locale: 'zh-CN', selection: 'zh-CN', recommendation: 'zh-CN', version, needsPrompt: false } : undefined, onState: listener => { window.__teamStateListener = listener; return () => {}; } };
  }, { teamAvatar, version });
  const teamPage = await context.newPage(); teamPage.setDefaultTimeout(15000); teamPage.on('pageerror', error => errors.push(error.message));
  await teamPage.route('https://profile.shamirocloud.cn/media/avatar/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#5577aa"/></svg>' }));
  await teamPage.route('**/api/account', route => { const account = bridge.snapshot(); if (account.user) account.user.avatar = avatarUrl; return route.fulfill({ json: account }); });
  await teamPage.goto('http://127.0.0.1:' + service.port);
  await teamPage.locator('.account-identity-text strong').filter({ hasText: 'Fixture team' }).waitFor();
  assert.equal(await teamPage.locator('.account-identity .workspace-icon img').getAttribute('src'), teamAvatar);
  await teamPage.locator('.account-identity').click();
  await teamPage.waitForFunction(() => document.querySelector('.nx-account-avatar img')?.naturalWidth > 0);
  assert.equal(await teamPage.locator('.nx-account-avatar img').getAttribute('src'), teamAvatar);
  assert.equal(await teamPage.locator('.nx-account-profile strong').innerText(), 'Fixture team');
  const recovery = teamPage.locator('.account-recovery'); assert.equal(await recovery.getAttribute('open'), null);
  assert.equal(await teamPage.getByText('旧版配置的账号归属无法确认，已隔离保留。确认属于自己后，可导入当前个人配置。', { exact: true }).count(), 0);
  await recovery.locator('summary').click(); assert.equal(await recovery.getByRole('button', { name: '恢复配置', exact: true }).isDisabled(), true);
  await teamPage.evaluate(() => { window.__teamDesktop = { ...window.__teamDesktop, workspace: { ...window.__teamDesktop.workspace, active: false, workspace: null } }; window.__teamStateListener(window.__teamDesktop); });
  await teamPage.waitForFunction(avatarUrl => document.querySelector('.nx-account-avatar img')?.getAttribute('src') === avatarUrl && document.querySelector('.account-identity .workspace-icon img')?.getAttribute('src') === avatarUrl, avatarUrl);
  assert.equal(await teamPage.locator('.nx-account-profile strong').innerText(), 'Fixture user');
  assert.equal(await recovery.getByRole('button', { name: '恢复配置', exact: true }).isEnabled(), true);
  await context.close();
  assert.deepEqual(errors, []);
});
