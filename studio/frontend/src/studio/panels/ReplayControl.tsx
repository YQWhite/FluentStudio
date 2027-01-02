import { Input } from '@/components/ui/input';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Cable, Circle, Copy, Download, Film, Globe2, LockKeyhole, MonitorPlay, Play, Radio, RefreshCw, Settings2, Square, Wifi } from 'lucide-react';
import { accountRequest, useAccount } from '../../state/account';
import { openAccountDialog } from '../../components/Account';
import { UpdateSettings } from '../../components/ClientNotifications';
import { GsiInstallationPanel } from '../../components/GsiInstallPrompt';
import { HlaeSetupPanel } from '../../components/HlaeSetup';
import { replayIsPreparing, type DesktopState, type ReplayConfig, type ReplayStatus } from '../../types';
import { ReplayTransport } from '../ReplayTransport';
import '../../styles/replay-control.css';
import { trackInputSave } from '../../design/save-feedback';

const initial: ReplayConfig = { gotvDelay: 5, pre: 3, post: 2, ndiName: '', retentionRounds: 2 };
const invoke = (action: string, value: object = {}) =>
  window.desktop ? trackInputSave(action === 'status' ? 'GET' : 'PATCH', () => window.desktop!.invoke('replay', { ...value, action }) as Promise<ReplayStatus>) : undefined;

function useReplay(isMain: boolean) {
  const [state, setState] = useState<ReplayStatus>(), [error, setError] = useState('');
  const [pending, setPending] = useState(0), [stopping, setStopping] = useState(false);
  const revision = useRef(0);
  const run = useCallback(async (action: string, data?: object) => {
    if (action === 'stop') setStopping(true);
    setPending(count => count + 1);
    setError('');
    try {
      const value = await invoke(action, data);
      if (value) {
        revision.current++;
        setState(value);
      }
      return value;
    }
    catch (issue) { setError(issue instanceof Error ? issue.message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/, '') : '回放操作失败'); }
    finally {
      setPending(count => count - 1);
      if (action === 'stop') setStopping(false);
    }
  }, []);
  const pollDelay = isMain ? (pending || state?.playing ? 250 : 650) : 1000;
  useEffect(() => {
    if (!window.desktop) return;
    let active = true;
    let timer: number;
    const refresh = async () => {
      const startedAtRevision = revision.current;
      try {
        const value = await invoke('status');
        // A command that completed during this poll already supplied a newer snapshot.
        if (active && value && startedAtRevision === revision.current) setState(value);
      } catch {
        // Retry transient polling failures on the next tick.
      } finally {
        if (active) timer = window.setTimeout(refresh, pollDelay);
      }
    };
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [pollDelay]);
  return { state, busy: pending > 0 || !!state?.busy, stopping, error: error || state?.error, run };
}

function Tag({ active, role, children }: { active?: boolean; role?: 'status'; children: string }) {
  return <span className={`replay-tag${active ? ' on' : ''}`} role={role}><i />{children}</span>;
}

function Login() {
  return <button type="button" className="button primary" onClick={() => openAccountDialog()}>登录账号</button>;
}

function InstallNdi({ state, busy, run }: ReturnType<typeof useReplay>) {
  return <>
    <button type="button" className="button secondary" disabled={busy || state?.recording || state?.playing}
      onClick={() => void run('install-environment')}><Download size={15}/>
      {state?.busy === 'install-environment' ? '正在安装 NDI 组件…' : '安装 NDI 组件'}
    </button>
    {state?.notice && <p role="status">{state.notice}</p>}
  </>;
}

