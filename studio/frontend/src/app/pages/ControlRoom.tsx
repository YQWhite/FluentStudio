import { useState } from 'react';
import { Activity, ArrowUpRight, Copy, Eye, EyeOff, ExternalLink, Film, Layers3, Monitor, Play, Radio, SlidersHorizontal, Sparkles, Volume2 } from 'lucide-react';
import { stockProgramScenes } from '../../../shared/program-scenes.mjs';
import { demoTeams } from '../../../shared/demo-players.mjs';
import { api, patchSettings, useHudOutput } from '../../state/store';
import { Badge, Button, SectionTabs, Surface, SwitchControl } from '../../design/ui';
import BroadcastDesk from '../../studio/panels/BroadcastDesk';
import MediaSettings from '../../studio/MediaSettings';
import CurrentTournament from '../../studio/TournamentStatus';
import StudioPageSlots from '../../studio/StudioPageSlots';
import type { PanelContext } from '../../studio/types';
import { ProgramPreview } from '../features/ProgramPreview';

const layers = [['scoreboard', '顶部分数板'], ['rosters', '双侧选手栏'], ['radar', '小地图'], ['focus', '观战选手'], ['series', '地图序列'], ['announcement', '赛事播报'], ['killfeed', '击杀信息']] as const;
const scenarios = [['normal', '正常对局'], ['plant', '下包与烟雾'], ['bomb', '炸弹已安放'], ['pause', '战术暂停'], ['technical', '技术暂停'], ['round', '回合结束'], ['overtime', '加时赛'], ['results', '完赛结果'], ['killfeed', '击杀播报']];

