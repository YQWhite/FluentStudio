import { useEffect, useRef, useState } from 'react';
import { Badge, PageLoading, SettingRow, Surface, SwitchControl } from '../design/ui';
import { RecognitionModelStatus, RetentionSettings } from './ListenInPanel';
import { listenRequest, type ListenRequest, type ListenState } from './types';

export default function ListenInSettings({ request = listenRequest }: { request?: ListenRequest }) {
  const [state, setState] = useState<ListenState>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const revision = useRef(0), latestRequest = useRef(request); latestRequest.current = request;
  useEffect(() => {
    let active = true, timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const version = revision.current;
      try { const next = await latestRequest.current<ListenState>(); if (active && version === revision.current) setState(next); }
      catch (issue) { if (active) setError(issue instanceof Error ? issue.message : '读取设置失败'); }
      if (active) timer = setTimeout(refresh, 1500);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  async function save(patch: object) {
    setBusy(true); setError(''); revision.current++;
    try { setState(await request<ListenState>({ action: 'preferences', ...patch })); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '保存设置失败'); }
    finally { revision.current++; setBusy(false); }
  }
  return <div className="nx-listenin-settings">
    {error && <div className="nx-inline-notice" role="alert">{error}</div>}
    {!state ? <PageLoading/> : <>
      <Surface title="语音识别" action={<Badge>{state.preferences.recognition ? '文字识别' : '手动剪选'}</Badge>}>
        <SettingRow title="文字识别" description="转写录音并标注时间；关闭后仍可手动剪选。">
          <SwitchControl label="启用语音文字识别" checked={!!state.preferences.recognition} disabled={busy} onCheckedChange={recognition => { void save({ recognition }); }}/>
        </SettingRow>
        <p className="nx-muted-note">首次启用需下载约 36 MB 模型，之后在本机识别。</p>
        {state.preferences.recognition && <RecognitionModelStatus recognition={state.recognition} busy={busy} onRetry={() => { void save({ recognition: true }); }}/>}
      </Surface>
      <Surface title="录音保存" description="设置本机录音的保留时间。">
        <RetentionSettings minutes={state.retentionMinutes ?? 120} busy={busy} onSave={retentionMinutes => { void save({ retentionMinutes }); }}/>
      </Surface>
    </>}
  </div>;
}
