import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { layoutVariables } from "../../shared/layout.mjs";
import { Presence } from "../hud/motion";
import {
  useConnection,
  useMatch,
  useSettings,
  useStatus,
  useTeams,
  gsiStore,
} from "../state/store";
import "../styles/overlay.css";
import { Announcement } from "./Announcement";
import { ErrorBoundary } from "./ErrorBoundary";
import { FocusCard } from "./FocusCard";
// Killfeed is provided by CS2 itself. Keep the optional component source disabled.
// import { Killfeed } from "./Killfeed";
import { MapVetoScene } from "./MapVetoScene";
import { PresentationScene } from "./PresentationScene";
import { Radar } from "./Radar";
import { StandaloneRadar } from "./StandaloneRadar";
import { Roster } from "./Roster";
import { RoundBanner } from "./RoundBanner";
import { Scoreboard, SeriesBar } from "./Scoreboard";
import { TimeoutBoard } from "./TimeoutBoard";
import { SponsorBanner } from "./SponsorBanner";
import { useCanvasRuntime } from "../hud/canvas-runtime";
import { setEditorPreview, settingsStore } from "../state/store";
import { demoFrame } from "../../server/demo.mjs";
import { gsiFromMatch } from "../../shared/gsi-fields.mjs";
import "../styles/canvas-runtime.css";
import type { Match } from "../types";
import { CustomCanvasElements } from "../hud/CustomCanvasElements";
import { createCanvasLogicContext, resolveNodeVisibility } from '../../shared/canvas-logic.mjs';
import { MediaController } from '../hud/MediaController';
import { isCustomProgramScene, stockProgramScenes } from '../../shared/program-scenes.mjs';
import { demoResultsFrame } from '../../server/post-match.mjs';
import { MatchResultsScene } from './MatchResultsScene';
import { ProgramTransition, useProgramTransition } from './ProgramTransition';
import { matchRuleDefaults } from '../../shared/match-rules.mjs';
import { observeProgramPerformance } from '../hud/diagnostic-observer';
import { useAccount } from '../state/account';
import { ListenInOutput } from '../listen-in/ListenInOutput';
import { ChatOutput } from '../listen-in/ChatOutput';
import { ClutchPlayers } from './ClutchPlayers';
import { useProgramPreviewReady } from '../app/useProgramPreviewReady';

const noSubscription = () => () => {};

export function Overlay({ preview = false }: { preview?: boolean }) {
  const account = useAccount();
  useProgramPreviewReady(preview);
  return account?.deviceRole === 'replay' || new URLSearchParams(location.search).get('layer') === 'replay'
    ? <ReplayOverlay /> : <FullOverlay preview={preview} />;
}

