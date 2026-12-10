import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, emptyMatch } from '../shared/model.mjs';
import { createCanvasElement, validateCanvasElement } from '../shared/canvas-elements.mjs';
import { resolveCanvasPlayerImage } from '../shared/canvas-player-images.mjs';

const idA = '76561198000000001', idB = '76561198000000002';
function fixture() {
  const settings = structuredClone(defaults);
  settings.library.players = [
    { steamId: idA, name: 'Alpha', avatar: '/uploads/alpha.png', portrait: '/uploads/alpha-body.png' },
    { steamId: idB, name: 'Bravo', avatar: '/uploads/bravo.png', portrait: '' },
  ];
  const match = { ...emptyMatch(), players: [{ id: idA, name: 'GSI Alpha', team: 'CT' }, { id: idB, name: 'GSI Bravo', team: 'T' }], observed: idA, teamSides: { A: 'CT', B: 'T' } };
  return { settings, match };
}

test('SteamID image schema persists a distinct typed binding without changing old elements', () => {
  const element = createCanvasElement('steam-image');
  assert.deepEqual([element.playerSource, element.playerSlot, element.steamId, element.assetField], ['observed', 1, '', 'avatar']);
  assert.equal(createCanvasElement('image').playerSource, undefined);
  assert.deepEqual(validateCanvasElement(element), element);
  for (const patch of [{ playerSource: 'constructor' }, { playerSlot: 0 }, { playerSlot: 1.1 }, { playerSlot: 6 }, { steamId: Number(idA) }, { steamId: '__proto__' }, { assetField: 'cameraUrl' }]) assert.throws(() => validateCanvasElement({ ...element, ...patch }));
});

test('observed images follow SteamID changes and current library updates without retaining prior portraits', () => {
  const { settings, match } = fixture(), element = createCanvasElement('steam-image');
  assert.equal(resolveCanvasPlayerImage(element, settings, match).src, '/uploads/alpha.png');
  assert.equal(resolveCanvasPlayerImage(element, settings, { ...match, observed: idB }).src, '/uploads/bravo.png');
  settings.library.players[0].avatar = '/uploads/updated.png';
  assert.equal(resolveCanvasPlayerImage(element, settings, match).src, '/uploads/updated.png');
  assert.equal(resolveCanvasPlayerImage(element, settings, { ...match, observed: '' }).src, '');
  const portrait = { ...element, assetField: 'portrait', asset: '/assets/fallback.png' };
  assert.equal(resolveCanvasPlayerImage(portrait, settings, match).src, '/uploads/alpha-body.png');
  assert.equal(resolveCanvasPlayerImage(portrait, settings, { ...match, observed: idB }).src, '/assets/fallback.png');
});

test('roster sources follow the actual A/B sides and row order; fixed SteamID works before the player connects', () => {
  const { settings, match } = fixture(), element = createCanvasElement('steam-image', { playerSource: 'rosterLeft' });
  assert.equal(resolveCanvasPlayerImage(element, settings, match).steamId, idA);
  assert.equal(resolveCanvasPlayerImage(element, settings, { ...match, teamSides: { A: 'T', B: 'CT' } }).steamId, idB);
  assert.equal(resolveCanvasPlayerImage({ ...element, playerSlot: 2 }, settings, match).src, '');
  const fixed = { ...element, playerSource: 'steamId', steamId: idA };
  assert.equal(resolveCanvasPlayerImage(fixed, settings, emptyMatch()).src, '/uploads/alpha.png');
  settings.players[idA] = { avatar: '/uploads/legacy.png' };
  assert.equal(resolveCanvasPlayerImage(fixed, settings, emptyMatch()).src, '/uploads/legacy.png');
});
