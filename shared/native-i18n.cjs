let catalogs;
try { catalogs = require('virtual:fluent-locales'); }
catch {
  const fs = require('node:fs'), path = require('node:path');
  const directory = path.join(__dirname, '../public/locales');
  catalogs = Object.fromEntries(fs.readdirSync(directory).filter(file => /^[a-z]{2,3}(?:-[A-Za-z0-9]+)*\.json$/.test(file)).map(file => {
    const catalog = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')); return [catalog.locale, catalog];
  }));
}
let locale = Object.hasOwn(catalogs, process.env.FLUENT_LOCALE || '') ? process.env.FLUENT_LOCALE : 'zh-CN';
exports.languages = Object.values(catalogs).map(catalog => ({ locale: catalog.locale, name: catalog.name }));
exports.setLocale = value => { if (Object.hasOwn(catalogs, value)) locale = value; };
// Load the device preference before other modules create their static labels.
try {
  const { app } = require('electron'), path = require('node:path');
  const replay = (typeof __FLUENT_REPLAY__ !== 'undefined' && __FLUENT_REPLAY__) || (!app.isPackaged && process.env.FLUENT_REPLAY === '1');
  const directory = !app.isPackaged && process.env.FLUENT_INSTANCE_DIR ? path.resolve(process.env.FLUENT_INSTANCE_DIR)
    : replay ? path.join(app.getPath('appData'), 'Fluent Studio Replay') : app.getPath('userData');
  require('../electron/language-preferences.cjs').createLanguagePreferences({ directory, version: app.getVersion(), languages: exports.languages,
    preferred: () => app.getPreferredSystemLanguages(), onChange: exports.setLocale }).snapshot();
} catch {}
exports.t = (key, parameters = {}) => (Object.hasOwn(catalogs[locale]?.messages || {}, key) ? catalogs[locale].messages[key] : Object.hasOwn(catalogs['zh-CN']?.messages || {}, key) ? catalogs['zh-CN'].messages[key] : key)
  .replace(/\{p(\d+)\}/g, (token, index) => Object.hasOwn(parameters, 'p' + index) ? String(parameters['p' + index]) : token);
