import { SwitchControl } from '../design/ui';
import { SliderControl } from '../design/SliderControl';
import { useRef, useState, type CSSProperties } from 'react';
import { Check, Image, Palette, RotateCcw, Snowflake, Sun } from 'lucide-react';
import { Card } from './controls';
import { clientAccent, clientSurface, resetClientAppearance, seasonalThemesEnabled, updateClientAppearance, useClientAppearance, type ClientSurfaceGroup } from '../client-appearance';
import { useClientBackground } from '../state/store';
import '../styles/client-appearance.css';

function SurfaceSettings({ group, title, description }: { group: ClientSurfaceGroup; title: string; description: string }) {
  const appearance = useClientAppearance(), key = `${appearance.theme}-${appearance.mode}`;
  const surface = clientSurface(appearance, group);
  const update = (value: Partial<typeof surface>) => updateClientAppearance({ surfaces: { ...appearance.surfaces, [key]: { ...appearance.surfaces[key], [group]: { ...surface, ...value } } } });
  const reset = () => { const next = { ...appearance.surfaces[key] }; delete next[group]; updateClientAppearance({ surfaces: { ...appearance.surfaces, [key]: next } }); };
  return <section className="client-theme-section client-surface-section" aria-label={title}>
    <div className="client-theme-heading"><div><span>{title}</span><small>{description}</small></div><button type="button" className="button secondary" onClick={reset}><RotateCcw size={13}/>跟随主题默认</button></div>
    <div className="client-surface-controls">
      <div className="client-setting-copy"><span>底色</span><div className="client-accent-control"><label className="client-accent-picker" style={{ '--picker-accent': surface.color } as CSSProperties}><input type="color" aria-label="底色" value={surface.color} onChange={event => update({ color: event.target.value })}/><i/></label><code>{surface.color.toUpperCase()}</code></div></div>
      <label><SliderControl label="透明度" formatValue={value => `${value}%`} type="range" aria-label="透明度" min="0" max="100" step="1" value={100 - surface.opacity} onChange={event => update({ opacity: 100 - Number(event.target.value) })}/></label>
      <label><span>模糊方式</span><select aria-label="模糊方式" value={surface.blurMode} onChange={event => update({ blurMode: event.target.value as typeof surface.blurMode })}><option value="clear">清晰</option><option value="soft">柔和模糊</option><option value="frosted">磨砂玻璃</option></select></label>
      <label className={surface.blurMode === 'clear' ? 'disabled' : ''}><SliderControl label="模糊程度" formatValue={value => `${value}px`} type="range" aria-label="模糊程度" min="0" max="40" step="1" disabled={surface.blurMode === 'clear'} value={surface.blur} onChange={event => update({ blur: Number(event.target.value) })}/></label>
    </div>
    <small className="client-surface-note">透明和模糊只作用于底层背景，文字保持清晰。每种主题与明暗模式分别保存。</small>
  </section>;
}

