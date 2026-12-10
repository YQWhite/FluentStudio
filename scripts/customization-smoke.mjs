import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer as createViteServer } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-customization-'));
const alpha = '76561198000000001', beta = '76561198000000002', newcomer = '76561198000000003';
let service, vite, browser;
const errors = [];
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  async function request(route, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await fetch(target + route, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;
  }
  const profile = { steamId: alpha, name: 'Alpha saved', realName: 'Do not change real name', country: 'HK', avatar: '/assets/logos/player_CT_default.png', portrait: '', cameraUrl: 'https://vdo.ninja/?view=retained-camera', cameraEnabled: false, lastSeenName: 'Alpha historical' };
  const initialLibrary = await request('/api/library', { players: [profile, { steamId: beta, name: 'Beta saved', realName: '', country: '', avatar: '/assets/logos/player_T_default.png', portrait: '' }], teams: [{ id: 'team-customization', name: 'Customization Team', short: 'CSTM', color: '#aadd88', logo: '', roster: [alpha, beta] }] }, 'PUT');
  const oldProfile = initialLibrary.players.find((entry) => entry.steamId === alpha);
  await request('/api/settings', { players: { [alpha]: { name: 'Alpha legacy', avatar: '/assets/logos/g2.webp' } }, teams: { A: { roster: [alpha], poolId: 'team-customization' }, B: { roster: [beta] } } }, 'PATCH');
  const gsiConfig = await (await fetch(target + '/api/gsi-config')).text();
  const token = /"token" "([a-f0-9]+)"/.exec(gsiConfig)[1];
  async function sendGsi(observed = alpha, reverseSides = false, phase = 'live') {
    const player = (id, i) => ({ name: i ? 'Beta live' : 'Alpha live', team: (i === 0) !== reverseSides ? 'CT' : 'T', observer_slot: i, position: `${i * 200},0,0`, state: { health: 100, armor: 100, money: 3000, helmet: true }, match_stats: { kills: 7, deaths: 3, assists: 1 }, weapons: { weapon_0: { name: 'weapon_ak47', type: 'Rifle', state: 'active', ammo_clip: 20, ammo_reserve: 60 } } });
    const players = { [alpha]: player(alpha, 0), [beta]: player(beta, 1) };
    const response = await fetch(target + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auth: { token }, provider: { name: 'Counter-Strike 2', appid: 730 }, map: { name: 'de_mirage', phase: 'live', round: 7, team_ct: { score: 5, name: 'CT' }, team_t: { score: 4, name: 'T' } }, round: { phase: 'live' }, phase_countdowns: { phase, phase_ends_in: 30 }, player: { steamid: observed, ...players[observed] }, allplayers: players }) });
    assert.equal(response.status, 200, await response.text());
  }
  await sendGsi();
  const proxy = { target, configure(instance) { instance.on('proxyReq', (req) => req.removeHeader('origin')); instance.on('proxyReqWs', (req) => req.removeHeader('origin')); } };
  vite = await createViteServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, hmr: false, proxy: { '/api': proxy, '/uploads': proxy, '/gsi': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen(); const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const studio = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  studio.on('pageerror', (error) => errors.push(error.message));
  let accountTier = 'personal';
  await studio.route('**/api/account', (route) => route.fulfill({ json: { user: { id: 'customization-user', loginId: 'caster', nickname: 'Customization Caster', email: 'caster@example.test', tier: accountTier }, usage: { allowed: true, unlimited: accountTier === 'flagship', remainingSeconds: 3000, totalSeconds: 3000, sessionUsedSeconds: 0 }, policy: {}, usageEnabled: true, cloudConfigured: true, development: false } }));
  await studio.addInitScript(() => {
    window.__customizationDirty = []; window.__customizationEvents = [];
    window.addEventListener('fluent-customization-dirty', (event) => window.__customizationDirty.push(event.detail));
    for (const type of ['fluent-open-customization', 'fluent-customization-ready', 'fluent-customization-target']) window.addEventListener(type, (event) => window.__customizationEvents.push({ type, detail: event.detail }));
  });
  await studio.goto(base);
  await studio.locator('.sidebar nav button').filter({ hasText: 'CUSTOMIZATION' }).click();
  await studio.getByTestId('customization-page').waitFor();
  await studio.getByRole('textbox', { name: '搜索选手素材' }).fill(beta);
  assert.equal(await studio.locator('.customization-player').count(), 1);
  assert.equal(await studio.locator('.customization-player').getAttribute('data-steamid'), beta);
  await studio.getByRole('textbox', { name: '搜索选手素材' }).fill('');
  await studio.getByRole('button', { name: '当前比赛', exact: true }).click();
  assert.equal(await studio.locator('.customization-player').count(), 2);
  await studio.getByRole('button', { name: '全部选手', exact: true }).click();
  await studio.locator(`.customization-player[data-steamid="${alpha}"]`).click();
  assert.equal(await studio.getByRole('textbox', { name: '自定义选手显示名' }).inputValue(), 'Alpha legacy');
  assert.match(await studio.getByAltText('当前选手头像').getAttribute('src'), /g2\.webp$/);
  await studio.getByRole('textbox', { name: '自定义选手显示名' }).fill('Unsaved Alpha');
  await studio.locator('.sidebar nav button').filter({ hasText: 'OVERVIEW' }).click();
  assert.equal(await studio.getByTestId('customization-page').count(), 1, 'Dirty customization blocks navigation');
  await studio.getByRole('button', { name: '取消修改', exact: true }).click();
  assert.equal(await studio.getByRole('textbox', { name: '自定义选手显示名' }).inputValue(), 'Alpha legacy');
  const imageBytes = async (color) => Buffer.from(await studio.evaluate((fill) => {
    const canvas = document.createElement('canvas'); canvas.width = 24; canvas.height = 32;
    const context = canvas.getContext('2d'); context.fillStyle = fill; context.fillRect(2, 2, 20, 28);
    return canvas.toDataURL('image/png').split(',')[1];
  }, color), 'base64');
  async function upload(label, bytes) {
    await studio.getByLabel(`上传${label}`, { exact: true }).setInputFiles({ name: label + '.png', mimeType: 'image/png', buffer: bytes });
    const crop = studio.getByRole('dialog', { name: `裁剪${label}` }); await crop.waitFor();
    await crop.getByRole('button', { name: '应用裁剪并上传' }).click();
    await crop.waitFor({ state: 'detached' });
    await studio.getByAltText(`${label}预览`).waitFor();
    return studio.getByAltText(`${label}预览`).getAttribute('src');
  }
  const portrait = await upload('绑定半身立绘', await imageBytes('#56b8e8'));
  await studio.getByRole('button', { name: '保存选手素材', exact: true }).click();
  await studio.getByText('素材已按 SteamID64 保存，节目画面会自动更新。', { exact: true }).waitFor();
  assert.equal(await studio.getByRole('textbox', { name: '自定义选手显示名' }).inputValue(), 'Alpha legacy', 'Saving only portrait preserves the unrelated effective legacy name');
  assert.match(await studio.getByAltText('当前选手头像').getAttribute('src'), /g2\.webp$/, 'Saving only portrait preserves the unrelated effective legacy avatar');
  const portraitOnly = await request('/api/settings');
  assert.equal(portraitOnly.players[alpha].name, 'Alpha legacy'); assert.match(portraitOnly.players[alpha].avatar, /g2\.webp$/);
  const avatar = await upload('绑定头像', await imageBytes('#dfff00'));
  assert.match(avatar, /^\/uploads\//); assert.match(portrait, /^\/uploads\//); assert.notEqual(avatar, portrait);
  assert.equal((await request('/api/settings')).library.players.find((player) => player.steamId === alpha).avatar, oldProfile.avatar, 'Uploading alone does not persist the profile');
  await studio.getByRole('textbox', { name: '自定义选手显示名' }).fill('Alpha Customized');
  await studio.getByRole('button', { name: '保存选手素材', exact: true }).click();
  await studio.getByText('素材已按 SteamID64 保存，节目画面会自动更新。', { exact: true }).waitFor();
  const saved = await request('/api/settings'), stored = saved.library.players.find((entry) => entry.steamId === alpha);
  assert.equal(stored.name, 'Alpha Customized'); assert.equal(stored.avatar, avatar); assert.equal(stored.portrait, portrait);
  for (const key of ['realName', 'country', 'cameraUrl', 'cameraEnabled', 'lastSeenName']) assert.deepEqual(stored[key], oldProfile[key], `Saving assets changed ${key}`);
  assert.deepEqual(saved.library.teams[0].roster, [alpha, beta]); assert.deepEqual(saved.teams.A.roster, [alpha]); assert.deepEqual(saved.teams.B.roster, [beta]);
  assert.equal(saved.players[alpha]?.avatar, undefined); assert.equal(saved.players[alpha]?.name, undefined);
  assert.ok(await studio.evaluate(() => window.__customizationDirty.includes(true))); assert.equal(await studio.evaluate(() => window.__customizationDirty.at(-1)), false);
  assert.equal(await studio.getByRole('button', { name: '打开画布编辑', exact: true }).count(), 0, 'Personal accounts can customize player assets while canvas remains restricted');
  assert.equal(await studio.locator('.sidebar nav button').filter({hasText:'CANVAS EDITOR'}).isDisabled(),true);
  for (const tier of ['professional','developer','flagship']) {
    accountTier = tier;
    await studio.getByRole('button', { name: '打开画布编辑', exact: true }).waitFor();
    await studio.waitForFunction(() => ![...document.querySelectorAll('.sidebar nav button')].find(node => node.textContent.includes('CANVAS EDITOR'))?.disabled);
    assert.equal(await studio.locator('.sidebar nav button').filter({hasText:'CANVAS EDITOR'}).isDisabled(),false,`${tier} unlocks the canvas navigation`);
  }
  accountTier = 'personal';
  await studio.getByRole('button', { name: '打开画布编辑', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await studio.locator('.sidebar nav button').filter({hasText:'CANVAS EDITOR'}).isDisabled(),true);
  await sendGsi(); // Refresh the live packet after the asset/role form interactions so the engine is connected.
  const output = await browser.newPage({ viewport: { width: 1920, height: 1080 } }); output.on('pageerror', (error) => errors.push(error.message));
  await output.goto(base + '/overlay');
  await output.waitForFunction(({ id, avatar, portrait }) => document.querySelector(`.player-row[data-steamid="${id}"] .player-portrait`)?.getAttribute('src') === avatar && document.querySelector('.focus-card .camera-view-avatar')?.getAttribute('src') === avatar && document.querySelector('.focus-portrait')?.getAttribute('src') === portrait, { id: alpha, avatar, portrait });
  await sendGsi(beta, true);
  await output.waitForFunction((id) => document.querySelector('.focus-card')?.getAttribute('data-steamid') === id, beta);
  assert.equal(await output.locator(`.player-row[data-steamid="${alpha}"] .player-portrait`).getAttribute('src'), avatar, 'Roster avatar follows SteamID through side changes');
  assert.equal(await output.locator('.focus-portrait').count(), 0, 'Different observed player does not inherit Alpha portrait');
  await sendGsi(alpha, true);
  await output.waitForFunction((portrait) => document.querySelector('.focus-portrait')?.getAttribute('src') === portrait, portrait);
  await sendGsi(alpha, true, 'timeout_t');
  await output.waitForFunction(({ id, avatar }) => document.querySelector(`.equipment-row[data-steamid="${id}"] .equipment-identity img`)?.getAttribute('src') === avatar, { id: alpha, avatar });
  await request('/api/settings', { broadcast: { scene: 'lineup' } }, 'PATCH');
  await output.waitForFunction(({ id, avatar }) => document.querySelector(`.lineup-players [data-steamid="${id}"] img`)?.getAttribute('src') === avatar, { id: alpha, avatar });
  await studio.evaluate((id) => window.dispatchEvent(new CustomEvent('fluent-customization-target', { detail: { steamId: id, section: 'portrait' } })), beta);
  await studio.waitForFunction((id) => document.querySelector('.customization-identity code')?.textContent === id, beta);
  await studio.getByRole('textbox', { name: '指定 SteamID64' }).fill(newcomer);
  await studio.getByRole('button', { name: '打开素材档案' }).click();
  await studio.getByRole('textbox', { name: '自定义选手显示名' }).fill('New asset profile');
  await studio.getByRole('button', { name: '保存选手素材', exact: true }).click();
  await studio.getByText('素材已按 SteamID64 保存，节目画面会自动更新。', { exact: true }).waitFor();
  assert.equal((await request('/api/settings')).library.players.find((entry) => entry.steamId === newcomer).name, 'New asset profile');
  await studio.locator('.sidebar nav button').filter({ hasText: 'OVERVIEW' }).click();
  await studio.getByTestId('customization-page').waitFor({ state: 'detached' });
  await studio.evaluate((id) => window.dispatchEvent(new CustomEvent('fluent-open-customization', { detail: { steamId: id, section: 'portrait' } })), beta);
  await studio.waitForFunction((id) => document.querySelector('.customization-identity code')?.textContent === id, beta, { timeout: 3000 }).catch(async (issue) => { console.error(JSON.stringify(await studio.evaluate(() => ({ events: window.__customizationEvents, dirty: window.__customizationDirty, selected: document.querySelector('.customization-identity code')?.textContent, page: !!document.querySelector('.customization-page'), toast: document.querySelector('.toast')?.textContent })))); throw issue; });
  await studio.locator(`.customization-player[data-steamid="${alpha}"]`).click();
  fs.mkdirSync('test-results/customization', { recursive: true }); await studio.screenshot({ path: 'test-results/customization/settings.png', fullPage: true });
  await studio.setViewportSize({ width: 1000, height: 1100 });
  assert.ok(await studio.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Customization page must fit a 1000px studio without horizontal overflow');
  const cardPadding = await studio.locator('.customization-editor > .card').evaluate((node) => getComputedStyle(node).paddingLeft);
  assert.equal(cardPadding, '23px');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, headless: true, actualGameWrites: 0, tested: ['SteamID search/live roster/target event', 'draft save/cancel/navigation guard', 'real PNG crop+avatar/portrait upload', 'shared library/camera/roster preservation', 'partial saves preserve unrelated legacy overrides', 'explicit legacy avatar/name replacement', 'all paid tiers unlock canvas link and navigation; personal remains restricted', 'GSI observed player and side switching', 'roster/focus/timeout/lineup avatar reuse', 'new SteamID profile', 'navigation target ready handshake', '1000px responsive layout'], screenshot: 'test-results/customization/settings.png' }));
} finally {
  await browser?.close(); await vite?.close(); await service?.close(); fs.rmSync(directory, { recursive: true, force: true });
}
