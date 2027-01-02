import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { Button } from '../../design/ui';
import '../../design/program-preview.css';

export function ProgramPreview({ sleepOnBlur = false }: { sleepOnBlur?: boolean } = {}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [revision, setRevision] = useState(0);
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    if (!window.desktop || window.desktop.kind === 'browser-preview') return;
    let timer: number | undefined;
    let hidden = document.hidden;
    let blurred = !document.hasFocus();
    const sleep = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; setAsleep(true); setState('loading'); }, 1200);
    };
    const wake = () => { window.clearTimeout(timer); timer = undefined; setAsleep(false); };
    const sync = () => { if (hidden || (sleepOnBlur && blurred)) sleep(); else wake(); };
    const onHidden = () => { hidden = true; sync(); };
    const onShown = () => { hidden = false; blurred = false; sync(); };
    const onBlurred = () => { blurred = true; sync(); };
    const onFocused = () => { blurred = false; sync(); };
    const onVisibility = () => { hidden = document.hidden; sync(); };
    window.addEventListener('studio-hidden', onHidden);
    window.addEventListener('studio-shown', onShown);
    window.addEventListener('studio-blurred', onBlurred);
    window.addEventListener('studio-focused', onFocused);
    document.addEventListener('visibilitychange', onVisibility);
    sync();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('studio-hidden', onHidden);
      window.removeEventListener('studio-shown', onShown);
      window.removeEventListener('studio-blurred', onBlurred);
      window.removeEventListener('studio-focused', onFocused);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [sleepOnBlur]);
  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow || event.data?.type !== 'fluent-program-preview-ready') return;
      setState('ready');
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  useEffect(() => {
    if (asleep || state !== 'loading') return;
    const timeout = window.setTimeout(() => setState('error'), 12000);
    return () => clearTimeout(timeout);
  }, [state, revision, asleep]);
  if (asleep) return <div className="nx-preview-embed" data-preview-state="sleeping" />;
  function retry() { setState('loading'); setRevision(value => value + 1); }
  return <div className="nx-preview-embed" data-preview-state={state} aria-busy={state === 'loading'}>
    <iframe ref={frame} key={revision} className="nx-preview-frame" title="节目预览" src="/preview?embedded=program" tabIndex={-1}
      onLoad={() => frame.current?.contentWindow?.postMessage({ type: 'fluent-program-preview-status' }, location.origin)}
      onError={() => setState('error')}/>
    <div className="nx-preview-loading" role={state === 'loading' ? 'status' : undefined} aria-hidden={state === 'ready'}>
      {state === 'error' ? <><RefreshCw size={21}/><span>预览加载失败</span><Button size="small" onClick={retry}>重新加载</Button></> : <><LoaderCircle className="nx-preview-spinner" size={23}/><span>正在加载预览</span></>}
    </div>
  </div>;
}
