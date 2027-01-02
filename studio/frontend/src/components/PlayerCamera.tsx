import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cameraEmbedUrl } from "../../shared/camera.mjs";
import {
  trustedCameraMessage,
  vdoCameraApi,
  vdoVideoEvidence,
} from "../../shared/camera-stream-state.mjs";
import "../styles/player-camera.css";

declare global {
  interface Window {
    fluentOutput?: {
      isVisible(): boolean;
      onVisibility(fn: (visible: boolean) => void): () => void;
    };
  }
}

export const PlayerCamera = memo(function PlayerCamera({
  source,
  avatar,
  name,
  steamId,
  revision = 0,
  onState,
  selected = true,
  showAvatar = true,
}: {
  source: string;
  avatar: string;
  name: string;
  steamId: string;
  revision?: number;
  onState?: (state: "avatar" | "connecting" | "ready" | "failed") => void;
  selected?: boolean;
  showAvatar?: boolean;
}) {
  let url = "";
  try {
    url = cameraEmbedUrl(source);
  } catch {
    /* Invalid drafts show the avatar. */
  }
  const key = `${steamId}:${url}:${revision}`;
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [visible, setVisible] = useState(
    () =>
      document.visibilityState !== "hidden" &&
      window.fluentOutput?.isVisible() !== false,
  );
  const [loaded, setLoaded] = useState("");
  const [failed, setFailed] = useState("");
  const [videoReady, setVideoReady] = useState("");
  useEffect(() => {
    const change = () => {
      const next =
        document.visibilityState !== "hidden" &&
        window.fluentOutput?.isVisible() !== false;
      if (!next) {
        setLoaded("");
        setFailed("");
        setVideoReady("");
      }
      setVisible(next);
    };
    document.addEventListener("visibilitychange", change);
    const unsubscribe = window.fluentOutput?.onVisibility(change);
    return () => {
      document.removeEventListener("visibilitychange", change);
      unsubscribe?.();
    };
  }, []);
  useLayoutEffect(() => {
    const element = host.current!;
    const resize = () => {
      // Keep the embedded webpage at 16:9 and crop the small excess around the
      // existing HUD rectangle instead of stretching it or leaving black bars.
      if (!element.clientWidth || !element.clientHeight) return;
      const width = Math.max(
        element.clientWidth,
        (element.clientHeight * 16) / 9,
      );
      const height = (width * 9) / 16;
      setSize((old) =>
        old.width === width && old.height === height ? old : { width, height },
      );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    return () => observer.disconnect();
  }, []);
  const active = visible && !!url;
  useLayoutEffect(() => {
    setLoaded("");
    setFailed("");
    setVideoReady("");
  }, [key, active]);
  const api = vdoCameraApi(url);
  const ready =
    active && loaded === key && failed !== key && (!api || videoReady === key);
  useEffect(() => {
    const provider = vdoCameraApi(url);
    if (!active || !provider) return;
    let lastVideo = 0;
    // VDO 页面加载完仍可能没有视频。持续检查解码信号，信号中断时回退到占位画面。
    const poll = () => {
      frame.current?.contentWindow?.postMessage(
        { getStats: true, cib: "fluent-camera-video" },
        provider.origin,
      );
      if (lastVideo && performance.now() - lastVideo > 4000) {
        setVideoReady("");
        setFailed(key);
      }
    };
    const message = (event: MessageEvent) => {
      if (
        !trustedCameraMessage(
          event,
          frame.current?.contentWindow,
          provider.origin,
        )
      )
        return;
      if (event.data.cib && event.data.cib !== "fluent-camera-video") return;
      const evidence = vdoVideoEvidence(event.data, provider.streamId);
      if (evidence === "video") {
        lastVideo = performance.now();
        setVideoReady(key);
        setFailed("");
      } else if (evidence === "disconnected") {
        lastVideo = 0;
        setVideoReady("");
        setFailed(key);
      }
    };
    window.addEventListener("message", message);
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("message", message);
    };
  }, [url, key, active]);
  useEffect(() => {
    if (!active || ready) return;
    const timer = window.setTimeout(() => setFailed(key), 15000);
    return () => window.clearTimeout(timer);
  }, [active, ready, key]);
  useEffect(() => {
    onState?.(
      !url
        ? "avatar"
        : ready
          ? "ready"
          : failed === key
            ? "failed"
            : "connecting",
    );
  }, [url, ready, failed, key, onState]);
  // Selection only changes compositing. The match deck keeps all receivers
  // connected, while a hidden browser/native output releases them together.
  return (
    <div
      ref={host}
      className="camera-view"
      data-steamid={steamId}
      data-selected={selected}
      data-camera-state={
        !url
          ? "avatar"
          : ready
            ? "ready"
            : failed === key
              ? "failed"
              : "connecting"
      }
    >
      {showAvatar && (
        <img
          className="camera-view-avatar"
          src={avatar}
          alt=""
          style={{ visibility: ready ? "hidden" : "visible" }}
        />
      )}
      {active && (
        <iframe
          ref={frame}
          key={key}
          className="camera-view-frame"
          src={url}
          title={`${name} · 选手摄像头`}
          allow="autoplay; fullscreen; picture-in-picture"
          sandbox="allow-scripts allow-same-origin allow-presentation"
          referrerPolicy="no-referrer"
          tabIndex={-1}
          style={{
            // Keep VDO's receiver rendering while waiting for decoded-video
            // evidence, like the deck's preloaded receivers. Only compositing
            // changes; no video settings or receiver connections are changed.
            visibility: api || ready ? "visible" : "hidden",
            opacity: api && !ready ? 0 : undefined,
            ...(size.width ? size : {}),
          }}
          onLoad={() => {
            setLoaded(key);
            setFailed("");
          }}
          onError={() => {
            setLoaded("");
            setFailed(key);
          }}
        />
      )}
    </div>
  );
});
