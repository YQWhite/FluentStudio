import { Input } from '@/components/ui/input';
import { useEffect, useRef, useState } from 'react';
import { Radio, Save, RefreshCw } from 'lucide-react';
import { api } from '../state/store';
import { useAccount } from '../state/account';
import { validateRealtimePush } from '../../shared/realtime-push.mjs';
import { Card, Toggle } from './controls';
import '../styles/data-source.css';
import '../styles/realtime-push.css';

type Config = ReturnType<typeof validateRealtimePush>;
type Channel = { phase: string; error: string; busy: boolean; lastAttempt: number; lastSuccess: number; sent: number };
type State = { owner: string; config: Config; effectiveMatchId: string; captureError: string;
  gsi: Channel & { lastCapturedAt: number }; kills: Channel & { pending: number; paused: number; failed: number } };

function DeliveryStatus({ state, enabled, matchId, gsi = false }: { state?: Channel; enabled: boolean; matchId?: string; gsi?: boolean }) {
  const phase = !enabled ? '未开启' : !matchId ? '等待比赛 ID' : state?.phase === 'error' ? '推送失败'
    : state?.busy ? '正在推送…' : state?.phase === 'stale' ? 'GSI 已断开，等待新数据' : gsi && ['idle','waiting'].includes(state?.phase || '') ? '等待真实 GSI'
      : state?.lastSuccess ? '推送正常' : gsi ? '等待真实 GSI' : '等待游戏击杀事件';
  return <div className={`ds-status${enabled && state?.error ? ' error' : ''}`} role="status"><Radio size={16}/><div><strong>{phase}</strong>
    {state?.lastSuccess ? <small>{`最近成功：${new Date(state.lastSuccess).toLocaleString()} · 本次运行已发送 ${state.sent} 次`}</small> : null}
    {enabled && state?.error && <small>{state.error}</small>}</div></div>;
}

