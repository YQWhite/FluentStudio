const fs = require('node:fs');
const path = require('node:path');
const { languageState, SYSTEM_LANGUAGE } = require('../shared/language-preferences.mjs');
function createLanguagePreferences({ directory, version, languages, preferred, onChange = () => {} }) {
  const filename = path.join(directory, 'language-preferences.json');
  let preferences = {}, active;
  try { preferences = JSON.parse(fs.readFileSync(filename, 'utf8')); } catch {}
  function snapshot() {
    let system;
    try { system = preferred(); } catch { system = []; }
    const state = languageState({ ...preferences, version, languages, preferred: system });
    if (state.locale !== active) { active = state.locale; onChange(state.locale); }
    return state;
  }
  function select(selection) {
    if (selection !== SYSTEM_LANGUAGE && !languages.some(language => language.locale === selection)) throw new Error('Unsupported interface language');
    const next = { selection, confirmedVersion: version };
    fs.mkdirSync(directory, { recursive: true });
    const temporary = filename + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2)); fs.renameSync(temporary, filename);
    preferences = next;
    return snapshot();
  }
  return { snapshot, select };
}
module.exports = { createLanguagePreferences };
