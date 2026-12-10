import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';

const artifacts = path.resolve('test-results', 'program-scenes', 'v5');
fs.mkdirSync(artifacts, { recursive: true });
const preview = process.argv.includes('--preview');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-scenes-'));
let service = await startServer({ port: preview ? Number(process.env.FLUENT_PREVIEW_PORT || 3309) : 0, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const browser = preview ? null : await chromium.launch();
const errors = [];
const falconsLogo = '/assets/logos/falcons.webp';
const row = (map, pickerKey, extra = {}) => ({ map, pickerKey, picker: '', score: '', state: 'next', ...extra });
async function api(route, method = 'GET', body) {
  const result = await fetch(`${base}/api/${route}`, {
    method,
    // This fixture reuses a listen port after a restart. Avoid pooled requests to the old server.
    headers: { connection: 'close', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.equal(result.status, 200, await result.clone().text());
  return result.json();
}
async function page(route, viewport = { width: 1920, height: 1080 }) {
  const tab = await browser.newPage({ viewport, reducedMotion: 'no-preference' });
  tab.on('pageerror', error => errors.push(error.message));
  await tab.goto(`${base}${route}`);
  return tab;
}

async function checkScoreboard(results) {
  assert.match((await results.locator('.mr-map strong').innerText()).trim(), /^Mirage$/i);
  const score = results.locator('.mr-map-score');
  assert.equal((await score.locator('.mr-score-value[data-team="A"]').innerText()).trim(), '13');
  assert.equal((await score.locator('.mr-score-value[data-team="B"]').innerText()).trim(), '09');
  assert.equal((await results.locator('.mr-series').innerText()).replace(/\s/g, ''), '1:0');
  await checkScoreAlignment(results);
}

async function checkScoreAlignment(results) {
  const { offsets, gaps } = await results.locator('.mr-scoreboard').evaluate(board => {
    const center = rect => (rect.left + rect.right) / 2;
    const rect = selector => {
      const text = document.createRange();
      text.selectNodeContents(board.querySelector(selector));
      return text.getBoundingClientRect();
    };
    const axis = center(board.getBoundingClientRect());
    const divider = rect('.mr-score-divider');
    return {
      offsets: [rect('.mr-map strong'), divider, rect('.mr-series i')].map(box => center(box) - axis),
      gaps: [divider.left - rect('.mr-score-value[data-team="A"]').right,
        rect('.mr-score-value[data-team="B"]').left - divider.right],
    };
  });
  assert(offsets.every(offset => Math.abs(offset) <= 2), `Map name and both dividers should share the same center: ${offsets}`);
  assert(gaps.every(gap => gap > 0) && Math.abs(gaps[0] - gaps[1]) <= 2, `Both scores should sit the same distance from the separator: ${gaps}`);
}

async function checkRatings(results, expectedCount) {
  const cells = await results.locator('.mr-players tbody tr td:last-child').evaluateAll(cells => cells.map(cell => {
    const rating = cell.matches('.mr-rating') ? cell : cell.querySelector('.mr-rating');
    const value = rating ?? cell;
    return { text: value.textContent.trim(), tone: value.getAttribute('data-tone'), hasHook: Boolean(rating) };
  }));
  assert.equal(cells.length, 10, 'Each player and placeholder should have a rating cell');
  const tones = [];
  for (const { text, tone, hasHook } of cells) {
    if (text === '—') {
      assert.equal(tone, null, 'Missing rating must have no data-tone');
      continue;
    }
    assert(hasHook, `Missing .mr-rating on ${text}`);
    assert.match(text, /^\d+\.\d{2}$/, 'Rating should show two decimal places');
    const value = Number(text);
    assert.equal(tone, value > 1 ? 'above' : value < 1 ? 'below' : 'even', `Rating tone for ${text}`);
    tones.push(tone);
  }
  assert.equal(tones.length, expectedCount, 'Number of numerical ratings');
  return tones;
}

async function checkResultsBackdrop(output, results) {
  const sheet = results.locator('.bp-flow-sheet').first();
  await sheet.waitFor();
  const transform = await sheet.evaluate(element => getComputedStyle(element).transform);
  await output.waitForFunction(before => {
    const sheet = document.querySelector('.overlay-viewport[data-motion="full"] .mr-scene .bp-flow-sheet');
    if (!sheet) return false;
    return getComputedStyle(sheet).transform !== before && sheet.getAnimations().some(animation => animation.playState === 'running');
  }, transform);
  assert(await results.evaluate(scene => {
    const backdrop = scene.querySelector('.bp-flow-sheet').closest('.bp-backdrop');
    const content = scene.querySelector('.mr-hero');
    const { x, y, width, height } = content.getBoundingClientRect();
    // Include the pointer-transparent overlay in the browser's paint-order hit test.
    const previous = [backdrop.style.pointerEvents, content.style.pointerEvents];
    try {
      backdrop.style.pointerEvents = content.style.pointerEvents = 'auto';
      const stack = document.elementsFromPoint(x + width / 2, y + height / 2);
      return stack.includes(content) && stack.indexOf(content) < stack.indexOf(backdrop);
    } finally {
      [backdrop.style.pointerEvents, content.style.pointerEvents] = previous;
    }
  }), 'The shared backdrop must paint below the result content');
}

async function postGsi(token, data) {
  const response = await fetch(`${base}/gsi`, {
    method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify({
      auth: { token }, provider: { name: 'Program scenes smoke' }, ...data,
    }),
  });
  assert.equal(response.status, 200, await response.text());
}

async function postFinishedMap(token, map, ct, t) {
  const count = ct + t;
  const round_wins = Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1,
    Math.floor((i + 1) * ct / count) > Math.floor(i * ct / count) ? 'ct_win_elimination' : 't_win_elimination',
  ]));
  await postGsi(token, {
      map: { name: `de_${map}`, phase: 'gameover', round: count, round_wins, team_ct: { name: 'Team Falcons', score: ct }, team_t: { name: 'G2 Esports', score: t } },
      round: { phase: 'over', win_team: 'CT' },
      allplayers: { '76561198000000001': { name: 'Even rating', team: 'CT', match_stats: { kills: 4, deaths: 4, assists: 0 } } },
  });
}

async function checkHistory(output, score, groups) {
  const scene = output.locator('.mr-scene').filter({ has: output.locator(`.mr-map-score[aria-label="地图终场比分 ${score}"]`) });
  const history = scene.locator('.mr-history');
  await history.waitFor();
  const sizes = await history.locator('.mr-round-group').evaluateAll(nodes => nodes.map(group => [
    group.querySelector('h3').innerText.trim(), group.querySelectorAll('.mr-round[data-team]').length,
  ]));
  assert.deepEqual(sizes, groups, `Round group titles and cell counts for ${score}`);
  const count = groups.reduce((sum, [, size]) => sum + size, 0);
  assert.deepEqual(await history.locator('.mr-round').evaluateAll(nodes => nodes.map(node => Number(node.dataset.round))),
    Array.from({ length: count }, (_, i) => i + 1), `Round numbers for ${score}`);
  return scene;
}

try {
  await api('settings', 'PATCH', {
    event: 'NEO MASTERS', stage: 'PLAYOFFS · QUARTERFINAL', matchRules: { bestOf: 3 },
    teams: {
      A: { name: 'Team Falcons', short: 'FLCN', color: '#21c28f', logo: falconsLogo },
      B: { name: 'G2 Esports', short: 'G2', color: '#f48b76', logo: '/assets/logos/g2.webp' },
    },
    veto: [row('Nuke', 'A', { action: 'ban' }), row('Dust2', 'B', { action: 'ban' }), row('Mirage', 'A'), row('Inferno', 'B'), row('Ancient', 'A', { action: 'ban' }), row('Cache', 'B', { action: 'ban' }), row('Anubis', 'decider')],
    broadcast: { motion: 'full', transition: { durationMs: 1800 } },
  });
  if (preview) {
    await api('demo', 'POST', { scenario: 'results' });
    await api('mode', 'POST', { mode: 'demo' });
    await api('settings', 'PATCH', { broadcast: { scene: 'results' } });
    console.log(`Fluent Studio scene preview: ${base}`);
    await new Promise(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
    process.exitCode = 0;
  } else {
  const [studio, output, veto] = await Promise.all([page('/', { width: 1680, height: 1050 }), page('/overlay'), page('/overlay?scene=veto')]);
  await veto.locator('.bp-card[data-map="mirage"]').waitFor();
  await studio.getByRole('group', { name: '播出场景' }).waitFor();
  assert.equal((await api('settings')).broadcast.autoResults, false);
  await studio.getByRole('switch', { name: '赛后 5 秒自动切换' }).click();
  assert.equal((await api('settings')).broadcast.autoResults, true);

  await api('mode', 'POST', { mode: 'demo' });
  const start = Date.now();
  await api('demo', 'POST', { scenario: 'results' });
  const cover = output.locator('.program-transition[data-style="stinger"]');
  await cover.waitFor({ state: 'attached', timeout: 10000 });
  assert(Date.now() - start >= 4900, 'automatic switch must wait five seconds');
  assert(await veto.locator('.bp-scene').isVisible());
  assert.equal(await veto.locator('.program-transition').count(), 0);
  await output.waitForFunction(() => document.querySelector('.program-transition')?.style.getPropertyValue('--pt-coverage') === '1');
  await output.screenshot({ path: path.join(artifacts, '02-stinger.png') });
  await cover.waitFor({ state: 'detached' });
  const results = output.locator('.mr-scene[data-state="ready"]');
  await results.waitFor();
  assert.match(await results.locator('.mr-map-score').getAttribute('aria-label'), /13 比 9/);
  assert.equal(await results.locator('.mr-player-row').count(), 10);
  assert.equal(await results.locator('.mr-round[data-team]').count(), 22);
  assert.equal(await results.locator('.mr-chart-series').count(), 2);
  await output.evaluate(() => document.fonts.ready);
  await output.waitForFunction(() => [...document.querySelectorAll('.mr-scene img')].every(img => img.complete && img.naturalWidth > 0));
  assert(await results.locator('.mr-roster-head strong > span').evaluateAll(names => names.length === 2 && names.every(name => {
    const ink = name.getBoundingClientRect();
    const head = name.closest('.mr-roster-head').getBoundingClientRect();
    return ink.width > 0 && ink.top >= head.top && ink.bottom <= head.bottom;
  })), 'Roster names must stay on their visible header lines after the broadcast font loads');
  await checkScoreboard(results);
  const tones = await checkRatings(results, 10);
  assert(['above', 'below', 'even'].every(tone => tones.includes(tone)), 'Demo should cover all three rating tones');
  assert.equal((await results.locator('.mr-players .mr-panel-note > :last-child').innerText()).trim(), 'Fluent Rating');
  assert.doesNotMatch(await results.locator('.mr-economy .mr-panel-note').innerText(), /美元/);
  await checkResultsBackdrop(output, results);
  await output.screenshot({ path: path.join(artifacts, '01-results.png') });
  await results.locator('.mr-hero').screenshot({ path: path.join(artifacts, '04-results-scoreboard.png') });
  await results.locator('.mr-scoreboard').screenshot({ path: path.join(artifacts, '09-score-detail.png') });
  const curveSwitch = studio.getByRole('switch', { name: '经济走势用曲线' });
  const economyChart = results.locator('.mr-economy');
  const lines = economyChart.locator('.mr-chart-line');
  assert.match(await lines.first().getAttribute('d'), / L /);
  await curveSwitch.click();
  await economyChart.locator('.mr-chart-line[d*=" C "]').first().waitFor();
  await economyChart.screenshot({ path: path.join(artifacts, '10-economy-curve.png') });
  await studio.locator('.desk-toggle').filter({ has: curveSwitch }).screenshot({ path: path.join(artifacts, '11-economy-switch.png') });
  await curveSwitch.click();
  await economyChart.locator('.mr-chart-line[d*=" L "]').first().waitFor();
  await api('demo', 'POST', { scenario: 'normal' });
  await output.waitForFunction(async () => (await (await fetch('/api/state')).json()).match.finishedMap?.mapPhase === 'gameover', null, { timeout: 3000 });
  assert.equal(await results.locator('.mr-round[data-team]').count(), 22);

  await studio.getByText('转场设置', { exact: true }).click();
  await studio.getByLabel('转场方式').selectOption('cut');
  await studio.locator('section').filter({ has: studio.getByRole('group', { name: '播出场景' }) }).last().screenshot({ path: path.join(artifacts, '03-scene-controls.png') });
  await studio.getByRole('button', { name: '编辑场景', exact: true }).click();
  const editor = studio.frameLocator('iframe[title="画布实时预览"]');
  await studio.getByLabel('预览场景').selectOption('results');
  await editor.locator('[data-ui-node="results.history"]').waitFor();
  const editorNode = id => editor.locator(`[data-ui-node="${id}"]`);
  const resultIds = ['results.teamA.logo', 'results.teamA.name', 'results.scoreA', 'results.playerA1.rating', 'results.economy.chart'];
  await Promise.all(resultIds.map(id => editorNode(id).waitFor()));
  const logo = editor.locator(`[data-ui-node="results.teamA.logo"]:is(img)[src="${falconsLogo}"], [data-ui-node="results.teamA.logo"] img[src="${falconsLogo}"]`);
  await logo.waitFor();
  assert(await logo.evaluate(async img => { await img.decode(); return img.naturalWidth > 0; }), 'Team A logo should load in the editor');
  await studio.getByRole('tab', { name: '图层', exact: true }).click();
  const search = studio.getByRole('textbox', { name: '搜索图层' });
  await search.fill('results.teamA');
  await studio.locator('[data-layer-id="results.teamA.name"] .canvas-layer-name').click();
  await studio.locator('[data-layer-id="results.teamA.logo"]').scrollIntoViewIfNeeded();
  await studio.screenshot({ path: path.join(artifacts, '05-results-editor-layers.png') });
  await search.fill('');
  await studio.getByRole('tab', { name: '属性', exact: true }).click();
  const editedName = 'Falcons Smoke Edit';
  await studio.getByRole('textbox', { name: '自定义文字', exact: true }).fill(editedName);
  await editor.locator(`[data-ui-node="results.teamA.name"][data-canvas-rendered="${editedName}"]`).waitFor();
  await studio.getByRole('button', { name: '保存 UI', exact: true }).click();
  await studio.locator('.canvas-toolbar').getByText('已保存', { exact: true }).waitFor();
  assert.equal((await api('settings')).canvas.nodes['results.teamA.name']?.text, editedName);
  await studio.getByRole('textbox', { name: '自定义文字', exact: true }).fill('');
  await studio.getByRole('button', { name: '保存 UI', exact: true }).click();
  await studio.locator('.canvas-toolbar').getByText('已保存', { exact: true }).waitFor();
  await studio.getByRole('button', { name: '场景管理', exact: true }).click();
  await studio.getByLabel('场景名称').fill('Studio Smoke');
  await studio.getByRole('button', { name: '新建场景', exact: true }).click();
  await studio.getByRole('button', { name: '新增文字', exact: true }).click();
  await editor.getByText('新建文字', { exact: true }).waitFor();
  await studio.getByRole('button', { name: '保存 UI', exact: true }).click();
  await studio.getByText('已保存', { exact: true }).waitFor();
  const settings = await api('settings');
  const custom = settings.broadcast.customScenes.find(scene => scene.name === 'Studio Smoke');
  assert(custom);
  assert(settings.canvas.elements.some(element => element.scene === custom.id));
  await api('settings', 'PATCH', { broadcast: { scene: custom.id } });
  await output.getByText('新建文字', { exact: true }).waitFor();
  assert.equal(await veto.getByText('新建文字', { exact: true }).count(), 0);
  await api('settings', 'PATCH', { broadcast: { scene: 'game' } });
  await output.getByText('新建文字', { exact: true }).waitFor({ state: 'detached' });
  const hudStrip = output.locator('.veto-strip');
  await hudStrip.waitFor();
  const badges = hudStrip.locator('.veto-item .veto-logo');
  assert((await badges.count()) >= 2);
  assert(await badges.evaluateAll(images => images.every(image => {
    const badge = image.getBoundingClientRect();
    const item = image.closest('.veto-item').getBoundingClientRect();
    return Math.abs(badge.top - item.top) < 0.5 && Math.abs(badge.bottom - item.bottom) < 0.5 &&
      getComputedStyle(image).backgroundColor !== 'rgba(0, 0, 0, 0)';
  })), 'Picker badge must cover the full height of its map tile');
  await hudStrip.screenshot({ path: path.join(artifacts, '08-minimap-veto-strip.png') });

  await api('mode', 'POST', { mode: 'live' });
  const archive = path.join(dataDir, 'last-finished-map.json');
  assert.equal(fs.existsSync(archive), false, 'Demo results must never write the live archive');
  const config = await fetch(`${base}/api/gsi-config`);
  assert.equal(config.status, 200);
  const token = (await config.text()).match(/"token" "([a-f0-9]+)"/)?.[1];
  assert(token, 'Expected a GSI token for the local fixtures');
  for (const count of [0, 1, 3, 4]) {
    await postGsi(token, {
      map: { name: 'de_inferno', phase: 'live', round: count, team_ct: { score: count }, team_t: { score: 0 } },
      round: { phase: 'freezetime' },
      allplayers: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), {
        team: i < 5 ? 'CT' : 'T', state: { equip_value: i < 5 ? 1000 + count * 100 : 2000 - count * 100 },
      }])),
    });
  }
  await postFinishedMap(token, 'inferno', 13, 3);
  const saved = (await api('state')).match.finishedMap;
  assert.deepEqual(JSON.parse(fs.readFileSync(archive, 'utf8')).report, saved);
  assert.equal(saved.results.economy[0].A, 5000);
  assert.equal(saved.results.economy[2].A, null);
  assert(Number.isFinite(saved.results.durationMs));
  await postGsi(token, {});
  assert.deepEqual((await api('state')).match.finishedMap, saved);
  const short = await checkHistory(output, '13 比 3', [['上半场', 12], ['下半场', 4]]);
  assert.deepEqual(await checkRatings(short, 1), ['even']);
  await output.screenshot({ path: path.join(artifacts, '06-results-short.png') });
  await api('settings', 'PATCH', { teams: { A: { name: 'Next Match Team' } }, broadcast: { economyCurve: true } });
  const rendered = () => short.locator('.mr-layout').innerText();
  const onAir = await rendered();
  assert.equal(await short.locator('.mr-chart-series[data-team="A"] .mr-chart-line[d*=" C "]').count(), 2, 'The missed round must split the smooth curve');
  assert(!onAir.includes('Next Match Team'), 'Editing next match settings must not change the saved team');
  const port = service.port;
  // Detach the browser sources before stopping the test server, as OBS would
  // when restarting the local client. Keep the output tab for reconnection.
  await Promise.all([studio.close(), output.goto('about:blank'), veto.close()]);
  await service.close();
  service = await startServer({ port, dataDir });
  const restored = await api('state');
  assert.equal(restored.status.connected, false);
  assert.equal(restored.settings.broadcast.economyCurve, true);
  assert.deepEqual(restored.match.finishedMap, saved);
  await output.goto(base + '/overlay');
  await short.waitFor();
  assert.equal(await rendered(), onAir, 'The same report must render after a server restart and browser refresh');
  await postFinishedMap(token, 'inferno', 13, 3);
  assert.deepEqual((await api('state')).match.finishedMap, saved, 'A reconnecting final packet cannot overwrite the full report');
  await postFinishedMap(token, 'anubis', 19, 17);
  const overtime = await checkHistory(output, '19 比 17', [['上半场', 12], ['下半场', 12], ['加时 01', 6], ['加时 02', 6]]);
  await checkScoreAlignment(overtime);
  await output.screenshot({ path: path.join(artifacts, '07-results-overtime.png') });
  assert.deepEqual(errors, []);
  console.log(`Program scenes smoke passed: ${artifacts}`);
  }
} finally {
  await browser?.close();
  await service.close();
}
