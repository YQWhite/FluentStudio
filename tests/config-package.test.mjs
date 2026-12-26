import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { Readable } from 'node:stream';
import openZip from 'unzipper/lib/Open/directory.js';
import { startServer } from '../server/index.mjs';
import { exportConfigurationPackage, importConfigurationPackage } from '../server/config-package.mjs';
import { defaults, validateSettings } from '../shared/model.mjs';
import { createStudioField } from '../shared/studio-fields.mjs';
import { captureLayout } from '../shared/layout-library.mjs';
import { createMediaRule } from '../shared/media-control.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII=', 'base64');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function wav(sample) {
  const data = Buffer.alloc(48);
  data.write('RIFF', 0); data.writeUInt32LE(40, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24); data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(4, 40); data.writeInt16LE(sample, 44);
  return data;
}
async function archiveJson(bytes, name) {
  const archive = await openZip({ size: async () => bytes.length, stream: (start, length) => Readable.from([bytes.subarray(start, length ? start + length : undefined)]) });
  return JSON.parse((await archive.files.find(entry => entry.path === name).buffer()).toString('utf8'));
}
function crc32(bytes) { let crc = -1; for (const byte of bytes) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); } return (crc ^ -1) >>> 0; }
function zip(files) {
  const body = [], central = []; let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.path), raw = Buffer.from(file.body), packed = file.store ? raw : deflateRawSync(raw), crc = crc32(raw);
    const method = file.store ? 0 : 8, local = Buffer.alloc(30), record = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(method, 8); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(file.declaredSize ?? raw.length, 22); local.writeUInt16LE(name.length, 26);
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(0x314, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x800, 8); record.writeUInt16LE(method, 10); record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(packed.length, 20); record.writeUInt32LE(file.declaredSize ?? raw.length, 24); record.writeUInt16LE(name.length, 28); record.writeUInt32LE(((file.mode ?? 0o100644) << 16) >>> 0, 38); record.writeUInt32LE(offset, 42);
    body.push(local, name, packed); central.push(record, name); offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directory, end]);
}
function customSettings(asset = '/uploads/player.png') {
  const settings = structuredClone(defaults); settings.schemaVersion = 2; settings.event = 'Studio完整配置赛事'; settings.stage = '决赛';
  settings.broadcast.sponsorLogo = asset;
  settings.focus.defaultAvatarCT = asset;
  settings.focus.defaultAvatarT = asset;
  settings.studio = { version: 1, fields: [
    createStudioField('text', { id: 'field_extra_title', label: '自定义标题', defaultValue: '自定义内容' }),
    createStudioField('text', { id: 'field_password', label: '自定义密码字段', defaultValue: '' }),
    createStudioField('text', { id: 'field_token', label: '自定义令牌字段', defaultValue: '' }),
  ], values: { field_extra_title: '北区决赛', field_password: 'broadcast-room-password', field_token: 'producer-token-as-ui-data' } };
  settings.layoutLibrary = { version: 2, activeId: 'layout-full', items: [{ id: 'layout-full', name: '完整导播布局', createdAt: 123, updatedAt: 456, configuration: captureLayout(settings) }] };
  settings.players = { '76561198000000001': { name: 'G2 Player', avatar: asset } };
  return settings;
}
async function fixture(t, name = 'fluent-config-package-') {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), name));
  const uploadDir = path.join(dataDir, 'uploads'); await fsp.mkdir(uploadDir);
  const cleanup = [];
  t.after(async () => { await Promise.all(cleanup.map(action => action())); assert.equal(path.dirname(dataDir), os.tmpdir()); assert.ok(path.basename(dataDir).startsWith(name)); await fsp.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }); });
  return { dataDir, uploadDir, beforeRemove(action) { cleanup.push(action); } };
}

