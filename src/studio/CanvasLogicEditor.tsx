import { Input } from '@/components/ui/input';
import { useEffect, useState } from 'react';
import { ArrowDown, GitBranch, Plus, RotateCcw, ToggleRight, Trash2 } from 'lucide-react';
import { canvasLogicOperators, canvasLogicStateFields, getCanvasDefaultLogic, getCanvasDefaultLogicDescription, validateCanvasExpression, validateCanvasLogic, validateCanvasNodeLogic, type CanvasLogicExpression, type CanvasNodeLogic } from '../../shared/canvas-logic.mjs';
import { getCanvasCatalog } from '../../shared/canvas-layout.mjs';
import { createStudioField, studioDefaults, validateStudio } from '../../shared/studio-fields.mjs';
import type { Settings } from '../types';
import '../styles/canvas-logic-editor.css';

type Expr = CanvasLogicExpression;
type Scalar = string | number | boolean | null;
const operatorNames: Record<string, string> = { exists: '存在 / 有数据', missing: '不存在 / 无数据', eq: '等于', ne: '不等于', gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于', contains: '包含文字' };
const actionNames = { show: '显示此图层', hide: '隐藏此图层', default: '按原有规则显示' };
const kindNames = { all: '同时满足（并且）', any: '满足任意一个（或者）', not: '反向判断（不满足）', gsi: '游戏 GSI 数据', state: '比赛状态', switch: '主界面开关', layer: '其他图层的显隐', condition: '已保存的条件' };
function seed(kind: Expr['kind'], settings: Settings): Expr {
  const leaf: Expr = { kind: 'gsi', path: 'map.name', op: 'exists' };
  if (kind === 'all' || kind === 'any') return { kind, items: [leaf] };
  if (kind === 'not') return { kind, item: leaf };
  if (kind === 'state') return { kind, path: canvasLogicStateFields[0]?.path || 'always', op: 'eq', value: true };
  if (kind === 'switch') return { kind, fieldId: settings.studio?.fields.find(field => field.type === 'toggle')?.id || 'field_missing' };
  if (kind === 'layer') return { kind, nodeId: 'scoreboard', op: 'visible' };
  if (kind === 'condition') return { kind, conditionId: settings.logic?.conditions[0]?.id || 'condition_missing' };
  return leaf;
}
export function describeLogicExpression(value: Expr, settings: Settings): string {
  if (value.kind === 'all' || value.kind === 'any') return value.items.map(item => '(' + describeLogicExpression(item, settings) + ')').join(value.kind === 'all' ? ' 并且 ' : ' 或者 ');
  if (value.kind === 'not') return '不满足：' + describeLogicExpression(value.item, settings);
  if (value.kind === 'switch') return '开关“' + (settings.studio?.fields.find(field => field.id === value.fieldId)?.label || '已删除的开关') + '”开启';
  if (value.kind === 'layer') return (getCanvasCatalog(settings.canvas).find(node => node.id === value.nodeId)?.name || value.nodeId) + (value.op === 'visible' ? '显示' : '隐藏');
  if (value.kind === 'condition') return '条件“' + (settings.logic?.conditions.find(condition => condition.id === value.conditionId)?.name || '已删除的条件') + '”满足';
  if(value.kind !== 'gsi' && value.kind !== 'state') return '条件';
  const name = value.kind === 'state' ? canvasLogicStateFields.find(field => field.path === value.path)?.label || value.path : value.path;
  return name + ' ' + operatorNames[value.op] + (['exists', 'missing'].includes(value.op) ? '' : ' ' + JSON.stringify(value.value));
}
function TextInput({ label, value, onCommit, maxLength = 500 }: { label: string; value: string; onCommit: (next: string) => void; maxLength?: number }) {
  const [draft, setDraft] = useState(value); useEffect(() => setDraft(value), [value]);
  return <label className="logic-field"><span>{label}</span><Input aria-label={label} value={draft} maxLength={maxLength} onChange={event => setDraft(event.target.value)} onBlur={() => { if (draft !== value) onCommit(draft); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/></label>;
}
function CompareValue({ value, onChange }: { value: Scalar; onChange: (next: Scalar) => void }) {
  const type = value === null ? 'null' : typeof value;
  return <div className="logic-compare-value"><label className="logic-field"><span>比较值类型</span><select aria-label="比较值类型" value={type} onChange={event => onChange(event.target.value === 'number' ? 0 : event.target.value === 'boolean' ? false : event.target.value === 'null' ? null : '')}><option value="string">文字</option><option value="number">数字</option><option value="boolean">开关值</option><option value="null">空值 null</option></select></label>{type === 'boolean' ? <label className="logic-field"><span>比较值</span><select aria-label="条件比较值" value={String(value)} onChange={event => onChange(event.target.value === 'true')}><option value="true">是 / true</option><option value="false">否 / false</option></select></label> : type === 'null' ? <output className="logic-null">null</output> : <TextInput label="条件比较值" value={String(value)} maxLength={1000} onCommit={next => onChange(type === 'number' ? next.trim() ? Number(next) : NaN : next)}/>}</div>;
}
interface ExpressionProps {
  value: Expr; settings: Settings; onChange: (next: Expr) => void; disabled?: boolean; nodeId?: string; excludeConditionId?: string; depth?: number; onCreateSwitch?: () => void;
}
export function LogicExpressionEditor({ value, settings, onChange, disabled = false, nodeId, excludeConditionId, depth = 0, onCreateSwitch }: ExpressionProps) {
  const switches = settings.studio?.fields.filter(field => field.type === 'toggle') || [], conditions = settings.logic?.conditions.filter(condition => condition.id !== excludeConditionId) || [];
  const catalog = getCanvasCatalog(settings.canvas).filter(node => node.id !== nodeId);
  // 切到组合或取反时保留原表达式，切到引用条件时从可选的图层和条件中初始化。
  const chooseKind = (kind: Expr['kind']) => {
    if (kind === 'all' || kind === 'any') onChange(value.kind === 'all' || value.kind === 'any' ? { ...value, kind } : { kind, items: [value] });
    else if (kind === 'not') onChange({ kind, item: value });
    else { const next = seed(kind, settings); if (next.kind === 'layer' && next.nodeId === nodeId && catalog[0]) next.nodeId = catalog[0].id; if (next.kind === 'condition' && conditions[0]) next.conditionId = conditions[0].id; onChange(next); }
  };
  const nested = (item: Expr, update: (next: Expr) => void) => <LogicExpressionEditor value={item} settings={settings} onChange={update} disabled={disabled} nodeId={nodeId} excludeConditionId={excludeConditionId} depth={depth + 1} onCreateSwitch={onCreateSwitch}/>;
  return <fieldset className={`logic-expression logic-expression-${value.kind}`} disabled={disabled} aria-label={depth ? '子条件' : '条件表达式'}>
    <label className="logic-field"><span>{depth ? '这个条件' : '当以下条件满足时'}</span><select aria-label={depth ? '子条件类型' : '条件类型'} value={value.kind} onChange={event => chooseKind(event.target.value as Expr['kind'])}>{Object.entries(kindNames).map(([kind, label]) => <option key={kind} value={kind} disabled={(depth >= 6 && ['all', 'any', 'not'].includes(kind)) || kind === 'switch' && !switches.length || kind === 'condition' && !conditions.length}>{label}</option>)}</select></label>
    {value.kind === 'all' || value.kind === 'any' ? <div className="logic-combination"><p>{value.kind === 'all' ? '每张条件卡都满足，才算成立。' : '任意一张条件卡满足，就算成立。'}</p>{value.items.map((item, index) => <section className="logic-condition-card" key={index}><header><b>{value.kind === 'all' ? '并且' : '或者'} · {index + 1}</b><button type="button" aria-label={`删除条件 ${index + 1}`} disabled={value.items.length <= 1} onClick={() => onChange({ ...value, items: value.items.filter((_, at) => at !== index) })}><Trash2 size={11}/></button></header>{nested(item, next => onChange({ ...value, items: value.items.map((entry, at) => at === index ? next : entry) }))}</section>)}<button type="button" className="logic-add-condition" disabled={value.items.length >= 32} onClick={() => onChange({ ...value, items: [...value.items, seed('gsi', settings)] })}><Plus size={12}/>再加一个条件</button></div> : value.kind === 'not' ? <div className="logic-not"><p>下面条件不成立时，才算满足。</p>{nested(value.item, item => onChange({ ...value, item }))}</div> : value.kind === 'gsi' || value.kind === 'state' ? <>
      {value.kind === 'gsi' ? <><TextInput label="GSI 字段路径" value={value.path} onCommit={path => onChange({ ...value, path })}/><label className="logic-field"><span>常用游戏数据</span><select aria-label="常用条件 GSI 字段" value="" onChange={event => { if (event.target.value) onChange({ ...value, path: event.target.value }); }}><option value="">选择字段…</option><option value="map.name">地图名称</option><option value="phase_countdowns.phase">比赛阶段</option><option value="player.state.health">当前选手生命值</option><option value="player.steamid">当前观察的选手</option><option value="round.win_team">回合获胜阵营</option><option value="bomb.state">炸弹状态</option></select></label></> : <label className="logic-field"><span>比赛状态</span><select aria-label="比赛状态字段" value={value.path} onChange={event => onChange({ ...value, path: event.target.value })}>{!canvasLogicStateFields.some(field => field.path === value.path) && <option value={value.path}>{value.path}</option>}{canvasLogicStateFields.map(field => <option key={field.path} value={field.path}>{field.label}</option>)}</select></label>}
      <label className="logic-field"><span>判断方式</span><select aria-label="条件判断方式" value={value.op} onChange={event => { const op = event.target.value as typeof value.op, next = { ...value, op }; if (['exists', 'missing'].includes(op)) delete next.value; else if (['gt','gte','lt','lte'].includes(op)) next.value = typeof next.value === 'number' ? next.value : 0; else if (op === 'contains') next.value = typeof next.value === 'string' ? next.value : ''; else if (next.value === undefined) next.value = ''; onChange(next); }}>{canvasLogicOperators.map(op => <option key={op} value={op}>{operatorNames[op] || op}</option>)}</select></label>
      {!['exists', 'missing'].includes(value.op) && <CompareValue value={value.value ?? null} onChange={next => onChange({ ...value, value: next })}/>}
    </> : value.kind === 'switch' ? <label className="logic-field"><span>当这个主界面开关开启</span><select aria-label="条件关联开关" value={value.fieldId} onChange={event => onChange({ ...value, fieldId: event.target.value })}>{!switches.some(field => field.id === value.fieldId) && <option value={value.fieldId}>原开关已删除</option>}{switches.map(field => <option value={field.id} key={field.id}>{field.label}</option>)}</select></label> : value.kind === 'layer' ? <><label className="logic-field"><span>观察这个图层</span><select aria-label="条件关联图层" value={value.nodeId} onChange={event => onChange({ ...value, nodeId: event.target.value })}>{!catalog.some(node => node.id === value.nodeId) && <option value={value.nodeId}>原图层不可用</option>}{catalog.map(node => <option value={node.id} key={node.id}>{node.name}</option>)}</select></label><label className="logic-field"><span>当它</span><select aria-label="关联图层状态" value={value.op} onChange={event => onChange({ ...value, op: event.target.value as 'visible' | 'hidden' })}><option value="visible">显示</option><option value="hidden">隐藏</option></select></label></> : value.kind === 'condition' ? <label className="logic-field"><span>使用已保存的条件</span><select aria-label="引用条件" value={value.conditionId} onChange={event => onChange({ ...value, conditionId: event.target.value })}>{!conditions.some(condition => condition.id === value.conditionId) && <option value={value.conditionId}>原条件已删除</option>}{conditions.map(condition => <option key={condition.id} value={condition.id}>{condition.name}</option>)}</select></label> : null}
    {onCreateSwitch && !switches.length && depth === 0 && <button type="button" onClick={onCreateSwitch}><ToggleRight size={12}/>创建一个主界面开关</button>}
  </fieldset>;
}
export interface CanvasLogicEditorProps {
  nodeId?: string; nodeName?: string; value?: CanvasNodeLogic; settings: Settings;
  onChange?: (next: CanvasNodeLogic | undefined) => void; onSettingsChange?: (patch: Partial<Settings>) => void; onMessage?: (text: string) => void;
}
export default function CanvasLogicEditor({ nodeId, nodeName, value, settings, onChange, onSettingsChange, onMessage }: CanvasLogicEditorProps) {
  const [error, setError] = useState(''), [selectedCondition, setSelectedCondition] = useState('');
  const library = settings.logic || { version: 1 as const, conditions: [] }, chosen = library.conditions.find(condition => condition.id === selectedCondition) || library.conditions[0];
  useEffect(() => { setError(''); }, [nodeId]);
  const original = nodeId ? getCanvasDefaultLogic(nodeId) : undefined;
  function fail(issue: unknown) { const text = issue instanceof Error ? issue.message : '规则无效，请检查条件。'; setError(text); onMessage?.(text); }
  function change(next: CanvasNodeLogic) { try { const clean = validateCanvasNodeLogic(next, { nodeId }); onChange?.(clean); setError(''); } catch (issue) { fail(issue); } }
  function changeLibrary(conditions: typeof library.conditions) { try { onSettingsChange?.({ logic: validateCanvasLogic({ version: 1, conditions }) }); setError(''); } catch (issue) { fail(issue); } }
  // 先写入主界面控件，再让图层规则引用新 ID，避免引用校验时找不到开关。
  function createSwitch() { try { const studio = settings.studio || studioDefaults, field = createStudioField('toggle', { label: nodeName ? `显示${nodeName}`.slice(0, 80) : '画面显示开关', group: '画面开关', defaultValue: true }); onSettingsChange?.({ studio: validateStudio({ ...studio, fields: [...studio.fields, field] }) }); if (value) change({ ...value, when: { kind: 'switch', fieldId: field.id } }); setError(''); } catch (issue) { fail(issue); } }
  return <section className="canvas-logic-editor" aria-label={nodeId ? '图层显示规则' : '联动条件库'}>
    <header><GitBranch size={14}/><strong>{nodeId ? '什么时候显示？' : '可重复使用的条件'}</strong></header>
    {nodeId && <>
      <p>为“{nodeName || nodeId}”选择显示时机。规则只改变显隐，不改变位置和内容。</p>
      {!value ? <div className="logic-default-rule"><b>当前：使用原有显示规则</b><p>{getCanvasDefaultLogicDescription(nodeId) || (original ? describeLogicExpression(original.when, settings) : '跟随原有场景和图层开关显示。')}</p><button type="button" disabled={!onChange} onClick={() => change(original || { when: seed('gsi', settings), then: 'show', else: 'default' })}><Plus size={12}/>自定义显示规则</button></div> : <>
        <LogicExpressionEditor value={value.when} settings={settings} nodeId={nodeId} onChange={when => change({ ...value, when })} onCreateSwitch={onSettingsChange ? createSwitch : undefined}/>
        <div className="logic-if-actions"><label className="logic-field"><span><ArrowDown size={12}/>如果满足</span><select aria-label="条件满足时" value={value.then} onChange={event => change({ ...value, then: event.target.value as CanvasNodeLogic['then'] })}>{Object.entries(actionNames).map(([action, label]) => <option key={action} value={action}>{label}</option>)}</select></label><label className="logic-field"><span>否则</span><select aria-label="条件不满足时" value={value.else} onChange={event => change({ ...value, else: event.target.value as CanvasNodeLogic['else'] })}>{Object.entries(actionNames).map(([action, label]) => <option key={action} value={action}>{label}</option>)}</select></label></div>
        <div className="logic-sentence" aria-label="规则说明">如果 {describeLogicExpression(value.when, settings)}，则{actionNames[value.then]}；否则{actionNames[value.else]}。</div>
        <button type="button" className="logic-reset" onClick={() => { onChange?.(undefined); setError(''); }}><RotateCcw size={12}/>恢复默认显示规则</button>
      </>}
    </>}
    <details className="logic-library" open={!nodeId}>
      <summary>命名条件库 <small>保存后可用于多个图层和媒体</small></summary>
      <p>例如把“暂停中并且有摄像头”保存为一个条件，下次直接选择它。</p>
      <button type="button" disabled={!onSettingsChange || library.conditions.length >= 64} onClick={() => { const id = 'condition_' + crypto.randomUUID(); changeLibrary([...library.conditions, { id, name: '新条件', when: seed('gsi', settings) }]); setSelectedCondition(id); }}><Plus size={12}/>新建命名条件</button>
      {chosen ? <div className="logic-library-entry"><label className="logic-field"><span>编辑条件</span><select aria-label="编辑命名条件" value={chosen.id} onChange={event => setSelectedCondition(event.target.value)}>{library.conditions.map(condition => <option value={condition.id} key={condition.id}>{condition.name}</option>)}</select></label><TextInput label="条件名称" value={chosen.name} maxLength={60} onCommit={name => changeLibrary(library.conditions.map(condition => condition.id === chosen.id ? { ...condition, name } : condition))}/><LogicExpressionEditor value={chosen.when} settings={settings} excludeConditionId={chosen.id} disabled={!onSettingsChange} onChange={when => { try { validateCanvasExpression(when); changeLibrary(library.conditions.map(condition => condition.id === chosen.id ? { ...condition, when } : condition)); } catch (issue) { fail(issue); } }} onCreateSwitch={onSettingsChange ? createSwitch : undefined}/><div className="logic-library-actions">{nodeId && value && <button type="button" onClick={() => change({ ...value, when: { kind: 'condition', conditionId: chosen.id } })}>用于当前图层</button>}<button type="button" disabled={!onSettingsChange} onClick={() => { if (window.confirm(`删除条件“${chosen.name}”？引用它的规则将视为不满足。`)) changeLibrary(library.conditions.filter(condition => condition.id !== chosen.id)); }}><Trash2 size={12}/>删除条件</button></div></div> : <p className="logic-empty">还没有命名条件。先新建条件，再组合游戏数据、开关与图层状态。</p>}
      {onSettingsChange && <button type="button" className="logic-create-switch" onClick={createSwitch}><ToggleRight size={13}/>新建主界面开关</button>}
    </details>
    {error && <p className="logic-error" role="alert">{error}</p>}
  </section>;
}
