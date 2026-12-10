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
  async function observe(steamid) {
    const payload = ({ name, team }) => ({ name, team, state: { health: 100, money: 800 } });
    await post('/gsi', {
      auth: { token }, provider: { name: 'Focus avatar smoke' },
      map: { name: 'de_mirage', phase: 'live', round: 0, team_ct: { score: 0 }, team_t: { score: 0 } },
      round: { phase: 'freezetime' },
      player: { steamid, ...payload(players.find(player => player.steamId === steamid)) },
      allplayers: Object.fromEntries(players.map(player => [player.steamId, payload(player)])),
    });
  }
  await post('/api/settings', {
    library: { players: players.map(({ team, ...player }) => ({ ...player, realName: '', country: '' })), teams: [] },
    broadcast: { scene: 'game', motion: 'off' },
  }, 'PATCH');
  await post('/api/mode', { mode: 'live' });
  await observe(unbound);
  if (preview) {
    const refresh = setInterval(() => observe(unbound).catch(() => {}), 2000);
    console.log(`Fluent Studio focus avatar preview: ${base}`);
    await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
    clearInterval(refresh);
  } else {
    fs.mkdirSync(artifacts, { recursive: true });
    browser = await chromium.launch();
    const studio = await browser.newPage({ viewport: { width: 1680, height: 1100 } });
    const output = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    for (const page of [studio, output]) page.on('pageerror', error => errors.push(error.message));
    await Promise.all([studio.goto(base), output.goto(`${base}/overlay`)]);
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
    assert.deepEqual(errors, []);
    console.log('Focus avatar smoke passed');
  }
} finally {
  await browser?.close();
  await service.close();
}
