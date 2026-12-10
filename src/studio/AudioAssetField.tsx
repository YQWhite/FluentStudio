import { useEffect, useRef, useState } from 'react';
import { Music2, Trash2, Upload } from 'lucide-react';
import '../styles/media-settings.css';

export default function AudioAssetField({ label, value, onSave, disabled = false }: {
  label: string; value: string; onSave: (path: string) => void | Promise<void>; disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [muted, setMuted] = useState(true), [fileName, setFileName] = useState('');
  const player = useRef<HTMLAudioElement>(null), controller = useRef<AbortController | null>(null), latest = useRef(onSave); latest.current = onSave;
  useEffect(() => () => { controller.current?.abort(); player.current?.pause(); }, []);
  useEffect(() => { setError(''); player.current?.pause(); }, [value]);
  useEffect(() => { if (disabled) player.current?.pause(); }, [disabled]);
  // 每次上传持有独立的取消控制器。旧请求结束时，只有仍持有当前控制器才能清除等待状态。
  async function upload(file: File) {
    if (!/\.(wav|mp3|ogg|flac|m4a)$/i.test(file.name)) { setError('请选择 WAV、MP3、OGG、FLAC 或 M4A 音频。'); return; }
    if (file.size > 32 * 1024 * 1024) { setError('音频文件最大为 32 MiB。'); return; }
    if (!file.size) { setError('音频文件是空的，请重新选择。'); return; }
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort; setBusy(true); setError('');
    try {
      const response = await fetch('/api/audio?name=' + encodeURIComponent(file.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal: abort.signal });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || '音频上传失败，请重试。');
      await latest.current(result.path); setFileName(file.name);
    } catch (issue) { if (!abort.signal.aborted) setError(issue instanceof Error ? issue.message : '音频上传失败，请重试。'); }
    finally { if (controller.current === abort) { controller.current = null; setBusy(false); } }
  }
  return <div className="audio-asset-field" aria-label={label}>
    <div className="audio-asset-heading"><Music2 size={14}/><strong>{label}</strong><span>{value ? '已上传音频' : '尚未设置'}</span></div>
    <div className="audio-asset-actions"><label className="button secondary file-button"><Upload size={12}/>{busy ? '正在上传…' : value ? '替换音频' : '上传音频'}<input type="file" aria-label={`上传${label}`} disabled={disabled || busy} accept=".wav,.mp3,.ogg,.flac,.m4a,audio/*" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file); }}/></label><button type="button" disabled={disabled || busy || !value} aria-label={`清除${label}`} onClick={async () => { try { await latest.current(''); setFileName(''); } catch (issue) { setError(issue instanceof Error ? issue.message : '无法清除音频。'); } }}><Trash2 size={12}/>清除</button>{busy && <button type="button" onClick={() => { controller.current?.abort(); controller.current = null; setBusy(false); }}>取消上传</button>}</div>
    <small className="audio-upload-note">WAV / MP3 / OGG / FLAC / M4A · 最大 32 MiB{fileName && ' · ' + fileName}</small>
    {value && <div className="audio-preview"><audio ref={player} src={value} controls preload="none" muted={muted} data-media-preview aria-label={`试听${label}`} onPlay={() => { const owner = player.current?.ownerDocument; owner?.querySelectorAll<HTMLAudioElement>('audio[data-media-preview]').forEach(element => { if (element !== player.current) element.pause(); }); }}/><label><input type="checkbox" aria-label={`${label}试听静音`} checked={muted} onChange={event => setMuted(event.target.checked)}/>试听静音</label><small>点击播放后试听；此处试听不会触发正式输出。</small></div>}
    {error && <p className="media-settings-error" role="alert">{error}</p>}
  </div>;
}
