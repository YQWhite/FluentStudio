import { Input } from '@/components/ui/input';
import { useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { api } from '../state/store';
import type { PoolPlayer } from '../types';
import '../styles/data-source.css';
export default function AvatarJsonField({ steamId, url = '', field = 'avatar', onChange }: {
  steamId: string; url?: string; field?: string; onChange: (patch: Partial<Pick<PoolPlayer, 'avatar' | 'avatarJsonUrl' | 'avatarJsonPath'>>) => void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const current = useRef(''); current.current = JSON.stringify([steamId, url, field]);
  async function pull() {
    const key = current.current; setBusy(true); setError(''); setNotice('');
    try {
      const result = await api<{ path: string }>('data-source/avatar', 'POST', { steamId, url, field });
      if (current.current !== key) return;
      onChange({ avatar: result.path, avatarJsonUrl: url, avatarJsonPath: field });
      setNotice('头像已下载。保存选手档案后应用到选手池与节目侧栏。');
    } catch (issue) { if (current.current === key) setError(issue instanceof Error ? issue.message : '头像拉取失败'); }
    finally { setBusy(false); }
  }
  return <div className="avatar-json-field"><label className="field">头像 JSON 链接<Input aria-label="选手头像 JSON 链接" spellCheck={false} value={url} placeholder="https://your-server.example/avatar?steamId={steamId}" onChange={event => { onChange({ avatarJsonUrl: event.target.value }); setNotice(''); }} /></label><div><label className="field">图片直链字段<Input aria-label="选手头像 JSON 字段" value={field} placeholder="avatar 或 data.avatar" onChange={event => onChange({ avatarJsonPath: event.target.value })} /></label><button type="button" className="button secondary" disabled={busy || !url || !/^7656119\d{10}$/.test(steamId)} onClick={() => void pull()}><Download size={14} />{busy ? '正在下载…' : '拉取头像'}</button></div><small>支持 {'{steamId}'}、日期与时间占位符，图片会保存为本地素材。</small>{error && <p role="alert" className="ds-error">{error}</p>}{notice && <p role="status" className="ds-notice">{notice}</p>}</div>;
}
