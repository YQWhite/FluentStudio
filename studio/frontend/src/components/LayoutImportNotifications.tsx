import { useEffect, useRef, useState } from 'react';
import type { DesktopState } from '../types';
import type { LayoutCollection } from '../studio/CanvasLayouts';
import { activeModal, useActiveModal } from '../state/modal-queue';
import '../styles/layout-import.css';

export default function LayoutImportNotifications({desktop,canImport,blocked,onImported}:{desktop:DesktopState;canImport:boolean;blocked:()=>boolean;onImported:(collection:LayoutCollection&{importedIds?:string[]})=>void}){
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0);
  const working=useRef(false),attempted=useRef(new Set<string>()),latest=useRef({desktop,canImport,blocked,onImported});latest.current={desktop,canImport,blocked,onImported};
  // 有未保存草稿、模态弹窗，或更新检查尚未完成、正在安装时，延后自动导入。先通知界面更新方案列表，再确认队列条目。
  useEffect(()=>{let stopped=false;const run=async()=>{const current=latest.current;if(stopped||working.current||!window.desktop||!current.canImport||current.blocked()||activeModal())return;
    if(current.desktop.update&&['checking','installing'].includes(current.desktop.update.phase))return;
    const entry=current.desktop.layoutImports?.find(item=>['pending','error'].includes(item.status)&&!attempted.current.has(item.id));if(!entry)return;
    working.current=true;attempted.current.add(entry.id);setBusy(true);setError('');
    try{const result=await window.desktop.invoke('layout-import-file',{id:entry.id});if(!result?.ok)throw new Error(result?.error||'导入失败');current.onImported(result.collection);await window.desktop.invoke('layout-import-ack',{id:entry.id});}
    catch(issue){setError(issue instanceof Error?issue.message:'无法导入布局包，请重试。');}
    finally{working.current=false;setBusy(false);}
  };const timer=window.setInterval(()=>void run(),500);return()=>{stopped=true;window.clearInterval(timer);};},[retry]);
  const pending=desktop.layoutImports?.filter(item=>item.status!=='imported')||[];
  const modal = useActiveModal();
  if(!pending.length || modal)return null;
  return <aside className="layout-import-notice" role="status"><img src="/layout-file.svg" width="35" height="35" alt="UI 方案"/><div><strong>{busy?'正在导入 UI 方案…':error?'UI 方案尚未导入':`待导入 ${pending.length} 个 UI 方案`}</strong><p>{error||(!canImport?'请登录并启用 UI，专业版、开发者版或旗舰版可导入。':blocked()?'请先保存或取消当前修改，随后自动导入。':pending.map(item=>item.name).join('、'))}</p></div>{error&&<button type="button" disabled={busy} onClick={()=>{attempted.current.clear();setError('');setRetry(value=>value+1);}}>重试</button>}<button type="button" disabled={busy} aria-label="取消待导入布局" onClick={()=>{for(const item of pending)void window.desktop?.invoke('layout-import-ack',{id:item.id});setError('');}}>取消</button></aside>;
}
