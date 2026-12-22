import { defaults, merge, validateSettings } from './model.mjs';
import { isSteamId, validateLibrary } from './library.mjs';
import { cameraUrl } from './camera.mjs';
import { canvasDefaults, validateCanvas, getCanvasNodeMap } from './canvas-layout.mjs';
import { canvasElementTypes, createCanvasElement, validateCanvasElement, validateCanvasTypography } from './canvas-elements.mjs';
import { emptyLayoutLibrary, validateLayoutLibrary, migrateLayoutLibrary } from './layout-library.mjs';
import { studioDefaults, studioFieldTypes, validateStudio, validateStudioField, validateStudioValue, createStudioField } from './studio-fields.mjs';
import { canvasLogicDefaults, validateCanvasLogic, validateCanvasLogicReferences } from './canvas-logic.mjs';
import { mediaDefaults, validateMediaSettings, validateMediaRule } from './media-control.mjs';

export const SETTINGS_SCHEMA_VERSION = 2;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const copy = (value) => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function complete(value, fallback) {
  if (!object(fallback)) return value === undefined ? copy(fallback) : copy(value);
  const result = object(value) ? merge({}, value) : {};
  for (const [key, entry] of Object.entries(fallback)) result[key] = complete(object(value) ? value[key] : undefined, entry);
  return result;
}
function setPath(root, path, value) {
  let parent = root;
  for (const key of path.slice(0, -1)) parent = parent[key];
  parent[path.at(-1)] = value;
}
function valid(test, value) { try { test(value); return true; } catch { return false; } }

