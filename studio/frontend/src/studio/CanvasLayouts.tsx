import { Input } from '@/components/ui/input';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, ChevronDown, ChevronUp, Download, FolderPlus, Layers3, Play, Save, Trash2, Upload } from 'lucide-react';
import type { Settings } from '../types';
import { api } from '../state/store';
import '../styles/canvas-layouts.css';

export interface WorkCopy { token: string; userId: string | null; workspaceId: string | null; generation: string | number | null; switching: boolean }
export interface LayoutCollection {
  workCopy?: WorkCopy;
  version: number;
  activeId: string;
  items: { id: string; name: string; configuration: Partial<Settings>; createdAt: number; updatedAt: number; revision?: string }[];
}
interface Props {
  library: LayoutCollection;
  editingId: string;
  dirty: boolean;
  busy: boolean;
  onLibrary: (next: LayoutCollection) => void;
  onEdit: (id: string) => void;
  onMessage: (text: string) => void;
}
async function responseError(response: Response) {
  const data = await response.json().catch(() => null);
  return new Error(data?.error || `操作未完成（${response.status}），请重试。`);
}
export default function CanvasLayouts({ library, editingId, dirty, busy, onLibrary, onEdit, onMessage }: Props) {
  const [collapsed, setCollapsed] = useState(false), [working, setWorking] = useState(false);
  const [newName, setNewName] = useState(''), [rename, setRename] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState(''), [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const editing = library.items.find((item) => item.id === editingId);
  const locked = busy || working, blocked = locked || dirty;
  useEffect(() => { setRename(editing?.name || ''); }, [editingId, editing?.name]);
  useEffect(() => { setSelected((previous) => new Set([...previous].filter((id) => library.items.some((item) => item.id === id)))); }, [library.items]);
  function tell(text: string, error = false) { setNotice(text); setFailed(error); onMessage(text); }
  // 库操作可能刷新当前方案，有未保存草稿时先拦下操作。
  async function perform(action: () => Promise<void>) {
    if (dirty) { tell('请先保存或取消当前修改，再管理布局。', true); return; }
    if (locked) return;
    setWorking(true); setNotice(''); setFailed(false);
    try { await action(); } catch (error) { tell(error instanceof Error ? error.message : '布局操作失败，请重试。', true); }
    finally { setWorking(false); }
  }
  async function create(event: FormEvent) {
    event.preventDefault();
    if (!newName.trim()) return;
    await perform(async () => {
      const result = await api<LayoutCollection & { createdId?: string }>('layouts', 'POST', { name: newName.trim(), sourceId: editingId, expectedWorkCopy: library.workCopy?.token });
      onLibrary(result); setNewName('');
      const id = result.createdId || result.items.at(-1)?.id;
      if (id) onEdit(id);
      tell('已创建新布局。当前节目画面继续使用原有布局。');
    });
  }
  async function renameCurrent(event: FormEvent) {
    event.preventDefault(); if (!editing || !rename.trim()) return;
    await perform(async () => { onLibrary(await api<LayoutCollection>(`layouts/${encodeURIComponent(editingId)}/save`, 'POST', { name: rename.trim(), expectedWorkCopy: library.workCopy?.token, expectedRevision: editing?.revision })); tell('布局名称已更新。'); });
  }
  async function activate() {
    await perform(async () => { onLibrary(await api<LayoutCollection>(`layouts/${encodeURIComponent(editingId)}/activate`, 'POST', { expectedWorkCopy: library.workCopy?.token, expectedRevision: editing?.revision })); tell('已启用此布局，节目画面已同步。'); });
  }
  async function remove() {
    if (!editing || editingId === library.activeId || library.items.length <= 1 || !window.confirm(`删除布局“${editing.name}”？此操作不会影响当前启用的布局。`)) return;
    await perform(async () => { onLibrary(await api<LayoutCollection>(`layouts/${encodeURIComponent(editingId)}`, 'DELETE', { expectedWorkCopy: library.workCopy?.token, expectedRevision: editing?.revision })); tell('布局已删除。'); });
  }
  async function exportSelected() {
    await perform(async () => {
      const ids = selected.size ? library.items.filter((item) => selected.has(item.id)).map((item) => item.id) : [editingId];
      const response = await fetch('/api/layouts/export?ids=' + encodeURIComponent(ids.join(',')), { credentials: 'same-origin' });
      if (!response.ok) throw await responseError(response);
      const blob = await response.blob(), url = URL.createObjectURL(blob), anchor = document.createElement('a');
      const name = ids.length === 1 ? (library.items.find((item) => item.id === ids[0])?.name || 'FluentStudio-Layout').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 60) : 'FluentStudio-Layouts';
      anchor.href = url; anchor.download = name + '.fluentlayout'; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      tell(`已导出 ${ids.length} 套布局及所需素材。`);
    });
  }
  // 逐包导入并接收服务端返回的布局库，单包失败仍继续处理其余文件。
  async function importFiles(files: FileList | null) {
    if (!files?.length) return;
    const packages = [...files];
    await perform(async () => {
      if (packages.length > 30) throw new Error('每次最多导入 30 个布局包。');
      let imported = 0, lastId: string | undefined;
      const failures: string[] = [];
      for (const file of packages) {
        try {
          if (!/\.fluentlayout$/i.test(file.name)) throw new Error('请选择 .fluentlayout 布局包');
          if (file.size > 256 * 1024 * 1024) throw new Error('布局包不能超过 256 MB');
          const response = await fetch('/api/layouts/import', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer() });
          if (!response.ok) throw await responseError(response);
          const result = await response.json() as LayoutCollection & { importedIds: string[] };
          onLibrary(result); imported += result.importedIds.length; lastId = result.importedIds.at(-1) || lastId;
        } catch (error) { failures.push(`${file.name}：${error instanceof Error ? error.message : '导入失败'}`); }
      }
      if (lastId) onEdit(lastId);
      tell([imported ? `已导入 ${imported} 套布局，尚未切换节目画面。` : '', ...failures].filter(Boolean).join('\n') || '布局包中没有可导入的布局。', failures.length > 0);
    });
    if (input.current) input.current.value = '';
  }
  return <aside className={`canvas-layouts-panel${collapsed ? ' collapsed' : ''}`} aria-label="布局列表">
    <header><Layers3 size={15}/><strong>布局列表</strong><small>{library.items.length} / 30</small><button type="button" aria-label={collapsed ? '展开布局列表' : '收起布局列表'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <ChevronDown size={15}/> : <ChevronUp size={15}/>}</button></header>
    {!collapsed && <div className="canvas-layouts-body">
      <p className="canvas-layouts-help">每套布局是一套完整 UI，包含赛事、控件与素材。一次编辑一套，启用时恢复该套设置与画面。</p>
      {dirty && <p className="canvas-layouts-warning" role="status">请先保存或取消当前修改，再管理布局。</p>}
      <div className="canvas-layouts-list" role="list" aria-label="已保存布局">{library.items.map((item) => <div key={item.id} role="listitem" className={`canvas-layout-item${item.id === editingId ? ' editing' : ''}`} data-layout-id={item.id}>
        <input type="checkbox" aria-label={`导出选择 ${item.name}`} checked={selected.has(item.id)} disabled={locked} onChange={(event) => setSelected((previous) => { const next = new Set(previous); if (event.target.checked) next.add(item.id); else next.delete(item.id); return next; })}/>
        <button type="button" className="canvas-layout-select" aria-pressed={item.id === editingId} disabled={locked} onClick={() => onEdit(item.id)}><span>{item.name}</span><small>{item.id === editingId ? '正在编辑' : '点击编辑'}{item.id === library.activeId ? ' · 播出中' : ''}</small></button>{item.id === library.activeId && <Check size={13} aria-label="当前启用"/>}
      </div>)}</div>
      <div className="canvas-layouts-selection"><span>{selected.size ? `已选 ${selected.size} 套导出` : '导出当前编辑布局'}</span><button type="button" disabled={locked} onClick={() => setSelected(selected.size === library.items.length ? new Set() : new Set(library.items.map((item) => item.id)))}>{selected.size === library.items.length ? '取消全选' : '全选'}</button></div>
      <div className="canvas-layouts-main-actions"><button type="button" disabled={blocked || !editing || editingId === library.activeId} onClick={() => void activate()}><Play size={12}/>{editingId === library.activeId ? '当前已启用' : '启用此布局'}</button><button type="button" aria-label="删除当前布局" disabled={blocked || !editing || editingId === library.activeId || library.items.length <= 1} title={editingId === library.activeId ? '请先启用另一套布局' : undefined} onClick={() => void remove()}><Trash2 size={13}/></button></div>
      <form onSubmit={(event) => void renameCurrent(event)}><label>布局名称<Input aria-label="布局名称" value={rename} maxLength={60} required disabled={blocked} onChange={(event) => setRename(event.target.value)}/></label><button type="submit" aria-label="保存布局名称" disabled={blocked || !editing || !rename.trim() || rename.trim() === editing.name}><Save size={13}/></button></form>
      <form onSubmit={(event) => void create(event)}><label>新建副本<Input aria-label="新布局名称" value={newName} maxLength={60} placeholder="输入新布局名称" required disabled={blocked || library.items.length >= 30} onChange={(event) => setNewName(event.target.value)}/></label><button type="submit" aria-label="创建布局" disabled={blocked || !newName.trim() || library.items.length >= 30}><FolderPlus size={14}/></button></form>
      <div className="canvas-layouts-transfer"><button type="button" disabled={blocked || !editing} onClick={() => void exportSelected()}><Download size={13}/>导出{selected.size > 1 ? ` ${selected.size} 套` : ''}</button><button type="button" disabled={blocked || library.items.length >= 30} onClick={() => input.current?.click()}><Upload size={13}/>导入布局包</button><input ref={input} type="file" aria-label="导入布局包" accept=".fluentlayout" multiple hidden onChange={(event) => void importFiles(event.target.files)}/></div>
      {notice && <p className={`canvas-layouts-notice${failed ? ' error' : ''}`} role={failed ? 'alert' : 'status'}>{notice}</p>}
    </div>}
  </aside>;
}
