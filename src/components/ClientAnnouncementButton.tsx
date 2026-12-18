import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Gift, X } from 'lucide-react';
import type { ClientAnnouncement, DesktopState } from '../types';
import { useModalSlot } from '../state/modal-queue';
import ClientAnnouncementContent from './ClientAnnouncementContent';
import './client-announcement-button.css';

export default function ClientAnnouncementButton({ desktop }: { desktop: DesktopState }) {
  const announcements = desktop.announcement?.announcements || (desktop.announcement?.active ? [desktop.announcement.active] : []);
  const unread = announcements.filter(item => !item.read);
  const claimable = announcements.filter(item => item.claim && !item.claim.claimed);
  const target = unread[0] || claimable[0] || null;
  const [opened, setOpened] = useState<ClientAnnouncement | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const visible = useModalSlot('client-announcement', !!opened, 2);

  useEffect(() => {
    if (opened && !announcements.some(item => item.id === opened.id)) setOpened(null);
  }, [announcements, opened]);
  useEffect(() => {
    if (!visible) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopImmediatePropagation();
      void closeAnnouncement();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [visible, opened, busy]);

  async function closeAnnouncement() {
    const item = opened;
    if (busy) return;
    setError('');
    if (!item || item.read) { setOpened(null); return; }
    setBusy(true);
    try { await window.desktop?.invoke('announcement-dismiss', { id: item.id }); setOpened(null); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '阅读状态暂时无法保存'); }
    finally { setBusy(false); }
  }
  async function claim() {
    if (!opened?.claim || busy) return;
    setBusy(true); setError('');
    try { await window.desktop?.invoke('announcement-claim', { id: opened.id }); setOpened(null); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '身份领取失败，请重试'); }
    finally { setBusy(false); }
  }

  const launcher = target && createPortal(<button type="button" className="client-notice-launcher" aria-label={unread.length ? `${unread.length} 条新公告` : `领取身份：${target.title}`} onClick={() => { setError(''); setOpened(target); }}>
    {claimable.length > 0 && !unread.length ? <Gift size={17}/> : <Bell size={17}/>}
    <span>{unread.length ? `公告 · ${unread.length}` : `领取身份 · ${claimable.length}`}</span>
  </button>, document.body);
  const modal = visible && opened && createPortal(<div className="client-modal-backdrop">
    <section className="client-modal client-announcement-modal" role="dialog" aria-modal="true" aria-label={opened.title} aria-busy={busy}>
      <button type="button" aria-label="关闭公告" className="client-modal-close" disabled={busy} onClick={() => void closeAnnouncement()}><X size={19}/></button>
      <div className="client-modal-icon"><Bell size={27}/></div>
      <small>FLUENT STUDIO / ANNOUNCEMENT</small>
      <h2>{opened.title}</h2>
      <p className="client-modal-description">{new Date(opened.publishedAt).toLocaleString()}</p>
      <ClientAnnouncementContent announcement={opened}/>
      {opened.claim && <p className="client-announcement-reward">{opened.claim.claimed ? `已领取：${opened.claim.tierLabel}` : `领取 ${opened.claim.tierLabel}${opened.claim.days ? ` · ${opened.claim.days} 天` : ' · 长期有效'}`}</p>}
      {error && <p role="alert" className="client-update-error">{error}</p>}
      <div className="client-modal-actions">
        {opened.claim && !opened.claim.claimed && <button type="button" className="button primary" disabled={busy} onClick={() => void claim()}><Gift size={15}/>{busy ? '正在领取…' : opened.claim.label}</button>}
        <button type="button" className="button secondary" disabled={busy} onClick={() => void closeAnnouncement()}>{opened.read ? '关闭' : '我知道了'}</button>
      </div>
    </section>
  </div>, document.body);
  return <>{launcher}{modal}</>;
}
