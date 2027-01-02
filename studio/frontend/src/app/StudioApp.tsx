import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from 'react';
import { LazyMotion, MotionConfig, domAnimation } from 'motion/react';
import { Toaster, toast } from 'sonner';
import { Cloud, Languages, Link2, Users } from 'lucide-react';
import { useClientAppearance } from '../client-appearance';
import { matchStore } from '../state/store';
import { useAccount } from '../state/account';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { WorkspaceSettings, openAccountDialog } from '../components/Account';
import LayoutImportNotifications from '../components/LayoutImportNotifications';
import ConfigImportNotifications from '../components/ConfigImportNotifications';
import CampathImportNotifications from '../components/CampathImportNotifications';
import { StudioShell } from './StudioShell';
import { useStudioController, type StudioController } from './useStudioController';
import { Button, EmptyState, PageLoading, SectionTabs, Surface } from '../design/ui';
import type { PanelContext } from '../studio/types';
import '../styles/studio.css';
import '../design/tokens.css';
import '../design/components.css';
import '../design/panels.css';
import '../design/feature-controls.css';
import '../design/observer-controls.css';
import '../design/code.css';
import '../design/spacing.css';
import '../design/scrollbars.css';
import '../design/select.css';
import '../design/interaction.css';
import '../design/shadcn.css';
import '../design/native-dialogs.css';
import '../design/theme-panels.css';
import { GsiInstallPrompt } from '../components/GsiInstallPrompt';
import { HlaeStartupPrompt } from '../components/HlaeSetup';
import { ClientNotifications } from '../components/ClientNotifications';
import DefaultCameraCleanup from '../components/DefaultCameraCleanup';
import { PerformanceRecordingBanner } from '../studio/PerformanceDiagnostics';

import Overview from './pages/ControlRoom';
const Match = lazy(() => import('./pages/MatchPage'));
const Settings = lazy(() => import('./pages/SettingsPage'));
const Tournaments = lazy(() => import('../studio/panels/Tournaments'));
const Canvas = lazy(() => import('../studio/panels/CanvasEditor'));
const Customize = lazy(() => import('../studio/panels/Customization'));
const Radar = lazy(() => import('../studio/panels/RadarSettings'));
const Output = lazy(() => import('../studio/panels/OutputSettings'));
const Replay = lazy(() => import('../studio/panels/ReplayControl'));
const ReplayStation = lazy(() => import('../studio/panels/ReplayControl').then(module => ({ default: module.ReplayStation })));
const ListenInOnboarding = lazy(() => import('../listen-in/ListenInPanel').then(module => ({ default: module.ListenInOnboarding })));
const LanguageSettings = lazy(() => import('../studio/LanguageSettings'));
const Voice = lazy(() => import('../studio/panels/VoiceCapture'));
const ListenIn = lazy(() => import('../listen-in/CommunicationsPanel'));
const Observer = lazy(() => import('../observer/ObserverWorkspace'));
const noSubscription = () => () => {};

function StudioPage({ controller }: { controller: StudioController }) {
  const tab = controller.tab;
  const initialMatch = useRef(matchStore.get());
  const live = ['overview', 'observer', 'listenin'].includes(tab);
  const match = useSyncExternalStore(live ? matchStore.subscribe : noSubscription, live ? matchStore.get : () => initialMatch.current);
  const context: PanelContext = { ...controller.context, match };
  const account = useAccount();
  let content;
  switch (tab) {
    case 'overview': content = <Overview context={context}/>; break;
    case 'match': content = <Match context={context}/>; break;
    case 'setup': content = controller.replay ? <SectionTabs vertical label="软件设置分区" items={[{ id: 'connection', label: '游戏与连接', icon: <Link2 size={17}/>, description: 'OBS · GSI · HLAE', content: <ReplayStation desktop={controller.desktop} setup/> }, { id: 'language', label: '语言与地区', icon: <Languages size={17}/>, description: '界面显示语言', content: <LanguageSettings/> }]}/> : <Settings context={context}/>; break;
    case 'tournament': content = <Tournaments context={context}/>; break;
    case 'canvas': content = <Canvas context={context}/>; break;
    case 'customize': content = <Customize context={context}/>; break;
    case 'radar': content = <Radar context={context}/>; break;
    case 'output': content = <Output context={context}/>; break;
    case 'replay': content = controller.replay ? <ReplayStation desktop={controller.desktop}/> : <Replay/>; break;
    case 'voice': content = <Voice context={context}/>; break;
    case 'listenin': content = <ListenIn/>; break;
    case 'observer': content = <Observer observerHud={controller.desktop.observerHud === true} onToggleHud={controller.toggleObserverHud} onDownloadGsi={context.download} notify={message => toast(message)}/>; break;
    case 'workspace': content = account?.user ? <WorkspaceSettings desktop={controller.desktop} busy={controller.workspaceBusy} run={controller.runWorkspace}/> : <div className="nx-team-onboarding"><Surface><EmptyState icon={<Users size={29}/>} title="让团队使用同一套工作台" description="登录后创建或加入团队空间，共享比赛配置、画布和素材。你的本地工作区始终可以独立使用。" action={<Button variant="primary" onClick={() => openAccountDialog('login')}><Cloud size={16}/>登录云同步</Button>}/><div className="nx-team-benefits"><div><strong>比赛配置</strong><p>准备一次，团队共同使用。</p></div><div><strong>画布与素材</strong><p>成员间使用一致的播出画面。</p></div><div><strong>本地独立</strong><p>不登录也能完成本地制作。</p></div></div></Surface><p className="nx-muted-note">登录仅用于云同步与团队协作。</p></div>; break;
  }
  return <ErrorBoundary name="当前页面" key={tab}><Suspense fallback={<PageLoading/>}><div className="nx-panel-content">{content}</div></Suspense></ErrorBoundary>;
}
export function Studio({ replay = false }: { replay?: boolean }) {
  const controller = useStudioController({ replay });
  const appearance = useClientAppearance();
  useEffect(() => {
    const failed = (event: Event) => toast.error((event as CustomEvent<string>).detail);
    window.addEventListener('fluent-client-preferences-error', failed);
    return () => window.removeEventListener('fluent-client-preferences-error', failed);
  }, []);
  return <MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict><StudioShell controller={controller}><PerformanceRecordingBanner desktop={controller.desktop} onOpen={() => controller.navigate('setup')}/><StudioPage key={controller.tab} controller={controller}/></StudioShell><Toaster theme={appearance.mode} position="bottom-right" closeButton richColors expand visibleToasts={6} duration={4500} offset={42} toastOptions={{ className: 'nx-toast' }} containerAriaLabel="操作通知"/>{!replay && <><LayoutImportNotifications desktop={controller.desktop} canImport blocked={controller.draftBlocked} onImported={controller.onImported}/><ConfigImportNotifications desktop={controller.desktop}/><CampathImportNotifications desktop={controller.desktop}/><Suspense fallback={null}><ListenInOnboarding/></Suspense><DefaultCameraCleanup onDone={message => toast.info(message)}/></>}<GsiInstallPrompt replay={replay}/><HlaeStartupPrompt/><ClientNotifications desktop={controller.desktop} replay={replay}/></LazyMotion></MotionConfig>;
}
