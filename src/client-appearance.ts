import { useSyncExternalStore } from 'react';

export type ClientAppearance = {
  theme: 'default' | 'christmas';
  mode: 'dark' | 'light';
  accents: Record<string, string>;
  backgroundImage: string;
  backgroundBrightness: number;
  backgroundBlur: number;
  backgroundBlurMode: 'clear' | 'soft' | 'frosted';
  backgroundShade: number;
  holidayDecor: boolean;
};

export const clientAppearanceDefaults: ClientAppearance = {
  theme: 'default', mode: 'dark', accents: {}, backgroundImage: '',
  backgroundBrightness: 100, backgroundBlur: 0, backgroundBlurMode: 'soft', backgroundShade: 34, holidayDecor: true,
};

const storageKey = 'fluent.client.appearance.v1';
const subscribers = new Set<() => void>();
const accentKey = (theme: ClientAppearance['theme'], mode: ClientAppearance['mode']) => `${theme}-${mode}`;
const isAccent = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

function normalize(value: unknown): ClientAppearance {
  const source = value && typeof value === 'object' ? value as Partial<ClientAppearance> : {};
  const accents = source.accents && typeof source.accents === 'object' ? source.accents : {};
  return {
    theme: source.theme === 'christmas' ? 'christmas' : 'default',
    mode: source.mode === 'light' ? 'light' : 'dark',
    accents: Object.fromEntries(Object.entries(accents).filter(([key, color]) =>
      ['default-dark', 'default-light', 'christmas-dark', 'christmas-light'].includes(key) && isAccent(color))),
    backgroundImage: typeof source.backgroundImage === 'string' && source.backgroundImage.startsWith('data:image/') && source.backgroundImage.length <= 2_100_000 ? source.backgroundImage : '',
    backgroundBrightness: Number.isFinite(source.backgroundBrightness) ? Math.max(35, Math.min(145, Number(source.backgroundBrightness))) : 100,
    backgroundBlur: Number.isFinite(source.backgroundBlur) ? Math.max(0, Math.min(24, Number(source.backgroundBlur))) : 0,
    backgroundBlurMode: ['clear', 'soft', 'frosted'].includes(source.backgroundBlurMode || '') ? source.backgroundBlurMode! : 'soft',
    backgroundShade: Number.isFinite(source.backgroundShade) ? Math.max(0, Math.min(80, Number(source.backgroundShade))) : 34,
    holidayDecor: source.holidayDecor !== false,
  };
}

function readSaved(): ClientAppearance {
  try { return normalize(JSON.parse(localStorage.getItem(storageKey) || 'null')); }
  catch { return clientAppearanceDefaults; }
}

let current = readSaved();

export function getClientAppearance() { return current; }

export function subscribeClientAppearance(listener: () => void) {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

export function updateClientAppearance(patch: Partial<ClientAppearance>) {
  current = normalize({ ...current, ...patch, accents: patch.accents ? { ...current.accents, ...patch.accents } : current.accents });
  try { localStorage.setItem(storageKey, JSON.stringify(current)); } catch { /* Private or limited storage leaves the current session usable. */ }
  subscribers.forEach(listener => listener());
  return current;
}

export function resetClientAppearance() {
  current = clientAppearanceDefaults;
  try { localStorage.removeItem(storageKey); } catch { /* Preferences are already reset for this session. */ }
  subscribers.forEach(listener => listener());
  return current;
}

export function useClientAppearance() {
  return useSyncExternalStore(subscribeClientAppearance, getClientAppearance, getClientAppearance);
}

export function clientAccent(appearance: ClientAppearance) {
  const key = accentKey(appearance.theme, appearance.mode);
  return appearance.accents[key] || (appearance.theme === 'christmas'
    ? appearance.mode === 'dark' ? '#d96570' : '#bd4250'
    : appearance.mode === 'dark' ? '#dfff00' : '#168a72');
}

export function clientAccentInk(color: string) {
  const channels = color.slice(1).match(/.{2}/g)?.map(value => parseInt(value, 16) / 255) || [1, 1, 1];
  const luminance = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  return luminance > 0.39 ? '#15211b' : '#ffffff';
}