export default function ClientAppearanceSettings() {
  const appearance = useClientAppearance();
  const syncedBackground = useClientBackground(), backgroundImage = syncedBackground ?? appearance.backgroundImage;
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const accentKey = `${appearance.theme}-${appearance.mode}`;
  const accent = clientAccent(appearance);
  const patch = (value: Parameters<typeof updateClientAppearance>[0]) => updateClientAppearance(value);

  async function chooseImage(source?: File) {
    if (!source) return;
    setBusy(true); setError('');
    try {
      const image = new window.Image(), url = URL.createObjectURL(source);
      try { await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('无法打开这张图片')); image.src = url; }); }
      finally { URL.revokeObjectURL(url); }
      const response = await fetch('/api/client-background?name=' + encodeURIComponent(source.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: source });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || '背景图片无法保存');
      patch({ backgroundImage: '' });
    } catch (issue) { setError(issue instanceof Error ? issue.message : '背景图片无法保存'); }
    finally { setBusy(false); if (file.current) file.current.value = ''; }
  }

  return <Card title="客户端外观" kicker="CLIENT APPEARANCE" className="client-appearance-card">
    <div className="client-appearance-intro"><div className="client-appearance-icon"><Palette size={20}/></div><div><strong>只改变 Fluent Studio 的操作界面</strong><p>外观偏好保存在本机；背景图片随配置云同步，不会改变浏览器输出画面。</p></div></div>

    <section className="client-theme-section" aria-label="客户端主题">
      <div className="client-theme-heading"><div><span>主题风格</span><small>为工作台选择一套外观</small></div><div className="client-theme-choices">
        <button type="button" aria-pressed={appearance.theme === 'default'} className={appearance.theme === 'default' ? 'selected' : ''} onClick={() => patch({ theme: 'default' })}><span className="client-theme-swatch client-theme-swatch-default"/><span>默认主题</span>{appearance.theme === 'default' && <Check size={14}/>}</button>
        {seasonalThemesEnabled && <button type="button" aria-pressed={appearance.theme === 'christmas'} className={appearance.theme === 'christmas' ? 'selected' : ''} onClick={() => patch({ theme: 'christmas' })}><span className="client-theme-swatch client-theme-swatch-christmas"><Snowflake size={13}/></span><span>圣诞主题</span>{appearance.theme === 'christmas' && <Check size={14}/>}</button>}
      </div></div>

      <div className="client-theme-heading client-theme-mode-heading"><div><span>界面明暗</span><small>{appearance.theme === 'default' ? '默认主题的深色模式' : '圣诞主题支持深色和浅色'}</small></div><div className="client-mode-choices" role="group" aria-label="界面明暗模式">
        <button type="button" aria-pressed={appearance.mode === 'dark'} className={appearance.mode === 'dark' ? 'selected' : ''} onClick={() => patch({ mode: 'dark' })}><span className="client-mode-dot dark"/>深色模式</button>
        <button type="button" aria-pressed={appearance.mode === 'light'} className={appearance.mode === 'light' ? 'selected' : ''} onClick={() => patch({ mode: 'light' })}><Sun size={14}/>浅色模式</button>
      </div></div>
    </section>

    <section className="client-theme-section client-accent-section" aria-label="主题强调色">
      <div className="client-setting-copy"><span>强调色</span><small>{appearance.theme === 'christmas' ? '圣诞主题默认莓果红' : appearance.mode === 'light' ? '浅色模式默认青绿色' : '默认深色主题保留荧光绿'}</small></div>
      <div className="client-accent-control"><label className="client-accent-picker" style={{ '--picker-accent': accent } as CSSProperties}><input type="color" aria-label="自定义客户端强调色" value={accent} onChange={event => patch({ accents: { ...appearance.accents, [accentKey]: event.target.value } })}/><i/><span className="client-sr-only">{accent}</span></label><code>{accent.toUpperCase()}</code><button type="button" className="button secondary" onClick={() => { const accents = { ...appearance.accents }; delete accents[accentKey]; patch({ accents }); }}><RotateCcw size={13}/>恢复当前模式默认色</button></div>
    </section>

    <SurfaceSettings group="navigation" title="导航栏外观" description="顶部标题栏与侧边导航栏"/>
    <SurfaceSettings group="controls" title="控件与面板外观" description="卡片、按钮、输入框与下拉菜单"/>

    <section className="client-theme-section client-background-section" aria-label="客户端背景图片">
      <div className="client-background-heading"><div className="client-setting-icon"><Image size={16}/></div><div><span>自定义背景</span><small>保留原图和动画，开启云同步后可在其他设备恢复</small></div></div>
      <div className="client-background-body"><div className={`client-background-preview${backgroundImage ? ' has-image' : ''}`} style={backgroundImage ? { backgroundImage: `linear-gradient(rgba(16,20,18,${appearance.backgroundShade / 100}),rgba(16,20,18,${appearance.backgroundShade / 100})),url("${backgroundImage}")`, filter: `brightness(${appearance.backgroundBrightness}%) blur(${appearance.backgroundBlurMode === 'clear' ? 0 : appearance.backgroundBlur}px)` } : undefined}><span>{backgroundImage ? '背景预览' : '当前使用主题背景'}</span></div><div className="client-background-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => file.current?.click()}><Image size={14}/>{busy ? '正在上传…' : backgroundImage ? '更换背景图片' : '选择背景图片'}</button>{backgroundImage && <button type="button" className="button secondary" disabled={busy} onClick={async () => { try { const response = await fetch('/api/client-background', { method: 'DELETE' }); if (!response.ok) throw new Error((await response.json()).error); patch({ backgroundImage: '' }); } catch (issue) { setError(issue instanceof Error ? issue.message : '背景图片无法保存'); } }}>移除图片</button>}<input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,.png,.jpg,.jpeg,.jpe,.jfif,.webp,.gif,.avif,.bmp,.dib,.svg,.ico" aria-label="选择客户端背景图片" onChange={event => void chooseImage(event.target.files?.[0])}/><small>PNG / JPEG / WebP / GIF / AVIF / BMP / SVG / ICO · 不限制文件大小</small></div></div>
      <div className="client-image-controls">
        <label><SliderControl label="背景亮度" formatValue={value => `${value}%`} type="range" min="35" max="145" step="1" value={appearance.backgroundBrightness} onChange={event => patch({ backgroundBrightness: Number(event.target.value) })}/></label>
        <label><span>模糊方式</span><select value={appearance.backgroundBlurMode} onChange={event => patch({ backgroundBlurMode: event.target.value as typeof appearance.backgroundBlurMode })}><option value="clear">清晰</option><option value="soft">柔和模糊</option><option value="frosted">磨砂玻璃</option></select></label>
        <label className={appearance.backgroundBlurMode === 'clear' ? 'disabled' : ''}><SliderControl label="模糊程度" formatValue={value => `${value}px`} type="range" min="0" max="24" step="1" disabled={appearance.backgroundBlurMode === 'clear'} value={appearance.backgroundBlur} onChange={event => patch({ backgroundBlur: Number(event.target.value) })}/></label>
        <label><SliderControl label="背景遮罩" formatValue={value => `${value}%`} type="range" min="0" max="80" step="1" value={appearance.backgroundShade} onChange={event => patch({ backgroundShade: Number(event.target.value) })}/></label>
      </div>
    </section>

    {seasonalThemesEnabled && appearance.theme === 'christmas' && <section className="client-holiday-settings"><div className="client-holiday-mark"><Snowflake size={17}/></div><div><strong>圣诞装饰花边</strong><small>在标题栏下方添加常青枝、彩灯与小挂饰</small></div><SwitchControl type="button" checked={appearance.holidayDecor} label="显示圣诞装饰花边" onClick={() => patch({ holidayDecor: !appearance.holidayDecor })}/></section>}
    {error && <p className="client-appearance-error" role="alert">{error}</p>}
    <div className="client-appearance-footer"><span><i style={{ background: accent }}/>{appearance.theme === 'christmas' ? `圣诞主题 · ${appearance.mode === 'dark' ? '深色' : '浅色'}` : appearance.mode === 'dark' ? '默认主题 · 深色模式' : '默认主题 · 浅色模式'}</span><button type="button" className="button secondary" onClick={async () => { try { const response = await fetch('/api/client-background', { method:'DELETE' }); if (!response.ok) throw new Error((await response.json()).error); resetClientAppearance(); setError(''); } catch (issue) { setError(issue instanceof Error ? issue.message : '背景图片无法保存'); } }}>恢复全部默认</button></div>
  </Card>;
}
