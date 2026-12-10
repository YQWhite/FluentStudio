import { validateSettingPath, validateStudioFieldId, getSettingCatalog, getSettingValue, getStudioValue } from './studio-fields.mjs';
import { isCustomProgramScene, stockProgramScenes } from './program-scenes.mjs';

/** @typedef {'line'|'rectangle'|'ellipse'|'polygon'|'curve'} CanvasShapeType */
/** @typedef {'text'|'image'|'gsi'|'steam-image'|'setting'|CanvasShapeType} CanvasElementType */
/** @typedef {{stroke:string,strokeWidth:number,lineStyle:'solid'|'dashed'|'dotted',lineCap:'butt'|'round'|'square',fill?:string,direction?:'horizontal'|'vertical'|'diagonal-down'|'diagonal-up',cornerRadius?:number,sides?:number,rotation?:number,points?:{x:number,y:number}[],startX?:number,startY?:number,control1X?:number,control1Y?:number,control2X?:number,control2Y?:number,endX?:number,endY?:number}} CanvasShape */
/** @typedef {{source:'setting',path:string}|{source:'custom',fieldId:string}} CanvasBinding */
/** @typedef {'system'|'Oswald'|'Segoe UI'|'Microsoft YaHei'|'Arial'|'Georgia'|'monospace'|'custom'} CanvasFontFamily */
/** @typedef {{id:string,type:CanvasElementType,name:string,scene?:string,width:number,height:number,opacity?:number,shape?:CanvasShape,text:string,asset:string,gsiPath:string,settingPath?:string,fieldId?:string,defaultText:string,prefix:string,suffix:string,fontFamily:CanvasFontFamily,fontAsset:string,fontSize:number,fontWeight:number,italic:boolean,underline:boolean,color:string,align:'left'|'center'|'right'|'justify',lineHeight:number,letterSpacing:number,padding:number,objectFit:'contain'|'cover',background:string,playerSource?:'observed'|'rosterLeft'|'rosterRight'|'steamId',playerSlot?:number,steamId?:string,assetField?:'avatar'|'portrait'}} CustomCanvasElement */

