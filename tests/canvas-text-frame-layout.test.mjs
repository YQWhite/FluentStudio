import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasCss, canvasDefaults, validateCanvas } from '../shared/canvas-layout.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';

test('optional text frames round-trip through node validation and clip bound pseudo content as well as ordinary names', () => {
  const frame = { width: 92, height: 23, overflow: 'ellipsis', wrap: false };
  const config = validateCanvas({ ...structuredClone(canvasDefaults), nodes: {
    'rosterLeft.player1.name': { frame },
    'scoreboard.stage': { frame, binding: { source: 'setting', path: 'stage' } },
  } });
  assert.deepEqual(config.nodes['rosterLeft.player1.name'].frame, frame);
  const css = canvasCss(config);
  assert.match(css, /width:92px!important/); assert.match(css, /height:23px!important/);
  assert.match(css, /overflow:hidden!important/); assert.match(css, /text-overflow:ellipsis!important/);
  assert.match(css, /data-ui-node="scoreboard.stage"\]\[data-canvas-custom="true"\]::after/);
  const wrapping = canvasCss(validateCanvas({ ...config, nodes: { 'rosterLeft.player1.name': { frame: { ...frame, overflow: 'clip', wrap: true } } } }));
  assert.match(wrapping, /white-space:normal!important/); assert.match(wrapping, /overflow-wrap:anywhere!important/);
  assert.equal(canvasCss(canvasDefaults), '');
  assert.deepEqual(validateCanvas({ ...canvasDefaults, nodes: { 'scoreboard.stage': { frame: undefined } } }).nodes, {});
});

test('text, GSI and setting custom frames are safe while ordinary image and design geometry nodes reject them', () => {
  const frame = { width: 60, height: 16, overflow: 'clip', wrap: false };
  for (const type of ['text', 'gsi', 'setting']) {
    const element = createCanvasElement(type);
    const config = validateCanvas({ ...canvasDefaults, elements: [element], nodes: { [element.id]: { frame } } });
    assert.deepEqual(config.nodes[element.id].frame, frame);
  }
  for (const type of ['image', 'steam-image', 'rectangle', 'curve']) {
    const element = createCanvasElement(type);
    assert.throws(() => validateCanvas({ ...canvasDefaults, elements: [element], nodes: { [element.id]: { frame } } }), /文字图层/);
  }
  assert.throws(() => validateCanvas({ ...canvasDefaults, nodes: { 'scoreboard.logoA': { frame } } }), /文字图层/);
  for (const invalid of [{ ...frame, width: NaN }, { ...frame, height: 0 }, { ...frame, css: 'position:fixed' }, { ...frame, overflow: 'scroll' }]) {
    assert.throws(() => validateCanvas({ ...canvasDefaults, nodes: { 'scoreboard.stage': { frame: invalid } } }));
  }
});
