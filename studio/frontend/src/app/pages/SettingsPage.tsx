import { ArrowDownToLine, Database, FileBox, Globe, Link, Palette, Play, Radio, ShieldCheck, Volume2, Wrench } from 'lucide-react';
import { Badge, Button, SectionTabs, Surface } from '../../design/ui';
import { GsiInstallationPanel } from '../../components/GsiInstallPrompt';
import { HlaeSetupPanel } from '../../components/HlaeSetup';
import { UpdateSettings } from '../../components/ClientNotifications';
import ConfigPackageCard from '../../studio/ConfigPackageCard';
import DataSourceSettings from '../../studio/DataSourceSettings';
import ResultPushSettings from '../../studio/ResultPushSettings';
import RealtimePushSettings from '../../studio/RealtimePushSettings';
import ClientAppearanceSettings from '../../studio/ClientAppearanceSettings';
import LanguageSettings from '../../studio/LanguageSettings';
import { PerformanceDiagnostics } from '../../studio/PerformanceDiagnostics';
import StudioPageSlots from '../../studio/StudioPageSlots';
import type { PanelContext } from '../../studio/types';

export default function SettingsPage({ context }: { context: PanelContext }) {
  const readOnly = !!context.status.settingsReadOnly;
  return <StudioPageSlots section="setup" settings={context.settings}><div className="nx-settings-page" data-tour="software-settings"><SectionTabs vertical label="软件设置分区" items={[
    { id: 'connection', label: '游戏与连接', description: 'GSI · HLAE · 运行状态', icon: <Link size={17}/>, content: <>
      <Surface title="游戏数据连接" description="连接 CS2，接收选手、地图与比赛状态。" action={<Badge dot tone={context.status.mode === 'demo' ? 'neutral' : context.status.connected ? 'good' : 'warning'}>{context.status.mode === 'demo' ? '模拟数据' : context.status.connected ? '已连接' : '等待输入'}</Badge>}><div className="nx-connection-summary"><span><Radio size={24}/></span><div><h3>{context.status.mode === 'demo' ? '正在使用本地模拟对局' : 'CS2 Game State Integration'}</h3><p>HTTP · 127.0.0.1:{context.port}/gsi</p></div></div><GsiInstallationPanel/><div className="nx-card-footer"><p>安装 GSI 配置后，游戏将向本机发送比赛数据。</p><Button size="small" onClick={context.download}><ArrowDownToLine size={14}/>导出 GSI 配置</Button></div></Surface>
      <Surface title="运行状态"><dl className="nx-status-grid">{[
        ['本地服务', context.connection ? '已连接' : '未连接'], ['数据来源', context.status.mode === 'demo' ? '模拟数据' : '实时 GSI'], ['游戏数据包', String(context.status.packets)], ['运行时间', `${Math.floor(context.status.uptime / 60)} 分钟`], ['最后输入', context.status.lastGsi ? new Date(context.status.lastGsi).toLocaleTimeString() : '暂无真实 GSI 输入'], ['运行环境', '桌面客户端'],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></Surface><HlaeSetupPanel/>
    </> },
    { id: 'data', label: '网站与数据', description: '锦标赛拉取 · 实时推送 · 完赛', icon: <Database size={17}/>, content: <><div className="nx-section-intro"><h2>网站与比赛数据</h2><p>按数据流向区分配置。拉取用于赛前准备，推送用于向网站同步比赛过程与结果。</p></div><div className="nx-inline-notice"><Globe size={18}/><p>导播端主动向网站发起请求，适用于导播端没有公网入口的环境。请先配置目标地址和接口凭据。</p></div><DataSourceSettings readOnly={readOnly}/><RealtimePushSettings readOnly={readOnly}/><ResultPushSettings readOnly={readOnly}/></> },
    { id: 'appearance', label: '客户端外观', description: '主题 · 透明度 · 背景图片', icon: <Palette size={17}/>, content: <ClientAppearanceSettings/> },
    { id: 'language', label: '语言与地区', description: '界面显示语言', icon: <Globe size={17}/>, content: <LanguageSettings/> },
    { id: 'configuration', label: '配置与素材', description: '导入 · 导出 · 迁移', icon: <FileBox size={17}/>, content: <><ConfigPackageCard desktop={context.desktop} readOnly={readOnly}/><Surface title="配置保存范围" description="比赛配置、画布与素材保存在本机。"><ul className="nx-check-list"><li><ShieldCheck size={16}/>使用配置包备份或迁移全部设置与素材。</li><li><ShieldCheck size={16}/>登录后可选择开启云同步。</li><li><ShieldCheck size={16}/>未登录时关闭云同步，仍可使用本地功能。</li></ul></Surface></> },
    { id: 'advanced', label: '诊断与更新', description: '性能记录 · 版本信息', icon: <Wrench size={17}/>, content: <><PerformanceDiagnostics desktop={context.desktop}/><Surface title="软件引导" description="重新查看各页面的用途和操作入口。"><Button variant="secondary" onClick={() => window.dispatchEvent(new Event('fluent-start-workspace-tour'))}><Play size={15}/>重新播放引导</Button></Surface><Surface title="软件更新" description="检查当前客户端版本和可用更新。"><UpdateSettings desktop={context.desktop}/></Surface></> },
  ]}/></div></StudioPageSlots>;
}