export default function ControlRoom({ context }: { context: PanelContext }) {
  const { settings, status, match, save, run, copy, setTab } = context;
  const hud = useHudOutput();
  const [section, setSection] = useState('program'), [preview, setPreview] = useState(true);

  const activeLayers = Object.values(settings.visible).filter(Boolean).length;
  const singleDisplay = context.desktop.displays.length <= 1;
  const sleepPreviewOnBlur = singleDisplay && (context.desktop.overlay || (status.mode === 'live' && status.connected));
  const { A: teamA, B: teamB }: typeof settings.teams = status.mode === 'demo' ? demoTeams(settings.teams) : settings.teams;
  const scenes = [...stockProgramScenes, ...settings.broadcast.customScenes];
  const currentScene = scenes.find(scene => scene.id === settings.broadcast.scene)?.name || '未选择';
  const setHud = (enabled: boolean) => void run(() => api('hud-output', 'PUT', { enabled }), enabled ? '已开启 HUD 输出' : '已关闭 HUD 输出');
  const metrics = [
    { icon: Activity, title: '比赛数据', value: status.mode === 'demo' ? '模拟对局' : status.connected ? '已连接' : '等待输入', sub: status.mode === 'demo' ? '本地演练场景' : 'CS2 · GSI', good: status.connected },
    { icon: Monitor, title: '输出画布', value: `${settings.output.width} × ${settings.output.height}`, sub: `${settings.output.width >= 3840 ? '4K UHD' : settings.output.width >= 2560 ? 'QHD' : 'Full HD'} · 16:9`, good: true },
    { icon: Layers3, title: '画面图层', value: `${activeLayers} / ${Object.keys(settings.visible).length}`, sub: hud ? 'HUD 输出开启' : 'HUD 输出关闭', good: hud },
    { icon: Film, title: '捕获连接', value: String(status.clients), sub: 'OBS / 预览客户端', good: status.clients > 0 },
  ];

  return <StudioPageSlots section="overview" settings={settings}><div className="nx-control-room">
    <div className="nx-control-hero">
      <div className="nx-control-preview-column">
        <Surface className="nx-program-monitor" data-tour="program-preview" title="节目预览" action={<div className="nx-inline-actions"><Badge tone={status.mode === 'demo' ? 'neutral' : 'good'} dot>{status.mode === 'demo' ? '模拟画面' : '比赛画面'}</Badge><Button variant="ghost" size="icon" aria-label={preview ? '暂停本页预览' : '恢复本页预览'} title={preview ? '暂停本页预览' : '恢复本页预览'} onClick={() => setPreview(!preview)}>{preview ? <Eye size={16}/> : <EyeOff size={16}/>}</Button><Button variant="ghost" size="icon" aria-label="独立预览" title="独立预览" onClick={() => void run(() => context.open(`${location.origin}/preview`))}><ExternalLink size={16}/></Button></div>}>
          <div className="nx-preview-screen">{hud && preview ? <ProgramPreview sleepOnBlur={sleepPreviewOnBlur}/> : <div className="nx-preview-paused"><EyeOff size={27}/><strong>{hud ? '本页预览已暂停' : 'HUD 输出已关闭'}</strong><p>{hud ? '暂停预览可减少本页渲染开支。' : '自动导播继续跟随自身开关运行。'}</p><Button size="small" onClick={() => hud ? setPreview(true) : setHud(true)}>{hud ? '恢复预览' : '开启 HUD 输出'}</Button></div>}</div>
          <div className="nx-preview-meta"><span><i className="nx-tiny-dot"/>{status.mode === 'demo' ? '本地模拟数据' : 'CS2 · 实时输入'}</span><span>16:9 · 透明画面 · {settings.radar.fps} FPS 雷达</span></div>
        </Surface>
      </div>
      <Surface title="播出控制" className="nx-live-controls" data-tour="broadcast-controls">
        <div className="nx-list-label">播出场景<span>{currentScene}</span></div>
        <div className="nx-live-scenes" role="group" aria-label="播出场景">{scenes.map(scene => <button type="button" className="nx-live-scene" key={scene.id} aria-pressed={settings.broadcast.scene === scene.id} disabled={!!status.settingsReadOnly} onClick={() => save({ broadcast: { scene: scene.id } })}><i/><span>{scene.name}</span></button>)}</div>
        <div className="nx-setting-row"><div><strong>HUD 输出</strong><p>控制所有 HUD 画面渲染</p></div><SwitchControl checked={hud} onCheckedChange={setHud} label="HUD 输出"/></div>
        <div className="nx-source-buttons" role="group" aria-label="比赛数据源"><Button size="small" variant={status.mode === 'live' ? 'primary' : 'secondary'} onClick={() => context.setMode('live')}><Radio size={13}/>实时 GSI</Button><Button size="small" variant={status.mode === 'demo' ? 'primary' : 'secondary'} onClick={() => context.setMode('demo')}><Play size={13}/>模拟对局</Button></div>
        <div className="nx-list-label">画面图层<span>{activeLayers} 项已开启</span></div>
        <div className="nx-layer-list">{layers.map(([id, label]) => <div key={id}><span>{settings.visible[id] ? <Eye size={14}/> : <EyeOff size={14}/>}<label htmlFor={`layer-${id}`}>{label}</label></span><SwitchControl id={`layer-${id}`} label={label} checked={!!settings.visible[id]} onCheckedChange={value => save({ visible: { [id]: value } })}/></div>)}</div>
        <Button className="nx-full-width" size="small" onClick={() => copy(context.url)}><Copy size={14}/>复制 OBS 捕获地址</Button>
      </Surface>
    </div>

    <Surface title="当前比赛与输出" className="nx-control-status" data-tour="match-output" action={<Button size="small" onClick={() => setTab('match')}>比赛配置<ArrowUpRight size={14}/></Button>}>
      <div className="nx-control-status-grid">
        <div className="nx-preview-tournament"><CurrentTournament settings={settings} onOpen={() => setTab('tournament')} readOnly={!!status.settingsReadOnly} compact/></div>
        <div className="nx-match-strip"><div className="nx-match-context"><strong>{settings.event || '未设置赛事'}</strong><small>{settings.stage || '设置比赛阶段'} · BO{settings.matchRules.bestOf}</small></div><div className="nx-match-pair"><span className="nx-match-team">{teamA.logo && <img src={teamA.logo} alt=""/>}<strong>{teamA.short}</strong></span><div className="nx-match-score"><strong>{match.score[teamA.side]}<span>:</span>{match.score[teamB.side]}</strong><small>{match.map === 'unknown' ? '等待比赛' : match.map.replace('de_', '')}</small></div><span className="nx-match-team">{teamB.logo && <img src={teamB.logo} alt=""/>}<strong>{teamB.short}</strong></span></div></div>
        <div className="nx-summary-grid">{metrics.map(metric => <div className="nx-stat" key={metric.title}><div><span>{metric.title}</span><metric.icon size={14}/></div><strong>{metric.value}</strong><small><i className={metric.good ? 'good' : ''}/>{metric.sub}</small></div>)}</div>
      </div>
    </Surface>

    <div data-tour="overview-settings"><SectionTabs label="导播工作台分区" value={section} onChange={setSection} vertical={false} items={[
      { id: 'program', label: '播出设置', description: '转场 · 显示 · 赛事播报', icon: <Monitor size={17}/>, content: <BroadcastDesk context={context}/> },
      { id: 'audio', label: '播出音频', description: '暂停音乐 · 音量 · 淡入淡出', icon: <Volume2 size={17}/>, content: <MediaSettings settings={settings} onChange={patchSettings}/> },
      { id: 'rehearsal', label: '模拟演练', description: '比赛场景 · 连胜与残局示例', icon: <Sparkles size={17}/>, content: <Surface title="开播前，先演练" description="使用本地示例验证场景与画面逻辑。"><div className="nx-scenario-grid">{scenarios.map(([id, label]) => <button type="button" className={`nx-scenario${context.scenario === id ? ' selected' : ''}`} key={id} aria-pressed={context.scenario === id} onClick={() => void run(async () => { if (id === 'killfeed') await patchSettings({ visible: { killfeed: true }, broadcast: { scene: 'game' } }); await api('demo', 'POST', { scenario: id }); if (status.mode !== 'demo') await api('mode', 'POST', { mode: 'demo' }); context.setScenario(id); })}><Play size={17}/><strong>{label}</strong><ArrowUpRight size={14}/></button>)}</div><div className="nx-inline-notice"><SlidersHorizontal size={17}/><div><strong>连胜与残局布局演示</strong><p>依次展示 1vN、1v1、阵亡观战对象和回合恢复等情况。</p></div><Button size="small" onClick={() => void run(async () => { await patchSettings({ broadcast: { winStreakFlames: true, winStreakThreshold: 3, clutch1vN: true, duel1v1: true } }); await api('demo', 'POST', { scenario: 'clutch-layouts' }); await api('mode', 'POST', { mode: 'demo' }); context.setScenario('clutch-layouts'); }, '已开启残局布局演示')}>运行示例</Button></div></Surface> },
    ]}/></div>
  </div></StudioPageSlots>;
}
