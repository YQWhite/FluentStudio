import { useEffect, useRef, useState } from 'react';
import { Clapperboard } from 'lucide-react';
import { api } from '../state/store';
import { useModalSlot } from '../state/modal-queue';
import '../observer/styles/onboarding.css';

type CleanupStatus = { available: boolean; account: string; version: string; count: number; readOnly: boolean };

export default function DefaultCameraCleanup({ onDone }: { onDone: (message: string) => void }) {
  const [status, setStatus] = useState<CleanupStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const visible = useModalSlot('default-camera-cleanup', status?.available === true && status.count > 0, 12);
  useEffect(() => {
    const controller = new AbortController();
    let disposed = false;
    mounted.current = true;
    const refresh = () => {
      if (inFlight.current) return;
      const request = ++generation.current;
      void fetch('/api/camera-test-cleanup', { signal: controller.signal })
        .then(response => { if (!response.ok) throw new Error('无法读取清理状态'); return response.json() as Promise<CleanupStatus>; })
        .then(next => { if (!disposed && !inFlight.current && request === generation.current) setStatus(next); }).catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 10000);
    return () => { disposed = true; mounted.current = false; controller.abort(); window.clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (!visible || !dialog.current) return;
    const element = dialog.current;
    element.showModal();
    heading.current?.focus();
    return () => element.close();
  }, [visible]);
  async function decide(choice: 'delete' | 'keep') {
    if (!status || inFlight.current) return;
    inFlight.current = true;
    generation.current++;
    setSaving(true); setError('');
    try {
      const result = await api<CleanupStatus & { removed: number }>('camera-test-cleanup', 'POST', {
        choice, version: status.version, account: status.account,
      });
      if (!mounted.current) return;
      setStatus(result);
      onDone(choice === 'delete' ? `已清理 ${result.removed} 个默认测试运镜，其他运镜已保留。` : '已保留默认测试运镜，不再提示。');
    } catch (issue) { if (mounted.current) setError(issue instanceof Error ? issue.message : '无法保存清理选择，请重试。'); }
    finally { inFlight.current = false; if (mounted.current) setSaving(false); }
  }
  if (!visible) return null;
  return <dialog ref={dialog} className="observer-onboarding" aria-labelledby="default-camera-cleanup-title"
    onCancel={event => { event.preventDefault(); if (!saving) void decide('keep'); }} aria-busy={saving}>
    <header className="fo-onboarding-header"><span className="fo-onboarding-symbol"><Clapperboard size={22}/></span><div>
      <h2 ref={heading} id="default-camera-cleanup-title" tabIndex={-1}>是否删除默认测试运镜？</h2>
      <p>新版镜头库已移除旧版内置的默认测试运镜。</p>
    </div></header>
    <p className="fo-onboarding-note">{`当前配置有 ${status!.count} 个可清理的默认测试点位。仅删除仍保持原样且未被自定义规则引用的测试运镜。`}</p>
    <p className="fo-onboarding-note">保留新版镜头库、12 个 Dust2 旧录制点位，以及你新增或修改过的运镜。其他导播设置保持原样。</p>
    {status!.readOnly && <p role="status">正在等待可写配置，请稍后重试。</p>}
    {error && <p role="alert" className="fo-onboarding-error">{error}</p>}
    <footer className="fo-onboarding-actions">
      <button type="button" className="button secondary" disabled={saving} onClick={() => void decide('keep')}>保留，不再提示</button>
      <button type="button" className="button primary" disabled={saving || status!.readOnly} onClick={() => void decide('delete')}>{saving ? '正在保存…' : '删除默认测试运镜'}</button>
    </footer>
  </dialog>;
}
