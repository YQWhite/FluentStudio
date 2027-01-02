export function createTranslator(catalogs, initialLocale = 'zh-CN') {
  let locale = Object.hasOwn(catalogs, initialLocale) ? initialLocale : 'zh-CN';
  return {
    get locale() { return locale; },
    setLocale(value) { if (!Object.hasOwn(catalogs, value)) throw new Error('Unknown locale: ' + value); locale = value; },
    t(key, parameters = {}) {
      const own = language => Object.hasOwn(catalogs[language]?.messages || {}, key) ? catalogs[language].messages[key] : undefined;
      const value = own(locale) ?? own('zh-CN') ?? key;
      return value.replace(/\{p(\d+)\}/g, (token, index) => Object.hasOwn(parameters, 'p' + index) ? String(parameters['p' + index]) : token);
    },
  };
}
export function validateCatalog(catalog, originals) {
  if (!catalog || typeof catalog !== 'object' || !catalog.messages || typeof catalog.messages !== 'object' || Array.isArray(catalog.messages) ||
      typeof catalog.locale !== 'string' || typeof catalog.name !== 'string') throw new Error('Language catalog needs locale, name and messages');
  for (const [key, value] of Object.entries(catalog.messages)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key) || typeof value !== 'string') throw new Error('Invalid language entry: ' + key);
    if (value.includes('\u2581')) throw new Error('Language entry contains a tokenizer marker: ' + key);
    const parameters = text => [...new Set(text.match(/\{p\d+\}/g) || [])].sort().join(',');
    if (originals?.has(key) && parameters(key) !== parameters(value)) throw new Error('语言条目需保留动态占位符：' + key);
  }
  for (const key of originals?.keys() || []) {
    if (!Object.hasOwn(catalog.messages, key)) throw new Error('语言文件缺少条目：' + key);
  }
  return catalog;
}
