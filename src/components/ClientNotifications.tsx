import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Cloud, Download, RefreshCw, Sparkles, X } from 'lucide-react';
import type { DesktopState } from '../types';
import '../styles/client-notifications.css';
import { useAccount } from '../state/account';
import ClientAnnouncementContent from './ClientAnnouncementContent';
import { activeModal, useModalSlot } from '../state/modal-queue';

const size = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
export function ClientNotifications({ desktop, replay = false, suppressAnnouncements = false }: { desktop: DesktopState; replay?: boolean; suppressAnnouncements?: boolean }) {
  const update = desktop.update, notice = desktop.announcement, whatsNew = desktop.whatsNew, sync = desktop.cloudSync;
  const account = useAccount();
  const [dismissed, setDismissed] = useState(''), [forced, setForced] = useState(false), [error, setError] = useState('');
  const [recoveryDismissed, setRecoveryDismissed] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const required = update?.release?.updatePolicy === 'required' && !update.deferred;
  const silent = update?.release?.updatePolicy === 'silent';
  const busy = !!update && ['downloading', 'verifying', 'ready', 'installing'].includes(update.phase);
  const showRecovery = !!update?.recoveryError && update.phase === 'error' && !recoveryDismissed;
  const showWhatsNew = !showRecovery && !busy && !required && !!whatsNew?.visible;
  const showUpdate = !showRecovery && !showWhatsNew && !!update?.release && !update.deferred &&
    (required || forced || (!silent && (busy || (['available', 'error'].includes(update.phase) && dismissed !== update.release.version))));
  const [laterNotice, setLaterNotice] = useState(''), [manualNotice, setManualNotice] = useState(false);
  const noticeKey = notice?.active ? [account?.user?.id, notice.active.id, notice.active.revision].join('/') : '';
  const announcement = !suppressAnnouncements && !showUpdate && !showRecovery && !showWhatsNew &&
    (manualNotice || (notice?.unread && laterNotice !== noticeKey)) ? notice?.active : null;
  const startupChecked = whatsNew !== undefined && notice?.checked !== false && (!update || !['idle', 'checking'].includes(update.phase));
  const showSyncConsent = !showRecovery && !showWhatsNew && !showUpdate && !announcement && startupChecked && !!account?.user && !!sync?.prompt;
  // 云同步提示在启动检查期间先占用弹窗队列，等更新和公告状态就绪后再决定是否展示。
  const waitingForStartup = !showRecovery && !showWhatsNew && !showUpdate && !announcement && !startupChecked && !!account?.user && !!sync?.prompt;
  const visible = useModalSlot('notifications', !!(showRecovery || showWhatsNew || showUpdate || announcement || showSyncConsent || waitingForStartup), 0);
  useEffect(() => {
    const open = () => { setForced(true); setDismissed(''); setError(''); };
    const openNotice = () => { setManualNotice(true); setLaterNotice(''); setError(''); };
    window.addEventListener('fluent-show-update', open);
    window.addEventListener('fluent-show-announcement', openNotice);
    return () => {
      window.removeEventListener('fluent-show-update', open);
      window.removeEventListener('fluent-show-announcement', openNotice);
    };
  }, []);
  const later = () => { if (!busy && !required) { setDismissed(update?.release?.version || ''); setForced(false); setError(''); } };
  const postponeNotice = () => { setLaterNotice(noticeKey); setManualNotice(false); setError(''); };
  const dismissNotice = async () => {
    if (!announcement || announcement.read) { postponeNotice(); return; }
    try { await window.desktop?.invoke('announcement-dismiss', { id: announcement.id }); setManualNotice(false); setError(''); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '无法保存公告阅读状态'); }
  };
  const dismissWhatsNew = async () => {
    try { await window.desktop?.invoke('whats-new-dismiss'); setError(''); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '无法保存版本说明阅读状态'); }
  };
  const decideSync = async (enabled: boolean) => {
    if (syncBusy) return;
    setSyncBusy(true); setError('');
    try { await window.desktop?.invoke('cloud-sync-set-enabled', { enabled }); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '无法保存同步选择，请重试'); }
    finally { setSyncBusy(false); }
  };
  useEffect(() => {
    if (!visible) return;
    const previous = document.activeElement as HTMLElement | null;
    const modal = document.querySelector<HTMLElement>('.client-modal');
    if (!modal) return;
    const focusable = () => [...(modal?.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),[tabindex="0"]') || [])];
    if (modal) { modal.tabIndex = -1; (focusable()[0] || modal).focus(); }
    // 按当前通知类型分发 Esc，并把 Tab 循环限制在此弹窗内。
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Tab') {
        const items = focusable(), at = items.indexOf(document.activeElement as HTMLElement);
        if (!items.length || at < 0 || (!event.shiftKey && at === items.length - 1) || (event.shiftKey && at === 0)) {
          event.preventDefault(); (items[event.shiftKey ? items.length - 1 : 0] || modal)?.focus();
        }
        event.stopImmediatePropagation(); return;
      }
      if (event.key !== 'Escape') { event.stopImmediatePropagation(); return; }
      event.preventDefault(); event.stopImmediatePropagation();
      if (showRecovery) setRecoveryDismissed(true); else if (showUpdate) later(); else if (showWhatsNew) void dismissWhatsNew(); else if (showSyncConsent) void decideSync(false); else postponeNotice();
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); if (!activeModal() && previous?.isConnected) previous.focus(); };
  }, [visible, showUpdate, showRecovery, showWhatsNew, showSyncConsent, syncBusy, whatsNew?.version, announcement?.id, announcement?.revision, busy, required]);
  if (!visible) return null;
  if (showRecovery) return createPortal(<div className="client-modal-backdrop"><section className="client-modal" role="dialog" aria-modal="true" aria-label="更新恢复提示"><div className="client-modal-icon"><RefreshCw size={28}/></div><small>FLUENT STUDIO / UPDATE RECOVERY</small><h2>更新未完成</h2><div className="client-modal-body">{update!.error}</div><div className="client-modal-actions"><button type="button" className="button secondary" onClick={() => setRecoveryDismissed(true)}>关闭</button><button type="button" className="button primary" onClick={() => { setRecoveryDismissed(true); void window.desktop?.invoke('updater-check'); }}>重新检查更新</button></div></section></div>, document.body);
  if (showWhatsNew) return createPortal(<div className="client-modal-backdrop"><section className="client-modal" role="dialog" aria-modal="true" aria-label="本次更新">
    <button type="button" aria-label="关闭弹窗" className="client-modal-close" onClick={() => void dismissWhatsNew()}><X size={19}/></button>
    <div className="client-modal-icon"><Sparkles size={28}/></div><small>FLUENT STUDIO / WHAT’S NEW</small><h2>已更新至 {whatsNew!.version}</h2>
    <p className="client-modal-description">本次更新内容</p><div className="client-modal-body">{whatsNew!.notes}</div>
    {error && <p role="alert" className="client-update-error">{error}</p>}<div className="client-modal-actions"><button type="button" className="button primary" onClick={() => void dismissWhatsNew()}>开始使用</button></div>
  </section></div>, document.body);
  if (showSyncConsent) return createPortal(<div className="client-modal-backdrop"><section className="client-modal client-sync-consent" role="dialog" aria-modal="true" aria-label="开启云同步" aria-busy={syncBusy}>
    <div className="client-modal-icon"><Cloud size={28}/></div><small>FLUENT STUDIO / CLOUD SYNC</small><h2>让你的工作台随账号同行。</h2>
    <p className="client-modal-description">是否开启云同步？</p><div className="client-modal-body">自动保存比赛配置、画布布局和上传素材。换设备登录后，可继续使用你的工作台。</div>
    <p className="client-sync-note">你可以随时在左上角「个人资料」中开启或关闭。关闭后，本机配置和云端已有内容都会保留。</p>
    {error && <p role="alert" className="client-update-error">{error}</p>}<div className="client-modal-actions"><button type="button" className="button secondary" disabled={syncBusy} onClick={() => void decideSync(false)}>暂不启用</button><button type="button" className="button primary" disabled={syncBusy} onClick={() => void decideSync(true)}><Cloud size={15}/>{syncBusy ? '正在保存…' : '开启自动同步'}</button></div>
  </section></div>, document.body);
  if (!showUpdate && !announcement) return null;
  async function install() {
    setError(''); setForced(true);
    try { await window.desktop?.invoke('updater-install'); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '更新失败，请稍后重试'); }
  }
  const percent = update?.totalBytes ? Math.min(100, Math.round(update.downloadedBytes / update.totalBytes * 100)) : 0;
  return createPortal(<div className="client-modal-backdrop"><section className="client-modal" role="dialog" aria-modal="true" aria-label={showUpdate ? '软件更新' : '软件公告'}>
    {!(showUpdate && required) && <button type="button" aria-label="关闭弹窗" className="client-modal-close" disabled={showUpdate && busy} onClick={() => { if (showUpdate) later(); else postponeNotice(); }}><X size={19}/></button>}
    <div className="client-modal-icon">{showUpdate ? <Download size={28}/> : <Bell size={28}/>}</div>
    <small>FLUENT STUDIO / {showUpdate ? replay ? 'REPLAY UPDATE' : 'LTS UPDATE' : 'ANNOUNCEMENT'}</small>
    <h2>{showUpdate ? required ? `请更新至 ${update!.release!.version}` : `发现新版本 ${update!.release!.version}` : announcement!.title}</h2>
    {showUpdate ? <>
      <p className="client-modal-description">当前版本 {update!.currentVersion} · {replay ? '副机应用' : 'LTS 长期支持'}</p>
      <div className="client-modal-body">{update!.release!.notes || '本次更新包含维护与兼容性改进。'}</div>
      <p className="client-update-preserve">更新会保留账号、比赛配置和上传素材。安装时将停止当前输出，并自动重启软件。</p>
      {busy && <div className="client-update-progress"><div role="progressbar" aria-label="更新下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${update!.phase === 'downloading' ? percent : 100}%` }}/></div><span>{update!.phase === 'downloading' ? `正在下载 ${percent}% · ${size(update!.downloadedBytes)} / ${size(update!.totalBytes)}` : update!.phase === 'installing' ? '正在安装，即将重启…' : '正在校验并准备更新…'}</span></div>}
      {(error || update!.error) && <p role="alert" className="client-update-error">{error || update!.error}</p>}
      <div className="client-modal-actions">{busy ? (!required && <button type="button" className="button secondary" disabled={!update!.canCancel} onClick={() => { void window.desktop?.invoke('updater-cancel').catch(issue => setError(issue.message)); }}>取消下载</button>) : <>{!required && <button type="button" className="button secondary" onClick={later}>稍后再说</button>}<button type="button" className="button primary" onClick={() => void install()}><Download size={15}/>立即更新并重启</button></>}</div>
    </> : <><p className="client-modal-description">{new Date(announcement!.publishedAt).toLocaleString()}</p><ClientAnnouncementContent announcement={announcement!}/>{error && <p role="alert" className="client-update-error">{error}</p>}<div className="client-modal-actions">
      {!announcement!.read && <button type="button" className="button secondary" onClick={postponeNotice}>稍后再看</button>}
      <button type="button" className="button primary" onClick={() => void dismissNotice()}>我知道了</button>
    </div></>}
  </section></div>, document.body);
}

