import fs from 'node:fs';
import path from 'node:path';
import { projectRoot, sourceFiles, transformUiSource } from './i18n-source.mjs';
import { validateCatalog } from '../shared/i18n.mjs';
const directory = path.join(projectRoot, 'public/locales'), filename = path.join(directory, 'zh-CN.json');
export function readCatalogs() {
  const catalogs = {};
  if (!fs.existsSync(directory)) return catalogs;
  for (const file of fs.readdirSync(directory).filter(file => /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*\.json$/.test(file))) {
    const catalog = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
    validateCatalog(catalog);
    if (file !== catalog.locale + '.json') throw new Error('语言标识与文件名不同：' + file);
    catalogs[catalog.locale] = catalog;
  }
  return catalogs;
}
export function collectMessages() {
  const messages = new Map();
  for (const source of sourceFiles()) transformUiSource(fs.readFileSync(source, 'utf8'), source, { rewrite: false, collect(text, location) {
    if (!messages.has(text)) messages.set(text, []);
    messages.get(text).push(location);
  } });
  return messages;
}
export function extractCatalog({ check = false } = {}) {
  const messages = collectMessages(), existing = fs.existsSync(filename) ? JSON.parse(fs.readFileSync(filename, 'utf8')) : { locale: 'zh-CN', name: '简体中文', messages: {} };
  const priority = ['导播总览', '副机击杀回放', '语音捕获', '局内语音与文字', 'AI 导播', '比赛准备', '画布编辑', '自定义', '原生小地图', '输出与捕获', '连接与设置', '团队空间'];
  const keys = [...new Set([...priority.filter(key => messages.has(key)), ...messages.keys()])];
  const catalog = { locale: 'zh-CN', name: existing.name || '简体中文', messages: Object.fromEntries(keys.map(key => [key, existing.messages?.[key] ?? key])) };
  validateCatalog(catalog, messages);
  const missing = keys.filter(key => !Object.hasOwn(existing.messages || {}, key));
  if (check && missing.length) throw new Error(`中文语言文件缺少 ${missing.length} 项，请运行 npm run i18n:extract`);
  for (const entry of Object.values(readCatalogs())) validateCatalog(entry, check ? messages : undefined);
  if (!check) {
    fs.mkdirSync(directory, { recursive: true }); fs.writeFileSync(filename, JSON.stringify(catalog, null, 2) + '\n');
    const mapping = path.join(projectRoot, 'docs/i18n/source-map.json');
    fs.mkdirSync(path.dirname(mapping), { recursive: true });
    fs.writeFileSync(mapping, JSON.stringify(Object.fromEntries(messages), null, 2) + '\n');
  }
  console.log(JSON.stringify({ language: 'zh-CN', messages: keys.length, files: new Set([...messages.values()].flat().map(location => location.file)).size, check, filename }));
  return catalog;
}
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) extractCatalog({ check: process.argv.includes('--check') });
