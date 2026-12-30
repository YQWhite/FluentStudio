import { useEffect, useRef, useState } from 'react';
import { Badge, Button, PageLoading, SettingRow, Surface, SwitchControl } from '../design/ui';
import { Input } from '@/components/ui/input';
import { RecognitionModelStatus, RetentionSettings } from './ListenInPanel';
import { listenRequest, type ListenRequest, type ListenState } from './types';

type Asr = { provider: 'deepseek' | 'openai'; url: string; model: string; active: boolean; hasKey: boolean; unreadable: boolean };
const endpoints = { deepseek: 'https://api.deepseek.com/v1/tools/asr', openai: 'https://api.openai.com/v1/audio/transcriptions' };
const asrCommand = (operation: string, data = {}): Promise<Asr> => window.desktop!.invoke('voice', { action: 'asr-settings', operation, ...data });
const describeError = (e: unknown) => e instanceof Error ? e.message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/, '') : '保存设置失败';

export default function ListenInSettings({ request = listenRequest }: { request?: ListenRequest }) {
  const [state, setState] = useState<ListenState>(), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const revision = useRef(0), latestRequest = useRef(request); latestRequest.current = request;
  const [saved, setSaved] = useState<Asr>(), [draft, setDraft] = useState<Asr>(), [key, setKey] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (window.desktop?.kind !== 'desktop') return;
    let active = true;
    void asrCommand('read').then(value => { if (active) { setSaved(value); setDraft(value); } })
      .catch(e => { if (active) setError(describeError(e)); });
    return () => { active = false; };
  }, []);
  async function configure(operation: 'activate' | 'test' | 'clear' | 'local' | 'resume') {
    setBusy(true); revision.current++; setError(''); setNotice('');
    try {
      const result = await asrCommand(operation, { provider: draft?.provider, url: draft?.url, model: draft?.model, key });
      if (operation === 'test') { setNotice('接口已响应，测试只发送了 1 秒静音。'); return; }
      setKey(''); setSaved(result); setDraft(result);
      setState(await request<ListenState>());
      setNotice(operation === 'clear' ? '已清除本机接口配置' : operation === 'local' ? '已切回本地识别' : '已启用云端识别');
    } catch (e) { setError(describeError(e)); }
    finally { revision.current++; setBusy(false); }
  }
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
      <Surface title="语音识别" action={<Badge>{state.preferences.recognition ? state.cloudRecognition ? '云端识别' : '本地识别' : '手动剪选'}</Badge>}>
        <SettingRow title="文字识别" description="转写录音并标注时间；关闭后仍可手动剪选。">
          <SwitchControl label="启用语音文字识别" checked={!!state.preferences.recognition} disabled={busy} onCheckedChange={recognition => {
            if (recognition && state.cloudRecognition) void configure('resume'); else void save({ recognition });
          }}/>
        </SettingRow>
        {!state.cloudRecognition && <SettingRow title="本地模型" description="Tiny 出字快。Small 更适合中文报点，首次使用需下载约 190 MB，占用的 CPU 和内存也更多。切换后保留已识别的文字。">
          <select aria-label="本地模型" disabled={busy} value={state.preferences.recognitionModel ?? 'tiny'}
            onChange={event => { void save({ recognitionModel: event.target.value }); }}>
            <option value="tiny">Tiny · 32 MB</option><option value="small">Small · 190 MB</option>
          </select>
        </SettingRow>}
        {state.cloudRecognition && <SettingRow title={saved?.provider === 'deepseek' ? 'DeepSeek ASR' : 'OpenAI 兼容接口'}
          description={state.recognition.error || (saved?.provider === 'deepseek' ? 'DeepSeek 自动判断语种。只发送新录音。' : '只发送新录音，历史录音留在本机。')}>
          <Button disabled={busy} onClick={() => void configure('local')}>切回本地</Button>
        </SettingRow>}
        {state.preferences.recognition && (!state.cloudRecognition || saved?.provider === 'openai') &&
          <SettingRow title="识别语言" description="队伍只说一种语言时，直接选好，出字更快。">
            <select aria-label="识别语言" disabled={busy} value={state.preferences.recognitionLanguage ?? 'auto'}
              onChange={event => { void save({ recognitionLanguage: event.target.value }); }}>
              <option value="auto">自动判断</option><option value="zh">中文</option><option value="en">英语</option>
            </select>
          </SettingRow>}
        {state.preferences.recognition && !state.cloudRecognition && <>
          <SettingRow title="自动调节识别线程" description="CPU 空闲时最多用两个线程，忙时用一个。直播掉帧时可以关掉，固定用一个线程。">
            <SwitchControl label="自动调节识别线程" disabled={busy} checked={state.preferences.recognitionAdaptive !== false}
              onCheckedChange={recognitionAdaptive => { void save({ recognitionAdaptive }); }}/>
          </SettingRow>
          <RecognitionModelStatus recognition={state.recognition} busy={busy} onRetry={() => { void save({ recognition: true }); }}/>
        </>}
      </Surface>
      {draft && saved && <Surface title="云端识别" description="启用后，新录音会发送给所选服务商，可能产生费用。请先征得队员同意。密钥只加密保存在这台电脑上。">
        <div className="li-asr-form">
          <label className="field">识别服务<select disabled={busy} value={draft.provider} onChange={event => {
            const provider = event.target.value as Asr['provider'];
            setKey(''); setNotice(''); setError('');
            setDraft(provider === saved.provider ? saved : { ...draft, provider, url: endpoints[provider], model: provider === 'openai' ? 'whisper-1' : '' });
          }}><option value="deepseek">DeepSeek ASR</option><option value="openai">OpenAI 兼容接口</option></select></label>
          <label className="field">接口地址<Input disabled={busy} value={draft.url} placeholder={endpoints[draft.provider]} spellCheck={false}
            onChange={e => { setDraft({ ...draft, url: e.target.value }); setKey(''); setNotice(''); }}/></label>
          {draft.provider === 'openai' && <label className="field">转写模型<Input disabled={busy} value={draft.model} placeholder="whisper-1"
            onChange={e => { setDraft({ ...draft, model: e.target.value }); setNotice(''); }}/></label>}
          <label className="field">API Key<Input type="password" autoComplete="new-password" disabled={busy} value={key}
            placeholder={saved.hasKey && saved.url === draft.url && saved.provider === draft.provider ? '已保存，留空沿用' : '填写服务商提供的密钥'}
            onChange={e => { setKey(e.target.value); setNotice(''); }}/></label>
        </div>
        <p className="nx-muted-note">{draft.provider === 'deepseek' ? 'DeepSeek 自动判断语种，无需填写模型。' : '可填 /v1 地址或完整转写地址。请确认服务商支持音频转写。'}</p>
        {saved.unreadable && <p role="alert">无法读取原密钥，请重新填写。</p>}
        <div className="li-asr-actions">
          <Button disabled={busy} onClick={() => void configure('test')}>测试接口（1 秒静音）</Button>
          <Button disabled={busy} variant="primary" onClick={() => void configure('activate')}>保存并启用云端识别</Button>
          {(saved.hasKey || saved.active || saved.unreadable) && <Button disabled={busy} variant="ghost" onClick={() => void configure('clear')}>清除配置</Button>}
        </div>
        {notice && <p className="nx-muted-note" role="status">{notice}</p>}
      </Surface>}
      <Surface title="录音保存" description="设置本机录音的保留时间。">
        <RetentionSettings minutes={state.retentionMinutes ?? 120} busy={busy} onSave={retentionMinutes => { void save({ retentionMinutes }); }}/>
      </Surface>
    </>}
  </div>;
}
