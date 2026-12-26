import fs from 'node:fs';
import path from 'node:path';
import { collectMessages } from './i18n.mjs';
const messages = collectMessages(), directory = path.resolve('public/locales');
const report = {};
for (const file of fs.readdirSync(directory).filter(file => file.endsWith('.json'))) {
  const catalog = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
  const missing = [...messages.keys()].filter(key => !Object.hasOwn(catalog.messages, key));
  report[catalog.locale] = { total: messages.size, missing: missing.map(key => ({ key, source: messages.get(key) })) };
}
fs.mkdirSync('test-results/i18n', { recursive: true }); fs.writeFileSync('test-results/i18n/catalog-audit.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(Object.fromEntries(Object.entries(report).map(([locale, report]) => [locale, { total: report.total, missing: report.missing.length, examples: report.missing.slice(0, 8).map(entry => entry.key) }]))));
if (process.argv.includes('--check') && Object.values(report).some(report => report.missing.length)) process.exitCode = 1;