function ReplayNetwork({ replay, main, allowed }: { replay: ReturnType<typeof useReplay>; main: boolean; allowed: boolean }) {
  const { state, busy, run } = replay;
  const [open, setOpen] = useState(false), [code, setCode] = useState(''), [copied, setCopied] = useState('');
  const [device, setDevice] = useState('');
  const network = state?.network;
  const devices = network?.devices ?? [];
  const selectedDevice = devices.find(item => item.id === device)?.id ?? (devices.length === 1 ? devices[0].id : '');
  const remote = network?.mode === 'p2p';
  const disabled = !allowed || busy || !state?.configured || state.playing || state.recording;
  const expanded = open || (!main && allowed && !state?.paired);
  const copy = async (value: string, label: string) => {
    try { await navigator.clipboard.writeText(value); setCopied(label + '已复制'); }
    catch { setCopied('无法访问剪贴板，请手动复制'); }
  };
  return <div className="replay-card replay-network">
    <div className="replay-network-heading">
      <div><h3>{remote ? <Globe2 size={17}/> : <Wifi size={17}/>} 回放网络</h3>
        <p>{network?.message || '等待设备登记'}{state?.paired && network?.peerName ? ' · ' + network.peerName : ''}</p></div>
      {(main || !allowed || state?.paired) && <button type="button" className="button secondary" onClick={() => setOpen(value => !value)}
        aria-expanded={expanded} aria-controls="replay-network-settings"><Settings2 size={16}/>网络配置</button>}
    </div>
    {network?.compatibility?.compatible === true && <p className="replay-network-note">服务器已确认两端兼容，可独立更新。</p>}
    {network?.compatibility?.compatible === false && <p className="replay-error" role="alert">主端与 Replay 协议不兼容，请更新不兼容的客户端</p>}
    {main && network?.code && !state?.paired && <div className="replay-network-details">
      <label>当前主机配对码<Input value={network.code} readOnly onFocus={event => event.currentTarget.select()} /></label>
      <button type="button" className="button secondary" onClick={() => void copy(network.code!, '配对码')}><Copy size={15}/>复制</button>
    </div>}
    {expanded && <div className="replay-network-settings" id="replay-network-settings">
      {main && <div className="replay-network-modes">
        <button type="button" className="button secondary" aria-pressed={!remote} disabled={disabled || !!state?.paired || (!remote && !!state?.waiting)}
          onClick={() => { setCopied(''); void run('set-network', { mode: 'lan' }); }}><Wifi size={16}/>局域网 · 默认</button>
        <button type="button" className="button secondary" aria-pressed={remote} disabled={disabled || !!state?.paired || (remote && !!state?.waiting)}
          onClick={() => { setCopied(''); void run('set-network', { mode: 'p2p' }); }}><Globe2 size={16}/>远程直连</button>
        <button type="button" className="button secondary" disabled={disabled || !!state?.paired || !state?.waiting}
          onClick={() => { setCopied(''); void run('set-network', { mode: remote ? 'p2p' : 'lan' }); }}><RefreshCw size={15}/>刷新配对码</button>
      </div>}
      {!main && !state?.paired && <form className="replay-network-pair" onSubmit={event => {
        event.preventDefault();
        if (selectedDevice && code.length === 6) void run('pair-device', { device: selectedDevice, code }).then(value => { if (value) setCode(''); });
      }}>
        <label>选择主机<select value={selectedDevice} onChange={event => setDevice(event.target.value)} required disabled={disabled || !devices.length}>
          <option value="">{devices.length ? '请选择主机' : '暂无可配对的主机'}</option>
          {devices.map(item => <option key={item.id} value={item.id}>{item.name} · {item.mode === 'p2p' ? '远程' : '局域网'}</option>)}
        </select></label>
        <label>配对码<Input value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
          placeholder="输入主机显示的 6 位数字" inputMode="numeric" autoComplete="off" required disabled={disabled} /></label>
        <div className="replay-actions">
          <button type="submit" className="button primary" disabled={disabled || !selectedDevice || code.length !== 6}><Cable size={16}/>连接主机</button>
          <button type="button" className="button secondary" disabled={disabled} onClick={() => void run('refresh-devices')}><RefreshCw size={15}/>刷新设备</button>
        </div>
      </form>}
      {!main && state?.paired && <button type="button" className="button secondary" disabled={disabled} onClick={() => void run('disconnect')}>断开连接</button>}
      {main && <p>{remote ? '远程模式优先使用公网 IPv4，无法直连时使用 EasyTier。两端连接需管理员权限。'
        : '副机登录同一账号，在设备列表中选择这台主机并输入配对码。'}</p>}
      {main && remote && network?.peerIp && <div>
        <p>{network.ndi === 'manual' ? '在 NDI Access Manager 的 External Sources 添加副机地址，然后重启主机 OBS。'
          : network.ndi ? '副机 NDI 源已添加；主机 OBS 已打开时需重启。'
          : '启动远程网络后，主机才能添加 NDI 外部源。'}</p>
        <button type="button" className="button secondary" onClick={() => void copy(network.peerIp!, '副机虚拟地址')}><Copy size={15}/>{network.peerIp}</button>
      </div>}
    </div>}
    {copied && <span className="replay-network-note" role="status">{copied}</span>}
  </div>;
}

