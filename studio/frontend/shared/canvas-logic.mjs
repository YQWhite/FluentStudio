import { parseGsiPath, getGsiPath } from './canvas-elements.mjs';
import { getStudioValue, validateStudioFieldId } from './studio-fields.mjs';
import { classifyMatchPause } from './match-pause.mjs';

/** @typedef {'exists'|'missing'|'eq'|'ne'|'gt'|'gte'|'lt'|'lte'|'contains'} CanvasLogicOperator */
/** @typedef {string|number|boolean|null} CanvasLogicValue */
/** @typedef {{kind:'all'|'any',items:CanvasLogicExpression[]}|{kind:'not',item:CanvasLogicExpression}|{kind:'gsi'|'state',path:string,op:CanvasLogicOperator,value?:CanvasLogicValue}|{kind:'switch',fieldId:string}|{kind:'layer',nodeId:string,op:'visible'|'hidden'}|{kind:'condition',conditionId:string}} CanvasLogicExpression */
/** @typedef {{when:CanvasLogicExpression,then:'show'|'hide'|'default',else:'show'|'hide'|'default'}} CanvasNodeLogic */
/** @typedef {{version:1,conditions:{id:string,name:string,when:CanvasLogicExpression}[]}} CanvasLogicConfig */
/** @typedef {{settings:any,match:any,gsi:any,state:Record<string,any>}} CanvasLogicContext */

