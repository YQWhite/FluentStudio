import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type RefCallback,
} from "react";
import { flushSync } from "react-dom";
import "../styles/program-transition.css";

export type ProgramTransitionConfig = {
  style: "stinger" | "fade" | "cut";
  durationMs: number;
  color: string;
  accent: string;
  logo: string;
};

type Motion = "full" | "reduced" | "off";
type Cover = {
  id: number;
  duration: number;
  config: ProgramTransitionConfig;
};
type Pass = {
  cover: Cover;
  node: HTMLDivElement | null;
  frame: number;
  time: number | null;
  coveredAt: number;
  coverage: number;
  edge: "leading" | "trailing";
  phase: "closing" | "holding" | "covered" | "opening";
};

const brandMark = "/assets/marks/fluent-tight.svg";
const reducedDuration = 240;
const coverRefs = new WeakMap<Cover, RefCallback<HTMLDivElement>>();
const motionQuery = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)");
const prefersReduced = () => motionQuery()?.matches ?? false;
const noPreference = () => false;
function subscribeToMotion(change: () => void) {
  const query = motionQuery();
  query?.addEventListener("change", change);
  return () => query?.removeEventListener("change", change);
}

function paint(pass: Pass) {
  const { node, coverage, edge } = pass;
  if (!node) return;
  const eased = coverage * coverage * (3 - 2 * coverage);
  node.style.setProperty("--pt-coverage", String(eased));
  if (pass.cover.config.style === "stinger") {
    node.style.setProperty(
      "--pt-leading",
      edge === "leading" ? `${126 * eased - 2}%` : "124%",
    );
    node.style.setProperty(
      "--pt-trailing",
      edge === "trailing" ? `${124 - 126 * eased}%` : "-2%",
    );
  }
}

/** Pass enabled=false for editor previews and isolated sources. */
export function useProgramTransition<Scene extends string>(
  scene: Scene,
  config: ProgramTransitionConfig,
  motion: Motion,
  enabled: boolean,
): { scene: Scene; cover: Cover | null } {
  const systemReduced = useSyncExternalStore(
    subscribeToMotion,
    prefersReduced,
    noPreference,
  );
  const reduced = systemReduced || motion === "reduced";
  const { style, durationMs, color, accent, logo } = config;
  const bypass =
    !enabled || motion === "off" || style === "cut" || durationMs <= 0;
  const [displayed, setDisplayed] = useState(scene);
  const [cover, setCover] = useState<Cover | null>(null);
  const latest = useRef(scene);
  const active = useRef<Pass | null>(null);
  const sequence = useRef(0);

  useEffect(() => {
    if (bypass || reduced || style !== "stinger") return;
    const mark = new Image();
    mark.src = logo.trim() || brandMark;
  }, [bypass, reduced, style, logo]);

  useLayoutEffect(
    () => () => {
      if (active.current) cancelAnimationFrame(active.current.frame);
      active.current = null;
    },
    [],
  );

  useLayoutEffect(() => {
    latest.current = scene;
    const running = active.current;
    // A newly restrictive preference takes effect even during a pass.
    if (
      bypass ||
      (reduced &&
        running &&
        (running.cover.config.style === "stinger" ||
          running.cover.duration > reducedDuration))
    ) {
      if (running) cancelAnimationFrame(running.frame);
      active.current = null;
      setCover(null);
      setDisplayed(scene);
      return;
    }
    if (scene === displayed) return;
    // 连续切换复用当前遮罩。完全遮挡时可更新场景，揭幕中收到新请求则先重新遮住画面。
    if (running) {
      if (running.phase === "covered") setDisplayed(scene);
      if (running.phase === "opening") {
        running.phase = "closing";
        running.time = null;
      }
      return;
    }

    const requested = Number.isFinite(durationMs) ? durationMs : 700;
    const next: Cover = {
      id: ++sequence.current,
      duration: reduced ? Math.min(requested, reducedDuration) : requested,
      config: {
        style: reduced ? "fade" : style,
        durationMs,
        color,
        accent,
        logo,
      },
    };
    const pass: Pass = {
      cover: next,
      node: null,
      frame: 0,
      time: null,
      coveredAt: 0,
      coverage: 0,
      edge: "leading",
      phase: "closing",
    };
    const sweep = next.duration * 0.4;
    const halfHold = next.duration * 0.1;
    coverRefs.set(next, (node) => {
      pass.node = node;
      paint(pass);
    });
    active.current = pass;
    setCover(next);

    function advance(time: number) {
      if (active.current !== pass) return;
      const elapsed = pass.time === null ? 0 : time - pass.time;
      pass.time = time;
      if (pass.phase === "closing") {
        pass.coverage = Math.min(1, pass.coverage + elapsed / sweep);
        paint(pass);
        if (pass.coverage === 1) {
          pass.phase = "holding";
          pass.coveredAt = time;
        }
      } else if (pass.phase === "holding") {
        if (time - pass.coveredAt >= halfHold) {
          pass.phase = "covered";
          pass.coveredAt = time;
          // Commit under the opaque frame, before the clock can start the reveal.
          flushSync(() => setDisplayed(latest.current));
        }
      } else if (pass.phase === "covered") {
        if (time - pass.coveredAt >= halfHold) {
          pass.phase = "opening";
          pass.edge = "trailing";
        }
      } else {
        pass.coverage = Math.max(0, pass.coverage - elapsed / sweep);
        paint(pass);
        if (pass.coverage === 0) {
          active.current = null;
          setCover(null);
          return;
        }
      }
      if (active.current === pass) pass.frame = requestAnimationFrame(advance);
    }

    pass.frame = requestAnimationFrame(advance);
  }, [
    scene,
    displayed,
    bypass,
    reduced,
    style,
    durationMs,
    color,
    accent,
    logo,
  ]);

  return bypass ? { scene, cover: null } : { scene: displayed, cover };
}

export function ProgramTransition({ cover }: { cover: Cover | null }) {
  if (!cover || cover.config.style === "cut") return null;
  const { config } = cover;
  return (
    <div
      key={cover.id}
      ref={coverRefs.get(cover)}
      className="program-transition"
      data-style={config.style}
      aria-hidden="true"
      style={
        {
          "--pt-color": config.color.trim() || "#15201d",
          "--pt-accent": config.accent.trim() || "#c8e35a",
        } as CSSProperties
      }
    >
      {config.style === "stinger" && (
        <>
          <div className="program-transition__slash" />
          <div className="program-transition__frame" />
          <span className="program-transition__tag">FLUENT STUDIO</span>
          <span className="program-transition__tag program-transition__tag--end">
            PROGRAM / LIVE
          </span>
          <div className="program-transition__lockup">
            <div className="program-transition__iris">
              <img
                src={config.logo.trim() || brandMark}
                alt=""
                draggable={false}
                onError={(event) => {
                  if (event.currentTarget.getAttribute("src") !== brandMark) {
                    event.currentTarget.src = brandMark;
                  }
                }}
              />
            </div>
            <span className="program-transition__wordmark">FLUENT</span>
          </div>
        </>
      )}
    </div>
  );
}
