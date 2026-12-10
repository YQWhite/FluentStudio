import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasElement, validateCanvasElement, validateCanvasElements, validateCanvasAsset, validateCanvasTypography, validateCanvasFontAsset, canvasFontFaceName, canvasFontFamily, isCanvasAssetPath, parseGsiPath, getGsiPath, formatGsiValue, canvasElementText } from '../shared/canvas-elements.mjs';

test('custom element factory creates unique stable safe IDs and round-trips all three types canonically', () => {
  const ids = new Set();
  for (const type of ['text', 'image', 'gsi']) {
    const item = createCanvasElement(type); ids.add(item.id);
    assert.match(item.id, /^custom_[A-Za-z0-9_-]{1,72}$/);
    assert.equal(item.type, type); assert.ok(item.width > 0); assert.ok(item.height > 0);
    assert.deepEqual(validateCanvasElement(item), item);
    assert.deepEqual(validateCanvasElements([item]), [item]);
    assert.equal(validateCanvasElement({ id: item.id, type }).fontFamily, 'system');
  }
  assert.equal(ids.size, 3); assert.deepEqual(validateCanvasElements(undefined), []);
});

test('schema rejects unsafe selectors, duplicate IDs, unknown CSS fields and invalid numeric styling', () => {
  const item = createCanvasElement('text');
  for (const patch of [
    { id: 'custom_"][onclick="alert(1)' }, { id: '__proto__' }, { type: 'html' }, { name: ' ' }, { left: 30 },
    { width: 0 }, { width: 3841 }, { height: 2161 }, { fontSize: 5 }, { fontSize: 201 },
    { fontWeight: 901 }, { fontWeight: 99 }, { fontWeight: 600.5 }, { lineHeight: 0.6 }, { lineHeight: 3.1 },
    { letterSpacing: -6 }, { letterSpacing: 31 }, { padding: -1 }, { padding: 61 },
    { fontSize: NaN }, { width: Infinity }, { width: '120' }, { italic: 1 }, { underline: 'yes' },
    { fontFamily: 'url(https://evil.test/font)' }, { align: 'start;display:none' }, { color: 'red' }, { color: '#fff;visibility:hidden' },
    { background: 'url(https://evil.test/tracker)' }, { text: 'x'.repeat(2001) }, { prefix: 'x'.repeat(81) }, { suffix: '\0' },
  ]) assert.throws(() => validateCanvasElement({ ...item, ...patch }), JSON.stringify(patch));
  assert.throws(() => validateCanvasElements([item, item]), /重复/);
  assert.throws(() => validateCanvasElements(Array.from({ length: 129 }, (_, i) => ({ ...item, id: 'custom_' + i }))), /128/);
  const styled = validateCanvasElement({ ...item, width: 3840, height: 2160, fontFamily: 'Microsoft YaHei', fontSize: 200, fontWeight: 900, color: '#ABCDEF80', background: '#0123', align: 'justify', italic: true, underline: true, lineHeight: 3, letterSpacing: 30, padding: 60 });
  assert.equal(styled.color, '#abcdef80'); assert.equal(styled.background, '#0123');
});

test('image elements accept only clean uploaded or built-in asset paths and block protocols/encoded traversal', () => {
  const item = createCanvasElement('image');
  for (const asset of ['', '/assets/logos/team.webp', '/uploads/abc-123.png', '/uploads/a%20b.png', '/uploads/%E5%9B%BE%E7%89%87.png']) {
    assert.equal(isCanvasAssetPath(asset), true, asset);
    assert.equal(validateCanvasElement({ ...item, asset }).asset, asset);
  }
  for (const asset of ['https://example.test/a.png', '//example.test/a.png', 'data:image/svg+xml,evil', 'javascript:alert(1)', 'file:///C:/secret.png', '/uploads/../secret.png', '/uploads/%2e%2e/secret.png', '/uploads/%252e%252e/secret.png', '/uploads/a%2fsecret.png', '/uploads/a%5csecret.png', '/uploads/a.png?track=1', '/uploads/a.png#x', '/uploads/./image.png', '/uploads//image.png', '/uploads/a%00.png']) {
    assert.equal(isCanvasAssetPath(asset), false, asset); assert.throws(() => validateCanvasElement({ ...item, asset }));
  }
});
test('built-in typography is partial and preserves original styles when fields are absent', () => {
  assert.deepEqual(validateCanvasTypography(undefined), {});
  assert.deepEqual(validateCanvasTypography({}), {});
  assert.deepEqual(validateCanvasTypography({ fontSize: 44, color: '#ABC', align: 'center' }), { fontSize: 44, color: '#abc', align: 'center' });
  assert.deepEqual(validateCanvasTypography({ italic: false, underline: true }), { italic: false, underline: true });
  assert.throws(() => validateCanvasTypography({ text: 'not typography' }));
  assert.throws(() => validateCanvasTypography({ fontSize: 0 }));
  assert.equal(validateCanvasAsset(''), ''); assert.equal(validateCanvasAsset('/uploads/test.png'), '/uploads/test.png');
  assert.throws(() => validateCanvasAsset('https://example.test/image.png'));
});
test('uploaded font paths are tightly restricted and generate a safe runtime font family', () => {
  const fontAsset = '/uploads/' + 'abc123'.repeat(10) + 'abcd' + '.woff2';
  assert.equal(validateCanvasFontAsset(fontAsset), fontAsset);
  assert.match(canvasFontFaceName(fontAsset), /^FluentUploaded_[a-f0-9]{64}$/);
  assert.match(canvasFontFamily({ fontFamily: 'custom', fontAsset }), /^"FluentUploaded_[a-f0-9]{64}",/);
  const custom = createCanvasElement('text', { fontFamily: 'custom', fontAsset });
  assert.equal(validateCanvasFontAsset('/uploads/d59f15623d7920a75bfc1fbe.ttf'), '/uploads/d59f15623d7920a75bfc1fbe.ttf');
  assert.deepEqual(validateCanvasTypography({ fontFamily: 'custom', fontAsset }), { fontFamily: 'custom', fontAsset });
  assert.equal(custom.fontAsset, fontAsset);
  assert.throws(() => createCanvasElement('text', { fontFamily: 'custom' }), /上传/);
  for (const invalid of ['https://example.test/font.woff2', '/assets/fonts/other.ttf', '/uploads/font.svg', '/uploads/font.woff2', '/uploads/../font.ttf', fontAsset + '?x=1']) assert.throws(() => validateCanvasFontAsset(invalid));
});

