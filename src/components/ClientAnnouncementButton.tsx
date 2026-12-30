import { useEffect, useState } from 'react';
import { Bell, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { DesktopState } from '../types';
import './client-announcement-button.css';

export default function ClientAnnouncementButton({ desktop }: { desktop: DesktopState }) {
  const notice = desktop.announcement;
  const count = notice?.announcements?.filter(item => !item.read).length ?? Number(!!notice?.unread);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    const retry = () => { void window.desktop?.invoke('announcement-check').catch(() => {}); };
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, []);
  if (!notice) return null;
  async function open() {
    if (checking) return;
    const show = () => window.dispatchEvent(new Event('fluent-show-announcement'));
    if (count) { show(); return; }
    setChecking(true);
    try {
      const result = await window.desktop?.invoke('announcement-check');
      if (result?.active) show();
      else toast.info('暂无新公告');
    } catch { toast.error('暂时无法获取公告，请稍后重试'); }
    finally { setChecking(false); }
  }
  return <button type="button" className="client-notice-launcher" data-unread={count > 0}
    title={count ? notice.active?.title : '刷新公告'} disabled={checking} onClick={() => void open()}>
    {checking ? <RefreshCw size={15}/> : <Bell size={15}/>}<span>公告</span>
    {count > 0 && <b aria-live="polite">{count}</b>}
  </button>;
}
