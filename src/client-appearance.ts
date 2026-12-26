import { useSyncExternalStore } from 'react';

export type ClientSurfaceGroup = 'navigation' | 'controls';
export const seasonalThemesEnabled = false;
export type ClientSurface = { color: string; opacity: number; blur: number; blurMode: 'clear' | 'soft' | 'frosted' };
const appearanceKeys = ['default-dark', 'default-light', 'christmas-dark', 'christmas-light'];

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
  surfaces: Record<string, Partial<Record<ClientSurfaceGroup, ClientSurface>>>;
};

export const clientAppearanceDefaults: ClientAppearance = {
  theme: 'default', mode: 'dark', accents: {}, backgroundImage: '',
  backgroundBrightness: 100, backgroundBlur: 0, backgroundBlurMode: 'soft', backgroundShade: 34, holidayDecor: true, surfaces: {},
};

const storageKey = 'fluent.client.appearance.v1';
const subscribers = new Set<() => void>();
const accentKey = (theme: ClientAppearance['theme'], mode: ClientAppearance['mode']) => `${theme}-${mode}`;
const isAccent = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

function normalize(value: unknown): ClientAppearance {
  const source = value && typeof value === 'object' ? value as Partial<ClientAppearance> : {};
  const accents = source.accents && typeof source.accents === 'object' ? source.accents : {};
  const surfaces: ClientAppearance['surfaces'] = {};
  for (const key of appearanceKeys) {
    const saved = source.surfaces?.[key];
    if (!saved || typeof saved !== 'object') continue;
    for (const group of ['navigation', 'controls'] as const) {
      const surface = saved[group];
      if (!surface || !isAccent(surface.color)) continue;
      surfaces[key] ||= {};
      surfaces[key][group] = {
        color: surface.color,
        opacity: Number.isFinite(surface.opacity) ? Math.max(0, Math.min(100, surface.opacity)) : 100,
        blur: Number.isFinite(surface.blur) ? Math.max(0, Math.min(40, surface.blur)) : 0,
        blurMode: surface.blurMode === 'frosted' || surface.blurMode === 'soft' ? surface.blurMode : 'clear',
      };
    }
  }
  return {
    theme: source.theme === 'christmas' ? 'christmas' : 'default',
    mode: source.mode === 'light' ? 'light' : 'dark',
    accents: Object.fromEntries(Object.entries(accents).filter(([key, color]) =>
      appearanceKeys.includes(key) && isAccent(color))),
    backgroundImage: typeof source.backgroundImage === 'string' && source.backgroundImage.startsWith('data:image/') ? source.backgroundImage : '',
    backgroundBrightness: Number.isFinite(source.backgroundBrightness) ? Math.max(35, Math.min(145, Number(source.backgroundBrightness))) : 100,
    backgroundBlur: Number.isFinite(source.backgroundBlur) ? Math.max(0, Math.min(24, Number(source.backgroundBlur))) : 0,
    backgroundBlurMode: ['clear', 'soft', 'frosted'].includes(source.backgroundBlurMode || '') ? source.backgroundBlurMode! : 'soft',
    backgroundShade: Number.isFinite(source.backgroundShade) ? Math.max(0, Math.min(80, Number(source.backgroundShade))) : 34,
    holidayDecor: source.holidayDecor !== false,
    surfaces,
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
  current = normalize({ ...current, ...patch });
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
    : appearance.mode === 'dark' ? '#a7d7c5' : '#286c59');
}

export function clientAccentInk(color: string) {
  const channels = color.slice(1).match(/.{2}/g)?.map(value => parseInt(value, 16) / 255) || [1, 1, 1];
  const luminance = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  return luminance > 0.39 ? '#15211b' : '#ffffff';
}

export function clientSurface(appearance: ClientAppearance, group: ClientSurfaceGroup): ClientSurface {
  const saved = appearance.surfaces[accentKey(appearance.theme, appearance.mode)]?.[group];
  if (saved) return saved;
  const light = appearance.mode === 'light', holiday = appearance.theme === 'christmas';
  return {
    color: group === 'navigation' ? (holiday ? light ? '#eaf0e2' : '#19281e' : light ? '#ffffff' : '#131517')
      : holiday ? light ? '#fffaf0' : '#1b2b20' : light ? '#ffffff' : '#16191b',
    opacity: holiday ? 100 : group === 'navigation' ? 90 : light ? 93 : 88,
    blur: appearance.backgroundBlurMode === 'frosted' ? Math.max(8, appearance.backgroundBlur) : 12,
    blurMode: appearance.backgroundBlurMode === 'frosted' ? 'frosted' : 'clear',
  };
}

// Shared by the shell, portaled dialogs and detached tools. Surface alpha never fades text.
export function clientChromeStyle(appearance: ClientAppearance) {
  const accent = clientAccent(appearance);
  const style: Record<string, string> = { '--client-accent': accent, '--client-accent-ink': clientAccentInk(accent) };
  for (const group of ['navigation', 'controls'] as const) {
    const surface = clientSurface(appearance, group);
    const light = clientAccentInk(surface.color) !== '#ffffff';
    const prefix = `--client-${group}`;
    style[`${prefix}-color`] = surface.color;
    style[`${prefix}-fill`] = `color-mix(in srgb,${surface.color} ${surface.opacity}%,transparent)`;
    style[`${prefix}-text`] = light ? '#25332e' : '#edf2ef';
    style[`${prefix}-muted`] = light ? '#56685e' : '#a5b4ab';
    style[`${prefix}-edge`] = light ? '#192b23' : '#e0f2e7';
    style[`${prefix}-filter`] = surface.blurMode === 'clear' || surface.blur === 0 ? 'none'
      : `blur(${surface.blur}px)${surface.blurMode === 'frosted' ? ' saturate(1.45) contrast(1.06)' : ''}`;
  }
  return style;
}
