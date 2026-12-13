export const SYSTEM_LANGUAGE = 'system';
export function resolveSystemLanguage(preferences, available, fallback = 'en-US') {
  const locales = new Set(available);
  for (const value of Array.isArray(preferences) ? preferences : [preferences]) {
    if (typeof value !== 'string') continue;
    const locale = value.replaceAll('_', '-');
    const exact = [...locales].find(item => item.toLowerCase() === locale.toLowerCase());
    if (exact) return exact;
    const language = locale.split('-')[0].toLowerCase();
    const preferred = language === 'zh' ? /(?:hant|tw|hk|mo)/i.test(locale) ? 'zh-TW' : 'zh-CN'
      : { en: 'en-US', ja: 'ja-JP', ko: 'ko-KR', ru: 'ru-RU' }[language];
    if (preferred && locales.has(preferred)) return preferred;
    const same = [...locales].find(item => item.split('-')[0].toLowerCase() === language);
    if (same) return same;
  }
  return locales.has(fallback) ? fallback : locales.has('zh-CN') ? 'zh-CN' : [...locales][0];
}
/** @param {{ selection?: string, confirmedVersion?: string, version: string, languages: { locale: string, name: string }[], preferred?: string[] }} options */
export function languageState({ selection = SYSTEM_LANGUAGE, confirmedVersion = '', version, languages, preferred = [] }) {
  const available = languages.map(language => language.locale);
  const recommendation = resolveSystemLanguage(preferred, available);
  const invalidSelection = selection !== SYSTEM_LANGUAGE && !available.includes(selection);
  if (invalidSelection) selection = SYSTEM_LANGUAGE;
  return { selection, locale: selection === SYSTEM_LANGUAGE ? recommendation : selection,
    recommendation, needsPrompt: invalidSelection || confirmedVersion !== version, version, languages };
}
