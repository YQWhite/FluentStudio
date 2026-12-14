import { useRef, useState, type CSSProperties } from 'react';
import { Check, Image, Palette, RotateCcw, Snowflake, Sun } from 'lucide-react';
import { Card } from './controls';
import { clientAccent, resetClientAppearance, updateClientAppearance, useClientAppearance } from '../client-appearance';
import '../styles/client-appearance.css';

function imageData(file: File) {
  return new Promise<string>((resolve, reject) => {
    const image = new window.Image();
    const objectUrl = URL.createObjectURL(file);
    image.onload = () => {
      const maxWidth = 2560, maxHeight = 1600, scale = Math.min(1, maxWidth / image.naturalWidth, maxHeight / image.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      URL.revokeObjectURL(objectUrl);
      if (!context) { reject(new Error('无法读取这张图片')); return; }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const encode = (quality: number, attempts: number) => canvas.toBlob(blob => {
        if (!blob) { reject(new Error('图片处理失败')); return; }
        if (blob.size > 1_400_000 && attempts > 0) { encode(quality - 0.12, attempts - 1); return; }
        if (blob.size > 1_400_000) { reject(new Error('图片压缩后仍然太大，请选择更小的图片')); return; }
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('无法保存这张图片'));
        reader.readAsDataURL(blob);
      }, 'image/webp', quality);
      encode(0.82, 4);
    };
    image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('无法打开这张图片')); };
    image.src = objectUrl;
  });
}

