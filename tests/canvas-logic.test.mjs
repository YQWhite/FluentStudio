import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, normalizeGsi } from '../shared/model.mjs';
import { demoFrame } from '../server/demo.mjs';
import { canvasCatalog, canvasDefaults, canvasCss, validateCanvas } from '../shared/canvas-layout.mjs';
import { createCanvasElement } from '../shared/canvas-elements.mjs';
import { createStudioField } from '../shared/studio-fields.mjs';
import { canvasLogicDefaults, validateCanvasExpression, validateCanvasNodeLogic, validateCanvasLogic, validateCanvasLogicReferences, createCanvasLogicContext, evaluateCanvasExpression, resolveNodeVisibility, getCanvasDefaultLogic, canvasMatchOutcome } from '../shared/canvas-logic.mjs';

const state = path => ({ kind: 'state', path, op: 'eq', value: true });
const rule = (when, then = 'show', otherwise = 'hide') => ({ when, then, else: otherwise });
function context(patch = {}) {
  const settings = { ...structuredClone(defaults), ...patch.settings };
  const match = { map: 'de_mirage', mapPhase: 'live', phase: 'live', roundState: 'live', winner: null, players: [{ id: '76561198000000001' }], observed: '76561198000000001', score: { CT: 8, T: 7 }, ...patch.match };
  return createCanvasLogicContext({ settings, match, connected: true, status: { connected: true }, ...patch, settings, match });
}

test('logic metadata covers all default nodes and optional rules do not alter default canvas styling', () => {
  for (const node of canvasCatalog) assert.deepEqual(validateCanvasNodeLogic(node.defaultLogic, { nodeId: node.id }), getCanvasDefaultLogic(node.id));
  assert.deepEqual(validateCanvasLogic(undefined), canvasLogicDefaults);
  assert.equal(canvasCss(canvasDefaults), '');
  const canvas = validateCanvas({ ...canvasDefaults, nodes: { 'scoreboard.stage': { logic: rule(state('roundOver'), 'hide', 'default') } } });
  assert.deepEqual(canvas.nodes['scoreboard.stage'].logic, rule(state('roundOver'), 'hide', 'default'));
  assert.deepEqual(validateCanvas({ ...canvasDefaults, nodes: { 'scoreboard.stage': { logic: undefined } } }).nodes, {});
});

test('scalar comparisons preserve zero and false and never coerce or evaluate game input', () => {
  const ctx = context({ gsi: { player: { state: { health: 0, alive: false }, name: 'A&B CASTER' }, nullable: null, object: { secret: true }, values: [4] } });
  const check = (path, op, value, expected) => assert.equal(evaluateCanvasExpression({ kind: 'gsi', path, op, ...(op === 'exists' || op === 'missing' ? {} : { value }) }, ctx), expected);
  check('player.state.health', 'eq', 0, true); check('player.state.alive', 'eq', false, true);
  check('player.state.health', 'eq', '0', false); check('player.name', 'contains', '&B', true);
  check('player.state.health', 'gte', 0, true); check('values[0]', 'lt', 5, true);
  check('nullable', 'exists', undefined, true); check('notPresent', 'missing', undefined, true);
  check('notPresent', 'ne', 0, undefined); check('object', 'eq', null, undefined);
  assert.equal(evaluateCanvasExpression({ kind: 'not', item: { kind: 'gsi', path: 'missing', op: 'eq', value: false } }, ctx), undefined);
});

test('all/any/not, reusable conditions and boolean Studio switches share one safe evaluator', () => {
  const toggle = createStudioField('toggle', { id: 'field_rule_switch', defaultValue: false });
  const ctx = context({ settings: { studio: { version: 1, fields: [toggle], values: { [toggle.id]: true } }, logic: { version: 1, conditions: [{ id: 'condition_playing', name: '比赛中', when: { kind: 'all', items: [state('running'), { kind: 'not', item: state('timeout') }] } }] } } });
  const expression = { kind: 'all', items: [{ kind: 'condition', conditionId: 'condition_playing' }, { kind: 'switch', fieldId: toggle.id }] };
  assert.equal(evaluateCanvasExpression(expression, ctx), true);
  ctx.settings.studio.values[toggle.id] = false; assert.equal(evaluateCanvasExpression(expression, ctx), false);
  assert.equal(evaluateCanvasExpression({ kind: 'any', items: [{ kind: 'condition', conditionId: 'condition_missing' }, state('always')] }, ctx), true);
  assert.equal(evaluateCanvasExpression({ kind: 'all', items: [{ kind: 'condition', conditionId: 'condition_missing' }, { kind: 'not', item: state('always') }] }, ctx), false);
});

