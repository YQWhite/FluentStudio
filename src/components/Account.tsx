import { ArrowRight, Check, CheckCircle2, Cloud, Copy, Gift, ImagePlus, Link2, LockKeyhole, LogOut, Mail, Plus, Power, RefreshCw, Settings2, ShieldCheck, UserRound, Users, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { accountElapsed, accountRequest, refreshAccount, formatDuration, tierNames, useAccount } from "../state/account";
import "../styles/account.css";
import type { CloudSyncState, DesktopState } from '../types';
import { useModalSlot } from '../state/modal-queue';
import CropDialog from '../studio/CropDialog';

type AccountView = "login" | "profile" | "redeem";
export function openAccountDialog(view: AccountView = "login") {
  window.dispatchEvent(new CustomEvent("fluent-account-open", { detail: view }));
}
function reasonText(reason?: string) {
  const labels: Record<string, string> = {
    time_exhausted: "可使用时长已用尽，请激活兑换码。",
    concurrent_session: "该账号正在另一台设备使用，请先停用另一会话。",
    account_disabled: "账号已停用，请联系管理员。",
    lease_expired: "使用会话已失效，请重新启用 UI。",
  };
  return reason ? labels[reason] || reason : "暂时无法启用 UI，请检查账号时长与网络连接。";
}
export function AccountUsage() {
  const account = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const enabled = !!account?.usageEnabled;
  const running = enabled && !!account?.usage?.allowed;
  const usage = account?.usage;
  const elapsed = running ? accountElapsed() : 0;
  const reset = usage?.resetAt && usage.serverNow ? Math.max(0, (usage.resetAt - usage.serverNow) / 1000 - elapsed) : null;
  // 按手动开关状态提交启停请求。开启请求成功后，仍需用服务端返回的授权状态判断能否输出。
  async function toggle() {
    if (!account?.user) { openAccountDialog("login"); return; }
    setBusy(true); setError("");
    try {
      const data = await accountRequest(enabled ? "stop" : "start", {});
      if (!enabled && !data.usage?.allowed) setError(reasonText(data.usage?.reason));
    } catch (failure) { setError(failure instanceof Error ? failure.message : "操作失败"); }
    finally { setBusy(false); }
  }
  return <div className="account-usage-control">
    <span className={`account-usage ${running && usage?.unlimited ? "flagship" : ""}`} title={account?.user ? `剩余可使用时长：${usage?.unlimited ? "不限时" : formatDuration(usage?.remainingSeconds)}` : "登录后可手动启用 UI"}>
      {!running ? <span>UI 已停用 · 不计时</span> : usage?.unlimited ? <span>旗舰版</span> : <>
        <span>本次 <b>{formatDuration((usage?.sessionUsedSeconds || 0) + elapsed)}</b> / {formatDuration(usage?.totalSeconds)}</span>
        {account?.user?.tier === "developer" && reset !== null && <span className="reset">—— {formatDuration(reset)} 后重置</span>}
      </>}
    </span>
    <button type="button" className={`account-master ${enabled ? "enabled" : ""}`} role="switch" aria-checked={enabled} aria-label="启用 UI" title={enabled ? "停用 UI，停止输出与计时" : "手动启用后开始输出与计时"} disabled={busy} onClick={() => void toggle()}>
      <Power size={12} /><span>{busy ? "请稍候…" : enabled ? "停用 UI" : "启用 UI"}</span>
    </button>
    {error && createPortal(<div className="account-action-error" role="alert"><span>{error}</span><button type="button" aria-label="关闭提示" onClick={() => setError("")}><X size={14} /></button></div>, document.body)}
  </div>;
}

export function cloudSyncStatus(state: CloudSyncState | undefined) {
  if (!state) return '正在读取同步设置…';
  return ({ idle: state.enabled ? '等待自动同步' : '云同步已关闭', prompt: '请选择是否启用云同步', disabled: '云同步已关闭', checking: '正在检查云端配置…', downloading: '正在恢复云端配置…', uploading: '正在保存到云端…', synced: '配置已同步', conflict: '两端都有修改，请选择要保留的配置', error: '同步暂未完成，可稍后重试' })[state.phase];
}
function CloudSyncSettings({ state, busy, action,workspacePaused=false }: { state?: CloudSyncState; busy: boolean; action: (name: string, payload?: unknown) => void; workspacePaused?:boolean }) {
  const moving = !!state && ['checking', 'downloading', 'uploading'].includes(state.phase);
  return <section className="account-cloud-sync" aria-label="云同步设置">
    <div className="account-cloud-heading"><Cloud size={19}/><div><strong>个人云同步</strong><p>{workspacePaused?'工作空间使用独立同步；离开后恢复个人配置。空间内不能修改个人同步。':'自动保存完整配置、画布与素材，换设备后继续使用。'}</p></div><button type="button" role="switch" aria-label="个人云同步" aria-checked={!!state?.enabled} className={`account-sync-switch${state?.enabled ? ' enabled' : ''}`} disabled={busy || workspacePaused || !state || !window.desktop} onClick={() => action('cloud-sync-set-enabled', { enabled: !state?.enabled })}><i/></button></div>
    <p className={`account-sync-state${state?.phase === 'error' || state?.phase === 'conflict' ? ' attention' : ''}`} role="status">{cloudSyncStatus(state)}</p>
    {state?.lastSyncedAt && <p className="account-sync-date">上次同步：{new Date(state.lastSyncedAt).toLocaleString('zh-CN')}</p>}
    {state?.error && <p className="account-sync-error" role="alert">{state.error}</p>}
    {!!state?.localRecovery?.length && <div className="account-sync-conflict"><p>旧版配置的账号归属无法确认，已隔离保留。确认属于自己后，可导入当前个人配置。</p>{state.localRecovery.map(backup => <div key={backup.id}><small>{backup.path}</small><button type="button" className="button secondary" disabled={busy || workspacePaused} onClick={() => action('local-work-copy-import', {id:backup.id})}>导入个人配置</button></div>)}</div>}
    {moving && <progress className="account-sync-progress" aria-label="云同步进度" max={1} value={Math.max(0, Math.min(1, state.progress))}/>}
    {workspacePaused?<p className="account-sync-state">个人配置保持独立，离开工作空间后继续同步。</p>:state?.phase === 'conflict' ? <div className="account-sync-conflict"><p>保留的配置将同步到另一端。请选择你希望继续使用的一份。</p><button type="button" className="button secondary" disabled={busy} onClick={() => action('cloud-sync-use-cloud')}>使用云端配置</button><button type="button" className="button secondary" disabled={busy} onClick={() => action('cloud-sync-use-local')}>保留本机并上传</button></div> : <button type="button" className="button secondary account-sync-now" disabled={busy || !state?.enabled || moving} onClick={() => action('cloud-sync-now')}><RefreshCw size={13}/>立即同步</button>}
  </section>;
}
export function WorkspaceSettings({ desktop, busy, run }: { desktop?: DesktopState; busy: boolean; run: (action: string, payload?: unknown, notice?: string) => Promise<boolean> }) {
  const state = desktop?.workspace, workspace = state?.workspace, sync = desktop?.workspaceSync;
  const account = useAccount();
  const [joinCode, setJoinCode] = useState(() => new URLSearchParams(location.search).get('workspace') || '');
  const [joinPassword, setJoinPassword] = useState('');
  const [spaceName, setSpaceName] = useState('');
  const [spacePassword, setSpacePassword] = useState('');
  const [passwordEnabled, setPasswordEnabled] = useState(false);
  const [avatar, setAvatar] = useState('');
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [verificationCode, setVerificationCode] = useState('');
  const [verificationSent, setVerificationSent] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [shareLink, setShareLink] = useState('');
  const [localError, setLocalError] = useState('');
  const [entry, setEntry] = useState<'create' | 'join'>(() => new URLSearchParams(location.search).has('workspace') ? 'join' : 'create');
  const [section, setSection] = useState<'overview' | 'members' | 'settings'>('overview');
  const [creatingStep, setCreatingStep] = useState<'details' | 'verify'>('details');
  const [sharing, setSharing] = useState(false);
  const eligible = !!state?.eligible, admin = workspace?.role === 'admin';
  const moving = !!sync && ['checking', 'uploading', 'downloading'].includes(sync.phase);
  useEffect(() => {
    setSpaceName(workspace?.name || '');
    setPasswordEnabled(!!workspace?.passwordEnabled);
    setAvatar(''); setSpacePassword(''); setShareLink(''); setConfirmExit(false);
  }, [workspace?.id, workspace?.name, workspace?.passwordEnabled, workspace?.avatar]);
  useEffect(() => { setSection('overview'); setLocalError(''); }, [workspace?.id]);
  useEffect(() => { if (state?.canCreate === false) setEntry('join'); }, [state?.canCreate]);

  function pickAvatar(file?: File) {
    setLocalError('');
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setLocalError('请选择 PNG、JPEG 或 WebP 图片。'); return; }
    if (file.size > 15 * 1024 * 1024) { setLocalError('头像原图不能大于 15 MB。'); return; }
    setCropFile(file);
  }
  function parseInvite(value: string) {
    const input = value.trim();
    try { const url = new URL(input); return (url.searchParams.get('code') || url.searchParams.get('workspace') || input).toUpperCase(); }
    catch { return input.toUpperCase(); }
  }
  async function copyLink() {
    if (sharing) return;
    setSharing(true); setLocalError('');
    try {
      const result = await window.desktop?.invoke('workspace-share-link');
      if (!result?.url) throw new Error('暂时无法生成邀请链接，请稍后重试。');
      setShareLink(result.url);
      try { await navigator.clipboard.writeText(result.url); }
      catch { setLocalError('链接已生成，请选中下方链接手动复制。'); }
    } catch (error) { setLocalError(error instanceof Error ? error.message : '生成邀请链接失败。'); }
    finally { setSharing(false); }
  }
  async function saveSpace(event: FormEvent) {
    event.preventDefault();
    const ok = await run('workspace-settings', { name: spaceName.trim(), passwordEnabled, ...(spacePassword ? { password: spacePassword } : {}), avatar: avatar || workspace?.avatar || null }, '空间设置已保存。');
    if (ok) { setSpacePassword(''); setAvatar(''); }
  }
  // 需要邮箱验证的账号先请求验证码，再用当前表单草稿提交创建。返回上一步修改资料时沿用已发送的验证码。
  async function createSpace(event: FormEvent) {
    event.preventDefault();
    if (creatingStep === 'details' && !account?.user?.registrationId) {
      if (!verificationSent) {
        const ok = await run('workspace-verification-code', undefined, '验证码已发送到注册邮箱。');
        if (!ok) return;
        setVerificationSent(true);
      }
      setCreatingStep('verify');
      return;
    }
    const ok = await run('workspace-create', { name: spaceName.trim(), password: passwordEnabled ? spacePassword : undefined, avatar: avatar || undefined, code: account?.user?.registrationId ? undefined : verificationCode }, '工作空间已创建，正在同步初始配置。');
    if (ok) { setVerificationCode(''); setVerificationSent(false); setAvatar(''); setCreatingStep('details'); }
  }
  const avatarPicker = <div className="team-avatar-picker">
    <label className="team-avatar-upload" title="上传并裁剪空间头像">
      {avatar || workspace?.avatar ? <img src={avatar || workspace?.avatar || ''} alt="空间头像预览" /> : <ImagePlus size={25} />}
      <span><ImagePlus size={12} /></span>
      <input aria-label="上传空间头像" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={event => { pickAvatar(event.target.files?.[0]); event.target.value = ''; }} />
    </label>
    <div><strong>{avatar ? '新头像已裁剪' : '空间头像'}</strong><p>点击选择图片，裁剪后预览。</p><small>PNG / JPEG / WebP · 原图最大 15 MB</small></div>
  </div>;
  const passwordFields = <div className="team-password-block">
    <label className="team-setting-row"><span><LockKeyhole size={16} /><span><strong>加入需要密码</strong><small>邀请链接与密码一起交给你的团队。</small></span></span><input type="checkbox" role="switch" aria-label="加入空间需要密码" checked={passwordEnabled} disabled={busy} onChange={event => setPasswordEnabled(event.target.checked)} /></label>
    {passwordEnabled && <label className="account-field"><span>{workspace ? '更换空间密码' : '空间密码'}{workspace && <small>留空保持当前密码</small>}</span><input type="password" minLength={12} maxLength={128} required={!workspace || !workspace.passwordEnabled} disabled={busy} autoComplete="new-password" value={spacePassword} onChange={event => setSpacePassword(event.target.value)} placeholder="至少 12 位字符" /></label>}
  </div>;
  const syncText = workspace?.syncEnabled === false ? '此账号的空间同步已暂停' : sync?.phase === 'synced' ? '所有更改已同步' : sync?.phase === 'uploading' ? '正在保存到工作空间' : sync?.phase === 'downloading' ? '正在载入空间配置' : sync?.phase === 'conflict' ? '请选择要保留的配置' : sync?.phase === 'error' ? '同步暂未完成' : workspace?.syncReady ? '正在检查空间配置' : '正在准备初始配置';
  const shareReady = !!workspace?.syncReady && sync?.phase === 'synced' && (sync?.revision || 0) > 0;
  const changed = !!workspace && (spaceName.trim() !== workspace.name || passwordEnabled !== workspace.passwordEnabled || !!spacePassword || !!avatar);
  return <section className="account-workspace-settings team-workspace" aria-label="工作空间">
    {state?.error && <p className="team-inline-alert" role="alert">{state.error}</p>}
    {localError && <p className="team-inline-alert" role="alert">{localError}</p>}
    {state?.localBackup && <div className="team-inline-alert"><p>本地工作空间备份：{state.localBackup.path}</p>{state.localBackup.workspaceId===workspace?.id?<button type="button" className="button secondary" disabled={busy} onClick={()=>run('workspace-restore-backup',undefined,'本地备份已恢复，请检查同步状态。')}>恢复本地备份</button>:<p>回到相同工作空间后可恢复这份备份。</p>}</div>}
    {!state ? <div className="team-loading" role="status"><RefreshCw size={23} /><h2>正在读取工作空间…</h2></div> : !eligible && !workspace ? <div className="account-workspace-locked"><LockKeyhole size={17} /><span>专业版、开发者版和旗舰版可使用工作空间</span></div> : null}
    {workspace ? <>
      <header className="team-space-hero">
        <div className="team-space-heading"><div className="team-space-avatar">{workspace.avatar ? <img src={workspace.avatar} alt="" /> : <Users size={30} />}</div><div><div className="team-space-eyebrow">当前工作空间 <span>{workspace.owner ? '创建者' : admin ? '管理员' : '成员'}</span></div><h2>{workspace.name}</h2><p><span><Users size={13} />{workspace.members.length} 位成员</span><span><LockKeyhole size={12} />{workspace.passwordEnabled ? '密码保护' : '凭邀请加入'}</span></p></div></div>
        <div className="team-space-hero-action"><span className={`team-sync-pill${sync?.phase === 'error' || sync?.phase === 'conflict' ? ' warning' : ''}`}><i />{workspace.syncEnabled === false ? '同步已暂停' : sync?.phase === 'synced' ? '空间已同步' : moving ? '正在同步' : '等待同步'}</span>{admin && <button type="button" className="button primary" disabled={busy || sharing || !shareReady} onClick={() => void copyLink()}><Link2 size={14} />{sharing ? '生成中…' : shareLink ? '复制邀请链接' : '邀请成员'}</button>}</div>
      </header>
      <nav className="team-space-tabs" role="tablist" aria-label="团队空间分区">
        {([{ id: 'overview', label: '空间概览', icon: Cloud }, { id: 'members', label: '成员与权限', icon: Users }, { id: 'settings', label: '空间设置', icon: Settings2 }] as const).filter(item => admin || item.id !== 'settings').map(item => <button key={item.id} type="button" role="tab" aria-selected={section === item.id} aria-controls={`team-panel-${item.id}`} id={`team-tab-${item.id}`} onClick={() => { setSection(item.id); setConfirmExit(false); }}><item.icon size={15} />{item.label}{item.id === 'members' && <small>{workspace.members.length}</small>}</button>)}
      </nav>
      {section === 'overview' && <div className="team-overview-grid" role="tabpanel" id="team-panel-overview" aria-labelledby="team-tab-overview">
        <article className="team-card team-sync-card"><div className="team-card-heading"><span className="team-card-icon"><Cloud size={21} /></span><div><h3>空间配置同步</h3><p>你和团队正在使用同一套工作台。</p></div></div><div className={`team-sync-summary${sync?.phase === 'error' || sync?.phase === 'conflict' ? ' attention' : ''}`}>{sync?.phase === 'synced' ? <CheckCircle2 size={20} /> : <RefreshCw size={20} className={moving ? 'spinning' : ''} />}<strong role="status">{syncText}</strong></div>{moving && <progress aria-label="工作空间同步进度" max={1} value={Math.max(0, Math.min(1, sync?.progress || 0))} />}
          <dl className="team-sync-details"><div><dt>共享内容</dt><dd>完整配置、画布与上传素材</dd></div><div><dt>最近同步</dt><dd>{sync?.lastSyncedAt ? new Date(sync.lastSyncedAt).toLocaleString('zh-CN') : '首次同步中'}</dd></div><div><dt>同步版本</dt><dd>{sync?.revision ? `第 ${sync.revision} 版` : '等待初始化'}</dd></div></dl>
          {sync?.error && <p className="team-inline-alert" role="alert">{sync.error}</p>}
          {sync?.phase === 'conflict' ? <div className="team-conflict-actions"><p>空间和本机都有修改，选择一份继续同步。</p><button type="button" className="button primary" disabled={busy} onClick={() => run('workspace-use-cloud', undefined, '已切换到空间配置。')}>使用空间配置</button><button type="button" className="button secondary" disabled={busy} onClick={() => run('workspace-use-local', undefined, '本机配置已同步到空间。')}>保留本机配置</button></div> : <div className="team-card-footer"><span>{workspace.syncEnabled === false ? '联系管理员恢复同步权限' : '更改后自动同步到团队'}</span><button type="button" className="button secondary" disabled={busy || !workspace.syncEnabled || moving} onClick={() => run('workspace-sync-now', undefined, '工作空间同步已完成。')}><RefreshCw size={13} />{sync?.phase === 'error' ? '重试同步' : '立即同步'}</button></div>}
        </article>
        <div className="team-overview-side"><article className="team-card team-invite-card"><div className="team-card-heading"><span className="team-card-icon"><Link2 size={20} /></span><div><h3>{admin ? '把团队带到一起' : '团队协作'}</h3><p>{admin ? '分享邀请链接，由对方确认加入。' : '空间管理员负责邀请与权限。'}</p></div></div>{admin ? <>{shareLink ? <label className="team-share-link"><span>邀请链接</span><input aria-label="空间邀请链接" readOnly value={shareLink} onFocus={event => event.currentTarget.select()} /><small>{workspace.passwordEnabled ? '别忘了同时提供空间密码。' : '对方需使用支持团队空间的账号。'}</small></label> : <p className="team-card-copy">成员加入后会加载空间配置，后续修改会在团队间自动同步。</p>}<button type="button" className="button secondary" disabled={busy || sharing || !shareReady} onClick={() => void copyLink()}><Copy size={14} />{sharing ? '生成中…' : shareLink ? '复制链接' : '生成邀请链接'}</button>{!shareReady && <small className="team-share-pending">完成初始同步后，即可邀请成员。</small>}</> : <p className="team-card-copy">你可以在「成员与权限」查看团队成员。邀请新成员或调整同步权限，请联系空间管理员。</p>}</article>
          <aside className="team-personal-note"><ShieldCheck size={18} /><div><strong>个人配置，独立保留</strong><p>退出空间后恢复个人配置。空间同步不改变你的版本权益和使用时长。</p></div></aside>
        </div>
      </div>}
      {section === 'members' && <article className="team-card team-members-card" role="tabpanel" id="team-panel-members" aria-labelledby="team-tab-members"><div className="team-card-heading"><div><h3>成员与权限 <small>{workspace.members.length} / 32</small></h3><p>{admin ? '角色决定管理权限；同步开关决定该成员能否同步空间配置。' : '查看当前团队成员和各自的同步状态。'}</p></div>{admin && <button type="button" className="button secondary" disabled={busy || sharing || !shareReady} onClick={() => void copyLink()}><Plus size={14} />邀请成员</button>}</div>
        <div className="team-member-table"><div className="team-member-row team-member-table-head"><span>成员</span><span>空间角色</span><span>云同步</span></div>{workspace.members.map(member => <div className="team-member-row" key={member.userId}><div className="team-member-name"><span className="team-member-monogram">{member.nickname.slice(0, 1)}</span><div><strong>{member.nickname}{member.userId === account?.user?.id && <em>你</em>}</strong><small>{member.owner ? '空间创建者' : member.role === 'admin' ? '可管理空间' : '可使用共享配置'}</small></div></div><div>{!admin || member.owner ? <span className={`team-role-badge${member.role === 'admin' ? ' admin' : ''}`}>{member.role === 'admin' ? '管理员' : '成员'}</span> : <select aria-label={`${member.nickname}权限`} value={member.role} disabled={busy || (!workspace.owner && member.role === 'admin')} onChange={event => run('workspace-member', { userId: member.userId, role: event.target.value }, '成员权限已更新。')}><option value="member">成员</option><option value="admin">管理员</option></select>}</div><label className="team-member-sync"><input type="checkbox" role="switch" aria-label={`${member.nickname}云同步`} checked={member.syncEnabled} disabled={busy || !admin || (!workspace.owner && member.role === 'admin')} onChange={event => run('workspace-member', { userId: member.userId, syncEnabled: event.target.checked }, '成员同步权限已更新。')} /><span>{member.syncEnabled ? '已开启' : '已暂停'}</span></label></div>)}</div>
        {shareLink && <label className="team-share-link team-member-share"><span>邀请链接已复制，也可手动选择</span><input aria-label="空间邀请链接" readOnly value={shareLink} onFocus={event => event.currentTarget.select()} /></label>}
      </article>}
      {section === 'settings' && admin && <div className="team-settings-grid" role="tabpanel" id="team-panel-settings" aria-labelledby="team-tab-settings"><form className="team-card team-settings-form" onSubmit={saveSpace}><div className="team-card-heading"><div><h3>基本信息与加入方式</h3><p>头像和名称会显示在团队成员的工作台中。</p></div></div>{avatarPicker}<label className="account-field"><span>空间名称</span><input value={spaceName} disabled={busy} onChange={event => setSpaceName(event.target.value)} maxLength={40} required placeholder="例如：周末联赛转播组" /></label>{passwordFields}<div className="team-form-actions"><span>{changed ? '有尚未保存的更改' : '设置已保存'}</span><button type="submit" className="button primary" disabled={busy || !changed || !spaceName.trim() || (passwordEnabled && spacePassword.length > 0 && spacePassword.length < 12)}><Check size={14} />保存更改</button></div></form><aside className="team-settings-help"><LockKeyhole size={22} /><h3>邀请由你掌控</h3><p>管理员可生成邀请链接，并调整成员角色和同步权限。</p><p>密码保护开启后，新成员需在邀请页填写空间密码。已加入的成员不受密码变化影响。</p><p>每个账号最多创建一个空间。</p></aside></div>}
      <footer className="team-space-bottom"><span><ShieldCheck size={13} />空间配置与个人配置分开保存</span>{confirmExit ? <div className="team-leave-confirm" role="alert"><span>{workspace.owner ? '确认解散空间？所有成员将退出。' : '确认退出并恢复个人配置？'}</span><button type="button" disabled={busy} onClick={() => setConfirmExit(false)}>取消</button><button type="button" className="danger" disabled={busy} onClick={() => run(workspace.owner ? 'workspace-disband' : 'workspace-leave', undefined, workspace.owner ? '工作空间已解散。' : '已退出工作空间。')}>确认{workspace.owner ? '解散' : '退出'}</button>{sync?.phase==='error'&&<button type="button" className="danger" disabled={busy} onClick={()=>run(workspace.owner?'workspace-disband':'workspace-leave',{localBackup:true},'已保留本地备份并退出工作空间。')}>保留本地备份并{workspace.owner?'解散':'退出'}</button>}</div> : <button type="button" className="team-leave-button" disabled={busy} onClick={() => setConfirmExit(true)}><LogOut size={13} />{workspace.owner ? '解散工作空间' : '退出工作空间'}</button>}</footer>
    </> : eligible ? <div className="team-onboarding">
      <div className="team-entry-choices" role="tablist" aria-label="创建或加入工作空间">{state?.canCreate !== false && <button type="button" role="tab" aria-selected={entry === 'create'} aria-controls="team-entry-panel" className={`team-entry-choice${entry === 'create' ? ' selected' : ''}`} onClick={() => setEntry('create')}><span className="team-entry-icon"><Plus size={23} /></span><span><strong>创建工作空间</strong><small>用当前配置搭建团队工作台</small></span><ArrowRight size={18} /></button>}<button type="button" role="tab" aria-selected={entry === 'join'} aria-controls="team-entry-panel" className={`team-entry-choice${entry === 'join' ? ' selected' : ''}`} onClick={() => setEntry('join')}><span className="team-entry-icon"><Link2 size={23} /></span><span><strong>加入工作空间</strong><small>接受邀请，使用团队的配置</small></span><ArrowRight size={18} /></button></div>
      <div className="team-entry-layout" id="team-entry-panel" role="tabpanel"><div className="team-card team-entry-form">
        {entry === 'create' && state?.canCreate !== false ? <form onSubmit={createSpace}><div className="team-card-heading"><div><h3>{creatingStep === 'verify' ? '验证邮箱，完成创建' : '为团队创建一个空间'}</h3><p>{creatingStep === 'verify' ? '确认是本人操作后，你将成为空间管理员。' : '当前个人配置会作为空间的第一份共享配置。'}</p></div></div><ol className="team-create-steps"><li className={creatingStep === 'details' ? 'current' : 'complete'}><span>{creatingStep === 'verify' ? <Check size={11} /> : '1'}</span>空间信息</li><i /><li className={creatingStep === 'verify' ? 'current' : ''}><span>2</span>邮箱验证</li></ol>{creatingStep === 'details' ? <>{avatarPicker}<label className="account-field"><span>空间名称</span><input value={spaceName} disabled={busy} onChange={event => setSpaceName(event.target.value)} maxLength={40} required placeholder="例如：周末联赛转播组" /></label>{passwordFields}<div className="team-form-actions"><span>每个账号最多创建一个空间</span><button type="submit" className="button primary" disabled={busy || !spaceName.trim() || (passwordEnabled && spacePassword.length < 12)}>{account?.user?.registrationId ? '创建空间' : '下一步 · 邮箱验证'}<ArrowRight size={14} /></button></div></> : <><div className="team-verification-intro"><Mail size={24} /><div><strong>验证码已发送</strong><span>{account?.user?.email || '请查收账号绑定的邮箱'}</span></div></div><label className="account-field"><span>6 位邮箱验证码</span><input aria-label="邮箱验证码" value={verificationCode} disabled={busy} onChange={event => setVerificationCode(event.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" pattern="[0-9]{6}" minLength={6} maxLength={6} required /></label><div className="team-verification-links"><button type="button" disabled={busy} onClick={() => setCreatingStep('details')}>返回修改空间信息</button><button type="button" disabled={busy} onClick={() => run('workspace-verification-code', undefined, '验证码已重新发送。')}>重新发送验证码</button></div><div className="team-form-actions"><span>{spaceName}</span><button type="submit" className="button primary" disabled={busy || verificationCode.length !== 6}>验证并创建<ArrowRight size={14} /></button></div></>}</form> : <form onSubmit={event => { event.preventDefault(); void run('workspace-join', { code: parseInvite(joinCode), password: joinPassword || undefined }, '已加入工作空间，正在载入空间配置。'); }}><div className="team-card-heading"><div><h3>通过邀请加入团队</h3><p>粘贴完整邀请链接，或填写其中的邀请码。</p></div></div><label className="account-field"><span>邀请链接 / 邀请码</span><input value={joinCode} disabled={busy} onChange={event => setJoinCode(event.target.value)} maxLength={2048} required placeholder="https://fluent.shamirocloud.cn/…" /></label><label className="account-field"><span>空间密码<small>若空间未设置密码，可留空</small></span><input type="password" value={joinPassword} disabled={busy} onChange={event => setJoinPassword(event.target.value)} maxLength={128} autoComplete="current-password" placeholder="向空间管理员获取密码" /></label><div className="team-join-note"><ShieldCheck size={16} /><p>加入后将载入空间配置。你的个人配置独立保留，退出空间后恢复。</p></div><div className="team-form-actions"><span>确认后加入</span><button type="submit" className="button primary" disabled={busy || !joinCode.trim()}>同意并加入<ArrowRight size={14} /></button></div></form>}
      </div><aside className="team-entry-guide"><span className="team-guide-symbol"><Users size={35} /></span><h3>让团队使用同一套工作台。</h3><p>比赛配置、UI 布局和上传素材，在成员之间自动同步。</p><ul><li><CheckCircle2 size={15} /><span>加入空间，自动载入共享配置</span></li><li><CheckCircle2 size={15} /><span>成员修改，自动同步给团队</span></li><li><ShieldCheck size={15} /><span>离开空间，恢复个人工作台</span></li></ul><small>个人版本权益和使用时长仍按各自账号计算。</small></aside></div>
    </div> : null}
    {cropFile && <CropDialog file={cropFile} label="空间头像" initialAspect="1:1" lockAspect outputType="image/jpeg" maxDimension={256} maxOutputBytes={64 * 1024} onClose={() => setCropFile(null)} onApply={async data => { setAvatar(data); setLocalError(''); }} />}
  </section>;
}
export function AccountWorkspace({ desktop, replay = false }: { desktop?: DesktopState; replay?: boolean }) {
  const account = useAccount();
  const user = account?.user;
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<AccountView | null>(null);
  const visible = useModalSlot('account', !!dialog, 10);
  const [handoff, setHandoff] = useState<{code: string; expiresAt: number; copied: boolean} | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  function open(next: AccountView) {
    if (busy) return;
    previousFocus.current = document.activeElement as HTMLElement;
    if ((next === "profile" || next === "redeem") && !user) next = "login";
    setMessage(""); setSuccess(false); setMenu(false); setDialog(next);
  }
  function close() {
    if (busy) return;
    if (handoff) { setHandoff(null); void window.desktop?.invoke('sso-cancel').catch(() => {}); }
    setDialog(null); setMessage(""); previousFocus.current?.focus();
  }
  useEffect(() => {
    const listener = (event: Event) => open((event as CustomEvent<AccountView>).detail || "login");
    window.addEventListener("fluent-account-open", listener);
    return () => window.removeEventListener("fluent-account-open", listener);
  }, [user?.id, user?.nickname, busy]);
  useEffect(() => {
    const click = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setMenu(false); };
    const key = (event: KeyboardEvent) => {
      if (!visible) return;
      event.stopImmediatePropagation();
      if (event.key === "Escape" && !busy && visible) { setMenu(false); close(); }
      if (event.key === "Tab" && dialog && visible) {
        const nodes = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled),input:not(:disabled)") || [])];
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    document.addEventListener("mousedown", click); window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", click); window.removeEventListener("keydown", key, true); };
  }, [busy, dialog, visible]);
  useEffect(() => { if (dialog && visible) dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus(); }, [dialog, visible]);
  async function perform(action: () => Promise<unknown>, notice: string) {
    setBusy(true); setMessage(""); setSuccess(false);
    try { await action(); setMessage(notice); setSuccess(true);return true; }
    catch (failure) { setMessage(failure instanceof Error ? failure.message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/i, '') : "操作失败");return false; }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!handoff) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    // 登录待确认时，在每次查询完成后安排下一次查询。登录完成后先刷新账号快照，再关闭对话框。
    const poll = async () => {
      try {
        if (performance.now() >= handoff.expiresAt) throw new Error('登录确认码已过期，请重新登录。');
        const result = await window.desktop!.invoke('sso-poll');
        if (cancelled) return;
        if (result.pending) timer = setTimeout(poll, 2500);
        else {
          await refreshAccount();
          if (cancelled) return;
          setHandoff(null); setDialog(null); setSuccess(true); setMessage('已登录 ShamiroCloud。');
        }
      } catch (failure) {
        if (cancelled) return;
        setHandoff(null); setMessage(failure instanceof Error ? failure.message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/i, '') : '无法完成统一登录');
      }
    };
    timer = setTimeout(poll, 1000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [handoff]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
    for (const name of ["email", "loginId", "nickname", "code"]) if (values[name]) values[name] = values[name].trim();
    const action = dialog;
    if (!action) return;
    setBusy(true); setMessage(""); setSuccess(false);
    try {
      await accountRequest("redeem", { code: values.code });
      setSuccess(true);
      form.reset(); setMessage("兑换成功，权益已同步，邮件回执正在发送。启用 UI 前不会计时。");
    } catch (failure) { setMessage(failure instanceof Error ? failure.message : "操作失败"); }
    finally { setBusy(false); }
  }
  async function openLogin() {
    if (!window.desktop) {
      location.assign('https://fluent.shamirocloud.cn/api/auth/sso/start');
      return;
    }
    await perform(async () => {
      const result = await window.desktop!.invoke('sso-begin');
      setHandoff({ code: result.code, copied: result.copied,
        expiresAt: performance.now() + result.expiresInMs });
    }, '');
  }
  const titles: Record<AccountView, [string, string]> = {
    login: ["欢迎回来", "使用 ShamiroCloud 账号登录 Fluent Studio。"],
    profile: ["个人资料", "账号资料由 ShamiroCloud 账户中心管理。"],
    redeem: ["激活兑换码", "兑换使用时长或版本权益，成功后将发送邮件回执。"],
  };
  const profileDetails = <>
    <dl className="account-details">
      <div><dt>昵称</dt><dd>{user?.nickname}</dd></div>
      <div><dt>用户名</dt><dd>{user?.loginId}</dd></div>
      {user?.registrationId && <div><dt>注册 ID</dt><dd>{user.registrationId}</dd></div>}
      <div><dt>邮箱</dt><dd>{user?.email || '未设置'}{user?.registrationId && (user.emailVerified ? ' · 已验证' : ' · 未验证')}</dd></div>
      <div><dt>当前版本</dt><dd>{user ? tierNames[user.tier] : '—'}</dd></div>
      <div><dt>剩余时长</dt><dd>{account?.usage?.unlimited ? '不限时' : formatDuration(account?.usage?.remainingSeconds)}</dd></div>
    </dl>
    {!replay && window.desktop && <CloudSyncSettings state={desktop?.cloudSync} busy={busy} workspacePaused={!!desktop?.workspace?.workspace} action={(name, payload) => { void perform(async () => {const result=await window.desktop!.invoke(name,payload);if(['cloud-sync-now','cloud-sync-use-cloud','cloud-sync-use-local'].includes(name)&&result?.phase!=='synced')throw new Error(result?.error||'同步尚未完成，请查看同步状态。');}, name==='local-work-copy-import'?'隔离备份已导入个人配置。':name==='cloud-sync-set-enabled'?'同步设置已保存。':'配置已同步。'); }}/>}
  </>;
  return <>
    <div className="workspace account-workspace" ref={ref}>
      <button type="button" className="account-identity" onClick={() => open(user ? "profile" : "login")} aria-label={user ? "查看账号信息" : "点击登录或注册"}>
        <span className="workspace-icon" aria-hidden="true">{user?.avatar ? <img src={user.avatar} alt="" referrerPolicy="no-referrer"/> : (user?.nickname || 'F').slice(0, 1)}</span><span className="account-identity-text"><strong>{user ? user.nickname : "点击登录或注册"}</strong><small>{user ? tierNames[user.tier] || user.tier : "赛事转播工作空间"}</small></span>
      </button>
      {user && <button type="button" className="account-settings" aria-label="账号设置" aria-expanded={menu} onClick={() => setMenu(!menu)}><Settings2 size={15} /></button>}
      {menu && <div className="account-menu"><div className="account-menu-caption">账号设置</div><button type="button" onClick={() => open("profile")}><UserRound size={15} />个人资料</button><button type="button" onClick={() => open("redeem")}><Gift size={15} />激活兑换码</button><button type="button" className="account-logout" disabled={busy} onClick={() => void perform(async () => { await accountRequest("logout"); setMenu(false); setDialog(null); }, "已退出登录。UI 已停用，不计时。 ")}><LogOut size={15} />退出登录</button></div>}
    </div>
    {dialog && createPortal(<div className="account-dialog-backdrop" style={visible ? undefined : { display: 'none' }} inert={!visible} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="account-dialog-title" aria-busy={busy} className="account-dialog">
        <button type="button" className="account-dialog-close" aria-label="关闭账号窗口" disabled={busy} onClick={close}><X size={18} /></button>
        <div className="account-dialog-symbol">{dialog === "redeem" ? <Gift size={24} /> : <ShieldCheck size={24} />}</div>
        <div className="account-eyebrow">FLUENT / ACCOUNT</div><h2 id="account-dialog-title">{titles[dialog][0]}</h2><p className="account-dialog-intro">{titles[dialog][1]}</p>
        {dialog === "login" && (handoff ? <div className="account-form-fields">
          <p>{handoff.copied ? '确认码已复制。请在浏览器粘贴后继续登录。' : '请在浏览器输入下方确认码，再继续登录。'}</p><strong className="account-handoff-code">{handoff.code}</strong>
          <button type="button" className="button secondary" onClick={close}>取消</button>
        </div> : <button type="button" className="button primary account-submit" disabled={busy} onClick={() => void openLogin()}>{busy ? '正在打开浏览器…' : '使用 ShamiroCloud 登录'}</button>)}
        {dialog === "profile" && <>{profileDetails}<div className="account-form-links">
          <a href="https://profile.shamirocloud.cn" target="_blank" rel="noreferrer" onClick={event => { if (window.desktop) { event.preventDefault(); void window.desktop.invoke('sso-profile'); } }}>管理统一账号</a>
          <button type="button" disabled={busy} onClick={() => open("redeem")}>激活兑换码</button>
        </div></>}
        {dialog === "redeem" && <form onSubmit={event => void submit(event)}><fieldset className="account-form-fields" disabled={busy}>
          <label className="account-field"><span>兑换码 / CDK</span><input name="code" maxLength={160} required placeholder="输入完整兑换码" /></label>
          <button type="submit" className="button primary account-submit">{busy ? '请稍候…' : '确认激活'}</button>
        </fieldset></form>}
        {dialog === "redeem" && <p className="account-security-note">权益以服务器返回的数据为准。兑换后不会自动启用 UI；手动启用时才开始计时。</p>}
        {message && <div role={success ? "status" : "alert"} className={`account-feedback ${success ? "success" : "error"}`}>{success && <CheckCircle2 size={16} />}{message}</div>}
      </section>
    </div>, document.body)}
    {!dialog && message && createPortal(<div className={`account-action-error ${success ? "success" : ""}`} role={success ? "status" : "alert"}><span>{message}</span><button type="button" aria-label="关闭提示" onClick={() => setMessage("")}><X size={14} /></button></div>, document.body)}
  </>;
}
