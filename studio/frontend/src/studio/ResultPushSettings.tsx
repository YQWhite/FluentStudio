import { Input } from '@/components/ui/input';
import { useEffect, useRef, useState } from 'react';
import { Download, Send, Save } from 'lucide-react';
import { api } from '../state/store';
import { useAccount } from '../state/account';
import { resultPushDefaults, validateResultPush } from '../../shared/result-push.mjs';
import { Card, Toggle } from './controls';
import '../styles/data-source.css';

type Config = typeof resultPushDefaults;
type Report = { reportId: string; matchId: string; map: string; score: { A: number; B: number }; players: number;
  phase: string; error: string; persistencePending?: boolean; attempts: number; deliveredAt: number; createdAt: number; nextRetryAt: number; complete: boolean };
type PushState = { owner: string; config: Config; effectiveMatchId: string; busy: boolean; captureError?: string; reports: Report[] };

export default function ResultPushSettings({ readOnly = false }: { readOnly?: boolean }) {
  const account = useAccount();
  return <ResultPushForm key={account?.user?.id || 'development'} readOnly={readOnly}/>;
}

function ResultPushForm({ readOnly }: { readOnly: boolean }) {
  const [draft, setDraft] = useState<Config>({ ...resultPushDefaults });
  const [state, setState] = useState<PushState | null>(null);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const loaded = useRef(false), alive = useRef(true), revision = useRef(0), action = useRef(false);
  useEffect(() => {
    alive.current = true;
    const refresh = async () => {
      if (action.current) return;
      const request = ++revision.current;
      try {
        const next = await api<PushState>('result-push');
        if (!alive.current || action.current || request !== revision.current) return;
        setState(next);
        if (!loaded.current) { setDraft(next.config); loaded.current = true; }
      } catch (issue) { if (alive.current && request === revision.current) setError(issue instanceof Error ? issue.message : '无法读取完赛推送设置'); }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 2000);
    return () => { alive.current = false; revision.current++; clearInterval(timer); };
  }, []);
  const report = state?.reports.find(r => r.reportId === selected) || state?.reports[0];
  const disabled = readOnly || busy || state?.busy === true || !loaded.current;
  function change(patch: Partial<Config>) { setDraft(value => ({ ...value, ...patch })); setNotice(''); setError(''); }
  async function perform(send: boolean) {
    if (action.current) return;
    action.current = true; revision.current++; setBusy(true); setError(''); setNotice('');
    try {
      validateResultPush(draft);
      let result = await api<PushState>('result-push', 'PUT', draft);
      if (send) result = await api<PushState>('result-push/send', 'POST', { reportId: report?.reportId });
      if (!alive.current) return;
      setState(result);
      const pushed = result.reports.find(r => r.reportId === report?.reportId);
      if (send && (pushed?.phase === 'error' || pushed?.persistencePending)) setError(pushed.error);
      else setNotice(send ? '完赛数据已推送。' : '完赛推送设置已保存。');
    } catch (issue) { if (alive.current) setError(issue instanceof Error ? issue.message : '完赛数据推送失败'); }
    finally { action.current = false; if (alive.current) setBusy(false); }
  }
  const phase = report?.persistencePending ? '本地推送状态待保存，可重试' : report?.phase === 'sent' ? '推送成功' : report?.phase === 'sending' ? '正在推送…'
    : report?.phase === 'error' ? '推送失败，可重试' : report ? '完赛数据已保存，等待推送' : '等待真实比赛完赛';
  return <Card title="推送完赛数据" kicker="MATCH RESULTS API" className="data-source-card result-push-card">
    <div className="ds-intro"><Send size={25}/><div><p>按队伍整理选手总数据、逐回合统计和已采集的击杀明细，通过比赛 ID 推送到你的服务器。</p>
      <small>仅采集真实 GSI；中途接入或缺失的指标会标记不完整，不会用估算值补齐。</small></div></div>
    <fieldset disabled={disabled} className="ds-fields">
      <label className="field ds-address">完赛数据推送地址<Input aria-label="完赛数据推送地址" spellCheck={false}
        placeholder="https://your-server.example/api/matches/{matchId}/results" value={draft.url} onChange={e => change({ url: e.target.value })}/></label>
      <div className="ds-switch result-push-switch"><div><strong>每图完赛自动推送</strong><small>失败时保留本地记录，可自动重试或手动重推。</small></div>
        <Toggle label="每图完赛自动推送" checked={draft.enabled} onChange={enabled => change({ enabled })} disabled={disabled}/></div>
      <div className="ds-switch result-push-switch"><div><strong>沿用当前已加载比赛的 ID</strong><small>{state?.effectiveMatchId || '尚未获得比赛 ID'}</small></div>
        <Toggle label="沿用当前已加载比赛的 ID" checked={draft.usePulledMatchId} onChange={usePulledMatchId => change({ usePulledMatchId })} disabled={disabled}/></div>
      <div className="ds-avatar-fields">
        <label className="field">比赛 ID<Input aria-label="完赛推送比赛 ID" disabled={draft.usePulledMatchId} value={draft.matchId} onChange={e => change({ matchId: e.target.value })}/></label>
        <label className="field">Bearer 鉴权令牌（可选）<Input aria-label="完赛推送鉴权令牌" type="password" autoComplete="new-password" value={draft.token} onChange={e => change({ token: e.target.value })}/></label>
        <label className="field">请求超时（秒）<Input aria-label="完赛推送超时" type="number" min={5} max={120} value={draft.timeoutSeconds} onChange={e => change({ timeoutSeconds: Number(e.target.value) })}/></label>
        <div className="ds-switch"><div><strong>失败自动重试</strong><small>断网时本地保存，联网后继续补传。</small></div><Toggle label="失败自动重试" checked={draft.retryOnFailure} onChange={retryOnFailure => change({ retryOnFailure })} disabled={disabled}/></div>
      </div>
      <p className="result-push-help">地址支持 {'{matchId}'}。请在开赛前确认比赛 ID；每张地图作为独立报告归入同一场比赛。</p>
    </fieldset>
    {!!state?.reports.length && <label className="field result-push-select">完赛记录<select aria-label="完赛记录" value={report?.reportId || ''} onChange={e => setSelected(e.target.value)}>
      {state.reports.map(r => <option key={r.reportId} value={r.reportId}>{r.matchId || '—'} · {r.map} · {r.score.A}:{r.score.B} · {new Date(r.createdAt).toLocaleString()}</option>)}
    </select></label>}
    <div className={`ds-status${report?.phase === 'error' ? ' error' : ''}`} role="status"><Send size={16}/><div><strong>{phase}</strong>
      {report && <small>{report.matchId || state?.effectiveMatchId || '—'} · {report.map} · {report.players} 位选手 · {report.complete ? '回合采集完整' : '部分回合数据缺失'}
        {report.deliveredAt ? ` · ${new Date(report.deliveredAt).toLocaleString()}` : ''}</small>}</div></div>
    {(error || state?.captureError || report?.error) && <p className="ds-error" role="alert">{error || state?.captureError || report?.error}</p>}{notice && <p className="ds-notice" role="status">{notice}</p>}
    <div className="ds-actions">{report && <a className="button secondary" href={`/api/result-push/reports/${report.reportId}`} download="FluentStudio-MatchResult.json"><Download size={15}/>下载完赛 JSON</a>}<span/>
      <button className="button secondary" disabled={disabled} onClick={() => void perform(false)}><Save size={15}/>保存设置</button>
      <button className="button primary" disabled={disabled || !draft.url || !report} onClick={() => void perform(true)}><Send size={15}/>{busy ? '正在推送…' : '保存并推送所选记录'}</button>
    </div>
  </Card>;
}