export default function ClientAppearanceSettings() {
  const appearance = useClientAppearance();
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const accentKey = `${appearance.theme}-${appearance.mode}`;
  const accent = clientAccent(appearance);
  const patch = (value: Parameters<typeof updateClientAppearance>[0]) => updateClientAppearance(value);

  async function chooseImage(source?: File) {
    if (!source) return;
    setBusy(true); setError('');
    try {
      if (!source.type.startsWith('image/')) throw new Error('请选择一张图片文件');
      if (source.size > 20 * 1024 * 1024) throw new Error('原图不能大于 20 MB');
      patch({ backgroundImage: await imageData(source) });
    } catch (issue) { setError(issue instanceof Error ? issue.message : '背景图片无法保存'); }
    finally { setBusy(false); if (file.current) file.current.value = ''; }
  }

  return <Card title="客户端外观" kicker="CLIENT APPEARANCE" className="client-appearance-card">
    <div className="client-appearance-intro"><div className="client-appearance-icon"><Palette size={20}/></div><div><strong>只改变 Fluent Studio 的操作界面</strong><p>这些偏好保存在本机，不会修改比赛配置，也不会改变浏览器输出画面。</p></div></div>

    <section className="client-theme-section" aria-label="客户端主题">
      <div className="client-theme-heading"><div><span>主题风格</span><small>为工作台选择一套外观</small></div><div className="client-theme-choices">
        <button type="button" aria-pressed={appearance.theme === 'default'} className={appearance.theme === 'default' ? 'selected' : ''} onClick={() => patch({ theme: 'default' })}><span className="client-theme-swatch client-theme-swatch-default"/><span>默认主题</span>{appearance.theme === 'default' && <Check size={14}/>}</button>
        <button type="button" aria-pressed={appearance.theme === 'christmas'} className={appearance.theme === 'christmas' ? 'selected' : ''} onClick={() => patch({ theme: 'christmas' })}><span className="client-theme-swatch client-theme-swatch-christmas"><Snowflake size={13}/></span><span>圣诞主题</span>{appearance.theme === 'christmas' && <Check size={14}/>}</button>
      </div></div>

      <div className="client-theme-heading client-theme-mode-heading"><div><span>界面明暗</span><small>{appearance.theme === 'default' ? '默认主题的深色模式' : '圣诞主题支持深色和浅色'}</small></div><div className="client-mode-choices" role="group" aria-label="界面明暗模式">
        <button type="button" aria-pressed={appearance.mode === 'dark'} className={appearance.mode === 'dark' ? 'selected' : ''} onClick={() => patch({ mode: 'dark' })}><span className="client-mode-dot dark"/>深色模式</button>
        <button type="button" aria-pressed={appearance.mode === 'light'} className={appearance.mode === 'light' ? 'selected' : ''} onClick={() => patch({ mode: 'light' })}><Sun size={14}/>浅色模式</button>
      </div></div>
    </section>

    <section className="client-theme-section client-accent-section" aria-label="主题强调色">
      <div className="client-setting-copy"><span>强调色</span><small>{appearance.theme === 'christmas' ? '圣诞主题默认莓果红' : appearance.mode === 'light' ? '浅色模式默认青绿色' : '默认深色主题保留荧光绿'}</small></div>
      <div className="client-accent-control"><label className="client-accent-picker" style={{ '--picker-accent': accent } as CSSProperties}><input type="color" aria-label="自定义客户端强调色" value={accent} onChange={event => patch({ accents: { [accentKey]: event.target.value } })}/><i/><span className="client-sr-only">{accent}</span></label><code>{accent.toUpperCase()}</code><button type="button" className="button secondary" onClick={() => { const accents = { ...appearance.accents }; delete accents[accentKey]; patch({ accents }); }}><RotateCcw size={13}/>恢复当前模式默认色</button></div>
    </section>

    <section className="client-theme-section client-background-section" aria-label="客户端背景图片">
      <div className="client-background-heading"><div className="client-setting-icon"><Image size={16}/></div><div><span>自定义背景</span><small>只用于客户端工作区，图片会压缩并保存在本机</small></div></div>
      <div className="client-background-body"><div className={`client-background-preview${appearance.backgroundImage ? ' has-image' : ''}`} style={appearance.backgroundImage ? { backgroundImage: `linear-gradient(rgba(16,20,18,${appearance.backgroundShade / 100}),rgba(16,20,18,${appearance.backgroundShade / 100})),url("${appearance.backgroundImage}")`, filter: `brightness(${appearance.backgroundBrightness}%) blur(${appearance.backgroundBlurMode === 'clear' ? 0 : appearance.backgroundBlur}px)` } : undefined}><span>{appearance.backgroundImage ? '背景预览' : '当前使用主题背景'}</span></div><div className="client-background-actions"><button type="button" className="button secondary" disabled={busy} onClick={() => file.current?.click()}><Image size={14}/>{busy ? '正在处理图片…' : appearance.backgroundImage ? '更换背景图片' : '选择背景图片'}</button>{appearance.backgroundImage && <button type="button" className="button secondary" onClick={() => patch({ backgroundImage: '' })}>移除图片</button>}<input ref={file} type="file" accept="image/*" aria-label="选择客户端背景图片" onChange={event => void chooseImage(event.target.files?.[0])}/><small>PNG、JPEG、WebP 等常见图片，原图最大 20 MB</small></div></div>
      <div className="client-image-controls">
        <label><span>背景亮度 <b>{appearance.backgroundBrightness}%</b></span><input type="range" min="35" max="145" step="1" value={appearance.backgroundBrightness} onChange={event => patch({ backgroundBrightness: Number(event.target.value) })}/></label>
        <label><span>模糊方式</span><select value={appearance.backgroundBlurMode} onChange={event => patch({ backgroundBlurMode: event.target.value as typeof appearance.backgroundBlurMode })}><option value="clear">清晰</option><option value="soft">柔和模糊</option><option value="frosted">磨砂玻璃</option></select></label>
        <label className={appearance.backgroundBlurMode === 'clear' ? 'disabled' : ''}><span>模糊程度 <b>{appearance.backgroundBlur}px</b></span><input type="range" min="0" max="24" step="1" disabled={appearance.backgroundBlurMode === 'clear'} value={appearance.backgroundBlur} onChange={event => patch({ backgroundBlur: Number(event.target.value) })}/></label>
        <label><span>背景遮罩 <b>{appearance.backgroundShade}%</b></span><input type="range" min="0" max="80" step="1" value={appearance.backgroundShade} onChange={event => patch({ backgroundShade: Number(event.target.value) })}/></label>
      </div>
    </section>

    {appearance.theme === 'christmas' && <section className="client-holiday-settings"><div className="client-holiday-mark"><Snowflake size={17}/></div><div><strong>圣诞装饰花边</strong><small>在标题栏下方添加常青枝、彩灯与小挂饰</small></div><button type="button" role="switch" aria-checked={appearance.holidayDecor} aria-label="显示圣诞装饰花边" className={`client-holiday-toggle${appearance.holidayDecor ? ' on' : ''}`} onClick={() => patch({ holidayDecor: !appearance.holidayDecor })}><i/></button></section>}
    {error && <p className="client-appearance-error" role="alert">{error}</p>}
    <div className="client-appearance-footer"><span><i style={{ background: accent }}/>{appearance.theme === 'christmas' ? `圣诞主题 · ${appearance.mode === 'dark' ? '深色' : '浅色'}` : appearance.mode === 'dark' ? '默认主题 · 深色模式' : '默认主题 · 浅色模式'}</span><button type="button" className="button secondary" onClick={() => { resetClientAppearance(); setError(''); }}>恢复全部默认</button></div>
  </Card>;
}
