import { useEffect, useRef, useState } from "react";
import { layoutVariables } from "../../shared/layout.mjs";
import { Presence } from "../hud/motion";
import {
  useConnection,
  useMatch,
  useSettings,
  useStatus,
  useTeams,
} from "../state/store";
import "../styles/overlay.css";
import { Announcement } from "./Announcement";
import { ErrorBoundary } from "./ErrorBoundary";
import { FocusCard } from "./FocusCard";
import { Killfeed } from "./Killfeed";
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
import { setEditorPreview, settingsStore, setEditorScene } from "../state/store";
import "../styles/canvas-runtime.css";
import { CustomCanvasElements } from "../hud/CustomCanvasElements";
import { isVisible, layerBit, programFor } from '../hud/program';
import { MediaController } from '../hud/MediaController';
import { isCustomProgramScene, stockProgramScenes } from '../../shared/program-scenes.mjs';
import { MatchResultsScene } from './MatchResultsScene';
import { ProgramTransition, useProgramTransition } from './ProgramTransition';
import { observeProgramPerformance } from '../hud/diagnostic-observer';
import { useAccount } from '../state/account';
import { ListenInOutput } from '../listen-in/ListenInOutput';
import { ChatOutput } from '../listen-in/ChatOutput';
import { ClutchPlayers } from './ClutchPlayers';
import { useProgramPreviewReady } from '../app/useProgramPreviewReady';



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
  const computed = programFor(m);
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
    let scene = "game";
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
      setEditorScene(scene);
    }
    window.addEventListener("message", change);
    setEditorPreview({ settings: { broadcast: { ...s.broadcast, motion: "off" } }, status: { connected: true, mode: "demo" } });
    setEditorScene(scene);

    window.parent.postMessage({ type: "fluent-canvas-ready" }, location.origin);
    return () => { window.removeEventListener("message", change); };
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
  const state = computed?.state;
  const visible = (id: string) => (!standalone || id === 'bp') && isVisible(computed, id, layer, standalone ? undefined : onAir);
  if (radarOnly) {
    return (
      <div className="overlay-viewport radar-viewport" data-motion={s.broadcast.motion}>
        <StandaloneRadar visible={visible('radar.image')} />
      </div>
    );
  }
  const running = connected && state?.running, timeout = state?.timeout, game = onAir === 'game';
  const adaptivePlayers = !editor && !standalone && (s.broadcast.clutch1vN || s.broadcast.duel1v1);
  const timeoutSide = state?.pauseSideCT ? "CT" : state?.pauseSideT ? "T" : null;
  return (
    <div
      ref={host}
      className={`overlay-viewport ${preview ? "with-backdrop" : ""}`}
      data-motion={s.broadcast.motion}
    >
      {preview && <div className="preview-backdrop" />}
      {!preview && !editor && !standalone && <MediaController layer={layer} />}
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
        {s.visible.killfeed && !!((state?.layerKillfeed ?? 0) & layerBit(layer)) && visible('killfeed') && (
          <ErrorBoundary name="Killfeed">
            <Killfeed editor={editor} />
          </ErrorBoundary>
        )}
        <Presence visible={['scoreboard', 'series', 'rosterLeft', 'rosterRight', 'round'].some(visible)} className="game-information">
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
        {adaptivePlayers && (visible('rosterLeft') || visible('rosterRight') || visible('focus') || (state?.visibleFocus && !!(state.layerFocus & layerBit(layer)) && running)) && <ErrorBoundary name="Clutch layouts"><ClutchPlayers left={visible('rosterLeft')} right={visible('rosterRight')} focus={visible('focus')}/></ErrorBoundary>}
        {!adaptivePlayers && (visible('focus') || (state?.visibleFocus && !!(state.layerFocus & layerBit(layer)) && running)) && (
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
                <TimeoutBoard side={timeoutSide} technical={!!state?.technical} countdown={m.countdown} clockAt={m.clockAt} />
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