test('complete package roundtrip preserves all settings, layout library and media while omitting local credentials', async t => {
  const from = await fixture(t), to = await fixture(t, 'fluent-config-restore-');
  await fsp.mkdir(path.join(from.uploadDir, 'players'), { recursive: true });
  await fsp.writeFile(path.join(from.uploadDir, 'players/player.png'), png);
  const font = fs.readFileSync('public/assets/fonts/Oswald-Medium.ttf'); await fsp.writeFile(path.join(from.uploadDir, 'custom.ttf'), font);
  const settings = customSettings('/uploads/players/player.png');
  settings.gsiToken = 'gsi-local-token-must-not-travel'; settings.credentials = { password: 'user-password' }; settings.smtpPassword = 'private-smtp-password';
  settings.gsi = { port: 3199, auth: { token: 'nested-gsi-auth-token' }, label: '本机连接' };
  settings.session = { accessToken: 'native-session-token' };
  settings.output.displayId = 'source-monitor';
  settings.layoutLibrary.items[0].configuration.output.displayId = 'source-layout-monitor';
  settings.layoutLibrary.items[0].configuration.deviceId = 'source-device';
  settings._fluentMigrationPreserved = [{ path: 'account', value: 'old-session-value' }];
  settings.library.players = [
    { steamId: '76561198000000001', name: 'Public feed', realName: '', country: '', avatar: '', cameraUrl: 'https://example.test/uploads/remote.mp3', cameraEnabled: true },
    { steamId: '76561198000000002', name: 'Private feed', realName: '', country: '', avatar: '', cameraUrl: 'https://example.test/view?token=local-camera-secret', cameraEnabled: true },
  ];
  settings.broadcast.customToken = 'nested-broadcast-secret';
  settings.layoutLibrary.items[0].configuration.broadcast.customToken = 'nested-layout-secret';
  const archive = await exportConfigurationPackage({ settings, uploadDir: from.uploadDir, validateConfiguration: validateSettings });
  assert.equal(archive.subarray(0, 2).toString(), 'PK');
  const exported = await archiveJson(archive, 'settings.json');
  for (const value of ['gsi-local-token-must-not-travel', 'nested-gsi-auth-token', 'native-session-token', 'nested-broadcast-secret',
    'nested-layout-secret', 'source-monitor', 'source-layout-monitor', 'source-device', 'old-session-value', 'local-camera-secret'])
    assert.equal(JSON.stringify(exported).includes(value), false, value);
  await fsp.writeFile(path.join(to.uploadDir, 'old.png'), png);
  const old = customSettings(); old.event = '应保留为回滚副本';
  old.output.displayId = 'destination-monitor';
  await fsp.writeFile(path.join(to.dataDir, 'settings.json'), JSON.stringify(old));
  let current = old;
  const result = await importConfigurationPackage(archive, { dataDir: to.dataDir, uploadDir: to.uploadDir, readSettings: () => current, validateConfiguration: validateSettings, applySettings: next => { current = next; fs.writeFileSync(path.join(to.dataDir, 'settings.json'), JSON.stringify(next)); } });
  assert.equal(result.ok, true);
  assert.equal(current.event, 'Studio完整配置赛事'); assert.equal(current.stage, '决赛');
  assert.equal(current.studio.fields[0].id, 'field_extra_title'); assert.equal(current.studio.values.field_extra_title, '北区决赛');
  assert.equal(current.studio.values.field_password, 'broadcast-room-password'); assert.equal(current.studio.values.field_token, 'producer-token-as-ui-data');
  assert.equal(current.layoutLibrary.items[0].name, '完整导播布局'); assert.equal(current.layoutLibrary.activeId, 'layout-full');
  assert.equal(current.layoutLibrary.items[0].configuration.studio.values.field_password, 'broadcast-room-password');
  assert.equal(current.layoutLibrary.items[0].configuration.studio.values.field_token, 'producer-token-as-ui-data');
  assert.equal(current.players['76561198000000001'].avatar, '/uploads/players/player.png');
  assert.equal(current.focus.defaultAvatarCT, '/uploads/players/player.png');
  assert.equal(current.layoutLibrary.items[0].configuration.focus.defaultAvatarT, '/uploads/players/player.png');
  assert.equal(current.output.displayId, 'destination-monitor');
  assert.equal(current.library.players[0].cameraUrl, 'https://example.test/uploads/remote.mp3');
  assert.equal(current.library.players[1].cameraUrl, '');
  assert.equal(Object.hasOwn(current, 'gsiToken'), false); assert.equal(Object.hasOwn(current, 'credentials'), false); assert.equal(Object.hasOwn(current, 'smtpPassword'), false);
  assert.equal(Object.hasOwn(current.broadcast, 'customToken'), false);
  assert.equal(Object.hasOwn(current.layoutLibrary.items[0].configuration.broadcast, 'customToken'), false);
  assert.deepEqual(await fsp.readFile(path.join(to.uploadDir, 'players/player.png')), png);
  assert.deepEqual(await fsp.readFile(path.join(to.uploadDir, 'custom.ttf')), font);
  assert.equal(fs.existsSync(path.join(to.uploadDir, 'old.png')), false);
  assert.equal(JSON.parse(await fsp.readFile(path.join(to.dataDir, result.backupName, 'settings.json'), 'utf8')).event, '应保留为回滚副本');
  assert.deepEqual(await fsp.readFile(path.join(to.dataDir, result.backupName, 'uploads/old.png')), png);
});