test('GSI path accessor preserves SteamID64 strings and reads dot, bracket, array and root values', () => {
  const steamId = '76561198012345678';
  const raw = { player: { name: 'caster', state: { health: 0, alive: false } }, allplayers: { [steamId]: { state: { health: 87 } } }, values: [{ score: 9 }], 'a.b': 'quoted key', optional: null };
  assert.equal(getGsiPath(raw, 'player.state.health'), 0);
  assert.equal(getGsiPath(raw, '$.player.state.alive'), false);
  assert.equal(getGsiPath(raw, `allplayers["${steamId}"].state.health`), 87);
  assert.equal(getGsiPath(raw, `allplayers['${steamId}'].state.health`), 87);
  assert.equal(getGsiPath(raw, `allplayers[${steamId}].state.health`), 87);
  assert.equal(getGsiPath(raw, 'values[0].score'), 9);
  assert.equal(getGsiPath(raw, '$["a.b"]'), 'quoted key');
  assert.equal(getGsiPath(raw, 'optional'), null); assert.equal(getGsiPath(raw, 'optional.value'), undefined);
  assert.equal(getGsiPath(raw, 'player.missing'), undefined); assert.equal(getGsiPath(raw, ''), undefined);
  assert.equal(getGsiPath(raw, '$'), raw);
  assert.deepEqual(parseGsiPath('allplayers[ "76561198012345678" ].state.health'), ['allplayers', steamId, 'state', 'health']);
});

test('GSI access never evaluates expressions, prototype chains or getters, and never exposes auth', () => {
  let getterCalls = 0;
  const raw = { player: Object.create({ inherited: 'secret' }), auth: { token: 'secret' } };
  Object.defineProperty(raw, 'getter', { enumerable: true, get() { getterCalls++; return 'unsafe'; } });
  raw.player.health = 50;
  for (const path of ['player.__proto__', 'player.constructor', 'player["prototype"]', 'auth.token', 'player["constructor"]["prototype"]', 'player.health.toString()', 'player[health]', 'values[0+1]', 'player;globalThis.pwned=true', 'player..health', '$.', '$player', 'player["health"', 'player[]', '.player', 'player[0].']) {
    assert.throws(() => parseGsiPath(path), path); assert.equal(getGsiPath(raw, path), undefined);
  }
  assert.equal(getGsiPath(raw, 'player.inherited'), undefined);
  assert.equal(getGsiPath(raw, 'getter'), undefined); assert.equal(getterCalls, 0);
  const printed = formatGsiValue(raw);
  assert.equal(printed.includes('secret'), false); assert.equal(getterCalls, 0);
  assert.throws(() => validateCanvasElement({ ...createCanvasElement('gsi'), gsiPath: 'player.name.toUpperCase()' }));
  assert.equal(globalThis.pwned, undefined);
});

test('GSI display formats primitives, bounded JSON and missing fallback without losing zero or false', () => {
  assert.equal(formatGsiValue(0), '0'); assert.equal(formatGsiValue(false), 'false'); assert.equal(formatGsiValue(null), 'null'); assert.equal(formatGsiValue(''), '');
  assert.equal(formatGsiValue(undefined, '等待 GSI'), '等待 GSI'); assert.equal(formatGsiValue(Infinity, '—'), '—');
  assert.equal(formatGsiValue({ kills: 12, alive: true }), '{"kills":12,"alive":true}');
  assert.equal(formatGsiValue(Array.from({ length: 100 }, (_, i) => i)), JSON.stringify(Array.from({ length: 20 }, (_, i) => i)));
  assert.equal(formatGsiValue('x'.repeat(1000)).length, 500);
  assert.ok(formatGsiValue({ long: 'x'.repeat(9999), more: Array(100).fill({ nested: Array(100).fill(1) }) }).length <= 500);
  const cycle = {}; cycle.self = cycle; assert.equal(formatGsiValue(cycle), '{"self":"[Circular]"}');
  const raw = { player: { state: { health: 0 } } };
  const gsi = createCanvasElement('gsi', { prefix: 'HP ', suffix: ' / 100', defaultText: '未连接' });
  assert.equal(canvasElementText(gsi, raw), 'HP 0 / 100'); assert.equal(canvasElementText(gsi, {}), 'HP 未连接 / 100');
  assert.equal(canvasElementText(createCanvasElement('text', { text: '<b>literal</b>\n第二行', prefix: '[', suffix: ']' }), {}), '[<b>literal</b>\n第二行]');
});