export default function RealtimePushSettings({ readOnly = false }: { readOnly?: boolean }) {
  const account = useAccount();
  return <RealtimePushForm key={account?.user?.id || 'development'} readOnly={readOnly}/>;
}
function RealtimePushForm({ readOnly }: { readOnly: boolean }) {
  const [draft, setDraft] = useState<Config>(()=>validateRealtimePush({})), [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const loaded = useRef(false), alive = useRef(true), revision = useRef(0), action = useRef(false);
  useEffect(()=>{
    alive.current=true;
    const refresh=async()=>{
      if(action.current)return;const request=++revision.current;
      try{const next=await api<State>('realtime-push');if(!alive.current||action.current||request!==revision.current)return;
        setState(next);if(!loaded.current){setDraft(next.config);loaded.current=true;}
      }catch(issue){if(alive.current&&request===revision.current)setError(issue instanceof Error?issue.message:'无法读取实时推送设置');}
    };
    void refresh();const timer=setInterval(()=>void refresh(),2000);
    return()=>{alive.current=false;revision.current++;clearInterval(timer);};
  },[]);
  const disabled=readOnly||busy||!loaded.current;
  function change(patch: Partial<Config>) {setDraft(value=>({...value,...patch}));setError('');setNotice('');}
  async function perform(retry=false) {
    if(action.current)return;action.current=true;revision.current++;setBusy(true);setError('');setNotice('');
    try{
      validateRealtimePush(draft);let next=await api<State>('realtime-push','PUT',draft);
      if(retry)next=await api<State>('realtime-push/retry-kills','POST',{});
      if(alive.current){setState(next);setNotice(retry?'实时推送设置已保存，待发击杀已安排重试。':'实时推送设置已保存。');}
    }catch(issue){if(alive.current)setError(issue instanceof Error?issue.message:'实时推送设置保存失败');}
    finally{action.current=false;if(alive.current)setBusy(false);}
  }
  return <Card title="推送实时比赛数据" kicker="LIVE MATCH API" className="data-source-card realtime-push-card">
    <div className="ds-intro"><Radio size={25}/><div><p>由导播端主动把实时状态和击杀事件推送到网站，不需要导播机拥有公网 IP。</p><small>两个项目独立启用、独立配置地址；与完赛结果分开推送，默认沿用当前已加载比赛的 ID。</small></div></div>
    <fieldset className="ds-fields" disabled={disabled}>
      <div className="ds-switch result-push-switch"><div><strong>沿用当前已加载比赛的 ID</strong><small>{state?.effectiveMatchId || '尚未获得比赛 ID'}</small></div><Toggle label="实时推送沿用当前已加载比赛的 ID" checked={draft.usePulledMatchId} onChange={usePulledMatchId=>change({usePulledMatchId})}/></div>
      <div className="ds-avatar-fields">
        <label className="field">比赛 ID<Input aria-label="实时推送比赛 ID" disabled={draft.usePulledMatchId} value={draft.matchId} onChange={e=>change({matchId:e.target.value})}/></label>
        <label className="field">请求超时（秒）<Input aria-label="实时推送超时" type="number" min={5} max={120} value={draft.timeoutSeconds} onChange={e=>change({timeoutSeconds:Number(e.target.value)})}/></label>
      </div>
      <label className="field realtime-push-token">Bearer 鉴权令牌（可选）<Input aria-label="实时推送鉴权令牌" type="password" autoComplete="new-password" value={draft.token} onChange={e=>change({token:e.target.value})}/></label>
      <section className="realtime-push-channel" aria-label="GSI 实时推送">
        <div className="ds-switch"><div><strong>推送 GSI 数据</strong><small>按间隔发送最新比分、回合阶段、选手状态、装备、炸弹与道具等 GSI 数据。</small></div><Toggle label="推送 GSI 数据" checked={draft.gsi.enabled} onChange={enabled=>change({gsi:{...draft.gsi,enabled}})}/></div>
        <div className="ds-avatar-fields"><label className="field ds-address">GSI 数据推送地址<Input aria-label="GSI 数据推送地址" spellCheck={false} placeholder="https://your-server.example/api/matches/{matchId}/live/gsi" value={draft.gsi.url} onChange={e=>change({gsi:{...draft.gsi,url:e.target.value}})}/></label>
          <label className="field">推送间隔（秒）<Input aria-label="GSI 推送间隔（秒）" type="number" min={1} max={3600} step={1} value={draft.gsi.intervalSeconds} onChange={e=>change({gsi:{...draft.gsi,intervalSeconds:Number(e.target.value)}})}/></label></div>
        <p className="result-push-help">默认 3 秒，可设为 1–3600 秒。断网时只保留最新状态；超过 15 秒未收到 GSI 时停止发送旧画面。</p>
        <DeliveryStatus state={state?.gsi} enabled={draft.gsi.enabled} matchId={state?.effectiveMatchId} gsi/>
      </section>
      <section className="realtime-push-channel" aria-label="击杀实时推送">
        <div className="ds-switch"><div><strong>推送击杀数据</strong><small>真实游戏击杀识别后立即排队发送，包含攻防选手、助攻、队伍、武器与击杀标记。</small></div><Toggle label="推送击杀数据" checked={draft.kills.enabled} onChange={enabled=>change({kills:{...draft.kills,enabled}})}/></div>
        <label className="field ds-address">击杀数据推送地址<Input aria-label="击杀数据推送地址" spellCheck={false} placeholder="https://your-server.example/api/matches/{matchId}/live/kills" value={draft.kills.url} onChange={e=>change({kills:{...draft.kills,url:e.target.value}})}/></label>
        <div className="ds-switch result-push-switch"><div><strong>击杀失败自动重试</strong><small>击杀保存在本机，联网后补传；网站可用事件 ID 去重。</small></div><Toggle label="击杀失败自动重试" checked={draft.kills.retryOnFailure} onChange={retryOnFailure=>change({kills:{...draft.kills,retryOnFailure}})}/></div>
        <p className="result-push-help">需要软件的游戏击杀事件连接。普通 GSI 不包含完整击杀明细，模拟和手动测试击杀不会推送。</p>
        <DeliveryStatus state={state?.kills} enabled={draft.kills.enabled} matchId={state?.effectiveMatchId}/>
        <small className="realtime-push-queue">{`当前地址待发：${state?.kills.pending || 0} 条 · 失败：${state?.kills.failed || 0} 条`}</small>
        {!!state?.kills.paused && <p className="result-push-help">{`另有 ${state.kills.paused} 条记录属于其他推送地址，恢复原地址后可补传。`}</p>}
      </section>
      <p className="result-push-help">{'两个地址都支持 {matchId} 占位符。GSI 快照和击杀 JSON 都带比赛 ID、队伍信息、采集时间和消息 ID。'}</p>
    </fieldset>
    {(error||state?.captureError)&&<p className="ds-error" role="alert">{error||state?.captureError}</p>}{notice&&<p className="ds-notice" role="status">{notice}</p>}
    <div className="ds-actions"><button type="button" className="button secondary" disabled={disabled||!draft.kills.enabled||!(state?.kills.pending||state?.kills.paused)} onClick={()=>void perform(true)}><RefreshCw size={15}/>保存并重试击杀</button><span/><button type="button" className="button primary" disabled={disabled} onClick={()=>void perform()}><Save size={15}/>{busy?'正在保存…':'保存实时推送设置'}</button></div>
  </Card>;
}
