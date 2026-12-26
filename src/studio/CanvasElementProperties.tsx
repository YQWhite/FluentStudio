import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ExternalLink, Link2, Trash2 } from "lucide-react";
import { canvasElementText, canvasFontFamilies, isCanvasShapeType, resolveCanvasBinding, validateCanvasAsset, validateCanvasElement, validateCanvasTypography, type CanvasBinding, type CustomCanvasElement } from "../../shared/canvas-elements.mjs";
import { api, useGsi, useMatch, useSettings } from "../state/store";
import { AssetField } from "./controls";
import { resolveCanvasPlayerImage } from "../../shared/canvas-player-images.mjs";
import { getSettingCatalog } from '../../shared/studio-fields.mjs';
import type { Settings } from '../types';
import { studioSectionNames } from './StudioFieldsEditor';
import CanvasShapeProperties from './CanvasShapeProperties';
import '../styles/studio-fields.css';

interface Properties {
  element: CustomCanvasElement;
  onChange: (element: CustomCanvasElement) => void;
  onRemove: () => void;
  disabled?: boolean;
  settings?: Settings;
}
function SettingBindingPicker({ settings, binding, onChange, allowDefault = false, imageOnly, nodeName }: { settings: Settings; binding?: CanvasBinding; onChange: (next: CanvasBinding | undefined) => void; allowDefault?: boolean; imageOnly?: boolean; nodeName: string }) {
  const catalog = getSettingCatalog(settings).filter((entry) => imageOnly === undefined || (entry.type === 'image') === imageOnly);
  const fields = (settings.studio?.fields || []).filter((field) => imageOnly === undefined || (field.type === 'image') === imageOnly);
  const source = binding?.source || (allowDefault ? 'default' : 'setting'), result = resolveCanvasBinding(settings, binding);
  const control = binding?.source === 'custom' ? settings.studio?.fields.find((field) => field.id === binding.fieldId) : settings.studio?.fields.find((field) => field.settingPath === (binding?.source === 'setting' ? binding.path : ''));
  const contentName = control?.label || (binding?.source === 'setting' ? catalog.find((entry) => entry.path === binding.path)?.label : undefined) || '尚未选择内容';
  // 已有主界面控件时按 ID 定位，仅绑定设置路径时按路径打开编辑入口。
  function openControl() { window.dispatchEvent(new CustomEvent('fluent-open-studio-field', { detail: control ? { fieldId: control.id } : binding?.source === 'setting' ? { settingPath: binding.path } : binding?.source === 'custom' ? { fieldId: binding.fieldId } : undefined })); }
  return <div className="studio-binding-editor">
    <header><Link2 size={12}/><strong>主界面控件 <ArrowRight size={12}/> 当前图层</strong></header>
    <p>把主界面的输入框、图片上传等内容连接到“{nodeName}”。以后改一次，画面自动更新。</p>
    <label>这个图层跟随什么内容？<select aria-label="画布数据来源" value={source} onChange={(event) => {
      if (event.target.value === 'default') onChange(undefined);
      else if (event.target.value === 'setting' && catalog[0]) onChange({ source: 'setting', path: catalog[0].path });
      else if (event.target.value === 'custom' && fields[0]) onChange({ source: 'custom', fieldId: fields[0].id });
    }}>{allowDefault && <option value="default">保持原来的比赛数据 / 内容</option>}<option value="setting" disabled={!catalog.length}>已有内容（赛事名称、队标等）</option><option value="custom" disabled={!fields.length}>我创建的主界面控件</option></select></label>
    {source === 'setting' && <label>读取设置<select aria-label="绑定已有设置字段" value={binding?.source === 'setting' ? binding.path : ''} onChange={(event) => onChange({ source: 'setting', path: event.target.value })}><option value="" disabled>选择设置字段…</option>{binding?.source === 'setting' && !catalog.some((entry) => entry.path === binding.path) && <option value={binding.path}>当前设置暂不可用</option>}{catalog.map((entry) => <option key={entry.path} value={entry.path}>{entry.label}</option>)}</select></label>}
    {source === 'custom' && <label>读取控件<select aria-label="绑定自定义控件" value={binding?.source === 'custom' ? binding.fieldId : ''} onChange={(event) => onChange({ source: 'custom', fieldId: event.target.value })}><option value="" disabled>选择自定义控件…</option>{binding?.source === 'custom' && !fields.some((field) => field.id === binding.fieldId) && <option value={binding.fieldId}>原控件已删除</option>}{fields.map((field) => <option value={field.id} key={field.id}>{field.group ? field.group + ' / ' : ''}{field.label}</option>)}</select></label>}
    {binding ? <><div className="studio-binding-relationship" aria-label="当前图层内容关系"><b>{contentName}</b><ArrowRight size={12}/><span>{nodeName}</span><small>{control ? `${studioSectionNames[control.section]} · ${control.group || '自定义设置'}` : '读取原设置页面的内容'}</small></div><small className="studio-binding-value-label">当前画面读取</small><output aria-label="绑定字段当前值">{result?.type === 'image' ? result.value ? '已读取图片素材' : '尚未设置图片' : result?.value === undefined ? '当前没有数据，使用原有或备用内容' : typeof result.value === 'boolean' ? result.value ? '开启' : '关闭' : String(result.value)}</output>{result?.type === 'image' && typeof result.value === 'string' && result.value && <img src={result.value} alt="绑定图片预览"/>}<button type="button" className="studio-edit-linked-control" onClick={openControl}><ExternalLink size={12}/>{control ? '编辑此主界面控件' : '安排主界面输入位置'}</button>{allowDefault && <button type="button" className="studio-unbind-control" onClick={() => onChange(undefined)}>解除绑定，恢复原有数据</button>}</> : <p className="studio-binding-default">目前使用原有内容。需要自己输入时，先选择已有内容或主界面控件。</p>}
  </div>;
}
function ValueInput({ label, value, onCommit, type = "text", min, max, step, multiline = false, maxLength }: {
  label: string; value: string | number; onCommit: (value: string) => boolean; type?: string;
  min?: number; max?: number; step?: number; multiline?: boolean; maxLength?: number;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  function commit() { if (draft !== String(value) && !onCommit(draft)) setDraft(String(value)); }
  return <label className="canvas-element-field" style={{ display: "block", marginTop: 10 }}><span>{label}</span>
    {multiline ? <Textarea aria-label={label} rows={3} maxLength={maxLength} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} style={{ width: "100%", marginTop: 5, resize: "vertical", font: "inherit" }} /> :
      <Input aria-label={label} type={type} min={min} max={max} step={step} maxLength={maxLength} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} style={{ width: "100%", marginTop: 5 }} />}
  </label>;
}
function pickerColor(value: string) {
  if (/^#[a-f0-9]{3,4}$/i.test(value)) return '#' + value.slice(1, 4).split('').map((part) => part + part).join('');
  return /^#[a-f0-9]{6,8}$/i.test(value) ? value.slice(0, 7) : '#000000';
}
function FontAssetField({ value, onSave }: { value: string; onSave: (patch: Pick<CustomCanvasElement, 'fontFamily' | 'fontAsset'>) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const latest = useRef(onSave); latest.current = onSave;
  async function upload(file: File) {
    setError('');
    if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) { setError('请选择 TTF、OTF、WOFF 或 WOFF2 字体文件。'); return; }
    if (file.size > 1024 * 1024) { setError('字体文件最大为 1 MiB。'); return; }
    setBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('无法读取字体文件'));
        reader.onerror = () => reject(new Error('无法读取字体文件'));
        reader.readAsDataURL(file);
      });
      const result = await api<{ path: string; family: string }>('fonts', 'POST', { dataUrl, name: file.name });
      latest.current({ fontAsset: result.path, fontFamily: 'custom' });
    } catch (issue) { setError(issue instanceof Error ? issue.message : '字体上传失败'); }
    finally { setBusy(false); }
  }
  return <div className="canvas-font-upload" style={{ marginTop: 10 }}>
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><label className="button secondary file-button" style={{ fontSize: 10 }}>{busy ? '正在上传字体…' : value ? '替换字体文件' : '上传字体文件'}<input type="file" aria-label="上传自定义字体" accept=".ttf,.otf,.woff,.woff2" disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file); }} /></label><button type="button" disabled={busy || !value} onClick={() => { latest.current({ fontAsset: '', fontFamily: 'system' }); setError(''); }}>恢复系统字体</button></div>
    <small style={{ display: 'block', color: '#819174', marginTop: 6, lineHeight: 1.7 }}>{value ? '自定义字体已上传，可在画布中预览。' : '支持 TTF / OTF / WOFF / WOFF2，最大 1 MiB。'}</small>
    {error && <p role="alert" style={{ color: '#e8af9f', fontSize: 10 }}>{error}</p>}
  </div>;
}
export function CanvasElementProperties({ element, onChange, onRemove, disabled = false, settings: providedSettings }: Properties) {
  const raw = useGsi(), match = useMatch(), liveSettings = useSettings(), settings = providedSettings || liveSettings;
  const [error, setError] = useState("");
  useEffect(() => setError(""), [element.id]);
  function change(patch: Partial<CustomCanvasElement>) {
    try { onChange(validateCanvasElement({ ...element, ...patch })); setError(""); return true; }
    catch (issue) { setError(issue instanceof Error ? issue.message : "请检查元素设置"); return false; }
  }
  const numeric = (key: keyof CustomCanvasElement, label: string, min: number, max: number, step = 1) =>
    <ValueInput key={key} label={label} type="number" value={element[key] as number} min={min} max={max} step={step} onCommit={(value) => change({ [key]: value.trim() ? Number(value) : NaN })} />;
  const binding: CanvasBinding | undefined = element.type === 'setting' ? element.fieldId ? { source: 'custom', fieldId: element.fieldId } : { source: 'setting', path: element.settingPath || 'event' } : undefined;
  const imageMode = ['image', 'steam-image'].includes(element.type) || element.type === 'setting' && resolveCanvasBinding(settings, binding)?.type === 'image';
  // 切换绑定源前清除两种旧引用，设置图层只保留一个有效的数据来源。
  function bind(next: CanvasBinding | undefined) {
    if (!next) return;
    const candidate = { ...element }; delete candidate.settingPath; delete candidate.fieldId;
    try { onChange(validateCanvasElement({ ...candidate, ...(next.source === 'setting' ? { settingPath: next.path } : { fieldId: next.fieldId }) })); setError(''); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '数据来源无效'); }
  }
  if (isCanvasShapeType(element.type)) return <fieldset className="canvas-custom-properties" disabled={disabled} style={{ minWidth: 0, margin: '12px 0 0', padding: '10px 0 0', border: 0, borderTop: '1px solid #34412c' }}>
    <legend style={{ fontWeight: 600, color: '#d8e4cc' }}>图形元素</legend>
    <ValueInput label="元素名称" value={element.name} maxLength={60} onCommit={(name) => change({ name })}/>
    <div className="canvas-position-fields">{numeric('width', '元素宽度', 1, 3840)}{numeric('height', '元素高度', 1, 2160)}</div>
    <CanvasShapeProperties element={element} onChange={onChange} disabled={disabled}/>
    {error && <p role="alert" style={{ color: '#e8af9f', fontSize: 10 }}>{error}</p>}
    <button type="button" className="button secondary" onClick={onRemove} style={{ width: '100%', marginTop: 12 }}><Trash2 size={13}/>删除此元素</button>
  </fieldset>;
  return <fieldset className="canvas-custom-properties" disabled={disabled} style={{ minWidth: 0, margin: "12px 0 0", padding: "10px 0 0", border: 0, borderTop: "1px solid #34412c" }}>
    <legend style={{ fontWeight: 600, padding: "0 5px 0 0", color: "#d8e4cc" }}>自定义元素</legend>
    <ValueInput label="元素名称" value={element.name} maxLength={60} onCommit={(name) => change({ name })} />
    <div className="canvas-position-fields">{numeric('width', '元素宽度', 1, 3840)}{numeric('height', '元素高度', 1, 2160)}</div>
    {element.type === 'setting' && <SettingBindingPicker settings={settings} binding={binding} onChange={bind} nodeName={element.name}/>}
    {imageMode ? <div style={{ marginTop: 12 }}>
      {element.type === 'steam-image' && <>
        <label style={{ display: 'block', marginTop: 10 }}>跟随选手<select aria-label="图片绑定选手来源" value={element.playerSource || 'observed'} onChange={event => change({ playerSource: event.target.value as CustomCanvasElement['playerSource'] })} style={{ width: '100%', marginTop: 5 }}><option value="observed">当前正在观察的选手</option><option value="rosterLeft">左侧选手栏</option><option value="rosterRight">右侧选手栏</option><option value="steamId">指定 SteamID64</option></select></label>
        {['rosterLeft','rosterRight'].includes(element.playerSource || '') && numeric('playerSlot', '选手栏位置', 1, 5)}
        {element.playerSource === 'steamId' && <ValueInput label="图片绑定 SteamID64" value={element.steamId || ''} maxLength={17} onCommit={steamId => change({ steamId: steamId.trim() })} />}
        <label style={{ display: 'block', marginTop: 10 }}>读取素材<select aria-label="选手图片素材类型" value={element.assetField || 'avatar'} onChange={event => change({ assetField: event.target.value as 'avatar' | 'portrait' })} style={{ width: '100%', marginTop: 5 }}><option value="avatar">选手头像</option><option value="portrait">选手半身像</option></select></label>
        <p className="hint" style={{ fontSize: 10, lineHeight: 1.8 }}>根据 SteamID 自动从“自定义 → 选手图片”取图，随当前选手变化。未配置素材时使用下面的备用图片。</p>
        <output aria-label="图片绑定当前选手" style={{ display: 'block', fontSize: 10, overflowWrap: 'anywhere' }}>{resolveCanvasPlayerImage(element, settings, match).steamId || '等待匹配选手'}</output>
        <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('fluent-open-customization', { detail: { section: 'players', steamId: resolveCanvasPlayerImage(element, settings, match).steamId } }))} style={{ width: '100%', marginTop: 10 }}>管理选手图片</button>
      </>}
      {element.type === 'setting' ? <p className="hint" style={{ fontSize: 10, lineHeight: 1.8 }}>图片跟随所选设置或控件。请在对应主页面上传或替换图片。</p> : <AssetField label={element.type === 'steam-image' ? '未匹配备用图片' : '自定义图片'} value={element.asset} onSave={(asset) => { change({ asset }); }} />}
      <label style={{ display: "block", marginTop: 10 }}>图片填充<select aria-label="图片填充方式" value={element.objectFit} onChange={(event) => change({ objectFit: event.target.value as 'contain' | 'cover' })} style={{ width: "100%", marginTop: 5 }}><option value="contain">完整显示</option><option value="cover">铺满并裁切</option></select></label>
    </div> : <>
      {element.type === 'text' ? <ValueInput label="文字内容" value={element.text} maxLength={2000} multiline onCommit={(text) => change({ text })} /> : element.type === 'setting' ? <>
        <ValueInput label="字段缺失时显示" value={element.defaultText} maxLength={200} onCommit={(defaultText) => change({ defaultText })}/>
        <output aria-label="设置字段当前值" style={{ display: 'block', padding: 8, overflowWrap: 'anywhere' }}>{canvasElementText(element, raw, settings)}</output>
      </> : <>
        <ValueInput label="GSI 字段路径" value={element.gsiPath} maxLength={512} onCommit={(gsiPath) => change({ gsiPath })} />
        <label style={{ display: "block", marginTop: 8 }}>常用字段<select aria-label="常用 GSI 字段" value="" onChange={(event) => { if (event.target.value) change({ gsiPath: event.target.value }); }} style={{ width: "100%", marginTop: 5 }}>
          <option value="">选择常用字段…</option><option value="player.name">当前选手昵称</option><option value="player.state.health">当前选手生命值</option><option value="player.match_stats.kills">当前选手击杀数</option><option value="map.name">当前地图</option><option value="map.round">当前回合</option><option value="map.team_ct.score">CT 比分</option><option value="map.team_t.score">T 比分</option><option value="round.phase">回合阶段</option><option value="bomb.state">炸弹状态</option>
        </select></label>
        <ValueInput label="字段缺失时显示" value={element.defaultText} maxLength={200} onCommit={(defaultText) => change({ defaultText })} />
        <p className="hint" style={{ overflowWrap: "anywhere", fontSize: 10, lineHeight: 1.8 }}>用点号选择字段，例如 <code>player.state.health</code>；指定选手可填写 <code>{'allplayers["76561198000000000"].state.health'}</code>。</p>
        <label style={{ display: "block", marginTop: 8 }}>当前读取结果<output aria-label="GSI 字段当前值" style={{ display: "block", padding: 8, marginTop: 5, background: "#101713", color: "#bfd19f", overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>{canvasElementText(element, raw)}</output></label>
      </>}
      <ValueInput label="元素文字前缀" value={element.prefix} maxLength={80} onCommit={(prefix) => change({ prefix })} />
      <ValueInput label="元素文字后缀" value={element.suffix} maxLength={80} onCommit={(suffix) => change({ suffix })} />
      <label style={{ display: "block", marginTop: 10 }}>字体<select aria-label="元素字体" value={element.fontFamily} onChange={(event) => change({ fontFamily: event.target.value as CustomCanvasElement['fontFamily'] })} style={{ width: "100%", marginTop: 5 }}>{canvasFontFamilies.map((family) => <option value={family} key={family} disabled={family === 'custom' && !element.fontAsset}>{family === 'system' ? '系统默认' : family === 'Microsoft YaHei' ? '微软雅黑' : family === 'monospace' ? '等宽字体' : family === 'custom' ? '已上传字体' : family}</option>)}</select></label>
      <FontAssetField key={element.id} value={element.fontAsset} onSave={(patch) => { change(patch); }} />
      <div className="canvas-position-fields">{numeric('fontSize', '元素字号', 6, 200)}{numeric('fontWeight', '元素字重', 100, 900, 100)}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 12 }}>
        <label><input type="checkbox" aria-label="元素斜体" checked={element.italic} onChange={(event) => change({ italic: event.target.checked })} /> 斜体</label>
        <label><input type="checkbox" aria-label="元素下划线" checked={element.underline} onChange={(event) => change({ underline: event.target.checked })} /> 下划线</label>
      </div>
      <label style={{ display: "block", marginTop: 10 }}>文字对齐<select aria-label="元素文字对齐" value={element.align} onChange={(event) => change({ align: event.target.value as CustomCanvasElement['align'] })} style={{ width: "100%", marginTop: 5 }}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option><option value="justify">两端对齐</option></select></label>
      <div className="canvas-position-fields">{numeric('lineHeight', '元素行高', 0.7, 3, 0.1)}{numeric('letterSpacing', '元素字间距', -5, 30, 0.5)}</div>
      <div style={{ display: "flex", alignItems: "end", gap: 8 }}><div style={{ flex: 1 }}><ValueInput label="文字颜色" value={element.color} maxLength={9} onCommit={(color) => change({ color })} /></div><input aria-label="选择元素文字颜色" type="color" value={pickerColor(element.color)} onChange={(event) => change({ color: event.target.value })} style={{ width: 34, height: 29, padding: 2 }} /></div>
    </>}
    {numeric('padding', '元素内边距', 0, 60)}
    <ValueInput label="元素背景颜色" value={element.background} maxLength={11} onCommit={(background) => change({ background })} />
    <p className="hint" style={{ fontSize: 10 }}>背景可填写 transparent（透明）或十六进制颜色。</p>
    {error && <p role="alert" style={{ color: "#e8af9f", fontSize: 10, lineHeight: 1.8 }}>{error}</p>}
    <button type="button" className="button secondary" onClick={onRemove} style={{ width: "100%", marginTop: 12 }}><Trash2 size={13} />删除此元素</button>
  </fieldset>;
}
export default CanvasElementProperties;

