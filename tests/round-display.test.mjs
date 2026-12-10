import assert from 'node:assert/strict';
import test from 'node:test';
import { defaults, validateSettings } from '../shared/model.mjs';
import { createRoundDisplayTracker, hasMapScores, overtimeTarget } from '../shared/round-display.mjs';
import { captureLayout, upgradeLayoutConfiguration } from '../shared/layout-library.mjs';

const frame = (roundIndex, CT, T, patch = {}) => ({
  map: 'de_mirage', providerId: 'fixture', roundIndex,
  phase: 'live', roundState: 'live', mapPhase: 'live',
  teamSides: { A: 'CT', B: 'T' }, score: { CT, T }, ...patch,
});
const map = (value) => ({
  name: value.map, round: value.roundIndex,
  team_ct: { score: value.score.CT }, team_t: { score: value.score.T },
});

test('halftime award appears once before map score changes and survives delayed score and side updates', () => {
  const tracker = createRoundDisplayTracker();
  const update = (f, scoresPresent = true) => tracker.update(defaults, f, map(f), scoresPresent);
  assert.equal(update(frame(11, 7, 4)), undefined);
  const win = frame(11, 7, 4, { phase: 'over', roundState: 'over', winner: 'CT' });
  assert.deepEqual(update(win), { A: 8, B: 4 });
  assert.deepEqual(update(win), { A: 8, B: 4 });
  const swapped = { A: 'T', B: 'CT' };
  assert.deepEqual(update(frame(12, 4, 7, { phase: 'intermission', mapPhase: 'intermission', teamSides: swapped })), { A: 8, B: 4 });
  assert.deepEqual(update(frame(12, 0, 0, { phase: 'intermission', teamSides: swapped }), false), { A: 8, B: 4 });
  assert.equal(update(frame(12, 4, 8, { phase: 'freezetime', roundState: 'freezetime', teamSides: swapped })), undefined);
  assert.deepEqual(update(frame(12, 4, 8, { phase: 'over', roundState: 'over', winner: 'CT', teamSides: swapped })), { A: 8, B: 5 });
});

test('already counted rounds, unobserved outcomes, resets and partial score packets do not add a phantom point', () => {
  const tracker = createRoundDisplayTracker();
  const update = (f) => tracker.update(defaults, f, map(f), true);
  assert.equal(update(frame(11, 7, 4, { phase: 'over', roundState: 'over', winner: 'CT' })), undefined);
  update(frame(11, 7, 4));
  assert.deepEqual(update(frame(12, 8, 4, { phase: 'over', roundState: 'over', winner: 'CT' })), { A: 8, B: 4 });
  assert.equal(update(frame(12, 8, 4, { phase: 'gameover' })), undefined);
  assert.equal(update(frame(0, 0, 0, { phase: 'freezetime', map: 'de_nuke' })), undefined);
  assert.equal(hasMapScores({ team_ct: { score: '4' }, team_t: { score: 8 } }), true);
  assert.equal(hasMapScores({ team_ct: { score: null }, team_t: { score: 8 } }), false);
});

test('halftime can recover the closing result from round history if the over packet was skipped', () => {
  const tracker = createRoundDisplayTracker();
  const live = frame(11, 5, 6);
  tracker.update(defaults, live, map(live), true);
  const half = frame(12, 5, 6, { phase: 'intermission', roundState: '', mapPhase: 'intermission' });
  assert.deepEqual(tracker.update(defaults, half, { ...map(half), round_wins: { 12: 't_win_elimination' } }, true), { A: 5, B: 7 });
  assert.deepEqual(tracker.update(defaults, { ...half, map: 'unknown' }, undefined, false), { A: 5, B: 7 });
});

test('the last round also stays updated if a game-over packet arrives before the official score', () => {
  const tracker = createRoundDisplayTracker();
  const update = (f) => tracker.update(defaults, f, map(f), true);
  update(frame(21, 12, 9));
  assert.deepEqual(update(frame(21, 12, 9, { phase: 'gameover', winner: 'CT' })), { A: 13, B: 9 });
  assert.deepEqual(update(frame(22, 12, 9, { phase: 'gameover' })), { A: 13, B: 9 });
  assert.equal(update(frame(22, 13, 9, { phase: 'gameover' })), undefined);
});

test('overtime win target respects configured halves and repeated 3-3 splits', () => {
  const expected = [[23,null], [24,16], [26,16], [29,16], [30,19], [36,22]];
  for (const [roundIndex, target] of expected) assert.equal(overtimeTarget(defaults.matchRules, { roundIndex }), target);
  assert.equal(overtimeTarget({ regulationHalf: 15, overtimeHalf: 2 }, { roundIndex: 34 }), 20);
});

test('overtime preferences apply without requiring new fields in saved layouts', () => {
  const old = captureLayout(defaults);
  delete old.broadcast.overtimePersistent;
  delete old.broadcast.overtimeIntroSeconds;
  const migrated = upgradeLayoutConfiguration(old);
  assert.equal(migrated.broadcast.overtimePersistent, true);
  assert.equal(migrated.broadcast.overtimeIntroSeconds, 10);
  assert.throws(() => validateSettings({ broadcast: { overtimeIntroSeconds: 61 } }));
  assert.doesNotThrow(() => validateSettings({ broadcast: { overtimePersistent: false, overtimeIntroSeconds: 4 } }));
});
