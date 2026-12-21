import { lazy, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { connect, disconnect, useHudOutput } from "./state/store";
import { accountAllowed, accountCanvasAllowed, accountFlagship, refreshAccount, useAccount } from "./state/account";
import { MediaController } from "./hud/MediaController";
import "./styles/base.css";
import LanguageGate from './i18n/LanguageGate';
const Studio = lazy(() =>
  import("./components/Studio").then((m) => ({ default: m.Studio })),
);
const Overlay = lazy(() =>
  import("./components/Overlay").then((m) => ({ default: m.Overlay })),
);
const ProgramOutput = lazy(() =>
  import("./observer/components/ProgramOutput").then((m) => ({ default: m.ProgramOutput })),
);
const overlay = location.pathname === "/overlay",
  preview = location.pathname === "/preview";
const observerHud = location.pathname === "/observer-hud";
const editor = preview && new URLSearchParams(location.search).get("editor") === "1";
const replayStation = location.pathname === '/' && new URLSearchParams(location.search).get('device') === 'replay' && !!window.desktop;
const desktopMonitor = location.pathname === "/" && !!window.desktop && window === window.top;
document.documentElement.classList.toggle("capture-page", overlay || preview || observerHud);
// 输出页定期刷新账号状态，使授权和版本权益的变更在页面运行期间生效。
function useRefreshingAccount() {
  const account = useAccount();
  useEffect(() => {
    void refreshAccount();
    const timer = setInterval(() => void refreshAccount(), 1000);
    return () => clearInterval(timer);
  }, []);
  return account;
}
function ObserverHudGate() {
  const account = useRefreshingAccount();
  const enabled = useHudOutput(), allowed = accountFlagship(account);
  useEffect(() => { if (allowed) connect({ stateOnly: true }); return disconnect; }, [allowed]);
  if (!allowed || !enabled) return null;
  return <Suspense fallback={null}><ProgramOutput /></Suspense>;
}
function OnlineGate() {
  const account = useRefreshingAccount();
  const hudEnabled = useHudOutput();
  const allowed = accountAllowed(account);
  const editorAllowed = accountCanvasAllowed(account);
  const renderAllowed = editor ? editorAllowed : allowed;
  useEffect(() => {
    if (!overlay && !preview) connect({ control: true });
    else if (renderAllowed) connect({ editor });
    return disconnect;
  }, [renderAllowed]);
  // The control studio stays mounted. Authorization gates every output renderer.
  if ((overlay || preview) && (!renderAllowed || !hudEnabled)) return null;
  return <>
    {desktopMonitor && allowed && hudEnabled && !replayStation && <MediaController systemMonitor />}
    <Suspense fallback={null}>{overlay || preview ? <Overlay preview={preview} /> : <Studio replay={replayStation} />}</Suspense>
  </>;
}
createRoot(document.getElementById("root")!).render(
  <ErrorBoundary name="Fluent Observer" silent={observerHud}>
    {observerHud ? <ObserverHudGate /> : overlay || preview ? <OnlineGate /> : <LanguageGate><OnlineGate /></LanguageGate>}
  </ErrorBoundary>,
);
