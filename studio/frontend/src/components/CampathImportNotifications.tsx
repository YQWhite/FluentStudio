import { useState } from 'react';
import { useModalSlot } from '../state/modal-queue';
import type { DesktopState } from '../types';
import '../styles/config-import.css';

export default function CampathImportNotifications({ desktop }: { desktop: DesktopState }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const pending = desktop.cameraPresetImports?.filter(item => item.status !== 'imported') || [];
  const visible = useModalSlot('campath-import', pending.length > 0, 61);
  if (!visible) return null;

  async function importFile(id: string) {
    if (busy || !window.desktop) return;
    setBusy(true); setError('');
    try {
      const result = await window.desktop.invoke('campath-import-file', { id });
      if (!result?.ok) throw new Error('镜头配置导入未完成。');
      await window.desktop.invoke('campath-import-ack', { id });

    } catch (issue) {
      setError(issue instanceof Error ? issue.message : '无法导入镜头配置，请重试。');

    } finally { setBusy(false);  }
  }
  async function cancel() {
    if (!window.desktop) return;

    for (const item of pending) await window.desktop.invoke('campath-import-ack', { id: item.id }).catch(() => {});
  }
  return <aside className="config-import-notice" role="dialog" aria-modal="false" aria-label="导入镜头配置">
    <img src="/assets/FluentStudio-Camera-Path.svg" width="36" height="36" alt="Fluent Studio 镜头配置包" />
    <div><strong>{busy ? '正在导入镜头预设…' : error ? '镜头配置尚未导入' : `检测到 ${pending.length} 个 Fluent Studio 镜头配置包`}</strong>
      <p>{error || `${pending.map(item => item.name).join('、')} 将合并到当前镜头库；同 ID 的预设会被文件中的版本替换，其他导播设置保持不变。`}</p></div>
    <div className="config-import-actions">
      <button type="button" className="button primary" disabled={busy} onClick={() => void importFile(pending[0].id)}>导入镜头</button>
      {error && <button type="button" disabled={busy} onClick={() => void importFile(pending[0].id)}>重试</button>}
      <button type="button" disabled={busy} onClick={() => void cancel()}>取消</button>
    </div>
  </aside>;
}


