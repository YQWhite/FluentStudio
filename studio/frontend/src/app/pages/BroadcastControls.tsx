import { Input } from '@/components/ui/input';
import { EyeOff, Layers3, Radio } from 'lucide-react';
import { ActionGroup, Button, SettingRow } from '../../design/ui';
import { AssetField, Card, Field, Toggle } from '../../studio/controls';
import type { PanelContext } from '../../studio/types';
import type { ProgramTransitionConfig } from '../../types';
import BattleLayoutSettings from '../../studio/BattleLayoutSettings';
import '../../design/broadcast-controls.css';

function SceneSettings({ context }: { context: PanelContext }) {
  const { settings, save } = context, broadcast = settings.broadcast, transition = broadcast.transition;
  const updateTransition = (patch: Partial<ProgramTransitionConfig>) => save({ broadcast: { transition: patch } });
  return <Card title="播出规则与转场" kicker="Scene">
    <ActionGroup label="场景设置"><Button size="small" onClick={() => context.setTab('canvas')}><Layers3 size={14}/>编辑场景画布</Button></ActionGroup>
    <section className="nx-broadcast-control-group" aria-labelledby="broadcast-rules-heading">
      <div className="nx-broadcast-control-heading"><div><h4 id="broadcast-rules-heading">自动化与显示规则</h4><p>开播后会按比赛状态自动应用。</p></div></div>
      <div className="nx-setting-list">
        <SettingRow title="赛后自动切换结算" description="比赛结束 5 秒后切换至结算场景。"><Toggle label="赛后自动切换结算" checked={broadcast.autoResults} onChange={autoResults => save({ broadcast: { autoResults } })}/></SettingRow>
        <SettingRow title="经济走势使用曲线" description="关闭时使用折线显示经济变化。"><Toggle label="经济走势用曲线" checked={broadcast.economyCurve} onChange={economyCurve => save({ broadcast: { economyCurve } })}/></SettingRow>
        <SettingRow title="赞助商轮播"><Toggle label="显示赞助商横幅" checked={settings.sponsors.enabled} onChange={enabled => save({ sponsors: { enabled } })}/></SettingRow>
        <SettingRow title="自动跟随换边"><Toggle label="自动跟随换边" checked={settings.matchRules.autoSides} onChange={autoSides => save({ matchRules: { autoSides } })}/></SettingRow>
        <SettingRow title="比赛结束显示 GG"><Toggle label="比赛结束显示 GG" checked={broadcast.showGG} onChange={showGG => save({ broadcast: { showGG } })}/></SettingRow>
        <SettingRow title="技术暂停使用默认UI" description="技术暂停或归属不明的暂停显示常规画面。"><Toggle label="技术暂停使用默认UI" checked={broadcast.technicalPauseDefaultUI === true} onChange={technicalPauseDefaultUI => save({ broadcast: { technicalPauseDefaultUI } })}/></SettingRow>
        <SettingRow title="加时提示常驻"><Toggle label="加时提示常驻" checked={broadcast.overtimePersistent} onChange={overtimePersistent => save({ broadcast: { overtimePersistent } })}/></SettingRow>
      </div>
      {!broadcast.overtimePersistent && <label className="field nx-dependent-field"><span>每回合开始前显示（秒）</span><Input aria-label="加时提示显示时长" key={broadcast.overtimeIntroSeconds} type="number" min={1} max={60} step={1} defaultValue={broadcast.overtimeIntroSeconds} onBlur={event => { const value = event.currentTarget.valueAsNumber; if (Number.isFinite(value)) save({ broadcast: { overtimeIntroSeconds: Math.max(1, Math.min(60, Math.round(value))) } }); else event.currentTarget.value = String(broadcast.overtimeIntroSeconds); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/></label>}
    </section>
    <section className="nx-broadcast-control-group" aria-labelledby="broadcast-motion-heading">
      <div className="nx-broadcast-control-heading"><div><h4 id="broadcast-motion-heading">HUD 动效</h4><p>控制画面切换和信息层动画强度。</p></div></div>
      <label className="field"><span>动效级别</span><select aria-label="HUD 动效" value={broadcast.motion} onChange={event => save({ broadcast: { motion: event.target.value } })}><option value="full">完整动效</option><option value="reduced">简化动效</option><option value="off">关闭动效</option></select></label>
    </section>
    <details className="nx-transition-settings"><summary>高级转场参数</summary><div className="nx-transition-body">
      <div className="nx-transition-grid"><label className="field"><span>转场方式</span><select aria-label="转场方式" value={transition.style} onChange={event => updateTransition({ style: event.target.value as ProgramTransitionConfig['style'] })}><option value="stinger">品牌遮罩</option><option value="fade">淡入淡出</option><option value="cut">直接切换</option></select></label>
        {transition.style !== 'cut' && <label className="field"><span>时长（毫秒）</span><Input key={transition.durationMs} aria-label="转场时长" type="number" min={400} max={3000} step={100} defaultValue={transition.durationMs} onBlur={event => { const value = event.currentTarget.valueAsNumber; if (Number.isFinite(value)) updateTransition({ durationMs: Math.max(400, Math.min(3000, Math.round(value))) }); else event.currentTarget.value = String(transition.durationMs); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/></label>}
        {transition.style !== 'cut' && <label className="field"><span>遮罩颜色</span><input key={transition.color} type="color" aria-label="遮罩颜色" defaultValue={transition.color} onBlur={event => { if (event.target.value !== transition.color) updateTransition({ color: event.target.value }); }}/></label>}
        {transition.style === 'stinger' && <label className="field"><span>点缀色</span><input key={transition.accent} type="color" aria-label="点缀色" defaultValue={transition.accent} onBlur={event => { if (event.target.value !== transition.accent) updateTransition({ accent: event.target.value }); }}/></label>}
      </div>{transition.style === 'stinger' && <AssetField label="转场标志（默认 Fluent）" value={transition.logo} onSave={logo => updateTransition({ logo })}/>}</div></details>
  </Card>;
}

function PlayerFocus({ context }: { context: PanelContext }) {
  const { settings, save } = context, focus = settings.focus;
  return <Card title="当前观战选手" kicker="PLAYER FOCUS">
    <div className="nx-portrait-assets"><AssetField label="CT 默认半身照" value={focus.defaultAvatarCT} onSave={defaultAvatarCT => save({ focus: { defaultAvatarCT } })}/><AssetField label="T 默认半身照" value={focus.defaultAvatarT} onSave={defaultAvatarT => save({ focus: { defaultAvatarT } })}/></div>
    <p className="nx-feature-note">仅替换未绑定头像选手的默认图；独立半身立绘仍使用选手档案。</p>
    <div className="nx-setting-list">
      <SettingRow title="显示选手头像" description="未接入摄像头时显示选手头像。"><Toggle label="显示选手头像" checked={focus.showAvatar !== false} onChange={showAvatar => save({ focus: { showAvatar } })}/></SettingRow>
      <SettingRow title="显示头像背景" description="仅在选手头像显示时生效。"><Toggle label="显示头像背景" checked={focus.showAvatar !== false && focus.showAvatarBackground !== false} disabled={focus.showAvatar === false} onChange={showAvatarBackground => save({ focus: { showAvatarBackground } })}/></SettingRow>
      <SettingRow title="无头像时隐藏默认图" description="未绑定头像时，隐藏默认头像、背景和半身立绘。"><Toggle label="无头像时自动隐藏默认头像" checked={!!focus.hideDefaultAvatar} onChange={hideDefaultAvatar => save({ focus: { hideDefaultAvatar } })}/></SettingRow>
      <SettingRow title="同时隐藏侧栏默认头像" description="跟随上方开关，仅隐藏未绑定头像选手的默认图。"><Toggle label="同时隐藏侧边栏默认头像" checked={!!(focus.hideDefaultAvatar && focus.hideRosterDefaultAvatars)} disabled={!focus.hideDefaultAvatar} onChange={hideRosterDefaultAvatars => save({ focus: { hideRosterDefaultAvatars } })}/></SettingRow>
      <SettingRow title="显示选手半身立绘" description="在信息条上方显示选手档案中的独立立绘。"><Toggle label="显示选手半身立绘" checked={focus.showPortrait !== false} onChange={showPortrait => save({ focus: { showPortrait } })}/></SettingRow>
    </div>
  </Card>;
}

function Announcement({ context }: { context: PanelContext }) {
  const { settings, save } = context;
  return <Card title="赛事播报内容" kicker="ANNOUNCEMENT">
    <div className="nx-announcement-fields"><Field label="主标题" value={settings.announcement.title} onSave={title => save({ announcement: { title } })}/><Field label="副标题" value={settings.announcement.subtitle} onSave={subtitle => save({ announcement: { subtitle } })}/></div>
    <ActionGroup label="赛事播报操作"><Button variant={settings.announcement.visible ? 'secondary' : 'primary'} onClick={() => save({ announcement: { visible: !settings.announcement.visible }, ...(!settings.announcement.visible ? { visible: { announcement: true } } : {}) })}>{settings.announcement.visible ? <EyeOff size={15}/> : <Radio size={15}/>} {settings.announcement.visible ? '撤下播报' : '播出公告'}</Button></ActionGroup>
  </Card>;
}

export default function BroadcastControls({ context }: { context: PanelContext }) {
  return <div className="nx-broadcast-grid">
    <div className="nx-broadcast-column"><SceneSettings context={context}/><BattleLayoutSettings settings={context.settings} save={context.save}/></div>
    <div className="nx-broadcast-column"><Announcement context={context}/><PlayerFocus context={context}/></div>
  </div>;
}
