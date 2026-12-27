import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { build } from 'vite';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import { demoFrame } from '../server/demo.mjs';
import { gsiFromMatch } from '../shared/gsi-fields.mjs';

test('the technical-pause switch persists and live GSI selects the compact clock, animation and tactical panel', { timeout: 90000 }, async t => {
  if (!existsSync(chromium.executablePath())) return t.skip('Playwright Chromium is not installed');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-technical-pause-'));
  let service, browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally { try { await service?.close(); }
      finally {
        assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith('fluent-technical-pause-'));
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      }
    }
  });
  const distDir = path.join(directory, 'dist'), dataDir = path.join(directory, 'data');
  await build({ configFile: path.resolve('vite.config.ts'), logLevel: 'error', build: { outDir: distDir, sourcemap: false } });
  service = await startServer({ port: 0, dataDir, distDir });
  await service.listenIn.command({ action: 'preferences', recognition: false });
  const base = `http://127.0.0.1:${service.port}`, token = (await fs.readFile(path.join(dataDir, 'gsi-token'), 'utf8')).trim();
  const call = async (route, body, method = 'POST') => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const raw = gsiFromMatch(demoFrame(20, 'normal'));
  raw.auth = { token }; raw.map.phase = 'live'; raw.map.round = 6;
  const send = async (phase, ct = 3, teamT = 3, roundPhase = 'freezetime') => {
    raw.phase_countdowns = { phase, phase_ends_in: phase === 'paused' ? '0' : '30' };
    raw.round.phase = roundPhase;
    raw.map.team_ct.timeouts_remaining = ct; raw.map.team_t.timeouts_remaining = teamT;
    await call('/gsi', raw);
  };
  await send('freezetime');
  browser = await chromium.launch({ headless: true, args: ['--no-proxy-server'] });
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1920, height: 1080 } });
  const errors = [];
  context.on('page', page => { page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message)); });
  const control = await context.newPage();
  await control.goto(base); await control.locator('[data-language-confirm]').click();
  const toggle = control.getByRole('switch', { name: '技术暂停使用默认UI', exact: true });
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  const page = await context.newPage();
  await page.goto(base + '/overlay'); await page.locator('.scoreboard').waitFor();
  await send('paused');
  await page.locator('.timeout-shell.is-present').waitFor();
  try { await toggle.click({ timeout: 5000 }); }
  catch (error) {
    const output = path.resolve('test-results/technical-pause'); await fs.mkdir(output, { recursive: true });
    await control.screenshot({ path: path.join(output, 'control-click.png') });
    throw error;
  }
  await control.waitForFunction(() => document.querySelector('[role="switch"][aria-label="技术暂停使用默认UI"]')?.getAttribute('aria-checked') === 'true');
  assert.equal(service.getSettings().broadcast.technicalPauseDefaultUI, true);
  const clock = page.locator('.score-technical-pause');
  await clock.waitFor(); await page.locator('.timeout-shell').waitFor({ state: 'detached' });
  assert.equal((await clock.innerText()).replace(/\s+/g, ' '), 'TECH PAUSE');
  await page.locator('.roster.left').waitFor();
  const animation = await page.locator('.technical-plug-left').evaluate(element => {
    const motion = element.getAnimations()[0];
    if (!motion) return null;
    motion.pause(); motion.currentTime = 0;
    const open = getComputedStyle(element).transform;
    motion.currentTime = 1400;
    const connected = getComputedStyle(element).transform;
    motion.currentTime = 2799;
    const disconnected = getComputedStyle(element).transform;
    const iterations = motion.effect.getTiming().iterations;
    motion.play();
    return { open, connected, disconnected, repeats: iterations === Infinity };
  });
  assert.ok(animation?.repeats);
  assert.notEqual(animation.open, animation.connected);
  assert.equal(animation.open, animation.disconnected);
  const output = path.resolve('test-results/technical-pause'); await fs.mkdir(output, { recursive: true });
  await page.locator('.scoreboard').screenshot({ path: path.join(output, 'scoreboard.png'), animations: 'allow' });
  const isolated = await context.newPage();
  await isolated.goto(base + '/overlay?layer=scoreboard'); await isolated.locator('.score-technical-pause').waitFor();
  assert.equal(await isolated.locator('.timeout-shell').count(), 0);
  for (const motion of ['reduced', 'off']) {
    await call('/api/settings', { broadcast: { motion } }, 'PATCH');
    await page.locator(`.overlay-viewport[data-motion="${motion}"]`).waitFor();
    assert.equal(await page.locator('.technical-plug-left').evaluate(element => getComputedStyle(element).animationName), 'none');
  }
  await call('/api/settings', { broadcast: { motion: 'full' } }, 'PATCH');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('.technical-plug-left').evaluate(element => getComputedStyle(element).animationName), 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await send('freezetime'); await send('timeout_ct', 3, 3);
  await clock.waitFor();
  assert.equal(service.getSettings().broadcast.technicalPauseDefaultUI, true);
  await send('timeout_ct', 2, 3);
  await page.locator('.timeout-shell.is-present .timeout-badge[data-kind="tactical"][data-side="CT"]').waitFor();
  await clock.waitFor({ state: 'detached' });
  await send('timeout_ct', 2, 3, 'technical_timeout');
  await clock.waitFor();
  await toggle.click();
  await page.locator('.timeout-shell.is-present .timeout-badge[data-kind="technical"]').waitFor();
  await clock.waitFor({ state: 'detached' });
  await toggle.click(); await clock.waitFor();
  await send('live', 2, 3, 'live');
  await page.locator('.score-clock[data-phase="live"] > strong').waitFor();
  assert.equal(await page.locator('.score-technical-pause').count(), 0);
  assert.deepEqual(errors, []);
  await browser.close(); browser = undefined;
  await service.close(); service = undefined;
  service = await startServer({ port: 0, dataDir, distDir });
  assert.equal(service.getSettings().broadcast.technicalPauseDefaultUI, true);
});
