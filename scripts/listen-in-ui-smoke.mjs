// Uses an isolated local match and clearly synthetic acceptance audio.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { startServer } from '../server/index.mjs';
import { createDesktopLanConsole } from '../electron/lan-console.cjs';
import { wav } from '../server/listen-in.mjs';

const show = process.argv.includes('--show'), recognize = process.argv.includes('--recognition');
const directory = path.resolve(show ? '.local/listenin-preview' : '.local/listenin-acceptance'), shots = path.resolve('test-results/listen-in');
fs.mkdirSync(shots, { recursive: true });
let service, vite, browser, lan;
const errors = [];
const chinese = JSON.parse(fs.readFileSync('public/locales/zh-CN.json', 'utf8')).messages;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  const demoIndex = path.join(directory, 'listen-in', crypto.createHash('sha256').update('development').digest('hex').slice(0, 32), 'index.json');
  if (fs.existsSync(demoIndex)) {
    const saved = JSON.parse(fs.readFileSync(demoIndex, 'utf8'));
    fs.writeFileSync(demoIndex, JSON.stringify({ ...saved, clips: [], preferences: { ...saved.preferences, recognition: false } }));
  }
  service = await startServer({ port: show ? 3199 : 0, dataDir: directory, distDir: path.resolve('public') });
  await service.listenIn.command({ action: 'preferences', retentionMinutes: 120 });
  const root = `http://127.0.0.1:${service.port}`;
  const names = ['SPINX', 'TORZSI', 'XERTION', 'XELEx', 'BROLLAN', 'SYCRONE', 'ANALYST'];
  const phrases = ['先等一下，我们一起进攻。', '我这边有两个人，可以过来帮忙。', '收到，我准备好闪光弹了。', '下个回合我们先控制中路。'];
  const ids = Array.from({ length: 14 }, (_, index) => '76561198000000' + String(index + 101));
  const players = ids.map((steamId, index) => ({ steamId, name: names[index % 7] + (index < 7 ? '' : ' · B'), isCoach: index % 7 === 5,
    avatar: '', country: '', realName: '' }));
  const library = { players, teams: ['team-a', 'team-b'].map((id, index) => ({ id, name: index ? 'Team Falcons' : 'G2 Esports', short: index ? 'FLC' : 'G2',
    logo: `/assets/logos/${index ? 'falcons' : 'g2'}.webp`, color: index ? '#146d45' : '#df192e', roster: ids.slice(index * 7, index * 7 + 7) })) };
  const settingsResponse = await fetch(root + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ library,
    teams: { A: { ...library.teams[0], poolId: 'team-a', side: 'CT' }, B: { ...library.teams[1], poolId: 'team-b', side: 'T' } },
    broadcast: { ctColor: '#8dcee7', tColor: '#f3d98d' } }) });
  assert.equal(settingsResponse.status, 200, await settingsResponse.text());
  // Keep synthetic samples outside actual user recordings.
  const clips = [];
  const base = Date.now() - 70000;
  for (let index = 0; index < 24; index++) {
    const person = players[index % 14], samplePath = path.resolve(`.local/listenin-samples/sample-${index % 4}.wav`);
    let pcm;
    if (fs.existsSync(samplePath)) {
      const source = fs.readFileSync(samplePath), inputRate = source.readUInt32LE(24);
      let cursor = 12;
      while (source.toString('ascii', cursor, cursor + 4) !== 'data') cursor += 8 + source.readUInt32LE(cursor + 4) + source.readUInt32LE(cursor + 4) % 2;
      const raw = source.subarray(cursor + 8, cursor + 8 + source.readUInt32LE(cursor + 4));
      const samples = Math.floor(raw.length / 2 * 48000 / inputRate); pcm = Buffer.alloc(samples * 2);
      for (let i = 0; i < samples; i++) pcm.writeInt16LE(raw.readInt16LE(Math.min(raw.length / 2 - 1, Math.floor(i * inputRate / 48000)) * 2), i * 2);
    } else {
      pcm = Buffer.alloc(48000 * 2 * 3);
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 48000 * Math.PI * 2 * (180 + index * 15)) * 8000 * Math.sin(i / 48000 * 8) ** 2), i * 2);
    }
    const id = crypto.randomUUID(), start = base + index * 1700, peaks = [];
    for (let i = 0; i < pcm.length; i += 9600) {
      let peak = 0;
      for (let j = i; j + 1 < Math.min(pcm.length, i + 9600); j += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(j)) / 32768);
      peaks.push(peak);
    }
    fs.writeFileSync(path.join(service.listenIn.directory(), id + '.wav'), wav(pcm));
    service.listenIn.add({ id, start, end: start + pcm.length / 96, bot: index % 14 < 7 ? 'A' : 'B', uid: 'demo-' + person.steamId,
      steamId: person.steamId, teamId: index % 14 < 7 ? 'team-a' : 'team-b', name: person.name, isCoach: person.isCoach, peaks });
    if (!recognize) service.listenIn.recognized({ id, text: phrases[index % 4] });
    clips.push({ id, start, end: start + pcm.length / 96 });
  }
  const proxy = { target: root, configure(instance) { instance.on('proxyReq', req => req.removeHeader('origin')); instance.on('proxyReqWs', req => req.removeHeader('origin')); } };
  vite = await createServer({ logLevel: 'error', server: { port: show ? 5173 : 0, host: '127.0.0.1', ...(!show && { hmr: false }),
    proxy: { '/api': proxy, '/uploads': proxy, '/socket.io': { ...proxy, ws: true } } } });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}`;
  const token = fs.readFileSync(path.join(directory, 'gsi-token'), 'utf8').trim();
  await fetch(root + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    auth: { token }, provider: { appid: 730 }, map: { name: 'de_mirage', round: 11, phase: 'live', team_ct: { score: 7 }, team_t: { score: 4 } },
    round: { phase: 'live' }, phase_countdowns: { phase: 'live', phase_ends_in: '65' }, player: { steamid: ids[0] },
    allplayers: Object.fromEntries([0, 1, 7, 8].map((index, slot) => [ids[index], { name: 'GAME-' + players[index].name, team: slot < 2 ? 'CT' : 'T', observer_slot: slot, state: { health: 100, money: 5000 } }])),
  }) });
  for (const [index, steamId, text] of [[0, ids[0], '下半场加油，一起拿下！'], [1, ids[7], '好枪，下一回合见。'], [2, ids[1], '<img src=x onerror=alert(1)> 这是一条测试聊天']])
    service.chatDisplay.add({ type: 'player_chat', id: 'hlae-demo-chat-' + index, steamId, text });
  lan = createDesktopLanConsole({ uiDir: path.resolve('dist/lan-console'), getService: () => service,
    getAccount: () => null, getReplay: () => null, getUpdatePhase: () => '', readUi: file => {
      try { return fs.readFileSync(path.join(path.resolve('dist/lan-console'), file)); } catch { return null; }
    } });
  browser = await chromium.launch({ headless: !show, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1500, height: 1100 } });
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('[data-language-confirm]').click();
  const onboarding = page.getByRole('dialog', { name: '启用轻量语音识别' });
  if (service.listenIn.state().preferences.recognition === null) {
    await onboarding.waitFor(); await page.screenshot({ path: path.join(shots, '01-recognition-guide.png') });
    await page.getByRole('button', { name: '使用手动剪选' }).click();
  }
  await page.getByRole('button', { name: chinese['局内语音与文字'] }).click();
  await page.locator('.li-phrase').first().waitFor();
  await page.getByLabel('录音保留方式', { exact: true }).selectOption('0');
  await page.locator('.li-retention-settings').getByRole('button', { name: '保存', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.li-record-note')?.textContent.includes('永久保存'));
  assert.equal(service.listenIn.state().retentionMinutes, 0);
  const historyDay = service.listenIn.state().recordingDays.at(-1);
  await page.getByLabel('录音日期', { exact: true }).selectOption(historyDay);
  await page.locator('.li-phrase').first().waitFor();
  await page.getByLabel('录音日期', { exact: true }).selectOption('');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(shots, '02-desktop.png'), fullPage: true });
  const overlay = await context.newPage(); overlay.on('pageerror', error => errors.push(error.message));
  await overlay.goto(url + '/overlay');
  await overlay.addStyleTag({ content: 'html.capture-page, html.capture-page body, html.capture-page #root {background: #262b29!important;}' });
  await overlay.setViewportSize({ width: 1920, height: 1080 });
  await overlay.evaluate(() => { window.__listenCueEvents = []; document.addEventListener('play', event => { if (event.target.dataset?.cue) window.__listenCueEvents.push(event.target.dataset.cue); }, true); });
  assert.equal(await overlay.locator('.listen-in-output').count(), 0);
  await page.getByRole('button', { name: '本机试听', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.li-transport audio')?.currentTime > .1).catch(async error => {
    console.log(JSON.stringify(await page.evaluate(() => { const player = document.querySelector('.li-transport audio'); return { audio: player && { src: player.src, paused: player.paused, state: player.readyState, code: player.error?.code, message: player.error?.message }, error: document.querySelector('.li-error')?.textContent }; })));
    console.log(JSON.stringify(await page.evaluate(async () => { const r = await fetch(document.querySelector('.li-transport audio').src); return { status: r.status, type: r.headers.get('content-type'), body: (await r.text()).slice(0, 200) }; })));
    throw error;
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.li-hud-preview .listen-in-wave line')].some(line => Number(line.getAttribute('y2')) - Number(line.getAttribute('y1')) > 8));
  await page.locator('.li-hud-preview .listen-in-card').screenshot({ path: path.join(shots, '05-listenin-card-frequency.png') });
  const layout = await page.evaluate(async () => {
    const card = document.querySelector('.li-hud-preview .listen-in-card'), logo = card.querySelector('.listen-in-team'), image = logo.querySelector('img'), caption = card.querySelector('.listen-in-caption');
    const source = image.src;
    image.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="4096" height="2048"><rect width="4096" height="2048" fill="white"/></svg>');
    await image.decode();
    const frame = logo.getBoundingClientRect(), graphic = image.getBoundingClientRect(), band = card.querySelector('.listen-in-band').getBoundingClientRect();
    const result = { width: band.width, height: band.height, contained: graphic.left >= frame.left && graphic.top >= frame.top && graphic.right <= frame.right && graphic.bottom <= frame.bottom,
      imageOverflow: getComputedStyle(logo).overflow, teamBackground: getComputedStyle(logo).backgroundColor, captionBackground: getComputedStyle(caption).backgroundColor,
      captionWidth: caption.getBoundingClientRect().width, captionHeight: caption.getBoundingClientRect().height };
    image.src = source; await image.decode(); return result;
  });
  assert.deepEqual({ width: layout.width, height: layout.height, captionWidth: layout.captionWidth, captionHeight: layout.captionHeight }, { width: 270, height: 74, captionWidth: 158, captionHeight: 41 });
  assert.equal(layout.contained, true); assert.equal(layout.imageOverflow, 'hidden');
  assert.notEqual(layout.teamBackground, 'rgba(0, 0, 0, 0)'); assert.notEqual(layout.captionBackground, 'rgba(0, 0, 0, 0)');
  assert.equal(await overlay.locator('.listen-in-output').count(), 0, 'Studio audition must not show or play on the output');
  assert.equal(await overlay.locator('.listen-in-output audio').count(), 0);
  await page.getByRole('button', { name: '暂停试听' }).click();
  // Phrase selection auto-snaps to its actual source range.
  await page.locator('.li-phrase').first().click();
  await page.getByLabel('Listen-in 下方文字').fill('DURING HALFTIME');
  await page.getByRole('button', { name: '播放至浏览器源' }).click();
  await overlay.locator('.listen-in-output[data-phase="enter"]').waitFor();
  const red = page.getByLabel('浏览器源正在播放');
  await red.waitFor();
  const before = await red.evaluate(element => parseFloat(element.style.left));
  await page.waitForTimeout(180);
  assert.ok(await red.evaluate(element => parseFloat(element.style.left)) > before, 'The broadcast playhead advances on the source tracks');
  assert.equal(await red.evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(240, 91, 100)');
  await page.screenshot({ path: path.join(shots, '06-desktop-program-progress.png'), fullPage: true });
  await overlay.waitForFunction(() => document.querySelector('.listen-in-output audio')?.currentTime > .1);
  await overlay.waitForFunction(() => [...document.querySelectorAll('.listen-in-output .listen-in-wave line')].some(line => Number(line.getAttribute('y2')) - Number(line.getAttribute('y1')) > 8));
  await overlay.waitForTimeout(300);
  await overlay.screenshot({ path: path.join(shots, '03-overlay.png') });
  await overlay.locator('.listen-in-output').waitFor({ state: 'detached', timeout: 20000 });
  assert.equal(service.listenIn.state().program, null);
  assert.deepEqual(await overlay.evaluate(() => window.__listenCueEvents), ['connect', 'disconnect']);
  await page.getByRole('tab', { name: '文字', exact: true }).click();
  await page.locator('.chat-message-choice').first().waitFor();
  assert.ok(await page.getByLabel('搜索局内聊天').evaluate(element => element.getBoundingClientRect().width) > 200, 'The search field must retain usable width beside the side filter');
  await page.locator('.chat-message-choice').filter({ hasText: '下半场加油' }).click();
  await page.locator('.chat-message-choice').filter({ hasText: '好枪' }).click();
  assert.equal(await overlay.locator('.chat-display-output').count(), 0, 'Chat selection remains private');
  await page.getByLabel('聊天展示时长').selectOption('0');
  await page.getByRole('button', { name: '展示至浏览器源' }).click();
  await overlay.locator('.chat-display-output[data-phase="enter"]').waitFor();
  const chatStyle = await overlay.locator('.chat-display-output').evaluate(element => ({
    names: [...element.querySelectorAll('strong')].map(name => ({ name: name.textContent, color: getComputedStyle(name).color })),
    text: [...element.querySelectorAll('.chat-display-text')].map(text => getComputedStyle(text).color),
    background: getComputedStyle(element.querySelector('.chat-display-card')).backgroundColor,
    caption: element.querySelector('.listen-in-caption'), animation: getComputedStyle(element.querySelector('.chat-display-card')).animationName,
  }));
  assert.deepEqual(chatStyle.names, [{ name: 'SPINX', color: 'rgb(141, 206, 231)' }, { name: 'SPINX · B', color: 'rgb(243, 217, 141)' }]);
  assert.deepEqual(chatStyle.text, ['rgb(255, 255, 255)', 'rgb(255, 255, 255)']);
  assert.equal(chatStyle.background, 'rgb(16, 33, 77)'); assert.equal(chatStyle.caption, null); assert.equal(chatStyle.animation, 'chat-window-in');
  await overlay.waitForTimeout(420);
  await page.screenshot({ path: path.join(shots, '07-desktop-chat.png'), fullPage: true });
  await overlay.screenshot({ path: path.join(shots, '08-overlay-chat.png') });
  await page.getByRole('button', { name: '收起聊天窗口' }).click();
  await overlay.locator('.chat-display-output[data-phase="exit"]').waitFor();
  await overlay.locator('.chat-display-output').waitFor({ state: 'detached' });
  const address = lan.status().addresses[0]?.address;
  if (address) {
    const connection = await lan.start(address);
    const phone = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    phone.on('pageerror', error => errors.push(error.message));
    await phone.goto(connection.url);
    await phone.locator('[data-language-confirm]').click();
    const pairing = phone.locator('input'); await pairing.fill(connection.code); await phone.getByRole('button', { name: /连接|配对/ }).click();
    await phone.getByRole('button', { name: '语音文字', exact: true }).click();
    await phone.locator('.li-phrase').first().waitFor();
    await phone.getByLabel('录音保留方式', { exact: true }).selectOption('custom');
    await phone.getByLabel('自定义录音保留分钟').fill('720');
    await phone.locator('.li-retention-settings').getByRole('button', { name: '保存', exact: true }).click();
    await phone.waitForFunction(() => document.querySelector('.li-record-note')?.textContent.includes('720'));
    assert.equal(service.listenIn.state().retentionMinutes, 720);
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await phone.screenshot({ path: path.join(shots, '04-mobile.png'), fullPage: true });
    await phone.getByRole('button', { name: '本机试听', exact: true }).click();
    await phone.waitForFunction(() => document.querySelector('.li-transport audio')?.currentTime > .1);
    assert.equal(service.listenIn.state().program, null);
    await phone.getByRole('button', { name: '暂停试听' }).click();
    await phone.getByRole('tab', { name: '文字', exact: true }).click();
    await phone.locator('.chat-message-choice').first().waitFor();
    await phone.locator('.chat-message-choice').filter({ hasText: '好枪' }).click();
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await phone.locator('.chat-hud-preview .chat-display-card').evaluate(element => { const card = element.getBoundingClientRect(), host = element.parentElement.getBoundingClientRect(); return card.left >= host.left && card.right <= host.right; }), true, 'The phone chat preview must stay within its blue card frame');
    await phone.getByLabel('聊天展示时长').selectOption('0');
    await phone.getByRole('button', { name: '展示至浏览器源' }).click();
    await overlay.locator('.chat-display-output').waitFor();
    await phone.screenshot({ path: path.join(shots, '09-mobile-chat.png'), fullPage: true });
    await phone.getByRole('button', { name: '收起聊天窗口' }).click();
    await overlay.locator('.chat-display-output').waitFor({ state: 'detached' });
    await phone.close();
  }
  if (recognize) {
    await service.listenIn.command({ action: 'preferences', recognition: true });
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline && !service.listenIn.state().clips.some(clip => clip.recognition === 'done' && clip.text)) {
      const state = service.listenIn.state();
      if (state.recognition.phase === 'error') throw new Error(state.recognition.error);
      await delay(1000);
    }
    assert.ok(service.listenIn.state().clips.some(clip => clip.recognition === 'done' && clip.text), 'Actual local model must produce a transcript');
    const actual = service.listenIn.state().clips.filter(clip => clip.recognition === 'done' && clip.text).slice(-2);
    console.log(JSON.stringify({ actualRecognition: actual.map(({ name, text }) => ({ name, text })) }));
    await service.listenIn.command({ action: 'preferences', recognition: false });
  }
  assert.deepEqual(errors, []);
  await page.bringToFront();
  console.log(JSON.stringify({ passed: true, desktop: url, screenshots: shots, independentPlayers: 14, privateAudition: true, browserOutput: true, mobile: !!address, autoHide: true, broadcastPlayhead: true, outputCues: true, chatDisplay: true }));
  if (show) {
    console.log('Local preview is open. Ctrl+C closes this isolated test service.');
    await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); browser.once('disconnected', resolve); });
  }
} finally {
  await browser?.close(); await lan?.stop(); await vite?.close(); await service?.close();
}
