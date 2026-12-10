import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-round-display-'));
const output = path.resolve('test-results/round-display');
fs.mkdirSync(output, { recursive: true });
let service, browser;
try {
  service = await startServer({ port: 0, dataDir });
  const base = 'http://127.0.0.1:' + service.port;
  const token = fs.readFileSync(path.join(dataDir, 'gsi-token'), 'utf8').trim();
  async function request(route, method = 'GET', body) {
    const response = await fetch(base + route, {
      method, headers: { 'content-type': 'application/json', connection: 'close' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  await request('/api/settings', 'PATCH', { teams: { A: { name: 'Alpha', short: 'ALP' }, B: { name: 'Bravo', short: 'BRV' } } });
  const packet = ({ round = 11, ct = 7, t = 4, phase = 'live', roundState = phase, mapPhase = 'live', winner, seconds = 5, deaths = 0, swapped = false, effects = false } = {}) => {
    const players = Array.from({ length: 10 }, (_, i) => [
      String(76561198000000000n + BigInt(i)),
      {
        name: ['SMOKE','EMBER'][i % 5] || 'Player ' + i,
        team: (i < 5) !== swapped ? 'CT' : 'T', observer_slot: i,
        state: { health: i >= 3 && i < 3 + deaths ? 0 : 100, money: 700,
          smoked: effects && i % 5 === 0 ? 1 : 0, burning: effects && i % 5 === 1 ? 1 : 0 },
        weapons: { weapon_0: { name: 'weapon_ak47', type: 'Rifle', state: 'active' } },
      },
    ]);
    return request('/gsi', 'POST', {
      auth: { token }, provider: { appid: 730, steamid: '76561198000000999' },
      map: { name: 'de_mirage', round, phase: mapPhase,
        team_ct: { name: swapped ? 'Bravo' : 'Alpha', score: ct },
        team_t: { name: swapped ? 'Alpha' : 'Bravo', score: t } },
      round: { phase: roundState, win_team: winner },
      phase_countdowns: { phase, phase_ends_in: String(seconds) },
      player: { steamid: players[0][0] }, allplayers: Object.fromEntries(players),
    });
  };
  await packet();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12000);
  await page.goto(base + '/overlay');
  const value = (slot, text) => page.locator('.score-number.' + slot + ' .number-measure').getByText(String(text), { exact: true }).waitFor({ state: 'attached' });
  await value('a', 7);
  assert.equal(await page.locator('.score-clock > strong').evaluate(node => getComputedStyle(node).animationName), 'none');
  await packet({ phase: 'over', winner: 'CT' });
  await value('a', 8);
  assert.equal((await request('/api/state')).match.score.CT, 7);
  await packet({ round: 12, ct: 4, t: 7, swapped: true, phase: 'intermission', mapPhase: 'intermission' });
  await value('a', 8);
  await value('b', 4);
  await packet({ round: 12, ct: 4, t: 8, swapped: true, phase: 'freezetime' });
  await page.locator('.freeze-digit').waitFor();
  assert.equal(await page.locator('.freeze-digit').evaluate(node => getComputedStyle(node).animationName), 'score-freeze-tick');

  await packet({ round: 25, ct: 12, t: 13, swapped: true, seconds: 89, effects: true });
  const badge = page.getByLabel('Overtime, first to 16');
  await badge.waitFor();
  await packet({ round: 25, ct: 12, t: 13, swapped: true, seconds: 88, deaths: 2, effects: true });
  const alive = page.locator('.alive-counter.is-present');
  await alive.waitFor();
  await alive.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
  const [badgeBox, aliveBox] = await Promise.all([badge.boundingBox(), alive.boundingBox()]);
  assert.ok(aliveBox.y >= badgeBox.y + badgeBox.height + 5, JSON.stringify({ badgeBox, aliveBox }));
  for (const side of ['left', 'right']) {
    let smokeColors;
    for (const [effectName, body, inner] of [['smoke', '.smoke-back', '.smoke-front'], ['fire', '.player-fire-flame', '.player-fire-core']]) {
      const effect = page.locator(`.roster.${side} .player-${effectName}.is-present`).first();
      await effect.waitFor();
      const metrics = await effect.evaluate((node, { body, inner }) => {
        const portrait = node.parentElement.querySelector('.player-portrait').getBoundingClientRect();
        const center = rect => (rect.left + rect.right) / 2;
        const enter = node.getAnimations().find(animation => animation.animationName === 'player-utility-open');
        const duration = enter.effect.getTiming().duration;
        enter.pause();
        const frame = time => {
          enter.currentTime = time;
          const bounds = node.getBoundingClientRect();
          return { x: center(bounds), bottom: bounds.bottom, width: bounds.width, height: bounds.height };
        };
        const entry = [frame(0), frame(duration * .45), frame(duration / 2), frame(duration * .55), frame(duration)];
        const outline = node.querySelector(body), detail = node.querySelector(inner);
        const loops = [...outline.getAnimations(), ...detail.getAnimations()];
        loops.forEach(loop => loop.pause());
        const sample = time => {
          loops.forEach(loop => { loop.currentTime = time; });
          return { outline: outline.getBoundingClientRect().height, width: outline.getBoundingClientRect().width,
            shape: getComputedStyle(outline).d, detail: getComputedStyle(detail).transform };
        };
        const held = [sample(100), sample(650), sample(950)];
        loops.forEach(loop => loop.play());
        enter.finish();
        return { entry, held, x: center(portrait), bottom: portrait.bottom, color: getComputedStyle(outline).fill, shade: getComputedStyle(detail).fill };
      }, { body, inner });
      const [initial, beforeMid, mid, afterMid, settled] = metrics.entry;
      assert.ok(initial.width < beforeMid.width && beforeMid.width < mid.width && mid.width < afterMid.width && afterMid.width < settled.width);
      assert.ok(mid.height - beforeMid.height > settled.height * .06 && afterMid.height - mid.height > settled.height * .06,
        'Utility effect should not slow to a stop in the middle of its entrance');
      assert.ok(metrics.entry.every(frame => Math.abs(frame.x - metrics.x) < 1 && Math.abs(frame.bottom - metrics.bottom) < 1));
      assert.notEqual(metrics.held[0].detail, metrics.held[1].detail);
      if (effectName === 'smoke') {
        assert.ok(metrics.held.every(sample => Math.abs(sample.outline - metrics.held[0].outline) < 2));
        assert.notEqual(metrics.held[0].shape, metrics.held[1].shape);
        assert.ok(settled.height >= 63 && metrics.held[0].outline >= 57);
        smokeColors = [metrics.color, metrics.shade];
      } else {
        assert.notEqual(metrics.held[0].shape, metrics.held[2].shape);
        assert.ok(settled.height >= 55 && metrics.held[0].outline >= 48);
        assert.ok(metrics.held.every(sample => sample.width >= 150));
        const xCoords = shape => [...shape.matchAll(/-?\d+(?:\.\d+)?/g)].map(([value]) => Number(value)).filter((_, index) => index % 2 === 0);
        assert.deepEqual(xCoords(metrics.held[0].shape), xCoords(metrics.held[2].shape));
        assert.deepEqual([metrics.color, metrics.shade], smokeColors);
        const rises = await effect.locator('.player-fire-lift').evaluateAll(lifts => lifts.map(lift => {
          const animation = lift.getAnimations().find(item => item.animationName === 'player-fire-updraft');
          const { delay, duration } = animation.effect.getTiming();
          animation.pause();
          const frame = fraction => {
            animation.currentTime = delay + (1 + fraction) * duration;
            const rect = lift.getBoundingClientRect();
            return { top: rect.top, bottom: rect.bottom, center: rect.x + rect.width / 2, width: rect.width, opacity: Number(getComputedStyle(lift).opacity) };
          };
          const samples = [.02, .3, .6, .95].map(frame);
          animation.play();
          return { delay, samples };
        }));
        assert.equal(rises.length, 4);
        assert.equal(new Set(rises.map(rise => rise.delay)).size, 4);
        for (const { samples: [base, rising, peak, fade] } of rises) {
          assert.ok(base.bottom - peak.bottom > 15 && rising.top - peak.top > 9, 'flames must travel visibly upward');
          assert.ok(Math.abs(base.center - peak.center) < 1 && Math.abs(base.center - fade.center) < 1, 'flames should rise without lateral drift');
          assert.ok(fade.bottom < peak.bottom && fade.width < peak.width && fade.opacity < .18, 'flame tongues must taper and fade aloft');
        }
      }
    }
  }
  await page.screenshot({ path: path.join(output, 'overtime-alive.png'), clip: { x: 744, y: 15, width: 432, height: 236 } });
  await page.locator('.roster.left .roster-players').screenshot({ path: path.join(output, 'sidebar-effects.png') });
  await packet({ round: 25, ct: 12, t: 13, swapped: true, seconds: 87, deaths: 2 });
  const smokeExit = page.locator('.roster.left .player-smoke.is-leaving').first();
  await smokeExit.waitFor();
  const retreat = await smokeExit.evaluate(node => {
    const animation = node.getAnimations().find(item => item.animationName === 'player-utility-close');
    const duration = animation.effect.getTiming().duration;
    if (duration < 800) throw Error('Sidebar effect retreats too quickly');
    animation.pause();
    const frames = [0, duration * .45, duration / 2, duration * .55, duration].map(time => {
      animation.currentTime = time;
      const rect = node.getBoundingClientRect();
      return { height: rect.height, bottom: rect.bottom, center: rect.x + rect.width / 2, opacity: Number(getComputedStyle(node).opacity) };
    });
    animation.play();
    return frames;
  });
  assert.ok(retreat.every((frame, index) => index === 0 || frame.height < retreat[index - 1].height && frame.opacity < retreat[index - 1].opacity));
  assert.ok(retreat[1].height - retreat[2].height > 3 && retreat[2].height - retreat[3].height > 3);
  assert.ok(retreat.every(frame => Math.abs(frame.bottom - retreat[0].bottom) < 1 && Math.abs(frame.center - retreat[0].center) < 1));
  await smokeExit.waitFor({ state: 'detached' });
  await packet({ round: 25, ct: 12, t: 13, swapped: true, phase: 'over', winner: 'T' });
  const overtimeExit = page.locator('.score-overtime.is-leaving');
  await overtimeExit.waitFor();
  assert.equal(await overtimeExit.evaluate(node => getComputedStyle(node).animationName), 'overtime-fade-out');
  await badge.waitFor({ state: 'detached' });
  await page.locator('.round-result.is-present').waitFor();
  await value('a', 14);
  await page.locator('.winner-panel').evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
  await page.screenshot({ path: path.join(output, 'round-winner.png'), clip: { x: 744, y: 15, width: 432, height: 260 } });

  const studio = await browser.newPage();
  await studio.goto(base);
  const toggle = studio.getByRole('switch', { name: '加时提示常驻' });
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await toggle.click();
  const seconds = studio.getByRole('spinbutton', { name: '每回合开始前显示（秒）' });
  await seconds.fill('4');
  await seconds.press('Enter');
  await studio.waitForFunction(async () => (await (await fetch('/api/settings')).json()).broadcast.overtimeIntroSeconds === 4);
  await packet({ round: 26, ct: 12, t: 14, swapped: true, phase: 'freezetime', seconds: 10 });
  await badge.waitFor({ state: 'detached' });
  await page.locator('.round-result').waitFor({ state: 'detached' });
  await packet({ round: 26, ct: 12, t: 14, swapped: true, phase: 'freezetime', seconds: 4 });
  await badge.waitFor();
  const overtimeEntry = await page.locator('.score-overtime.is-present').evaluate(node => {
    const animation = node.getAnimations().find(item => item.animationName === 'overtime-fade-in');
    const duration = animation.effect.getTiming().duration;
    animation.currentTime = duration / 2;
    const opacity = Number(getComputedStyle(node).opacity);
    return { duration, opacity };
  });
  assert.ok(overtimeEntry.duration >= 300 && overtimeEntry.opacity > 0 && overtimeEntry.opacity < 1);
  await packet({ round: 26, ct: 12, t: 14, swapped: true, seconds: 114 });
  await badge.waitFor({ state: 'detached' });
  await toggle.click();
  const demo = studio.getByRole('button', { name: '加时赛', exact: true });
  const modeChanged = studio.waitForResponse(response => new URL(response.url()).pathname === '/api/mode' &&
    response.request().method() === 'POST' && response.ok());
  await demo.click();
  assert.equal((await (await modeChanged).json()).mode, 'demo');
  await badge.waitFor();
  const state = await request('/api/state');
  assert.equal(state.status.mode, 'demo');
  assert.equal(state.gsi.phase_countdowns.phase, 'freezetime');
  assert.equal(state.gsi.map.round, 24);
  await value('a', 12);
  await value('b', 12);
  await page.locator('.score-main').evaluate(node => Promise.all(node.getAnimations({ subtree: true })
    .filter(animation => animation.animationName === 'number-roll').map(animation => animation.finished)));
  await page.screenshot({ path: path.join(output, 'overtime-demo.png'), clip: { x: 744, y: 15, width: 432, height: 210 } });
  assert.deepEqual(errors, []);
  console.log('Round display smoke passed: ' + output);
} finally {
  await browser?.close();
  await service?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
