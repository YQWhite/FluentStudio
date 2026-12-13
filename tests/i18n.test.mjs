import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { build } from 'esbuild';
import { transformUiSource, projectRoot } from '../scripts/i18n-source.mjs';
import { readCatalogs, collectMessages } from '../scripts/i18n.mjs';
import { nativeI18nPlugin } from '../scripts/i18n-plugin.mjs';
import { createTranslator, validateCatalog } from '../shared/i18n.mjs';
const require = createRequire(import.meta.url);

test('source instrumentation changes fixed labels but leaves identical player names and user data untouched', () => {
  const source = `const player = JSON.parse('{"name":"导播总览"}'); export const result = <div title="固定提示"><span>导播总览</span><span>{player.name}</span><b>{\`已选 \${3} 位选手\`}</b></div>;`;
  // A JSON response is runtime input, and is never itself wrapped or translated.
  const transformed = transformUiSource(source, path.join(projectRoot, 'src/Fixture.tsx'));
  assert.ok(transformed.includes('player.name')); assert.match(transformed, /__fluentText\(/);
  const code = ts.transpileModule(transformed.replace(/^import[^\n]+\n/, ''), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const translate = createTranslator({ 'zh-CN': { messages: { '导播总览': '导播工作台', '固定提示': '新提示', '已选 {p0} 位选手': '已勾选 {p0} 人' } } });
  const exports = {};
  new Function('require', 'exports', '__fluentText', 'input', code)(require, exports, translate.t, '{"name":"导播总览"}');
  assert.equal(exports.result.props.title, '新提示');
  assert.equal(exports.result.props.children[0].props.children, '导播工作台');
  assert.equal(exports.result.props.children[1].props.children, '导播总览');
  assert.equal(exports.result.props.children[2].props.children, '已勾选 3 人');
});

test('technical JSX expressions and SVG paths remain unchanged in every language', () => {
  const source = 'export const item = <div className={`team-${side}`} data-path={"/uploads/player.png"} title={`队伍 ${name}`}><svg><path d={`M ${x} ${y}`} /></svg></div>;';
  const transformed = transformUiSource(source, path.join(projectRoot, 'src/Fixture.tsx'));
  assert.match(transformed, /className=\{`team-\$\{side\}`\}/);
  assert.match(transformed, /d=\{`M \$\{x\} \$\{y\}`\}/);
  assert.match(transformed, /title=\{__fluentText\(/);
  assert.equal((transformed.match(/__fluentText\(/g) || []).length, 1);
  const preferences = path.join(projectRoot, 'shared/language-preferences.mjs');
  assert.equal(transformUiSource(fs.readFileSync(preferences, 'utf8'), preferences), null);
});

test('catalogs cover all extracted strings and preserve interpolation, missing-key fallback and locale selection', () => {
  const catalogs = readCatalogs(), messages = collectMessages();
  assert.ok(messages.size > 4000);
  assert.deepEqual(Object.keys(catalogs).sort(), ['en-US', 'ja-JP', 'ko-KR', 'ru-RU', 'zh-CN', 'zh-TW']);
  for (const catalog of Object.values(catalogs)) validateCatalog(catalog, messages);
  const translator = createTranslator({ 'zh-CN': { messages: { fixed: '原文' } }, 'test': { messages: { fixed: '改过的描述', dynamic: '选手：{p0}' } } }, 'test');
  assert.equal(translator.t('fixed'), '改过的描述'); assert.equal(translator.t('dynamic', { p0: '导播总览' }), '选手：导播总览');
  assert.equal(translator.t('fallback'), 'fallback'); translator.setLocale('zh-CN'); assert.equal(translator.t('fixed'), '原文');
  assert.throws(() => validateCatalog({ locale: 'zh-CN', name: '简体中文', messages: { '选手 {p0}': '丢失参数' } }, new Set(['选手 {p0}'])));
  assert.throws(() => validateCatalog({ locale: 'en-US', name: 'English', messages: {} }, new Set(['fixed'])));
});

test('extraction preserves the approved Chinese navigation and descriptions', () => {
  const messages = readCatalogs()['zh-CN'].messages;
  for (const [key, value] of Object.entries({
    '导播总览': '软件总览', '副机击杀回放': '击杀回放', '局内语音与文字': '局内互动', 'AI 导播': '自动导播',
    '比赛准备': '比赛配置', '自定义': '调整布局', '原生小地图': '地图设置', '输出与捕获': '输出设置', '连接与设置': '软件设置',
    '可使用时长已用尽，请激活兑换码。': '可使用时长已用尽',
    '该账号正在另一台设备使用，请先停用另一会话。': '已在另一设备启动，请先关闭该设备',
    '使用会话已失效，请重新启用 UI。': '会话已失效，请重新启用 UI。',
    '暂时无法启用 UI，请检查账号时长与网络连接。': '连接超时，请重试',
    '把赛场里的文字，带到直播。': '展示局内文字互动信息至直播。',
    '选取局内聊天，按 SteamID 显示 HUD 中的选手名称，手动送往浏览器源。': '选取局内聊天，按 SteamID 显示 HUD 中的选手名称，手动推送至浏览器源。',
    '让赛场里的声音，被听见。': '展示队内语音至直播',
    '独立记录每一位选手，选取对话，多轨合成后送往直播。': '独立记录每一位选手，选取对话，多轨合成。',
  })) assert.equal(messages[key], value, key);
});

test('the real native main process bundles the language catalog without altering technical file references', async () => {
  const result = await build({ absWorkingDir: projectRoot, entryPoints: ['electron/main.cjs'], bundle: true, write: false, platform: 'node', format: 'cjs', charset: 'utf8', minify: true,
    define: { __FLUENT_PROTECTED__: 'true', __FLUENT_REPLAY__: 'false' },
    external: ['electron', 'bytenode', 'original-fs'], alias: { 'css-tree': require.resolve('css-tree') }, plugins: [nativeI18nPlugin()], logLevel: 'silent' });
  const output = result.outputFiles[0].text;
  assert.ok(output.includes('打开导播控制台')); assert.ok(output.includes('messages:')); assert.ok(output.includes('schemaVersion'));
  assert.ok(!output.includes("require(\"virtual:fluent-locales\")"));
});