export default function ReplayControl() {
  const account = useAccount();
  const replay = useReplay(true);
  const { state, busy, stopping, error, run } = replay;
  const [draft, setDraft] = useState<ReplayConfig>();
  const [downloadError, setDownloadError] = useState('');
  const config = draft ?? { ...initial, ...state?.config };
  const lastRound = state?.latestRecordedRound;
  const canPlay = !!state?.paired && state.obsReady && state.peerReady && !state.playing && !busy;
  useEffect(() => {
    if (account?.user && state?.configured && !state.waiting) void run('wait');
  }, [account?.user?.id, state?.configured, run]);
  const edit = (name: keyof ReplayConfig, value: string | number) => setDraft({ ...config, [name]: value });
  return <section className="replay-page" data-tour="kill-replay">
    <header className="replay-hero">
      <div><small>FLUENT STUDIO / INSTANT REPLAY</small><h2>副机击杀回放</h2><p>主机检测击杀后，副机预切到击杀者视角。片段由导播选择上屏。</p></div>
      <button type="button" className="button secondary" onClick={() => {
        setDownloadError('');
        void window.desktop?.invoke('replay-download').catch(issue => setDownloadError(issue.message));
      }}><Download size={16}/>下载副机应用</button>
    </header>
    <div className="replay-status">
      <Tag active={state?.paired}>{state?.paired ? '副机已配对' : '等待副机'}</Tag>
      <Tag active={state?.peerReady}>{state?.peerReady ? '副机录制就绪' : '副机尚未启用录制'}</Tag>
      <Tag active={state?.obsReady}>{state?.obsReady ? '主机 OBS 就绪' : '主机 OBS 尚未配置'}</Tag>
      {state?.playing && <Tag active role="status">{replayIsPreparing(state) ? '正在准备回放…' : '回放上屏中'}</Tag>}
    </div>
    {(error || downloadError) && <p className="replay-error" role="alert">{error || downloadError}</p>}
    <ReplayNetwork replay={replay} main allowed={true} />
    {false ? <div className="replay-card"><h3>使用同一账号配对</h3><p>主机和副机各占一个设备位置。</p><div className="replay-actions"><Login /><InstallNdi {...replay} /></div></div> : <div className="replay-grid">
      <form className="replay-card" onSubmit={event => {
        event.preventDefault();
        // 保存确认后只清除已提交的草稿，保留等待期间继续填写的内容。
        void run('save-config', config).then(saved => {
          if (saved) setDraft(current => current === draft ? undefined : current);
        });
      }}>
        <h3><Radio size={17} /> GOTV 时间差</h3>
        <p>流 1 延迟按 0 秒计算。输入流 2 的比赛服延迟后同步给副机。</p>
        <label>2 流 GOTV 延迟（秒）<Input type="number" min="0" max="180" step=".1" value={config.gotvDelay} required onChange={event => edit('gotvDelay', event.target.valueAsNumber)} /></label>
        <div className="replay-field-row"><label>击杀前（秒）<Input type="number" min="1" max="10" step=".1" value={config.pre} required onChange={event => edit('pre', event.target.valueAsNumber)} /></label>
          <label>击杀后（秒）<Input type="number" min="1" max="8" step=".1" value={config.post} required onChange={event => edit('post', event.target.valueAsNumber)} /></label></div>
        <p>{config.gotvDelay < config.pre ? '比赛服延迟短于“击杀前”时长时，片段可能缺少击杀前画面。' : '时间窗口决定预切时机和片段长度；副机 GSI 可确认击杀。'}</p>
        <label>NDI 源名称（可选）<Input type="text" maxLength={120} value={config.ndiName} placeholder={state?.ndiName || '配对后自动填写'} onChange={event => edit('ndiName', event.target.value)} /></label>
        <label>自动清理 · 保留最近回合数<Input type="number" min={1} max={20} step={1} required
          value={Number.isNaN(config.retentionRounds) ? '' : config.retentionRounds}
          onChange={event => edit('retentionRounds', event.currentTarget.valueAsNumber)} /></label>
        <button type="submit" className="button primary" disabled={busy || !state?.configured || !draft}>保存设置</button>
      </form>
      <div className="replay-card">
        <h3><Cable size={17} /> 配对与演播</h3>
        <p>此处仅配置配对；回放需桌面服务。</p>
        <div className="replay-actions">
          <button className="button secondary" disabled={busy || !state?.configured || state.playing} onClick={() => void run(state?.waiting ? 'disconnect' : 'wait')}>{state?.waiting ? '停止配对与抓取' : '开始等待副机'}</button>
          <button className="button secondary" disabled={busy || !state?.configured || state.playing} onClick={() => void run('setup')}><MonitorPlay size={15} />{state?.busy === 'setup' ? (state.obsConnected ? '正在配置 OBS 场景…' : '正在等待 OBS 就绪…') : '配置主机 OBS'}</button>
          {state?.recoveryRequired && <button className="button secondary" disabled={busy} onClick={() => void run('reconnect-obs')}><RefreshCw size={15}/>重新连接主机 OBS</button>}
          {state?.recoveryRequired && <button className="button secondary" disabled={busy} onClick={() => {
            if (window.confirm('请先在 OBS 确认直播画面已恢复。确认后将停止副机回放。')) void run('confirm-live');
          }}>确认直播已恢复</button>}
          <InstallNdi {...replay} />
          {state?.playing && <button className="button secondary" disabled={stopping || state.busy === 'stop'} onClick={() => void run('stop')}><Square size={15} />返回直播</button>}
        </div>
        <p>首次使用需安装 NDI。启用 OBS WebSocket 前先关闭 OBS。</p>
      </div>
    </div>}
    {true && <div className="replay-card">
      <h3><Film size={17}/> 副机片段</h3>
      <div className="replay-round-action">
        <button type="button" className="button primary" disabled={!lastRound || !canPlay} onClick={() => void run('play-last-round')}><Play size={15}/>播放已录制的最后一回合</button>
        <small aria-live="polite">{lastRound ? `${lastRound.label.replace(/:(\d+)$/, ' · 第 $1 回合')} · ${lastRound.count} 段` : '等待副机完成一回合的录制'}</small>
      </div>
      {state && <ReplayTransport state={state} invoke={run} />}
      {state?.clips.length ? <ul className="replay-clips">{state.clips.map(clip => <li key={clip.id}><div><strong>{clip.player || '选手'}{(clip.count ?? 1) > 1 && ` · ${clip.count} 杀`}</strong><small>{clip.round} · {new Date(clip.time).toLocaleTimeString('zh-CN')}</small></div>
        <Tag active={clip.confirmed}>{clip.confirmed ? '视角已确认' : '视角未确认'}</Tag>
        <button type="button" className="button secondary" disabled={!canPlay} onClick={() => void run('play', { id: clip.id })}><Play size={15}/>播放</button></li>)}</ul>
        : <p className="replay-empty">配对并配置副机 OBS 后，比赛击杀会生成片段。</p>}
    </div>}
  </section>;
}

