import { Copy, Minus, Square, X } from 'lucide-react';
import { toast } from 'sonner';

export function WindowControls({ maximized = false }: { maximized?: boolean }) {
  if (!window.desktop || window.desktop.kind === 'browser-preview') return null;
  const invoke = (action: string) => void window.desktop!.invoke(action).catch(error => toast.error(error.message || '窗口操作失败'));
  return <div className="nx-native-window-controls" aria-label="窗口控制">
    <button type="button" aria-label="最小化" title="最小化" onClick={() => invoke('minimize')}><Minus size={15}/></button>
    <button type="button" aria-label={maximized ? '还原窗口' : '最大化'} title={maximized ? '还原窗口' : '最大化'} onClick={() => invoke('maximize')}>{maximized ? <Copy size={13}/> : <Square size={13}/>}</button>
    <button type="button" className="nx-window-close" aria-label="关闭到托盘" title="关闭到托盘" onClick={() => invoke('hide')}><X size={16}/></button>
  </div>;
}
