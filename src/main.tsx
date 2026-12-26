import { lazy, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary';
import { connect, disconnect, useHudOutput } from './state/store';
import { refreshAccount } from './state/account';
import { MediaController } from './hud/MediaController';
import './styles/base.css';
import LanguageGate from './i18n/LanguageGate';
const Studio = lazy(() => import('./components/Studio').then(module => ({ default: module.Studio })));
const Overlay = lazy(() => import('./components/Overlay').then(module => ({ default: module.Overlay })));
const ProgramOutput = lazy(() => import('./observer/components/ProgramOutput').then(module => ({ default: module.ProgramOutput })));
const overlay = location.pathname === '/overlay', preview = location.pathname === '/preview', observerHud = location.pathname === '/observer-hud';
const editor = preview && new URLSearchParams(location.search).get('editor') === '1';
const replayStation = location.pathname === '/' && new URLSearchParams(location.search).get('device') === 'replay' && !!window.desktop;
const desktopMonitor = location.pathname === '/' && !!window.desktop && window === window.top;
document.documentElement.classList.toggle('capture-page', overlay || preview || observerHud);
function App() {
  const hudEnabled = useHudOutput();
  useEffect(() => {
    connect(observerHud ? { stateOnly: true } : overlay ? {} : preview ? { editor } : { control: true });
    // Device role is local metadata (including Replay output), never an output permission.
    void refreshAccount();
    const timer = !overlay && !preview && !observerHud ? setInterval(() => void refreshAccount(), 30000) : undefined;
    return () => { clearInterval(timer); disconnect(); };
  }, []);
  if ((overlay || preview || observerHud) && !editor && !hudEnabled) return null;
  return <>
    {desktopMonitor && hudEnabled && !replayStation && <MediaController systemMonitor />}
    <Suspense fallback={null}>{observerHud ? <ProgramOutput /> : overlay || preview ? <Overlay preview={preview} /> : <Studio replay={replayStation} />}</Suspense>
  </>;
}
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary name="Fluent Studio" silent={observerHud}>
    {overlay || preview || observerHud ? <App /> : <LanguageGate><App /></LanguageGate>}
  </ErrorBoundary>,
);
