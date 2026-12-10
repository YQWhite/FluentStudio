import { Children, Fragment, cloneElement, isValidElement, type ReactNode } from 'react';
import { getStudioValue, studioDefaults, type StudioConfig, type StudioField, type StudioSection } from '../../shared/studio-fields.mjs';
import { patchSettings } from '../state/store';
import type { Settings } from '../types';
import { Card } from './controls';
import StudioFieldControl from './StudioFieldControl';
import '../styles/studio-fields.css';

// 按原有卡片的位置插入自定义控件，先展开 Fragment，并保留可区分嵌套层级的 React 键。
function flatten(children: ReactNode, path = 'original'): ReactNode[] {
  return Children.toArray(children).flatMap((child, index) => {
    const key = path + ':' + index;
    return isValidElement(child) && child.type === Fragment ? flatten((child.props as { children?: ReactNode }).children, key) : [isValidElement(child) ? cloneElement(child, { key }) : child];
  });
}
function PageField({ field, settings, disabled }: { field: StudioField; settings: Settings; disabled: boolean }) {
  let value = field.defaultValue, unavailable = false;
  try { value = getStudioValue(settings, field.id); } catch { unavailable = true; }
  return <div className={`studio-page-field studio-page-field-${field.type}`}><StudioFieldControl field={field} value={value} disabled={disabled || unavailable} onChange={async (next) => { await patchSettings({ studio: { values: { [field.id]: next } } }); }}/>{unavailable && <p className="studio-field-error" role="status">关联设置暂不可用，请在画布的设置控件中重新关联。</p>}</div>;
}
export default function StudioPageSlots({ section, settings, children, preview = false }: { section: StudioSection; settings: Settings; children: ReactNode; preview?: boolean }) {
  const disabled = preview;
  const studio = ((settings as Settings & { studio?: StudioConfig }).studio || studioDefaults) as StudioConfig;
  const fields = studio.fields.filter((field) => field.section === section);
  if (!fields.length) return <>{children}</>;
  const originals = flatten(children), groups = new Map<string, { label: string; position: number; order: number; fields: StudioField[] }>();
  fields.forEach((field) => {
    const position = Math.min(field.position, originals.length), label = field.group || '自定义设置', key = position + ':' + label;
    const group = groups.get(key);
    if (group) { group.fields.push(field); group.order = Math.min(group.order, field.order); }
    else groups.set(key, { label, position, order: field.order, fields: [field] });
  });
  const ordered = [...groups.entries()].sort(([, a], [, b]) => a.position - b.position || a.order - b.order);
  const result: ReactNode[] = [];
  for (let position = 0; position <= originals.length; position++) {
    for (const [key, group] of ordered.filter(([, entry]) => entry.position === position)) {
      result.push(<Card key={'studio:' + section + ':' + key} title={group.label} className="studio-custom-card"><div className="form-grid">{group.fields.sort((a, b) => a.order - b.order).map((field) => <PageField key={field.id} field={field} settings={settings} disabled={disabled}/>)}</div></Card>);
    }
    if (position < originals.length) result.push(originals[position]);
  }
  return <>{result}</>;
}