test('rules cannot execute code, access credentials/prototypes/getters or exceed strict expression bounds', () => {
  for (const path of ['auth.token', 'player.__proto__', 'player.constructor.name', 'player.name.toString()', 'player["prototype"]', 'player[0+1]']) assert.throws(() => validateCanvasExpression({ kind: 'gsi', path, op: 'exists' }));
  for (const expression of [
    { kind: 'eval', source: 'globalThis.pwned=true' }, { kind: 'state', path: 'settings.auth', op: 'exists' },
    { kind: 'all', items: [] }, { kind: 'any', items: Array(33).fill(state('always')) },
    { kind: 'gsi', path: 'player.name', op: 'regex', value: '(a+)+' },
    { kind: 'gsi', path: 'player.state.health', op: 'gt', value: '0' },
    { kind: 'gsi', path: 'player.name', op: 'eq', value: { html: 'unsafe' } },
    { kind: 'gsi', path: 'player.name', op: 'exists', value: false },
  ]) assert.throws(() => validateCanvasExpression(expression));
  let deep = state('always'); for (let at = 0; at < 8; at++) deep = { kind: 'not', item: deep };
  assert.throws(() => validateCanvasExpression(deep), /8/);
  const large = { kind: 'all', items: Array.from({ length: 9 }, () => ({ kind: 'all', items: Array.from({ length: 32 }, () => state('always')) })) };
  assert.throws(() => validateCanvasExpression(large), /256/);
  let getters = 0;
  const getter = Object.defineProperty({}, 'kind', { enumerable: true, get() { getters++; return 'state'; } });
  assert.throws(() => validateCanvasExpression(getter));
  const raw = Object.defineProperty({}, 'secret', { enumerable: true, get() { getters++; return true; } });
  assert.equal(evaluateCanvasExpression({ kind: 'gsi', path: 'secret', op: 'exists' }, context({ gsi: raw })), false);
  assert.equal(getters, 0); assert.equal(globalThis.pwned, undefined);
});

test('self references and reusable condition/layer cycles are rejected and runtime corruption falls back safely', () => {
  assert.throws(() => validateCanvasNodeLogic(rule({ kind: 'layer', nodeId: 'scoreboard', op: 'visible' }), { nodeId: 'scoreboard' }), /自己/);
  assert.throws(() => validateCanvasLogic({ version: 1, conditions: [
    { id: 'condition_a', name: 'A', when: { kind: 'condition', conditionId: 'condition_b' } },
    { id: 'condition_b', name: 'B', when: { kind: 'condition', conditionId: 'condition_a' } },
  ] }), /循环/);
  const cyclic = context({ settings: { logic: { version: 1, conditions: [{ id: 'condition_a', name: 'A', when: { kind: 'layer', nodeId: 'scoreboard', op: 'visible' } }] }, canvas: { ...canvasDefaults, nodes: { scoreboard: { logic: rule({ kind: 'condition', conditionId: 'condition_a' }) } } } } });
  assert.throws(() => validateCanvasLogicReferences(cyclic.settings), /循环/);
  assert.equal(resolveNodeVisibility('scoreboard', cyclic), true, 'Runtime missing/cycle falls back to the normal default');
  assert.equal(evaluateCanvasExpression({ kind: 'layer', nodeId: 'notARealLayer', op: 'visible' }, context()), undefined);
  const hidden = context({ settings: { canvas: { ...canvasDefaults, nodes: { scoreboard: { hidden: true } } } } });
  assert.equal(evaluateCanvasExpression({ kind: 'layer', nodeId: 'scoreboard.stage', op: 'visible' }, hidden), false, 'Child references reflect their hidden parent');
});

