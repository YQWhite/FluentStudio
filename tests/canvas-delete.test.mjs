import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasCatalog, canvasDefaults, canvasDeleted, canvasCss, validateCanvas, deleteCanvasSelection, restoreCanvasSelection } from '../shared/canvas-layout.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';

test('default deletion is a separate persistent tombstone; restoring keeps original ID, position and other overrides', () => {
  const config = validateCanvas({ nodes: { scoreboard: { x: 0.1, scale: 1.5, hidden: true } } });
  const deleted = deleteCanvasSelection(config, ['scoreboard']);
  assert.equal(deleted.nodes.scoreboard.deleted, true); assert.equal(deleted.nodes.scoreboard.hidden, true);
  assert.equal(canvasDeleted(deleted, 'scoreboard.time'), true); assert.equal(canvasDeleted(deleted, 'radar'), false);
  assert.equal(canvasCatalog.some((entry) => entry.id === 'scoreboard'), true);
  const reloaded = validateCanvas(JSON.parse(JSON.stringify(deleted))); assert.equal(reloaded.nodes.scoreboard.deleted, true);
  const restored = restoreCanvasSelection(reloaded, ['scoreboard.time']);
  assert.equal(restored.nodes.scoreboard.deleted, undefined); assert.equal(restored.nodes.scoreboard.x, 0.1);
  assert.equal(restored.nodes.scoreboard.scale, 1.5); assert.equal(restored.nodes.scoreboard.hidden, true);
  assert.equal(config.nodes.scoreboard.deleted, undefined);
});
test('mixed custom and stock group deletion removes custom references but preserves restoreable stock layers', () => {
  const custom = createCanvasElement('text', { id: 'custom_delete' });
  const config = validateCanvas({ elements: [custom], nodes: { custom_delete: { x: 0.5 } }, groups: [{ id: 'mixed', name: 'Mixed', nodes: ['scoreboard', custom.id] }] });
  const deleted = deleteCanvasSelection(config, ['scoreboard', 'scoreboard.time', custom.id]);
  assert.equal(deleted.elements.length, 0); assert.equal(deleted.nodes[custom.id], undefined);
  assert.deepEqual(deleted.groups[0].nodes, ['scoreboard']); assert.equal(deleted.nodes.scoreboard.deleted, true);
  assert.equal(deleted.nodes['scoreboard.time'], undefined, 'Parent deletion applies to its subtree without rewriting children');
});
test('inherited locks prevent keyboard, group and direct deletion; hide remains independent', () => {
  const config = validateCanvas({ nodes: { scoreboard: { locked: true }, radar: { hidden: true } } });
  const deleted = deleteCanvasSelection(config, ['scoreboard.time', 'scoreboard', 'radar']);
  assert.equal(deleted.nodes.scoreboard.deleted, undefined); assert.equal(deleted.nodes['scoreboard.time'], undefined);
  assert.equal(deleted.nodes.radar.deleted, true); assert.equal(deleted.nodes.radar.hidden, true);
  assert.throws(() => validateCanvas({ nodes: { radar: { deleted: 'yes' } } }));
  assert.deepEqual(deleteCanvasSelection(canvasDefaults, []), canvasDefaults);
});
test('tombstone CSS follows custom CSS and cannot accidentally become a visibility toggle', () => {
  const css = canvasCss({ nodes: { scoreboard: { deleted: true, css: 'display:block; color:red;' } } });
  assert.ok(css.lastIndexOf('display:none!important') > css.indexOf('display:block!important'));
  assert.equal(canvasCss({ nodes: { scoreboard: { deleted: false } } }), '');
});