export function UpdateSettings({ desktop, replay = false }: { desktop: DesktopState; replay?: boolean }) {
  const [checking, setChecking] = useState(false), [message, setMessage] = useState('');
  async function check() {
    setChecking(true); setMessage('');
    try {
      const result = await window.desktop!.invoke('updater-check');
      if (result?.deferred) setMessage(replay ? '停止副机录制和回放后将提示安装必要更新。' : '直播输出停止后将提示安装必要更新。');
      else if (result?.release && result.phase === 'available') window.dispatchEvent(new Event('fluent-show-update'));
      else setMessage(result?.error || (replay ? '副机应用已是最新版本。' : '当前已是最新 LTS 版本。'));
    } catch (issue) { setMessage(issue instanceof Error ? issue.message : '暂时无法检查更新'); }
    finally { setChecking(false); }
  }
  return <div className="client-update-settings"><div><strong>{replay ? 'Fluent Studio Replay' : 'Fluent Studio'} {desktop.update?.currentVersion || '2.8.16'}{!replay && ' LTS'}</strong><p>{replay ? '启动时自动检查副机版本。停止录制和回放后可安装。' : '启动时自动检查新版本。更新会保留现有配置和素材。'}</p>{message && <p role="status">{message}</p>}</div><button type="button" className="button secondary" disabled={!window.desktop || checking} onClick={() => void check()}><RefreshCw size={15}/>{checking ? '正在检查…' : '检查更新'}</button></div>;
}