test('HTTP export carries every configured pause track, inactive-layout audio and portable replay timing to a fresh installation', async t => {
  const from = await fixture(t), to = await fixture(t, 'fluent-config-audio-destination-');
  let replay = { gotvDelay: 5, pre: 3, post: 2 };
  const originalReplay = { ...replay }, expectedReplay = { gotvDelay: 24.5, pre: 4.5, post: 3 };
  const source = await startServer({ port: 0, dataDir: from.dataDir, readReplayPackageSettings: () => expectedReplay });
  const target = await startServer({ port: 0, dataDir: to.dataDir, distDir: path.resolve('public'), readReplayPackageSettings: () => replay, applyReplayPackageSettings: next => { replay = next; } });
  from.beforeRemove(() => source.close()); to.beforeRemove(() => target.close());
  const src = 'http://127.0.0.1:' + source.port, dst = 'http://127.0.0.1:' + target.port;
  const jsonRequest = (base, route, body, method = 'POST') => fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const trackBytes = new Map();
  for (const [index, name] of ['shared', 'technical', 'tactical', 'ct', 't', 'round', 'match', 'rule', 'inactive'].entries()) {
    const data = wav(index + 1);
    const response = await fetch(src + '/api/audio?name=' + name + '.wav', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: data });
    assert.equal(response.status, 200);
    trackBytes.set(name, { ...(await response.json()), data });
  }
  const asset = name => trackBytes.get(name).path;
  const media = structuredClone(defaults.media);
  media.volume = .42; media.fadeInMs = 1200; media.fadeOutMs = 900;
  const when = { kind: 'state', path: 'timeout', op: 'eq', value: true };
  media.pause = { enabled: true, splitKinds: true, splitSides: true, resume: false, asset: asset('shared'),
    technical: asset('technical'), tactical: asset('tactical'), CT: asset('ct'), T: asset('t'), when };
  media.roundWin = { enabled: true, splitMatchWin: true, asset: asset('round'), matchWin: asset('match') };
  media.rules = [createMediaRule({ asset: asset('rule') })];
  const builtInAvatar = '/assets/logos/hunter.webp';
  const library = { players: [{ steamId: '76561198000000001', name: 'Player', realName: '', country: 'CN', avatar: builtInAvatar }], teams: [] };
  const patched = await jsonRequest(src, '/api/settings', {
    library, media, broadcast: { pauseBrowserAudio: false, pauseSystemAudio: true, economyCurve: true, overtimePersistent: false },
    mapScoreSync: false, focus: { hideDefaultAvatar: true }, output: { width: 2560, height: 1440, displayId: 'source-screen' },
  }, 'PATCH');
  assert.equal(patched.status, 200);
  const layout = await jsonRequest(src, '/api/layouts', { name: '备用转播' });
  assert.equal(layout.status, 200);
  const { items, activeId, workCopy } = await layout.json();
  const inactive = items.find(item => item.id !== activeId);
  const inactiveMedia = { ...media, pause: { ...media.pause, technical: asset('inactive') } };
  const saved = await jsonRequest(src, '/api/layouts/' + inactive.id + '/save', { configuration: { media: inactiveMedia }, expectedWorkCopy: workCopy.token, expectedRevision: inactive.revision });
  assert.equal(saved.status, 200);
  const targetConfig = await jsonRequest(dst, '/api/settings', { output: { displayId: 'this-screen' } }, 'PATCH');
  assert.equal(targetConfig.status, 200);
  const targetGsi = await fsp.readFile(path.join(to.dataDir, 'gsi-token'));
  const exported = await fetch(src + '/api/config/export');
  assert.equal(exported.status, 200);
  const bytes = Buffer.from(await exported.arrayBuffer());
  assert.deepEqual((await archiveJson(bytes, 'manifest.json')).replay, expectedReplay);
  const imported = await fetch(dst + '/api/config/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
  const result = await imported.json();
  assert.equal(imported.status, 200, result.error);
  const settings = await (await fetch(dst + '/api/settings')).json();
  assert.deepEqual(settings.media, media);
  assert.deepEqual(settings.layoutLibrary.items.find(item => item.id === inactive.id).configuration.media, inactiveMedia);
  assert.equal(settings.broadcast.pauseBrowserAudio, false);
  assert.equal(settings.broadcast.pauseSystemAudio, true);
  assert.equal(settings.broadcast.economyCurve, true);
  assert.equal(settings.broadcast.overtimePersistent, false);
  assert.equal(settings.focus.hideDefaultAvatar, true);
  assert.equal(settings.mapScoreSync, false);
  assert.equal(settings.library.players[0].avatar, builtInAvatar);
  const avatarResponse = await fetch(dst + builtInAvatar);
  assert.equal(avatarResponse.status, 200);
  assert.deepEqual(Buffer.from(await avatarResponse.arrayBuffer()), await fsp.readFile(path.join('public', builtInAvatar.slice(1))));
  assert.deepEqual(settings.output, { width: 2560, height: 1440, displayId: 'this-screen', safeArea: defaults.output.safeArea });
  assert.deepEqual(replay, expectedReplay);
  assert.deepEqual(JSON.parse(await fsp.readFile(path.join(to.dataDir, result.backupName, 'replay-settings.json'), 'utf8')), originalReplay);
  assert.deepEqual(await fsp.readFile(path.join(to.dataDir, 'gsi-token')), targetGsi);
  for (const { path: url, data } of trackBytes.values()) {
    const loaded = await fetch(dst + url);
    assert.equal(loaded.status, 200, url);
    assert.match(loaded.headers.get('content-type'), /audio/);
    assert.deepEqual(Buffer.from(await loaded.arrayBuffer()), data, url);
  }
});

