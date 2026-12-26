import { Input } from '@/components/ui/input';
import { useEffect, useRef, useState } from 'react';
import { Check, Download, Globe2, LoaderCircle, RefreshCw, Save } from 'lucide-react';
import { dataSourceDefaults, dataSourcePlaceholders, expandSourceUrl, validateDataSource } from '../../shared/data-source.mjs';
import { api } from '../state/store';
import { Card, Toggle } from './controls';
import '../styles/data-source.css';

type Config = typeof dataSourceDefaults;
type SourceState = { config: Config; phase: string; busy: boolean; paused?: boolean; error: string; lastAttempt: number; lastSuccess: number; nextPullAt: number; completed: number; total: number; unchanged: boolean;
  matchId: string; tournamentId?: string; summary: null | { addedPlayers: number; updatedPlayers: number; teams: number; coaches: number; images: number } };
export default function DataSourceSettings({ readOnly = false }: { readOnly?: boolean }) {
  const [draft, setDraft] = useState<Config>({ ...dataSourceDefaults }), [state, setState] = useState<SourceState | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const loaded = useRef(false), address = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    const refresh = async () => { try { const result = await api<SourceState>('data-source'); if (active) { setState(result); if (!loaded.current) { setDraft(result.config); loaded.current = true; } } } catch (issue) { if (active) setError(issue instanceof Error ? issue.message : '无法读取拉取设置'); } };
    void refresh(); const timer = setInterval(() => void refresh(), 1000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  const change = (patch: Partial<Config>) => { setDraft(value => ({ ...value, ...patch })); setNotice(''); setError(''); };
  let preview = '', invalid = '';
  try { validateDataSource(draft); if (draft.url) preview = expandSourceUrl(draft.url, { ...draft }); } catch (issue) { invalid = issue instanceof Error ? issue.message : '地址无效'; }
  async function perform(pull: boolean) {
    setBusy(true); setError(''); setNotice('');
    try {
      validateDataSource(draft);
      const saved = await api<SourceState>('data-source', 'PUT', draft); setState(saved);
      if (pull) { const result = await api<SourceState>('data-source/pull', 'POST', {}); setState(result); }
      else setNotice('拉取设置已保存。');
    } catch (issue) { setError(issue instanceof Error ? issue.message : '操作失败'); }
    finally { setBusy(false); }
  }
  function insert(key: string) {
    const input = address.current, start = input?.selectionStart ?? draft.url.length, end = input?.selectionEnd ?? start;
    const token = `{${key}}`; change({ url: draft.url.slice(0, start) + token + draft.url.slice(end) });
    requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(start + token.length, start + token.length); });
  }
  const pulling = busy || !!state?.busy, disabled = readOnly || pulling || !loaded.current;
  const phase = state?.paused ? 'GSI 已标记比赛开始，数据拉取已暂停' : state?.phase === 'fetching' ? '正在请求比赛 JSON' : state?.phase === 'images' ? `正在保存图片 ${state.completed} / ${state.total}`
    : state?.phase === 'applying' ? '正在应用比赛数据' : state?.phase === 'error' ? '本次拉取失败，比赛配置已保留'
    : state?.phase === 'success' ? state.unchanged ? '数据未变化，已保留当前比赛进度' : '比赛数据已应用' : draft.enabled ? '等待自动拉取' : '自动拉取未开启';
  return <Card title="自动获取比赛与锦标赛数据" kicker="EXTERNAL JSON DATA SOURCE" className="data-source-card">
    <div className="ds-intro"><Globe2 size={25} /><div><p>填写第三方 JSON 地址，自动配置赛事文案、BP、双方阵容、教练与选手素材。</p><small>由本机直接请求你指定的服务器，图片下载后保存到本地选手池。</small></div></div>
    <fieldset disabled={disabled} className="ds-fields">
      <label className="field">拉取内容<select aria-label="拉取内容" value={draft.sourceType} onChange={event => change({ sourceType: event.target.value })}><option value="match">单场比赛配置</option><option value="tournament">锦标赛与赛程</option></select></label>
      <label className="field ds-address">比赛 JSON 拉取地址<Input ref={address} aria-label="比赛 JSON 拉取地址" spellCheck={false} placeholder={draft.sourceType === 'tournament' ? 'https://your-server.example/tournaments/{tournamentId}' : 'https://your-server.example/match?date={date}&id={matchId}'} value={draft.url} onChange={event => change({ url: event.target.value })} /></label>
      <label className="field">网站 API 令牌（可选）<Input aria-label="拉取接口令牌" type="password" autoComplete="off" value={draft.token} onChange={event => change({ token: event.target.value })}/></label>
      {draft.sourceType === 'tournament' && <><label className="field">锦标赛 ID<Input aria-label="拉取锦标赛 ID" value={draft.tournamentId} onChange={event => change({ tournamentId: event.target.value })} placeholder="用于 {tournamentId}，可选"/></label>
        <Toggle label="跟随网站指定的比赛" checked={draft.followBroadcastMatch} onChange={followBroadcastMatch => change({ followBroadcastMatch })} disabled={disabled}/>
        <p>锦标赛刷新只更新赛程缓存。开启跟随后，按网站 broadcastMatchId 加载比赛；正在进行的比赛保持锁定，下一场显示为待加载。</p></>}
      <div className="ds-config-grid"><label className="field">比赛 ID<Input aria-label="拉取比赛 ID" placeholder="用于 {matchId}，可选" value={draft.matchId} onChange={event => change({ matchId: event.target.value })} /></label>
        <label className="field">日期与时间使用的时区<select aria-label="拉取时区" value={draft.timeZone} onChange={event => change({ timeZone: event.target.value })}><option value="local">本机时区</option><option value="Asia/Shanghai">北京时间 · Asia/Shanghai</option><option value="UTC">UTC</option>{!['local', 'Asia/Shanghai', 'UTC'].includes(draft.timeZone) && <option value={draft.timeZone}>{draft.timeZone}</option>}</select></label>
        <label className="field">拉取间隔（秒）<Input aria-label="自动拉取间隔" type="number" min={5} max={3600} value={draft.intervalSeconds} onChange={event => change({ intervalSeconds: Number(event.target.value) })} /></label>
        <div className="ds-switch"><div><strong>定时自动拉取</strong><small>软件运行时按间隔检查</small></div><Toggle label="定时自动拉取" checked={draft.enabled} onChange={enabled => change({ enabled })} disabled={disabled} /></div></div>
      <div className="ds-switch"><div><strong>比赛开始时暂停拉取</strong><small>以真实 GSI 的比赛开始标识为准，热身或比赛结束后恢复。</small></div><Toggle label="比赛开始时暂停拉取" checked={draft.pauseOnMatchStart} onChange={pauseOnMatchStart => change({ pauseOnMatchStart })} disabled={disabled} /></div>
      <details className="ds-placeholders"><summary>常用占位符 · 点击插入拉取地址</summary><div>{dataSourcePlaceholders.filter(([key]) => key !== 'steamId').map(([key, description]) => <button type="button" title={description} key={key} onClick={() => insert(key)}><code>{`{${key}}`}</code><span>{description}</span></button>)}</div><p>每次请求重新计算；使用所选时区，时间戳与 UTC 时间不受时区影响。占位符值会自动进行 URL 编码。</p></details>
      <div className="ds-preview"><span>本次地址预览</span><code>{invalid || preview || '填写地址后显示实际请求链接'}</code></div>
      <details className="ds-avatar-default"><summary>默认选手头像 JSON 接口（可选）</summary><div className="ds-avatar-fields"><label className="field">头像 JSON 地址模板<Input aria-label="默认头像 JSON 链接" placeholder="https://your-server.example/avatar?steamId={steamId}" value={draft.avatarJsonUrl} onChange={event => change({ avatarJsonUrl: event.target.value })} /></label><label className="field">图片直链所在字段<Input aria-label="默认头像 JSON 字段" placeholder="avatar 或 data.avatar" value={draft.avatarJsonPath} onChange={event => change({ avatarJsonPath: event.target.value })} /></label></div><p>为拉取数据中的选手补充头像。支持日期占位符和 {'{steamId}'}；单个选手可配置独立链接。字段留空表示 JSON 本身是图片链接字符串。</p></details>
    </fieldset>
    <div className={`ds-status${state?.phase === 'error' ? ' error' : ''}`} role="status">{pulling ? <LoaderCircle size={16} className="ds-spin" /> : state?.phase === 'success' ? <Check size={16} /> : <RefreshCw size={16} />}<div><strong>{phase}</strong>{state?.lastSuccess ? <small>最近成功：{new Date(state.lastSuccess).toLocaleString()}{state.matchId ? ` · ${state.matchId}` : ''}</small> : <small>尚未成功拉取比赛数据</small>}{state?.summary && !state.unchanged && <small>新增 {state.summary.addedPlayers} 位 · 更新 {state.summary.updatedPlayers} 位 · {state.summary.teams} 支队伍 · {state.summary.coaches} 位教练 · {state.summary.images} 张图片</small>}</div></div>
    {(error || state?.error) && <p className="ds-error" role="alert">{error || state?.error}</p>}{notice && <p className="ds-notice" role="status">{notice}</p>}
    <div className="ds-actions"><a className="button secondary" href="/examples/match-data.example.json" download="FluentStudio-比赛数据完整示例.json"><Download size={15} />完整 JSON 示例</a><span />
      <button className="button secondary" disabled={disabled || !!invalid} onClick={() => void perform(false)}><Save size={15} />保存设置</button><button className="button primary" disabled={disabled || !!invalid || !draft.url} onClick={() => void perform(true)}><RefreshCw size={15} />{pulling ? '正在拉取…' : '保存并立即拉取'}</button></div>
  </Card>;
}
