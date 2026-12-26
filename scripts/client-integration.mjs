import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), root = path.resolve(import.meta.dirname, '..');
const argument = name => { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; };
const executable = argument('--exe'), replay = process.argv.includes('--replay');
const output = path.join(root, 'test-results/merge-native'); fs.mkdirSync(output, { recursive: true });
const instance = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-native-merge-'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
fs.writeFileSync(path.join(instance, 'language-preferences.json'), JSON.stringify({ selection: 'zh-CN', confirmedVersion: argument('--version') || pkg.version }));
const reserve = net.createServer(); await new Promise(resolve => reserve.listen(0, '127.0.0.1', resolve)); const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
const env = { ...process.env, FLUENT_PORT: String(port), FLUENT_INSTANCE_DIR: instance, FLUENT_DATA_DIR: path.join(instance, 'data'), FLUENT_BACKGROUND_NETWORK: '0' }; delete env.ELECTRON_RUN_AS_NODE; delete env.FLUENT_EXTERNAL_SERVER; delete env.FLUENT_DEV_URL;
if (replay) env.FLUENT_REPLAY = '1'; else delete env.FLUENT_REPLAY;
let app, page; const errors = [], checks = [];
const record = check => { checks.push(check); console.log(check); };
try {
  app = await electron.launch({ executablePath: executable || require('electron'), args: executable ? ['--start-hidden'] : ['.', '--start-hidden'], cwd: root, env, timeout: 30000 });
  app.process().stderr.on('data', bytes => { const text = bytes.toString(); if (/TypeError|ReferenceError|ERR_MODULE_NOT_FOUND|Cannot find module/.test(text)) errors.push(text.trim()); });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.locator('.nx-app').waitFor({ timeout: 30000 });
  const origin = 'http://127.0.0.1:' + port;
  assert.equal(await page.evaluate(() => window.desktop.kind), 'desktop');
  assert.equal(await page.locator('.nx-window-titlebar').count(), 1);
  assert.equal(await page.locator('.nx-native-window-controls button').count(), 3);
  const state = await fetch(origin + '/api/account').then(response => response.json()); assert.equal(state.user, null); assert.equal('usage' in state, false);
  assert.equal((await fetch(origin + '/api/tournaments')).status, replay ? 404 : 200);
  record('Real Electron preload, single renderer titlebar and guest backend access');
  async function dismissStartup() {
    for (let count = 0; count < 5; count++) {
      const close = page.locator('.gsi-prompt-close:visible').first(), manual = page.getByRole('button', { name: '使用手动剪选', exact: true });
      if (await close.count()) { await close.click(); continue; }
      if (await manual.isVisible()) { if (!(await manual.isDisabled())) await manual.click(); await manual.waitFor({ state: 'hidden' }); continue; }
      await page.waitForTimeout(80);
    }
  }
  await dismissStartup();
  const align = () => page.evaluate(() => ({ sidebar: document.querySelector('.nx-sidebar').getBoundingClientRect().right, separator: document.querySelector('.nx-window-separator').getBoundingClientRect().right, drag: getComputedStyle(document.querySelector('.nx-window-titlebar')).getPropertyValue('-webkit-app-region'), control: getComputedStyle(document.querySelector('.nx-native-window-controls button')).getPropertyValue('-webkit-app-region') }));
  let geometry = await align(); assert.ok(Math.abs(geometry.sidebar - geometry.separator) <= 2); assert.equal(geometry.drag, 'drag'); assert.equal(geometry.control, 'no-drag');
  await page.locator('.nx-sidebar-collapse').click(); await page.waitForFunction(() => document.querySelector('.nx-app').dataset.collapsed === 'true');
  geometry = await align(); assert.ok(Math.abs(geometry.sidebar - geometry.separator) <= 2); await page.waitForFunction(() => getComputedStyle(document.querySelector('.nx-brand-wordmark')).opacity === '0');
  await page.locator('.nx-sidebar-collapse').click();
  record('Titlebar drag region, clickable native buttons and sidebar/brand alignment');
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(window => /^http:\/\/127\.0\.0\.1:\d+\/(?:[?#]|$)/.test(window.webContents.getURL())); window.showInactive(); });
  await page.getByRole('button', { name: '最大化', exact: true }).click();
  await page.getByRole('button', { name: '还原窗口', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.desktop.invoke('state').then(state => state.maximized)), true);
  await page.getByRole('button', { name: '还原窗口', exact: true }).click();
  await page.getByRole('button', { name: '最小化', exact: true }).click();
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isMinimized())), true);
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(window => /^http:\/\/127\.0\.0\.1:\d+\/(?:[?#]|$)/.test(window.webContents.getURL())); window.restore(); window.setBounds({ width: 1480, height: 1000 }); window.hide(); });
  record('Real maximize/restore/minimize IPC and native window state');
  const sections = [];
  async function walkSections(container, path = []) {
    const triggers = container.locator(':scope > .nx-tab-list > [data-section-id]');
    for (const id of await triggers.evaluateAll(nodes => nodes.map(node => node.dataset.sectionId))) {
      const target = container.locator(':scope > .nx-tab-list > [data-section-id="' + id + '"]');
      if (!(await target.isVisible()) || await target.isDisabled()) continue;
      await target.click();
      await page.waitForTimeout(70);
      sections.push([...path, id].join('/'));
      const selected = container.locator(':scope > [role="tabpanel"][data-state="active"]');
      const nested = selected.locator('.nx-section-tabs').first();
      if (path.length < 3 && await nested.count() && await nested.isVisible()) await walkSections(nested, [...path, id]);
    }
  }
  const pages = replay ? ['replay', 'setup'] : ['overview', 'observer', 'replay', 'voice', 'listenin', 'tournament', 'match', 'canvas', 'customize', 'radar', 'output', 'setup', 'workspace'];
  const labels = ['导播工作台','自动导播','击杀回放','语音捕获','局内互动','锦标赛管理','比赛配置','画布编辑','素材与布局','小地图','输出设置','软件设置','团队空间'];
  for (const id of pages) {
    await dismissStartup();
    await page.locator('.nx-navigation button').filter({ hasText: labels[['overview', 'observer', 'replay', 'voice', 'listenin', 'tournament', 'match', 'canvas', 'customize', 'radar', 'output', 'setup', 'workspace'].indexOf(id)] }).click();
    await page.waitForFunction(id => location.hash === '#/' + id, id);
    await page.locator('.nx-panel-content').waitFor();
    await page.locator('.nx-page-loading').waitFor({ state: 'detached' });
    const firstSection = page.locator('.nx-panel-content .nx-section-tabs').first();
    if (await firstSection.count() && await firstSection.isVisible()) await walkSections(firstSection, [id]);
    assert.ok(await page.evaluate(() => document.scrollingElement.scrollHeight <= innerHeight + 1), id + ' does not scroll the window');
    record('Page ' + id);
  }
  if (!replay) {
    await page.locator('.nx-navigation button').filter({ hasText: '导播工作台' }).click();
    await page.getByRole('tab', { name: '播出设置', exact: true }).click();
    const title = page.getByRole('textbox', { name: '主标题', exact: true });
    await title.fill('本地保存检查');
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings') && response.request().method() === 'PATCH' && response.ok());
    await title.blur(); await saved; await page.locator('[data-sonner-toast] [data-title]').getByText('已保存', { exact: true }).waitFor();
    assert.equal((await fetch(origin + '/api/settings').then(response => response.json())).announcement.title, '本地保存检查');
    await page.getByRole('tab', { name: '播出音频', exact: true }).click();
    const duration = page.getByRole('spinbutton', { name: '淡入时长（秒）', exact: true });
    await duration.fill('2.4'); const numericSaved = page.waitForResponse(response => response.url().endsWith('/api/settings') && response.request().method() === 'PATCH' && response.ok()); await duration.blur(); await numericSaved;
    assert.equal((await fetch(origin + '/api/settings').then(response => response.json())).media.fadeInMs, 2400);
    record('Real text and coss number blur commits with persisted values and Sonner feedback');
    await page.locator('.account-identity').click(); await page.getByRole('button', { name: '登录 ShamiroCloud', exact: true }).waitFor(); assert.equal(await page.getByText('登录示例账户', { exact: true }).count(), 0); await page.keyboard.press('Escape');
    record('Account popover exposes real SSO, with no preview identity adapter');
    let current = 'zh-CN';
    for (const locale of ['en-US', 'ja-JP', 'ko-KR', 'ru-RU', 'zh-TW', 'zh-CN']) {
      const catalog = JSON.parse(fs.readFileSync(path.join(root, 'public/locales', current + '.json'))), text = key => catalog.messages[key] || key;
      await page.locator('.nx-navigation').getByRole('button', { name: text('软件设置'), exact: true }).click();
      await page.getByRole('tab', { name: text('语言与地区'), exact: true }).click();
      await page.getByRole('combobox', { name: text('界面显示语言'), exact: true }).selectOption(locale);
      await page.waitForFunction(locale => document.documentElement.lang === locale, locale); await page.locator('.nx-app').waitFor();
      const next = JSON.parse(fs.readFileSync(path.join(root, 'public/locales', locale + '.json'))), translated = key => next.messages[key] || key;
      await page.locator('.nx-navigation').getByRole('button', { name: translated('导播工作台'), exact: true }).waitFor();
      assert.equal(await page.locator('.nx-window-caption').innerText(), translated('软件设置'));
      for (const label of labels) assert.equal(await page.locator('.nx-navigation').getByRole('button', { name: translated(label), exact: true }).count(), 1, locale + ': ' + label);
      await page.locator('.nx-navigation').getByRole('button', { name: translated('导播工作台'), exact: true }).click(); await page.getByRole('tab', { name: translated('播出设置'), exact: true }).click();
      assert.equal(await page.getByRole('textbox', { name: translated('主标题'), exact: true }).inputValue(), '本地保存检查', 'user content is preserved');
      current = locale; record('Runtime language ' + locale);
    }
    const archive = path.join(instance, 'native-export.fluentconfig');
    await app.evaluate(({ dialog }, archive) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: archive }); dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [archive] }); }, archive);
    await page.locator('.nx-navigation').getByRole('button', { name: '软件设置', exact: true }).click();
    await page.getByRole('tab', { name: '配置与素材', exact: true }).click();
    await page.getByRole('button', { name: '导出配置包', exact: true }).click();
    for (let count = 0; count < 100 && !fs.existsSync(archive); count++) await page.waitForTimeout(50);
    assert.ok(fs.existsSync(archive)); assert.equal(fs.readFileSync(archive).subarray(0, 2).toString(), 'PK');
    await fetch(origin + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ announcement: { title: '导入前修改' } }) });
    await page.getByRole('button', { name: '导入配置包', exact: true }).click();
    await page.getByRole('button', { name: '选择配置包', exact: true }).click();
    let restored = false;
    for (let count = 0; count < 100; count++) {
      if ((await fetch(origin + '/api/settings').then(response => response.json())).announcement.title === '本地保存检查') { restored = true; break; }
      await page.waitForTimeout(50);
    }
    assert.equal(restored, true, 'main-process import restores the exported settings');
    record('Native configuration export/import through real IPC, archive worker and filesystem');
  }
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(window => /^http:\/\/127\.0\.0\.1:\d+\/(?:[?#]|$)/.test(window.webContents.getURL())); window.showInactive(); });
  await page.screenshot({ path: path.join(output, replay ? 'replay-initial.png' : 'initial.png') });
  const dialogs = await page.getByRole('dialog').allTextContents();
  fs.writeFileSync(path.join(output, replay ? 'replay-report.json' : 'report.json'), JSON.stringify({ checks, sections, errors, dialogs, title: await page.title(), url: page.url(), executable: executable || 'source-electron' }, null, 2));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, checks, dialogs }));
} catch (error) { if (page) await page.screenshot({ path: path.join(output, replay ? 'replay-failure.png' : 'failure.png'), timeout: 5000 }).catch(() => {}); fs.writeFileSync(path.join(output, replay ? 'replay-failure.json' : 'failure.json'), JSON.stringify({ error: error.message, errors, checks }, null, 2)); throw error; }
finally { if (app) await app.close().catch(() => {}); assert.equal(path.dirname(instance), os.tmpdir()); fs.rmSync(instance, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
