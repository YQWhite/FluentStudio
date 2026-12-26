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

test('inline section items and nested action content translate without changing navigation IDs or class names', () => {
  const source = 'const SectionTabs="tabs",Surface="surface",Badge="badge",online=false; export const result=<SectionTabs items={[{id:"connection",label:"游戏与连接",description:"运行状态",content:<Surface title="连接设置" action={<Badge>{online?"已连接":"等待输入"}</Badge>}><p>固定说明</p><span className={`state-${online}`}>本地服务</span></Surface>}]} />;';
  const transformed = transformUiSource(source, path.join(projectRoot, 'src/Fixture.tsx'));
  const code = ts.transpileModule(transformed.replace(/^import[^\n]+\n/, ''), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {}, translations = { '游戏与连接': 'Game and connections', '运行状态': 'Status', '连接设置': 'Connection settings', '等待输入': 'Waiting for input', '固定说明': 'Fixed description', '本地服务': 'Local service' };
  new Function('require', 'exports', '__fluentText', code)(require, exports, key => translations[key] || key);
  const item = exports.result.props.items[0];
  assert.equal(item.id, 'connection'); assert.equal(item.label, 'Game and connections'); assert.equal(item.description, 'Status');
  assert.equal(item.content.props.title, 'Connection settings'); assert.equal(item.content.props.action.props.children, 'Waiting for input');
  assert.equal(item.content.props.children[0].props.children, 'Fixed description');
  assert.equal(item.content.props.children[1].props.className, 'state-false');
});

test('all five translated catalogs reject tokenizer artifacts and retain technical underscores', () => {
  const catalogs = readCatalogs();
  for (const catalog of Object.values(catalogs)) for (const value of Object.values(catalog.messages)) assert.ok(!value.includes('\u2581'), catalog.locale + ': ' + value);
  assert.equal(createTranslator(catalogs, 'en-US').t('phase_countdowns'), 'phase_countdowns');
  assert.throws(() => validateCatalog({ locale: 'en-US', name: 'English', messages: { text: '\u2581Translated' } }), /tokenizer/);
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

test('extraction preserves the current concise navigation and complete locale catalogs',()=>{const catalogs=readCatalogs(),messages=catalogs['zh-CN'].messages;for(const key of ['导播工作台','击杀回放','局内互动','自动导播','比赛配置','画布编辑','素材与布局','小地图','输出设置','软件设置','账户与云同步','已保存','已保存并同步至云端','已保存，云端同步失败'])assert.equal(messages[key],key,key);for(const catalog of Object.values(catalogs))validateCatalog(catalog,collectMessages());});

test('the real native main process bundles the language catalog without altering technical file references', async () => {
  const result = await build({ absWorkingDir: projectRoot, entryPoints: ['electron/main.cjs'], bundle: true, write: false, platform: 'node', format: 'cjs', charset: 'utf8', minify: true,
    define: { __FLUENT_PROTECTED__: 'true', __FLUENT_REPLAY__: 'false' },
    external: ['electron', 'bytenode', 'original-fs'], alias: { 'css-tree': require.resolve('css-tree') }, plugins: [nativeI18nPlugin()], logLevel: 'silent' });
  const output = result.outputFiles[0].text;
  assert.ok(output.includes('打开导播控制台')); assert.ok(output.includes('messages:')); assert.ok(output.includes('schemaVersion'));
  assert.ok(!output.includes("require(\"virtual:fluent-locales\")"));
});
