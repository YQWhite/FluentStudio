import catalogs, { loaders, version } from 'virtual:fluent-locales';
import { createTranslator } from '../../shared/i18n.mjs';
import { languageState, SYSTEM_LANGUAGE } from '../../shared/language-preferences.mjs';
import { setMessageTranslator } from './message';
import { subscribeClientPreferences } from '../state/client-preferences';
export { errorText } from './message';
export const availableLanguages = Object.values(catalogs).map(catalog => ({ locale: catalog.locale, name: catalog.name }));
type LanguageState = ReturnType<typeof languageState>;
let saved = { selection: SYSTEM_LANGUAGE, confirmedVersion: '' };
try { saved = { selection: localStorage.getItem('fluent.locale.selection') || localStorage.getItem('fluent.locale') || SYSTEM_LANGUAGE,
  confirmedVersion: localStorage.getItem('fluent.locale.confirmedVersion') || '' }; } catch {}
let preference = languageState({ ...saved, version, languages: availableLanguages, preferred: typeof navigator === 'undefined' ? [] : [...navigator.languages] });
if (typeof window !== 'undefined' && window.desktop) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const native = await Promise.race([window.desktop.invoke('language-state'), new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), 4000); })]);
    if (native && availableLanguages.some(language => language.locale === native.locale)) preference = native as LanguageState;
  } catch {} finally { clearTimeout(timeout); }
}
async function loadLanguage(locale: string) {
  const load = loaders[locale];
  if (!load) return;
  catalogs[locale].messages = (await load()).default;
  delete loaders[locale];
}
await loadLanguage(preference.locale).catch(() => {});
const translator = createTranslator(catalogs, preference.locale);
export const t = translator.t;
setMessageTranslator(t);
export const getLocale = () => translator.locale;
export const getLanguagePreference = () => preference;
let previewId = 0;
export async function previewLanguage(selection: string) {
  const id = ++previewId;
  const locale = selection === SYSTEM_LANGUAGE ? preference.recommendation : selection;
  await loadLanguage(locale).catch(() => {});
  if (id !== previewId) return;
  translator.setLocale(locale);
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
}
export async function saveLanguagePreference(selection: string) {
  ++previewId;
  await loadLanguage(selection === SYSTEM_LANGUAGE ? preference.recommendation : selection);
  const previous = preference.locale;
  let next = languageState({ selection, confirmedVersion: version, version, languages: availableLanguages, preferred: [preference.recommendation] });
  if (typeof window !== 'undefined' && window.desktop) next = await window.desktop.invoke('language-set', { selection });
  try {
    localStorage.setItem('fluent.locale.selection', next.selection);
    localStorage.setItem('fluent.locale.confirmedVersion', next.version);
    localStorage.setItem('fluent.locale', next.locale);
  } catch {}
  preference = next; translator.setLocale(next.locale);
  if (next.locale !== previous && typeof location !== 'undefined') location.reload();
  return next;
}
export const setLocale = saveLanguagePreference;
let sharedLanguageRevision = 0;
subscribeClientPreferences(value => {
  const selection = value.language;
  if (!selection || selection === preference.selection) return;
  const revision = ++sharedLanguageRevision;
  const previous = preference.locale;
  const locale = selection === SYSTEM_LANGUAGE ? preference.recommendation : selection;
  void loadLanguage(locale).then(() => {
    if (revision !== sharedLanguageRevision) return;
    const next = languageState({ selection, confirmedVersion: version, version, languages: availableLanguages, preferred: [preference.recommendation] });
    preference = next;
    translator.setLocale(next.locale);
    try {
      localStorage.setItem('fluent.locale.selection', next.selection);
      localStorage.setItem('fluent.locale.confirmedVersion', next.version);
      localStorage.setItem('fluent.locale', next.locale);
    } catch {}
    if (typeof window !== 'undefined' && window.desktop) void window.desktop.invoke('language-set', { selection }).catch(() => {});
    if (next.locale !== previous && typeof location !== 'undefined') location.reload();
  }).catch(() => {});
});
if (typeof document !== 'undefined') document.documentElement.lang = translator.locale;
