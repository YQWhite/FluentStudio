// Isolated UI acceptance with the real controller and synthetic SDK responses.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer as createViteServer } from 'vite';
import { startServer } from '../server/index.mjs';
import { createVoiceController } from '../electron/voice-controller.cjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-voice-ui-'));
const output = path.resolve('test-results/voice'); fs.mkdirSync(output, { recursive: true });
const id = n => '765611980000000' + String(n).padStart(2, '0');
let service, vite, browser, controller, page, snapshot, closed = false;
const rooms = new Map(), errors = [];
const fixtureTimer = setInterval(emit, 100);
const tracks = side => Array.from({ length: 7 }, (_, i) => ({ uid: `member-${side}-${i}`, rtc: String(1001 + i),
  name: i === 5 ? `${side} 队教练` : i === 6 ? `${side} 频道成员 7` : `${side} 选手 ${i + 1}`,
  inChannel: true, connected: true, published: true, micMuted: i === 1 ? true : false,
  speaking: i === 0 || i === 5, volume: .15 }));
function emit() { snapshot?.(Object.fromEntries([...rooms.keys()].map(side => [side, { state: 'connected', tracks: tracks(side) }]))); }
function desktopState() { return { overlay: false, shortcuts: false, displays: [], voice: controller?.state() }; }
function notify() {
  if (page && !closed) void page.evaluate(value => window.dispatchEvent(new CustomEvent('voice-desktop-state', { detail: value })), desktopState()).catch(() => {});
}
async function shot(name) {
  await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
  await page.screenshot({ path: path.join(output, name), fullPage: true });
}
try {
  service = await startServer({ port: 0, dataDir: path.join(directory, 'service') });
  const target = `http://127.0.0.1:${service.port}`;
  const players = Array.from({ length: 12 }, (_, i) => ({ steamId: id(i + 1), name: i === 5 || i === 11 ? `教练 ${i < 6 ? 'A' : 'B'}` : `选手 ${i + 1}`,
    isCoach: i === 5 || i === 11, avatar: '', country: '', realName: '' }));
  const library = { players, teams: ['A', 'B'].map((side, index) => ({ id: 'team-' + side.toLowerCase(), name: side === 'A' ? 'Team Vitality' : 'Natus Vincere', short: side === 'A' ? 'VIT' : 'NAVI',
    logo: `/assets/logos/${side === 'A' ? 'vitality' : 'navi'}.webp`, color: side === 'A' ? '#dfff00' : '#ebd243', roster: players.slice(index * 6, index * 6 + 6).map(player => player.steamId) })) };
  const response = await fetch(target + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ library,
    teams: { A: { ...library.teams[0], poolId: 'team-a' }, B: { ...library.teams[1], poolId: 'team-b' } }, broadcast: { motion: 'off' } }) });
  assert.equal(response.status, 200);
  controller = createVoiceController({ directory: path.join(directory, 'voice'), settings: service.getSettings,
    identity: () => 'voice-test', onActivity: service.setVoiceBots, notify,
    runtime: { state: () => ({ phase: 'ready', progress: 1, error: '' }), install: async () => {}, binary: () => 'fixture', assets: () => 'fixture', cancel() {} },
    workerFactory({ onSnapshot }) {
      snapshot = onSnapshot;
      return { async call(action, side, data) {
        if (action === 'login') return { account: { uid: 'bot-' + side, name: 'Fluent · ' + side }, credentials: {} };
        if (action === 'areas') return [{ id: 'area-tournament', name: '赛事训练与转播' }, { id: 'area-scrim', name: '战队训练室' }];
        if (action === 'channels') return [{ id: 'channel-a', name: '比赛语音 / Vitality' }, { id: 'channel-b', name: '比赛语音 / NAVI' }, { id: 'channel-lobby', name: '导播 / 赛事大厅' }];
        if (action === 'join') { rooms.set(side, data.channel); setTimeout(emit, 60); }
        if (action === 'leave' || action === 'logout') rooms.delete(side);
        return {};
      }, async close() {} };
    } });
  const proxy = { target, configure(instance) { instance.on('proxyReq', req => req.removeHeader('origin')); instance.on('proxyReqWs', req => req.removeHeader('origin')); } };
  vite = await createViteServer({ logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false,
    proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1480, height: 1000 } });
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/api/account', route => route.fulfill({ json: { user: { id: 'voice-test', nickname: '演示导播', tier: 'flagship' }, usage: { allowed: true, unlimited: true }, usageEnabled: true } }));
  await page.exposeFunction('__voiceDesktop', async (action, data) => {
    if (action === 'state') return desktopState();
    if (action === 'gsi-scan') return { supported: true, promptRequired: false, candidates: [], selectedId: null, issues: [] };
    if (action !== 'voice') return desktopState();
    if (data.action === 'gsi-players') return [{ steamId: id(20), name: 'GSI 游戏名称', side: 'CT' }, { steamId: id(1), name: '与选手池不同的游戏名', side: 'CT' }];
    const value = await controller.invoke(data.action, data); notify(); return value;
  });
  await page.addInitScript(() => {
    window.desktop = { invoke: (action, data) => window.__voiceDesktop(action, data), onState: callback => {
      const listener = event => callback(event.detail); window.addEventListener('voice-desktop-state', listener);
      return () => window.removeEventListener('voice-desktop-state', listener);
    } };
  });
  const url = `http://127.0.0.1:${vite.httpServer.address().port}`;
  await page.goto(url);
  await page.getByRole('button', { name: '语音捕获' }).click();
  await page.getByRole('heading', { name: '登录 OOPZ BOT' }).waitFor();
  await shot('01-login.png');
  await page.getByLabel('OOPZ 手机号').fill('13800000000');
  await page.getByLabel('OOPZ 密码').fill('synthetic-test-only');
  await page.getByRole('button', { name: '登录并配置频道' }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button', { name: /Team Vitality.*比赛队伍 A/ }).click();
  await page.screenshot({ path: path.join(output, '02-team-dialog.png') });
  await page.getByRole('button', { name: '下一步 · 选择频道' }).click();
  await page.getByRole('button', { name: '赛事训练与转播' }).click();
  await page.getByRole('button', { name: '比赛语音 / Vitality' }).click();
  await page.screenshot({ path: path.join(output, '03-channel-dialog.png') });
  await page.getByRole('button', { name: '加入并监听' }).click();
  await page.getByLabel('A 选手 1 选手或教练').waitFor();
  assert.equal(await page.locator('.voice-member').count(), 7);
  await page.getByLabel('A 选手 1 选手或教练').selectOption(id(1));
  await page.waitForFunction(() => document.querySelector('input[aria-label="A 选手 1 SteamID64"]').value === '76561198000000001');
  await page.getByLabel('A 队教练 选手或教练').selectOption(id(6));
  await page.getByLabel('A 选手 2 选手或教练').selectOption(id(20));
  await page.getByLabel('A 频道成员 7 SteamID64').fill(id(19));
  await page.getByLabel('保存 A 频道成员 7 的绑定').click();
  await page.waitForFunction(() => document.querySelector('button[aria-label="保存 A 频道成员 7 的绑定"]').disabled);
  assert.equal(controller.state().bots[0].bindings.length, 4);
  emit();
  await page.waitForTimeout(180);
  await shot('04-member-bindings.png');
  await page.setViewportSize({ width: 1100, height: 820 });
  await shot('05-members-1100.png');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false, 'The page must not overflow horizontally');
  await page.setViewportSize({ width: 1480, height: 1000 });
  await page.getByRole('button', { name: /连接 BOT 2/ }).click();
  await page.getByLabel('OOPZ 手机号').fill('13900000000');
  await page.getByLabel('OOPZ 密码').fill('synthetic-test-only');
  await page.getByRole('button', { name: '登录并配置频道' }).click();
  await page.getByRole('button', { name: /Natus Vincere.*比赛队伍 B/ }).click();
  await page.getByRole('button', { name: '下一步 · 选择频道' }).click();
  await page.getByRole('button', { name: '赛事训练与转播' }).click();
  await page.getByRole('button', { name: '比赛语音 / NAVI' }).click();
  await page.getByRole('button', { name: '加入并监听' }).click();
  await page.getByLabel('B 选手 1 选手或教练').selectOption(id(7));
  emit();
  await page.waitForTimeout(180);
  await shot('06-two-bots.png');
  assert.equal(controller.state().bots[0].bindings[0].steamId, id(1));
  assert.equal(controller.state().bots[1].bindings[0].steamId, id(7));
  // Exercise the actual output renderer with a paused GSI frame and coach pool profile.
  const overlay = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await overlay.route('**/api/account', route => route.fulfill({ json: { user: { id: 'voice-test', tier: 'flagship' }, usage: { allowed: true }, usageEnabled: true } }));
  const token = fs.readFileSync(path.join(directory, 'service/gsi-token'), 'utf8');
  const allplayers = Object.fromEntries(players.map((player, index) => [player.steamId, { name: player.name, team: index < 6 ? 'CT' : 'T',
    observer_slot: player.isCoach ? -1 : index < 6 ? index : index - 1, state: { health: 100, armor: 100, money: 5000, equip_value: 5000 }, match_stats: { kills: 1, deaths: 0, assists: 0 }, weapons: {} }]));
  await fetch(target + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auth: { token }, provider: { appid: 730 },
    map: { name: 'de_mirage', phase: 'live', round: 10, team_ct: { score: 5, timeouts_remaining: 2 }, team_t: { score: 5, timeouts_remaining: 3 } },
    round: { phase: 'freezetime' }, phase_countdowns: { phase: 'timeout_ct', phase_ends_in: '40' }, player: { steamid: id(1) }, allplayers }) });
  emit();
  await overlay.goto(url + '/overlay');
  await overlay.addStyleTag({ content: 'html.capture-page,html.capture-page body,html.capture-page #root{background:#162330!important}' });
  await overlay.locator('.coach-label.left strong').waitFor();
  assert.equal(await overlay.locator('.coach-label.left strong').innerText(), '教练 A');
  await overlay.locator('.coach-label.left .voice-state[data-speaking="true"]').waitFor();
  await overlay.locator(`.equipment-row[data-steamid="${id(1)}"] .voice-state[data-speaking="true"]`).waitFor();
  assert.equal(await overlay.locator('.equipment-row').count(), 10);
  await overlay.waitForTimeout(650);
  await overlay.screenshot({ path: path.join(output, '07-pause-speaking.png') });
  rooms.delete('A'); snapshot({ A: { state: 'disconnected', tracks: [] }, B: { state: 'connected', tracks: tracks('B') } });
  await overlay.locator('.coach-label.left .voice-state[data-speaking="false"]').waitFor();
  await overlay.close();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, membersPerRoom: 7, bothBots: true, coachBinding: true, manualSteamId: true, gsiSelection: true, screenshots: output }));
} finally {
  clearInterval(fixtureTimer);
  closed = true; await browser?.close(); await controller?.close(); await vite?.close(); await service?.close();
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
