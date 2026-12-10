import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'site', 'test-results');
fs.mkdirSync(output, { recursive: true });
const origin = 'https://fluent.shamirocloud.cn';
const errors = [], failed = [], resources = new Map(), forbidden = [], report = {};
let browser;
try {
  browser = await chromium.launch({ headless: true });
  async function context(viewport) {
    const value = await browser.newContext({ viewport, locale: 'zh-CN' });
    // A hard guard protects production even if a future UI button changes its
    // behaviour. This audit permits only reads and anonymous-session issuance.
    await value.route('**/*', (route) => {
      if (!['GET', 'HEAD'].includes(route.request().method())) {
        forbidden.push({ method: route.request().method(), path: new URL(route.request().url()).pathname });
        return route.abort();
      }
      return route.continue();
    });
    value.on('page', (page) => {
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (entry) => { if (entry.type() === 'error') errors.push(entry.text()); });
      page.on('requestfailed', (request) => { if (request.failure()?.errorText !== 'net::ERR_ABORTED') failed.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }); });
      page.on('response', (response) => { const url = new URL(response.url()); resources.set(url.origin + url.pathname, response.status()); });
    });
    return value;
  }
  async function json(request, route) { const response = await request.get(origin + route); assert.equal(response.status(), 200, route); return response.json(); }
  const desktop = await context({ width: 1440, height: 1000 });
  report.health = await json(desktop.request, '/healthz'); assert.equal(report.health.version, '2.5.2');
  const plans = await json(desktop.request, '/portal-api/plans');
  report.policy = plans.policy;
  assert.equal(plans.policy.developerQuotaSeconds, 3600);
  assert.equal(plans.policy.developerPeriodSeconds, 86400);
  assert.equal(plans.policy.personalCheckinSeconds, 1800);
  const anonymous = await json(desktop.request, '/portal-api/session');
  assert.equal(anonymous.authenticated, false); assert.equal(anonymous.user, null);
  assert.ok(typeof anonymous.csrf === 'string' && anonymous.csrf.length >= 32);
  report.anonymousSession = { authenticated: anonymous.authenticated, csrfPresent: true, csrfLength: anonymous.csrf.length };
  const cookie = (await desktop.cookies()).find((item) => item.name === '__Host-fluent_portal');
  assert.ok(cookie); assert.equal(cookie.httpOnly, true); assert.equal(cookie.secure, true); assert.equal(cookie.sameSite, 'Lax'); assert.equal(cookie.path, '/');
  report.cookie = { name: cookie.name, httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite, path: cookie.path };

  const page = await desktop.newPage(); await page.goto(origin, { waitUntil: 'networkidle' }); await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.locator('.plan-checkin').innerText(), '每日签到领取 30 分钟');
  report.font = await page.evaluate(() => ({ oswaldLoaded: document.fonts.check('16px Oswald'), status: document.fonts.status }));
  assert.equal(report.font.oswaldLoaded, true);
  await page.screenshot({ path: path.join(output, 'production-desktop.png') });
  const scenes = [];
  for (const progress of [.05, .5, .95]) {
    await page.evaluate((fraction) => { const section = document.querySelector('.experience'); scrollTo({ top: section.offsetTop + (section.offsetHeight - innerHeight) * fraction, behavior: 'instant' }); }, progress);
    await page.waitForTimeout(900);
    const scene = await page.evaluate(() => {
      const selected = document.querySelector('.demo-scene.active'), box = selected.getBoundingClientRect(), image = selected.querySelector('img');
      return { id: selected.dataset.scene, top: box.top, height: box.height, viewportHeight: innerHeight, imageReady: image.complete && image.naturalWidth > 0, background: getComputedStyle(document.querySelector('.experience-bg')).transform };
    });
    assert.ok(Math.min(scene.viewportHeight, scene.top + scene.height) - Math.max(70, scene.top) >= scene.height * .85);
    assert.equal(scene.imageReady, true); scenes.push(scene);
    await page.screenshot({ path: path.join(output, 'production-scene-' + scene.id + '.png') });
  }
  assert.deepEqual(scenes.map((scene) => scene.id), ['0', '1', '2']);
  assert.equal(new Set(scenes.map((scene) => scene.background)).size, 3); report.scenes = scenes;
  assert.equal(await page.getByText('京ICP备2026059361号-1', { exact: true }).getAttribute('href'), 'https://beian.miit.gov.cn/');
  assert.equal(await page.getByText('京公网安备11010502062960号', { exact: true }).getAttribute('href'), 'https://beian.mps.gov.cn/#/query/webSearch?code=11010502062960');
  assert.equal(await page.locator('.beian-icon').getAttribute('src'), 'https://shamirocloud.cn/beian.png');
  await page.locator('.beian-box').scrollIntoViewIfNeeded(); await page.locator('.beian-icon').evaluate((image) => image.decode());
  report.beian = { exactTextAndLinks: true, iconLoaded: true };
  await page.screenshot({ path: path.join(output, 'production-footer.png') });

  // Loading metadata does not play the film or submit anything to the service.
  await page.locator('#film-dialog video').evaluate((video) => { video.preload = 'metadata'; video.load(); });
  await page.waitForFunction(() => Number.isFinite(document.querySelector('#film-dialog video').duration));
  report.film = await page.locator('#film-dialog video').evaluate((video) => ({ seconds: video.duration, width: video.videoWidth, height: video.videoHeight, readyState: video.readyState }));
  assert.ok(report.film.seconds >= 44 && report.film.seconds <= 46); assert.equal(report.film.width, 1920); assert.equal(report.film.height, 1080);

  const download = await desktop.request.get(origin + '/portal-api/download', { maxRedirects: 0 });
  assert.equal(download.status(), 302);
  const location = new URL(download.headers().location); assert.equal(location.protocol, 'https:');
  // A two-byte ranged GET works with a presigned GET URL without requesting the
  // full installer. Stop immediately if a storage service ignores Range.
  const payload = await fetch(location, { headers: { Range: 'bytes=0-1' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (payload.status !== 206) { await payload.body?.cancel(); throw new Error('S3 did not honour the two-byte installer range: ' + payload.status); }
  const firstBytes = Buffer.from(await payload.arrayBuffer()); assert.equal(firstBytes.toString('ascii'), 'MZ');
  report.download = { redirectStatus: 302, storageOrigin: location.origin, packagePath: location.pathname, rangeStatus: payload.status, bytesRead: firstBytes.length, magic: 'MZ', contentRange: payload.headers.get('content-range') };

  const mobileContext = await context({ width: 390, height: 844 });
  const mobile = await mobileContext.newPage(); await mobile.goto(origin, { waitUntil: 'networkidle' }); await mobile.evaluate(() => document.fonts.ready);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const actions = await mobile.locator('.hero-actions').boundingBox(), product = await mobile.locator('.hero-product').boundingBox();
  assert.ok(product.y >= actions.y + actions.height);
  await mobile.screenshot({ path: path.join(output, 'production-mobile.png') });
  await mobile.locator('.site-header [data-account]').click();
  await mobile.locator('[data-form="login"]').waitFor();
  await mobile.getByRole('button', { name: '创建账号', exact: true }).click();
  await mobile.locator('[data-form="register"]').waitFor();
  await mobile.screenshot({ path: path.join(output, 'production-mobile-register.png') });
  const modal = await mobile.locator('#account-dialog').boundingBox();
  assert.ok(modal.x >= 0 && modal.x + modal.width <= 390 && modal.y >= 0 && modal.y + modal.height <= 844);
  assert.equal(await mobile.evaluate(() => Object.keys(localStorage).length + Object.keys(sessionStorage).length), 0);
  report.mobile = { width: 390, noHorizontalOverflow: true, accountFormFits: true, noRendererCredentialStorage: true };
  report.resources = [...resources].map(([url, status]) => ({ url, status }));
  report.errors = errors; report.failedRequests = failed; report.forbiddenRequests = forbidden;
  assert.equal(report.resources.some((item) => item.status >= 400), false, 'A production resource failed');
  assert.deepEqual(errors, []); assert.deepEqual(failed, []); assert.deepEqual(forbidden, []);
  report.passed = true; report.checkedAt = new Date().toISOString();
  fs.writeFileSync(path.join(output, 'production-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  fs.writeFileSync(path.join(output, 'production-report.json'), JSON.stringify({ ...report, passed: false, error: error.stack, errors, failedRequests: failed, forbiddenRequests: forbidden, resources: [...resources].map(([url, status]) => ({ url, status })) }, null, 2));
  throw error;
} finally { await browser?.close(); }
