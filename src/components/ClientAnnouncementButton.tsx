import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Gift, X } from 'lucide-react';
import type { ClientAnnouncement, DesktopState } from '../types';
import { useModalSlot } from '../state/modal-queue';
import './client-announcement-button.css';

const allowedTags = new Set(['A','B','BLOCKQUOTE','BR','CODE','EM','H2','H3','H4','HR','I','LI','OL','P','PRE','S','SPAN','STRONG','U','UL']);
const forbiddenTags = new Set(['EMBED','IFRAME','MATH','NOSCRIPT','OBJECT','SCRIPT','STYLE','SVG','TEMPLATE']);
function safeMarkup(source: string) {
  const documentValue = new DOMParser().parseFromString(source, 'text/html');
  for (const node of [...documentValue.body.querySelectorAll('*')].reverse()) {
    if (forbiddenTags.has(node.tagName)) { node.remove(); continue; }
    if (!allowedTags.has(node.tagName)) { node.replaceWith(...node.childNodes); continue; }
    for (const attribute of [...node.attributes]) {
      const name = attribute.name.toLowerCase(), value = attribute.value.trim();
      const allowed = name === 'class' && /^[A-Za-z0-9 _-]{1,200}$/.test(value) ||
        name === 'title' && value.length <= 240 && !/[\u0000-\u001f]/.test(value) ||
        node.tagName === 'A' && name === 'href' && /^(?:https:\/\/|mailto:|#)/i.test(value) && !/[\u0000-\u0020"'<>]/.test(value);
      if (!allowed) node.removeAttribute(attribute.name);
      if (node.tagName === 'A' && name === 'href' && /^https:\/\//i.test(value)) node.setAttribute('rel', 'noreferrer noopener');
    }
  }
  return documentValue.body.innerHTML;
}

export default function ClientAnnouncementButton({ desktop }: { desktop: DesktopState }) {
  const announcements = desktop.announcement?.announcements || (desktop.announcement?.active ? [desktop.announcement.active] : []);
  const unread = announcements.filter(item => !item.read);
  const claimable = announcements.filter(item => item.claim && !item.claim.claimed);
  const target = unread[0] || claimable[0] || null;
  const [opened, setOpened] = useState<ClientAnnouncement | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const markup = useMemo(() => opened?.html ? safeMarkup(opened.body) : '', [opened?.body, opened?.html]);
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
  }, [visible, opened]);

  async function closeAnnouncement() {
    const item = opened;
    setOpened(null); setError('');
    if (!item || item.read) return;
    try { await window.desktop?.invoke('announcement-dismiss', { id: item.id }); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '阅读状态暂时无法保存'); }
  }
  async function claim() {
    if (!opened?.claim || busy) return;
    setBusy(true); setError('');
    try { await window.desktop?.invoke('announcement-claim', { id: opened.id }); setOpened(null); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '身份领取失败，请重试'); }
    finally { setBusy(false); }
  }

  const launcher = target && createPortal(<button type="button" className="client-notice-launcher" aria-label={unread.length ? `${unread.length} 条新公告` : `领取身份：${target.title}`} onClick={() => { setError(''); setOpened(target); }}>
    {claimable.length && !unread.length ? <Gift size={17}/> : <Bell size={17}/>}
    <span>{unread.length ? `公告 · ${unread.length}` : `领取身份 · ${claimable.length}`}</span>
  </button>, document.body);
  const modal = visible && opened && createPortal(<div className="client-modal-backdrop">
    <section className="client-modal client-announcement-modal" role="dialog" aria-modal="true" aria-label={opened.title} aria-busy={busy}>
      <button type="button" aria-label="关闭公告" className="client-modal-close" onClick={() => void closeAnnouncement()}><X size={19}/></button>
      <div className="client-modal-icon"><Bell size={27}/></div>
      <small>FLUENT STUDIO / ANNOUNCEMENT</small>
      <h2>{opened.title}</h2>
      <p className="client-modal-description">{new Date(opened.publishedAt).toLocaleString()}</p>
      {opened.html ? <><style>{opened.css || ''}</style><div id="client-announcement-content" className="client-modal-body client-announcement-content" dangerouslySetInnerHTML={{ __html: markup }}/></> : <div className="client-modal-body">{opened.body}</div>}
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
