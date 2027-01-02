/** @typedef {'text'|'textarea'|'number'|'toggle'|'select'|'color'|'image'} StudioFieldType */
/** @typedef {'overview'|'match'|'radar'|'output'|'setup'|'customize'} StudioSection */
/** @typedef {string|number|boolean} StudioValue */
/** @typedef {{label:string,value:StudioValue}} StudioOption */
/** @typedef {{id:string,label:string,type:StudioFieldType,section:StudioSection,group:string,position:number,order:number,defaultValue:StudioValue,options?:StudioOption[],min?:number,max?:number,step?:number,settingPath?:string}} StudioField */
/** @typedef {{version:1,fields:StudioField[],values:Record<string,StudioValue>}} StudioConfig */
/** @typedef {{path:string,label:string,type:StudioFieldType,value:StudioValue,section:StudioSection,readOnly:false,options?:StudioOption[],min?:number,max?:number,step?:number}} SettingCatalogEntry */

export const studioFieldTypes = Object.freeze(['text', 'textarea', 'number', 'toggle', 'select', 'color', 'image']);
export const studioSections = Object.freeze(['overview', 'match', 'radar', 'output', 'setup', 'customize']);
/** @type {StudioConfig} */
export const studioDefaults = Object.freeze({ version: 1, fields: [], values: {} });
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const fieldKeys = new Set(['id', 'label', 'type', 'section', 'group', 'position', 'order', 'defaultValue', 'options', 'min', 'max', 'step', 'settingPath']);
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = message => { throw new Error(`Studio 字段无效：${message}`); };
function own(object, key) {
  if ((!plain(object) && !Array.isArray(object)) || forbidden.has(String(key))) fail('禁止读取原型或非配置对象');
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('字段不存在或不允许访问');
  return descriptor.value;
}
function record(value, allowed) {
  if (!plain(value)) fail('需要普通对象');
  for (const key of Object.keys(value)) {
    if (forbidden.has(key) || (allowed && !allowed.has(key))) fail(`未知字段 ${key}`);
    own(value, key);
  }
}
function text(value, maximum, label, empty = true, multiline = false) {
  if (typeof value !== 'string' || value.length > maximum || (!empty && !value.trim()) || (multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value)) fail(label);
  return value;
}
function asset(value) {
  text(value, 2000, '图片路径');
  if (!value) return value;
  if (!/^\/(assets|uploads)\//.test(value) || /[?#\\]/.test(value)) fail('图片必须使用本地素材或已上传素材');
  try {
    if (!value.split('/').slice(1).every(part => { const decoded = decodeURIComponent(part); return decoded && !['.', '..'].includes(decoded) && !/[\\/\u0000-\u001f\u007f]/.test(decoded) && !/%[a-f0-9]{2}/i.test(decoded); })) fail('图片路径越界');
  } catch { fail('图片路径无效'); }
  return value;
}
export function validateStudioFieldId(value) {
  if (typeof value !== 'string' || !/^field_[A-Za-z0-9_-]{1,80}$/.test(value)) fail('标识需要以 field_ 开头，仅含字母、数字、下划线或横线');
  return value;
}
function scalar(value) { return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)); }
/** @param {StudioField|any} field @param {unknown} value @returns {StudioValue} */
export function validateStudioValue(field, value) {
  switch (field.type) {
    case 'text': return text(value, 1000, '单行文字');
    case 'textarea': return text(value, 20000, '多行文字', true, true);
    case 'toggle': if (typeof value !== 'boolean') fail('开关必须为布尔值'); return value;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || (field.min !== undefined && value < field.min) || (field.max !== undefined && value > field.max)) fail('数字不在允许范围');
      return value;
    case 'select': if (!field.options?.some(option => Object.is(option.value, value))) fail('选项不存在'); return value;
    case 'color': if (typeof value !== 'string' || !/^#[a-f0-9]{6}$/i.test(value)) fail('颜色需要六位十六进制'); return value;
    case 'image': return asset(value);
    default: fail('控件类型不支持');
  }
}
/** @param {unknown} input @returns {StudioField} */
export function validateStudioField(input) {
  record(input, fieldKeys);
  const id = validateStudioFieldId(own(input, 'id')), type = own(input, 'type'), section = own(input, 'section');
  if (!studioFieldTypes.includes(type) || !studioSections.includes(section)) fail('类型或显示页面不支持');
  const field = { id, label: text(own(input, 'label'), 80, '显示名称', false).trim(), type, section, group: text(own(input, 'group'), 80, '分组').trim(), position: own(input, 'position'), order: own(input, 'order'), defaultValue: own(input, 'defaultValue') };
  if (!Number.isInteger(field.position) || field.position < 0 || field.position > 100 || !Number.isInteger(field.order) || field.order < 0 || field.order > 1000) fail('卡片位置需要 0–100，组内顺序需要 0–1000');
  if (type === 'select') {
    const options = own(input, 'options');
    if (!Array.isArray(options) || !options.length || options.length > 128) fail('下拉选项需要 1–128 项');
    const seen = new Set();
    field.options = Array.from(options, option => {
      record(option, new Set(['label', 'value']));
      const value = own(option, 'value');
      if (!scalar(value) || (typeof value === 'string' && (value.length > 1000 || /[\u0000-\u001f\u007f]/.test(value)))) fail('下拉选项取值无效');
      const identity = `${typeof value}:${JSON.stringify(value)}`;
      if (seen.has(identity)) fail('下拉选项取值重复');
      seen.add(identity); return { label: text(own(option, 'label'), 80, '选项名称', false).trim(), value };
    });
  } else if (Object.hasOwn(input, 'options')) fail('仅下拉控件可定义选项');
  for (const key of ['min', 'max', 'step']) {
    if (!Object.hasOwn(input, key)) continue;
    const value = own(input, key);
    if (type !== 'number' || typeof value !== 'number' || !Number.isFinite(value) || (key === 'step' && value <= 0)) fail('数字范围或步长无效');
    field[key] = value;
  }
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) fail('最小值不能大于最大值');
  field.defaultValue = validateStudioValue(field, field.defaultValue);
  if (Object.hasOwn(input, 'settingPath')) {
    field.settingPath = validateSettingPath(own(input, 'settingPath'));
    if (typeof field.defaultValue !== leafSchema(pathParts(field.settingPath))) fail('代理控件类型与原设置不符');
  }
  return field;
}
/** @param {unknown} input @returns {StudioConfig} */
export function validateStudio(input = studioDefaults) {
  record(input, new Set(['version', 'fields', 'values']));
  if (own(input, 'version') !== 1 || !Array.isArray(own(input, 'fields')) || input.fields.length > 128) fail('版本不支持或超过 128 个控件');
  const ids = new Set(), fields = Array.from(input.fields, entry => { const field = validateStudioField(entry); if (ids.has(field.id)) fail('控件标识重复'); ids.add(field.id); return field; });
  const rawValues = own(input, 'values'); record(rawValues);
  const values = {};
  for (const id of Object.keys(rawValues)) {
    validateStudioFieldId(id);
    const field = fields.find(field => field.id === id);
    if (!field) fail('取值引用未知控件');
    values[id] = validateStudioValue(field, own(rawValues, id));
  }
  return { version: 1, fields, values };
}
/** @param {StudioFieldType} type @param {Partial<StudioField>} overrides @returns {StudioField} */
export function createStudioField(type = 'text', overrides = {}) {
  if (!studioFieldTypes.includes(type)) fail('控件类型不支持');
  const defaultValue = type === 'toggle' ? false : type === 'number' ? 0 : type === 'color' ? '#ffffff' : type === 'select' ? 'option_1' : '';
  return validateStudioField({ id: 'field_' + (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`), label: '新控件', type, section: 'overview', group: '自定义', position: 0, order: 0, defaultValue, ...(type === 'select' ? { options: [{ label: '选项 1', value: defaultValue }] } : {}), ...overrides });
}
/** @param {any} settings @param {string} fieldId @returns {StudioValue} */
export function getStudioValue(settings, fieldId) {
  validateStudioFieldId(fieldId);
  const studio = own(settings, 'studio'); record(studio);
  if (own(studio, 'version') !== 1) fail('Studio 版本不支持');
  const fields = own(studio, 'fields');
  if (!Array.isArray(fields) || fields.length > 128) fail('控件列表无效');
  const raw = fields.find(field => plain(field) && Object.getOwnPropertyDescriptor(field, 'id')?.value === fieldId);
  if (!raw) fail('控件不存在');
  const field = validateStudioField(raw), values = own(studio, 'values'); record(values);
  return validateStudioValue(field, field.settingPath ? getSettingValue(settings, field.settingPath) : Object.hasOwn(values, fieldId) ? own(values, fieldId) : field.defaultValue);
}

// Known settings structure. Identity/device metadata and unknown future extensions are not editable binding sources.
const string = 'string', number = 'number', boolean = 'boolean';
const image = string;
const player = { name: string, realName: string, country: string, avatar: image, portrait: image, cameraUrl: string, cameraEnabled: boolean };
const team = { name: string, short: string, logo: image, color: string, roster: [string] };
const teamSetting = { ...team, side: string, series: number };
const schema = {
  event: string, stage: string, matchRules: { bestOf: number, autoSides: boolean, regulationHalf: number, overtimeHalf: number }, mapScoreSync: boolean,
  focus: { showAvatar: boolean, showAvatarBackground: boolean, showPortrait: boolean, hideDefaultAvatar: boolean, hideRosterDefaultAvatars: boolean, defaultAvatarCT: image, defaultAvatarT: image },
  sponsors: { enabled: boolean, interval: number, items: [{ name: string, image }] },
  teams: { A: teamSetting, B: teamSetting }, visible: { scoreboard: boolean, rosters: boolean, radar: boolean, focus: boolean, series: boolean, announcement: boolean, killfeed: boolean },
  radar: { fps: number, effects: boolean, quality: string, size: number, opacity: number }, output: { width: number, height: number, safeArea: number },
  announcement: { visible: boolean, title: string, subtitle: string }, veto: [{ map: string, picker: string, pickerKey: string, score: string, state: string, resultKnown: boolean }],
  players: { '*': { name: string, avatar: image } }, library: { players: [player], teams: [team] },
  broadcast: { showGG:boolean, overtimePersistent:boolean, pauseBrowserAudio:boolean, pauseSystemAudio:boolean, overtimeIntroSeconds:number, motion: string, ctColor: string, tColor: string, scene: string, title: string, subtitle: string, coaches: { A: { name: string, avatar: image, steamId: string }, B: { name: string, avatar: image, steamId: string } }, sponsorLogo: image, brandText: string, location: string },
  media:{enabled:boolean,volume:number,fadeInMs:number,fadeOutMs:number,pause:{enabled:boolean,splitKinds:boolean,splitSides:boolean,resume:boolean,fadeInMs:number,fadeOutMs:number},roundWin:{enabled:boolean,splitMatchWin:boolean}},
};
function pathParts(value) {
  if (typeof value !== 'string' || !value || value.length > 500) fail('设置路径无效');
  const parts = []; let at = 0;
  function append(part) { if (!part || forbidden.has(part) || parts.length >= 12 || /[\u0000-\u001f\u007f]/.test(part)) fail('设置路径禁止访问原型'); parts.push(part); }
  const first = /^[A-Za-z_][A-Za-z0-9_]*/.exec(value); if (!first) fail('设置路径无效'); append(first[0]); at = first[0].length;
  while (at < value.length) {
    if (value[at] === '.') { const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(value.slice(++at)); if (!match) fail('设置路径无效'); append(match[0]); at += match[0].length; continue; }
    if (value[at++] !== '[') fail('只允许属性路径，不允许表达式');
    let part;
    if (value[at] === '"') {
      const start = at++; let escaped = false, closed = false;
      while (at < value.length) { const char = value[at++]; if (!escaped && char === '"') { closed = true; break; } if (!escaped && char === '\\') escaped = true; else escaped = false; }
      if (!closed) fail('设置路径引号未闭合');
      try { part = JSON.parse(value.slice(start, at)); } catch { fail('设置路径无效'); }
    } else { const match = /^(0|[1-9]\d{0,5})/.exec(value.slice(at)); if (!match) fail('数组索引无效'); part = match[0]; at += match[0].length; }
    if (value[at++] !== ']') fail('设置路径括号未闭合'); append(part);
  }
  return parts;
}
function leafSchema(parts) {
  let current = schema;
  for (const key of parts) {
    if (Array.isArray(current)) { if (!/^(0|[1-9]\d{0,5})$/.test(key)) fail('数组索引无效'); current = current[0]; }
    else if (plain(current)) { if (Object.hasOwn(current, key)) current = current[key]; else if (Object.hasOwn(current, '*') && /^7656119\d{10}$/.test(key)) current = current['*']; else fail('未知或只读设置字段'); }
    else fail('设置路径越过标量字段');
  }
  if (typeof current !== 'string') fail('设置来源必须为已有标量字段');
  return current;
}
function canonicalPath(parts) { return parts.map((key, index) => index === 0 ? key : /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? '.' + key : /^(0|[1-9]\d{0,5})$/.test(key) ? `[${key}]` : `[${JSON.stringify(key)}]`).join(''); }
export function validateSettingPath(value) { const parts = pathParts(value); leafSchema(parts); return canonicalPath(parts); }
export function isSettingPath(value) { try { validateSettingPath(value); return true; } catch { return false; } }
function getLeaf(settings, parts) { let value = settings; for (const key of parts) value = own(value, key); return value; }
/** @param {any} settings @param {string} value @returns {StudioValue} */
export function getSettingValue(settings, value) {
  const parts = pathParts(value), expected = leafSchema(parts), result = getLeaf(settings, parts);
  if (typeof result !== expected || (expected === 'number' && !Number.isFinite(result))) fail('设置字段类型无效');
  return result;
}
const labels = { event: '赛事名称', stage: '赛事阶段', mapScoreSync: '地图比分自动同步', 'matchRules.bestOf': '赛制 BO', 'matchRules.autoSides': '自动换边', 'matchRules.regulationHalf': '常规半场回合数', 'matchRules.overtimeHalf': '加时半场回合数', 'radar.fps': '雷达帧率', 'radar.effects': '雷达特效', 'radar.quality': '雷达画质', 'radar.size': '雷达尺寸', 'radar.opacity': '雷达透明度', 'output.width': '输出宽度', 'output.height': '输出高度', 'output.safeArea': '输出安全边距', 'announcement.visible': '显示比赛播报', 'announcement.title': '比赛播报标题', 'announcement.subtitle': '比赛播报副标题', 'broadcast.scene': '当前场景', 'broadcast.title': '场景标题', 'broadcast.subtitle': '场景副标题', 'broadcast.brandText': '品牌文字', 'broadcast.location': '转播地点', 'broadcast.motion': '动画级别', 'broadcast.ctColor': 'CT 阵营颜色', 'broadcast.tColor': 'T 阵营颜色' };
const wordLabels = { teams:'战队', A:'A 队', B:'B 队', name:'名称', short:'简称', logo:'队标', color:'颜色', side:'阵营', series:'系列赛胜场', roster:'阵容', players:'选手', library:'资料库', realName:'真实姓名', country:'地区', avatar:'头像', portrait:'立绘', cameraUrl:'摄像头地址', cameraEnabled:'启用摄像头', sponsors:'赞助商', items:'项目', image:'图片', enabled:'启用', interval:'轮播间隔', focus:'焦点选手', showAvatar:'显示头像', showAvatarBackground:'显示头像背景', showPortrait:'显示立绘', visible:'显示模块', scoreboard:'顶部分数板', rosters:'选手栏', radar:'雷达', series:'地图序列', announcement:'比赛播报', killfeed:'击杀提示', veto:'地图 BP', map:'地图', picker:'选图说明', pickerKey:'选图方', score:'比分', state:'状态', resultKnown:'已确定赛果', broadcast:'转播包装', coaches:'教练', sponsorLogo:'品牌图片' };
const optionList = values => values.map(value => ({ label: typeof value === 'boolean' ? value ? '开启' : '关闭' : String(value), value }));
function metadata(parts, value) {
  const path = canonicalPath(parts), last = parts.at(-1), root = parts[0];
  const section = root === 'radar' ? 'radar' : root === 'output' ? 'output' : ['players','library'].includes(root) ? 'customize' : ['broadcast','focus','visible','sponsors','media'].includes(root) ? 'overview' : 'match';
  const entry = { path, label: labels[path] || parts.map(part => wordLabels[part] || (/^\d{1,6}$/.test(part) ? `第 ${Number(part)+1} 项` : part)).join(' / '), type: typeof value === 'boolean' ? 'toggle' : typeof value === 'number' ? 'number' : 'text', value, section, readOnly: false };
  const mediaLabels={'broadcast.showGG':'比赛结束显示 GG','media.enabled':'音频总开关','media.volume':'总音量','media.fadeInMs':'音乐淡入时长（毫秒）','media.fadeOutMs':'音乐淡出时长（毫秒）','media.pause.fadeInMs':'暂停音乐淡入时长（毫秒）','media.pause.fadeOutMs':'暂停音乐淡出时长（毫秒）','media.pause.enabled':'暂停音乐','media.pause.splitKinds':'技术暂停与战术暂停使用不同音乐','media.pause.splitSides':'暂停音乐按阵营区分','media.pause.resume':'暂停音乐继续上次进度','media.roundWin.enabled':'回合胜利音乐','media.roundWin.splitMatchWin':'区分普通胜利与比赛结束胜利'};
  if(mediaLabels[path])entry.label=mediaLabels[path];
  if (path === 'broadcast.technicalPauseDefaultUI') entry.label = '技术暂停使用默认UI';
  if (last === 'defaultAvatarCT') entry.label = 'CT 默认半身照';
  if (last === 'defaultAvatarT') entry.label = 'T 默认半身照';
  if (['logo','avatar','portrait','image','sponsorLogo','defaultAvatarCT','defaultAvatarT'].includes(last)) entry.type = 'image';
  else if (['color','ctColor','tColor'].includes(last)) entry.type = 'color';
  else if (['brandText','subtitle'].includes(last)) entry.type = 'textarea';
  const choices = path === 'matchRules.bestOf' ? [1,3,5] : path === 'radar.fps' ? [15,30,60] : path === 'radar.quality' ? ['balanced','low'] : path === 'broadcast.scene' ? ['game','veto','lineup','break'] : path === 'broadcast.motion' ? ['full','reduced','off'] : path === 'output.width' ? [1920,2560,3840] : path === 'output.height' ? [1080,1440,2160] : last === 'side' ? ['CT','T'] : root === 'veto' && last === 'state' ? ['complete','live','next'] : root === 'veto' && last === 'pickerKey' ? ['A','B','decider'] : null;
  if (choices) { entry.type = 'select'; entry.options = optionList(choices); }
  const range = path === 'radar.size' ? [240,460,1] : path === 'radar.opacity' ? [0,1,0.01] : path === 'output.safeArea' ? [0,80,1] : path === 'matchRules.regulationHalf' ? [1,30,1] : path === 'matchRules.overtimeHalf' ? [1,15,1] : path === 'sponsors.interval' ? [3,120,1] : root === 'teams' && last === 'series' ? [0,3,1] : null;
  if (range) [entry.min,entry.max,entry.step] = range;
  if(path==='media.volume'){entry.min=0;entry.max=1;entry.step=.01;}
  if(['media.fadeInMs','media.fadeOutMs','media.pause.fadeInMs','media.pause.fadeOutMs'].includes(path)){entry.min=0;entry.max=path.startsWith('media.pause.')?60000:15000;entry.step=1;}
  return entry;
}
/** @param {any} settings @returns {SettingCatalogEntry[]} */
// 沿配置结构找出可以绑定的字段，给编辑器提供同一份类型和当前值。
export function getSettingCatalog(settings) {
  const result = [];
  function visit(value, shape, parts) {
    if (result.length >= 20000 || parts.length > 12) return;
    if (typeof shape === 'string') { if (typeof value === shape && (shape !== 'number' || Number.isFinite(value))) result.push(metadata(parts,value)); return; }
    if (Array.isArray(shape)) { if (!Array.isArray(value)) return; for (let at=0;at<Math.min(value.length,1000);at++) { const descriptor=Object.getOwnPropertyDescriptor(value,String(at)); if (descriptor && Object.hasOwn(descriptor,'value')) visit(descriptor.value,shape[0],[...parts,String(at)]); } return; }
    if (!plain(value)) return;
    for (const key of Object.keys(value)) {
      if (forbidden.has(key)) continue;
      const field = Object.hasOwn(shape,key) ? shape[key] : Object.hasOwn(shape,'*') && /^7656119\d{10}$/.test(key) ? shape['*'] : undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value,key);
      if (field && descriptor && Object.hasOwn(descriptor,'value')) visit(descriptor.value,field,[...parts,key]);
    }
  }
  visit(settings,schema,[]); return result;
}
/** @template T @param {T} settings @param {string} valuePath @param {StudioValue} value @returns {T} */
export function setSettingValue(settings, valuePath, value) {
  const parts = pathParts(valuePath), expected = leafSchema(parts), previous = getLeaf(settings,parts);
  if (typeof previous !== expected || typeof value !== expected || (expected === 'number' && !Number.isFinite(value))) fail('设置取值类型不符');
  const entry = metadata(parts,previous);
  if (entry.type === 'image') asset(value);
  else if (entry.type === 'color') validateStudioValue({type:'color'},value);
  else if (entry.type === 'select') validateStudioValue(entry,value);
  else if (expected === 'string') text(value,20000,'设置文字',true,true);
  if (expected === 'number' && ((entry.min !== undefined && value < entry.min) || (entry.max !== undefined && value > entry.max) || (entry.step === 1 && !Number.isInteger(value)))) fail('设置数字超出允许范围');
  const next = shallowData(settings); let source=settings,parent=next;
  for(const key of parts.slice(0,-1)){source=own(source,key);const child=shallowData(source);parent[key]=child;parent=child;}
  parent[parts.at(-1)]=value;return next;
}
function shallowData(value) {
  if (!plain(value) && !Array.isArray(value)) fail('设置路径必须指向普通配置对象');
  const next = Array.isArray(value) ? new Array(value.length) : {};
  for (const key of Object.keys(value)) { if (forbidden.has(key)) fail('配置包含原型字段'); next[key] = own(value,key); }
  return next;
}
/** @template T @param {T} settings @param {Record<string,StudioValue>} valuesPatch @returns {T} */
// 将控件值写回已绑定的位置；没有绑定的值继续保存在 Studio 自己的配置里。
export function applyStudioValues(settings, valuesPatch) {
  record(valuesPatch);
  if (Object.keys(valuesPatch).length > 128) fail('取值数量超过控件上限');
  const studio = validateStudio(own(settings,'studio')); let next=shallowData(settings);next.studio=studio;
  for (const id of Object.keys(valuesPatch)) {
    validateStudioFieldId(id);
    const field=studio.fields.find(field=>field.id===id);if(!field)fail('取值引用未知控件');
    const value=validateStudioValue(field,own(valuesPatch,id));
    if(field.settingPath)next=setSettingValue(next,field.settingPath,value);
    // A proxy always resolves from its original setting; this entry only records the submitted typed value.
    studio.values[id]=value;
  }
  return next;
}
