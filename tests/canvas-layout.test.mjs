import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasDefaults, canvasCatalog, canvasNodeMap, getCanvasCatalog, getCanvasNodeMap, validateCanvas, canvasAncestors, canvasSelectionRoots, canvasLocked, canvasOffset, canvasCss, canvasSnap, canvasResize } from '../shared/canvas-layout.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';

test('canvas catalog covers HUD roots, ten player rows and meaningful inner text/image nodes with acyclic parents', () => {
  assert.ok(canvasCatalog.length > 200);
  assert.equal(new Set(canvasCatalog.map((entry) => entry.id)).size, canvasCatalog.length);
  for (const id of ['scoreboard', 'radar', 'rosterLeft', 'rosterRight', 'focus', 'series', 'round', 'timeout', 'sponsor', 'watermark', 'presentation', 'announcement']) assert.ok(canvasNodeMap[id]);
  for (const side of ['rosterLeft', 'rosterRight']) for (let i = 1; i <= 5; i++) for (const child of ['name', 'hp', 'weapon', 'ammo', 'portrait']) assert.ok(canvasNodeMap[`${side}.player${i}.${child}`]);
  for (const entry of canvasCatalog) {
    assert.ok(entry.selector);
    assert.ok(!entry.parent || canvasNodeMap[entry.parent]);
    assert.equal(new Set(canvasAncestors(entry.id)).size, canvasAncestors(entry.id).length);
    assert.equal(canvasAncestors(entry.id).includes(entry.id), false);
  }
});
test('canvas validation accepts parent-normalized deltas, single object resets, and plain text without changing original values', () => {
  const valid = validateCanvas({ version: 1, nodes: { scoreboard: { x: 0.25, y: -0.1, z: 8, locked: true }, 'scoreboard.scoreA': { prefix: 'A: ', suffix: '分', text: '' } }, groups: [{ id: 'main_group', name: '比赛信息', nodes: ['scoreboard', 'radar', 'scoreboard'] }] });
  assert.equal(valid.nodes.scoreboard.x, 0.25);
  assert.equal(valid.nodes['scoreboard.scoreA'].text, undefined);
  assert.deepEqual(valid.groups[0].nodes, ['scoreboard', 'radar']);
  assert.deepEqual(validateCanvas({ version: 1, nodes: {}, groups: [] }), canvasDefaults);
  assert.deepEqual(validateCanvas({ nodes: { scoreboard: { x: 0, y: 0, z: 0, hidden: false, locked: false } } }).nodes, { scoreboard: { z: 0 } });
});
test('canvas validation rejects unknown/prototype nodes, nonfinite positions, HTML structures and unbounded data', () => {
  for (const value of [null, [], { nodes: { missing: { x: 1 } } }, { nodes: { scoreboard: { x: Infinity } } }, { nodes: { scoreboard: { y: 5.1 } } }, { nodes: { scoreboard: { z: 1.5 } } }, { nodes: { scoreboard: { hidden: 1 } } }, { nodes: { scoreboard: { prefix: 'not-text-node' } } }, { nodes: { 'focus.name': { text: 'x'.repeat(201) } } }, { nodes: { 'focus.name': { html: '<b>bad</b>' } } }, { groups: [{ id: 'bad group', name: 'x', nodes: ['radar'] }] }, { groups: [{ id: 'valid', name: 'x', nodes: ['missing'] }] }, JSON.parse('{"nodes":{"__proto__":{"x":1}}}')]) assert.throws(() => validateCanvas(value));
  const css = canvasCss({ nodes: { 'focus.name': { text: '";}body{color:red}', prefix: '</style>' }, scoreboard: { x: 0.1, z: 99 } } });
  assert.ok(css.includes('translate:'));
  assert.equal(css.includes('body'), false);
  assert.equal(css.includes('</style>'), false);
});
test('moving a selected parent does not move selected descendants twice; locks inherit through logical groups', () => {
  assert.deepEqual(canvasSelectionRoots(['scoreboard', 'scoreboard.clock', 'scoreboard.time', 'radar']), ['scoreboard', 'radar']);
  assert.equal(canvasLocked({ nodes: { scoreboard: { locked: true } } }, 'scoreboard.time'), true);
  assert.equal(canvasLocked({ nodes: { scoreboard: { locked: true } } }, 'radar'), false);
});
test('normalized parent offsets scale identically at 1080p and 4K', () => {
  const config = { nodes: { scoreboard: { x: 0.125, y: 0.25 }, 'focus.name': { x: -0.2, y: 0.5 } } };
  assert.deepEqual(canvasOffset(config, 'scoreboard', { width: 1920, height: 1080 }), { x: 240, y: 270 });
  assert.deepEqual(canvasOffset(config, 'scoreboard', { width: 3840, height: 2160 }), { x: 480, y: 540 });
  assert.deepEqual(canvasOffset(config, 'focus.name', { width: 100, height: 32 }), { x: -20, y: 16 });
  assert.deepEqual(canvasOffset(config, 'focus.name', { width: 200, height: 64 }), { x: -40, y: 32 });
});
test('snap math uses canvas/parent/peer edges and centers, with an explicit screen-space threshold', () => {
  const rect = { x: 95, y: 194, width: 10, height: 10 };
  const snapped = canvasSnap(rect, [{ x: 100, y: 200, width: 0, height: 0 }], 6);
  assert.equal(snapped.dx, 0); assert.equal(snapped.dy, 1);
  assert.equal(snapped.guideX, 100); assert.equal(snapped.guideY, 200);
  const distant = canvasSnap({ ...rect, x: 10, y: 10 }, [{ x: 100, y: 200, width: 0, height: 0 }], 6);
  assert.equal(distant.guideX, null); assert.equal(distant.guideY, null);
});
test('uniform corner resize preserves the opposite corner and clamps scale for every existing element', () => {
  const rect = { x: 100, y: 200, width: 400, height: 100 };
  assert.deepEqual(canvasResize(rect, 'se', { x: 900, y: 400 }), { x: 100, y: 200, width: 800, height: 200, scale: 2 });
  assert.deepEqual(canvasResize(rect, 'nw', { x: -300, y: 100 }), { x: -300, y: 100, width: 800, height: 200, scale: 2 });
  assert.equal(canvasResize(rect, 'se', { x: 10000, y: 20000 }).scale, 5);
  assert.equal(canvasResize(rect, 'se', { x: -1000, y: -1000 }).scale, 0.1);
  assert.equal(validateCanvas({ nodes: { scoreboard: { scale: 1 } } }).nodes.scoreboard, undefined);
  for (const scale of [0, 0.09, 5.01, Infinity, '2']) assert.throws(() => validateCanvas({ nodes: { scoreboard: { scale } } }));
  assert.match(canvasCss({ nodes: { scoreboard: { scale: 2 } } }), /scale:2 !important/);
});
test('custom text/image/GSI roots participate in selection, locks, groups and safe CSS without changing stock defaults', () => {
  const element = createCanvasElement('gsi', { id: 'custom_unit_test', gsiPath: 'player.state.health' });
  const config = validateCanvas({ elements: [element], nodes: { [element.id]: { x: 0.25, y: 0.2, scale: 1.5, z: 0, locked: true, css: 'opacity: 0.8;' } }, groups: [{ id: 'customs', name: '自定义', nodes: [element.id, 'scoreboard'] }] });
  assert.equal(getCanvasCatalog(config).length, canvasCatalog.length + 1);
  assert.equal(getCanvasNodeMap(config)[element.id].kind, 'gsi');
  assert.deepEqual(canvasSelectionRoots([element.id, 'focus.name'], config), [element.id, 'focus.name']);
  assert.equal(canvasLocked(config, element.id), true);
  assert.match(canvasCss(config), /opacity:0.8!important/);
  assert.throws(() => validateCanvas({ nodes: { custom_missing: { scale: 2 } } }));
  assert.throws(() => validateCanvas({ elements: [{ ...element, id: '__proto__' }] }));
  assert.equal(canvasCss(canvasDefaults), '');
});
test('built-in typography and image overrides are optional and scoped to edited nodes', () => {
  const config = validateCanvas({ nodes: { 'focus.name': { typography: { fontSize: 40, fontFamily: 'Georgia', color: '#ff0000', align: 'right' } }, 'scoreboard.logoA': { asset: '/assets/logos/g2.webp' } } });
  assert.equal(config.nodes['focus.name'].typography.fontSize, 40);
  assert.equal(config.nodes['scoreboard.logoA'].asset, '/assets/logos/g2.webp');
  assert.match(canvasCss(config), /font-size:40px !important/);
  assert.throws(() => validateCanvas({ nodes: { 'focus.name': { typography: { fontSize: 201 } } } }));
  assert.throws(() => validateCanvas({ nodes: { 'scoreboard.logoA': { asset: 'https://bad.example/image.png' } } }));
});
