import { canvasAncestors, canvasDeleted, canvasLocked, canvasSelectionRoots, getCanvasCatalog, getCanvasNodeMap, getCanvasDefaultZ, getCanvasStackScope, validateCanvas } from './canvas-layout.mjs';

const priority = (config, id) => config.nodes?.[id]?.z ?? getCanvasDefaultZ(id);
const owns = (group, id) => group.nodes.includes(id);
const folderFor = (config, id) => config.groups.find(group => owns(group, id));
function cleanSelection(config, ids) {
  if (!Array.isArray(ids)) throw new Error('请选择图层。');
  return canvasSelectionRoots(ids, config).filter(id => !canvasDeleted(config, id));
}
/** Single source of visual priority. Top-first units; folders are indivisible. @param {any} config @param {string|null} parent */
export function canvasLayerUnits(config, parent = null) {
  const catalog = getCanvasCatalog(config), indexes = new Map(catalog.map((entry,index)=>[entry.id,index]));
  const siblings = catalog.filter(entry=>entry.parent===parent), claimed=new Set(), units=[];
  for(const group of config.groups||[]) {
    const nodes=group.nodes.filter(id=>siblings.some(entry=>entry.id===id)&&!claimed.has(id)); if(!nodes.length)continue;
    nodes.forEach(id=>claimed.add(id)); nodes.sort((a,b)=>priority(config,b)-priority(config,a)||(indexes.get(b)-indexes.get(a)));
    units.push({kind:'group',id:group.id,z:group.z??Math.max(...nodes.map(id=>priority(config,id))),nodes,index:Math.max(...nodes.map(id=>indexes.get(id))),legacy:new Set(group.nodes.map(id=>(catalog.find(entry=>entry.id===id)?.parent??'$stage')+'|'+getCanvasStackScope(id))).size>1});
  }
  for(const entry of siblings)if(!claimed.has(entry.id))units.push({kind:'node',id:entry.id,z:priority(config,entry.id),nodes:[entry.id],index:indexes.get(entry.id),legacy:false});
  return units.sort((a,b)=>b.z-a.z||b.index-a.index);
}
/** Top-first real node IDs, with every folder's members contiguous. @param {any} config @param {string|null} parent */
export function canvasLayerEffectiveOrder(config,parent=null){return canvasLayerUnits(config,parent).flatMap(unit=>unit.nodes);}
/** @param {any} config @param {string|null} parent */
export function canvasLayerOrder(config,parent=null){return canvasLayerEffectiveOrder(config,parent);}
function sameParent(config,ids){const map=getCanvasNodeMap(config),parents=new Set(ids.map(id=>map[id]?.parent));if(parents.size!==1)throw new Error('请选择同一父层的图层。分组不会改变元素的位置或父子关系。');if(new Set(ids.map(getCanvasStackScope)).size!==1)throw new Error('这些图层位于不同绘制区域，请选择整个上级模块进行分组或排序。');return map[ids[0]].parent;}
function groupById(config,id){const group=config.groups.find(entry=>entry.id===id);if(!group)throw new Error('这个分组已不存在。');return group;}
function mutable(config,ids){if(ids.some(id=>canvasLocked(config,id)))throw new Error('请先解锁要移动的图层。');}
function setUnitOrder(config,units){units.forEach((unit,index)=>{const z=units.length-index-1;if(unit.kind==='group')groupById(config,unit.id).z=z;else config.nodes[unit.id]={...config.nodes[unit.id],z};});}
function reposition(order,moving,targets,placement){const block=order.filter(entry=>moving(entry)),rest=order.filter(entry=>!moving(entry)),anchors=rest.filter(targets);if(!block.length||!anchors.length)return order;const at=placement==='before'?rest.indexOf(anchors[0]):rest.indexOf(anchors.at(-1))+1;rest.splice(at,0,...block);return rest;}
/** Reorder members within a folder, or ungrouped sibling units. @param {any} input @param {string[]} ids @param {string[]} targetIds */
export function reorderCanvasLayers(input,ids,targetIds,placement='before'){
  const config=validateCanvas(input),moving=cleanSelection(config,ids),targets=cleanSelection(config,targetIds).filter(id=>!moving.includes(id));if(!moving.length||!targets.length)return config;
  if(!['before','after'].includes(placement))throw new Error('请选择插入图层的上方或下方。');mutable(config,moving);
  const parent=sameParent(config,[...moving,...targets]),folder=folderFor(config,moving[0]);
  if(folder&&moving.every(id=>owns(folder,id))&&targets.every(id=>owns(folder,id))){
    const order=canvasLayerEffectiveOrder(config,parent).filter(id=>owns(folder,id));const next=reposition(order,id=>moving.includes(id),id=>targets.includes(id),placement);next.forEach((id,index)=>config.nodes[id]={...config.nodes[id],z:next.length-index-1});
  }else{
    if(moving.some(id=>folderFor(config,id)))throw new Error('请先移出分组，或拖动文件夹来调整整组顺序。');
    const units=canvasLayerUnits(config,parent),next=reposition(units,unit=>unit.kind==='node'&&moving.includes(unit.id),unit=>unit.nodes.some(id=>targets.includes(id)),placement);setUnitOrder(config,next);
  }return validateCanvas(config);
}
/** Move an entire folder above/below another unit, retaining its internal order. @param {any} input */
export function reorderCanvasGroup(input,groupId,targetIds,placement='before'){
  const config=validateCanvas(input),group=groupById(config,groupId);mutable(config,group.nodes);const parent=sameParent(config,[...group.nodes,...targetIds]);
  const units=canvasLayerUnits(config,parent),next=reposition(units,unit=>unit.kind==='group'&&unit.id===groupId,unit=>unit.nodes.some(id=>targetIds.includes(id)),placement);setUnitOrder(config,next);return validateCanvas(config);
}
// 新组沿用成员中的最高层级；只调整排序，不改变原来的父层。
export function createCanvasLayerGroup(input,ids,name='新建分组'){
  const config=validateCanvas(input),members=cleanSelection(config,ids);if(!members.length)throw new Error('请先选择一个或多个图层，再新建分组。');sameParent(config,members);
  if(config.groups.length>=50)throw new Error('最多可创建 50 个分组。');
  const z=Math.max(...members.map(id=>{const group=folderFor(config,id);return group?.z??priority(config,id)}));
  const id='group_'+(globalThis.crypto?.randomUUID?.()||`${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`);
  config.groups=config.groups.map(group=>({...group,nodes:group.nodes.filter(node=>!members.includes(node))})).filter(group=>group.nodes.length);config.groups.push({id,name,z,nodes:members});
  return {config:validateCanvas(config),groupId:id};
}
export function renameCanvasLayerGroup(input,id,name){const config=validateCanvas(input);groupById(config,id).name=name;return validateCanvas(config);}
// 先把原分组位置展开成普通图层，再重排，避免解组后跳层。
export function dissolveCanvasLayerGroup(input,id){const config=validateCanvas(input),group=groupById(config,id),map=getCanvasNodeMap(config),parents=[...new Set(group.nodes.map(node=>map[node].parent))],orders=parents.map(parent=>canvasLayerUnits(config,parent).flatMap(unit=>unit.kind==='group'&&unit.id===id?unit.nodes.map(node=>({kind:'node',id:node,nodes:[node]})):[unit]));config.groups=config.groups.filter(group=>group.id!==id);for(const expanded of orders)setUnitOrder(config,expanded);return validateCanvas(config);}
/** Membership changes never change native parents or coordinates. @param {any} input @param {string[]} ids @param {string|null} groupId */
export function moveCanvasLayersToGroup(input,ids,groupId=null){
  const config=validateCanvas(input),members=cleanSelection(config,ids);if(!members.length)return config;mutable(config,members);
  const target=groupId===null?null:groupById(config,groupId);sameParent(config,[...members,...(target?.nodes||[])]);
  if(members.every(id=>(folderFor(config,id)?.id??null)===groupId))return config;
  const sourceZ=new Map(members.map(id=>{const old=folderFor(config,id);return[id,old?.z??priority(config,id)]}));
  const existingOrder=target?canvasLayerEffectiveOrder(config,sameParent(config,target.nodes)).filter(id=>target.nodes.includes(id)&&!members.includes(id)):[];
  for(const group of config.groups)group.nodes=group.nodes.filter(id=>!members.includes(id));
  if(target){target.nodes=canvasSelectionRoots([...existingOrder,...members],config);target.nodes.forEach((id,index)=>config.nodes[id]={...config.nodes[id],z:target.nodes.length-index-1});}
  else for(const id of members)config.nodes[id]={...config.nodes[id],z:sourceZ.get(id)};
  config.groups=config.groups.filter(group=>group.nodes.length);return validateCanvas(config);
}
/** @param {any} config */
export function canvasLayerPaintKey(config,id){const map=getCanvasNodeMap(config);return [...canvasAncestors(id,config).reverse(),id].map(key=>canvasLayerEffectiveOrder(config,map[key].parent).indexOf(key));}
