import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasCatalog, canvasNodeMap, canvasDefaults, canvasKindLabels, canvasSourceLabels, getCanvasCatalog, getCanvasNodeMap, canvasAncestors, canvasCss } from '../shared/canvas-layout.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';

test('every stock canvas node declares a labeled kind, source, precise binding and explanation', () => {
  assert.equal(new Set(canvasCatalog.map((entry) => entry.id)).size, canvasCatalog.length);
  for (const entry of canvasCatalog) {
    assert.ok(Object.hasOwn(canvasKindLabels, entry.kind), `${entry.id}: unknown kind ${entry.kind}`);
    assert.ok(Object.hasOwn(canvasSourceLabels, entry.source), `${entry.id}: unknown source ${entry.source}`);
    assert.equal(typeof entry.text, 'boolean', `${entry.id}: preserves text-editing flag`);
    assert.ok(entry.selector && entry.binding && entry.description, `${entry.id}: metadata must not be empty`);
    if (entry.text) assert.ok(['gsi', 'text'].includes(entry.kind), `${entry.id}: text cannot become an image or group`);
    assert.equal(entry.assetPolicy, entry.kind === 'steam-image' ? 'steamid' : entry.kind === 'image' ? 'config' : 'none');
    assert.ok(Object.isFrozen(entry));
  }
});
test('broadcast scenes expose replaceable assets and independent score and results layers', () => {
  for (const id of ['bp.backdrop.liquid', 'bp.card7.cover', 'results.backdrop.liquid', 'results.hero.poster', 'results.teamA.logo', 'results.teamB.logo']) {
    assert.equal(canvasNodeMap[id].assetPolicy, 'config', id);
  }
  assert.notEqual(canvasNodeMap['bp.backdrop.liquid'].selector, canvasNodeMap['results.backdrop.liquid'].selector);
  assert.equal(canvasNodeMap['results.history'].parent, 'results');
  assert.equal(canvasNodeMap['results.economy.chart'].kind, 'gsi-graphic');
  for (const team of ['A', 'B']) {
    assert.equal(canvasNodeMap[`results.score${team}`].parent, 'results.mapScore');
    for (let slot = 1; slot <= 5; slot++) for (const field of ['name', 'kills', 'deaths', 'assists', 'rating']) {
      const row = `results.player${team}${slot}`;
      assert.equal(canvasNodeMap[`${row}.${field}`].kind, 'gsi');
      assert.equal(canvasNodeMap[`${row}.${field}`].parent, row);
    }
  }
  assert.equal(canvasNodeMap['results.history.round42.number'].kind, 'gsi');
});
test('player names, health, economy, ammunition, scores and timers are classified as live text', () => {
  for (const id of ['scoreboard.scoreA', 'scoreboard.scoreB', 'scoreboard.time', 'scoreboard.phase', 'scoreboard.alive', 'focus.name', 'focus.hp', 'focus.ammoValue', 'focus.ammoReserve', 'round.score', 'round.impact.name', 'timeout.time', 'timeout.count']) {
    assert.equal(canvasNodeMap[id].kind, 'gsi', id);
    assert.ok(['gsi', 'mixed'].includes(canvasNodeMap[id].source), id);
  }
  for (const side of ['rosterLeft', 'rosterRight']) for (let slot = 1; slot <= 5; slot++) {
    for (const field of ['name', 'hp', 'money', 'kd', 'ammo']) assert.equal(canvasNodeMap[`${side}.player${slot}.${field}`].kind, 'gsi');
  }
  assert.equal(canvasNodeMap['presentation.team1.player1.name'].kind, 'gsi');
});
test('each player image follows a specific SteamID binding instead of offering a blanket asset override', () => {
  const images = canvasCatalog.filter((entry) => entry.kind === 'steam-image');
  assert.equal(images.length, 33);
  for (const entry of images) {
    assert.equal(entry.source, 'steamid'); assert.equal(entry.assetPolicy, 'steamid');
    assert.match(entry.binding, /steamid|steamId/i);
    assert.ok(entry.playerBinding); assert.ok(Object.isFrozen(entry.playerBinding));
  }
  assert.deepEqual(canvasNodeMap['rosterRight.player3.portrait'].playerBinding, { kind: 'roster', team: 'B', slot: 3, asset: 'avatar' });
  assert.deepEqual(canvasNodeMap['focus.avatar'].playerBinding, { kind: 'observed', asset: 'avatar' });
  assert.deepEqual(canvasNodeMap['focus.portrait'].playerBinding, { kind: 'observed', asset: 'portrait' });
  assert.deepEqual(canvasNodeMap['round.impact.avatar'].playerBinding, { kind: 'impact', asset: 'avatar' });
  assert.deepEqual(canvasNodeMap['timeout.equipment.left.player2.avatar'].playerBinding, { kind: 'roster', team: 'A', slot: 2, asset: 'avatar' });
  assert.deepEqual(canvasNodeMap['presentation.team2.player5.avatar'].playerBinding, { kind: 'lineup', team: 'B', slot: 5, asset: 'avatar' });
});
test('camera media is separate from its SteamID avatar and configured assets remain independently editable', () => {
  assert.equal(canvasNodeMap['focus.camera'].kind, 'media');
  assert.equal(canvasNodeMap['focus.avatar'].selector, '.focus-camera .camera-fallback > .camera-view-avatar');
  assert.equal(canvasNodeMap['focus.avatar'].parent, 'focus.camera');
  for (const id of ['scoreboard.logoA', 'scoreboard.logoB', 'scoreboard.emblem', 'watermark', 'announcement.brand', 'timeout.brand.logo', 'timeout.coach.left.avatar']) {
    assert.equal(canvasNodeMap[id].kind, 'image', id); assert.equal(canvasNodeMap[id].assetPolicy, 'config', id);
  }
  for (const id of ['radar', 'radar.image', 'focus.weapon', 'scoreboard.bomb', 'rosterLeft.player1.equipment']) assert.equal(canvasNodeMap[id].kind, 'gsi-graphic', id);
  assert.equal(canvasNodeMap['scoreboard.winsA'].kind, 'graphic'); assert.equal(canvasNodeMap['scoreboard.winsA'].source, 'settings');
  assert.equal(canvasNodeMap['sponsor.image'].kind, 'media');
});
test('metadata filters can reveal deeply nested matching nodes through all parent groups', () => {
  const steam = canvasCatalog.filter((entry) => entry.kind === 'steam-image' && entry.source === 'steamid');
  const reachable = new Set(steam.flatMap((entry) => [entry.id, ...canvasAncestors(entry.id)]));
  for (const id of ['rosterLeft', 'rosterLeft.player1', 'rosterLeft.player1.portrait', 'timeout', 'timeout.equipment.right', 'presentation', 'presentation.team2', 'presentation.team2.player5']) assert.ok(reachable.has(id), id);
  assert.equal(steam.some((entry) => entry.id === 'scoreboard.scoreA'), false);
});
test('custom text, image, JSON GSI and SteamID image elements expose consistent source metadata', () => {
  const elements = ['text', 'image', 'gsi', 'steam-image'].map((type) => createCanvasElement(type));
  const config = { ...canvasDefaults, elements };
  const map = getCanvasNodeMap(config);
  assert.equal(getCanvasCatalog(config).length, canvasCatalog.length + 4);
  const expected = { text: 'settings', image: 'settings', gsi: 'gsi', 'steam-image': 'steamid' };
  for (const element of elements) {
    assert.equal(map[element.id].kind, element.type); assert.equal(map[element.id].source, expected[element.type]);
    assert.ok(map[element.id].custom); assert.ok(map[element.id].binding); assert.ok(map[element.id].description);
  }
  assert.equal(canvasCss(canvasDefaults), '', 'Metadata introduces no default HUD style changes');
});
test('configuration hints point to the correct workflow instead of confusing match assets with player customization', () => {
  for (const id of ['scoreboard.event', 'scoreboard.stage', 'presentation.team1.logo', 'timeout.coach.left.avatar', 'sponsor.image']) assert.match(canvasNodeMap[id].description, /比赛准备/, id);
  assert.match(canvasNodeMap['rosterLeft.player1.portrait'].description, /自定义/, 'SteamID-linked assets point to player customization');
  assert.equal(canvasSourceLabels.settings, '配置数据', 'Source label does not imply a specific navigation page');
});
