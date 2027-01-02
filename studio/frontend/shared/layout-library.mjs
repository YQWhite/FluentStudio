import { validateCanvas } from './canvas-layout.mjs';
import { defaults } from './model.mjs';
import { emptyLayoutLibrary } from './layout-library-defaults.mjs';

export { emptyLayoutLibrary } from './layout-library-defaults.mjs';
export const layoutConfigurationKeys = ['canvas', 'focus', 'visible', 'radar', 'output', 'players', 'library', 'sponsors', 'teams', 'broadcast', 'event', 'stage'];
const copy = value => structuredClone(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function safeTree(value, depth = 0, trusted) {
  if (depth > 64) throw new Error('UI 方案嵌套过深');
  if (!value || typeof value !== 'object') return;
  if (trusted?.has(value) && Object.isFrozen(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__','prototype','constructor'].includes(key)) throw new Error('UI 方案包含原型字段');
    safeTree(child, depth + 1, trusted);
  }
}
function requireComplete(value, template) {
  if (!object(value)) throw new Error('UI 方案缺少完整配置，请使用完整导出包');
  for (const [key, expected] of Object.entries(template)) {
    if (key === 'layoutLibrary' || key === 'tournaments') continue;
    if (!Object.hasOwn(value, key) || value[key] === undefined) throw new Error('UI 方案缺少完整配置，请使用完整导出包');
    if (Array.isArray(expected)) { if (!Array.isArray(value[key])) throw new Error('UI 方案配置类型无效'); }
    else if (object(expected)) requireComplete(value[key], expected);
  }
}
const optionalFocusSettings = ['hideDefaultAvatar', 'hideRosterDefaultAvatars', 'defaultAvatarCT', 'defaultAvatarT'];
const optionalBroadcastSettings = ['autoResults','economyCurve','customScenes','transition','overtimePersistent','overtimeIntroSeconds','pauseBrowserAudio','pauseSystemAudio','technicalPauseDefaultUI'];
const optionalPauseSettings = ['splitKinds', 'technical', 'tactical'];
function configurationTemplate(configuration) {
  const template = copy(defaults);
  if (Number(configuration.schemaVersion || 1) < 2) {
    delete template.logic;
    delete template.media;
    delete template.broadcast.showGG;
  } else {
    for (const key of optionalPauseSettings) delete template.media.pause[key];
  }
  for (const key of optionalBroadcastSettings) delete template.broadcast[key];
  for (const key of optionalFocusSettings) delete template.focus[key];
  return template;
}
export function upgradeLayoutConfiguration(configuration){
  const next=copy(configuration);next.schemaVersion=2;next.logic??=copy(defaults.logic);if(defaults.media)next.media??=copy(defaults.media);if(next.broadcast){for(const key of ['showGG',...optionalBroadcastSettings])next.broadcast[key]??=copy(defaults.broadcast[key]);}if(next.focus){for(const key of optionalFocusSettings)next.focus[key]??=defaults.focus[key];}return next;
}
// 从当前赛事设置中提取布局能携带的部分，保存为可独立启用的快照。
export function captureLayout(settings) {
  const configuration = Object.fromEntries(Object.entries(settings).filter(([key]) => !['layoutLibrary','tournaments','__proto__','prototype','constructor'].includes(key)).map(([key, value]) => [key, copy(value)]));
  configuration.schemaVersion ??= 2;
  configuration.studio ??= { version: 1, fields: [], values: {} };
  return configuration;
}
function combine(base, patch) {
  const output = copy(base);
  for (const [key, value] of Object.entries(patch)) { if (['__proto__','prototype','constructor'].includes(key)) throw new Error('UI 方案字段无效'); output[key] = object(value) && object(base[key]) ? combine(base[key], value) : copy(value); }
  return output;
}
export function migrateLayoutLibrary(settings) {
  const library = settings.layoutLibrary || emptyLayoutLibrary;
  if (library.version === 2) {const validated=validateLayoutLibrary(library);return {...validated,items:validated.items.map(item=>({...item,configuration:upgradeLayoutConfiguration(item.configuration)}))};}
  const legacy = validateLayoutLibrary(library);
  return { ...legacy, version: 2, items: legacy.items.map(item => ({ ...item, configuration: { ...combine(captureLayout(settings), item.configuration), canvas: copy(item.configuration.canvas) } })) };
}
export function upgradeLegacyLayout(item, settings) {
  const library = migrateLayoutLibrary({ ...settings, layoutLibrary: { version: 1, activeId: item.id, items: [item] } });
  return library.items[0];
}
// 用布局快照覆盖对应配置，同时保留本机使用的显示器。
export function applyLayoutConfiguration(settings, configuration) {
  const next = captureLayout(configuration);
  // Keep the output attached to this machine; the package still records its original selection.
  if (next.output) next.output.displayId = settings.output.displayId;
  return { ...next, tournaments: copy(settings.tournaments || defaults.tournaments), layoutLibrary: settings.layoutLibrary };
}
export function validateLayoutLibrary(input, validateConfiguration, { trusted } = {}) {
  if (!object(input) || ![1,2].includes(input.version) || !Array.isArray(input.items) || input.items.length > 30) throw new Error('UI 方案列表格式无效或超过 30 套');
  safeTree(input, 0, trusted);
  const ids = new Set();
  const items = input.items.map(item => {
    if (!object(item) || !/^layout-[A-Za-z0-9_-]{1,80}$/.test(item.id || '') || ids.has(item.id) || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 60 || /[\x00-\x1f]/.test(item.name)) throw new Error('布局名称或标识无效');
    if (input.version === 2 && trusted?.has(item) && Object.isFrozen(item)) { ids.add(item.id); return item; }
    if (!object(item.configuration) || Object.keys(item.configuration).some(key => ['layoutLibrary','__proto__','prototype','constructor'].includes(key))) throw new Error('UI 方案自定义设置格式无效');
    if (!item.configuration.canvas) throw new Error('布局缺少画布配置');
    if (input.version === 1) {
      if (Object.keys(item.configuration).some(key => !layoutConfigurationKeys.includes(key))) throw new Error('旧布局配置字段无效');
      if (item.configuration.teams && (!object(item.configuration.teams) || Object.keys(item.configuration.teams).some(side => !['A','B'].includes(side)) || Object.values(item.configuration.teams).some(team => !object(team) || Object.keys(team).some(key => !['logo','color'].includes(key))))) throw new Error('旧布局不能修改当前比赛的队名、比分或阵容');
      if (item.configuration.output && (!object(item.configuration.output) || Object.keys(item.configuration.output).some(key => !['width','height','safeArea'].includes(key)))) throw new Error('旧布局不能覆盖本机显示器');
      if (item.configuration.broadcast && (!object(item.configuration.broadcast) || Object.keys(item.configuration.broadcast).some(key => ['scene','title','subtitle'].includes(key)))) throw new Error('旧布局不能切换当前导播场景');
    } else {if(Number(item.configuration.schemaVersion)>2)throw new Error('UI 方案来自较新版本，请更新客户端');requireComplete(item.configuration, configurationTemplate(item.configuration));}
    ids.add(item.id);
    const configuration = copy(item.configuration); configuration.canvas = validateCanvas(configuration.canvas);
    validateConfiguration?.(configuration);
    return { id: item.id, name: item.name.trim(), configuration, createdAt: Number.isSafeInteger(item.createdAt) && item.createdAt >= 0 ? item.createdAt : 0, updatedAt: Number.isSafeInteger(item.updatedAt) && item.updatedAt >= 0 ? item.updatedAt : 0 };
  });
  if ((items.length && !ids.has(input.activeId)) || (!items.length && input.activeId !== null)) throw new Error('只能启用一套已保存的布局');
  return { version: input.version, activeId: input.activeId, items };
}
export function currentLayoutLibrary(settings) {
  if (settings.layoutLibrary?.items?.length) return migrateLayoutLibrary(settings);
  return { version: 2, activeId: 'layout-default', items: [{ id: 'layout-default', name: '默认 UI', createdAt: 0, updatedAt: 0, configuration: captureLayout(settings) }] };
}
export function captureActiveLayout(settings) {
  if (!settings.layoutLibrary?.items?.length) return settings;
  const library = migrateLayoutLibrary(settings);
  const configuration = captureLayout(settings);
  return { ...settings, layoutLibrary: { ...library, items: library.items.map(item => item.id === library.activeId && JSON.stringify(item.configuration) !== JSON.stringify(configuration) ? { ...item, configuration, updatedAt: Date.now() } : item) } };
}
