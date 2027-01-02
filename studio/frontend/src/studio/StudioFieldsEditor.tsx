import { Input } from '@/components/ui/input';
import { useEffect, useState } from 'react';
import { ArrowRight, Check, ExternalLink, Link2, Plus, Trash2 } from 'lucide-react';
import { createStudioField, getSettingCatalog, getStudioValue, studioDefaults, studioFieldTypes, studioSections, validateStudio, type StudioConfig, type StudioField, type StudioFieldType, type StudioSection, type StudioValue } from '../../shared/studio-fields.mjs';
import { getCanvasCatalog } from '../../shared/canvas-layout.mjs';
import type { Settings } from '../types';
import StudioFieldControl from './StudioFieldControl';
import '../styles/studio-fields.css';

export const studioSectionNames: Record<StudioSection, string> = { overview: '导播总览', match: '比赛准备', radar: '原生小地图', output: '输出与捕获', setup: '连接与设置', customize: '自定义' };
const typeNames: Record<StudioFieldType, string> = { text: '单行文字', textarea: '多行文字', number: '数字', toggle: '开关', select: '下拉选择', color: '颜色', image: '图片上传' };
export type StudioElementSource = { fieldId: string } | { settingPath: string };
export interface StudioSelectedNode { id: string; name: string; kind?: string; text?: boolean; locked?: boolean }
interface Props {
  studio: StudioConfig; settings: Settings; onChange: (next: StudioConfig) => void;
  onMessage?: (message: string) => void; onAddElement?: (source: StudioElementSource) => void;
  selectedNode?: StudioSelectedNode; onBindSelected?: (source: StudioElementSource) => void;
  onSelectNode?: (id: string) => void; onPreviewPage?: (section: StudioSection) => void;
  focusedSource?: StudioElementSource | null;
}
function DraftInput({ label, value, onCommit, type = 'text', maxLength, min, max, step }: { label: string; value: string | number; onCommit: (value: string) => void; type?: string; maxLength?: number; min?: number; max?: number; step?: number }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return <label className="studio-editor-field"><span>{label}</span><Input aria-label={label} type={type} value={draft} min={min} max={max} step={step} maxLength={maxLength} onChange={(event) => setDraft(event.target.value)} onBlur={() => { if (draft !== String(value)) onCommit(draft); }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}/></label>;
}
const valueLabel = (value: StudioValue) => typeof value === 'boolean' ? value ? '开启' : '关闭' : String(value) || '尚未填写';
const positionLabel = (position: number) => position === 0 ? '页面最上方' : position === 100 ? '页面末尾' : `第 ${position} 张原有卡片之后`;
export default function StudioFieldsEditor({ studio, settings, onChange, onMessage, onAddElement, selectedNode, onBindSelected, onSelectNode, onPreviewPage, focusedSource }: Props) {
  const original = (studio || studioDefaults) as StudioConfig;
  const config = { ...original, values: { ...original.values } };
  for (const entry of config.fields) if (entry.settingPath) {
    try { config.values[entry.id] = getStudioValue({ ...settings, studio: original }, entry.id); }
    catch { delete config.values[entry.id]; }
  }
  const [selected, setSelected] = useState(config.fields[0]?.id || ''), [type, setType] = useState<StudioFieldType>('text'), [catalogPath, setCatalogPath] = useState(''), [error, setError] = useState('');
  const [contentMode, setContentMode] = useState<'new'|'existing'>('new'), [existingSelected, setExistingSelected] = useState(false);
  useEffect(() => { if (!config.fields.some((entry) => entry.id === selected)) setSelected(config.fields[0]?.id || ''); }, [config.fields, selected]);
  const focusedField = focusedSource && 'fieldId' in focusedSource ? focusedSource.fieldId : '', focusedPath = focusedSource && 'settingPath' in focusedSource ? focusedSource.settingPath : '';
  useEffect(() => {
    if (focusedField) { setSelected(focusedField); setExistingSelected(false); setContentMode('new'); }
    else if (focusedPath) { const proxy = config.fields.find((entry) => entry.settingPath === focusedPath); if (proxy) { setSelected(proxy.id); setExistingSelected(false); } else { setCatalogPath(focusedPath); setExistingSelected(true); setContentMode('existing'); } }
  }, [focusedSource]);
  const field = existingSelected ? undefined : config.fields.find((entry) => entry.id === selected), catalog = getSettingCatalog(settings), existing = existingSelected ? catalog.find((entry) => entry.path === catalogPath) : undefined;
  const source: StudioElementSource | undefined = field ? { fieldId: field.id } : existing ? { settingPath: existing.path } : undefined;
  const contentName = field?.label || existing?.label || '尚未选择内容', contentType = field?.type || existing?.type;
  let currentValue: StudioValue = field?.defaultValue ?? existing?.value ?? '', sourceError = '';
  if (field) {
    try { currentValue = getStudioValue({ ...settings, studio: config }, field.id); }
    catch { sourceError = '关联设置暂不可用。解除已有设置关联后，可继续编辑此控件。'; }
  }
  const canvas = settings.canvas, nodeCatalog = getCanvasCatalog(canvas);
  const sameSource = (binding?: { source: string; fieldId?: string; path?: string }) => !!binding && (field ? binding.source === 'custom' && binding.fieldId === field.id || !!field.settingPath && binding.source === 'setting' && binding.path === field.settingPath : !!existing && binding.source === 'setting' && binding.path === existing.path);
  const links = nodeCatalog.filter((node) => {
    if (sameSource(canvas?.nodes?.[node.id]?.binding)) return true;
    const element = canvas?.elements?.find((entry) => entry.id === node.id);
    return element?.type === 'setting' && (field ? element.fieldId === field.id || !!field.settingPath && element.settingPath === field.settingPath : !!existing && element.settingPath === existing.path);
  });
  const selectedImage = ['image','steam-image'].includes(selectedNode?.kind || ''), selectedText = !!selectedNode?.text || ['text','gsi','setting'].includes(selectedNode?.kind || '');
  const canBind = !!source && !!selectedNode && !selectedNode.locked && (selectedNode.kind === 'setting' || (contentType === 'image' ? selectedImage : selectedText));
  function emit(next: StudioConfig) { try { const clean = validateStudio(next) as StudioConfig; onChange(clean); setError(''); return true; } catch (issue) { const text = issue instanceof Error ? issue.message : '请检查控件设置。'; setError(text); onMessage?.(text); return false; } }
  function changeField(patch: Partial<StudioField>) {
    if (!field) return;
    const next = { ...field, ...patch };
    for (const key of Object.keys(next) as (keyof StudioField)[]) if (next[key] === undefined) delete next[key];
    emit({ ...config, fields: config.fields.map((entry) => entry.id === field.id ? next : entry) });
  }
  // 保留控件 ID 和页面位置，让已有绑定继续指向该控件。旧值可能与新类型不符，需清除。
  function changeType(nextType: StudioFieldType) {
    if (!field) return;
    const replacement = createStudioField(nextType, { id: field.id, label: field.label, section: field.section, group: field.group, position: field.position, order: field.order }) as StudioField;
    const values = { ...config.values }; delete values[field.id];
    emit({ ...config, fields: config.fields.map((entry) => entry.id === field.id ? replacement : entry), values });
  }
  // 失效的默认值回退到第一项，失效的已保存值直接清除，后续读取会走默认值。
  function options(nextOptions: NonNullable<StudioField['options']>) {
    if (!field || !nextOptions.length) return;
    const next = { ...field, options: nextOptions }, values = { ...config.values };
    if (!nextOptions.some((entry) => Object.is(entry.value, next.defaultValue))) next.defaultValue = nextOptions[0].value;
    if (Object.hasOwn(values, field.id) && !nextOptions.some((entry) => Object.is(entry.value, values[field.id]))) delete values[field.id];
    emit({ ...config, fields: config.fields.map((entry) => entry.id === field.id ? next : entry), values });
  }
  function option(index: number, patch: { label?: string; value?: StudioValue }) { if (field?.options) options(field.options.map((entry, at) => at === index ? { ...entry, ...patch } : entry)); }
  function remove() {
    if (!field || !window.confirm(`删除“${field.label}”控件？绑定它的画布元素会在数据缺失时使用备用内容。`)) return;
    const values = { ...config.values }; delete values[field.id];
    emit({ ...config, fields: config.fields.filter((entry) => entry.id !== field.id), values });
  }
  function createExisting() {
    const entry = catalog.find((item) => item.path === catalogPath); if (!entry) return;
    const next = createStudioField(entry.type, { label: entry.label, settingPath: entry.path, section: entry.section, defaultValue: entry.value, ...(entry.options ? { options: entry.options } : {}), ...(entry.min !== undefined ? { min: entry.min } : {}), ...(entry.max !== undefined ? { max: entry.max } : {}), ...(entry.step !== undefined ? { step: entry.step } : {}) }) as StudioField;
    if (emit({ ...config, fields: [...config.fields, next] })) { setSelected(next.id); setExistingSelected(false); }
  }
  return <section className="studio-fields-editor" aria-label="Studio 自定义控件">
    <header><strong>主界面与画面联动</strong><small>{config.fields.length} / 128</small></header>
    <p className="studio-guide-intro">例如：在导播总览输入“决赛”，画面上的赛事阶段就会一起改变。</p>
    <section className="studio-guide-step" aria-label="第一步 选择内容">
      <h3><span>1</span>选内容<small>要在画面上显示什么？</small></h3>
      {config.fields.length > 0 && <label className="studio-editor-field"><span>继续编辑已建的控件</span><select aria-label="编辑自定义控件" value={existingSelected ? '' : selected} onChange={(event) => { setSelected(event.target.value); setExistingSelected(false); setError(''); }}><option value="" disabled>选择控件…</option>{config.fields.map((entry) => <option key={entry.id} value={entry.id}>{entry.label} · {studioSectionNames[entry.section]}</option>)}</select></label>}
      <div className="studio-content-tabs"><button type="button" aria-pressed={contentMode === 'new'} onClick={() => { setContentMode('new'); setExistingSelected(false); }}>新建内容</button><button type="button" aria-pressed={contentMode === 'existing'} onClick={() => setContentMode('existing')}>使用已有设置</button></div>
      {contentMode === 'new' ? <div className="studio-editor-add"><select aria-label="新增控件类型" value={type} onChange={(event) => setType(event.target.value as StudioFieldType)}>{studioFieldTypes.map((value) => <option key={value} value={value}>{typeNames[value as StudioFieldType]}</option>)}</select><button type="button" disabled={config.fields.length >= 128} onClick={() => { const next = createStudioField(type) as StudioField; if (emit({ ...config, fields: [...config.fields, next] })) { setSelected(next.id); setExistingSelected(false); } }}><Plus size={13}/>添加控件</button></div> : <div className="studio-editor-existing"><select aria-label="已有设置字段" value={catalogPath} onChange={(event) => { setCatalogPath(event.target.value); setExistingSelected(true); }}><option value="">选择赛事名称、队标等已有内容…</option>{catalog.map((entry) => <option key={entry.path} value={entry.path}>{entry.label}</option>)}</select><p>原设置与新控件使用同一份内容，修改任意一处都会同步。</p><button type="button" disabled={!catalogPath || config.fields.length >= 128} onClick={createExisting}><Plus size={12}/>创建此设置的控件</button></div>}
      {field ? <div className="studio-editor-details" key={field.id}>
        <DraftInput label="控件显示名称" value={field.label} maxLength={80} onCommit={(label) => changeField({ label })}/>
        <StudioFieldControl key={field.id + ':current:' + field.type} field={field} label="控件当前值" value={currentValue} disabled={!!sourceError} onChange={(value) => { emit({ ...config, values: { ...config.values, [field.id]: value } }); }}/>
        {sourceError && <p className="studio-field-error" role="status">{sourceError}</p>}
      </div> : existing ? <div className="studio-chosen-content"><strong>{existing.label}</strong><small>已有设置 · {typeNames[existing.type]}</small></div> : <p className="studio-editor-empty">先添加一个控件，为你的主页面安排常用设置。</p>}
      {source && <div className="studio-value-preview" aria-label="当前内容预览"><small>画面将读取的内容</small>{contentType === 'image' ? currentValue ? <img src={String(currentValue)} alt="当前内容图片预览"/> : <span>尚未上传图片</span> : <output aria-label="所选内容当前值">{valueLabel(currentValue)}</output>}</div>}
    </section>
    <section className="studio-guide-step" aria-label="第二步 放到主界面">
      <h3><span>2</span>放到主界面<small>以后在哪里修改？</small></h3>
      {field ? <>
        <label className="studio-editor-field"><span>显示页面</span><select aria-label="控件显示页面" value={field.section} onChange={(event) => changeField({ section: event.target.value as StudioSection })}>{studioSections.map((value) => <option key={value} value={value}>{studioSectionNames[value as StudioSection]}</option>)}</select></label>
        <div className="studio-page-location" aria-label="主界面位置预览"><div className="studio-page-location-heading">{studioSectionNames[field.section]}</div>{field.position > 0 && <div className="studio-page-original">原有页面卡片{field.position < 100 ? ` × ${field.position}` : ''}</div>}<div className="studio-page-control"><b>{field.group || '自定义设置'}</b><span>{field.label}</span><small>{contentType === 'image' ? '图片上传控件' : valueLabel(currentValue)}</small></div>{field.position < 100 && <div className="studio-page-original">后续页面内容</div>}</div>
        <div className="studio-location-actions" aria-label="快速安排控件位置">{[[0,'放最上方'],[1,'第一张卡片后'],[100,'放到末尾']].map(([position,label]) => <button key={position} type="button" aria-pressed={field.position === position} onClick={() => changeField({ position: Number(position) })}>{label}</button>)}</div>
        <p className="studio-editor-note">当前：{positionLabel(field.position)}。保存 UI 方案后，会出现在这个页面。</p>
        {onPreviewPage && <button type="button" className="studio-preview-page" onClick={() => onPreviewPage(field.section)}><ExternalLink size={12}/>预览主界面位置</button>}
      </> : <p className="studio-step-empty">{existing ? '先点击上方“创建此设置的控件”，再选择它出现的页面。已有内容也可以直接显示到画面。' : '选好内容后，在这里安排控件的页面与位置。'}</p>}
    </section>
    <section className="studio-guide-step" aria-label="第三步 放到画面">
      <h3><span>3</span>放到画面<small>让画面跟随这个内容</small></h3>
      {source ? <>
        <div className="studio-relationship" aria-label="控件与画面关系"><div><small>{field ? '主界面控件' : '已有设置'}</small><b>{contentName}</b><span>{field ? studioSectionNames[field.section] : '原设置页面'}</span></div><ArrowRight size={16}/><div><small>画面显示</small><b>{links.length ? `${links.length} 个元素已连接` : '等待连接'}</b><span>{links.length ? '内容改变时一起更新' : '选择下方任一操作'}</span></div></div>
        {onAddElement && <button type="button" className="studio-add-display" aria-label={field ? '添加到画布' : '添加已有配置元素'} onClick={() => onAddElement(source)}><Plus size={13}/>{field ? '添加到画布' : '添加已有配置元素'}<small>新建{contentType === 'image' ? '图片' : '显示'}元素</small></button>}
        {onBindSelected && <button type="button" className="studio-bind-selected" disabled={!canBind} onClick={() => { if (canBind) onBindSelected(source); }}><Link2 size={13}/>{selectedNode ? `连接到“${selectedNode.name}”` : '连接到选中的画面元素'}</button>}
        {onBindSelected && !canBind && <p className="studio-editor-note">{!selectedNode ? `先在右侧选择一个${contentType === 'image' ? '图片' : '文字'}图层，便可替换它显示的内容。` : selectedNode.locked ? '请先解锁选中的图层。' : `当前内容需要${contentType === 'image' ? '图片' : '文字'}图层，请在右侧选择对应元素。`}</p>}
        {links.length > 0 ? <ul className="studio-bound-layers" aria-label="已连接的画面元素">{links.map((node) => <li key={node.id}><Check size={12}/><span>{node.name}{canvas?.nodes?.[node.id]?.deleted && <small>已删除</small>}</span>{onSelectNode && <button type="button" aria-label={`定位图层 ${node.name}`} onClick={() => onSelectNode(node.id)}>定位</button>}</li>)}</ul> : <p className="studio-step-empty">还没有画面元素读取这份内容。添加显示元素，或连接已有图层后即可联动。</p>}
        <p className="studio-save-reminder"><Check size={12}/>最后点击顶部“保存 UI 方案”，同时保存控件、位置与连接。</p>
      </> : <p className="studio-step-empty">先选好内容，再决定它要显示在画面的哪个位置。</p>}
    </section>
    {field && <details className="studio-editor-advanced" key={field.id}>
      <summary>高级设置 <small>类型、默认值、分组与顺序</small></summary>
      <label className="studio-editor-field"><span>控件类型</span><select aria-label="控件类型" value={field.type} onChange={(event) => changeType(event.target.value as StudioFieldType)}>{studioFieldTypes.map((value) => <option key={value} value={value}>{typeNames[value as StudioFieldType]}</option>)}</select></label>
      <small className="studio-editor-note">更改类型会重置默认值与当前值，并解除已有设置关联。</small>
      {field.settingPath && <div className="studio-editor-proxy"><p>关联设置：{catalog.find((entry) => entry.path === field.settingPath)?.label || field.settingPath}</p><button type="button" onClick={() => { const next = { ...field }; delete next.settingPath; emit({ ...config, fields: config.fields.map((entry) => entry.id === field.id ? { ...next, defaultValue: currentValue } : entry), values: { ...config.values, [field.id]: currentValue } }); }}>解除已有设置关联</button></div>}
      <DraftInput label="控件分组名称" value={field.group} maxLength={80} onCommit={(group) => changeField({ group })}/>
      <div className="studio-editor-grid"><DraftInput label="页面卡片插入位置" type="number" value={field.position} min={0} max={100} step={1} onCommit={(value) => changeField({ position: Number(value) })}/><DraftInput label="组内控件顺序" type="number" value={field.order} min={0} max={1000} step={1} onCommit={(value) => changeField({ order: Number(value) })}/></div>
      <fieldset className="studio-editor-source-schema" disabled={!!field.settingPath}>
      {field.type === 'number' && <div className="studio-editor-grid">{(['min', 'max', 'step'] as const).map((key) => <DraftInput key={key} label={key === 'min' ? '数字最小值' : key === 'max' ? '数字最大值' : '数字步长'} type="number" value={field[key] ?? ''} step={key === 'step' ? .1 : undefined} onCommit={(value) => changeField({ [key]: value.trim() ? Number(value) : undefined })}/>)}</div>}
        {field.type === 'select' && <div className="studio-editor-options"><strong>下拉选项</strong>{field.options?.map((entry, index) => <div key={index} className="studio-editor-option"><DraftInput label={`选项 ${index + 1} 名称`} value={entry.label} maxLength={80} onCommit={(label) => option(index, { label })}/><label className="studio-editor-field"><span>取值类型</span><select aria-label={`选项 ${index + 1} 取值类型`} value={typeof entry.value} onChange={(event) => option(index, { value: event.target.value === 'number' ? 0 : event.target.value === 'boolean' ? false : '' })}><option value="string">文字</option><option value="number">数字</option><option value="boolean">开关</option></select></label>{typeof entry.value === 'boolean' ? <label className="studio-editor-field"><span>取值</span><select aria-label={`选项 ${index + 1} 取值`} value={String(entry.value)} onChange={(event) => option(index, { value: event.target.value === 'true' })}><option value="false">关闭</option><option value="true">开启</option></select></label> : <DraftInput label={`选项 ${index + 1} 取值`} type={typeof entry.value === 'number' ? 'number' : 'text'} value={entry.value} onCommit={(value) => option(index, { value: typeof entry.value === 'number' ? Number(value) : value })}/>}<button type="button" aria-label={`删除选项 ${index + 1}`} disabled={field.options!.length <= 1} onClick={() => options(field.options!.filter((_, at) => at !== index))}><Trash2 size={12}/></button></div>)}<button type="button" disabled={(field.options?.length || 0) >= 128} onClick={() => { let at = (field.options?.length || 0) + 1; while (field.options?.some((entry) => entry.value === 'option_' + at)) at++; options([...(field.options || []), { label: '选项 ' + at, value: 'option_' + at }]); }}><Plus size={12}/>添加选项</button></div>}
      </fieldset>
      {field.settingPath && ['number','select'].includes(field.type) && <small className="studio-editor-note">选项与范围跟随关联设置。解除关联后可自定义。</small>}
      <StudioFieldControl key={field.id + ':default:' + field.type} field={field} label="控件默认值" value={field.defaultValue} onChange={(defaultValue) => changeField({ defaultValue })}/>
      <div className="studio-editor-actions"><button type="button" disabled={!!sourceError} onClick={() => { const values = { ...config.values }; if (field.settingPath) values[field.id] = field.defaultValue; else delete values[field.id]; emit({ ...config, values }); }}>当前值恢复默认</button><button type="button" onClick={remove}><Trash2 size={12}/>删除控件</button></div>
    </details>}
    {error && <p className="studio-field-error" role="alert">{error}</p>}
  </section>;
}
