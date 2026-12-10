import { useEffect, useMemo, useRef, useState } from 'react';
import { createCanvasLogicContext } from '../../shared/canvas-logic.mjs';
import { createMediaIntentResolver, validateMediaSettings } from '../../shared/media-control.mjs';
import { createMediaPlayer } from '../../shared/media-player.mjs';
import { useConnection, useGsi, useMatch, useSettings, useStatus } from '../state/store';
import '../styles/media-controller.css';

export default function MediaController({ preview = false, layer = 'all', systemMonitor = false }: { preview?: boolean; layer?: string; systemMonitor?: boolean }) {
  const settings=useSettings(), match=useMatch(), gsi=useGsi(), connected=useConnection(), status=useStatus();
  const nativeOverlay = !!window.fluentOutput;
  let output = 'fallback';
  if (systemMonitor) output = 'system';
  else if (!nativeOverlay && layer === 'all') output = 'obsstudio' in window ? 'obs' : 'main';
  const browserPause = settings.broadcast.pauseBrowserAudio !== false;
  const systemPause = settings.broadcast.pauseSystemAudio !== false;
  const media = useMemo(() => {
    const configured = validateMediaSettings(settings.media);
    const pauseEnabled = configured.pause.enabled && (systemMonitor ? systemPause : !nativeOverlay && browserPause);
    const pause = { ...configured.pause, enabled: pauseEnabled };
    if (systemMonitor) return { ...configured, pause, roundWin: { ...configured.roundWin, enabled: false }, rules: [] };
    return { ...configured, pause };
  }, [settings.media, systemMonitor, nativeOverlay, browserPause, systemPause]);
  const [clientId]=useState(()=>crypto.randomUUID()), [visible,setVisible]=useState(()=>document.visibilityState!=='hidden'&&window.fluentOutput?.isVisible()!==false);
  const [owner,setOwner]=useState(false), [phase,setPhase]=useState('idle'), [error,setError]=useState('');
  const [settled,setSettled]=useState(0);
  const resolver=useRef(createMediaIntentResolver()), player=useRef<ReturnType<typeof createMediaPlayer>|null>(null), unlock=useRef<()=>void>(()=>{});
  const pause = media.pause;
  const pauseConfigured = pause.enabled && !!(pause.asset
    || pause.splitSides && (pause.CT || pause.T)
    || pause.splitKinds && (pause.technical || pause.tactical));
  const configured = pauseConfigured
    || media.roundWin.enabled && !!(media.roundWin.asset || media.roundWin.matchWin)
    || media.rules.some(rule => !!rule.asset);
  const outputPage = systemMonitor || !preview && location.pathname === '/overlay' && ['all', 'hud'].includes(layer);
  const eligible = outputPage && media.enabled && configured && (systemMonitor || visible) && connected && status.connected && status.mode === 'live';
  useEffect(()=>{
    const change=()=>setVisible(document.visibilityState!=='hidden'&&window.fluentOutput?.isVisible()!==false);
    document.addEventListener('visibilitychange',change);const unsubscribe=window.fluentOutput?.onVisibility(change);
    return()=>{document.removeEventListener('visibilitychange',change);unsubscribe?.();};
  },[]);
  useEffect(()=>{
    if(!eligible){setOwner(false);return;}
    let disposed=false,request:AbortController|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
    // 多个输出页通过租约协调播放权，避免重复播音。续约失败或本地续约期限已到时停止播放。
    const claim=async()=>{
      if(request)return;
      request=new AbortController();
      const timeout=setTimeout(()=>request?.abort(),2500);
      try{
        const response=await fetch('/api/media/lease',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId,output}),signal:request.signal,redirect:'error'});
        if(!response.ok)throw new Error('无法取得音频输出授权');const result=await response.json();if(disposed)return;
        if(deadline!==undefined)clearTimeout(deadline);
        const valid=result.owner===true&&Number.isFinite(result.expiresAt)&&result.expiresAt>Date.now();setOwner(valid);
        if(valid)deadline=setTimeout(()=>{setOwner(false);player.current?.stop();},Math.min(5000,result.expiresAt-Date.now()));
      }catch{if(!disposed){setOwner(false);player.current?.stop();}}finally{clearTimeout(timeout);request=undefined;}
    };
    void claim();const timer=setInterval(()=>void claim(),2000);
    return()=>{disposed=true;request?.abort();clearInterval(timer);if(deadline!==undefined)clearTimeout(deadline);player.current?.stop();void fetch('/api/media/release',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId}),keepalive:true}).catch(()=>{});};
  },[eligible,clientId,output]);
  useEffect(()=>{
    if(!eligible||!owner){setPhase('idle');player.current?.stop();return;}
    let disposed=false,watch:ReturnType<typeof setTimeout>|undefined;
    const context=new AudioContext();
    const engine=createMediaPlayer({context,createAudio:(asset:string)=>new Audio(asset),onError:(failure:Error)=>{if(!disposed){setError(failure.name==='NotAllowedError'?'浏览器尚未允许播放音频。':'音频播放失败，请检查文件后重试。');setPhase('blocked');}},onState:()=>{if(!disposed){setError('');setPhase('ready');}}});
    player.current=engine;
    // 先尝试恢复音频上下文。若浏览器要求用户手势，后续由启用按钮重新执行此流程。
    const enable=()=>{
      if(disposed)return;setError('');if(watch!==undefined)clearTimeout(watch);
      watch=setTimeout(()=>{if(!disposed&&context.state!=='running'){setPhase('blocked');setError(output === 'system' ? '点击启用暂停音乐的系统播放。' : '点击启用音频，并在 OBS 浏览器源中开启音频控制。');}},1500);
      void context.resume().then(()=>{if(!disposed&&context.state==='running'){if(watch!==undefined)clearTimeout(watch);setPhase('ready');engine.retry();}}).catch(()=>{if(!disposed){setPhase('blocked');setError('浏览器尚未允许播放音频。');}});
    };
    unlock.current=enable;enable();
    return()=>{disposed=true;unlock.current=()=>{};if(watch!==undefined)clearTimeout(watch);engine.close();if(player.current===engine)player.current=null;void context.close().catch(()=>{});};
  },[eligible,owner,output]);
  useEffect(()=>{
    const context=createCanvasLogicContext({settings,match,gsi,connected,status,layer});
    const intents=resolver.current.update(media,context,{active:eligible&&owner&&phase==='ready'});
    if(eligible&&owner&&phase==='ready')player.current?.update(intents,media);else player.current?.stop();
    if(intents.nextInMs!==null){const timer=setTimeout(()=>setSettled(value=>value+1),intents.nextInMs);return()=>clearTimeout(timer);}
  },[media,settings,match,gsi,connected,status,layer,eligible,owner,phase,settled]);
  useEffect(()=>{window.dispatchEvent(new CustomEvent('fluent-media-state',{detail:{phase,owner,error}}));},[phase,owner,error]);
  if(!eligible||!owner||phase!=='blocked')return null;
  return <div className="media-controller-unlock" role="status"><button type="button" onClick={()=>unlock.current()}>启用音频</button><span>{error||'点击启用音频。'}</span></div>;
}
export { MediaController };
