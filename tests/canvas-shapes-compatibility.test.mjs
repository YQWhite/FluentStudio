import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { defaults, validateSettings } from '../shared/model.mjs';
import { createCanvasElement, canvasShapeGeometry } from '../shared/canvas-elements.mjs';
import { validateCanvas } from '../shared/canvas-layout.mjs';
import { createStudioField } from '../shared/studio-fields.mjs';
import { captureLayout } from '../shared/layout-library.mjs';
import { migrateSettings, SETTINGS_SCHEMA_VERSION } from '../shared/settings-migrations.mjs';

function fixture() {
  const settings = { ...structuredClone(defaults), schemaVersion: SETTINGS_SCHEMA_VERSION };
  settings.event = '设计方案兼容审计'; settings.stage = 'SEMIFINAL';
  settings.matchRules.bestOf = 5; settings.mapScoreSync = false;
  settings.teams.A.logo = ''; settings.teams.B.logo = '';
  settings.broadcast.scene = 'break'; settings.broadcast.title = '设计待机';
  settings.output.displayId = 'SOURCE-MONITOR';
  settings.studio = { version: 1, fields: [
    createStudioField('text', { id: 'field_shape_title', defaultValue: 'DEFAULT TITLE' }),
    createStudioField('number', { id: 'field_shape_number', defaultValue: 8 }),
    createStudioField('toggle', { id: 'field_shape_toggle', defaultValue: true }),
    createStudioField('text', { id: 'field_shape_proxy', settingPath: 'stage', defaultValue: 'PROXY DEFAULT' }),
  ], values: { field_shape_title: 'CURRENT TITLE', field_shape_number: 0, field_shape_toggle: false } };
  settings.canvas = { version: 1, nodes: {
    'scoreboard.stage': { binding: { source: 'custom', fieldId: 'field_shape_proxy' }, prefix: 'Stage ', frame: { width: 143, height: 22, overflow: 'ellipsis', wrap: false } },
  }, groups: [], elements: [
    createCanvasElement('line', { id: 'custom_compat_line', opacity: 0, shape: { stroke: '#AbC8', strokeWidth: 11.5, lineStyle: 'dashed', lineCap: 'square', direction: 'diagonal-up' } }),
    createCanvasElement('rectangle', { id: 'custom_compat_rect', width: 217, height: 91, opacity: 0.5, shape: { fill: '#45678980', stroke: '#123456', strokeWidth: 5, cornerRadius: 17 } }),
    createCanvasElement('ellipse', { id: 'custom_compat_ellipse', opacity: 1, shape: { stroke: 'transparent', fill: '#def', lineStyle: 'dotted' } }),
    createCanvasElement('polygon', { id: 'custom_compat_regular', shape: { sides: 9, rotation: -33.5, fill: '#abcd', strokeWidth: 7 } }),
    createCanvasElement('polygon', { id: 'custom_compat_clicked', opacity: 0.75, shape: { rotation: 13.5, points: [{ x: 0, y: 25 }, { x: 60, y: 0 }, { x: 100, y: 100 }, { x: 5, y: 80 }] } }),
    createCanvasElement('curve', { id: 'custom_compat_curve', width: 411, height: 188, shape: { strokeWidth: 6.5, lineCap: 'butt', startX: 2, startY: 83, control1X: 12.5, control1Y: 8.5, control2X: 89, control2Y: 94, endX: 100, endY: 7 } }),
    createCanvasElement('setting', { id: 'custom_compat_setting', fieldId: 'field_shape_title' }),
  ] };
  settings.canvas.elements.forEach((element, index) => { settings.canvas.nodes[element.id] = { x: index / 20, y: index / 30, z: 200 + index }; });
  settings.canvas.groups = [{ id: 'shape_group', name: '完整设计组件', nodes: ['custom_compat_rect', 'custom_compat_clicked'] }];
  settings.canvas = validateCanvas(settings.canvas);
  const base = captureLayout(settings);
  settings.layoutLibrary = { version: 2, activeId: 'layout-current', items: [
    { id: 'layout-current', name: '当前设计', createdAt: 1, updatedAt: 2, configuration: structuredClone(base) },
    { id: 'layout-inactive', name: '备用设计', createdAt: 3, updatedAt: 4, configuration: { ...structuredClone(base), event: 'INACTIVE DESIGN', stage: 'INACTIVE STAGE' } },
  ] };
  validateSettings(settings);
  return settings;
}

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-shape-compatibility-'));
  const services = [];
  t.after(async () => {
    for (const service of services.reverse()) await service.close();
    assert.equal(path.dirname(directory), os.tmpdir()); assert.ok(path.basename(directory).startsWith('fluent-shape-compatibility-'));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, async server(name, settings) {
    const dataDir = path.join(directory, name); fs.mkdirSync(dataDir, { recursive: true });
    if (settings) fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(settings, null, 3) + '\n');
    const service = await startServer({ port: 0, dataDir }); services.push(service);
    return { ...service, dataDir, origin: `http://127.0.0.1:${service.port}` };
  } };
}

