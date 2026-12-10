import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasCatalog, canvasDefaults, canvasCss, getCanvasCatalog, getCanvasDefaultZ, getCanvasStackScope, validateCanvas } from '../shared/canvas-layout.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';
import { canvasLayerEffectiveOrder, canvasLayerUnits } from '../shared/canvas-layer-order.mjs';

test('every catalog node has an explicit stable default priority without adding default overrides', () => {
  for (const node of canvasCatalog) {
    assert.equal(Number.isSafeInteger(node.defaultZ), true, node.id);
    assert.equal(node.defaultZ, getCanvasDefaultZ(node.id));
    assert.equal(node.stackScope, getCanvasStackScope(node.id));
  }
  const custom = createCanvasElement('rectangle', { id: 'custom_priority_default' });
  assert.equal(getCanvasCatalog({ elements: [custom] }).find(node => node.id === custom.id).defaultZ, 150);
  assert.deepEqual(canvasDefaults.nodes, {}); assert.equal(canvasCss(canvasDefaults), '');
});

test('group outer priority and member inner priority generate one contiguous paint block', () => {
  const elements = ['one', 'two', 'outside'].map(name => createCanvasElement('rectangle', { id: 'custom_priority_' + name }));
  const config = validateCanvas({ version: 1, elements, nodes: {
    custom_priority_one: { z: -9999 }, custom_priority_two: { z: 10000 }, custom_priority_outside: { z: 8500 },
  }, groups: [{ id: 'priority_group', name: '原子图层组', z: 9000, nodes: ['custom_priority_one', 'custom_priority_two'] }] });
  const members = canvasLayerEffectiveOrder(config).filter(id => id.startsWith('custom_priority_'));
  assert.deepEqual(members, ['custom_priority_two', 'custom_priority_one', 'custom_priority_outside']);
  config.groups[0].z = 8000;
  assert.deepEqual(canvasLayerEffectiveOrder(config).filter(id => id.startsWith('custom_priority_')), ['custom_priority_outside', 'custom_priority_two', 'custom_priority_one']);
  assert.equal(canvasLayerUnits(config).find(unit => unit.id === 'priority_group').z, 8000);
  for (const z of [NaN, Infinity, '1', 10001, -10001, 1.5]) assert.throws(() => validateCanvas({ ...config, groups: [{ ...config.groups[0], z }] }));
  const old = validateCanvas({ ...config, groups: [{ id: 'old_group', name: '旧分组', nodes: ['custom_priority_one', 'custom_priority_two'] }] });
  assert.equal(Object.hasOwn(old.groups[0], 'z'), false, 'Old groups are not rewritten just to add a priority');
});

test('catalog identifies protected native sublayers rather than pretending every logical sibling shares one scope', () => {
  assert.equal(getCanvasStackScope('custom_priority_one'), '$stage');
  assert.equal(getCanvasStackScope('scoreboard'), '$stage');
  assert.equal(getCanvasStackScope('rosterLeft.player1.name'), getCanvasStackScope('rosterLeft.player1.kd'));
  assert.notEqual(getCanvasStackScope('rosterLeft.player1.name'), getCanvasStackScope('rosterLeft.player1.portrait'));
  assert.notEqual(getCanvasStackScope('timeout.equipment.left.player1.avatar'), getCanvasStackScope('timeout.equipment.left.player1.money'));
});