export const canvasLogicOperators = Object.freeze(['exists', 'missing', 'eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains']);
export const canvasLogicDefaults = Object.freeze({ version: 1, conditions: [] });
export const canvasLogicStateFields = Object.freeze(Object.entries({
  always: '始终成立', connected: '已连接游戏数据', running: '比赛数据可用', game: '比赛画面场景', timeout: '暂停中',
  pauseSideCT: 'CT 阵营战术暂停', pauseSideT: 'T 阵营战术暂停', technical: '技术暂停',
  defaultTechnicalPause: '技术暂停默认画面',
  roundOver: '本回合结束且胜方已知', gameOver: '本场比赛结束', matchWin: '本场比赛结束且胜方已知',
  hasObservedPlayer: '已有观战选手', announcementVisible: '公告开关已开启', sceneVeto: '地图 BP 场景', sceneLineup: '阵容场景', sceneBreak: '待机场景',
  sceneResults: '赛后结算场景', standaloneVeto: '独立地图 BP 输出',
  visibleScoreboard: '分数板开关', visibleRadar: '小地图开关', visibleRosters: '选手栏开关', visibleFocus: '观战卡片开关',
  visibleSeries: '地图 BP 开关', visibleAnnouncement: '包装画面开关', showGG: '比赛结束 GG 开关',
  layerScoreboard: '当前输出包含分数板', layerRadar: '当前输出包含小地图', layerRosters: '当前输出包含选手栏',
  layerFocus: '当前输出包含观战卡片', layerSeries: '当前输出包含地图 BP', layerAnnouncement: '当前输出包含包装画面',
  visibleKillfeed: '击杀信息开关', layerKillfeed: '当前输出包含击杀信息',
  sponsorsEnabled: '赞助轮播开关', hasSponsors: '已有赞助素材', mediaEnabled: '音频总开关',
  mediaPauseEnabled: '暂停背景音乐开关', mediaRoundWinEnabled: '回合胜利音乐开关',
}).map(([path, label]) => Object.freeze({ path, label, type: 'boolean' })));
const statePaths = new Set(canvasLogicStateFields.map(field => field.path));
const conditionIdPattern = /^condition_[A-Za-z0-9_-]{1,80}$/;
const nodeIdPattern = /^(?:custom_[A-Za-z0-9_-]{1,72}|[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+){0,12})$/;
const forbidden = new Set(['__proto__', 'constructor', 'prototype', 'auth']);
const object = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = message => { throw new Error('显示条件无效：' + message); };
const own = (value, key) => value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
function record(value, keys) {
  if (!object(value) || Object.keys(value).some(key => forbidden.has(key) || !keys.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'))) fail('仅支持规则字段和普通数据对象');
}
function conditionId(value) { if (typeof value !== 'string' || !conditionIdPattern.test(value)) fail('条件标识无效'); return value; }
function nodeId(value) { if (typeof value !== 'string' || value.length > 160 || !nodeIdPattern.test(value) || value.split('.').some(part => forbidden.has(part))) fail('图层标识无效'); return value; }
function scalar(value) {
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  if (typeof value === 'string' && value.length <= 1000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return value;
  fail('比较值需要有限数字、文字、开关或 null');
}
/** @param {unknown} input @param {{nodeId?:string}} options @returns {CanvasLogicExpression} */
export function validateCanvasExpression(input, options = {}) {
  let count = 0;
  function visit(value, depth) {
    if (depth > 8 || ++count > 256) fail('规则最多嵌套 8 层、包含 256 个条件');
    if (!object(value)) fail('条件需要对象');
    const kind = own(value, 'kind');
    if (kind === 'all' || kind === 'any') {
      record(value, ['kind', 'items']); const items = own(value, 'items');
      if (!Array.isArray(items) || !items.length || items.length > 32 || Object.keys(items).some(key => !/^(0|[1-9]\d*)$/.test(key))) fail('条件组合需要 1–32 项');
      const result = [];
      for (let index = 0; index < items.length; index++) result.push(visit(own(items, String(index)), depth + 1));
      return { kind, items: result };
    }
    if (kind === 'not') { record(value, ['kind', 'item']); return { kind, item: visit(own(value, 'item'), depth + 1) }; }
    if (kind === 'switch') {
      record(value, ['kind', 'fieldId']); let fieldId;
      try { fieldId = validateStudioFieldId(own(value, 'fieldId')); } catch { fail('控件标识无效'); }
      return { kind, fieldId };
    }
    if (kind === 'layer') {
      record(value, ['kind', 'nodeId', 'op']); const id = nodeId(own(value, 'nodeId')), op = own(value, 'op');
      if (!['visible', 'hidden'].includes(op)) fail('图层判断方式无效');
      if (options.nodeId === id) fail('图层不能引用自己的可见状态');
      return { kind, nodeId: id, op };
    }
    if (kind === 'condition') { record(value, ['kind', 'conditionId']); return { kind, conditionId: conditionId(own(value, 'conditionId')) }; }
    if (kind === 'gsi' || kind === 'state') {
      record(value, ['kind', 'path', 'op', 'value']); const path = own(value, 'path'), op = own(value, 'op');
      if (!canvasLogicOperators.includes(op)) fail('比较方式无效');
      if (kind === 'state' ? !statePaths.has(path) : typeof path !== 'string' || !path.trim() || path.length > 512) fail('数据路径无效');
      if (kind === 'gsi') try { parseGsiPath(path); } catch { fail('游戏字段仅支持安全属性路径'); }
      if (op === 'exists' || op === 'missing') { if (Object.hasOwn(value, 'value')) fail('存在判断无需比较值'); return { kind, path, op }; }
      if (!Object.hasOwn(value, 'value')) fail('缺少比较值');
      const expected = scalar(own(value, 'value'));
      if (['gt', 'gte', 'lt', 'lte'].includes(op) && typeof expected !== 'number') fail('大小比较需要数字');
      if (op === 'contains' && typeof expected !== 'string') fail('包含比较需要文字');
      return { kind, path: kind === 'gsi' ? path.trim() : path, op, value: expected };
    }
    fail('不支持的规则类型');
  }
  return visit(input, 1);
}
/** @param {unknown} input @param {{nodeId?:string}} options @returns {CanvasNodeLogic} */
export function validateCanvasNodeLogic(input, options = {}) {
  record(input, ['when', 'then', 'else']);
  const then = own(input, 'then'), otherwise = own(input, 'else');
  if (![then, otherwise].every(action => ['show', 'hide', 'default'].includes(action))) fail('显示动作无效');
  return { when: validateCanvasExpression(own(input, 'when'), options), then, else: otherwise };
}
/** @param {unknown} input @returns {CanvasLogicConfig} */
export function validateCanvasLogic(input) {
  if (input === undefined) return { version: 1, conditions: [] };
  record(input, ['version', 'conditions']); const conditions = own(input, 'conditions');
  if (own(input, 'version') !== 1 || !Array.isArray(conditions) || conditions.length > 64 || Object.keys(conditions).some(key => !/^(0|[1-9]\d*)$/.test(key))) fail('版本无效或条件超过 64 个');
  const ids = new Set();
  const result = { version: 1, conditions: Array.from({ length: conditions.length }, (_, index) => {
    const value = own(conditions, String(index));
    record(value, ['id', 'name', 'when']); const id = conditionId(own(value, 'id')), name = own(value, 'name');
    if (ids.has(id) || typeof name !== 'string' || !name.trim() || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) fail('条件名称或标识无效');
    ids.add(id); return { id, name: name.trim(), when: validateCanvasExpression(own(value, 'when')) };
  }) };
  validateCanvasLogicReferences({ logic: result }); return result;
}
function references(expression, result = []) {
  if (expression.kind === 'condition') result.push('condition:' + expression.conditionId);
  else if (expression.kind === 'layer') result.push('layer:' + expression.nodeId);
  else if (expression.kind === 'all' || expression.kind === 'any') for (const item of expression.items) references(item, result);
  else if (expression.kind === 'not') references(expression.item, result);
  return result;
}
/** Validate known references together; missing/deleted targets safely fall back at runtime. */
// 保存前检查场景条件和图层之间的引用，避免显示规则互相依赖。
export function validateCanvasLogicReferences(settings) {
  const graph = new Map();
  for (const [id, parent] of nodeParents) if (parent) graph.set('layer:' + id, ['layer:' + parent]);
  for (const condition of settings.logic?.conditions || []) graph.set('condition:' + condition.id, references(condition.when));
  for (const [id, node] of Object.entries(settings.canvas?.nodes || {})) if (node.logic) graph.set('layer:' + id, [...(graph.get('layer:' + id) || []), ...references(node.logic.when)]);
  const active = new Set(), visited = new Set();
  function visit(id) {
    if (active.has(id)) fail('条件或图层之间存在循环引用');
    if (visited.has(id) || !graph.has(id)) return;
    active.add(id); for (const target of graph.get(id)) visit(target); active.delete(id); visited.add(id);
  }
  for (const id of graph.keys()) visit(id);
  return settings;
}

export function canvasMatchOutcome(settings = {}, match = {}, gsi = {}) {
  const ct = match.score?.CT, t = match.score?.T, numeric = Number.isFinite(ct) && Number.isFinite(t) && ct >= 0 && t >= 0;
  const winner = numeric && ct !== t ? ct > t ? 'CT' : 'T' : null;
  const half = settings.matchRules?.regulationHalf || 12, overtime = settings.matchRules?.overtimeHalf || 3;
  const low = Math.min(ct, t), high = Math.max(ct, t);
  const target = low < half ? half + 1 : half + (Math.floor((low - half) / overtime) + 1) * overtime + 1;
  const clinched = numeric && !!winner && match.roundState === 'over' && match.winner === winner && high >= target;
  const explicit = match.mapPhase === 'gameover' || match.phase === 'gameover' || getGsiPath(gsi, 'map.phase') === 'gameover';
  return { gameOver: explicit || clinched, matchWin: (explicit || clinched) && !!winner, winner: explicit || clinched ? winner : null,
    roundKey: `${match.map || ''}:${match.roundIndex ?? match.round ?? 0}:${match.winner || ''}`,
    matchKey: `${match.map || ''}:${ct ?? ''}:${t ?? ''}` };
}
/** @param {{settings?:any,match?:any,gsi?:any,connected?:boolean,status?:any,layer?:string}} input @returns {CanvasLogicContext} */
// 把赛况和导播设置整理成画布条件能直接读取的状态，编辑预览和节目共用。
export function createCanvasLogicContext({ settings = {}, match = {}, gsi = {}, connected, status, layer = 'all' } = {}) {
  const game = (settings.broadcast?.scene || 'game') === 'game';
  const pause = classifyMatchPause(match.phase);
  const online = connected ?? status?.connected ?? ((match.players?.length || 0) > 0);
  const players = Array.isArray(match.players) ? match.players : [], outcome = canvasMatchOutcome(settings, match, gsi);
  const includes = name => layer === 'all' || layer === name || (layer === 'hud' && ['scoreboard', 'rosters', 'focus', 'series', 'killfeed'].includes(name));
  const visible = settings.visible || {};
  return { settings, match, gsi, state: {
    always: true, connected: !!online && status?.connected !== false, running: !!online && status?.connected !== false && players.length > 0,
    game, timeout: pause.active, technical: pause.technical, pauseSideCT: pause.side === 'CT', pauseSideT: pause.side === 'T',
    defaultTechnicalPause: settings.broadcast?.technicalPauseDefaultUI === true && pause.active && !pause.side,
    roundOver: match.roundState === 'over' && ['CT', 'T'].includes(match.winner), gameOver: outcome.gameOver,
    matchWin: outcome.matchWin,
    hasObservedPlayer: players.some(player => player.id === match.observed), announcementVisible: settings.announcement?.visible === true,
    sceneVeto: settings.broadcast?.scene === 'veto', sceneLineup: settings.broadcast?.scene === 'lineup', sceneBreak: settings.broadcast?.scene === 'break',
    sceneResults: settings.broadcast?.scene === 'results', standaloneVeto: layer === 'veto',
    visibleScoreboard: visible.scoreboard !== false, visibleRadar: visible.radar !== false, visibleRosters: visible.rosters !== false,
    visibleFocus: visible.focus !== false, visibleSeries: visible.series !== false, visibleAnnouncement: visible.announcement !== false,
    visibleKillfeed: visible.killfeed === true, layerKillfeed: includes('killfeed'),
    showGG: settings.broadcast?.showGG === true, sponsorsEnabled: settings.sponsors?.enabled === true,
    hasSponsors: !!settings.broadcast?.sponsorLogo || !!settings.sponsors?.items?.some(item => item.image),
    layerScoreboard: includes('scoreboard'), layerRadar: includes('radar'), layerRosters: includes('rosters'), layerFocus: includes('focus'), layerSeries: includes('series'), layerAnnouncement: includes('announcement'),
    mediaEnabled: settings.media?.enabled === true, mediaPauseEnabled: settings.media?.pause?.enabled === true,
    mediaRoundWinEnabled: settings.media?.roundWin?.enabled === true,
  } };
}
const flag = path => ({ kind: 'state', path, op: 'eq', value: true });
const not = item => ({ kind: 'not', item });
const all = (...items) => ({ kind: 'all', items });
const gameVisible = all(flag('game'), { kind: 'any', items: [not(flag('timeout')), flag('defaultTechnicalPause')] });
const defaultWhen = {
  scoreboard: all(flag('visibleScoreboard'), flag('layerScoreboard'), gameVisible),
  radar: all(flag('visibleRadar'), flag('layerRadar'), flag('running'), gameVisible),
  killfeed: all(flag('visibleKillfeed'), flag('layerKillfeed'), flag('running'), gameVisible),
  series: all(flag('visibleSeries'), flag('layerSeries'), gameVisible),
  rosterLeft: all(flag('visibleRosters'), flag('layerRosters'), flag('running'), gameVisible),
  rosterRight: all(flag('visibleRosters'), flag('layerRosters'), flag('running'), gameVisible),
  focus: all(flag('visibleFocus'), flag('layerFocus'), flag('running'), flag('hasObservedPlayer'), gameVisible),
  round: all(flag('visibleScoreboard'), flag('layerScoreboard'), flag('running'), flag('roundOver'), not(flag('timeout')), gameVisible),
  timeout: all(flag('visibleAnnouncement'), flag('layerAnnouncement'), flag('timeout'), not(flag('defaultTechnicalPause')), flag('game'), flag('connected')),
  presentation: all(flag('visibleAnnouncement'), flag('layerAnnouncement'), {kind:'any',items:[flag('sceneLineup'), flag('sceneBreak')]}),
  bp: {kind:'any',items:[flag('standaloneVeto'),all(flag('layerAnnouncement'), flag('sceneVeto'))]},
  results: all(flag('layerAnnouncement'), flag('sceneResults')),
  announcement: all(flag('visibleAnnouncement'), flag('layerAnnouncement'), flag('announcementVisible')),
  watermark: all(flag('visibleAnnouncement'), flag('layerAnnouncement'), flag('game')),
  sponsor: all(flag('layerAnnouncement'), flag('sponsorsEnabled'), flag('hasSponsors'), not(flag('sceneVeto'))),
  'scoreboard.gg': all(flag('gameOver'), flag('showGG')),
};
const knownNodeIds = new Set(Object.keys(defaultWhen));
const nodeParents = new Map();
// The immutable catalog registers IDs without importing layout into this pure
// module, keeping the schema/model dependency graph acyclic.
export function registerCanvasLogicNodeIds(entries) { for (const entry of entries) { const id = nodeId(typeof entry === 'string' ? entry : entry.id); knownNodeIds.add(id); if (typeof entry === 'object') nodeParents.set(id, entry.parent || null); } }
/** @param {string} id @returns {CanvasNodeLogic} */
export function getCanvasDefaultLogic(id) { return { when: structuredClone(defaultWhen[id] || flag('always')), then: 'show', else: 'hide' }; }
export function getCanvasDefaultLogicDescription(id) { return defaultWhen[id] ? '遵循当前场景、游戏状态与对应显示开关；可在这里修改或恢复默认规则。' : '跟随所属图层显示；没有额外条件。'; }

const compare = (value, op, expected) => {
  if (op === 'exists') return value !== undefined;
  if (op === 'missing') return value === undefined;
  if (value === undefined) return undefined;
  if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) return undefined;
  if (typeof value === 'number' && !Number.isFinite(value)) return undefined;
  if (op === 'eq') return value === expected;
  if (op === 'ne') return value !== expected;
  if (op === 'contains') return typeof value === 'string' && typeof expected === 'string' ? value.includes(expected) : undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || typeof expected !== 'number') return undefined;
  return op === 'gt' ? value > expected : op === 'gte' ? value >= expected : op === 'lt' ? value < expected : value <= expected;
};
/** @param {CanvasLogicExpression} expression @param {CanvasLogicContext} context @returns {boolean|undefined} */
export function evaluateCanvasExpression(expression, context) {
  try { return evaluate(validateCanvasExpression(expression), context, { active: new Set(), cache: new Map(), budget: 4096 }); } catch { return undefined; }
}
function evaluate(expression, context, session) {
  if (--session.budget < 0) return undefined;
  if (expression.kind === 'all' || expression.kind === 'any') {
    let missing = false;
    for (const item of expression.items) {
      const result = evaluate(item, context, session); if (result === undefined) missing = true;
      if (expression.kind === 'all' && result === false) return false;
      if (expression.kind === 'any' && result === true) return true;
    }
    return missing ? undefined : expression.kind === 'all';
  }
  if (expression.kind === 'not') { const value = evaluate(expression.item, context, session); return value === undefined ? undefined : !value; }
  if (expression.kind === 'state') return compare(own(context.state, expression.path), expression.op, expression.value);
  if (expression.kind === 'gsi') return compare(getGsiPath(context.gsi, expression.path), expression.op, expression.value);
  if (expression.kind === 'switch') {
    try { const value = getStudioValue(context.settings, expression.fieldId); return typeof value === 'boolean' ? value : undefined; } catch { return undefined; }
  }
  if (expression.kind === 'layer') {
    const visible = resolve(expression.nodeId, context, session);
    return visible === undefined ? undefined : expression.op === 'visible' ? visible : !visible;
  }
  if (expression.kind === 'condition') {
    const key = 'condition:' + expression.conditionId;
    if (session.active.has(key)) return undefined;
    const entries = own(own(context.settings, 'logic'), 'conditions');
    const condition = Array.isArray(entries) ? Object.keys(entries).map(key => own(entries, key)).find(condition => own(condition, 'id') === expression.conditionId) : undefined;
    if (!condition) return undefined;
    session.active.add(key); let value;
    try { value = evaluate(validateCanvasExpression(own(condition, 'when')), context, session); } catch { value = undefined; }
    session.active.delete(key); return value;
  }
  return undefined;
}
function resolve(id, context, session) {
  const key = 'layer:' + id;
  if (session.active.has(key)) return undefined;
  if (session.cache.has(key)) return session.cache.get(key);
  if (typeof id !== 'string' || !nodeIdPattern.test(id)) return undefined;
  if (!knownNodeIds.has(id) && !context.settings.canvas?.elements?.some(element => element.id === id)) return undefined;
  session.active.add(key);
  const baseline = evaluate(getCanvasDefaultLogic(id).when, context, session) ?? true;
  let visible = baseline;
  const node = context.settings.canvas?.nodes?.[id];
  try {
    if (node?.logic) {
      const rule = validateCanvasNodeLogic(node.logic, { nodeId: id }), value = evaluate(rule.when, context, session);
      const action = value === undefined ? 'default' : value ? rule.then : rule.else;
      visible = action === 'show' ? true : action === 'hide' ? false : baseline;
    }
  } catch { /* Invalid/future rules keep the original default visibility. */ }
  if (node?.hidden || node?.deleted) visible = false;
  const parent = nodeParents.get(id);
  if (visible && parent) { const parentVisible = resolve(parent, context, session); visible = parentVisible === undefined ? undefined : parentVisible; }
  session.active.delete(key); session.cache.set(key, visible); return visible;
}
/** @param {string} nodeId @param {CanvasLogicContext} context @returns {boolean} */
// 一次求值中重用重复引用的结果；上层隐藏时，子层也不能显示。
export function resolveNodeVisibility(nodeId, context) {
  try { return resolve(nodeId, context, { active: new Set(), cache: new Map(), budget: 4096 }) ?? false; } catch { return false; }
}