// Pure migration: callers back up the exact original bytes before persisting the result.
export function migrateSettings(input) {
  const source = object(input) ? copy(input) : {};
  const issues = [], preserved = [];
  const report = (path, reason) => issues.push({ path, reason });
  const preserve = (path, value, reason) => { preserved.push({ path, value: copy(value), reason }); report(path, reason); };
  const version = Number(source.schemaVersion || 0);
  const unknownCanvas = canvas => Number(canvas?.version || 1) > 1 || (Array.isArray(canvas?.elements) && canvas.elements.some((entry) => entry && typeof entry.type === 'string' && !canvasElementTypes.includes(entry.type)));
  const futureCanvas = unknownCanvas(source.canvas) || (Array.isArray(source.layoutLibrary?.items) && source.layoutLibrary.items.some(item => unknownCanvas(item?.configuration?.canvas)));
  const futureStudio = Number(source.studio?.version || 1) > 1 || (Array.isArray(source.layoutLibrary?.items) && source.layoutLibrary.items.some(item => Number(item?.configuration?.studio?.version || 1) > 1));
  const savedItems=Array.isArray(source.layoutLibrary?.items)?source.layoutLibrary.items:[];
  const futureLogic = Number(source.logic?.version||1)>1 || savedItems.some(item=>Number(item?.configuration?.logic?.version||1)>1||Number(item?.configuration?.schemaVersion||1)>SETTINGS_SCHEMA_VERSION);
  const futureMedia=Number(source.media?.version||1)>1||savedItems.some(item=>Number(item?.configuration?.media?.version||1)>1);
  const readOnly = version > SETTINGS_SCHEMA_VERSION || futureCanvas || futureStudio || futureLogic || futureMedia || Number(source.layoutLibrary?.version || 1) > 2 || Number(source.tournaments?.version || 1) > 1;
  if (readOnly) report('schemaVersion', '配置来自较新版本，当前程序以只读方式打开，原文件不会被覆盖。');
  if (!object(input)) report('', '配置根节点无效；使用安全默认结构，原始文件须先备份。');
  if (!source.sponsors && source.broadcast?.sponsorLogo) {
    source.sponsors = { enabled: true, interval: 10, items: [{ id: 'legacy-sponsor', name: '合作伙伴', image: source.broadcast.sponsorLogo }] };
    report('sponsors', '已迁移旧版赞助商图片。');
  }
  if (!source.broadcast && source.radar?.size === 370) {
    source.radar = { ...source.radar, size: 452 }; report('radar.size', '已迁移旧版雷达默认尺寸。');
  }
  const settings = complete(source, defaults);
  settings.schemaVersion = readOnly && Number.isInteger(version) && version > SETTINGS_SCHEMA_VERSION ? version : SETTINGS_SCHEMA_VERSION;
  const checkTop = (key, value) => validateSettings({ [key]: value });
  const leafTest = (top, path, value) => {
    if (top === 'teams' && path.at(-1) === 'side') { if (!['CT', 'T'].includes(value)) throw new Error('阵营无效'); return; }
    if (top === 'output' && ['width', 'height'].includes(path.at(-1))) { if (!(path.at(-1) === 'width' ? [1920, 2560, 3840] : [1080, 1440, 2160]).includes(value)) throw new Error('分辨率无效'); return; }
    const candidate = copy(defaults[top]); setPath(candidate, path, value); checkTop(top, candidate);
  };
  function repairLeaf(value, fallback, test, path) {
    if (valid(test, value)) return value;
    if (typeof fallback === 'number' && typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) && valid(test, Number(value))) { report(path, '旧版数字文字已转换为数字。'); return Number(value); }
    if (typeof fallback === 'boolean' && [0, 1].includes(value) && valid(test, !!value)) { report(path, '旧版开关已转换为布尔值。'); return !!value; }
    report(path, '仅修复此无效字段，其余配置保留。'); return copy(fallback);
  }
  function repairObject(top, value, fallback, path = []) {
    if (!object(fallback)) return repairLeaf(value, fallback, (entry) => leafTest(top, path, entry), [top, ...path].join('.'));
    const result = object(value) ? merge({}, value) : {};
    if (!object(value)) report([top, ...path].join('.'), '对象格式无效，已补齐本分区默认字段。');
    for (const [key, entry] of Object.entries(fallback)) result[key] = repairObject(top, object(value) ? value[key] : undefined, entry, [...path, key]);
    return result;
  }
  for (const key of Object.keys(defaults)) {
    if (['library', 'canvas', 'layoutLibrary', 'studio', 'logic', 'media', 'sponsors', 'veto', 'schemaVersion'].includes(key)) continue;
    if (valid((value) => checkTop(key, value), settings[key])) continue;
    const original = object(source[key]) ? source[key] : settings[key];
    settings[key] = object(defaults[key]) ? repairObject(key, settings[key], defaults[key]) : repairLeaf(settings[key], defaults[key], (value) => checkTop(key, value), key);
    if (key === 'teams' && settings.teams.A.side === settings.teams.B.side) {
      const change = !['CT', 'T'].includes(original?.A?.side) && ['CT', 'T'].includes(original?.B?.side) ? 'A' : 'B';
      const other = change === 'A' ? 'B' : 'A'; settings.teams[change].side = settings.teams[other].side === 'CT' ? 'T' : 'CT'; report(`teams.${change}.side`, '修复重复阵营，保留队名、素材与阵容。');
    }
    if (key === 'output') {
      if (![1920, 2560, 3840].includes(original?.width) && [1080, 1440, 2160].includes(original?.height)) settings.output.width = original.height * 16 / 9;
      const width = settings.output.width;
      if (settings.output.height !== width * 9 / 16) { settings.output.height = width * 9 / 16; report('output.height', '按已选宽度修复对应高度。'); }
    }
    // An unsupported extra field may conflict with a validator that iterates object values.
    if (!valid((value) => checkTop(key, value), settings[key]) && object(settings[key])) {
      for (const field of Object.keys(settings[key]).filter((field) => !Object.hasOwn(defaults[key], field))) {
        preserve(`${key}.${field}`, settings[key][field], '未知扩展字段已完整保留于兼容资料，避免影响旧版渲染。'); delete settings[key][field];
      }
    }
  }
  function repairRecord(raw, fallback, test, path, optional = {}) {
    const result = complete(raw, fallback);
    if (valid(test, result)) return result;
    const safe = { ...fallback };
    for (const [key, value] of Object.entries(result)) {
      if (forbidden.has(key)) continue;
      if (!Object.hasOwn(fallback, key) && !Object.hasOwn(optional, key)) { safe[key] = copy(value); continue; }
      const reset = Object.hasOwn(fallback, key) ? fallback[key] : optional[key];
      safe[key] = repairLeaf(value, reset, (entry) => test({ ...fallback, [key]: entry }), `${path}.${key}`);
    }
    return safe;
  }
  // Library rows are independent. One invalid portrait or camera never removes the whole library.
  const rawLibrary = object(settings.library) ? settings.library : {};
  const players = [], playerIds = new Set();
  const playerRows = Array.isArray(rawLibrary.players) ? rawLibrary.players : object(rawLibrary.players) ? Object.entries(rawLibrary.players).map(([id, value]) => object(value) ? { ...value, steamId: value.steamId || id } : value) : [];
  for (const [index, entry] of playerRows.entries()) {
    if (!object(entry) || !isSteamId(entry.steamId || entry.steamid) || players.length >= 1000) { preserve(`library.players[${index}]`, entry, '无法识别的选手行已保留于兼容资料。'); continue; }
    const steamId = entry.steamId || entry.steamid;
    const previous = players.find((player) => player.steamId === steamId);
    const fallback = { steamId, name: steamId, realName: '', country: '', avatar: '' };
    const repaired = repairRecord(previous ? merge(previous, entry) : { ...entry, steamId }, fallback, (value) => validateLibrary({ players: [value], teams: [] }), `library.players[${index}]`, { portrait: '', cameraUrl: '', cameraEnabled: true, lastSeenName: '', isCoach: false, avatarJsonUrl: '', avatarJsonPath: 'avatar' });
    if (repaired.cameraUrl !== undefined) repaired.cameraUrl = cameraUrl(repaired.cameraUrl);
    if (previous) { Object.assign(previous, repaired); report(`library.players[${index}]`, '重复 SteamID 档案已合并，保留素材与未知扩展字段。'); }
    else { players.push(repaired); playerIds.add(steamId); }
  }
  const teams = [], teamIds = new Set();
  const teamRows = Array.isArray(rawLibrary.teams) ? rawLibrary.teams : object(rawLibrary.teams) ? Object.entries(rawLibrary.teams).map(([id, value]) => object(value) ? { ...value, id: value.id || id } : value) : [];
  for (const [index, entry] of teamRows.entries()) {
    if (!object(entry) || !/^team-[\w-]+$/.test(entry.id || '') || teamIds.has(entry.id) || teams.length >= 200) { preserve(`library.teams[${index}]`, entry, '无法识别的战队行已保留于兼容资料。'); continue; }
    const fallback = { id: entry.id, name: entry.id, short: 'TEAM', color: '#9bdcf1', logo: '', roster: [] };
    const roster = Array.isArray(entry.roster) ? [...new Set(entry.roster)].filter((id) => playerIds.has(id)).slice(0, 10) : [];
    if (!same(roster, entry.roster)) report(`library.teams[${index}].roster`, '保留可识别的 SteamID 阵容引用。');
    const repaired = repairRecord({ ...entry, roster }, fallback, (value) => validateLibrary({ players, teams: [value] }), `library.teams[${index}]`);
    teams.push(repaired); teamIds.add(entry.id);
  }
  settings.library = { ...rawLibrary, players, teams };
  const rawSponsors = object(settings.sponsors) ? settings.sponsors : {};
  settings.sponsors = repairObject('sponsors', { ...rawSponsors, items: [] }, { ...defaults.sponsors, items: [] });
  const sponsorIds = new Set();
  settings.sponsors.items = (Array.isArray(rawSponsors.items) ? rawSponsors.items : []).flatMap((entry, index) => {
    if (!object(entry) || index >= 24) { preserve(`sponsors.items[${index}]`, entry, '无效赞助素材行已保留于兼容资料。'); return []; }
    let id = entry.id;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id || '') || sponsorIds.has(id)) id = `legacy-sponsor-${index + 1}`;
    while (sponsorIds.has(id)) id += '-m';
    sponsorIds.add(id);
    return [repairRecord({ ...entry, id }, { id, name: '', image: '' }, (value) => checkTop('sponsors', { ...defaults.sponsors, items: [value] }), `sponsors.items[${index}]`)];
  });
  settings.veto = (Array.isArray(settings.veto) ? settings.veto : defaults.veto).flatMap((entry, index) => {
    if (!object(entry) || index >= 7) { preserve(`veto[${index}]`, entry, '无效地图行已保留于兼容资料。'); return []; }
    return [repairRecord(entry, { map: 'Mirage', picker: '', score: '', state: 'next' }, (value) => checkTop('veto', [value]), `veto[${index}]`, { pickerKey: 'decider', resultKnown: false })];
  });
  const rawCanvas = object(settings.canvas) ? settings.canvas : {};
  if (valid(validateCanvas, rawCanvas)) settings.canvas = validateCanvas(rawCanvas);
  else {
    const canvas = copy(canvasDefaults);
    const ids = new Set();
    for (const [index, entry] of (Array.isArray(rawCanvas.elements) ? rawCanvas.elements : []).entries()) {
      try {
        let element;
        try { element = validateCanvasElement(entry); }
        catch {
          if (!object(entry) || !/^custom_[A-Za-z0-9_-]{1,72}$/.test(entry.id) || !canvasElementTypes.includes(entry.type)) throw new Error('无法识别元素身份');
          element = createCanvasElement(entry.type, { id: entry.id });
          for (const key of Object.keys(entry).sort((a) => a === 'fontAsset' ? -1 : 1)) {
            try { element = validateCanvasElement({ ...element, [key]: entry[key] }); }
            catch { preserve(`canvas.elements[${index}].${key}`, entry[key], '仅修复此自定义元素的无效字段，其他内容保留。'); }
          }
        }
        if (ids.has(element.id)) throw new Error('重复自定义元素'); canvas.elements.push(element); ids.add(element.id);
      }
      catch { preserve(`canvas.elements[${index}]`, entry, '无法识别的自定义元素已保留于兼容资料。'); }
    }
    const map = getCanvasNodeMap(canvas);
    for (const [id, entry] of Object.entries(object(rawCanvas.nodes) ? rawCanvas.nodes : {})) {
      if (!Object.hasOwn(map, id) || !object(entry)) { preserve(`canvas.nodes.${id}`, entry, '未知画布节点已保留于兼容资料。'); continue; }
      const node = {};
      for (const [key, value] of Object.entries(entry)) {
        try {
          if (key === 'typography' && object(value)) {
            if (valid(validateCanvasTypography, value)) node.typography = validateCanvasTypography(value);
            else {
              const typography = {};
              for (const name of Object.keys(value).sort((a) => a === 'fontAsset' ? -1 : 1)) {
                try { Object.assign(typography, validateCanvasTypography({ ...typography, [name]: value[name] })); }
                catch { preserve(`canvas.nodes.${id}.typography.${name}`, value[name], '仅移除无效文字样式，保留其他样式。'); }
              }
              if (Object.keys(typography).length) node.typography = typography;
            }
          } else Object.assign(node, validateCanvas({ ...canvas, nodes: { [id]: { [key]: value } } }).nodes[id] || {});
        } catch { preserve(`canvas.nodes.${id}.${key}`, value, '仅移除此无效覆盖，保留其他画布设置。'); }
      }
      if (Object.keys(node).length) canvas.nodes[id] = node;
    }
    const groups = new Set();
    for (const [index, entry] of (Array.isArray(rawCanvas.groups) ? rawCanvas.groups : []).entries()) {
      const candidate = object(entry) ? { id: entry.id, name: entry.name, nodes: Array.isArray(entry.nodes) ? entry.nodes.filter((id) => Object.hasOwn(map, id)) : [] } : entry;
      try { const group = validateCanvas({ ...canvas, groups: [candidate] }).groups[0]; if (groups.has(group.id)) throw new Error('重复分组'); canvas.groups.push(group); groups.add(group.id); }
      catch { preserve(`canvas.groups[${index}]`, entry, '无效分组已保留于兼容资料。'); }
    }
    for (const key of Object.keys(rawCanvas).filter((key) => !['version', 'nodes', 'elements', 'groups'].includes(key))) preserve(`canvas.${key}`, rawCanvas[key], '未知画布扩展字段已保留于兼容资料。');
    settings.canvas = validateCanvas(canvas);
  }
  function repairStudioConfig(raw, prefix = 'studio') {
    if (raw === undefined) return copy(studioDefaults);
    try { return validateStudio(raw); } catch { /* Preserve usable controls while repairing only invalid definitions and values. */ }
    if (!object(raw)) { preserve(prefix, raw, 'Studio 配置结构无效，已补齐空结构，其他资料保留。'); return copy(studioDefaults); }
    if (raw.version !== 1) preserve(`${prefix}.version`, raw.version, 'Studio 版本暂不可识别，原始版本资料保留。');
    const fields = [], ids = new Set();
    const known = new Set(['id','label','type','section','group','position','order','defaultValue','options','min','max','step','settingPath']);
    for (const [index, entry] of (Array.isArray(raw.fields) ? raw.fields : []).entries()) {
      const location = `${prefix}.fields[${index}]`;
      if (!object(entry) || !/^field_[A-Za-z0-9_-]{1,80}$/.test(entry.id || '') || !studioFieldTypes.includes(entry.type) || ids.has(entry.id) || fields.length >= 128) { preserve(location, entry, '无法识别、重复或超过上限的控件已保留于兼容资料。'); continue; }
      let field;
      try { field = validateStudioField(entry); }
      catch {
        field = createStudioField(entry.type, { id: entry.id, label: `导入控件 ${index + 1}` });
        if (entry.type === 'select') {
          const options = [], seen = new Set();
          for (const [at, option] of (Array.isArray(entry.options) ? entry.options : []).entries()) {
            try {
              const candidate = validateStudioField({ ...field, options: [option], defaultValue: option?.value }).options[0];
              const identity = `${typeof candidate.value}:${JSON.stringify(candidate.value)}`;
              if (seen.has(identity) || options.length >= 128) throw new Error('重复或超量选项');
              options.push(candidate); seen.add(identity);
            } catch { preserve(`${location}.options[${at}]`, option, '仅移除此无效下拉选项。'); }
          }
          if (options.length) field = { ...field, options, defaultValue: options[0].value };
          else preserve(`${location}.options`, entry.options, '下拉选项无效，已使用可编辑的默认选项。');
        }
        if (entry.type === 'number') {
          for (const key of ['min','max','step']) {
            if (entry[key] === undefined) continue;
            if (typeof entry[key] !== 'number' || !Number.isFinite(entry[key]) || (key === 'step' && entry[key] <= 0)) preserve(`${location}.${key}`, entry[key], '仅移除此无效数字范围或步长。');
            else field[key] = entry[key];
          }
          if (field.min !== undefined && field.max !== undefined && field.min > field.max) { preserve(`${location}.max`, field.max, '最大值小于最小值，已保留最小值并移除最大值。'); delete field.max; }
          field.defaultValue = Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, 0));
        }
        try { field.defaultValue = validateStudioValue(field, entry.defaultValue); }
        catch { preserve(`${location}.defaultValue`, entry.defaultValue, '仅修复此控件无效的默认取值。'); }
        for (const key of ['label','section','group','position','order','settingPath']) {
          if (!Object.hasOwn(entry,key)) continue;
          try { field = validateStudioField({ ...field, [key]: entry[key] }); }
          catch { preserve(`${location}.${key}`, entry[key], '仅修复此控件无效的显示或绑定设置。'); }
        }
        for (const key of Object.keys(entry)) if (!known.has(key) || (key === 'options' && entry.type !== 'select') || (['min','max','step'].includes(key) && entry.type !== 'number')) preserve(`${location}.${key}`, entry[key], '不支持的控件扩展字段已保留于兼容资料。');
        field = validateStudioField(field);
      }
      fields.push(field); ids.add(field.id);
    }
    if (!Array.isArray(raw.fields)) preserve(`${prefix}.fields`, raw.fields, '控件列表无效，已补齐空列表。');
    const values = {};
    if (object(raw.values)) for (const [id,value] of Object.entries(raw.values)) {
      const field = fields.find(field => field.id === id);
      try { if (!field || forbidden.has(id)) throw new Error('未知控件'); values[id] = validateStudioValue(field,value); }
      catch { preserve(`${prefix}.values.${id}`, value, '仅移除此无效取值，控件使用保留的默认值。'); }
    }
    else if (raw.values !== undefined) preserve(`${prefix}.values`, raw.values, '控件取值结构无效，已使用各控件默认值。');
    for (const key of Object.keys(raw)) if (!['version','fields','values'].includes(key)) preserve(`${prefix}.${key}`,raw[key],'未知 Studio 扩展字段已保留于兼容资料。');
    return validateStudio({ version: 1, fields, values });
  }
  settings.studio = repairStudioConfig(settings.studio);
  function repairMedia(raw,prefix='media'){
    try{return validateMediaSettings(raw);}catch{}
    const next=copy(mediaDefaults);if(!object(raw)){if(raw!==undefined)preserve(prefix,raw,'无效音频配置已保留，使用安全默认值。');return next;}
    for(const key of ['enabled','volume','fadeInMs','fadeOutMs'])if(raw[key]!==undefined){try{Object.assign(next,validateMediaSettings({...next,[key]:raw[key]}));}catch{preserve(`${prefix}.${key}`,raw[key],'仅修复此无效音频字段。');}}
    for(const key of ['pause','roundWin'])if(object(raw[key]))for(const [name,value]of Object.entries(raw[key])){try{Object.assign(next,validateMediaSettings({...next,[key]:{...next[key],[name]:value}}));}catch{preserve(`${prefix}.${key}.${name}`,value,'仅修复此无效音轨字段。');}}
    for(const [index,entry]of (Array.isArray(raw.rules)?raw.rules:[]).entries()){const length=next.rules.length;try{const rule=validateMediaRule(entry);next.rules.push(rule);validateMediaSettings(next);}catch{next.rules.length=length;preserve(`${prefix}.rules[${index}]`,entry,'无效媒体规则已保留，其他音轨不变。');}}return next;
  }
  settings.media=repairMedia(settings.media);
  try{settings.logic=validateCanvasLogic(settings.logic);}catch{preserve('logic',settings.logic,'无法识别的联动条件已保留，其他设置继续使用。');settings.logic=copy(canvasLogicDefaults);}
  try{validateCanvasLogicReferences(settings);}catch{preserve('logic.references',{logic:settings.logic,nodes:settings.canvas.nodes},'循环联动已保留，恢复默认显示规则以继续使用。');settings.logic=copy(canvasLogicDefaults);for(const node of Object.values(settings.canvas.nodes))delete node.logic;}
  try {
    settings.layoutLibrary = migrateLayoutLibrary(settings);
    for (const [index,item] of settings.layoutLibrary.items.entries()) if (object(item.configuration)) {item.configuration.studio = repairStudioConfig(item.configuration.studio, `layoutLibrary.items[${index}].configuration.studio`);item.configuration.media=repairMedia(item.configuration.media,`layoutLibrary.items[${index}].configuration.media`);try{item.configuration.logic=validateCanvasLogic(item.configuration.logic);validateCanvasLogicReferences(item.configuration);}catch{preserve(`layoutLibrary.items[${index}].logic`,item.configuration.logic,'无效联动已保留，方案内其他数据不变。');item.configuration.logic=copy(canvasLogicDefaults);for(const node of Object.values(item.configuration.canvas.nodes))delete node.logic;}}
    settings.layoutLibrary = validateLayoutLibrary(settings.layoutLibrary, validateSettings);
  }
  catch { preserve('layoutLibrary', settings.layoutLibrary, '布局列表格式暂不可识别，已保留原始资料；当前画布继续保留。'); settings.layoutLibrary = copy(emptyLayoutLibrary); }
  if (preserved.length) {
    let field = '_fluentMigrationPreserved'; while (Object.hasOwn(settings, field)) field += '_';
    settings[field] = preserved;
  }
  // This is an assertion on the repaired document, not a fallback to whole-project defaults.
  validateSettings(settings);
  return { settings, changed: !same(input, settings), readOnly, issues };
}