type Typography = Partial<Pick<CustomCanvasElement, 'fontFamily' | 'fontAsset' | 'fontSize' | 'fontWeight' | 'italic' | 'underline' | 'color' | 'align' | 'lineHeight' | 'letterSpacing'>>;
export function CanvasBuiltinProperties({ node, value, onChange, onOpenCustomization, disabled = false, settings: providedSettings }: {
  node: { id: string; name: string; text?: boolean; kind?: string; binding?: string; description?: string; source?: string };
  value: { typography?: Typography; asset?: string; binding?: CanvasBinding };
  onChange: (patch: { typography?: Typography; asset?: string; binding?: CanvasBinding }) => void;
  onOpenCustomization?: () => void;
  disabled?: boolean;
  settings?: Settings;
}) {
  const liveSettings = useSettings(), settings = providedSettings || liveSettings;
  const [error, setError] = useState('');
  useEffect(() => setError(''), [node.id]);
  const typography = value.typography || {};
  // 清空输入即移除此项样式覆盖，让图层恢复继承默认排版。
  function style(key: keyof Typography, entry: string | number | boolean | undefined) {
    const next = { ...typography };
    if (entry === undefined || entry === '') delete next[key]; else Object.assign(next, { [key]: entry });
    try { onChange({ typography: validateCanvasTypography(next) }); setError(''); return true; }
    catch (issue) { setError(issue instanceof Error ? issue.message : '文字样式无效'); return false; }
  }
  function number(key: keyof Typography, label: string, min: number, max: number, step = 1) {
    return <ValueInput key={key} label={label} value={typography[key] as number ?? ''} type="number" min={min} max={max} step={step} onCommit={(entry) => style(key, entry.trim() ? Number(entry) : undefined)} />;
  }
  if (!node.text && !['text', 'gsi', 'image', 'steam-image', 'media'].includes(node.kind || '') && !value.asset) return null;
  const playerImage = node.kind === 'steam-image';
  const bindingEditor = (node.text || ['text', 'gsi', 'image', 'steam-image'].includes(node.kind || '') || value.binding) && <SettingBindingPicker settings={settings} binding={value.binding} allowDefault imageOnly={node.kind === 'image' || playerImage} onChange={(binding) => onChange({ binding })} nodeName={node.name}/>;
  if (playerImage || node.kind === 'media') return <fieldset className="canvas-builtin-properties" disabled={disabled} style={{ minWidth: 0, margin: '12px 0 0', padding: '10px 0 0', border: 0, borderTop: '1px solid #34412c' }}>
    <legend style={{ fontWeight: 600, color: '#d8e4cc' }}>{playerImage ? '选手专属图片' : '媒体来源'}</legend>
    {bindingEditor}
    <p style={{ color: '#a1b193', fontSize: 10, lineHeight: 1.8 }}>{node.description || (playerImage ? '图片按选手 SteamID 匹配，切换选手后自动显示对应素材。' : '媒体内容来自独立的自定义设置。')}</p>
    {playerImage && <button type="button" onClick={() => onOpenCustomization ? onOpenCustomization() : window.dispatchEvent(new CustomEvent('fluent-open-customization', { detail: { section: 'players' } }))} style={{ width: '100%', marginTop: 8 }}>前往自定义设置 · 选手素材</button>}
    {value.asset && <><p style={{ color: '#dab57f', fontSize: 10, lineHeight: 1.8 }}>此图层保留了旧版固定图片覆盖，可能遮住选手的专属素材。</p><button type="button" onClick={() => onChange({ asset: '' })} style={{ width: '100%', marginTop: 8 }}>移除固定图片覆盖</button></>}
  </fieldset>;
  return <fieldset className="canvas-builtin-properties" disabled={disabled} style={{ minWidth: 0, margin: '12px 0 0', padding: '10px 0 0', border: 0, borderTop: '1px solid #34412c' }}>
    <legend style={{ fontWeight: 600, color: '#d8e4cc' }}>{node.kind === 'image' ? '图片素材' : '文字样式'}</legend>
    {bindingEditor}
    {node.kind === 'image' ? <AssetField label="替换图层图片" value={value.asset || ''} onSave={(asset) => { try { onChange({ asset: validateCanvasAsset(asset) }); setError(''); } catch (issue) { setError(issue instanceof Error ? issue.message : '图片路径无效'); } }} /> : <>
      <label style={{ display: 'block', marginTop: 10 }}>字体<select aria-label="图层字体" value={typography.fontFamily || ''} onChange={(event) => style('fontFamily', event.target.value || undefined)} style={{ width: '100%', marginTop: 5 }}><option value="">原有字体</option>{canvasFontFamilies.map((family) => <option key={family} value={family} disabled={family === 'custom' && !typography.fontAsset}>{family === 'system' ? '系统默认' : family === 'Microsoft YaHei' ? '微软雅黑' : family === 'monospace' ? '等宽字体' : family === 'custom' ? '已上传字体' : family}</option>)}</select></label>
      <FontAssetField key={node.id} value={typography.fontAsset || ''} onSave={(patch) => { try { onChange({ typography: validateCanvasTypography({ ...typography, ...patch }) }); setError(''); } catch (issue) { setError(issue instanceof Error ? issue.message : '字体设置无效'); } }} />
      <div className="canvas-position-fields">{number('fontSize', '图层字号', 6, 200)}{number('fontWeight', '图层字重', 100, 900, 100)}</div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}><label><input aria-label="图层斜体" type="checkbox" checked={typography.italic || false} onChange={(event) => style('italic', event.target.checked)} /> 斜体</label><label><input aria-label="图层下划线" type="checkbox" checked={typography.underline || false} onChange={(event) => style('underline', event.target.checked)} /> 下划线</label></div>
      <label style={{ display: 'block', marginTop: 10 }}>对齐<select aria-label="图层文字对齐" value={typography.align || ''} onChange={(event) => style('align', event.target.value || undefined)} style={{ width: '100%', marginTop: 5 }}><option value="">原有对齐</option><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option><option value="justify">两端对齐</option></select></label>
      <div className="canvas-position-fields">{number('lineHeight', '图层行高', 0.7, 3, 0.1)}{number('letterSpacing', '图层字间距', -5, 30, 0.5)}</div>
      <ValueInput label="图层文字颜色" value={typography.color || ''} maxLength={9} onCommit={(entry) => style('color', entry || undefined)} />
      <button type="button" onClick={() => { onChange({ typography: {} }); setError(''); }} style={{ width: '100%', marginTop: 12 }}>恢复原有文字样式</button>
    </>}
    {error && <p role="alert" style={{ color: '#e8af9f', fontSize: 10, lineHeight: 1.8 }}>{error}</p>}
  </fieldset>;
}
