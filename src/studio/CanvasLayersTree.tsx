import { Input } from '@/components/ui/input';
import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, Folder, FolderMinus, FolderOpen, FolderPlus, GripVertical, LockKeyhole, Pencil, RotateCcw, UnlockKeyhole } from 'lucide-react';
import { canvasAncestors, canvasDeleted, canvasKindLabels, canvasLocked, canvasSelectionRoots, getCanvasCatalog, getCanvasStackScope } from '../../shared/canvas-layout.mjs';
import { canvasLayerOrder, canvasLayerUnits, createCanvasLayerGroup, dissolveCanvasLayerGroup, moveCanvasLayersToGroup, renameCanvasLayerGroup, reorderCanvasGroup, reorderCanvasLayers } from '../../shared/canvas-layer-order.mjs';
import '../styles/canvas-layers-tree.css';

type Config = { version: 1; nodes: Record<string, any>; groups: { id: string; name: string; nodes: string[]; z?: number }[]; elements: any[] };
type Entry = ReturnType<typeof getCanvasCatalog>[number];
type Payload = { kind: 'nodes'; ids: string[] } | { kind: 'group'; id: string };
const mime = 'application/x-fluent-canvas-layer';
function GroupPriority({ name, value, onSave }: { name: string; value: number; onSave: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value)); useEffect(() => setDraft(String(value)), [value]);
  function commit() { const next = Number(draft); if (!draft.trim() || !Number.isSafeInteger(next) || Math.abs(next) > 10000) { setDraft(String(value)); return; } if (next !== value) onSave(next); }
  return <label>整体层级<Input type="number" aria-label={`分组 ${name} 整体层级`} min={-10000} max={10000} step={1} value={draft} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') event.currentTarget.blur(); }}/></label>;
}
export default function CanvasLayersTree({ config, selection, expanded, filtered, showDeleted, previewDocument, matches, available, onChange, onSelection, onChoose, onExpand, onContextMenu, onMessage }: {
  config: Config; selection: string[]; expanded: Set<string>; filtered: boolean; showDeleted: boolean; previewDocument?: Document | null;
  matches: (entry: Entry) => boolean; available: (id: string) => boolean; onChange: (next: Config) => void; onSelection: (ids: string[]) => void;
  onChoose: (id: string, multiple: boolean) => void; onExpand: (id: string) => void;
  onContextMenu: (id: string, x: number, y: number) => void; onMessage: (text: string) => void;
}) {
  const catalog = useMemo(() => getCanvasCatalog(config), [config]), map = useMemo(() => new Map(catalog.map(entry => [entry.id, entry])), [catalog]);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState(''), [name, setName] = useState(''), [dragging, setDragging] = useState(false), [drop, setDrop] = useState('');
  useEffect(() => { setFolded(previous => { const next = new Set(previous); for (const group of config.groups) if (group.nodes.some(id => selection.some(selected => selected === id || canvasAncestors(selected, config).includes(id)))) next.delete(group.id); return next.size === previous.size ? previous : next; }); }, [selection]);
  function apply(action: () => Config) { try { const next = action(); if (JSON.stringify(next) !== JSON.stringify(config)) onChange(next); setDrop(''); } catch (issue) { onMessage(issue instanceof Error ? issue.message : '图层操作失败，请重试。'); } }
  function begin(event: DragEvent, payload: Payload) { event.stopPropagation(); event.dataTransfer.setData(mime, JSON.stringify(payload)); event.dataTransfer.effectAllowed = 'move'; setDragging(true); }
  function read(event: DragEvent): Payload | null { try { const value = JSON.parse(event.dataTransfer.getData(mime)); return value.kind === 'group' && typeof value.id === 'string' || value.kind === 'nodes' && Array.isArray(value.ids) ? value : null; } catch { return null; } }
  function ids(payload: Payload) { return payload.kind === 'nodes' ? payload.ids : config.groups.find(group => group.id === payload.id)?.nodes || []; }
  function over(event: DragEvent, key: string) { if (!event.dataTransfer.types.includes(mime)) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDrop(key); }
  function finish() { setDragging(false); setDrop(''); }
  function createGroup() {
    try { const next = createCanvasLayerGroup(config, selection); onChange(next.config as Config); setRenaming(next.groupId); setName('新建分组'); setFolded(previous => { const value = new Set(previous); value.delete(next.groupId); return value; }); }
    catch (issue) { onMessage(issue instanceof Error ? issue.message : '无法新建分组。'); }
  }
  function rename(id: string) { const group = config.groups.find(entry => entry.id === id); if (!group) return; setRenaming(id); setName(group.name); }
  function commitName(id: string) { if (!name.trim()) { onMessage('分组名称不能为空。'); return; } apply(() => renameCanvasLayerGroup(config, id, name.trim()) as Config); setRenaming(''); }
  // 筛选时保留命中图层的祖先，并展开路径以显示匹配的子层。
  function row(entry: Entry, depth = 0, folder?: string): React.ReactNode {
    const deleted = canvasDeleted(config, entry.id); if (deleted && !showDeleted) return null;
    if (filtered && !matches(entry) && !catalog.some(child => canvasAncestors(child.id, config).includes(entry.id) && matches(child))) return null;
    const children = canvasLayerOrder(config, entry.id), locked = canvasLocked(config, entry.id), item = config.nodes[entry.id] || {};
    const selected = selection.includes(entry.id), isAvailable = available(entry.id);
    return <div key={entry.id} className="canvas-tree-node">
      <div className={`canvas-layer-row ${selected ? 'selected' : ''} ${!isAvailable ? 'unavailable' : ''} ${deleted ? 'deleted' : ''} ${drop.startsWith(entry.id + ':') ? 'layer-drop-' + drop.split(':').at(-1) : ''}`} data-layer-id={entry.id} data-layer-kind={entry.kind} data-layer-source={entry.source} data-layer-deleted={deleted} style={{ paddingLeft: 7 + depth * 13 }} draggable={!locked && !deleted}
        onDragStart={event => { const moving = selected ? canvasSelectionRoots(selection, config) : [entry.id]; if (moving.some(id => canvasLocked(config, id))) { event.preventDefault(); onMessage('请先解锁要移动的图层。'); return; } begin(event, { kind: 'nodes', ids: moving }); }} onDragEnd={finish}
        onDragOver={event => { const rect = event.currentTarget.getBoundingClientRect(); over(event, entry.id + ':' + (event.clientY < rect.y + rect.height / 2 ? 'before' : 'after')); }}
        onDrop={event => { event.preventDefault(); event.stopPropagation(); const payload = read(event); if (!payload) return; const rect = event.currentTarget.getBoundingClientRect(), side = event.clientY < rect.y + rect.height / 2 ? 'before' : 'after'; apply(() => { if (payload.kind === 'group') return reorderCanvasGroup(config, payload.id, [entry.id], side) as Config; const joined = moveCanvasLayersToGroup(config, ids(payload), folder || null); return reorderCanvasLayers(joined, ids(payload), [entry.id], side) as Config; }); finish(); }}
        onContextMenu={event => { event.preventDefault(); onContextMenu(entry.id, event.clientX, event.clientY); }}>
        <button type="button" className="canvas-layer-expand" aria-label={`${expanded.has(entry.id) ? '折叠' : '展开'} ${entry.name}`} disabled={!children.length} onClick={() => onExpand(entry.id)}>{children.length ? expanded.has(entry.id) || filtered ? <ChevronDown size={12}/> : <ChevronRight size={12}/> : <GripVertical size={10}/>}</button>
        <button type="button" className="canvas-layer-name" title={`${entry.name} (${entry.id})\n${entry.description}`} onClick={event => onChoose(entry.id, event.shiftKey || event.ctrlKey || event.metaKey)}>{entry.name}</button>
        <span className="canvas-kind-badge">{canvasKindLabels[entry.kind as keyof typeof canvasKindLabels] || entry.kind}</span>
        {folder && <button type="button" className="canvas-group-remove-member" aria-label={`将 ${entry.name} 移出分组`} title="移出分组" onClick={() => apply(() => moveCanvasLayersToGroup(config, [entry.id]) as Config)}><FolderMinus size={11}/></button>}
        {deleted ? <button type="button" aria-label={`恢复 ${entry.name}`} onClick={() => { const next = structuredClone(config); for (const id of [entry.id, ...canvasAncestors(entry.id, config)]) if (next.nodes[id]) delete next.nodes[id].deleted; onChange(next); }}><RotateCcw size={12}/></button> : <button type="button" aria-label={`${item.hidden ? '显示' : '隐藏'} ${entry.name}`} onClick={() => onChange({ ...config, nodes: { ...config.nodes, [entry.id]: { ...item, hidden: !item.hidden } } })}>{item.hidden ? <EyeOff size={12}/> : <Eye size={12}/>}</button>}
        <button type="button" aria-label={`${item.locked ? '解锁' : '锁定'} ${entry.name}`} onClick={() => onChange({ ...config, nodes: { ...config.nodes, [entry.id]: { ...item, locked: !item.locked } } })}>{locked ? <LockKeyhole size={12}/> : <UnlockKeyhole size={12}/>}</button>
      </div>
      {(expanded.has(entry.id) || filtered) && renderUnits(entry.id, depth + 1)}
    </div>;
  }
  // 拖到分组中部会加入图层，上下沿用于重排。分组只能整体重排，不能嵌套。
  function groupRow(group: Config['groups'][number], orderedMembers: string[], depth: number) {
    const members = orderedMembers.filter(id => map.has(id) && (showDeleted || !canvasDeleted(config, id)));
    if (!members.length || filtered && !members.some(id => matches(map.get(id)!) || catalog.some(child => canvasAncestors(child.id, config).includes(id) && matches(child)))) return null;
    const collapsed = folded.has(group.id) && !filtered;
    return <section key={group.id} className="canvas-layer-folder" data-layer-group-id={group.id} style={{marginLeft: depth * 8}}>
      <div className={`canvas-folder-row ${drop.startsWith(group.id + ':') ? 'layer-drop-' + drop.split(':').at(-1) : ''}`} draggable={!group.nodes.some(id => canvasLocked(config, id)) && renaming !== group.id}
        onDragStart={event => { if ((event.target as HTMLElement).closest('input')) { event.preventDefault(); return; } begin(event, { kind: 'group', id: group.id }); }} onDragEnd={finish}
        onDragOver={event => { const rect = event.currentTarget.getBoundingClientRect(), ratio = (event.clientY - rect.y) / rect.height; over(event, group.id + ':' + (ratio < .23 ? 'before' : ratio > .77 ? 'after' : 'inside')); }}
        onDrop={event => { event.preventDefault(); event.stopPropagation(); const payload = read(event); if (!payload) return; const rect = event.currentTarget.getBoundingClientRect(), ratio = (event.clientY - rect.y) / rect.height; if (ratio >= .23 && ratio <= .77) { if (payload.kind === 'group') onMessage('分组不能嵌套。拖到文件夹上沿或下沿可调整整体顺序。'); else { apply(() => moveCanvasLayersToGroup(config, ids(payload), group.id) as Config); setFolded(previous => { const next = new Set(previous); next.delete(group.id); return next; }); } } else apply(() => payload.kind === 'group' ? reorderCanvasGroup(config, payload.id, group.nodes, ratio < .23 ? 'before' : 'after') as Config : reorderCanvasLayers(moveCanvasLayersToGroup(config, ids(payload)), ids(payload), group.nodes, ratio < .23 ? 'before' : 'after') as Config); finish(); }}>
        <button type="button" aria-label={`${collapsed ? '展开' : '折叠'}分组 ${group.name}`} onClick={() => setFolded(previous => { const next = new Set(previous); next.has(group.id) ? next.delete(group.id) : next.add(group.id); return next; })}>{collapsed ? <ChevronRight size={12}/> : <ChevronDown size={12}/>}</button>
        {collapsed ? <Folder size={14}/> : <FolderOpen size={14}/>}
        {renaming === group.id ? <Input autoFocus aria-label="分组名称" maxLength={60} value={name} onChange={event => setName(event.target.value)} onFocus={event => event.currentTarget.select()} onBlur={() => commitName(group.id)} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') commitName(group.id); if (event.key === 'Escape') setRenaming(''); }}/> : <button type="button" className="canvas-folder-name" onDoubleClick={() => rename(group.id)} onClick={() => onSelection(group.nodes)}>{group.name}<small>{members.length}</small></button>}
        <button type="button" aria-label={`重命名分组 ${group.name}`} title="重命名分组" onClick={() => rename(group.id)}><Pencil size={11}/></button>
        <button type="button" aria-label={`解散 ${group.name}`} title="解散分组，保留全部图层" onClick={() => apply(() => dissolveCanvasLayerGroup(config, group.id) as Config)}><FolderMinus size={12}/></button>
      </div>
      {!collapsed && <div className="canvas-folder-priority"><GroupPriority name={group.name} value={group.z ?? canvasLayerUnits(config, map.get(members[0])?.parent ?? null).find(unit => unit.id === group.id)?.z ?? 0} onSave={z => apply(() => ({ ...config, groups: config.groups.map(entry => entry.id === group.id ? { ...entry, z } : entry) }))}/><small>组内从上到下显示</small></div>}
      {new Set(group.nodes.map(id => (map.get(id)?.parent ?? '$stage')+'|'+getCanvasStackScope(id))).size > 1 && <small className="canvas-group-legacy">旧分组跨绘制区域，无法保证整体遮挡；请解散后按同级模块重新分组。</small>}{!collapsed && members.map(id => row(map.get(id)!, depth + 1, group.id))}
    </section>;
  }
  function renderUnits(parent: string|null, depth = 0): React.ReactNode { return canvasLayerUnits(config, parent).map(unit => unit.kind === 'group' ? groupRow(config.groups.find(group => group.id === unit.id)!, unit.nodes, depth) : row(map.get(unit.id)!, depth)); }
  return <div className={`canvas-layers-organizer ${dragging ? 'dragging' : ''}`}>
    <div className="canvas-layer-group-toolbar"><button type="button" aria-label="新建分组" disabled={!selection.length} onClick={createGroup}><FolderPlus size={13}/>新建分组</button><small>{selection.length ? `已选 ${selection.length} 项 · 拖动排序` : 'Shift / Ctrl 多选'}</small></div>
    <div className="canvas-layer-tree">{renderUnits(null)}</div>
    {!!config.groups.length && <div className={`canvas-group-out-zone ${drop === 'outside' ? 'active' : ''}`} data-layer-group-out onDragOver={event => over(event, 'outside')} onDrop={event => { event.preventDefault(); const payload = read(event); if (payload?.kind === 'nodes') apply(() => moveCanvasLayersToGroup(config, payload.ids) as Config); finish(); }}><FolderMinus size={12}/>拖到这里移出分组</div>}
  </div>;
}