export const canvasShapeTypes = Object.freeze(['line', 'rectangle', 'ellipse', 'polygon', 'curve']);
export const canvasShapeMetadata = Object.freeze({
  line: Object.freeze({ label: '线条', width: 360, height: 24, description: '可调整线宽、线型、端点与方向的线条。' }),
  rectangle: Object.freeze({ label: '矩形', width: 320, height: 180, description: '可设置填充、边框与圆角的矩形。' }),
  ellipse: Object.freeze({ label: '椭圆', width: 240, height: 160, description: '可设置填充与边框的椭圆，宽高相同即为圆形。' }),
  polygon: Object.freeze({ label: '多边形', width: 200, height: 200, description: '可调整边数、旋转、填充与边框的规则多边形。' }),
  curve: Object.freeze({ label: '曲线', width: 360, height: 180, description: '通过起点、终点和两个控制点绘制三次贝塞尔曲线。' }),
});
/** @param {unknown} type @returns {type is CanvasShapeType} */
export function isCanvasShapeType(type) { return typeof type === 'string' && canvasShapeTypes.includes(type); }
export const canvasElementTypes = Object.freeze(['text', 'image', 'gsi', 'steam-image', 'setting', ...canvasShapeTypes]);
export const canvasFontFamilies = Object.freeze(['system', 'Oswald', 'Segoe UI', 'Microsoft YaHei', 'Arial', 'Georgia', 'monospace', 'custom']);
export const canvasFontStacks = Object.freeze({
  system: 'system-ui, "Segoe UI", "Microsoft YaHei", sans-serif',
  Oswald: 'Oswald, "Arial Narrow", sans-serif',
  'Segoe UI': '"Segoe UI", "Microsoft YaHei", sans-serif',
  'Microsoft YaHei': '"Microsoft YaHei", "Segoe UI", sans-serif',
  Arial: 'Arial, "Microsoft YaHei", sans-serif',
  Georgia: 'Georgia, "Times New Roman", serif',
  monospace: 'Consolas, "Cascadia Mono", monospace',
  custom: 'system-ui, "Segoe UI", "Microsoft YaHei", sans-serif',
});
const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor', 'auth']);
const idPattern = /^custom_[A-Za-z0-9_-]{1,72}$/;
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = (message) => { throw new Error(`自定义元素无效：${message}`); };
const textValue = (value, maximum, label) => {
  if (typeof value !== 'string' || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(label);
  return value;
};
function numberValue(value, minimum, maximum, label, integer = false) {
  if (!Number.isFinite(value) || value < minimum || value > maximum || (integer && !Number.isSafeInteger(value))) fail(label);
  return Math.round(value * 10000) / 10000;
}
const curveKeys = ['startX', 'startY', 'control1X', 'control1Y', 'control2X', 'control2Y', 'endX', 'endY'];
const shapeKeys = {
  line: ['direction'], rectangle: ['fill', 'cornerRadius'], ellipse: ['fill'], polygon: ['fill', 'sides', 'rotation', 'points'], curve: curveKeys,
};
function shapeColor(value, label) {
  if (typeof value !== 'string' || (value !== 'transparent' && !/^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value))) fail(label);
  return value.toLowerCase();
}
/** @param {CanvasShapeType} type @param {unknown} input @returns {CanvasShape} */
export function validateCanvasShape(type, input = {}) {
  if (!isCanvasShapeType(type) || !object(input)) fail('图形参数需要普通数据对象');
  const allowedKeys = ['stroke', 'strokeWidth', 'lineStyle', 'lineCap', ...shapeKeys[type]];
  if (Object.keys(input).some(key => !allowedKeys.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(input, key), 'value'))) fail('图形参数字段不支持');
  const value = { stroke: '#c9ff30', strokeWidth: type === 'line' || type === 'curve' ? 4 : 2, lineStyle: 'solid', lineCap: 'round', ...input };
  if (!['solid', 'dashed', 'dotted'].includes(value.lineStyle) || !['butt', 'round', 'square'].includes(value.lineCap)) fail('线型或端点不支持');
  const result = { stroke: shapeColor(value.stroke, '边框颜色无效'), strokeWidth: numberValue(value.strokeWidth, 0, 100, '线宽需要 0–100 像素'), lineStyle: value.lineStyle, lineCap: value.lineCap };
  if (['rectangle', 'ellipse', 'polygon'].includes(type)) result.fill = shapeColor(value.fill === undefined ? 'transparent' : value.fill, '填充颜色无效');
  if (type === 'line') {
    const direction = value.direction === undefined ? 'horizontal' : value.direction;
    if (!['horizontal', 'vertical', 'diagonal-down', 'diagonal-up'].includes(direction)) fail('线条方向不支持');
    result.direction = direction;
  }
  if (type === 'rectangle') result.cornerRadius = numberValue(value.cornerRadius === undefined ? 0 : value.cornerRadius, 0, 1080, '圆角需要 0–1080 像素');
  if (type === 'polygon') { result.sides = numberValue(value.sides === undefined ? 6 : value.sides, 3, 32, '多边形需要 3–32 条边', true); result.rotation = numberValue(value.rotation === undefined ? 0 : value.rotation, -360, 360, '旋转需要 -360–360 度'); }
  if (type === 'polygon' && value.points !== undefined) {
    if (!Array.isArray(value.points) || value.points.length < 3 || value.points.length > 64 || Object.keys(value.points).some(key => !/^(0|[1-9]\d*)$/.test(key))) fail('多边形需要 3–64 个顶点');
    result.points = [];
    for (let index = 0; index < value.points.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value.points, String(index));
      const point = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
      if (!object(point) || Object.keys(point).some(key => !['x', 'y'].includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(point, key), 'value'))) fail('多边形顶点无效');
      result.points.push({ x: numberValue(point.x, 0, 100, '顶点坐标需要 0–100%'), y: numberValue(point.y, 0, 100, '顶点坐标需要 0–100%') });
    }
  }
  if (type === 'curve') {
    const defaults = { startX: 0, startY: 80, control1X: 25, control1Y: 0, control2X: 75, control2Y: 100, endX: 100, endY: 20 };
    for (const key of curveKeys) result[key] = numberValue(value[key] === undefined ? defaults[key] : value[key], 0, 100, '曲线控制点需要 0–100%');
  }
  return result;
}
// SVG attributes contain only validated colors, enums and generated numbers.
// No user supplied markup, path commands, links or event handlers are accepted.
/** @param {CustomCanvasElement} input */
// 将数据中的相对坐标换算成图层内的路径和边界，供预览和节目共用。
export function canvasShapeGeometry(input) {
  if (!isCanvasShapeType(input?.type)) return undefined;
  const element = validateCanvasElement(input), shape = element.shape;
  const width = element.width, height = element.height;
  const strokeWidth = Math.min(shape.strokeWidth, width, height), inset = strokeWidth / 2;
  const x = value => inset + (width - strokeWidth) * value / 100;
  const y = value => inset + (height - strokeWidth) * value / 100;
  const round = value => Math.round(value * 10000) / 10000;
  const common = { stroke: shape.stroke === 'transparent' ? 'none' : shape.stroke, strokeWidth, fill: shape.fill && shape.fill !== 'transparent' ? shape.fill : 'none', strokeLinecap: shape.lineStyle === 'dotted' ? 'round' : shape.lineCap, strokeLinejoin: 'round', ...(shape.lineStyle === 'solid' || !strokeWidth ? {} : { strokeDasharray: shape.lineStyle === 'dashed' ? `${strokeWidth * 3} ${strokeWidth * 2}` : `0 ${strokeWidth * 2.5}` }) };
  let tag, attributes;
  if (element.type === 'line') {
    const points = shape.direction === 'vertical' ? [50, 0, 50, 100] : shape.direction === 'diagonal-down' ? [0, 0, 100, 100] : shape.direction === 'diagonal-up' ? [0, 100, 100, 0] : [0, 50, 100, 50];
    tag = 'line'; attributes = { x1: x(points[0]), y1: y(points[1]), x2: x(points[2]), y2: y(points[3]) };
  } else if (element.type === 'rectangle') {
    tag = 'rect'; attributes = { x: inset, y: inset, width: width - strokeWidth, height: height - strokeWidth, rx: Math.min(shape.cornerRadius, (width - strokeWidth) / 2, (height - strokeWidth) / 2) };
  } else if (element.type === 'ellipse') {
    tag = 'ellipse'; attributes = { cx: width / 2, cy: height / 2, rx: (width - strokeWidth) / 2, ry: (height - strokeWidth) / 2 };
  } else if (element.type === 'polygon') {
    let points;
    if (shape.points) {
      const angle = shape.rotation * Math.PI / 180;
      const rotated = shape.points.map(point => ({ x: (point.x - 50) * Math.cos(angle) - (point.y - 50) * Math.sin(angle), y: (point.x - 50) * Math.sin(angle) + (point.y - 50) * Math.cos(angle) }));
      const fit = Math.min(1, 50 / Math.max(50, ...rotated.flatMap(point => [Math.abs(point.x), Math.abs(point.y)])));
      points = rotated.map(point => `${round(x(50 + point.x * fit))},${round(y(50 + point.y * fit))}`);
    } else points = Array.from({ length: shape.sides }, (_, index) => { const angle = ((index * 360 / shape.sides) + shape.rotation - 90) * Math.PI / 180; return `${round(width / 2 + Math.cos(angle) * (width - strokeWidth) / 2)},${round(height / 2 + Math.sin(angle) * (height - strokeWidth) / 2)}`; });
    tag = 'polygon'; attributes = { points: points.join(' ') };
  } else {
    tag = 'path'; attributes = { d: `M ${round(x(shape.startX))} ${round(y(shape.startY))} C ${round(x(shape.control1X))} ${round(y(shape.control1Y))}, ${round(x(shape.control2X))} ${round(y(shape.control2Y))}, ${round(x(shape.endX))} ${round(y(shape.endY))}` };
  }
  return { tag, attributes: { ...common, ...attributes }, viewBox: `0 0 ${width} ${height}` };
}
export function isCanvasAssetPath(value) {
  if (typeof value !== 'string' || value.length > 2000) return false;
  if (!value) return true;
  if (!/^\/(assets|uploads)\/[A-Za-z0-9_%. /-]+$/.test(value) || /[?#\\]/.test(value)) return false;
  try {
    return value.split('/').slice(1).every((part) => {
      const decoded = decodeURIComponent(part);
      return decoded && decoded !== '.' && decoded !== '..' && !/[\\/\u0000-\u001f\u007f]/.test(decoded) && !/%[a-f0-9]{2}/i.test(decoded);
    });
  } catch { return false; }
}
export function validateCanvasAsset(value) {
  if (!isCanvasAssetPath(value)) fail('图片需要已上传素材或内置素材路径');
  return value;
}
export function validateCanvasFontAsset(value) {
  if (typeof value !== 'string' || (value && !/^\/uploads\/[a-f0-9]{24,64}\.(?:ttf|otf|woff|woff2)$/i.test(value))) fail('字体需要已上传的 TTF、OTF、WOFF 或 WOFF2 文件');
  return value;
}
export function canvasFontFaceName(asset) {
  validateCanvasFontAsset(asset);
  return asset ? 'FluentUploaded_' + asset.slice('/uploads/'.length).replace(/\.(ttf|otf|woff|woff2)$/i, '') : '';
}
export function canvasFontFamily(style) {
  if (style?.fontFamily === 'custom' && style.fontAsset) return `"${canvasFontFaceName(style.fontAsset)}",${canvasFontStacks.system}`;
  return canvasFontStacks[style?.fontFamily || 'system'] || canvasFontStacks.system;
}
export const canvasTypographyKeys = Object.freeze(['fontFamily', 'fontAsset', 'fontSize', 'fontWeight', 'italic', 'underline', 'color', 'align', 'lineHeight', 'letterSpacing']);
// Built-in HUD nodes keep their existing typography unless a field is explicitly supplied.
export function validateCanvasTypography(input) {
  if (input === undefined) return {};
  if (!object(input) || Object.keys(input).some((key) => !canvasTypographyKeys.includes(key))) fail('文字样式字段不支持');
  const checked = validateCanvasElement({ id: 'custom_typography_validation', type: 'text', ...input });
  return Object.fromEntries(Object.keys(input).map((key) => [key, checked[key]]));
}

// Plain property paths only. The parser never evaluates expressions or coerces SteamID64 into Number.
export function parseGsiPath(input) {
  if (typeof input !== 'string' || input.length > 512 || /[\u0000-\u001f\u007f]/.test(input)) throw new Error('GSI 字段路径无效');
  const value = input.trim();
  if (!value) return [];
  const parts = []; let at = 0;
  if (value[at] === '$') {
    at++;
    if (value[at] === '.') { at++; if (at === value.length) throw new Error('GSI 字段路径无效'); }
    else if (at < value.length && value[at] !== '[') throw new Error('GSI 字段路径无效');
  }
  function append(key) {
    if (!key || key.length > 128 || forbiddenKeys.has(key) || parts.length >= 32) throw new Error('GSI 字段路径无效');
    parts.push(key);
  }
  function identifier() {
    const start = at;
    while (at < value.length && /[A-Za-z0-9_$-]/.test(value[at])) at++;
    if (start === at) throw new Error('GSI 字段路径无效');
    append(value.slice(start, at));
  }
  if (at < value.length && value[at] !== '[') identifier();
  while (at < value.length) {
    if (value[at] === '.') { at++; identifier(); continue; }
    if (value[at++] !== '[') throw new Error('GSI 字段路径无效');
    while (/\s/.test(value[at] || '') && at < value.length) at++;
    let key = '';
    if (value[at] === '"' || value[at] === "'") {
      const quote = value[at++]; let closed = false;
      while (at < value.length) {
        const char = value[at++];
        if (char === quote) { closed = true; break; }
        if (char === '\\') {
          const escaped = value[at++];
          if (escaped === '\\' || escaped === quote || escaped === '/') key += escaped;
          else throw new Error('GSI 字段路径无效');
        } else key += char;
      }
      if (!closed) throw new Error('GSI 字段路径无效');
    } else {
      const start = at; while (at < value.length && /[0-9]/.test(value[at])) at++;
      if (start === at) throw new Error('GSI 字段路径无效');
      key = value.slice(start, at);
    }
    while (/\s/.test(value[at] || '') && at < value.length) at++;
    if (value[at++] !== ']') throw new Error('GSI 字段路径无效');
    append(key);
  }
  return parts;
}
export function getGsiPath(raw, path) {
  try {
    if (typeof path !== 'string' || !path.trim()) return undefined;
    let value = raw;
    for (const key of parseGsiPath(path)) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) return undefined;
      value = descriptor.value;
    }
    return value;
  } catch { return undefined; }
}
function shortString(value, maximum = 500) { return value.length > maximum ? value.slice(0, maximum - 1) + '…' : value; }
// 只显示有限长度的字段内容，避免整份游戏数据挤进单个文本框。
export function formatGsiValue(value, fallback = '—') {
  if (value === undefined) return shortString(String(fallback));
  if (value === null) return 'null';
  if (typeof value === 'string') return shortString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : shortString(String(fallback));
  if (typeof value === 'boolean') return String(value);
  if (typeof value !== 'object') return shortString(String(fallback));
  const visited = new Set(); let budget = 100;
  function bounded(current, depth) {
    if (current === null || ['number', 'boolean'].includes(typeof current)) return current;
    if (typeof current === 'string') return shortString(current, 160);
    if (!current || typeof current !== 'object') return null;
    if (visited.has(current)) return '[Circular]';
    if (depth > 4 || --budget < 0) return '…';
    visited.add(current);
    const array = Array.isArray(current), result = array ? [] : Object.create(null);
    for (const key of Object.keys(current).slice(0, 20)) {
      if (forbiddenKeys.has(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(current, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) continue;
      const item = bounded(descriptor.value, depth + 1);
      if (array) result.push(item); else result[key] = item;
    }
    visited.delete(current);
    return result;
  }
  try { return shortString(JSON.stringify(bounded(value, 0))); } catch { return shortString(String(fallback)); }
}
/** @returns {CanvasBinding} */
export function validateCanvasBinding(input) {
  if (!object(input) || Object.keys(input).some(key=>!Object.hasOwn(Object.getOwnPropertyDescriptor(input,key),'value'))) fail('字段绑定需要普通数据对象');
  const source = Object.getOwnPropertyDescriptor(input,'source')?.value;
  if (source === 'setting' && Object.keys(input).every(key => ['source','path'].includes(key))) {
    try { return {source:'setting',path:validateSettingPath(Object.getOwnPropertyDescriptor(input,'path')?.value)}; } catch { fail('配置字段路径无效'); }
  }
  if (source === 'custom' && Object.keys(input).every(key => ['source','fieldId'].includes(key))) {
    try { return {source:'custom',fieldId:validateStudioFieldId(Object.getOwnPropertyDescriptor(input,'fieldId')?.value)}; } catch { fail('自定义字段标识无效'); }
  }
  fail('字段绑定来源或标识无效');
}
const settingCatalogs = new WeakMap();
/** @param {any} settings @param {CanvasBinding|undefined} binding */
// 解析设置字段或自定义控件的当前值，找不到时交给元素使用默认文本。
export function resolveCanvasBinding(settings, binding) {
  if (!settings || typeof settings !== 'object' || !binding) return undefined;
  try {
    const safe = validateCanvasBinding(binding);
    let type = 'text', value;
    if (safe.source === 'setting') {
      let catalog = settingCatalogs.get(settings);
      if (!catalog) { catalog = new Map(getSettingCatalog(settings).map(entry => [entry.path,entry])); settingCatalogs.set(settings,catalog); }
      type = catalog.get(safe.path)?.type || 'text';
      try { value = getSettingValue(settings,safe.path); } catch { value = undefined; }
    } else {
      const studio = Object.getOwnPropertyDescriptor(settings,'studio')?.value;
      const fields = studio && typeof studio === 'object' ? Object.getOwnPropertyDescriptor(studio,'fields')?.value : undefined;
      const field = Array.isArray(fields) ? Object.keys(fields).map(key=>Object.getOwnPropertyDescriptor(fields,key)?.value).find(entry=>entry && typeof entry==='object' && Object.getOwnPropertyDescriptor(entry,'id')?.value===safe.fieldId) : undefined;
      type = field ? Object.getOwnPropertyDescriptor(field,'type')?.value || 'text' : 'text';
      if(!field)return {type,value:undefined};
      try { value = getStudioValue(settings,safe.fieldId); } catch { value = undefined; }
    }
    if (value !== null && !['string','boolean','number'].includes(typeof value)) value = undefined;
    return {type,value};
  } catch { return undefined; }
}
export function formatCanvasSettingValue(value, fallback = '—') {
  if (typeof value === 'string') return shortString(value,20000);
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return String(value);
  return shortString(String(fallback),2000);
}
/** @returns {CanvasBinding|undefined} */
export function canvasElementBinding(element) {
  return element.type === 'setting' ? (element.fieldId ? {source:'custom',fieldId:element.fieldId} : {source:'setting',path:element.settingPath}) : undefined;
}
/** @param {any} element @param {any} raw @param {any} settings */
export function canvasElementText(element, raw, settings = undefined) {
  const value = element.type === 'gsi' ? formatGsiValue(getGsiPath(raw, element.gsiPath), element.defaultText) : element.type === 'setting' ? formatCanvasSettingValue(resolveCanvasBinding(settings,canvasElementBinding(element))?.value,element.defaultText) : element.text;
  return `${element.prefix}${value}${element.suffix}`;
}
const allowed = new Set(['id', 'type', 'name', 'scene', 'width', 'height', 'opacity', 'shape', 'text', 'asset', 'gsiPath', 'settingPath', 'fieldId', 'defaultText', 'prefix', 'suffix', 'fontFamily', 'fontAsset', 'fontSize', 'fontWeight', 'italic', 'underline', 'color', 'align', 'lineHeight', 'letterSpacing', 'padding', 'objectFit', 'background', 'playerSource', 'playerSlot', 'steamId', 'assetField']);
/** @returns {CustomCanvasElement} */
export function validateCanvasElement(input) {
  if (!object(input) || Object.keys(input).some((key) => !allowed.has(key))) fail('对象或字段不支持');
  if (typeof input.id !== 'string' || !idPattern.test(input.id) || !canvasElementTypes.includes(input.type)) fail('标识或类型不支持');
  const type = input.type;
  if (input.scene !== undefined && !stockProgramScenes.some(({id}) => id === input.scene) && !isCustomProgramScene(input.scene)) fail('所属场景无效');
  const defaults = { name: type === 'text' ? '自定义文字' : type === 'image' ? '自定义图片' : type === 'steam-image' ? 'SteamID 选手图片' : type === 'setting' ? '配置字段' : 'GSI 实时字段', width: ['image','steam-image'].includes(type) ? 320 : 360, height: ['image','steam-image'].includes(type) ? 180 : 70, text: type === 'text' ? '新建文字' : '', asset: '', gsiPath: type === 'gsi' ? 'player.state.health' : '', defaultText: '—', prefix: '', suffix: '', fontFamily: 'system', fontAsset: '', fontSize: 32, fontWeight: 600, italic: false, underline: false, color: '#ffffff', align: 'left', lineHeight: 1.2, letterSpacing: 0, padding: 0, objectFit: 'contain', background: 'transparent' };
  if (isCanvasShapeType(type)) Object.assign(defaults, { name: canvasShapeMetadata[type].label, width: canvasShapeMetadata[type].width, height: canvasShapeMetadata[type].height });
  const value = { ...defaults, ...input };
  const shape = isCanvasShapeType(type) ? { shape: validateCanvasShape(type, input.shape) } : {};
  if (!isCanvasShapeType(type) && input.shape !== undefined) fail('该类型不支持图形参数');
  const opacity = input.opacity === undefined ? {} : { opacity: numberValue(input.opacity, 0, 1, '透明度需要 0–1') };
  let playerBinding = {};
  if (type === 'steam-image') {
    const playerSource = input.playerSource ?? 'observed', playerSlot = input.playerSlot ?? 1, steamId = input.steamId ?? '', assetField = input.assetField ?? 'avatar';
    if (!['observed','rosterLeft','rosterRight','steamId'].includes(playerSource) || !Number.isSafeInteger(playerSlot) || playerSlot < 1 || playerSlot > 5 || !['avatar','portrait'].includes(assetField) || typeof steamId !== 'string' || (steamId && !/^7656119\d{10}$/.test(steamId))) fail('选手图片绑定无效');
    playerBinding = { playerSource, playerSlot, steamId, assetField };
  } else if (['playerSource','playerSlot','steamId','assetField'].some(key => Object.hasOwn(input,key))) fail('该类型不支持选手图片绑定');
  let settingBinding = {};
  if (type === 'setting') {
    if (input.settingPath !== undefined && input.fieldId !== undefined) fail('配置路径和自定义字段只能选择一个');
    const binding = validateCanvasBinding(input.fieldId !== undefined ? {source:'custom',fieldId:input.fieldId} : {source:'setting',path:input.settingPath ?? 'event'});
    settingBinding = binding.source === 'setting' ? {settingPath:binding.path} : {fieldId:binding.fieldId};
  } else if (input.settingPath !== undefined || input.fieldId !== undefined) fail('该类型不支持配置字段绑定');
  if (!canvasFontFamilies.includes(value.fontFamily) || !['left', 'center', 'right', 'justify'].includes(value.align) || !['contain', 'cover'].includes(value.objectFit)) fail('字体、对齐或图片填充方式不支持');
  validateCanvasFontAsset(value.fontAsset);
  if (value.fontFamily === 'custom' && !value.fontAsset) fail('请先上传自定义字体');
  for (const key of ['italic', 'underline']) if (typeof value[key] !== 'boolean') fail('字体样式需要布尔值');
  if (typeof value.color !== 'string' || !/^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value.color)) fail('文字颜色需要十六进制颜色');
  if (typeof value.background !== 'string' || (value.background !== 'transparent' && !/^#(?:[a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value.background))) fail('背景颜色无效');
  if (!isCanvasAssetPath(value.asset)) fail('图片需要已上传素材或内置素材路径');
  textValue(value.gsiPath, 512, 'GSI 字段路径过长');
  if (value.gsiPath) try { parseGsiPath(value.gsiPath); } catch { fail('GSI 字段路径仅支持点号和方括号属性访问'); }
  const name = textValue(value.name, 60, '名称需要 1–60 个字符').trim(); if (!name) fail('名称不能为空');
  return {
    id: input.id, type, name, ...(input.scene === undefined ? {} : { scene: input.scene }), ...playerBinding, ...settingBinding, ...shape, ...opacity,
    width: numberValue(value.width, 1, 3840, '宽度需要 1–3840 像素'), height: numberValue(value.height, 1, 2160, '高度需要 1–2160 像素'),
    text: textValue(value.text, 2000, '文字最多 2000 个字符'), asset: value.asset,
    gsiPath: value.gsiPath.trim(), defaultText: textValue(value.defaultText, 200, '缺失字段占位文字过长'),
    prefix: textValue(value.prefix, 80, '前缀最多 80 个字符'), suffix: textValue(value.suffix, 80, '后缀最多 80 个字符'),
    fontFamily: value.fontFamily, fontAsset: value.fontAsset, fontSize: numberValue(value.fontSize, 6, 200, '字号需要 6–200'),
    fontWeight: numberValue(value.fontWeight, 100, 900, '字重需要 100–900', true), italic: value.italic, underline: value.underline,
    color: value.color.toLowerCase(), align: value.align, lineHeight: numberValue(value.lineHeight, 0.7, 3, '行高需要 0.7–3'),
    letterSpacing: numberValue(value.letterSpacing, -5, 30, '字间距需要 -5–30'), padding: numberValue(value.padding, 0, 60, '内边距需要 0–60'),
    objectFit: value.objectFit, background: value.background.toLowerCase(),
  };
}
/** @returns {CustomCanvasElement[]} */
export function validateCanvasElements(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 128) fail('最多添加 128 个自定义元素');
  const ids = new Set();
  return input.map((entry) => {
    const element = validateCanvasElement(entry);
    if (ids.has(element.id)) fail('元素标识重复');
    ids.add(element.id); return element;
  });
}
/** @param {CanvasElementType} type @returns {CustomCanvasElement} */
export function createCanvasElement(type = 'text', overrides = {}) {
  return validateCanvasElement({ id: 'custom_' + crypto.randomUUID().replaceAll('-', '_'), type, ...overrides });
}