export function ReplayStation({ desktop, setup = false }: { desktop: DesktopState; setup?: boolean }) {
  const account = useAccount();
  const replay = useReplay(false);
  const { state, busy, error, run } = replay;
  const [loginError, setLoginError] = useState('');
  return <section className="replay-page">
    <div className="replay-status">
      <Tag active={state?.paired}>{state?.paired ? '已连接主机' : '等待主机配对'}</Tag>
      <Tag active={state?.synchronized}>{state?.synchronized ? '主机配置已同步' : '等待比赛配置'}</Tag>
      <Tag active={state?.gsiConnected}>{state?.gsiConnected ? 'GSI 已收到游戏数据' : 'GSI 等待游戏数据'}</Tag>
      <Tag active={state?.recording}>{state?.recording ? 'OBS 正在缓冲' : state?.obsRestartRequired ? 'OBS 需要重启' : 'OBS 未开始录制'}</Tag>
    </div>
    {(error || loginError || account?.error) && <p className="replay-error" role="alert">{error || loginError || account?.error}</p>}
    {!setup && <ReplayNetwork replay={replay} main={false} allowed={true} />}
    <div className="replay-grid">
      {!setup && (!account?.user ? <div className="replay-card"><h3>登录后选择主机</h3><p>请使用与直播主机相同的账号。</p><Login /></div> :
        <div className="replay-card"><h3><Wifi size={18}/> 配对状态</h3>
          <p>在主机打开「副机击杀回放」，将显示的配对码填到上方。</p>
          {!state?.configured && <button className="button secondary" onClick={() => openAccountDialog("login")}>登录配对设备</button>}
          <p className="replay-readonly"><LockKeyhole size={15}/> HUD 与选手素材只读，跟随同账号主机。</p>
        </div>)}
        <div className="replay-card"><h3><MonitorPlay size={18}/> 副机环境</h3><p>首次配置前安装 NDI 组件。自动启用 OBS WebSocket 需要先关闭 OBS。</p>
          <div className="replay-actions"><button className="button primary" disabled={busy || !state?.configured || !state.paired || state.recording || state.playing} onClick={() => void run('setup')}><Circle size={15}/>{state?.busy === 'setup' ? (state.obsConnected ? '正在配置 OBS 录制…' : '正在等待 OBS 就绪…') : state?.obsRestartRequired ? '重新连接并开始录制' : '配置 OBS 并开始录制'}</button>
            {state?.recording && <button className="button secondary" disabled={busy || state.playing} onClick={() => void run('pause-capture')}><Square size={15}/>停止录制</button>}
            <InstallNdi {...replay} />
          </div>
          {state?.obsRestartRequired && <p role="status">关闭副机 OBS 后，点击“重新连接并开始录制”。Fluent 将启动 OBS 并检查回放缓冲。</p>}
          {state?.ndiName && <p>NDI：{state.ndiName}</p>}
          <p>自动切视角需要副机的 CS2 观战窗口在前台。</p>
        </div>
      </div>
    <GsiInstallationPanel gameConnected={!!state?.gsiConnected} autoInstalling={state?.gsiInstalling} autoScan={state?.gsiAutoScan} />
    {setup && <HlaeSetupPanel />}
    {setup && desktop.update && <div className="replay-card"><UpdateSettings desktop={desktop} replay/></div>}
  </section>;
}
