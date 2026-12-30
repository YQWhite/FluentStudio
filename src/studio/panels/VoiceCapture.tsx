import { InputGroup, InputGroupInput, InputGroupAddon } from '@/components/ui/input-group';
import { Input } from '@/components/ui/input';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronRight, Circle, Headphones, LoaderCircle, LogIn, LogOut, Mic, Radio, RefreshCw, Search, ShieldCheck, Users, Volume2, X } from 'lucide-react';
import type { PanelContext } from '../types';
import type { VoiceBinding, VoiceBot, VoiceGsiPlayer, VoiceMember, VoiceRoom, VoiceState } from '../voice-types';
import { voiceTeams } from '../../../shared/voice.mjs';
import { useModalSlot } from '../../state/modal-queue';
import '../../styles/voice-capture.css';
import { SubpageLayout } from '../../design/ui';

const invoke = async <T,>(action: string, value: object = {}): Promise<T> => {
  if (!window.desktop) throw new Error('语音捕获需要主机桌面客户端。');
  return window.desktop.invoke('voice', { ...value, action });
};
const phaseNames: Record<string, string> = { offline: '尚未连接', selecting: '等待选择频道', 'awaiting-code': '等待验证码登录', 'logging-in': '正在读取账号', connected: '正在监听', connecting: '连接中', joining: '正在加入', starting_browser: '正在准备语音', reconnecting: '重新连接中', disconnected: '连接中断', stopped: '已停止' };
const cleanError = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/, '') : '操作失败，请重试。';
type TeamChoice = ReturnType<typeof voiceTeams>[number];

