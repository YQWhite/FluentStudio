import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useEffect, useId, useRef, useState } from 'react';
import { validateStudioValue, type StudioField, type StudioValue } from '../../shared/studio-fields.mjs';
import { AssetField, Toggle } from './controls';

export default function StudioFieldControl({ field, value, label = field.label, onChange, disabled = false }: {
  field: StudioField; value: StudioValue; label?: string;
  onChange: (value: StudioValue) => void | Promise<void>; disabled?: boolean;
}) {
  const [draft, setDraft] = useState(String(value)), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const controlId = useId();
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setDraft(String(value)); }, [value]);
  async function commit(next: StudioValue) {
    if (disabled || busy) return;
    try { validateStudioValue(field, next); setBusy(true); setError(''); await onChange(next); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '无法保存，请重试。'); setDraft(String(value)); }
    finally { setBusy(false); }
  }
  // 空的数字输入交给校验报错，避免 Number 将空字符串当作 0 保存。
  function blur() { editing.current = false; const next = field.type === 'number' ? draft.trim() ? Number(draft) : NaN : draft; if (!Object.is(next, value)) void commit(next); }
  const locked = disabled || busy;
  return <div className={`studio-field-control studio-field-${field.type}`} data-studio-field={field.id}>
    {field.type === 'image' ? <fieldset disabled={locked}><AssetField label={label} value={String(value)} onSave={(next) => { void commit(next); }}/></fieldset> : field.type === 'toggle' ? <div className="studio-field-toggle"><span>{label}</span><Toggle label={label} checked={value === true} disabled={locked} onChange={(next) => { void commit(next); }}/></div> : field.type === 'select' ? <label className="field"><span>{label}</span><select aria-label={label} disabled={locked} value={field.options?.findIndex((option) => Object.is(option.value, value)) ?? -1} onChange={(event) => { const option = field.options?.[Number(event.target.value)]; if (option) void commit(option.value); }}>
      {field.options?.map((option, index) => <option value={index} key={index}>{option.label}</option>)}
    </select></label> : <div className="field"><label htmlFor={controlId}>{label}</label>{field.type === 'textarea' ? <Textarea id={controlId} aria-label={label} rows={3} maxLength={20000} disabled={locked} value={draft} onFocus={() => { editing.current = true; }} onChange={(event) => setDraft(event.target.value)} onBlur={blur}/> : <div className={field.type === 'color' ? 'studio-field-color-row' : undefined}>
      <Input id={controlId} aria-label={label} type={field.type === 'number' ? 'number' : 'text'} disabled={locked} min={field.min} max={field.max} step={field.type === 'number' ? field.step ?? 'any' : undefined} maxLength={field.type === 'color' ? 64 : 1000} value={draft} onFocus={() => { editing.current = true; }} onChange={(event) => setDraft(event.target.value)} onBlur={blur} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
      {field.type === 'color' && <input aria-label={`选择${label}颜色`} type="color" disabled={locked} value={/^#[a-f0-9]{6}$/i.test(draft) ? draft : '#ffffff'} onChange={(event) => { setDraft(event.target.value); void commit(event.target.value); }}/ >}
    </div>}</div>}
    {error && <p className="studio-field-error" role="alert">{error}</p>}
  </div>;
}
