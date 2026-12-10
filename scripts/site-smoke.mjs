import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createSite } from '../cloud/site.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = process.env.FLUENT_SITE_SMOKE_OUTPUT || path.join(root, 'site', 'test-results');
fs.mkdirSync(output, { recursive: true });
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-site-browser-'));
const errors = [], calls = [], reports = [];
const policy = { developerQuotaSeconds: 7200, developerPeriodSeconds: 43200, personalCheckinSeconds: 1200 };
const csrf = 'browser-fixture-csrf';
let authenticated = false, checkedIn = false, remaining = 5400, nickname = '<img src=x onerror=alert(1)>', badLogin = true, tier = 'personal';
let replayPublished = false;
let syncEnabled = false, syncDecidedAt = Date.now(), failSyncSetting = true;
const syncState = () => ({ enabled: syncEnabled, decidedAt: syncDecidedAt, revision: 1, updatedAt: Date.UTC(2026, 10, 15, 8), deviceId: 'desktop-demo', clientVersion: '2.5.4', fileCount: 5, totalBytes: 1024 });
const user = () => ({ id: 'browser-fixture', loginId: 'broadcast_demo', email: 'demo@example.test', nickname, tier, tierExpiresAt: null });
function state(extra = {}) {
  return { csrf, authenticated, user: authenticated ? user() : null,
    policy, capabilities: { canvas: tier !== 'personal' },
    usage: authenticated ? { allowed: remaining > 0, unlimited: tier === 'flagship', remainingSeconds: tier === 'flagship' ? null : remaining, totalSeconds: tier === 'flagship' ? null : remaining, prepaidSeconds: remaining, cycleRemainingSeconds: tier === 'developer' ? 3600 : 0, sessionUsedSeconds: 0, resetAt: tier === 'developer' ? Date.UTC(2026, 10, 15, 16) : null, serverNow: Date.now(), leaseId: null } : null,
    checkin: authenticated ? { eligible: tier === 'personal', checkedIn, rewardSeconds: policy.personalCheckinSeconds, receivedSeconds: checkedIn ? policy.personalCheckinSeconds : 0, nextResetAt: Date.UTC(2026, 10, 15, 16), dayKey: '2026-11-15' } : null,
    ...extra };
}
let service, server, browser, debugPage;
try {
  service = createSite({ config: { dataDir: temporary, cookieSecure: false, siteOrigin: 'http://127.0.0.1' }, siteDir: path.join(root, 'site', 'public'), fetchImpl: async () => { throw new Error('Browser smoke must not contact a live API'); } });
  server = await new Promise((resolve) => { const pending = service.app.listen(0, '127.0.0.1', () => resolve(pending)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
  async function context(options = {}) {
    const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 }, ...options });
    await ctx.route('https://shamirocloud.cn/beian.png', (route) => route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') }));
    await ctx.route('**/portal-api/**', async (route) => {
      const request = route.request(), url = new URL(request.url()), method = request.method();
      let body = {}; try { body = request.postDataJSON() || {}; } catch {}
      calls.push({ path: url.pathname, method, body, csrf: request.headers()['x-csrf-token'] });
      const reply = (json, status = 200) => route.fulfill({ status, json });
      if (!['GET', 'HEAD'].includes(method)) assert.equal(request.headers()['x-csrf-token'], csrf, url.pathname + ' must use the CSRF value returned by the session endpoint');
      if (['/portal-api/session', '/portal-api/me', '/portal-api/checkin'].includes(url.pathname) && method === 'GET') return reply(state());
      if (url.pathname === '/portal-api/status') return reply({ ok: true });
      if (url.pathname === '/portal-api/workspace/state') return reply({ eligible: tier !== 'personal', canCreate: tier !== 'personal', workspace: null });
      if (url.pathname === '/portal-api/sync/state') {
        if (method === 'PATCH') {
          if (failSyncSetting) { failSyncSetting = false; return reply({ error: '无法保存同步设置 <b>请重试</b>' }, 503); }
          assert.equal(typeof body.enabled, 'boolean'); syncEnabled = body.enabled; syncDecidedAt = Date.now();
        }
        return reply(syncState());
      }
      if (url.pathname === '/portal-api/plans') return reply({ policy, plans: ['personal', 'professional', 'developer', 'flagship'].map((tier) => ({ tier, name: { personal: '个人版', professional: '专业版', developer: '开发者版', flagship: '旗舰版' }[tier], unlimited: tier === 'flagship', recurringQuotaSeconds: tier === 'developer' ? policy.developerQuotaSeconds : 0, recurringPeriodSeconds: tier === 'developer' ? policy.developerPeriodSeconds : null, canvas: tier !== 'personal', checkinRewardSeconds: tier === 'personal' ? policy.personalCheckinSeconds : 0 })) });
      if (url.pathname === '/portal-api/release') {
        if (url.searchParams.get('channel') === 'replay') {
          return replayPublished ? reply({ version: '2.9.0', packageFormat: 'installer' }) : route.fulfill({ status: 204 });
        }
        return reply({ version: '2.5.2', size: 150000000, packageFormat: 'installer', notes: 'LTS 更新', publishedAt: Date.now() });
      }
      if (url.pathname === '/portal-api/releases/latest') return reply({ payload: { version: '2.5.2', size: 150000000, packageFormat: 'installer' }, signature: 'test-only' });
      if (['register', 'resend', 'forgot', 'reset'].some((action) => url.pathname === '/portal-api/auth/' + action)) {
        if (url.pathname.endsWith('/register')) nickname = body.nickname;
        return reply({ ok: true, message: '演示邮件已发送' });
      }
      if (url.pathname === '/portal-api/auth/verify') {
        if (body.code !== '123456') return reply({ error: '验证码错误，请重试' }, 400);
        authenticated = true; return reply(state({ ok: true }));
      }
      if (url.pathname === '/portal-api/auth/login') {
        if (badLogin) { badLogin = false; return reply({ error: '<b>账号或密码错误</b>' }, 401); }
        authenticated = true; return reply(state({ ok: true }));
      }
      if (url.pathname === '/portal-api/auth/logout') { authenticated = false; return reply(state({ ok: true })); }
      if (url.pathname === '/portal-api/profile') { nickname = body.nickname; return reply(state()); }
      if (url.pathname === '/portal-api/redeem') {
        if (body.code === 'BAD-CODE') return reply({ error: '兑换码无效 <script>test</script>' }, 400);
        remaining += 3600; return reply(state());
      }
      if (url.pathname === '/portal-api/checkin') { const credited = !checkedIn; if (credited) remaining += policy.personalCheckinSeconds; checkedIn = true; return reply(state({ credited })); }
      if (url.pathname === '/portal-api/download') {
        const replay = url.searchParams.get('channel') === 'replay';
        if (replay && !replayPublished) return reply({ error: '副机安装程序暂未发布' }, 404);
        const filename = replay ? 'FluentStudio-Test-Replay-Setup.exe' : 'FluentStudio-Test-Setup.exe';
        return route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'Content-Disposition': `attachment; filename="${filename}"` }, body: Buffer.from('MZ-not-a-real-installer') });
      }
      return reply({ error: 'Unknown browser fixture endpoint ' + url.pathname }, 404);
    });
    ctx.on('page', (page) => { page.on('pageerror', (error) => errors.push(error.message)); page.on('dialog', (dialog) => dialog.dismiss()); });
    return ctx;
  }
  async function noOverflow(page, description) {
    const measurement = await page.evaluate(() => ({ viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth, offenders: [...document.querySelectorAll('body *')].map((element) => ({ tag: element.tagName, class: element.className, x: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right })).filter((item) => item.right > innerWidth + 2 || item.x < -2).slice(0, 15) }));
    assert.ok(measurement.scrollWidth <= measurement.viewport, description + ': ' + JSON.stringify(measurement));
  }
  async function screenshot(page, name, fullPage = false) { await page.screenshot({ path: path.join(output, name), fullPage }); }
  const desktop = await context(), page = await desktop.newPage(); debugPage = page;
  await page.goto(base); await page.locator('.hero-product img').evaluate((image) => image.decode());
  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(500);
  await noOverflow(page, 'Desktop homepage overflow');
  await screenshot(page, 'desktop-hero.png');
  assert.ok(await page.locator('.download-link').count() >= 3);
  for (const element of await page.locator('.download-link').all()) assert.equal(await element.getAttribute('href'), '/portal-api/download');
  const replayDownload = page.getByRole('link', { name: '下载副机 Replay' });
  await page.getByText('副机安装程序暂未发布', { exact: true }).waitFor();
  assert.equal(await replayDownload.isDisabled(), true);
  assert.equal(await replayDownload.getAttribute('href'), null);
  assert.equal(await page.getByText('京ICP备2026059361号-1', { exact: true }).getAttribute('href'), 'https://beian.miit.gov.cn/');
  assert.equal(await page.getByText('京公网安备11010502062960号', { exact: true }).getAttribute('href'), 'https://beian.mps.gov.cn/#/query/webSearch?code=11010502062960');
  assert.equal(await page.locator('.beian-icon').getAttribute('src'), 'https://shamirocloud.cn/beian.png');
  assert.equal(await page.locator('.beian-link').count(), 2);
  await page.waitForFunction(() => document.querySelector('.release-version')?.textContent?.includes('2.5.2'));
  assert.match(await page.locator('.developer-quota').innerText(), /2 小时\s*\/ 12 小时/);
  assert.equal(await page.locator('.plan-checkin').innerText(), '每日签到领取 20 分钟');
  assert.equal(await page.locator('.checkin-visual span').innerText(), '+20');
  // Root's actual scroll animator drives every scene; avoid changing its classes.
  const sceneSnapshots = [];
  for (const progress of [0.05, 0.5, 0.95]) {
    await page.evaluate((fraction) => { const section = document.querySelector('.experience'); window.scrollTo({ top: section.offsetTop + (section.offsetHeight - innerHeight) * fraction, behavior: 'instant' }); }, progress);
    await page.waitForTimeout(900);
    const snapshot = await page.evaluate(() => {
      const scene = document.querySelector('.demo-scene.active'), rect = scene.getBoundingClientRect(), image = scene.querySelector('img');
      return { scene: scene.getAttribute('data-scene'), background: getComputedStyle(document.querySelector('.experience-bg')).transform, caption: document.querySelector('#scene-title').textContent, top: rect.y, height: rect.height, viewportHeight: innerHeight, imageReady: image.complete && image.naturalWidth > 0 };
    });
    sceneSnapshots.push(snapshot);
    await screenshot(page, `desktop-scene-${snapshot.scene}.png`);
    assert.ok(Math.min(snapshot.viewportHeight, snapshot.top + snapshot.height) - Math.max(70, snapshot.top) >= snapshot.height * .85, 'Scene ' + snapshot.scene + ' must actually remain visible in the sticky viewport: ' + JSON.stringify(snapshot));
    assert.equal(snapshot.imageReady, true, 'Scene image must be decoded before presentation');
  }
  assert.deepEqual(sceneSnapshots.map((snapshot) => snapshot.scene), ['0', '1', '2']);
  assert.ok(new Set(sceneSnapshots.map((snapshot) => snapshot.background)).size > 1, 'Scroll must move the background, not only replace captions');
  reports.push({ name: 'scroll-scenes', snapshots: sceneSnapshots });

  // Account dialog checks are below; keep selectors tied to accessible labels.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.locator('.site-header [data-account]').click();
  await page.locator('#account-dialog[open]').waitFor();
  await screenshot(page, 'desktop-account-initial.png');
  reports.push({ name: 'initial-account', content: await page.locator('#account-content').innerText() });

  const dialog = page.locator('#account-dialog'), form = (name) => dialog.locator(`[data-form="${name}"]`);
  await form('login').getByLabel('登录 ID / 邮箱', { exact: true }).fill('broadcast_demo');
  await form('login').getByLabel('密码', { exact: true }).fill('test-password-at-least-12');
  await form('login').getByRole('button', { name: /登录账号/ }).click();
  await page.getByText('<b>账号或密码错误</b>', { exact: true }).waitFor();
  assert.equal(await dialog.locator('#account-message b').count(), 0, 'API error HTML must remain plain text');
  assert.equal(await form('login').getByLabel('登录 ID / 邮箱', { exact: true }).inputValue(), 'broadcast_demo', 'Login failure must retain the typed ID');
  await form('login').getByRole('button', { name: /登录账号/ }).click();
  await dialog.getByRole('tab', { name: '我的时长', exact: true }).waitFor();
  assert.equal(await dialog.locator('.usage-total').innerText(), '01:30:00');
  assert.equal(await dialog.locator('img[src="x"]').count(), 0, 'Profile nickname must not become an image element');
  assert.equal(await dialog.locator('.account-summary strong').innerText(), nickname);
  assert.ok((await dialog.locator('.usage-breakdown').innerText()).includes('01:30:00'), 'Prepaid balance comes from the account response');
  await dialog.getByRole('tab', { name: '个人资料', exact: true }).click();
  const syncSwitch = dialog.getByRole('switch', { name: '个人云同步', exact: true });
  await page.waitForFunction(() => !document.querySelector('#site-cloud-sync [role="switch"]')?.disabled);
  assert.equal(await syncSwitch.getAttribute('aria-checked'), 'false');
  await form('profile').getByLabel('展示昵称', { exact: true }).fill('尚未保存的昵称');
  await syncSwitch.click();
  await page.getByText('无法保存同步设置 <b>请重试</b>', { exact: true }).waitFor();
  assert.equal(await dialog.locator('#account-message b').count(), 0);
  assert.equal(await syncSwitch.getAttribute('aria-checked'), 'false');
  await syncSwitch.click();
  await page.waitForFunction(() => document.querySelector('#site-cloud-sync [role="switch"]')?.getAttribute('aria-checked') === 'true');
  assert.equal(await form('profile').getByLabel('展示昵称', { exact: true }).inputValue(), '尚未保存的昵称', 'Sync toggling must not reset the nickname draft');
  await syncSwitch.click();
  await page.waitForFunction(() => document.querySelector('#site-cloud-sync [role="switch"]')?.getAttribute('aria-checked') === 'false');
  await screenshot(page, 'desktop-profile-sync.png');
  await form('profile').getByLabel('展示昵称', { exact: true }).fill('Demo <Crew>');
  await form('profile').getByRole('button', { name: '保存昵称', exact: true }).click();
  await page.getByText('昵称已更新。', { exact: true }).waitFor();
  assert.equal(await page.locator('.nav-actions [data-account]').innerText(), 'Demo <Crew>');
  await dialog.getByRole('tab', { name: '兑换码', exact: true }).click();
  await form('redeem').getByLabel('兑换码', { exact: true }).fill('BAD-CODE');
  await form('redeem').getByRole('button', { name: /激活兑换码/ }).click();
  await page.getByText('兑换码无效 <script>test</script>', { exact: true }).waitFor();
  assert.equal(await dialog.locator('script').count(), 0);
  assert.equal(await form('redeem').getByLabel('兑换码', { exact: true }).inputValue(), 'BAD-CODE');
  await form('redeem').getByLabel('兑换码', { exact: true }).fill('FLUENT-DEMO-CODE');
  await form('redeem').getByRole('button', { name: /激活兑换码/ }).click();
  await page.getByText('兑换成功，权益已更新。请查收邮件通知。', { exact: true }).waitFor();
  assert.equal(await dialog.locator('.usage-total').innerText(), '02:30:00');
  await dialog.getByRole('button', { name: '每日签到 +20 分钟', exact: true }).click();
  await page.getByText('签到成功，预付时长已到账。', { exact: true }).waitFor();
  assert.equal(await dialog.locator('.usage-total').innerText(), '02:50:00');
  assert.equal(await dialog.getByRole('button', { name: '已领取 · 明天再来', exact: true }).isDisabled(), true);
  assert.match(await dialog.locator('.checkin-card').innerText(), /2026\/11\/16 00:00:00/, 'Next checkin time must show the UTC+8 day boundary');
  await screenshot(page, 'desktop-account-balance.png');
  await dialog.getByRole('button', { name: /刷新权益/ }).click();
  await page.getByText('权益已同步。', { exact: true }).waitFor();
  tier = 'developer';
  await dialog.getByRole('button', { name: /刷新权益/ }).click();
  await dialog.locator('.account-summary').getByText('开发者版', { exact: true }).waitFor();
  assert.ok((await dialog.locator('.usage-breakdown').innerText()).includes('周期：01:00:00'));
  assert.match(await dialog.innerText(), /02:00:00 \/ 12 小时/);
  assert.equal(await dialog.locator('.checkin-card').count(), 0, 'Developer accounts do not offer personal checkin');
  tier = 'professional';
  await dialog.getByRole('button', { name: /刷新权益/ }).click();
  await dialog.locator('.account-summary').getByText('专业版', { exact: true }).waitFor();
  assert.equal(await dialog.getByText('全部功能已解锁', { exact: true }).count(), 1);
  assert.equal(await dialog.getByText('下次重置（北京时间）', { exact: true }).count(), 0, 'Professional prepaid accounts have no recurring reset');
  tier = 'flagship';
  await dialog.getByRole('button', { name: /刷新权益/ }).click();
  await dialog.locator('.account-summary').getByText('旗舰版', { exact: true }).waitFor();
  assert.equal(await dialog.locator('.usage-total').innerText(), '不限时长');
  tier = 'personal';
  await dialog.getByRole('button', { name: '退出网页登录', exact: true }).click();
  await form('login').waitFor();
  await dialog.getByRole('button', { name: '忘记密码？', exact: true }).click();
  await form('forgot').getByLabel('注册邮箱', { exact: true }).fill('demo@example.test');
  await form('forgot').getByRole('button', { name: /发送重置验证码/ }).click();
  await form('reset').waitFor();
  assert.equal(await form('reset').getByLabel('注册邮箱', { exact: true }).inputValue(), 'demo@example.test');
  await form('reset').getByLabel('6 位邮箱验证码', { exact: true }).fill('123456');
  await form('reset').getByLabel('新密码（至少 12 位）', { exact: true }).fill('new-password-at-least-12');
  await form('reset').getByRole('button', { name: /重置密码/ }).click();
  await page.getByText('密码已更新，请重新登录。', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '创建账号', exact: true }).click();
  await form('register').getByLabel('登录 ID', { exact: true }).fill('1bad');
  assert.equal(await form('register').getByLabel('登录 ID', { exact: true }).evaluate((input) => input.checkValidity()), false);
  await form('register').getByLabel('登录 ID', { exact: true }).fill('broadcast_demo');
  assert.equal(await form('register').getByLabel('登录 ID', { exact: true }).evaluate((input) => input.checkValidity()), true, 'The HTML pattern must work with modern UnicodeSets validation');
  await form('register').getByLabel('展示昵称', { exact: true }).fill('演示 <Crew>');
  await form('register').getByLabel('电子邮箱', { exact: true }).fill('demo@example.test');
  await form('register').getByLabel('密码（至少 12 位）', { exact: true }).fill('test-password-at-least-12');
  await form('register').getByRole('button', { name: /注册并发送验证码/ }).click();
  await form('verify').waitFor();
  assert.equal(await form('verify').getByLabel('电子邮箱', { exact: true }).inputValue(), 'demo@example.test');
  await dialog.getByRole('button', { name: '重新发送验证码', exact: true }).click();
  await page.getByText('验证码已提交发送，请留意邮箱。', { exact: true }).waitFor();
  await form('verify').getByLabel('6 位邮箱验证码', { exact: true }).fill('000000');
  await form('verify').getByRole('button', { name: /验证并登录/ }).click();
  await page.getByText('验证码错误，请重试', { exact: true }).waitFor();
  await form('verify').getByLabel('6 位邮箱验证码', { exact: true }).fill('123456');
  await form('verify').getByRole('button', { name: /验证并登录/ }).click();
  await dialog.getByRole('tab', { name: '我的时长', exact: true }).waitFor();
  assert.equal(await dialog.locator('.account-summary strong').innerText(), '演示 <Crew>');
  assert.equal(await page.evaluate(() => Object.keys(localStorage).length + Object.keys(sessionStorage).length), 0, 'Browser auth must not persist credentials in renderer storage');
  await page.getByRole('button', { name: '关闭账号中心', exact: true }).click();
  syncDecidedAt = null;
  await page.locator('.site-header [data-account]').click();
  await dialog.getByRole('heading', { name: '让你的工作台随账号同行。', exact: true }).waitFor();
  assert.equal(await dialog.getByRole('tab').count(), 0, 'Consent uses the same account modal, not a stacked dialog');
  await screenshot(page, 'desktop-sync-consent.png');
  await dialog.getByRole('button', { name: '暂不启用', exact: true }).click();
  await dialog.getByRole('tab', { name: '我的时长', exact: true }).waitFor();
  assert.equal(syncEnabled, false); assert.ok(syncDecidedAt);
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: '关闭账号中心', exact: true }).click();
  await page.locator('.hero .download-link').click();
  const download = await downloadEvent;
  assert.match(download.suggestedFilename(), /Setup\.exe$/); await download.delete();
  replayPublished = true;
  await page.reload();
  await page.getByText('v2.9.0 Replay · Windows x64', { exact: true }).waitFor();
  assert.equal(await replayDownload.getAttribute('href'), '/portal-api/download?channel=replay');
  const replayDownloadEvent = page.waitForEvent('download');
  await replayDownload.click();
  const replayInstaller = await replayDownloadEvent;
  assert.equal(replayInstaller.suggestedFilename(), 'FluentStudio-Test-Replay-Setup.exe');
  await replayInstaller.delete();
  reports.push({ name: 'replay-download', passed: ['unpublished link is disabled', 'published link downloads the Replay installer'] });
  reports.push({ name: 'account-flows', passed: ['login retry', 'nickname escaping/edit', 'balance', 'CDK error/success', 'checkin once', 'refresh', 'logout', 'forgot/reset', 'registration pattern', 'verify error/retry', 'resend', 'CSRF', 'no renderer token storage', 'installer download', 'sync state read and error retry', 'sync toggle preserves nickname draft', 'same-modal consent with persistent decline'] });

  const mobileContext = await context({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mobile = await mobileContext.newPage(); debugPage = mobile; await mobile.goto(base); await mobile.evaluate(() => document.fonts.ready); await mobile.waitForTimeout(400);
  await noOverflow(mobile, 'Mobile homepage overflow'); await screenshot(mobile, 'mobile-hero.png');
  const productBox = await mobile.locator('.hero-product').boundingBox(), actionsBox = await mobile.locator('.hero-actions').boundingBox();
  assert.ok(productBox.y >= actionsBox.y + actionsBox.height, 'Mobile product illustration must not overlap the download/film buttons');
  await mobile.getByRole('button', { name: '展开导航', exact: true }).click();
  assert.equal(await mobile.locator('.menu-toggle').getAttribute('aria-expanded'), 'true');
  await mobile.locator('.site-header nav').getByText('产品体验', { exact: true }).click();
  await mobile.waitForTimeout(700); await noOverflow(mobile, 'Mobile experience overflow'); await screenshot(mobile, 'mobile-experience.png');
  await mobile.locator('.site-header [data-account]').click(); await mobile.locator('#account-dialog[open] .account-tabs').waitFor();
  await noOverflow(mobile, 'Mobile account overflow'); await screenshot(mobile, 'mobile-account.png');
  const accountBox = await mobile.locator('#account-dialog').boundingBox();
  assert.ok(accountBox.x >= 0 && accountBox.x + accountBox.width <= 390 && accountBox.y >= 0 && accountBox.y + accountBox.height <= 844, 'Mobile account dialog must fit inside the screen');
  await mobile.getByRole('tab', { name: '个人资料', exact: true }).click();
  await mobile.waitForFunction(() => !document.querySelector('#site-cloud-sync [role="switch"]')?.disabled);
  await noOverflow(mobile, 'Mobile cloud sync profile overflow'); await screenshot(mobile, 'mobile-profile-sync.png');
  const reducedContext = await context({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const reduced = await reducedContext.newPage(); await reduced.goto(base); await reduced.waitForTimeout(350);
  assert.equal(await reduced.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
  assert.equal(await reduced.locator('.experience-sticky').evaluate((element) => getComputedStyle(element).position), 'relative');
  await noOverflow(reduced, 'Reduced-motion layout overflow');
  await reduced.locator('#experience').scrollIntoViewIfNeeded(); await screenshot(reduced, 'mobile-reduced-motion.png');
  assert.deepEqual(errors, []);
  for (const filename of ['site-failure.json', 'failure.png']) fs.rmSync(path.join(output, filename), { force: true });
  fs.writeFileSync(path.join(output, 'site-report.json'), JSON.stringify({ passed: true, errors, reports, calls }, null, 2));
  console.log(JSON.stringify({ passed: true, output, reports, calls: calls.length, errors }, null, 2));
} catch (error) {
  await debugPage?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  fs.writeFileSync(path.join(output, 'site-failure.json'), JSON.stringify({ error: error.stack, errors, reports, calls }, null, 2));
  throw error;
} finally {
  await browser?.close();
  if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  service?.close(); assert.equal(path.dirname(temporary), os.tmpdir()); fs.rmSync(temporary, { recursive: true, force: true });
}
