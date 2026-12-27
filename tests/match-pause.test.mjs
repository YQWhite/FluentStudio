import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startServer } from '../server/index.mjs';
import { createCanvasLogicContext } from '../shared/canvas-logic.mjs';
import { createMediaIntentResolver, mediaDefaults } from '../shared/media-control.mjs';
import { defaults, normalizeGsi, validateSettings } from '../shared/model.mjs';
import { createMatchPauseTracker } from '../shared/match-pause.mjs';
import { migrateSettings } from '../shared/settings-migrations.mjs';
import { captureLayout, upgradeLayoutConfiguration, validateLayoutLibrary } from '../shared/layout-library.mjs';

test('the technical-pause option is validated and older settings and saved layouts remain compatible', () => {
  assert.equal(defaults.broadcast.technicalPauseDefaultUI, false);
  const legacy = structuredClone(defaults);
  delete legacy.broadcast.technicalPauseDefaultUI;
  assert.equal(migrateSettings(legacy).settings.broadcast.technicalPauseDefaultUI, false);
  const configuration = captureLayout(legacy);
  const library = { version: 2, activeId: 'layout-legacy', items: [{ id: 'layout-legacy', name: 'Legacy', configuration, createdAt: 0, updatedAt: 0 }] };
  assert.doesNotThrow(() => validateLayoutLibrary(library, validateSettings));
  assert.equal(upgradeLayoutConfiguration(configuration).broadcast.technicalPauseDefaultUI, false);
  for (const value of ['true', 1, null, {}]) assert.throws(() => validateSettings({ broadcast: { technicalPauseDefaultUI: value } }));
  for (const value of [false, true]) assert.doesNotThrow(() => validateSettings({ broadcast: { technicalPauseDefaultUI: value } }));
});

function packet(phase, countdown, ct, t, options = {}) {
  return {
    provider: { appid: 730 },
    map: {
      name: options.name ?? 'de_mirage', phase: 'live', round: options.round ?? 6,
      team_ct: { score: 3, timeouts_remaining: ct },
      team_t: { score: 3, timeouts_remaining: t },
    },
    round: { phase: options.roundPhase ?? 'freezetime' },
    phase_countdowns: { phase, phase_ends_in: countdown },
    previously: options.previously,
  };
}