export default function VoiceCapture({ context: c, state: provided }: { context: PanelContext; state?: VoiceState }) {
  const [snapshot, setSnapshot] = useState<VoiceState | undefined>(provided);
  const state = provided || snapshot;
  const [selected, setSelected] = useState<'A' | 'B'>('A');
  const [wizard, setWizard] = useState<'A' | 'B' | null>(null), [error, setError] = useState('');
  const [pending, setPending] = useState(false), [gsi, setGsi] = useState<VoiceGsiPlayer[]>([]);
  const teams = useMemo(() => voiceTeams(c.settings), [c.settings]);
  const saveBinding = useCallback(async (value: Pick<VoiceBinding, 'uid' | 'steamId' | 'teamId'>) => {
    await invoke('binding', { id: selected, ...value });
    setSnapshot(await invoke<VoiceState>('status'));
  }, [selected]);
  const bot = state?.bots.find(bot => bot.id === selected);
  const connected = state?.bots.filter(bot => bot.phase === 'connected').length || 0;
  const runtimeBusy = ['downloading', 'installing'].includes(state?.runtime.phase || '');
  useEffect(() => {
    if (!window.desktop) return;
    let active = true;
    // Keep the form mounted through a brief empty snapshot during an RTC
    // refresh. Actual speaker state and recording always use the live roster.
    let emptyTimer: ReturnType<typeof setTimeout> | undefined;
    let previous: VoiceState | undefined, latest: VoiceState | undefined;
    const receive = (value: VoiceState) => {
      if (!active) return;
      latest = value;
      const bots = value.bots.map((item, i) => {
        const old = previous?.bots[i];
        return item.phase === 'connected' && !item.members.length && old?.members.length &&
          item.channel?.id === old.channel?.id ? { ...item, members: old.members } : item;
      });
      if (bots.some((item, i) => item !== value.bots[i])) {
        emptyTimer ??= setTimeout(() => { previous = latest; emptyTimer = undefined; setSnapshot(latest); }, 350);
      } else { clearTimeout(emptyTimer); emptyTimer = undefined; }
      previous = { ...value, bots }; setSnapshot(previous);
    };
    void invoke<VoiceState>('status').then(value => { if (!latest) receive(value); }).catch(e => { if (active) setError(cleanError(e)); });
    const off = window.desktop.onVoice?.(receive) ?? window.desktop.onState((desktop: { voice?: VoiceState }) => { if (desktop.voice) receive(desktop.voice); });
    const refresh = () => { void invoke<VoiceGsiPlayer[]>('gsi-players').then(value => {
      if (active) setGsi(last => JSON.stringify(last) === JSON.stringify(value) ? last : value);
    }).catch(() => {}); };
    refresh(); const timer = setInterval(refresh, 2000);
    return () => { active = false; off(); clearInterval(timer); clearTimeout(emptyTimer); };
  }, []);
  async function run<T>(action: string, input: object = {}): Promise<T | undefined> {
    setError(''); setPending(true);
    try { const result = await invoke<T>(action, { id: selected, ...input }); setSnapshot(await invoke<VoiceState>('status')); return result; }
    catch (issue) { setError(cleanError(issue)); return undefined; }
    finally { setPending(false); }
  }
  async function login(resume = false) {
    const result = await run<{ account: unknown }>(resume ? 'resume' : 'login-sms');
    if (result) setWizard(selected);
  }
  return <div className="voice-page" data-tour="voice-capture">
    <section className="voice-intro">
      <div className="voice-intro-icon"><AudioLines size={28} /></div>
      <div><span className="voice-eyebrow">OOPZ / TEAM VOICE</span><h2>队伍语音捕获</h2><p>每队连接一个 BOT，绑定选手和教练；暂停画面显示发言人。</p></div>
      <div className="voice-intro-stat"><b>{String(connected).padStart(2, '0')}<i> / 02</i></b><span>频道监听中</span></div>
    </section>
<SubpageLayout label="OOPZ BOT 切换" value={selected} onChange={next => { setSelected(next as 'A' | 'B'); setError(''); }} items={(['A', 'B'] as const).map((id, index) => {
  const entry = state?.bots.find(item => item.id === id), team = teams.find(team => team.id === entry?.teamId);
  return { id, label: 'BOT ' + (index + 1), description: (team?.name || '尚未分配队伍') + ' · ' + (phaseNames[entry?.phase || 'offline'] || '尚未连接'), icon: <Headphones size={17}/> };
})}>
    {error && <p className="voice-error" role="alert">{error}</p>}
    {runtimeBusy && <div className="voice-runtime card" role="status"><LoaderCircle className="voice-spin" size={20} /><div><strong>{state?.runtime.phase === 'downloading' ? '正在下载语音组件' : '正在校验并安装语音组件'}</strong><p>首次连接需要准备运行环境，安装后可直接使用。</p><progress value={state?.runtime.progress || 0} max={1} /></div><b>{Math.round((state?.runtime.progress || 0) * 100)}%</b><button className="button secondary" onClick={() => { void invoke('cancel-install'); }}>取消</button></div>}
    {bot?.loggedIn ? <section className="voice-session card">
      <header className="voice-session-heading"><div className="voice-channel-icon"><Headphones size={24} /></div><div><span className="voice-eyebrow">{teams.find(team => team.id === bot.teamId)?.name || '选择监听队伍'}</span><h3>{bot.phase === 'selecting' || !bot.channel ? '为 BOT 选择一个语音频道' : bot.channel.name.split(' / ').at(-1)}</h3><p>{bot.area?.name || bot.account?.name}{bot.channel ? ` / ${bot.channel.name}` : ' · 登录成功，接着关联队伍和频道'}</p></div><div className="voice-session-actions"><button className="button secondary" disabled={pending || bot.busy} onClick={() => setWizard(bot.id)}><Radio size={14} />{bot.channel ? '更换频道' : '选择频道'}</button>{bot.phase !== 'selecting' && <button className="button secondary" disabled={pending || bot.busy} onClick={() => void run('leave')}><Circle size={12} />停止监听</button>}<button className="voice-icon-button" title="退出此 BOT" aria-label="退出此 BOT" disabled={pending || bot.busy} onClick={() => void run('logout')}><LogOut size={16} /></button></div></header>
      {bot.error && <p className="voice-error" role="alert">{bot.error}</p>}
      <div className="voice-members-heading"><div><h3>频道成员与选手绑定 <span>{bot.members.length}</span></h3><p>从选手池或 GSI 选择，也可输入 SteamID。支持绑定教练。</p></div><div className="voice-live-label"><span className={bot.phase === 'connected' ? 'small-dot' : 'small-dot dim'} />实时发言</div></div>
      {bot.members.length > 0 ? <div className="voice-members"><div className="voice-member-columns"><span>OOPZ 成员</span><span>所属队伍</span><span>选手 / 教练</span><span>STEAMID64</span></div>{bot.members.map(member => <MemberRow key={`${bot.id}:${bot.channel?.id}:${member.uid || member.rtc}`} bot={bot} member={member} teams={teams} context={c} gsi={gsi}
        onSave={saveBinding} />)}</div>
        : <div className="voice-empty"><Users size={32} /><strong>{bot.phase === 'connected' ? '等待频道成员加入' : bot.phase === 'selecting' ? '选择频道后，成员会出现在这里' : '正在连接队伍语音'}</strong><p>{bot.phase === 'connected' ? '名单会自动更新；发言后显示状态。' : 'BOT 入队后自动读取成员。'}</p></div>}
    </section> : <LoginCard key={selected} bot={bot} index={selected === 'A' ? 1 : 2} busy={pending || runtimeBusy || bot?.busy === true} login={login}
      cancel={() => { void invoke('cancel-login', { id: selected }).catch(issue => setError(cleanError(issue))); }} />}
    <footer className="voice-footer"><ShieldCheck size={15} /><span>发言时亮灯，未说话不亮。账号会话加密保存在本机。</span><span className="voice-footer-end">OOPZ SDK <i>/</i> FLUENT VOICE</span></footer>
    </SubpageLayout>
    {wizard && state?.bots.find(bot => bot.id === wizard) && <ChannelWizard bot={state.bots.find(bot => bot.id === wizard)!} teams={teams} onClose={() => setWizard(null)} onJoined={async () => { setSnapshot(await invoke<VoiceState>('status')); setWizard(null); }} />}
  </div>;
}