test('default root visibility preserves game/pause/scene/output filtering while explicit user show can override switches', () => {
  const normal = context();
  for (const id of ['scoreboard', 'radar', 'rosterLeft', 'rosterRight', 'focus', 'series', 'watermark']) assert.equal(resolveNodeVisibility(id, normal), true, id);
  for (const id of ['timeout', 'presentation', 'announcement', 'scoreboard.gg', 'round']) assert.equal(resolveNodeVisibility(id, normal), false, id);
  const paused = context({ match: { phase: 'timeout_ct' } });
  assert.equal(resolveNodeVisibility('timeout', paused), true); assert.equal(paused.state.pauseSideCT, true);
  for (const id of ['scoreboard', 'radar', 'rosterLeft', 'focus']) assert.equal(resolveNodeVisibility(id, paused), false, id);
  const scene = context({ settings: { broadcast: { ...defaults.broadcast, scene: 'lineup' } } });
  assert.equal(resolveNodeVisibility('presentation', scene), true); assert.equal(resolveNodeVisibility('scoreboard', scene), false);
  assert.equal(resolveNodeVisibility('radar', context({ layer: 'rosters' })), false);
  const overridden = context({ settings: { visible: { ...defaults.visible, scoreboard: false }, canvas: { ...canvasDefaults, nodes: { scoreboard: { logic: rule(state('always')) } } } } });
  assert.equal(resolveNodeVisibility('scoreboard', overridden), true);
  const custom = createCanvasElement('rectangle', { id: 'custom_logic_shape' });
  const customCtx = context({ settings: { canvas: { ...canvasDefaults, elements: [custom], nodes: { [custom.id]: { logic: rule(state('timeout')) } } } } });
  assert.equal(resolveNodeVisibility(custom.id, customCtx), false);
});

test('watermark defaults to the game HUD scene while custom rules can show or hide it in any scene', () => {
  for(const scene of ['game','lineup','break','veto','results','scene_custom']) {
    const settings={broadcast:{...defaults.broadcast,scene}};
    assert.equal(resolveNodeVisibility('watermark',context({settings})),scene==='game',scene);
    assert.equal(resolveNodeVisibility('watermark',context({settings:{...settings,canvas:{...canvasDefaults,nodes:{watermark:{logic:rule(state('always'))}}}}})),true,'explicit show: '+scene);
    assert.equal(resolveNodeVisibility('watermark',context({settings:{...settings,canvas:{...canvasDefaults,nodes:{watermark:{logic:rule(state('always'),'hide','hide')}}}}})),false,'explicit hide: '+scene);
  }
});

test('the default technical-pause HUD keeps pause semantics and only replaces pauses without a confirmed side', () => {
  for (const enabled of [false, true]) for (const phase of ['paused', 'technical', 'technical_timeout', 'timeout_technical', 'timeout', 'timeout_ct', 'timeout_t', 'live', 'freezetime']) {
    const ctx = context({ settings: { broadcast: { ...defaults.broadcast, technicalPauseDefaultUI: enabled } }, match: { phase } });
    const pause = ['paused', 'technical', 'technical_timeout', 'timeout_technical', 'timeout', 'timeout_ct', 'timeout_t'].includes(phase);
    const replacement = enabled && pause && !['timeout_ct', 'timeout_t'].includes(phase);
    assert.equal(ctx.state.timeout, pause, phase);
    assert.equal(ctx.state.defaultTechnicalPause, replacement, phase);
    assert.equal(resolveNodeVisibility('timeout', ctx), pause && !replacement, phase);
    for (const id of ['scoreboard', 'radar', 'rosterLeft', 'rosterRight', 'focus', 'series']) assert.equal(resolveNodeVisibility(id, ctx), !pause || replacement, id + ': ' + phase);
    assert.equal(resolveNodeVisibility('round', { ...ctx, state: { ...ctx.state, roundOver: true } }), !pause, phase);
  }
  const hidden = context({ settings: { broadcast: { ...defaults.broadcast, technicalPauseDefaultUI: true }, visible: { ...defaults.visible, scoreboard: false } }, match: { phase: 'paused' } });
  assert.equal(resolveNodeVisibility('scoreboard', hidden), false);
  for (const scene of ['lineup', 'veto', 'results']) {
    const ctx = context({ settings: { broadcast: { ...defaults.broadcast, technicalPauseDefaultUI: true, scene } }, match: { phase: 'paused' } });
    assert.equal(resolveNodeVisibility('scoreboard', ctx), false, scene);
    assert.equal(resolveNodeVisibility('timeout', ctx), false, scene);
  }
});

