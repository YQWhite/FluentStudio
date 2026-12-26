import { Input } from '@/components/ui/input';
import { useEffect, useState } from 'react';
import { canvasShapeMetadata, isCanvasShapeType, validateCanvasElement, type CanvasShape, type CustomCanvasElement } from '../../shared/canvas-elements.mjs';

interface Props {
  element: CustomCanvasElement;
  onChange: (element: CustomCanvasElement) => void;
  disabled?: boolean;
}

function NumberField({ label, value, min, max, step = 1, onCommit }: {
  label: string; value: number; min: number; max: number; step?: number;
  onCommit: (value: number) => boolean;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  function commit() {
    if (draft === String(value)) return;
    if (!onCommit(draft.trim() ? Number(draft) : NaN)) setDraft(String(value));
  }
  return <label style={{ display: 'grid', gap: 5 }}><span>{label}</span><Input aria-label={label} type="number" min={min} max={max} step={step} value={draft} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/></label>;
}

function ColorField({ label, value, onCommit }: { label: string; value: string; onCommit: (value: string) => boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const short = /^#[a-f0-9]{3,4}$/i.test(value);
  const picker = short ? '#' + value.slice(1, 4).split('').map(part => part + part).join('') : /^#[a-f0-9]{6,8}$/i.test(value) ? value.slice(0, 7) : '#c9ff30';
  function commit() { if (draft !== value && !onCommit(draft)) setDraft(value); }
  return <div style={{ display: 'grid', gap: 5 }}><label>{label}<Input aria-label={label} value={draft} maxLength={11} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} style={{ display: 'block', width: '100%', marginTop: 5 }}/></label><div style={{ display: 'flex', gap: 6 }}><input type="color" aria-label={`选择${label}`} value={picker} onChange={event => { onCommit(event.target.value); }} style={{ width: 40, height: 26, padding: 0 }}/><button type="button" aria-pressed={value === 'transparent'} onClick={() => onCommit('transparent')}>透明</button></div></div>;
}

// Kept separate from the HUD renderer so opening properties never imports HUD
// code into the resident management graph. Width/height/name use the editor's
// existing common fields; this panel owns only safe shape settings and opacity.
export function CanvasShapeProperties({ element, onChange, disabled = false }: Props) {
  const [error, setError] = useState('');
  useEffect(() => setError(''), [element.id]);
  if (!isCanvasShapeType(element.type) || !element.shape) return null;
  const shape = element.shape;
  function change(patch: Partial<CanvasShape>) {
    try { onChange(validateCanvasElement({ ...element, shape: { ...element.shape, ...patch } })); setError(''); return true; }
    catch (issue) { setError(issue instanceof Error ? issue.message : '请检查图形参数'); return false; }
  }
  const numeric = (key: keyof CanvasShape, label: string, min: number, max: number, step = 1) => <NumberField key={key} label={label} value={shape[key] as number} min={min} max={max} step={step} onCommit={value => change({ [key]: value })}/>;
  return <fieldset className="canvas-shape-properties" disabled={disabled} aria-label={`${canvasShapeMetadata[element.type].label}属性`} style={{ margin: '12px 0 0', padding: 0, border: 0, minWidth: 0 }}>
    <legend style={{ fontWeight: 700, marginBottom: 10 }}>{canvasShapeMetadata[element.type].label}属性</legend>
    <div style={{ display: 'grid', gap: 12 }}>
      <NumberField label="图形不透明度 %" value={Math.round((element.opacity ?? 1) * 10000) / 100} min={0} max={100} step={1} onCommit={value => {
        try { onChange(validateCanvasElement({ ...element, opacity: value / 100 })); setError(''); return true; }
        catch (issue) { setError(issue instanceof Error ? issue.message : '透明度无效'); return false; }
      }}/>
      <ColorField label="描边颜色" value={shape.stroke} onCommit={stroke => change({ stroke })}/>
      {numeric('strokeWidth', '描边宽度 px', 0, 100, 0.5)}
      <label>线型<select aria-label="图形线型" value={shape.lineStyle} onChange={event => change({ lineStyle: event.target.value as CanvasShape['lineStyle'] })} style={{ display: 'block', width: '100%', marginTop: 5 }}><option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option></select></label>
      <label>端点<select aria-label="图形端点" value={shape.lineCap} onChange={event => change({ lineCap: event.target.value as CanvasShape['lineCap'] })} style={{ display: 'block', width: '100%', marginTop: 5 }}><option value="butt">平头</option><option value="round">圆头</option><option value="square">方头</option></select></label>
      {shape.fill !== undefined && <ColorField label="填充颜色" value={shape.fill} onCommit={fill => change({ fill })}/>}
      {element.type === 'line' && <label>方向<select aria-label="线条方向" value={shape.direction} onChange={event => change({ direction: event.target.value as CanvasShape['direction'] })} style={{ display: 'block', width: '100%', marginTop: 5 }}><option value="horizontal">水平</option><option value="vertical">垂直</option><option value="diagonal-down">左上到右下</option><option value="diagonal-up">左下到右上</option></select></label>}
      {element.type === 'rectangle' && numeric('cornerRadius', '矩形圆角 px', 0, 1080)}
      {element.type === 'polygon' && <>{shape.points ? <><small>逐点多边形 · {shape.points.length} 个顶点</small><button type="button" onClick={() => { const next = { ...shape }; delete next.points; try { onChange(validateCanvasElement({ ...element, shape: next })); setError(''); } catch (issue) { setError(issue instanceof Error ? issue.message : '图形无效'); } }}>改为规则多边形</button></> : numeric('sides', '多边形边数', 3, 32)}{numeric('rotation', '多边形旋转 °', -360, 360)}</>}
      {element.type === 'curve' && <><small style={{ lineHeight: 1.7 }}>坐标以图形自身宽高的百分比计算，调整尺寸后曲线同比缩放。</small>{([
        ['startX', 'startY', '起点'], ['control1X', 'control1Y', '控制点 1'], ['control2X', 'control2Y', '控制点 2'], ['endX', 'endY', '终点'],
      ] as const).map(([x, y, label]) => <div key={x} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>{numeric(x, `${label} X %`, 0, 100, 0.5)}{numeric(y, `${label} Y %`, 0, 100, 0.5)}</div>)}</>}
    </div>
    {error && <p role="alert" style={{ color: '#e8af9f', lineHeight: 1.7 }}>{error}</p>}
  </fieldset>;
}
export default CanvasShapeProperties;
