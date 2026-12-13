import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from './i18n-source.mjs';
import { validateCatalog } from '../shared/i18n.mjs';
const directory = path.join(projectRoot, 'public/locales');
const source = JSON.parse(fs.readFileSync(path.join(directory, 'zh-CN.json'), 'utf8'));
const rows = fs.readFileSync(path.join(projectRoot, 'docs/i18n/reviewed-translations.tsv'), 'utf8').replace(/\r?\n$/, '').split(/\r?\n/).map(line => line.split('|').map(cell => cell.replaceAll('\\n', '\n').replaceAll('\\s', ' ')));
const [header, ...entries] = rows;
const overrides = new Map();
for (const row of entries) {
  if (row.length !== header.length) throw new Error('Review column mismatch: ' + row[0]);
  if (overrides.has(row[0])) throw new Error('Duplicate reviewed phrase: ' + row[0]);
  overrides.set(row[0], row);
}
for (let column = 1; column < header.length; column++) {
  const filename = path.join(directory, header[column] + '.json');
  const catalog = JSON.parse(fs.readFileSync(filename, 'utf8'));
  let count = 0;
  for (const [key, value] of Object.entries(source.messages)) {
    const row = overrides.get(value);
    if (row) { catalog.messages[key] = row[column]; count++; }
  }
  catalog.messages = Object.fromEntries(Object.keys(source.messages).map(key => [key, catalog.messages[key]]));
  validateCatalog(catalog, new Set(Object.keys(source.messages)));
  fs.writeFileSync(filename, JSON.stringify(catalog, null, 2) + '\n');
  console.log(catalog.locale, count, 'reviewed phrases applied');
}
