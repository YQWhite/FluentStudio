import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const preview = process.argv.includes('--preview');
const artifacts = path.resolve('test-results/focus-avatar');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-focus-avatar-'));
const service = await startServer({ port: preview ? Number(process.env.FLUENT_PREVIEW_PORT || 3312) : 0, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const [unbound, bound] = ['76561198000000001', '76561198000000002'];
const players = [
  { steamId: unbound, name: 'ALPHA', team: 'CT', avatar: '', portrait: '/assets/logos/hunter.webp' },
  { steamId: bound, name: 'BRAVO', team: 'T', avatar: '/assets/logos/niko.webp', portrait: '/assets/logos/monesy.webp' },
  { steamId: '76561198000000003', name: 'CHARLIE', team: 'T', avatar: '', portrait: '' },
];
async function post(route, body, method = 'POST') {
  const response = await fetch(base + route, {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(response.status, 200, await response.text());
}
let browser;
try {
  const token = (await (await fetch(`${base}/api/gsi-config`)).text()).match(/"token" "([a-f0-9]+)"/)?.[1];
  assert(token);
  async function observe(steamid, phase = 'freezetime') {
    const payload = ({ name, team, hp = 100 }) => ({ name, team, state: { health: hp, money: 800 } });
    await post('/gsi', {
      auth: { token }, provider: { name: 'Focus avatar smoke' },
      map: { name: 'de_mirage', phase: 'live', round: 0, team_ct: { score: 0 }, team_t: { score: 0 } },
      round: { phase },
      player: { steamid, ...payload(players.find(player => player.steamId === steamid)) },
      allplayers: Object.fromEntries(players.map(player => [player.steamId, payload(player)])),
    });
  }
  await post('/api/settings', {
    library: { players: players.map(({ team, ...player }) => ({ ...player, realName: '', country: '' })), teams: [] },
    broadcast: { scene: 'game', motion: 'off' },
  }, 'PATCH');
  await post('/api/mode', { mode: 'live' });
  await service.listenIn.command({action:'preferences',recognition:false});
  await observe(unbound);
  if (preview) {
    const refresh = setInterval(() => observe(unbound).catch(() => {}), 2000);
    console.log(`Fluent Studio focus avatar preview: ${base}`);
    await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
    clearInterval(refresh);
  } else {
    fs.mkdirSync(artifacts, { recursive: true });
    browser = await chromium.launch();
    const studio = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1680, height: 1100 } });
    const output = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1920, height: 1080 } });
    const errors = [];
    for (const page of [studio, output]) page.on('pageerror', error => errors.push(error.message));
    await Promise.all([studio.goto(base), output.goto(`${base}/overlay`)]);
    await studio.locator('[data-language-confirm]').click();
    const hide = studio.getByRole('switch', { name: '无头像时自动隐藏默认头像' });
    const sidebar = studio.getByRole('switch', { name: '同时隐藏侧边栏默认头像' });
    const fallback = output.locator('.focus-card .camera-fallback');
    const portrait = output.locator('.focus-card .focus-portrait');
    const roster = id => output.locator(`.player-row[data-steamid="${id}"] .player-portrait`);
    await studio.getByText('在未接入摄像头时显示选手头像', { exact: true }).waitFor();
    assert(await sidebar.isDisabled());
    await fallback.locator('img[src*="player_CT_default"]').waitFor();
    await portrait.waitFor();
    await roster(unbound).waitFor();

    let uploads = 0;
    studio.on('request', request => { if (new URL(request.url()).pathname === '/api/assets' && request.method() === 'POST') uploads++; });
    async function upload(label, color, cancel = false) {
      const buffer = Buffer.from(await studio.evaluate(fill => {
        const canvas = document.createElement('canvas'); canvas.width = 40; canvas.height = 60;
        const context = canvas.getContext('2d'); context.fillStyle = fill; context.fillRect(5, 5, 30, 50);
        return canvas.toDataURL('image/png').split(',')[1];
      }, color), 'base64');
      const before = uploads;
      await studio.getByLabel(`上传${label}`, { exact: true }).setInputFiles({ name: 'default.png', mimeType: 'image/png', buffer });
      const crop = studio.getByRole('dialog', { name: `裁剪${label}` }); await crop.waitFor();
      assert.equal(uploads, before, 'Selecting an image opens crop before any upload');
      await crop.getByRole('button', { name: cancel ? '取消' : '应用裁剪并上传', exact: true }).click();
      await crop.waitFor({ state: 'detached' });
      assert.equal(uploads, before + (cancel ? 0 : 1));
      if (!cancel) return studio.getByAltText(`${label}预览`, { exact: true }).getAttribute('src');
    }
    await upload('CT 默认半身照', '#ee5544', true);
    assert.equal((await (await fetch(base + '/api/settings')).json()).focus.defaultAvatarCT, '');
    const customCT = await upload('CT 默认半身照', '#55aaff');
    const customT = await upload('T 默认半身照', '#ffaa55');
    assert.match(customCT, /^\/uploads\//); assert.notEqual(customCT, customT);
    await fallback.locator(`img[src="${customCT}"]`).waitFor();
    await roster(unbound).and(output.locator(`img[src="${customCT}"]`)).waitFor();
    await studio.reload(); await hide.waitFor();
    assert.equal(await studio.getByAltText('CT 默认半身照预览', { exact: true }).getAttribute('src'), customCT);
    const showAvatar = studio.getByRole('switch', { name: '显示选手头像', exact: true });
    const showBackground = studio.getByRole('switch', { name: '显示头像背景', exact: true });
    await showBackground.click();
    await output.locator('.focus-card .camera-deck[data-show-background="false"] .camera-fallback').waitFor();
    await showAvatar.click(); await fallback.waitFor({ state: 'detached' });
    await portrait.waitFor();
    await showAvatar.click(); await fallback.waitFor();

    await hide.click();
    await fallback.waitFor({ state: 'detached' });
    await portrait.waitFor({ state: 'detached' });
    await roster(unbound).waitFor();
    await output.locator(`.focus-card[data-steamid="${unbound}"] .focus-bar`).waitFor();

    await sidebar.click();
    await roster(unbound).waitFor({ state: 'detached' });
    await roster(bound).waitFor();
    await studio.locator('section').filter({ has: hide }).last().screenshot({ path: path.join(artifacts, '01-controls.png') });
    await output.screenshot({ path: path.join(artifacts, '02-unbound.png') });

    await observe(bound);
    await fallback.locator('img[src$="niko.webp"]').waitFor();
    await portrait.waitFor();
    await observe(unbound);
    await fallback.waitFor({ state: 'detached' });

    await studio.reload();
    await sidebar.waitFor();
    assert.equal(await sidebar.getAttribute('aria-checked'), 'true');
    await hide.click();
    await fallback.waitFor();
    await portrait.waitFor();
    await roster(unbound).waitFor();
    await sidebar.and(studio.locator('button:disabled[aria-checked="false"]')).waitFor();

    await post('/api/settings', { broadcast: { clutch1vN: true, duel1v1: true } }, 'PATCH');
    await observe(unbound, 'live');
    await output.locator('[data-clutch-layout="1vN"]').waitFor();
    const solo = output.locator(`.clutch-player-slot[data-player="${unbound}"][data-active="true"]`);
    await solo.locator(`.camera-fallback img[src="${customCT}"]`).waitFor();
    await hide.click(); await solo.locator('.camera-fallback').waitFor({ state: 'detached' });
    await hide.click(); await solo.locator('.camera-fallback').waitFor();
    players[2].hp = 0;
    await observe(unbound, 'live');
    await output.locator('[data-clutch-layout="1v1"]').waitFor();
    await solo.locator(`.camera-fallback img[src="${customCT}"]`).waitFor();
    const opponent = output.locator(`.clutch-player-slot[data-player="${bound}"][data-active="true"]`);
    await opponent.locator('.camera-fallback img[src$="niko.webp"]').waitFor();
    await hide.click(); await solo.locator('.camera-fallback').waitFor({ state: 'detached' });
    await opponent.locator('.camera-fallback img[src$="niko.webp"]').waitFor();
    await hide.click();
    await post('/api/settings', { broadcast: { clutch1vN: false, duel1v1: false } }, 'PATCH');
    players[0].team = 'T'; players[1].team = 'CT';
    await observe(unbound);
    await fallback.locator(`img[src="${customT}"]`).waitFor();
    await roster(unbound).and(output.locator(`img[src="${customT}"]`)).waitFor();
    await studio.getByRole('button', { name: '清除T 默认半身照', exact: true }).click();
    await fallback.locator('img[src*="player_T_default"]').waitFor();
    await studio.getByRole('button', { name: '清除CT 默认半身照', exact: true }).click();
    players[0].team = 'CT'; players[1].team = 'T'; await observe(unbound);
    await fallback.locator('img[src*="player_CT_default"]').waitFor();
    assert.deepEqual(errors, []);
    console.log('Focus avatar smoke passed: CT/T crop upload/cancel, persisted defaults, side changes, custom identity preservation, all visibility switches, standard/1vN/1v1, clear restores built-ins');
  }
} finally {
  await browser?.close();
  await service.close();
  assert.equal(path.dirname(dataDir), path.resolve(os.tmpdir()));
  assert.ok(path.basename(dataDir).startsWith('fluent-focus-avatar-'));
  fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
