import { SliderControl } from '../design/SliderControl';
import { LazyMotion, domAnimation } from 'motion/react';
import { useEffect, useRef, useState } from "react";
import { Settings2, X } from "lucide-react";
import { ErrorBoundary } from "./ErrorBoundary";
import { Radar } from "./Radar";
import type { StandaloneRadarOptions } from "../radar/engine";

async function saveRadar(options: StandaloneRadarOptions) {
  const response = await fetch("/api/director-radar", {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(options),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "地图设置保存失败");
}

const storageKey = "fluent.standalone-radar";
const playerRange = { min: 12, max: 42 };
const iconRange = { min: 10, max: 40 };
const defaults: StandaloneRadarOptions = {
  playerSize: 22,
  iconSize: 20,
  highlightHeldUtility: true,
  showTrajectories: false,
};

function readOptions(): StandaloneRadarOptions {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    const size = (value: unknown, fallback: number, { min, max }: typeof playerRange) =>
      typeof value === "number" && Number.isFinite(value)
        ? Math.max(min, Math.min(max, Math.round(value)))
        : fallback;
    return {
      playerSize: size(saved?.playerSize, defaults.playerSize, playerRange),
      iconSize: size(saved?.iconSize, defaults.iconSize, iconRange),
      highlightHeldUtility: saved?.highlightHeldUtility !== false,
      showTrajectories: saved?.showTrajectories === true,
    };
  } catch {
    return defaults;
  }
}

export function StandaloneRadar({ visible }: { visible: boolean }) {
  const [options, setOptions] = useState(readOptions);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  const queued = useRef<StandaloneRadarOptions | null>(null);

  useEffect(() => {
    let stopped = false;
    async function refresh() {
      if (saving.current) return;
      try {
        const response = await fetch("/api/director-radar", { cache: "no-store" });
        if (!response.ok) return;
        const { options } = await response.json() as { options: StandaloneRadarOptions | null };
        if (!stopped && !saving.current) setOptions(options || readOptions());
      } catch { /* Keep the last map options until the connection returns. */ }
    }
    void refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, []);

  // 先更新预览，再串行保存。滑块在写入期间产生的多次改动只保留最后一次。
  async function change(next: StandaloneRadarOptions) {
    setOptions(next);
    queued.current = next;
    if (saving.current) return;
    saving.current = true;
    setError("");
    try {
      while (queued.current) {
        const pending = queued.current;
        queued.current = null;
        await saveRadar(pending);
      }
      try { localStorage.removeItem(storageKey); } catch { /* Optional legacy storage. */ }
    } catch (issue) {
      queued.current = null;
      setError(issue instanceof Error ? issue.message : "地图设置保存失败");
    } finally { saving.current = false; }
  }

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      {visible && (
        <ErrorBoundary name="Radar">
          <Radar standalone={options} />
        </ErrorBoundary>
      )}
      <div className="standalone-radar-controls">
        <button
          ref={trigger}
          type="button"
          title="雷达设置"
          aria-label="雷达设置"
          aria-expanded={open}
          aria-controls="standalone-radar-settings"
          onClick={() => setOpen(!open)}
        >
          <Settings2 size={17} aria-hidden="true" />
        </button>
        <section id="standalone-radar-settings" aria-labelledby="standalone-radar-title" hidden={!open}>
          <div className="standalone-radar-settings-heading">
            <h2 id="standalone-radar-title">雷达设置</h2>
            <button ref={closeButton} type="button" aria-label="关闭雷达设置" onClick={close}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <label className="standalone-radar-range">
            <span>选手标记大小</span>
            <span className="standalone-radar-value">{options.playerSize} px</span>
            <LazyMotion features={domAnimation}><SliderControl
              type="range"
              aria-label="选手标记大小"
              value={options.playerSize}
              {...playerRange}
              onChange={(event) => void change({ ...options, playerSize: event.currentTarget.valueAsNumber })}
            /></LazyMotion>
          </label>
          <label className="standalone-radar-range">
            <span>图标大小</span>
            <span className="standalone-radar-value">{options.iconSize} px</span>
            <LazyMotion features={domAnimation}><SliderControl
              type="range"
              aria-label="图标大小"
              value={options.iconSize}
              {...iconRange}
              onChange={(event) => void change({ ...options, iconSize: event.currentTarget.valueAsNumber })}
            /></LazyMotion>
          </label>
          <label className="standalone-radar-toggle">
            <input
              type="checkbox"
              checked={options.highlightHeldUtility}
              onChange={(event) => void change({ ...options, highlightHeldUtility: event.currentTarget.checked })}
            />
            高亮手持道具
          </label>
          <label className="standalone-radar-toggle">
            <input
              type="checkbox"
              checked={options.showTrajectories}
              onChange={(event) => void change({ ...options, showTrajectories: event.currentTarget.checked })}
            />
            显示投掷物轨迹
          </label>
          {error && <p role="alert">{error}</p>}
        </section>
      </div>
    </>
  );
}
