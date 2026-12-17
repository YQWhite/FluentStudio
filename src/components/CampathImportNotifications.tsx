import { useEffect, useRef, useState } from 'react';
import { activeModal } from '../state/modal-queue';
import type { DesktopState } from '../types';
import '../styles/config-import.css';

export default function CampathImportNotifications({ desktop }: { desktop: DesktopState }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const latest = useRef(desktop), attempted = useRef(new Set<string>()), working = useRef(false);
  latest.current = desktop;
  useEffect(() => {
    const timer = window.setInterval(() => {
      const pending = latest.current.cameraPresetImports?.find(item => ['pending', 'error'].includes(item.status) && !attempted.current.has(item.id));
      if (!pending || working.current || activeModal() || !window.desktop) return;
      if (latest.current.update && ['idle', 'checking', 'installing'].includes(latest.current.update.phase)) return;
      attempted.current.add(pending.id); working.current = true; setError(''); setBusy(false);
    }, 500);
    return () => window.clearInterval(timer);
  }, [retry]);
  const pending = desktop.cameraPresetImports?.filter(item => item.status !== 'imported') || [];
  if (!pending.length) return null;

  async function importFile(id: string) {
    if (busy || !window.desktop) return;
    setBusy(true); setError('');
    try {
      const result = await window.desktop.invoke('campath-import-file', { id });
      if (!result?.ok) throw new Error('镜头配置导入未完成。');
      await window.desktop.invoke('campath-import-ack', { id });
      attempted.current.delete(id);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : '无法导入镜头配置，请重试。');
      attempted.current.delete(id);
    } finally { setBusy(false); working.current = false; }
  }
  async function cancel() {
    if (!window.desktop) return;
    working.current = false;
    for (const item of pending) await window.desktop.invoke('campath-import-ack', { id: item.id }).catch(() => {});
  }
  return <aside className="config-import-notice" role="dialog" aria-modal="false" aria-label="导入镜头配置">
    <img src="/assets/FluentStudio-Camera-Path.svg" width="36" height="36" alt="Fluent Studio 镜头配置包" />
    <div><strong>{busy ? '正在导入镜头预设…' : error ? '镜头配置尚未导入' : `检测到 ${pending.length} 个 Fluent Studio 镜头配置包`}</strong>
      <p>{error || `${pending.map(item => item.name).join('、')} 将合并到当前镜头库；同 ID 的预设会被文件中的版本替换，其他导播设置保持不变。`}</p></div>
    <div className="config-import-actions">
      <button type="button" className="button primary" disabled={busy} onClick={() => void importFile(pending[0].id)}>导入镜头</button>
      {error && <button type="button" disabled={busy} onClick={() => { attempted.current.clear(); setError(''); setRetry(value => value + 1); }}>重试</button>}
      <button type="button" disabled={busy} onClick={() => void cancel()}>取消</button>
    </div>
  </aside>;
}
