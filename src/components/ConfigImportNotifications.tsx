import { useEffect, useRef, useState } from 'react';
import { activeModal } from '../state/modal-queue';
import type { DesktopState } from '../types';
import '../styles/config-import.css';

export default function ConfigImportNotifications({desktop}:{desktop:DesktopState}){
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[retry,setRetry]=useState(0);
  const latest=useRef(desktop),working=useRef(false),attempted=useRef(new Set<string>());latest.current=desktop;
  useEffect(()=>{
    const timer=window.setInterval(()=>{
      const pending=latest.current.configImports?.find(item=>['pending','error'].includes(item.status)&&!attempted.current.has(item.id));
      if(!pending||working.current||activeModal()||!window.desktop)return;
      if(latest.current.update&&['idle','checking','installing'].includes(latest.current.update.phase))return;
      attempted.current.add(pending.id);working.current=true;setError('');setBusy(false);
    },500);
    return()=>window.clearInterval(timer);
  },[retry]);
  const pending=desktop.configImports?.filter(item=>item.status!=='imported')||[];
  if(!pending.length)return null;
  // 完整配置会替换当前工作台，因此由用户确认后开始导入。成功后才确认队列条目，失败时允许重试。
  async function importPackage(id:string){
    if(busy||!window.desktop)return;setBusy(true);setError('');
    try{const result=await window.desktop.invoke('config-import-file',{id});if(!result?.ok)throw new Error('配置包导入未完成。');await window.desktop.invoke('config-import-ack',{id});attempted.current.delete(id);}
    catch(issue){setError(issue instanceof Error?issue.message:'无法导入配置包，请重试。');attempted.current.delete(id);}
    finally{setBusy(false);working.current=false;}
  }
  async function cancel(){if(!window.desktop)return;working.current=false;for(const item of pending)await window.desktop.invoke('config-import-ack',{id:item.id}).catch(()=>{});}
  return <aside className="config-import-notice" role="dialog" aria-modal="false" aria-label="导入完整配置"><img src="/config-package.svg" width="36" height="36" alt="配置包"/><div><strong>{busy?'正在导入完整配置…':error?'配置包尚未导入':`检测到 ${pending.length} 个 FluentStudio 配置包`}</strong><p>{error||`${pending.map(item=>item.name).join('、')} 将覆盖当前工作台配置与素材；导入前会自动保留备份。`}</p></div><div className="config-import-actions"><button type="button" className="button primary" disabled={busy} onClick={()=>void importPackage(pending[0].id)}>导入配置</button>{error&&<button type="button" disabled={busy} onClick={()=>{attempted.current.clear();setError('');setRetry(value=>value+1);}}>重试</button>}<button type="button" disabled={busy} onClick={()=>void cancel()}>取消</button></div></aside>;
}