test('complete package carries migrated AI presets, switches, recorder preferences and active model', async t => {
  const from = await fixture(t, 'fluent-ai-export-'), to = await fixture(t, 'fluent-ai-import-');
  const resources = path.resolve('observer-assets');
  const legacy = path.join(from.dataDir, 'observer', 'data');
  const checkpoints = path.join(from.dataDir, 'observer', 'models', 'checkpoints');
  await Promise.all([fsp.mkdir(legacy, { recursive: true }), fsp.mkdir(checkpoints, { recursive: true })]);
  const settingsFile = path.join(legacy, 'cinematics.json');
  const original = JSON.parse(await fsp.readFile(path.join(resources, 'data', 'cinematics.json'), 'utf8'));
  original.cinematics.find(zone => zone.map === 'de_dust2').name = '自定义沙二开局';
  await fsp.writeFile(settingsFile, JSON.stringify(original));
  await fsp.writeFile(path.join(legacy, 'controls.json'), JSON.stringify({ development: {
    cinematicEnabled: true, onboarded: true, strategy: { autoSwitchEnabled: true, minHoldMs: 7200 },
  } }));
  const model = JSON.parse(await fsp.readFile(path.join(resources, 'models', 'checkpoints', 'fluent_kill_transformer.json'), 'utf8'));
  model.metadata.name = '自定义预测权重';
  model.metadata.demos = ['private-demo-path'];
  await fsp.writeFile(path.join(checkpoints, 'custom.json'), JSON.stringify(model));
  const source = await startServer({ port: 0, dataDir: from.dataDir, observerResourcesDir: resources, readLegacyHlaeOptions: () => '-console -w 1920' });
  const target = await startServer({ port: 0, dataDir: to.dataDir, observerResourcesDir: resources });
  from.beforeRemove(() => source.close()); to.beforeRemove(() => target.close());
  const src = 'http://127.0.0.1:' + source.port, dst = 'http://127.0.0.1:' + target.port;
  const json = (base, route, body, method = 'POST') => fetch(base + route, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal((await json(src, '/api/observer/models/load', { filename: 'custom.json' })).status, 200);
  assert.equal((await json(src, '/api/observer/hlae/recorder-menu', { durationSec: 7.5 })).status, 200);
  const radar = { playerSize: 28, iconSize: 24, highlightHeldUtility: true, showTrajectories: true };
  assert.equal((await json(src, '/api/director-radar', radar, 'PUT')).status, 200);
  const exported = await fetch(src + '/api/config/export');
  assert.equal(exported.status, 200);
  const bytes = Buffer.from(await exported.arrayBuffer());
  const { configurationExtras } = await archiveJson(bytes, 'settings.json');
  assert.equal(configurationExtras.observer.customModel.model.metadata.demos, undefined);
  const imported = await fetch(dst + '/api/config/import', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
  });
  assert.equal(imported.status, 200, await imported.text());
  const saved = await fetch(dst + '/api/observer/status').then(res => res.json());
  assert.equal(saved.activeModel.filename, 'custom.json');
  assert.equal(saved.activeModel.metadata.name, '自定义预测权重');
  assert.equal(saved.strategy.minHoldMs, 7200);
  assert.equal(saved.switches.cinematicEnabled, true);
  assert.equal(saved.recorder.menu.durationSec, 7.5);
  assert.ok(saved.cinematics.cinematics.some(zone => zone.name === '自定义沙二开局'));
  assert.deepEqual((await fetch(dst + '/api/director-radar').then(res => res.json())).options, radar);
  assert.equal(target.readHlaeOptions(), '-console -w 1920');
  assert.equal(JSON.parse(await fsp.readFile(settingsFile, 'utf8')).cinematics.find(zone => zone.map === 'de_dust2').name, '自定义沙二开局');
});

