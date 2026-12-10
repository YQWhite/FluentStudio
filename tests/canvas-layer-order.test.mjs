import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasDefaults, validateCanvas } from '../shared/canvas-layout.mjs';
import { canvasLayerOrder, canvasLayerUnits, canvasLayerEffectiveOrder, reorderCanvasGroup, reorderCanvasLayers, createCanvasLayerGroup, renameCanvasLayerGroup, dissolveCanvasLayerGroup, moveCanvasLayersToGroup } from '../shared/canvas-layer-order.mjs';

test('Layer order follows explicit priority then default paint order without changing input', () => {
  const source = {...structuredClone(canvasDefaults),nodes:{scoreboard:{z:10},radar:{z:20},focus:{z:5}}};
  const original=structuredClone(source);
  assert.ok(canvasLayerOrder(source).indexOf('radar')<canvasLayerOrder(source).indexOf('scoreboard'));
  const next=reorderCanvasLayers(source,['scoreboard'],['radar'],'before');
  assert.ok(next.nodes.scoreboard.z>next.nodes.radar.z);assert.ok(Object.values(next.nodes).some(node=>node.z===0));assert.deepEqual(source,original);assert.equal(next.nodes.scoreboard.x,undefined);
});
test('Dragging a same-parent block preserves member order and all other sibling relationships', () => {
  const source = { ...structuredClone(canvasDefaults), nodes: { 'scoreboard.logoA': { x: .1, z: 1 }, 'scoreboard.logoB': { z: 2 }, 'scoreboard.scoreA': { z: 3 } } };
  const before = canvasLayerOrder(source, 'scoreboard.main'), next = reorderCanvasLayers(source, ['scoreboard.logoA','scoreboard.logoB'], ['scoreboard.scoreA'], 'before');
  const after = canvasLayerOrder(next, 'scoreboard.main'); assert.ok(after.indexOf('scoreboard.logoB')<after.indexOf('scoreboard.logoA')); assert.ok(after.indexOf('scoreboard.logoA')<after.indexOf('scoreboard.scoreA'));
  assert.equal(next.nodes['scoreboard.logoA'].x, .1);
  assert.deepEqual(after.filter(id => !['scoreboard.logoA','scoreboard.logoB'].includes(id)), before.filter(id => !['scoreboard.logoA','scoreboard.logoB'].includes(id)));
});
test('Different parents and locked layers cannot be accidentally reparented or reordered', () => {
  assert.throws(() => reorderCanvasLayers(canvasDefaults, ['scoreboard.stage'], ['radar'], 'before'), /同一父层/);
  assert.throws(() => reorderCanvasLayers({ ...canvasDefaults, nodes: { scoreboard: { locked: true } } }, ['scoreboard'], ['radar']), /解锁/);
});
test('Logical groups support exclusive transfer, rename, dissolve and remove without transforms', () => {
  const a = createCanvasLayerGroup(canvasDefaults, ['scoreboard','scoreboard.stage','radar'], '转播层');
  assert.deepEqual(a.config.groups[0].nodes, ['scoreboard','radar']); assert.deepEqual(a.config.nodes, {}); assert.equal(typeof a.config.groups[0].z,'number');
  const b = createCanvasLayerGroup(a.config, ['focus'], '选手');
  const moved = moveCanvasLayersToGroup(b.config, ['radar'], b.groupId);
  assert.deepEqual(moved.groups.find(group => group.id === a.groupId).nodes, ['scoreboard']);
  assert.deepEqual(moved.groups.find(group => group.id === b.groupId).nodes, ['focus','radar']);
  const renamed = renameCanvasLayerGroup(moved, b.groupId, '人物与地图'); assert.equal(renamed.groups[1].name, '人物与地图');
  const removed = moveCanvasLayersToGroup(renamed, ['radar']); assert.deepEqual(removed.groups[1].nodes, ['focus']);
  assert.equal(dissolveCanvasLayerGroup(removed, b.groupId).groups.length, 1); assert.equal(removed.nodes.radar.x,undefined);
  assert.deepEqual(validateCanvas(JSON.parse(JSON.stringify(removed))), removed);
});
test('Group operations reject invalid/nested IDs and discard empty folders compatibly', () => {
  const a = createCanvasLayerGroup(canvasDefaults, ['scoreboard']);
  assert.throws(() => moveCanvasLayersToGroup(a.config, ['radar'], '__proto__'), /不存在/);
  assert.throws(() => renameCanvasLayerGroup(a.config, a.groupId, ''), /分组无效/);
  const removed = moveCanvasLayersToGroup(a.config, ['scoreboard']); assert.equal(removed.groups.length, 0);
  assert.throws(() => createCanvasLayerGroup(canvasDefaults, ['group_nonexistent']), /请先选择/);
});

test('A folder is one external priority; outsiders never interleave its members',()=>{
  const source={...structuredClone(canvasDefaults),nodes:{scoreboard:{z:30},radar:{z:10},focus:{z:20}}};
  const a=createCanvasLayerGroup(source,['scoreboard','radar'],'整体');
  const order=canvasLayerEffectiveOrder(a.config);assert.equal(order.indexOf('radar'),order.indexOf('scoreboard')+1);
  const below=reorderCanvasGroup(a.config,a.groupId,['focus'],'after');const next=canvasLayerEffectiveOrder(below);assert.ok(next.indexOf('focus')<next.indexOf('scoreboard'));assert.equal(next.indexOf('radar'),next.indexOf('scoreboard')+1);
  assert.equal(canvasLayerUnits(below).find(unit=>unit.id===a.groupId).nodes.length,2);

  assert.throws(()=>createCanvasLayerGroup(canvasDefaults,['radar','scoreboard.stage']),/同一父层/);
});
test('Legacy mixed-parent groups are represented in separate original parents',()=>{
  const legacy={...structuredClone(canvasDefaults),groups:[{id:'old',name:'旧组',nodes:['radar','scoreboard.stage']}]};
  assert.equal(canvasLayerUnits(legacy).find(unit=>unit.id==='old').legacy,true);assert.deepEqual(canvasLayerUnits(legacy,'scoreboard').find(unit=>unit.id==='old').nodes,['scoreboard.stage']);
});

test('Groups reject cross-scope siblings instead of promising impossible atomic paint',()=>{assert.throws(()=>createCanvasLayerGroup(canvasDefaults,['scoreboard.event','scoreboard.main']),/不同绘制区域/);const legacy={...structuredClone(canvasDefaults),groups:[{id:'mixed',name:'旧组',nodes:['scoreboard.event','scoreboard.main']}]};assert.equal(canvasLayerUnits(legacy,'scoreboard').find(unit=>unit.id==='mixed').legacy,true);assert.equal(dissolveCanvasLayerGroup(legacy,'mixed').groups.length,0);});