async function json(service, route, method = 'GET', body) {
  const response = await fetch(service.origin + route, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  return { status: response.status, value: await response.json() };
}

test('current design shapes and full v2 libraries migrate idempotently without losing parameters or inactive snapshots', () => {
  const source = fixture(), before = structuredClone(source), migrated = migrateSettings(source);
  assert.equal(migrated.readOnly, false);
  assert.deepEqual(migrated.settings, source); assert.deepEqual(source, before);
  const repeat = migrateSettings(migrated.settings);
  assert.deepEqual(repeat.settings, migrated.settings); assert.equal(repeat.changed, false); assert.equal(repeat.readOnly, false);
});

test('complete v2 HTTP package round-trip preserves all shape geometry, fields and bindings across data directories', async t => {
  const temporaryData = temporary(t), source = await temporaryData.server('source', fixture());
  const destinationSettings = { ...structuredClone(defaults), schemaVersion: 1, event: 'LOCAL EVENT' };
  destinationSettings.output.displayId = 'LOCAL-MONITOR';
  const destination = await temporaryData.server('destination', destinationSettings);
  const saved = (await json(source, '/api/settings')).value;
  const response = await fetch(source.origin + '/api/layouts/export?ids=layout-current,layout-inactive');
  assert.equal(response.status, 200);
  const archive = Buffer.from(await response.arrayBuffer()); assert.equal(archive.subarray(0, 2).toString(), 'PK');
  const importedResponse = await fetch(destination.origin + '/api/layouts/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: archive });
  assert.equal(importedResponse.status, 200); const imported = await importedResponse.json();
  assert.equal(imported.version, 2); assert.equal(imported.importedIds.length, 2);
  assert.equal((await json(destination, '/api/settings')).value.event, 'LOCAL EVENT');
  for (const original of saved.layoutLibrary.items) {
    const received = imported.items.find(item => imported.importedIds.includes(item.id) && item.name === original.name);
    assert.ok(received); assert.deepEqual(received.configuration, original.configuration);
    assert.equal(received.configuration.layoutLibrary, undefined);
    for (const element of received.configuration.canvas.elements.filter(element => element.shape)) {
      assert.deepEqual(canvasShapeGeometry(element), canvasShapeGeometry(original.configuration.canvas.elements.find(item => item.id === element.id)));
    }
  }
  const current = imported.items.find(item => imported.importedIds.includes(item.id) && item.name === '当前设计');
  assert.equal((await json(destination, `/api/layouts/${current.id}/activate`, 'POST', {})).status, 200);
  const activated = (await json(destination, '/api/settings')).value, expected = captureLayout(saved);
  expected.output.displayId = 'LOCAL-MONITOR';
  assert.deepEqual(captureLayout(activated), expected);
  assert.equal(activated.studio.values.field_shape_number, 0); assert.equal(activated.studio.values.field_shape_toggle, false);
});

test('an unknown future canvas type or version in an inactive v2 scheme requires read-only migration and preserves original data', () => {
  for (const variant of ['type', 'version']) {
    const source = fixture(), configuration = source.layoutLibrary.items[1].configuration;
    if (variant === 'type') configuration.canvas.elements.push({ id: 'custom_future_vector', type: 'future-vector-3d', vendorParameters: { path: 'not-for-this-client', values: [0, false, '保留'] } });
    else configuration.canvas.version = 2;
    const original = structuredClone(source), result = migrateSettings(source);
    assert.equal(result.readOnly, true, `Inactive future ${variant} cannot become writable`);
    assert.deepEqual(source, original);
    assert.deepEqual(result.settings.canvas, original.canvas, 'Current supported canvas remains renderable');
    const preserved = result.settings._fluentMigrationPreserved?.find(entry => entry.path === 'layoutLibrary');
    assert.ok(preserved, 'The unsupported library remains available as preserved data');
    assert.deepEqual(preserved.value, original.layoutLibrary);
  }
});

test('a server cannot overwrite future shape data hidden in a non-active scheme during startup, mutations or restart', async t => {
  const temporaryData = temporary(t), source = fixture();
  source.layoutLibrary.items[1].configuration.canvas.elements.push({ id: 'custom_future_vector', type: 'future-vector-3d', future: { points: [{ x: 1, y: 2, z: 3 }], opacity: 0.2 } });
  const server = await temporaryData.server('future', source), file = path.join(server.dataDir, 'settings.json');
  const exactBytes = Buffer.from(JSON.stringify(source, null, 3) + '\n');
  assert.deepEqual(fs.readFileSync(file), exactBytes, 'Startup preserves every original byte');
  const compatibility = (await json(server, '/api/settings/compatibility')).value;
  assert.equal(compatibility.readOnly, true); assert.equal(compatibility.backup, null);
  assert.equal((await json(server, '/api/health')).value.settingsReadOnly, true);
  const mutation = await json(server, '/api/settings', 'PATCH', { event: 'MUST NOT OVERWRITE' });
  assert.equal(mutation.status, 409); assert.equal(mutation.value.code, 'SETTINGS_READ_ONLY');
  const create = await json(server, '/api/layouts', 'POST', { name: 'MUST NOT CREATE' });
  assert.ok([400, 409].includes(create.status)); assert.match(create.value.error, /只读/);
  assert.deepEqual(fs.readFileSync(file), exactBytes);
  assert.equal(fs.readdirSync(server.dataDir).some(name => name.startsWith('settings.backup-')), false);
  const second = await startServer({ port: 0, dataDir: server.dataDir });
  try {
    assert.equal((await (await fetch(`http://127.0.0.1:${second.port}/api/settings/compatibility`)).json()).readOnly, true);
    assert.deepEqual(fs.readFileSync(file), exactBytes);
  } finally { await second.close(); }
});