function Status({ phase }: { phase: string }) {
  return <span className="voice-status" data-live={phase === 'connected'}><i />{phaseNames[phase] || '连接中'}</span>;
}

function LoginCard({ bot, index, busy, login, cancel }: { bot?: VoiceBot; index: number; busy: boolean; login: (resume?: boolean) => Promise<void>; cancel: () => void }) {
  const [change, setChange] = useState(false);
  const waiting = bot?.phase === 'awaiting-code';
  return <section className="voice-login card"><div className="voice-login-art"><div className="voice-orbit"><AudioLines size={58} /></div><span>ONE TEAM. ONE CHANNEL.</span><h3>连接队伍语音</h3><p>连接 OOPZ 账号，绑定队伍选手和教练。</p><div><span><CheckCircle2 size={14} />双队独立监听</span><span><CheckCircle2 size={14} />实际发言检测</span></div></div>
    <div className="voice-login-form">
      <span className="voice-eyebrow">SMS VERIFICATION / 0{index}</span><h3>{bot?.saved && !change ? `继续使用 ${bot.account?.name}` : '使用验证码连接 OOPZ'}</h3><p>在 OOPZ 登录窗口验证手机号，完成后返回此页。</p>
      {bot?.saved && !change ? <><button type="button" className="button primary" disabled={busy} onClick={() => void login(true)}>{busy ? <LoaderCircle className="voice-spin" size={16} /> : <LogIn size={16} />}连接已保存的账号</button><button type="button" className="voice-text-button" disabled={busy} onClick={() => setChange(true)}>使用验证码登录其他账号</button></> : <><ol className="voice-login-steps"><li><i>1</i><span>打开官方窗口，输入 BOT 手机号</span></li><li><i>2</i><span>获取短信验证码并完成登录</span></li><li><i>3</i><span>返回软件，选择队伍和语音频道</span></li></ol><button className="button primary" type="button" disabled={busy} onClick={() => void login()}>{busy ? <LoaderCircle className="voice-spin" size={16} /> : <LogIn size={16} />}{waiting ? '等待官方窗口完成登录…' : busy ? '正在准备连接…' : '使用短信验证码登录'}<ArrowRight size={15} /></button></>}
      {bot?.loginMessage && <p className="voice-login-notice" role="status">{bot.loginMessage}</p>}
      {waiting && <button className="voice-text-button" type="button" onClick={cancel}>取消本次登录</button>}
      <small>验证由 OOPZ 页面处理；登录会话加密保存在本机。</small>
    </div></section>;
}

