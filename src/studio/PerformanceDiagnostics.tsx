import { useState } from 'react';
import { Activity, CircleStop } from 'lucide-react';
import type { DesktopState } from '../types';
import { Card, Toggle } from './controls';
import '../styles/performance-diagnostics.css';

export function PerformanceDiagnostics({ desktop }: { desktop: DesktopState }) {
  const state = desktop.performanceDiagnostics;
  const active = state?.phase === 'recording' || state?.phase === 'waiting';
  const [error, setError] = useState('');
  function run(action: string) {
    setError('');
    void window.desktop?.invoke(action).catch((issue: Error) => setError(issue.message));
  }
  return <Card title="性能诊断" kicker="PERFORMANCE" className="performance-diagnostics-card">
    <div className="performance-diagnostics-option">
      <div><strong>采集并上传性能诊断</strong><p>开启后，在实战 HUD 输出期间采集。关闭开关时上传给 FluentAdmin。单次最多 30 分钟。</p></div>
      <Toggle label="采集并上传性能诊断" checked={active} onChange={value => run(value ? 'performance-start' : 'performance-stop')} disabled={!state || state.phase === 'uploading' || state.phase === 'failed'}/>
    </div>
    <p className="hint">采集硬件型号、各逻辑处理器负载、GSI 时间和小地图呈现数据。开启时会请求 Windows 授权，用于采集 CS2 帧率。报告保留 30 天。</p>
    {state?.frameCapture === 'requesting' && <p role="status">请在 Windows 弹窗中允许采集 CS2 帧率。</p>}
    {state?.frameCapture === 'cancelled' && <p role="status">已取消 CS2 帧率授权，其他诊断指标继续采集。</p>}
    {(state?.frameCapture === 'permission' || state?.frameCapture === 'unavailable') && <p role="status">CS2 帧率暂不可采集，其他诊断指标继续采集。</p>}
    {!state && <p className="hint">请在 Windows 桌面客户端使用。</p>}
    {state?.phase === 'waiting' && <p role="status">等待实战 GSI 与 HUD 输出。</p>}
    {state?.phase === 'recording' && <p role="status">正在采集 · {state.count} 条样本</p>}
    {state?.phase === 'uploading' && <p role="status">正在上传诊断报告…</p>}
    {state?.phase === 'uploaded' && <p role="status">报告已上传 <code>{state.reportId}</code></p>}
    {(error || state?.error) && <p className="performance-diagnostics-error" role="alert">{error || state?.error}</p>}
    {state?.phase === 'failed' && <div className="performance-diagnostics-actions">
      <button className="button secondary" disabled={!state.canRetry} onClick={() => run('performance-retry')}>重试上传</button>
      <button className="button secondary" onClick={() => run('performance-discard')}>清除待上传报告</button>
    </div>}
  </Card>;
}

export function PerformanceRecordingBanner({ desktop, onOpen }: { desktop: DesktopState; onOpen: () => void }) {
  const state = desktop.performanceDiagnostics;
  if (state?.phase !== 'recording' && state?.phase !== 'waiting') return null;
  const waiting = state.phase === 'waiting';
  return <div className="performance-diagnostics-banner">
    <button type="button" onClick={onOpen}><Activity size={16}/><span>{waiting ? '性能诊断已开启 · 等待实战 HUD' : '正在采集性能诊断'}</span></button>
    <button type="button" onClick={() => { void window.desktop?.invoke('performance-stop').catch(onOpen); }}><CircleStop size={14}/>停止并上传</button>
  </div>;
}
