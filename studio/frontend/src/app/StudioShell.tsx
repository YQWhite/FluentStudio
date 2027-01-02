import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowUpRight, Check, CircleHelp, Command, ExternalLink, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Search, Settings2, ShieldCheck, Sun, Zap } from 'lucide-react';
import { clientChromeStyle, updateClientAppearance, useClientAppearance } from '../client-appearance';
import { useClientBackground } from '../state/store';
import { AccountControl } from './AccountControl';
import ClientAnnouncementButton from '../components/ClientAnnouncementButton';
import { Badge, Button, Modal } from '../design/ui';
import { CommandMenu } from './CommandMenu';
import { usePopoverPresence } from './usePopoverPresence';
import { WindowBackground } from './WindowBackground';
import { SidebarNavigation } from './SidebarNavigation';
import { PreflightPopover } from './PreflightPopover';
import { HlaeQuickLaunch } from '../components/HlaeSetup';
import { LanConsoleEntry } from '../components/LanConsoleEntry';
import { pageById } from './navigation';
import type { StudioController } from './useStudioController';
import { toast } from 'sonner';
import { WindowControls } from './WindowControls';
import { useAccount } from '../state/account';
import { cloudSyncStatus } from '../components/Account';
import { activeModal } from '../state/modal-queue';
import { WorkspaceTour } from './WorkspaceTour';
import { patchClientPreferences, subscribeClientPreferences } from '../state/client-preferences';

