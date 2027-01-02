import { trackInputSave } from '../design/save-feedback';

export type ClientPreferences = {
  version: 1;
  appearance?: Record<string, unknown>;
  sidebarCollapsed?: boolean;
  toolModes?: Partial<Record<'tools' | 'inspector', 'docked' | 'floating' | 'detached'>>;
  toolPositions?: Partial<Record<'tools' | 'inspector', { x: number; y: number; height: number }>>;
  language?: string;
  chatDuration?: number;
};
type Listener = (value: ClientPreferences) => void;
const listeners = new Set<Listener>();
const marker = 'fluent.client.preferences.migrated.v1';
let current: ClientPreferences | undefined;
let started = false, epoch = 0, scope = '', version = 0;
let pending: Partial<ClientPreferences> = {}, timer: ReturnType<typeof setTimeout> | undefined;
let saving = false;
let migrateTools = false;
export function mayMigrateToolPositions() { return migrateTools; }

function merge(base: ClientPreferences, patch: Partial<ClientPreferences>): ClientPreferences {
  return { ...base, ...patch,
    ...(patch.toolModes ? { toolModes: { ...base.toolModes, ...patch.toolModes } } : {}),
    ...(patch.toolPositions ? { toolPositions: { ...base.toolPositions, ...patch.toolPositions } } : {}) };
}
function notify(value: ClientPreferences) {
  current = value;
  listeners.forEach(listener => listener(value));
}
export function subscribeClientPreferences(listener: Listener) {
  listeners.add(listener);
  if (current) listener(current);
  return () => { listeners.delete(listener); };
}
export function receiveClientPreferences(value: ClientPreferences) {
  if (value?.version !== 1) return;
  notify(merge(value, pending));
}
function legacy(): Partial<ClientPreferences> {
  const value: Partial<ClientPreferences> = {};
  try {
    const appearance = JSON.parse(localStorage.getItem('fluent.client.appearance.v1') || 'null');
    if (appearance && typeof appearance === 'object') value.appearance = { ...appearance, backgroundImage: '' };
    const sidebar = localStorage.getItem('clientdev.nav.collapsed');
    if (sidebar !== null) value.sidebarCollapsed = sidebar === 'true';
    const modes: NonNullable<ClientPreferences['toolModes']> = {};
    for (const id of ['tools', 'inspector'] as const) {
      const mode = localStorage.getItem('fluent-studio-tool-mode-' + id);
      if (mode === 'docked' || mode === 'floating' || mode === 'detached') modes[id] = mode;
    }
    if (Object.keys(modes).length) value.toolModes = modes;
    const language = localStorage.getItem('fluent.locale.selection');
    if (language) value.language = language;
  } catch {}
  return value;
}
const legacySnapshot = legacy();
const legacyImage = (() => {
  try {
    const image = JSON.parse(localStorage.getItem('fluent.client.appearance.v1') || 'null')?.backgroundImage;
    return typeof image === 'string' && image.startsWith('data:image/') ? image : '';
  } catch { return ''; }
})();
async function migrateBackground(id: number) {
  if (!legacyImage) return;
  if (id !== epoch) return;
  const blob = await fetch(legacyImage).then(response => response.blob());
  if (id !== epoch) return;
  const extension = blob.type.split('/')[1]?.replace('svg+xml', 'svg') || 'png';
  const response = await fetch('/api/client-background?migrate=1&name=client-background.' + extension, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Fluent-Preferences-Scope': scope }, body: blob,
  });
  if (!response.ok) throw new Error('背景图片无法保存');
}
async function request(patch?: Partial<ClientPreferences>) {
  const response = await fetch('/api/client-preferences', {
    method: patch ? 'PATCH' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(scope && patch ? { 'X-Fluent-Preferences-Scope': scope } : {}) },
    ...(patch ? { body: JSON.stringify(patch) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '保存失败，请重试');
  return { value: data as ClientPreferences, scope: response.headers.get('X-Fluent-Preferences-Scope') || '' };
}
export async function refreshClientPreferences(migrate = false) {
  const id = ++epoch;
  clearTimeout(timer);
  const remote = await request();
  if (id !== epoch) return;
  scope = remote.scope;
  let imported = false;
  try { imported = localStorage.getItem(marker) === '1'; } catch {}
  const hasRemote = Object.keys(remote.value).some(key => key !== 'version');
  const onlyLanguage = Object.keys(remote.value).every(key => key === 'version' || key === 'language');
  migrateTools = migrate && !imported && (!hasRemote || onlyLanguage);
  if (migrate && !imported && (!hasRemote || onlyLanguage)) {
    const old = { ...legacySnapshot };
    if (remote.value.language) delete old.language;
    if (Object.keys(old).length) {
      await migrateBackground(id);
      if (id !== epoch) return;
      const saved = await request(old);
      if (id !== epoch) return;
      receiveClientPreferences(saved.value);
    } else receiveClientPreferences(remote.value);
  } else receiveClientPreferences(remote.value);
  try { localStorage.setItem(marker, '1'); } catch {}
  if (Object.keys(pending).length) void flushClientPreferences();
}
export function startClientPreferences() {
  if (started || !window.desktop || window !== window.top) return;
  started = true;
  void refreshClientPreferences(true).catch(report);
  window.addEventListener('fluent-work-copy-invalidated', () => {
    epoch++; scope = ''; pending = {}; version++; migrateTools = false;
    notify({ version: 1 });
    void refreshClientPreferences().catch(report);
  });
}
function report(error: unknown) {
  window.dispatchEvent(new CustomEvent('fluent-client-preferences-error', {
    detail: error instanceof Error ? error.message : '保存失败，请重试',
  }));
}
export function patchClientPreferences(patch: Partial<ClientPreferences>) {
  if (!window.desktop || window !== window.top) return;
  pending = merge({ version: 1, ...pending }, patch);
  version++;
  notify(merge(current || { version: 1, ...legacySnapshot }, patch));
  clearTimeout(timer);
  timer = setTimeout(() => { void flushClientPreferences(); }, 250);
}
export async function flushClientPreferences() {
  if (saving || !scope || !Object.keys(pending).length) return;
  const id = epoch, revision = version, patch = pending;
  saving = true;
  try {
    const remote = await trackInputSave('PATCH', () => request(patch));
    if (id !== epoch) return;
    if (revision === version) pending = {};
    receiveClientPreferences(remote.value);
  } catch (error) { report(error); }
  finally {
    saving = false;
    if (id !== epoch || revision !== version) {
      if (Object.keys(pending).length) void flushClientPreferences();
    }
  }
}
export function currentClientPreferences() { return current; }
