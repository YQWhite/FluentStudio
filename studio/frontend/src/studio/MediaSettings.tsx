import { Input } from '@/components/ui/input';
import { SliderControl } from '../design/SliderControl';
import { useEffect, useState } from 'react';
import { Music2, Plus, Trash2, Volume2 } from 'lucide-react';
import { createMediaRule, mediaDefaults, validateMediaSettings } from '../../shared/media-control.mjs';
import type { Settings } from '../types';
import { Toggle } from './controls';
import AudioAssetField from './AudioAssetField';
import { LogicExpressionEditor, describeLogicExpression } from './CanvasLogicEditor';
import type { CanvasLogicExpression } from '../../shared/canvas-logic.mjs';
import '../styles/media-settings.css';

type Media = ReturnType<typeof validateMediaSettings>;
type Rule = ReturnType<typeof createMediaRule>;
function NumberInput({ label, value, min, max, step = 1, onSave }: { label: string; value: number; min: number; max: number; step?: number; onSave: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value)); useEffect(() => setDraft(String(value)), [value]);
  function commit() { if (draft === String(value)) return; if (!draft.trim() || !Number.isFinite(Number(draft))) { setDraft(String(value)); return; } onSave(Number(draft)); }
  return <label className="media-control"><span>{label}</span><Input aria-label={label} type="number" min={min} max={max} step={step} value={draft} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/></label>;
}
function Volume({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return <label className="media-control media-range-control"><span>{label}</span><div><Volume2 size={14}/><SliderControl label={label} formatValue={value => `${value}%`} type="range" min={0} max={100} step={1} aria-label={label} value={Math.round(value * 100)} onChange={event => onChange(Number(event.target.value) / 100)}/></div></label>;
}
function Option({ label, checked, onChange, children }: { label: string; checked: boolean; onChange: (value: boolean) => void; children?: React.ReactNode }) {
  return <div className="media-option-row"><div>{label}{children && <small>{children}</small>}</div><Toggle label={label} checked={checked} onChange={onChange}/></div>;
}
export default function MediaSettings({ settings, onChange }: { settings: Settings; onChange: (patch: Partial<Settings>) => void | Promise<unknown> }) {
  const media = (settings.media || mediaDefaults) as Media, [error, setError] = useState('');
  async function commit(next: Media) {
    await onChange({ media: validateMediaSettings(next) });
    setError('');
  }
  function report(issue: unknown) { setError(issue instanceof Error ? issue.message : '音频设置无效，请重试。'); }
  async function saveOutput(patch: Partial<Settings['broadcast']>) {
    try {
      await onChange({ broadcast: { ...settings.broadcast, ...patch } });
      setError('');
    } catch (issue) { report(issue); }
  }
  function save(next: Media) { void commit(next).catch(report); }
  function updateRule(id: string, patch: Partial<Rule>) {
    return commit({ ...media, rules: media.rules.map(entry => entry.id === id ? { ...entry, ...patch } : entry) });
  }
  const pause = media.pause;
  const pauseDisabled = !media.enabled || !pause.enabled;
  const commitPauseAsset = (patch: Partial<Media['pause']>) => commit({ ...media, pause: { ...pause, ...patch } });
  const savePause = (patch: Partial<Media['pause']>) => save({ ...media, pause: { ...pause, ...patch } });
  return <section className="media-settings" aria-label="背景音乐与音效设置">
    <header><h3><Music2 size={15}/>背景音乐与音效</h3><Toggle label="启用背景音乐与音效" checked={media.enabled} onChange={enabled => save({ ...media, enabled })}/></header>
    <p>在暂停、回合结束等时机自动播放；先上传音频并开启需要的场景。试听默认静音，由你点击播放。</p>
    <fieldset disabled={!media.enabled}>
      <div className="media-master-controls"><Volume label="音频总音量" value={media.volume} onChange={volume => save({ ...media, volume })}/><NumberInput label="淡入时长（秒）" value={media.fadeInMs / 1000} min={0} max={15} step={.1} onSave={value => save({ ...media, fadeInMs: Math.round(value * 1000) })}/><NumberInput label="淡出时长（秒）" value={media.fadeOutMs / 1000} min={0} max={15} step={.1} onSave={value => save({ ...media, fadeOutMs: Math.round(value * 1000) })}/></div>
      <section className="media-section"><header><div><h4>暂停背景音乐</h4><p>暂停开始时播放，恢复比赛后淡出。</p></div><Toggle label="启用暂停背景音乐" checked={media.pause.enabled} onChange={enabled => save({ ...media, pause: { ...media.pause, enabled } })}/></header>
        <fieldset disabled={!media.pause.enabled}>
          <div className="media-audio-grid"><NumberInput label="暂停音乐淡入时长（秒）" value={(pause.fadeInMs ?? media.fadeInMs) / 1000} min={0} max={60} step={.1} onSave={value => savePause({ fadeInMs: Math.round(value * 1000) })}/><NumberInput label="暂停音乐淡出时长（秒）" value={(pause.fadeOutMs ?? media.fadeOutMs) / 1000} min={0} max={60} step={.1} onSave={value => savePause({ fadeOutMs: Math.round(value * 1000) })}/></div>
          <p className="media-settings-note">仅控制暂停音乐；设为 0 秒可立即开始或停止。此设置随配置同步。</p>
          <Option label="主 UI 浏览器源输出" checked={settings.broadcast.pauseBrowserAudio !== false} onChange={pauseBrowserAudio => void saveOutput({ pauseBrowserAudio })}>使用 OBS 时，在主 UI 浏览器源属性中勾选「通过 OBS 控制音频」。</Option>
          <Option label="客户端系统声音输出" checked={settings.broadcast.pauseSystemAudio !== false} onChange={pauseSystemAudio => void saveOutput({ pauseSystemAudio })}>通过运行导播台的电脑播放暂停音乐。</Option>
          <Option label="技术暂停与战术暂停使用不同音乐" checked={pause.splitKinds} onChange={splitKinds => savePause({ splitKinds })}>未单独选曲或暂停类型未确认时，使用共用暂停音乐。</Option>
          {pause.splitKinds && <div className="media-audio-grid">
            <AudioAssetField disabled={pauseDisabled} label="技术暂停音乐" value={pause.technical} onSave={technical => commitPauseAsset({ technical })}/>
            <AudioAssetField disabled={pauseDisabled} label="战术暂停音乐" value={pause.tactical} onSave={tactical => commitPauseAsset({ tactical })}/>
          </div>}
          <Option label="CT / T 暂停使用不同音乐" checked={pause.splitSides} onChange={splitSides => savePause({ splitSides })}>为两边的战术暂停选曲。已设置的阵营音乐优先播放。</Option>
          {pause.splitSides && <div className="media-audio-grid">
            <AudioAssetField disabled={pauseDisabled} label="CT 暂停音乐" value={pause.CT} onSave={CT => commitPauseAsset({ CT })}/>
            <AudioAssetField disabled={pauseDisabled} label="T 暂停音乐" value={pause.T} onSave={T => commitPauseAsset({ T })}/>
          </div>}
          {(!pause.splitSides || pause.splitKinds) && <AudioAssetField disabled={pauseDisabled} label="共用暂停音乐" value={pause.asset} onSave={asset => commitPauseAsset({ asset })}/>}
          <SceneCondition label="暂停" settings={settings} value={media.pause.when} defaultValue={{kind:'state',path:'timeout',op:'eq',value:true}} onChange={when=>{const pause={...media.pause};if(when)pause.when=when;else delete pause.when;save({...media,pause});}}/>
          <Option label="下次暂停继续上次进度" checked={media.pause.resume} onChange={resume => save({ ...media, pause: { ...media.pause, resume } })}>关闭后，每次暂停都从头播放。</Option>
        </fieldset>
      </section>
      <section className="media-section"><header><div><h4>回合胜利音效</h4><p>回合结果确定后播放一次，可为比赛结束单独设置音效。</p></div><Toggle label="启用回合胜利音效" checked={media.roundWin.enabled} onChange={enabled => save({ ...media, roundWin: { ...media.roundWin, enabled } })}/></header>
        <fieldset disabled={!media.roundWin.enabled}>
          <Option label="比赛结束使用单独音效" checked={media.roundWin.splitMatchWin} onChange={splitMatchWin => save({ ...media, roundWin: { ...media.roundWin, splitMatchWin } })}>关闭时，普通回合与最终回合共用同一段音效。</Option>
          <div className={media.roundWin.splitMatchWin ? 'media-audio-grid' : undefined}><AudioAssetField disabled={!media.enabled || !media.roundWin.enabled} label="回合胜利音效" value={media.roundWin.asset} onSave={asset => commit({ ...media, roundWin: { ...media.roundWin, asset } })}/>{media.roundWin.splitMatchWin && <AudioAssetField disabled={!media.enabled || !media.roundWin.enabled} label="比赛结束音效" value={media.roundWin.matchWin} onSave={matchWin => commit({ ...media, roundWin: { ...media.roundWin, matchWin } })}/>}</div>
          <SceneCondition label="轮胜" settings={settings} value={media.roundWin.when} defaultValue={{kind:'any',items:[{kind:'state',path:'roundOver',op:'eq',value:true},{kind:'state',path:'matchWin',op:'eq',value:true}]}} onChange={when=>{const roundWin={...media.roundWin};if(when)roundWin.when=when;else delete roundWin.when;save({...media,roundWin});}}/>
        </fieldset>
      </section>
      <details className="media-custom-rules"><summary>自定义播放条件<small>把游戏数据、开关或图层显隐组合起来</small></summary><p className="media-settings-note">例如：当“选手生命值为 0”时播放音效，或在指定图层显示期间循环播放。</p>
        <button type="button" className="media-add-rule" disabled={media.rules.length >= 32} onClick={() => { try { save({ ...media, rules: [...media.rules, createMediaRule()] }); } catch (issue) { setError(issue instanceof Error ? issue.message : '无法新增规则。'); } }}><Plus size={13}/>新增音频规则</button>
        {media.rules.map((entry, index) => <MediaRule key={entry.id} rule={entry} index={index} settings={settings} disabled={!media.enabled} onChange={patch => void updateRule(entry.id, patch).catch(report)} onAudioSave={asset => updateRule(entry.id, { asset })} onDelete={() => { if (window.confirm(`删除音频规则“${entry.name}”？`)) save({ ...media, rules: media.rules.filter(item => item.id !== entry.id) }); }}/>) }
      </details>
    </fieldset>
    <p className="media-settings-note">用于 OBS 时，请在浏览器源属性中开启“通过 OBS 控制音频”，并在混音器中确认音量。画布预览和此处试听不会自动播放正式输出的音乐。</p>
    {error && <p className="media-settings-error" role="alert">{error}</p>}
  </section>;
}
function MediaRule({ rule, index, settings, onChange, onAudioSave, onDelete, disabled = false }: { rule: Rule; index: number; settings: Settings; onChange: (patch: Partial<Rule>) => void; onAudioSave: (asset: string) => Promise<void>; onDelete: () => void; disabled?: boolean }) {
  const [name, setName] = useState(rule.name); useEffect(() => setName(rule.name), [rule.name]);
  return <section className="media-rule-card" aria-label={`音频规则 ${index + 1}`}><header><strong>规则 {index + 1}</strong><button type="button" aria-label={`删除音频规则 ${index + 1}`} onClick={onDelete}><Trash2 size={13}/></button></header>
    <label className="media-control"><span>规则名称</span><Input aria-label={`音频规则 ${index + 1} 名称`} maxLength={60} value={name} onChange={event => setName(event.target.value)} onBlur={() => { if (name !== rule.name) onChange({ name }); }}/></label>
    <AudioAssetField label={`规则 ${index + 1} 音频`} value={rule.asset} disabled={disabled} onSave={onAudioSave}/>
    <LogicExpressionEditor settings={settings} value={rule.when} onChange={when => onChange({ when })}/>
    <div className="media-rule-actions"><label className="media-control"><span>播放时机</span><select aria-label={`音频规则 ${index + 1} 播放时机`} value={rule.trigger} onChange={event => onChange({ trigger: event.target.value as Rule['trigger'] })}><option value="enter">条件从不满足变为满足时</option><option value="while">条件持续满足期间</option></select></label><NumberInput label={`音频规则 ${index + 1} 优先级`} value={rule.priority} min={0} max={100} onSave={priority => onChange({ priority })}/><Volume label={`音频规则 ${index + 1} 音量`} value={rule.volume} onChange={volume => onChange({ volume })}/></div>
    <div className="media-rule-options"><label><input aria-label={`音频规则 ${index + 1} 循环播放`} type="checkbox" checked={rule.loop} onChange={event => onChange({ loop: event.target.checked })}/>循环播放</label><label><input aria-label={`音频规则 ${index + 1} 继续上次进度`} type="checkbox" checked={rule.resume} onChange={event => onChange({ resume: event.target.checked })}/>继续上次进度</label></div>
  </section>;
}

// 清除自定义条件后交回内置时机。自定义条件仍受场景开关和媒体总开关约束。
function SceneCondition({label,value,defaultValue,settings,onChange}:{label:string;value?:CanvasLogicExpression;defaultValue:CanvasLogicExpression;settings:Settings;onChange:(when:CanvasLogicExpression|undefined)=>void}){
  return <details className="media-scene-condition"><summary>播放条件 <small>{value?'已自定义':'使用默认时机'}</small></summary><p>{value?'在这些条件满足时播放。场景开关和音频总开关仍需开启。':describeLogicExpression(defaultValue,settings)}</p>{value?<><LogicExpressionEditor value={value} settings={settings} onChange={onChange}/><button type="button" onClick={()=>onChange(undefined)}>恢复{label}默认播放条件</button></>:<button type="button" onClick={()=>onChange(structuredClone(defaultValue))}>自定义{label}播放条件</button>}</details>;
}
