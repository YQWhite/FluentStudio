import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { languageState, resolveSystemLanguage } from '../shared/language-preferences.mjs';
const require = createRequire(import.meta.url);
const { createLanguagePreferences } = require('../electron/language-preferences.cjs');
const languages = ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'ru-RU'].map(locale => ({ locale, name: locale }));
const available = languages.map(language => language.locale);

test('system languages resolve Chinese scripts, regional variants and ordered fallbacks', () => {
  for (const [system, expected] of Object.entries({ 'zh-Hant-HK': 'zh-TW', 'zh_MO': 'zh-TW', 'zh-Hans-SG': 'zh-CN', 'zh-TW': 'zh-TW', 'en-GB': 'en-US', 'ja': 'ja-JP', 'ko-KR': 'ko-KR', 'ru': 'ru-RU', 'fr-FR': 'en-US' })) {
    assert.equal(resolveSystemLanguage([system], available), expected, system);
  }
  assert.equal(resolveSystemLanguage(['fr', 'ru-RU', 'en-US'], available), 'ru-RU');
  assert.equal(resolveSystemLanguage([], ['zh-CN']), 'zh-CN');
});

test('language prompt appears only before the first saved choice and never returns on update', () => {
  const base = { languages, version: '2.12.0', preferred: ['ja-JP'] };
  const first = languageState(base);
  assert.equal(first.selection, 'system'); assert.equal(first.locale, 'ja-JP'); assert.equal(first.needsPrompt, true);
  const manual = languageState({ ...base, selection: 'en-US', confirmedVersion: '2.12.0' });
  assert.equal(manual.locale, 'en-US'); assert.equal(manual.recommendation, 'ja-JP'); assert.equal(manual.needsPrompt, false);
  assert.equal(languageState({ ...base, selection: 'en-US', confirmedVersion: '2.11.1' }).needsPrompt, false);
  assert.equal(languageState({ ...base, selection: 'en-US' }).needsPrompt, true, 'A saved locale without a confirmation marker still needs its one-time confirmation.');
  assert.equal(languageState({ ...base, selection: 'missing' }).selection, 'system');
  assert.equal(languageState({ ...base, selection: 'missing', confirmedVersion: base.version }).needsPrompt, true);
});

test('native language preference survives restart and updates, follows OS changes, and rejects invalid writes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-language-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let preferred = ['ko-KR']; const changes = [];
  const create = version => createLanguagePreferences({ directory, version, languages, preferred: () => preferred, onChange: locale => changes.push(locale) });
  const first = create('2.12.0'); assert.equal(first.snapshot().locale, 'ko-KR');
  assert.equal(first.select('en-US').needsPrompt, false);
  const saved = fs.readFileSync(path.join(directory, 'language-preferences.json'), 'utf8');
  assert.throws(() => first.select('../unknown'));
  assert.equal(fs.readFileSync(path.join(directory, 'language-preferences.json'), 'utf8'), saved);
  const restarted = create('2.12.0'); assert.equal(restarted.snapshot().locale, 'en-US'); assert.equal(restarted.snapshot().needsPrompt, false);
  const updated = create('2.13.0'); assert.equal(updated.snapshot().locale, 'en-US'); assert.equal(updated.snapshot().needsPrompt, false);
  updated.select('system'); preferred = ['zh-Hant-TW']; assert.equal(updated.snapshot().locale, 'zh-TW');
  assert.equal(updated.snapshot().needsPrompt, false); assert.equal(changes.at(-1), 'zh-TW');
});

test('corrupted native preferences and unavailable system language still open the chooser', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-language-invalid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'language-preferences.json'), '{broken');
  const preferences = createLanguagePreferences({ directory, version: '2.12.0', languages, preferred: () => { throw new Error('OS unavailable'); } });
  assert.equal(preferences.snapshot().locale, 'en-US'); assert.equal(preferences.snapshot().needsPrompt, true);
});