const MemberRow = memo(function MemberRow({ bot, member, teams, context: c, gsi, onSave }: { bot: VoiceBot; member: VoiceMember; teams: TeamChoice[]; context: PanelContext; gsi: VoiceGsiPlayer[]; onSave: (value: Pick<VoiceBinding, 'uid' | 'steamId' | 'teamId'>) => Promise<void> }) {
  const binding = bot.bindings.find(entry => entry.uid === member.uid);
  const [teamId, setTeam] = useState(binding?.teamId || bot.teamId), [steamId, setSteam] = useState(binding?.steamId || '');
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  useEffect(() => { setTeam(binding?.teamId || bot.teamId); setSteam(binding?.steamId || ''); }, [binding?.teamId, binding?.steamId, bot.teamId]);
  const pool = c.settings.library.players;
  const roster = teams.find(team => team.id === teamId)?.roster || [];
  const selected = pool.find(player => player.steamId === steamId);
  const disabled = pending || !member.uid || member.identityConflict;
  const dirty = steamId !== (binding?.steamId || '') || !!binding && teamId !== binding.teamId;
  async function save(nextSteam = steamId, nextTeam = teamId) {
    if (!nextTeam) return;
    setPending(true); setError('');
    try { await onSave({ uid: member.uid, steamId: nextSteam.trim(), teamId: nextTeam }); }
    catch (error) { setError(cleanError(error)); }
    finally { setPending(false); }
  }
  const playerOptions = useMemo(() => {
    const option = (player: typeof pool[number]) => <option key={player.steamId} value={player.steamId}>{player.name}{player.isCoach ? ' · 教练' : ''} · {player.steamId}</option>;
    return <>
      <optgroup label="当前队伍阵容">{pool.filter(player => roster.includes(player.steamId)).map(option)}</optgroup>
      <optgroup label="选手池其他成员">{pool.filter(player => !roster.includes(player.steamId)).map(option)}</optgroup>
      <optgroup label="GSI · 游戏内名称 / SteamID">{gsi.map(player => <option key={player.steamId} value={player.steamId}>{player.name} · {player.steamId}</option>)}</optgroup>
    </>;
  }, [pool, roster, gsi]);
  return <div className="voice-member" data-speaking={member.speaking}>
    <div className="voice-person"><span className="voice-person-icon">{member.speaking ? <Volume2 size={19} /> : <Mic size={18} />}</span><div><strong>{member.name || (member.identityConflict ? '身份信息冲突' : '等待识别成员')}</strong><small>{member.uid || (member.identityConflict ? '身份信息冲突' : '等待识别成员')}</small><span>{member.speaking ? '正在说话' : member.micMuted === true ? '已静音' : '未发言'}{selected?.isCoach ? ' / 教练' : ''}</span></div></div>
    <label className="voice-sr-only">{member.name} 所属队伍</label><select aria-label={`${member.name} 所属队伍`} value={teamId} disabled={disabled} onChange={e => { setTeam(e.target.value); if (binding) void save(steamId, e.target.value); }}>{teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}</select>
    <select aria-label={`${member.name} 选手或教练`} value={steamId} disabled={disabled} onChange={e => { setSteam(e.target.value); void save(e.target.value); }}>
      <option value="">选择选手 / 教练</option>
      {playerOptions}
      {steamId && !pool.some(player => player.steamId === steamId) && !gsi.some(player => player.steamId === steamId) && <option value={steamId}>手动绑定 · {steamId}</option>}
    </select>
    <div className="voice-steamid"><Input aria-label={`${member.name} SteamID64`} inputMode="numeric" maxLength={17} placeholder="也可直接输入 SteamID64" value={steamId} disabled={disabled} onChange={e => setSteam(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save(); }} /><button type="button" className={`voice-save ${dirty ? 'dirty' : ''}`} aria-label={`保存 ${member.name} 的绑定`} title={dirty ? '保存绑定' : '已保存'} disabled={disabled || !dirty} onClick={() => void save()}>{pending ? <LoaderCircle size={15} className="voice-spin" /> : <Check size={16} />}</button></div>
    {error && <p className="voice-row-error" role="alert">{error}</p>}
  </div>;
}, (a, b) => {
  if (a.teams !== b.teams || a.gsi !== b.gsi || a.onSave !== b.onSave || a.bot.teamId !== b.bot.teamId ||
      a.member.uid !== b.member.uid || a.member.name !== b.member.name || a.member.identityConflict !== b.member.identityConflict ||
      a.member.speaking !== b.member.speaking || a.member.micMuted !== b.member.micMuted) return false;
  const before = a.bot.bindings.find(x => x.uid === a.member.uid), after = b.bot.bindings.find(x => x.uid === b.member.uid);
  return before?.teamId === after?.teamId && before?.steamId === after?.steamId;
});