test('legacy v1 package keeps saved layouts that predate technical/tactical splitting and leaves replay timing intact', async t => {
  const f = await fixture(t);
  let replayWrites = 0;
  const service = await startServer({ port: 0, dataDir: f.dataDir, applyReplayPackageSettings: () => replayWrites++ });
  f.beforeRemove(() => service.close());
  const settings = customSettings('');
  const cfg = settings.layoutLibrary.items[0].configuration;
  for (const config of [settings, cfg]) for (const key of ['splitKinds', 'technical', 'tactical']) delete config.media.pause[key];
  cfg.media.pause.enabled = true;
  cfg.event = settings.event = 'Legacy package tournament';
  cfg.output.displayId = settings.output.displayId = 'foreign-screen';
  settings.media.pause.enabled = true;
  const settingsBytes = Buffer.from(JSON.stringify(settings));
  const bytes = zip([
    { path: 'settings.json', body: settingsBytes },
    { path: 'manifest.json', body: JSON.stringify({ format: 'fluent-studio-complete-config', version: 1, settingsSha256: sha(settingsBytes), assets: [] }) },
  ]);
  const res = await fetch('http://127.0.0.1:' + service.port + '/api/config/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
  assert.equal(res.status, 200, await res.text());
  assert.equal(service.getSettings().event, settings.event);
  assert.equal(service.getSettings().layoutLibrary.activeId, 'layout-full');
  assert.equal(service.getSettings().layoutLibrary.items[0].configuration.media.pause.enabled, true);
  assert.equal(service.getSettings().layoutLibrary.items[0].configuration.media.pause.splitKinds, false);
  assert.equal(service.getSettings().output.displayId, '');
  assert.equal(replayWrites, 0);
});

test('failed setting commit rolls back the upload tree and restores the previous settings', async t => {
  const source = await fixture(t, 'fluent-config-rollback-source-'), target = await fixture(t, 'fluent-config-rollback-target-');
  const incoming = customSettings('/uploads/player.png'); incoming.event = '新配置';
  await fsp.writeFile(path.join(source.uploadDir, 'player.png'), png);
  const archive = await exportConfigurationPackage({ settings: incoming, uploadDir: source.uploadDir, validateConfiguration: validateSettings,
    replaySettings: { gotvDelay: 20, pre: 4, post: 3 } });
  const previous = customSettings(); previous.event = '本机原配置';
  await fsp.writeFile(path.join(target.uploadDir, 'retained.png'), Buffer.from('old local file'));
  let current = previous, failOnce = true;
  const originalReplay = { gotvDelay: 5, pre: 3, post: 2 };
  let replay = originalReplay;
  await assert.rejects(importConfigurationPackage(archive, {
    dataDir: target.dataDir, uploadDir: target.uploadDir, readSettings: () => current, validateConfiguration: validateSettings,
    readReplaySettings: () => replay, applyReplaySettings: next => { replay = next; },
    applySettings: next => { current = next; if (next.event === '新配置' && failOnce) { failOnce = false; throw new Error('simulated settings write failure'); } },
  }), /simulated settings write failure/);
  assert.equal(current.event, '本机原配置');
  assert.deepEqual(replay, originalReplay);
  assert.equal(await fsp.readFile(path.join(target.uploadDir, 'retained.png'), 'utf8'), 'old local file');
  assert.equal(fs.existsSync(path.join(target.uploadDir, 'player.png')), false);
});

test('invalid archives, path traversal, duplicate names, links, bombs, secrets and hash mismatch reject before applying settings', async t => {
  const f = await fixture(t), base = customSettings(); let applied = 0;
  const configBytes = Buffer.from(JSON.stringify(base));
  const validManifest = { format: 'fluent-studio-complete-config', version: 1, settingsSha256: sha(configBytes), assets: [] };
  const options = { dataDir: f.dataDir, uploadDir: f.uploadDir, readSettings: () => base, validateConfiguration: validateSettings, applySettings: () => { applied++; } };
  await assert.rejects(importConfigurationPackage(Buffer.from('not a zip'), options));
  await assert.rejects(importConfigurationPackage(zip([{ path: '../manifest.json', body: '{}' }, { path: 'settings.json', body: configBytes }]), options), /路径|重复/);
  await assert.rejects(importConfigurationPackage(zip([{ path: 'manifest.json', body: '{}' }, { path: 'manifest.json', body: '{}' }, { path: 'settings.json', body: configBytes }]), options), /重复/);
  await assert.rejects(importConfigurationPackage(zip([{ path: 'manifest.json', body: '{}' , mode: 0o120777 }, { path: 'settings.json', body: configBytes }]), options), /链接/);
  await assert.rejects(importConfigurationPackage(zip([{ path: 'manifest.json', body: '{}' }, { path: 'settings.json', body: configBytes }, { path: 'assets/' + 'a'.repeat(64) + '.png', body: png, declaredSize: 65 * 1024 * 1024 }]), options), /过大/);
  const secret = customSettings(); secret.gsiToken = 'must-not-import'; const secretBytes = Buffer.from(JSON.stringify(secret));
  await assert.rejects(importConfigurationPackage(zip([{ path: 'manifest.json', body: JSON.stringify({ ...validManifest, settingsSha256: sha(secretBytes) }) }, { path: 'settings.json', body: secretBytes }]), options), /密钥/);
  const digest = sha(png), entry = 'assets/' + digest + '.png', assetSettings = customSettings('/uploads/player.png'), assetBytes = Buffer.from(JSON.stringify(assetSettings));
  const badManifest = { format: 'fluent-studio-complete-config', version: 1, settingsSha256: sha(assetBytes), assets: [{ path: 'uploads/player.png', entry, size: png.length, sha256: '0'.repeat(64) }] };
  await assert.rejects(importConfigurationPackage(zip([{ path: 'manifest.json', body: JSON.stringify(badManifest) }, { path: 'settings.json', body: assetBytes }, { path: entry, body: png }]), options), /清单无效|SHA-256/);
  assert.equal(applied, 0);
});

test('local config export and import endpoints stream the complete package and leave a restorable backup', async t => {
  const f = await fixture(t, 'fluent-config-api-'), service = await startServer({ port: 0, dataDir: f.dataDir, distDir: path.resolve('dist') });
  f.beforeRemove(() => service.close());
  const base = `http://127.0.0.1:${service.port}`;
  const patched = await fetch(base + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'HTTP配置快照', broadcast: { location: 'studio-profile' } }) });
  assert.equal(patched.status, 200);
  const exported = await fetch(base + '/api/config/export'); assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition'), /FluentStudio-Configuration\.fluentconfig/);
  const bytes = Buffer.from(await exported.arrayBuffer()); assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  await fetch(base + '/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: '后来修改' }) });
  const imported = await fetch(base + '/api/config/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
  const importedText = await imported.text(); assert.equal(imported.status, 200, importedText);
  const response = JSON.parse(importedText); assert.equal(response.ok, true); assert.match(response.backupName, /^config-package-backups\//);
  const settings = await (await fetch(base + '/api/settings')).json(); assert.equal(settings.event, 'HTTP配置快照'); assert.equal(settings.broadcast.location, 'studio-profile');
  const invalid = await fetch(base + '/api/config/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from('bad') });
  assert.equal(invalid.status, 400); assert.equal((await (await fetch(base + '/api/settings')).json()).event, 'HTTP配置快照');
});