test('technical pauses from live GSI and demo activate pause-only canvas nodes', () => {
  const live = normalizeGsi({
    map: { name: 'de_mirage', phase: 'live' },
    round: { phase: 'live' },
    phase_countdowns: { phase: 'paused', phase_ends_in: '0' },
  });
  const pauseOnly = {
    ...canvasDefaults,
    nodes: { 'timeout.label': { logic: rule(state('technical')) } },
  };
  for (const match of [live, demoFrame(1, 'technical'), { phase: 'technical' }]) {
    const paused = context({ match, settings: { canvas: pauseOnly } });
    assert.equal(paused.state.timeout, true);
    assert.equal(paused.state.technical, true);
    assert.equal(paused.state.pauseSideCT, false);
    assert.equal(paused.state.pauseSideT, false);
    assert.equal(resolveNodeVisibility('timeout', paused), true);
    assert.equal(resolveNodeVisibility('timeout.label', paused), true);
    for (const id of ['scoreboard', 'radar', 'rosterLeft', 'rosterRight', 'focus', 'series', 'round']) {
      assert.equal(resolveNodeVisibility(id, paused), false, id);
    }
  }
  for (const [phase, ct, t] of [['timeout_ct', true, false], ['timeout_t', false, true]]) {
    const paused = context({ match: { phase } });
    assert.equal(paused.state.timeout, true);
    assert.equal(paused.state.technical, false);
    assert.equal(paused.state.pauseSideCT, ct);
    assert.equal(paused.state.pauseSideT, t);
    assert.equal(resolveNodeVisibility('timeout', paused), true);
  }
  const generic = context({ match: { phase: 'timeout' } });
  assert.equal(generic.state.timeout, true);
  assert.equal(generic.state.technical, false);
  assert.equal(resolveNodeVisibility('timeout', generic), true);
  const match = { phase: 'paused' };
  assert.equal(resolveNodeVisibility('timeout', context({ match, layer: 'announcement' })), true);
  for (const patch of [
    { layer: 'hud' },
    { status: { connected: false } },
    { settings: { visible: { ...defaults.visible, announcement: false } } },
    { settings: { broadcast: { ...defaults.broadcast, scene: 'veto' } } },
  ]) {
    assert.equal(resolveNodeVisibility('timeout', context({ match, ...patch })), false);
  }
  for (const phase of ['freezetime', 'live', 'over', 'gameover']) {
    const resumed = context({ match: { phase } });
    assert.equal(resumed.state.timeout, false);
    assert.equal(resolveNodeVisibility('timeout', resumed), false);
    assert.equal(resolveNodeVisibility('scoreboard', resumed), true);
  }
});

test('GG and final round outcome use explicit gameover or regulation/overtime clinch without mistaking a tied overtime half', () => {
  const check = (ct, t, expected, overtimeHalf = 3) => {
    const ctx = context({ settings: { broadcast: { ...defaults.broadcast, showGG: true }, matchRules: { ...defaults.matchRules, regulationHalf: 12, overtimeHalf } }, match: { score: { CT: ct, T: t }, winner: ct > t ? 'CT' : 'T', roundState: 'over' } });
    assert.equal(ctx.state.gameOver, expected, `${ct}:${t}`); assert.equal(ctx.state.matchWin, expected);
    assert.equal(resolveNodeVisibility('scoreboard.gg', ctx), expected);
  };
  for (const [ct, t, expected] of [[12, 11, false], [13, 11, true], [12, 12, false], [13, 12, false], [15, 14, false], [16, 14, true], [16, 15, false], [19, 17, true], [19, 18, false]]) check(ct, t, expected);
  check(15, 13, true, 2);
  const raw = context({ gsi: { map: { phase: 'gameover' } }, match: { roundState: 'live', score: { CT: 8, T: 9 } } });
  assert.equal(raw.state.gameOver, true); assert.equal(canvasMatchOutcome(raw.settings, raw.match, raw.gsi).winner, 'T');
  assert.equal(resolveNodeVisibility('scoreboard.gg', context({ settings: { broadcast: { ...defaults.broadcast, showGG: false } }, match: { mapPhase: 'gameover' } })), false);
});