function ChannelWizard({ bot, teams, onClose, onJoined }: { bot: VoiceBot; teams: TeamChoice[]; onClose: () => void; onJoined: () => Promise<void> }) {
  const [step, setStep] = useState(0), [teamId, setTeam] = useState(bot.teamId || teams[0]?.id || '');
  const [areas, setAreas] = useState<VoiceRoom[]>([]), [channels, setChannels] = useState<VoiceRoom[]>([]);
  const [area, setArea] = useState<VoiceRoom | null>(null), [channel, setChannel] = useState<VoiceRoom | null>(null);
  const [search, setSearch] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const request = useRef(0), dialog = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose), busyRef = useRef(busy);
  closeRef.current = onClose; busyRef.current = busy;
  const visible = useModalSlot('voice-channel-picker', true, 55);
  useEffect(() => {
    if (!visible) return;
    const prior = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); closeRef.current(); }
      if (event.key === 'Tab') {
        const focusable = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),[tabindex="0"]') || []);
        if (!focusable.length) { event.preventDefault(); return; }
        const first = focusable[0], last = focusable.at(-1)!;
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', keys);
    return () => { document.removeEventListener('keydown', keys); prior?.focus(); };
  }, [visible]);
  useEffect(() => () => { request.current++; }, []);
  async function next() {
    setBusy(true); setError('');
    try { setAreas(await invoke<VoiceRoom[]>('areas', { id: bot.id })); setStep(1); }
    catch (error) { setError(cleanError(error)); }
    finally { setBusy(false); }
  }
  async function chooseArea(value: VoiceRoom) {
    const revision = ++request.current;
    setArea(value); setChannel(null); setChannels([]); setBusy(true); setError('');
    try { const result = await invoke<VoiceRoom[]>('channels', { id: bot.id, area: value.id }); if (revision === request.current) setChannels(result); }
    catch (error) { if (revision === request.current) setError(cleanError(error)); }
    finally { if (revision === request.current) setBusy(false); }
  }
  async function join() {
    setBusy(true); setError('');
    try { await invoke('join', { id: bot.id, teamId, area, channel }); await onJoined(); }
    catch (error) { setError(cleanError(error)); }
    finally { setBusy(false); }
  }
  if (!visible) return null;
  return <div className="voice-modal-backdrop"><div ref={dialog} className="voice-modal" tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="voice-wizard-title">
    <header><div className="voice-wizard-mark"><Headphones size={22} /></div><div><span className="voice-eyebrow">{bot.account?.name} / OOPZ BOT {bot.id === 'A' ? '01' : '02'}</span><h2 id="voice-wizard-title">{step === 0 ? '这个 BOT 监听哪支队伍？' : '选择队伍所在的语音频道'}</h2></div><button type="button" className="voice-icon-button" aria-label="关闭频道选择" disabled={busy} onClick={onClose}><X size={20} /></button></header>
    <div className="voice-wizard-steps"><span data-active={step === 0}><i>{step > 0 ? <Check size={12} /> : '1'}</i>关联队伍</span><div /><span data-active={step === 1}><i>2</i>选择频道</span></div>
    {step === 0 ? <div className="voice-team-picker">{teams.map(team => <button className={teamId === team.id ? 'selected' : ''} type="button" key={team.id} onClick={() => setTeam(team.id)}><span className="voice-team-logo">{team.logo ? <img src={team.logo} alt="" /> : <Users size={24} />}</span><div><strong>{team.name}</strong><small>{team.slot ? `比赛队伍 ${team.slot}` : '战队资料库'} · {team.roster.length} 位成员</small></div><span className="voice-select-dot">{teamId === team.id && <Check size={13} />}</span></button>)}<p>成员默认加入此队伍，选手和教练可单独绑定。</p></div>
      : <div className="voice-room-picker"><div className="voice-room-toolbar"><span><Users size={14} />{teams.find(team => team.id === teamId)?.name}</span><InputGroup><InputGroupAddon><Search size={14} /></InputGroupAddon><InputGroupInput aria-label="搜索域或语音频道" placeholder="搜索域或语音频道" value={search} onChange={e => setSearch(e.target.value)} /></InputGroup><button type="button" className="voice-icon-button" title="刷新频道" aria-label="刷新频道" disabled={busy} onClick={() => void (area ? chooseArea(area) : next())}><RefreshCw size={15} /></button></div>
        <div className="voice-room-columns"><div><h3>选择域 <small>{areas.length}</small></h3>{areas.filter(room => room.name.toLowerCase().includes(search.toLowerCase()) || room.id === area?.id).map(room => <button type="button" key={room.id} className={room.id === area?.id ? 'selected' : ''} disabled={busy} onClick={() => void chooseArea(room)}><span>{room.name}</span><ChevronRight size={14} /></button>)}{!areas.length && <p>此账号尚未加入任何域。</p>}</div><div><h3>语音频道 <small>{channels.length || ''}</small></h3>{busy ? <div className="voice-room-empty"><LoaderCircle size={23} className="voice-spin" /><p>正在获取频道…</p></div> : !area ? <div className="voice-room-empty"><Radio size={30} /><p>先从左侧选择一个域</p></div> : channels.filter(room => room.name.toLowerCase().includes(search.toLowerCase())).map(room => <button type="button" key={room.id} className={room.id === channel?.id ? 'selected voice-channel-choice' : 'voice-channel-choice'} onClick={() => setChannel(room)}><Volume2 size={16} /><span>{room.name}</span>{room.id === channel?.id && <Check size={15} />}</button>)}{area && !busy && !channels.length && <p>此域暂无可加入的语音频道。</p>}</div></div></div>}
    {error && <p className="voice-error" role="alert">{error}</p>}
    <footer><span>{step === 0 ? '1 / 2 · 先关联队伍' : channel ? `${area?.name} / ${channel.name}` : '2 / 2 · 选择一个语音频道'}</span><div>{step === 1 && <button className="button secondary" type="button" disabled={busy} onClick={() => setStep(0)}><ArrowLeft size={14} />上一步</button>}<button className="button primary" type="button" disabled={busy || !teamId || step === 1 && !channel} onClick={() => void (step === 0 ? next() : join())}>{busy ? <LoaderCircle size={15} className="voice-spin" /> : step === 0 ? <ArrowRight size={15} /> : <Headphones size={15} />}{step === 0 ? '下一步 · 选择频道' : '加入并监听'}</button></div></footer>
  </div></div>;
}