test('live GSI distinguishes explicit and unconfirmed pauses from tactical pauses for both HUD and music', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-match-pause-'));
  const service = await startServer({ port: 0, dataDir });
  const origin = `http://127.0.0.1:${service.port}`;
  const token = fs.readFileSync(path.join(dataDir, 'gsi-token'), 'utf8').trim();
  const media = structuredClone(mediaDefaults);
  media.pause = { ...media.pause, enabled: true, splitSides: true, asset: '/uploads/neutral.wav', CT: '/uploads/ct.wav', T: '/uploads/t.wav' };
  for (const key of ['splitKinds', 'technical', 'tactical']) delete media.pause[key];
  const resolver = createMediaIntentResolver();
  const splitResolver = createMediaIntentResolver();
  const byType = { ...media, pause: { ...media.pause, splitKinds: true, technical: '/uploads/technical.wav', tactical: '/uploads/tactical.wav', T: '' } };
  try {
    async function expectPause(input, expected, asset, splitAsset = asset) {
      const response = await fetch(origin + '/gsi', {
        method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' },
        body: JSON.stringify({ ...input, auth: { token } }),
      });
      assert.equal(response.status, 200, await response.text());
      const { match, gsi } = await (await fetch(origin + '/api/state', { headers: { connection: 'close' } })).json();
      assert.equal(match.phase, expected);
      assert.equal(gsi.phase_countdowns.phase, input.phase_countdowns.phase);
      const context = createCanvasLogicContext({ match, gsi });
      assert.equal(context.state.timeout, Boolean(asset));
      assert.equal(context.state.technical, expected === 'paused');
      assert.equal(context.state.pauseSideCT, expected === 'timeout_ct');
      assert.equal(context.state.pauseSideT, expected === 'timeout_t');
      assert.equal(resolver.update(media, context).loops[0]?.asset, asset);
      assert.equal(splitResolver.update(byType, context).loops[0]?.asset, splitAsset);
    }

    await expectPause(packet('freezetime', '8', 3, 3), 'freezetime');
    await expectPause(packet('timeout_ct', '120', 3, 3), 'timeout', media.pause.asset);
    await expectPause(packet('timeout_ct', '48', 2, 3, { roundPhase: 'paused' }), 'timeout_ct', media.pause.CT);
    await expectPause(packet('timeout_ct', '47', 2, 3), 'timeout_ct', media.pause.CT);
    await expectPause(packet('freezetime', '9', 2, 3), 'freezetime');
    await expectPause(packet('timeout_ct', '25', '1', 3), 'timeout_ct', media.pause.CT);
    await expectPause(packet('timeout_ct', '0', '1', 3), 'timeout_ct', media.pause.CT);
    await expectPause(packet('timeout_ct', '45', '1', 3), 'timeout', media.pause.asset);
    await expectPause(packet('freezetime', '9', 1, 3), 'freezetime');
    await expectPause(packet('timeout_t', '28', 1, 2), 'timeout_t', media.pause.T, byType.pause.tactical);
    await expectPause(packet('timeout_t', '27', 1, 2, { roundPhase: 'technical_timeout' }), 'paused', media.pause.asset, byType.pause.technical);
    await expectPause(packet('live', '99', 1, 2), 'live');
  } finally {
    await service.close();
    assert.equal(path.dirname(dataDir), os.tmpdir());
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a neutral PAUSED becomes tactical when one counter changes, including early and delayed counter packets', () => {
  const tracker = createMatchPauseTracker(); let now = 1000;
  const phase = data => tracker.resolve(normalizeGsi(data, now += 100), data).phase;
  phase(packet('freezetime', '8', 3, 3));
  assert.equal(phase(packet('paused', '30', 2, 3)), 'timeout_ct');
  assert.equal(phase(packet('paused', '29', undefined, 3)), 'timeout_ct');
  assert.equal(phase(packet('paused', '28', 2, 3)), 'timeout_ct');
  phase(packet('freezetime', '8', 2, 3));
  assert.equal(phase(packet('paused', '30', 2, 3)), 'paused');
  assert.equal(phase(packet('paused', '29', 2, 2)), 'timeout_t');
  phase(packet('live', '50', 2, 2));
  assert.equal(phase(packet('freezetime', '8', 1, 2)), 'freezetime');
  assert.equal(phase(packet('paused', '30', 1, 2)), 'timeout_ct');
  assert.equal(phase(packet('technical_timeout', '29', 1, 2)), 'paused');
});

test('ambiguous, stale and cross-match timeout counts cannot assign a pause side', () => {
  const tracker = createMatchPauseTracker(); let now = 1000;
  const phase = data => tracker.resolve(normalizeGsi(data, now += 100), data).phase;
  phase(packet('freezetime', '8', 3, 3));
  assert.equal(phase(packet('paused', '30', 2, 2)), 'paused');
  phase(packet('live', '30', 2, 2));
  assert.equal(phase(packet('paused', '30', 1, 2, { name: 'de_nuke' })), 'paused');
  tracker.reset(); phase(packet('freezetime', '8', 3, 3));
  phase(packet('freezetime', '7', 2, 3)); now += 9000;
  assert.equal(phase(packet('paused', '30', 2, 3)), 'paused');
});

test('connecting mid-pause needs evidence of a tactical timeout from this map and round', () => {
  const tracker = createMatchPauseTracker();
  let now = 1000;
  const phase = data => tracker.resolve(normalizeGsi(data, now += 100), data).phase;
  assert.equal(phase(packet('timeout_ct', '25', 1, 3)), 'timeout');
  assert.equal(phase(packet('timeout_ct', '24', 1, 3)), 'timeout');
  assert.equal(phase(packet('timeout_ct', '23', 0, 3, { name: 'de_nuke', previously: { map: { team_ct: { timeouts_remaining: 1 } } } })), 'timeout');
  tracker.reset();
  assert.equal(phase(packet('timeout_ct', '0', 1, 3)), 'timeout');
  tracker.reset();
  const previously = { map: { name: 'de_mirage', team_t: { timeouts_remaining: 3 } } };
  assert.equal(phase(packet('timeout_t', '29', 3, 2, { previously })), 'timeout_t');
});
