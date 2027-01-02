import { useEffect, useEffectEvent, useRef, useState } from "react";
import { RadarEngine, type StandaloneRadarOptions } from "../radar/engine";
import { diagnosticsRadar, matchStore, observeDiagnostics, settingsStore, useSettings } from "../state/store";
import type { Match, Settings } from "../types";

export type RadarFeed = {
  match: Match;
  settings: {
    radar: Omit<Settings["radar"], "size">;
    broadcast: Pick<Settings["broadcast"], "motion" | "ctColor" | "tColor">;
  };
};

export function Radar({ standalone, feed }: { standalone?: StandaloneRadarOptions; feed?: RadarFeed }) {
  const host = useRef<HTMLDivElement>(null);
  const settings = useSettings();
  const externalFeed = feed !== undefined;
  const readFeed = useEffectEvent(() => feed);
  const updateFeed = useRef<(value: RadarFeed) => void>(null);
  const updateStandalone = useRef<(value: StandaloneRadarOptions | undefined) => void>(null);
  const standaloneOptions = useRef(standalone);
  const [failed, setFailed] = useState(false);
  const [restart, setRestart] = useState(0);
  const [mainThread, setMainThread] = useState(false);
  const recoveryAttempts = useRef(0);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-label", "原生 CS2 战术雷达");
    node.append(canvas);
    let worker: Worker | undefined,
      engine: RadarEngine | undefined,
      lastStats = performance.now();
    let active = true,
      presented = 0,
      lastPresentedAt = performance.now();
    let measure = false;
    const offDiagnostics = observeDiagnostics(value => { measure = value; });
    const record = (stats: any) => {
      if (measure) diagnosticsRadar.drawMs = stats.drawMs;
      window.__radarStats = stats;
      lastStats = performance.now();
      recoveryAttempts.current = 0;
      if (window.parent !== window)
        window.parent.postMessage(
          { type: "fluent-radar-stats", stats },
          location.origin,
        );
    };
    const threaded =
      !mainThread &&
      typeof OffscreenCanvas === "function" &&
      !new URLSearchParams(location.search).has("mainthread");
    const recover = () => {
      lastStats = performance.now();
      if (++recoveryAttempts.current <= 3) setRestart((n) => n + 1);
      else setFailed(true);
    };
    try {
      if (threaded) {
        const presenter = canvas.getContext("bitmaprenderer");
        const fallback = presenter
          ? null
          : canvas.getContext("2d", { alpha: true });
        worker = new Worker(
          new URL("../radar/radar.worker.ts", import.meta.url),
          { type: "module" },
        );
        worker.onerror = (event) => {
          if (externalFeed) {
            event.preventDefault();
            setMainThread(true);
          } else recover();
        };
        // 处理位图后释放资源并确认消费，让 Worker 可以交付下一帧。用主线程的呈现次数计算帧率。
        worker.onmessage = (e) => {
          if (e.data.type === "bitmap") {
            const bitmap = e.data.payload as ImageBitmap;
            try {
              if (active) {
                if (presenter) presenter.transferFromImageBitmap(bitmap);
                else if (fallback) {
                  fallback.clearRect(0, 0, canvas.width, canvas.height);
                  fallback.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                }
                presented++;
                if (measure) diagnosticsRadar.frames++;
              }
            } finally {
              bitmap.close();
              worker?.postMessage({ type: "presented" });
            }
          }
          if (e.data.type === "stats") {
            const now = performance.now();
            record({
              ...e.data.payload,
              mode: "worker",
              fps: Math.round((presented * 1000) / (now - lastPresentedAt)),
              presentation: presenter ? "bitmaprenderer" : "2d",
            });
            presented = 0;
            lastPresentedAt = now;
          }
        };
        worker.postMessage({
          type: "init",
          payload: { width: canvas.width, height: canvas.height },
        });
      } else {
        engine = new RadarEngine(canvas);
        engine.start((stats) => record({ ...stats, mode: "fallback" }), () => {
          if (measure) diagnosticsRadar.frames++;
        });
      }
    } catch {
      if (threaded && externalFeed) setMainThread(true);
      else setFailed(true);
    }
    const frame = (value: Match) => {
      if (worker) {
        const { _program, finishedMap, results, ...motion } = value as Match & { _program?: unknown };
        worker.postMessage({ type: "frame", payload: motion });
      }
      engine?.update(value);
    };
    const config = (value: Settings) => {
      worker?.postMessage({ type: "settings", payload: { radar: value.radar, broadcast: value.broadcast } });
      if (engine) engine.settings = value;
    };
    let lastSettings = "";
    let lastMatch: Match | undefined;
    // 外部源只补充雷达相关设置，并按接收时间、地图和回合识别新帧，避免重复送入插值引擎。
    updateFeed.current = ({ match, settings }) => {
      const signature = JSON.stringify(settings);
      if (signature !== lastSettings) {
        const defaults = settingsStore.get();
        config({
          ...defaults,
          radar: { ...defaults.radar, ...settings.radar },
          broadcast: { ...defaults.broadcast, ...settings.broadcast },
        });
        lastSettings = signature;
      }
      if (match.receivedAt !== lastMatch?.receivedAt || match.map !== lastMatch?.map || match.round !== lastMatch?.round) {
        frame(match);
        lastMatch = match;
      }
    };
    updateStandalone.current = (value) => {
      if (value) worker?.postMessage({ type: "standalone", payload: value });
      if (engine) engine.standalone = value;
    };
    updateStandalone.current(standaloneOptions.current);
    const resize = () => {
      const cssSide = node.getBoundingClientRect().width;
      const side = Math.min(
        1600,
        Math.ceil(cssSide * devicePixelRatio),
      );
      worker?.postMessage({ type: "resize", payload: { side, cssSide } });
      if (worker) {
        if (canvas.width !== side) canvas.width = side;
        if (canvas.height !== side) canvas.height = side;
      }
      engine?.resize(side, cssSide);
    };
    const visibility = () => {
      lastStats = performance.now();
      const visible = document.visibilityState === "visible";
      lastPresentedAt = performance.now();
      presented = 0;
      worker?.postMessage({ type: "visibility", payload: visible });
      if (engine) engine.suspended = !visible;
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    const initialFeed = readFeed();
    if (initialFeed) updateFeed.current(initialFeed);
    else {
      frame(matchStore.get());
      config(settingsStore.get());
    }
    const offFrame = externalFeed ? undefined : matchStore.subscribe(() => frame(matchStore.get()));
    const offSettings = externalFeed ? undefined : settingsStore.subscribe(() => config(settingsStore.get()));
    let resizeFrame = 0;
    const scheduleResize = () => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(resize);
    };
    const observer = new ResizeObserver(scheduleResize);
    observer.observe(node);
    const viewport = node.closest(".overlay-viewport");
    if (viewport) observer.observe(viewport);
    window.addEventListener("resize", scheduleResize);
    let resolution: MediaQueryList | undefined;
    // 分辨率查询绑定当前像素比，变化后需重建监听，才能继续跟踪跨显示器移动。
    function watchResolution() {
      resolution = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      resolution.addEventListener("change", resolutionChanged, { once: true });
    }
    function resolutionChanged() {
      watchResolution();
      scheduleResize();
    }
    if (standaloneOptions.current) watchResolution();
    scheduleResize();
    // A stalled worker is replaced without refreshing any other HUD module.
    const watchdog = setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        performance.now() - lastStats > 8000
      ) {
        if (threaded && externalFeed) setMainThread(true);
        else recover();
      }
    }, 3000);
    return () => {
      active = false;
      updateFeed.current = null;
      updateStandalone.current = null;
      offDiagnostics();
      if (measure) diagnosticsRadar.drawMs = null;
      offFrame?.();
      offSettings?.();
      observer.disconnect();
      cancelAnimationFrame(resizeFrame);
      resolution?.removeEventListener("change", resolutionChanged);
      window.removeEventListener("resize", scheduleResize);
      document.removeEventListener("visibilitychange", visibility);
      clearInterval(watchdog);
      worker?.postMessage({ type: "dispose" });
      worker?.terminate();
      engine?.destroy();
      canvas.remove();
    };
  }, [restart, externalFeed, mainThread]);
  useEffect(() => {
    if (feed) updateFeed.current?.(feed);
  }, [feed]);
  useEffect(() => {
    standaloneOptions.current = standalone;
    updateStandalone.current?.(standalone);
  }, [standalone]);
  return (
    <section className="radar-module" style={standalone ? undefined : { width: settings.radar.size }}>
      <div ref={host} className="radar-canvas" />
      {failed && (
        <button
          className="radar-retry"
          onClick={() => {
            setFailed(false);
            setRestart((n) => n + 1);
          }}
        >
          重新启动雷达
        </button>
      )}
    </section>
  );
}