const productName = 'FluentStudio';
export function StudioShell({ controller, children }: { controller: StudioController; children: ReactNode }) {
  const { tab, context, hasDraft, navigate } = controller;
  const account = useAccount();
  const cloudLabel = account?.error ? '云服务连接异常' : account?.user ? '云服务已连接' : '云服务未登录';
  const sync = controller.desktop.workspace?.active ? controller.desktop.workspaceSync : controller.desktop.cloudSync;
  const syncLabel = account?.user && !controller.replay ? cloudSyncStatus(sync) : '本地配置';
  const openAccount = () => window.dispatchEvent(new CustomEvent('fluent-account-open'));
  const appearance = useClientAppearance();
  const storedBackground = useClientBackground(), backgroundImage = storedBackground ?? appearance.backgroundImage;
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('clientdev.nav.collapsed') === 'true');
  useEffect(() => subscribeClientPreferences(value => setCollapsed(value.sidebarCollapsed === true)), []);
  const [sidebarTransition, setSidebarTransition] = useState<'idle' | 'fading' | 'resizing'>('idle');
  const sidebarTimers = useRef<number[]>([]);
  const [commandOpen, setCommandOpen] = useState(false), [helpOpen, setHelpOpen] = useState(false);
  const commandPresence = usePopoverPresence(commandOpen);
  const content = useRef<HTMLElement>(null);
  const searchAnchor = useRef<HTMLButtonElement>(null);
  const current = pageById(tab)!;
  useEffect(() => () => sidebarTimers.current.forEach(clearTimeout), []);
  function toggleSidebar() {
    if (sidebarTransition !== 'idle') return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setCollapsed(!collapsed); patchClientPreferences({ sidebarCollapsed: !collapsed }); return;
    }
    setSidebarTransition('fading');
    sidebarTimers.current = [window.setTimeout(() => {
      setSidebarTransition('resizing');
      setCollapsed(!collapsed);
      patchClientPreferences({ sidebarCollapsed: !collapsed });
      sidebarTimers.current.push(window.setTimeout(() => setSidebarTransition('idle'), 360));
    }, 140)];
  }
  useEffect(() => { localStorage.setItem('clientdev.nav.collapsed', String(collapsed)); }, [collapsed]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (!activeModal()) setCommandOpen(value => !value); } };
    window.addEventListener('keydown', shortcut); return () => window.removeEventListener('keydown', shortcut);
  }, []);
  useEffect(() => { content.current?.scrollTo({ top: 0, behavior: 'instant' }); document.title = `${current.label} · Fluent Studio`; }, [tab, current.label]);
  const style = useMemo(() => {
    const chrome = clientChromeStyle(appearance);
    const customAccent = appearance.accents[`${appearance.theme}-${appearance.mode}`];
    return { ...chrome, '--client-accent': customAccent || chrome['--client-accent'], '--client-wallpaper': backgroundImage ? `url("${backgroundImage}")` : 'none', '--client-wallpaper-brightness': `${appearance.backgroundBrightness}%`, '--client-wallpaper-blur': `${appearance.backgroundBlurMode === 'clear' ? 0 : appearance.backgroundBlur}px`, '--client-wallpaper-shade': backgroundImage ? `${appearance.backgroundShade}%` : '0%' } as CSSProperties;
  }, [appearance, backgroundImage]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.clientUi = 'next'; root.dataset.clientMode = appearance.mode; root.dataset.clientTheme = appearance.theme;
    root.dataset.clientControls = appearance.surfaces[`${appearance.theme}-${appearance.mode}`]?.controls ? 'custom' : 'default';
    for (const [key, value] of Object.entries(style)) if (value !== undefined) root.style.setProperty(key, String(value));
  }, [appearance.mode, appearance.theme, appearance.surfaces, style]);
  const openPreview = () => void controller.run(() => context.open(`${location.origin}/preview`));
  return <>
    <WindowBackground image={backgroundImage || ''} brightness={appearance.backgroundBrightness} blur={appearance.backgroundBlurMode === 'clear' ? 0 : appearance.backgroundBlur} shade={appearance.backgroundShade}/>
    <div className="studio-shell nx-app" data-client-mode={appearance.mode} data-client-theme={appearance.theme} data-client-controls={appearance.surfaces[`${appearance.theme}-${appearance.mode}`]?.controls ? 'custom' : 'default'} data-client-navigation={appearance.surfaces[`${appearance.theme}-${appearance.mode}`]?.navigation ? 'custom' : 'default'} data-wallpaper={!!backgroundImage} data-collapsed={collapsed} data-sidebar-transition={sidebarTransition} onTransitionEnd={event => { if (event.target === event.currentTarget && event.propertyName === 'grid-template-columns' && sidebarTransition === 'resizing') { sidebarTimers.current.forEach(clearTimeout); sidebarTimers.current = []; setSidebarTransition('idle'); } }} style={style}>
    <a className="nx-skip-link" href="#main-content" onClick={event => { event.preventDefault(); content.current?.focus(); }}>跳到页面内容</a>
    <header className="nx-window-titlebar" aria-label="Fluent Studio 窗口标题栏">
      <button className="nx-window-brand" aria-label={productName} onClick={() => navigate('overview')}><img className="nx-window-logo" src="/assets/branding/fluentstudio.svg" alt=""/><span className="nx-brand-wordmark" translate="no"><strong>{productName}</strong></span></button>
      <span className="nx-window-separator" aria-hidden="true"/>
      <div className="nx-window-location">
      <strong className="nx-window-caption">{current.label}</strong>
      <div className="nx-window-actions">
        {!controller.replay && <ClientAnnouncementButton desktop={controller.desktop}/>}
        <Badge tone={context.status.mode === 'demo' ? 'neutral' : context.status.connected ? 'good' : 'warning'} dot>{context.status.mode === 'demo' ? '模拟数据' : context.status.connected ? 'GSI 已连接' : '等待 GSI'}</Badge>
        <Button size="icon" variant="ghost" title="使用帮助" aria-label="使用帮助" onClick={() => setHelpOpen(true)}><CircleHelp size={17}/></Button>
      </div>
      <WindowControls maximized={controller.desktop.maximized}/>
      </div>
    </header>
    <aside className="nx-sidebar sidebar" aria-label="主导航">
      <div className="nx-sidebar-tools"><button ref={searchAnchor} className="nx-search-button nx-sidebar-control" data-popover-present={commandPresence.present} aria-label="搜索功能 Ctrl+K" aria-haspopup="dialog" aria-expanded={commandOpen} aria-controls={commandOpen ? 'nx-control-search' : undefined} onClick={() => setCommandOpen(true)}><Search size={16}/><span>快速前往…</span><kbd>Ctrl K</kbd></button><button type="button" className="nx-sidebar-collapse nx-sidebar-control" aria-label={collapsed ? '展开导航' : '收起导航'} aria-busy={sidebarTransition !== 'idle'} title={collapsed ? '展开导航' : '收起导航'} onClick={toggleSidebar}>{collapsed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}</button></div>
      <SidebarNavigation page={tab} collapsed={collapsed} resizing={sidebarTransition !== 'idle'} onNavigate={navigate} replay={controller.replay}/>
      <div className="nx-sidebar-foot"><button type="button" className="nx-sidebar-theme nx-sidebar-control" aria-label={appearance.mode === 'dark' ? '切换浅色模式' : '切换深色模式'} title={appearance.mode === 'dark' ? '切换浅色模式' : '切换深色模式'} onClick={() => updateClientAppearance({ mode: appearance.mode === 'dark' ? 'light' : 'dark' })}>{appearance.mode === 'dark' ? <Sun size={16}/> : <Moon size={16}/>}<span>{appearance.mode === 'dark' ? '浅色模式' : '深色模式'}</span></button><AccountControl desktop={controller.desktop} replay={controller.replay}/></div>
    </aside>
    <div className="nx-workspace">
      <main id="main-content" ref={content} className={`studio-main nx-main${tab === 'canvas' ? ' studio-main-canvas-editor' : ''}`} tabIndex={-1}>
        <div className="nx-content-width">
          {tab !== 'canvas' && <div className="nx-page-heading"><div><div className="nx-eyebrow">{current.group}</div><h1>{current.label}{hasDraft && <Badge tone="warning">有未保存修改</Badge>}</h1><p>{current.description}</p></div><div className="nx-page-actions">{tab === 'overview' && <div className="nx-overview-actions" data-tour="overview-quick-actions"><HlaeQuickLaunch openSetup={() => navigate('setup')} notify={message => toast.info(message)}/><Button data-tour="enable-screen-mask" variant={controller.desktop.overlay ? 'primary' : 'secondary'} aria-pressed={controller.desktop.overlay} onClick={context.toggleOverlay}><Monitor size={15}/>{controller.desktop.overlay ? '关闭屏幕遮罩' : '开启屏幕遮罩'}</Button><LanConsoleEntry/><PreflightPopover context={context}/></div>}{tab === 'output' && <Button variant="primary" onClick={openPreview}><ExternalLink size={15}/>预览画面</Button>}{tab === 'match' && <Button onClick={() => navigate('tournament')}><ArrowUpRight size={15}/>查看赛程</Button>}{tab === 'setup' && <Badge><Settings2 size={12}/>设置保存在本机</Badge>}</div></div>}
          {context.status.settingsReadOnly && <div className="nx-inline-notice" role="alert">当前配置为只读。{context.status.settingsCompatibility?.issues[0]?.reason}</div>}
          <div className="nx-page-body" key={tab}>{children}</div>
          {tab !== 'canvas' && <footer className="nx-page-footer"><span>FLUENT STUDIO</span><span>CS2 赛事转播</span></footer>}
        </div>
      </main>
      <footer className="nx-statusbar"><span><span title={context.connection ? '本地服务已连接' : '正在连接本地服务'}><i className={`nx-tiny-dot${context.connection ? '' : ' offline'}`}/>{context.connection ? '本地服务已连接' : '正在连接本地服务'}</span><b>·</b><button type="button" onClick={openAccount} title={account?.error || cloudLabel}><i className={`nx-tiny-dot${account?.user && !account.error ? '' : ' offline'}`}/>{cloudLabel}</button></span><span>{hasDraft ? '有未保存的修改' : <><Check size={12}/><button type="button" onClick={openAccount} title={sync?.error || syncLabel}>{syncLabel}</button></>}<b>·</b><button onClick={() => setCommandOpen(true)}><Command size={11}/> Ctrl K</button></span></footer>
    </div>
    <CommandMenu open={commandOpen} onOpenChange={setCommandOpen} onExitComplete={commandPresence.onExitComplete} navigate={navigate} anchor={searchAnchor} settings={context.settings} replay={controller.replay}/>
    {!controller.replay && <WorkspaceTour controller={controller}/>}
    <Modal open={helpOpen} onOpenChange={setHelpOpen} title="使用工作空间" description="按照转播流程组织的客户端界面。" className="nx-help-dialog"><div className="nx-help-steps">{[{ icon: UsersIcon, title: '准备赛事', text: '在锦标赛中选择比赛，再到比赛配置确认队伍、阵容与地图。' }, { icon: Monitor, title: '制作画面', text: '使用画布编辑与素材设置，完成 HUD、图片和输出规格。' }, { icon: Zap, title: '控制播出', text: '回到导播工作台，检查连接、预览画面并切换播出场景。' }].map((step, index) => <div key={step.title}><span><step.icon size={19}/></span><div><small>0{index + 1}</small><h3>{step.title}</h3><p>{step.text}</p></div></div>)}</div><div className="nx-inline-notice"><strong>本地配置与云同步</strong><p>配置保存在本机。登录后可启用个人云同步或加入团队空间。</p></div><Button onClick={() => { setHelpOpen(false); setCommandOpen(true); }}><Search size={15}/>搜索功能</Button></Modal>
  </div></>;
}
function UsersIcon(props: { size?: number }) { return <ShieldCheck {...props}/>; }
