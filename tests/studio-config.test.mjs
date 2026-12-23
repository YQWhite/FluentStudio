import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaults, merge, validateSettings } from '../shared/model.mjs';
import { canvasDefaults } from '../shared/canvas-layout.mjs';
import { startServer } from '../server/index.mjs';

test('existing settings acquire the canvas and focus defaults without altering their saved values', () => {
  const legacy = { event: 'Saved event', output: { width: 3840, height: 2160 } };
  const loaded = merge(defaults, validateSettings(legacy));
  assert.equal(loaded.event, 'Saved event');
  assert.equal(loaded.output.width, 3840);
  assert.deepEqual(loaded.focus, { showAvatar: true, showAvatarBackground: true, showPortrait: true, hideDefaultAvatar: false, hideRosterDefaultAvatars: false, defaultAvatarCT: '', defaultAvatarT: '' });
  assert.deepEqual(loaded.canvas, canvasDefaults);
  for (const key of Object.keys(loaded.focus)) assert.throws(() => validateSettings({ focus: { [key]: 'false' } }), /观战/);
  assert.deepEqual(validateSettings({ focus: { showAvatar: false } }).focus, { showAvatar: false });
  for (const key of ['defaultAvatarCT', 'defaultAvatarT']) {
    assert.equal(validateSettings({focus:{[key]:'/uploads/cropped.png'}}).focus[key], '/uploads/cropped.png');
    for (const value of [false, null, 'https://example.test/image.png', '/uploads/../settings.json'])
      assert.throws(()=>validateSettings({focus:{[key]:value}}), /观战/);
  }
});

test('canvas document replacement removes old nested offsets, text and groups, then survives a restart', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-canvas-save-'));
  let server = await startServer({ port: 0, dataDir });
  const patch = (body) => fetch(`http://127.0.0.1:${server.port}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const first = { version: 1, nodes: { focus: { x: 0.1, y: -0.1, z: 17 }, 'focus.name': { x: 0.03, prefix: '[', suffix: ']', text: 'Custom nickname' } }, groups: [{ id: 'focus-group', name: '观战卡片', nodes: ['focus', 'focus.name'] }] };
    assert.equal((await patch({ canvas: first, focus: { showAvatar: false, showAvatarBackground: true } })).status, 200);
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8'));
    assert.equal(saved.canvas.nodes['focus.name'].prefix, '[');
    const response = await patch({ canvas: structuredClone(canvasDefaults) });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).canvas, canvasDefaults);
    await server.close(); server = await startServer({ port: 0, dataDir });
    const loaded = await (await fetch(`http://127.0.0.1:${server.port}/api/settings`)).json();
    assert.deepEqual(loaded.canvas, canvasDefaults);
    assert.equal(loaded.focus.showAvatar, false);
    assert.equal(loaded.focus.showAvatarBackground, true);
    assert.equal(loaded.focus.showPortrait, true);
    assert.equal((await patch({ canvas: { version: 1, nodes: { 'unknown.element': { x: 2 } }, groups: [] } })).status, 400);
  } finally { await server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