function ReplayOverlay() {
  const s = useSettings(), m = useMatch(), status = useStatus();
  const host = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const node = host.current!;
    const observer = new ResizeObserver(() => setScale(Math.min(node.clientWidth / 1920, node.clientHeight / 1080)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const logo = s.canvas?.nodes?.['scoreboard.emblem']?.asset || '/assets/marks/fluent-tight.svg';
  return <div ref={host} className="overlay-viewport replay-overlay" data-motion={s.broadcast.motion}>
    {status.connected && m.map !== 'unknown' && <div className="overlay-stage" style={{
      ...layoutVariables(), width: 1920, height: 1080, transform: `translate(-50%,-50%) scale(${scale})`,
      '--offset': `${s.output.safeArea - 28}px`, '--ct': s.broadcast.ctColor, '--t': s.broadcast.tColor,
    } as React.CSSProperties}>
      <div className="game-information"><Scoreboard roundBannerVisible={false} /></div>
      <img className="replay-event-logo" src={logo} alt="" />
      {s.visible.focus && <div className="focus-information"><FocusCard replay /></div>}
    </div>}
  </div>;
}

function FullOverlay({ preview = false }: { preview?: boolean }) {
  const s = useSettings(),
    m = useMatch(),
    status = useStatus(),
    connected = useConnection(),
    teams = useTeams();
  const hasGsiRules = useMemo(() => JSON.stringify([s.logic, s.canvas?.nodes]).includes('"kind":"gsi"'), [s.logic, s.canvas]);
  const raw = useSyncExternalStore(hasGsiRules ? gsiStore.subscribe : noSubscription, gsiStore.get);
  const host = useRef<HTMLDivElement>(null),
    [scale, setScale] = useState(1);
  const params = new URLSearchParams(location.search);
  const editor = location.pathname === '/preview' && params.get('editor') === '1';
  const standalone = params.get('scene') === 'veto';
  const layer = standalone ? 'veto' : params.get('layer') || 'all';
  const radarOnly = location.pathname === '/overlay' && layer === 'radar';
  const program = useProgramTransition(s.broadcast.scene, s.broadcast.transition, s.broadcast.motion, !editor && !standalone && layer === 'all');
  const onAir = standalone ? 'veto' : program.scene;
  const effective = onAir === s.broadcast.scene ? s : { ...s, broadcast: { ...s.broadcast, scene: onAir } };
  useEffect(() => {
    if (!preview && !standalone && ['all', 'radar', 'hud'].includes(layer)) return observeProgramPerformance();
  }, [preview, standalone, layer]);
  useCanvasRuntime(host, s.canvas);
  useEffect(() => {
    if (location.pathname !== "/preview" || new URLSearchParams(location.search).get("editor") !== "1") return;
    let scene = "game", tick = 0;
    // 每次生成模拟帧时读取最新草稿，再由同一帧派生 GSI，供预览与画布规则使用。
    function frame() {
      const current = settingsStore.get();
      const scenario = scene === "pause" ? "pause" : scene === "technical" ? "technical" : scene === "round" ? "round" : "normal";
      const simulated = (scene === 'results' ? demoResultsFrame(++tick, current) : demoFrame(++tick, scenario, current.teams)) as Match;
      if (scene === 'overtime') {
        const half = current.matchRules.regulationHalf || matchRuleDefaults.regulationHalf;
        Object.assign(simulated, { round: half * 2 + 1, roundIndex: half * 2,
          mapPhase: 'live', phase: 'freezetime', roundState: 'freezetime',
          countdown: Math.min(5, current.broadcast.overtimeIntroSeconds), score: { CT: half, T: half } });
      }
      setEditorPreview({ match: simulated, gsi: gsiFromMatch(simulated), status: { connected: true, mode: 'demo' } });
    }
    function change(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== window.parent) return;
      if (event.data?.type !== "fluent-canvas-draft") return;
      scene = event.data.scene || "game";
      const current = settingsStore.get();
      setEditorPreview({ settings: {
        ...(event.data.configuration || {}),
        canvas: event.data.canvas,
        ...(scene === "veto" ? { visible: { ...current.visible, ...event.data.configuration?.visible, announcement: true } } : {}),
        broadcast: { ...current.broadcast, ...event.data.configuration?.broadcast, scene: stockProgramScenes.some(entry => entry.id === scene) || isCustomProgramScene(scene) ? scene : 'game', motion: 'off' },
        announcement: { ...current.announcement, visible: scene === "announcement" },
      }, status: { connected: true, mode: "demo" } });
      frame();
    }
    window.addEventListener("message", change);
    setEditorPreview({ settings: { broadcast: { ...s.broadcast, motion: "off" } }, status: { connected: true, mode: "demo" } });
    frame();
    const timer = setInterval(frame, 100);
    window.parent.postMessage({ type: "fluent-canvas-ready" }, location.origin);
    return () => { clearInterval(timer); window.removeEventListener("message", change); };
  }, []);
  useEffect(() => {
    if (radarOnly) return;
    const node = host.current!;
    const observer = new ResizeObserver(() =>
      setScale(Math.min(node.clientWidth / 1920, node.clientHeight / 1080)),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [radarOnly]);
  const logicContext = createCanvasLogicContext({ settings: effective, match: m, gsi: raw, connected, status, layer });
  // 场景可见性跟随转场当前播出的场景。独立 BP 源在规则允许时只显示 BP 组件。
  const visible = (id: string) => standalone ? id === 'bp' && resolveNodeVisibility(id, logicContext) : resolveNodeVisibility(id, logicContext);
  if (radarOnly) {
    return (
      <div className="overlay-viewport radar-viewport" data-motion={s.broadcast.motion}>
        <StandaloneRadar visible={visible('radar.image')} />
      </div>
    );
  }
  const running = connected && status.connected && m.players.length > 0,
    timeout = logicContext.state.timeout,
    game = onAir === 'game';
  const adaptivePlayers = !editor && !standalone && (s.broadcast.clutch1vN || s.broadcast.duel1v1);
  const timeoutSide = logicContext.state.pauseSideCT ? "CT" : logicContext.state.pauseSideT ? "T" : null;
  return (
    <div
      ref={host}
      className={`overlay-viewport ${preview ? "with-backdrop" : ""}`}
      data-motion={s.broadcast.motion}
    >
      {preview && <div className="preview-backdrop" />}
      {/* Browser workbench does not play music or acquire media output leases. */}
      <div
        className="overlay-stage"
        style={
          {
            ...layoutVariables(),
            width: 1920,
            height: 1080,
            transform: `translate(-50%,-50%) scale(${scale})`,
            "--offset": `${s.output.safeArea - 28}px`,
            "--ct": s.broadcast.ctColor,
            "--t": s.broadcast.tColor,
          } as React.CSSProperties
        }
      >
        <CustomCanvasElements canvas={s.canvas} scene={onAir} standalone={standalone} />
        {!editor && !standalone && ['all', 'hud'].includes(layer) && <ListenInOutput preview={preview} />}
        {!editor && !standalone && ['all', 'hud'].includes(layer) && <ChatOutput />}
        {visible('radar') && (
          <ErrorBoundary name="Radar">
            <Radar />
          </ErrorBoundary>
        )}
        <Presence visible={['scoreboard', 'series', 'rosterLeft', 'rosterRight', 'round'].some(visible)} className="game-information">
          {/* {show("killfeed") && s.visible.killfeed && running && (
            <ErrorBoundary name="Killfeed">
              <Killfeed />
            </ErrorBoundary>
          )} */}
          {visible('scoreboard') && (
            <ErrorBoundary name="Scoreboard">
              <Scoreboard roundBannerVisible={visible('round') && !!m.winner} />
            </ErrorBoundary>
          )}
          <RoundBanner visible={visible('round')}/>
          {visible('series') && (
            <ErrorBoundary name="Map series">
              <SeriesBar />
            </ErrorBoundary>
          )}
          {!adaptivePlayers && (visible('rosterLeft') || visible('rosterRight')) && (
            <ErrorBoundary name="Players">
              {visible('rosterLeft') && <Roster team={teams.A} align="left" />}
              {visible('rosterRight') && <Roster team={teams.B} align="right" />}
            </ErrorBoundary>
          )}
        </Presence>
        {adaptivePlayers && (visible('rosterLeft') || visible('rosterRight') || visible('focus') || (logicContext.state.visibleFocus && logicContext.state.layerFocus && running)) && <ErrorBoundary name="Clutch layouts"><ClutchPlayers left={visible('rosterLeft')} right={visible('rosterRight')} focus={visible('focus')}/></ErrorBoundary>}
        {!adaptivePlayers && (visible('focus') || (logicContext.state.visibleFocus && logicContext.state.layerFocus && running)) && (
          <Presence
            visible={visible('focus')}
            className="focus-information"
            keepMounted
          >
            <ErrorBoundary name="Player POV">
              <FocusCard />
            </ErrorBoundary>
          </Presence>
        )}
        <>
            <Presence
              visible={visible('timeout')}
              className="timeout-shell"
            >
              <ErrorBoundary name="Timeout">
                <TimeoutBoard side={timeoutSide} technical={logicContext.state.technical} countdown={m.countdown} clockAt={m.clockAt} />
              </ErrorBoundary>
            </Presence>
            <Presence visible={visible('presentation')} className="presentation-shell">
              <PresentationScene />
            </Presence>
            <Presence visible={visible('bp')} className="bp-shell">
              <MapVetoScene />
            </Presence>
            {(layer === 'all' || layer === 'announcement') && visible('results') && <MatchResultsScene settings={effective} match={m} />}
            <Announcement visible={visible('announcement')}/>
            {visible('watermark') && <img
              className="broadcast-watermark"
              src="/assets/marks/fluent-tight.svg"
              alt="Fluent Observer"
            />}
        </>
        {
          <ErrorBoundary name="Sponsors">
            <SponsorBanner visible={visible('sponsor')}/>
          </ErrorBoundary>
        }
        {preview && !running && game && !timeout && (
          <div className="waiting-state">
            <b>READY WHEN YOU ARE.</b>
            <span>
              {connected
                ? "等待游戏数据 · 可在控制台开启模拟对局"
                : "正在连接本地数据服务…"}
            </span>
          </div>
        )}
        {preview && status.mode === "demo" && (
          <div className="demo-watermark">
            SIMULATED MATCH · NOT LIVE GAME DATA
          </div>
        )}
        <ProgramTransition cover={program.cover} />
      </div>
    </div>
  );
}
