import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, RotateCcw, X } from "lucide-react";
import "../styles/crop-dialog.css";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface CropResult {
  width: number;
  height: number;
  notice: string;
}
const presets = [
  "original",
  "free",
  "1:1",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
] as const;
const ratios: Record<string, number> = {
  "1:1": 1,
  "4:3": 4 / 3,
  "3:4": 3 / 4,
  "16:9": 16 / 9,
  "9:16": 9 / 16,
};
const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));

export default function CropDialog({
  file,
  label,
  onClose,
  onApply,
  initialAspect = "original",
  outputType = "image/png",
  maxOutputBytes = 1024 * 1024,
  maxDimension = 2048,
  lockAspect = false,
}: {
  file: File;
  label: string;
  onClose: () => void;
  onApply: (data: string, result: CropResult) => Promise<void>;
  initialAspect?: string;
  outputType?: "image/png" | "image/jpeg" | "image/webp";
  maxOutputBytes?: number;
  maxDimension?: number;
  lockAspect?: boolean;
}) {
  const [url, setUrl] = useState("");
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [crop, setCrop] = useState<Rect>({ x: 0, y: 0, width: 0, height: 0 });
  const [preset, setPreset] = useState<string>(initialAspect);
  const [snap, setSnap] = useState(true);
  const [snapped, setSnapped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const image = useRef<HTMLImageElement>(null),
    stage = useRef<HTMLDivElement>(null),
    dialog = useRef<HTMLElement>(null);
  const active = useRef<{
    id: number;
    mode: string;
    x: number;
    y: number;
    crop: Rect;
  } | null>(null);
  const closeLatest = useRef(onClose),
    busyLatest = useRef(busy);
  closeLatest.current = onClose;
  busyLatest.current = busy;
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!busyLatest.current) closeLatest.current();
      }
      if (event.key !== "Tab") return;
      const items = Array.from(
        dialog.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),select:not(:disabled),input:not(:disabled),[tabindex="0"]',
        ) || [],
      );
      const first = items[0],
        last = items.at(-1);
      if (!first) {
        event.preventDefault();
        return;
      }
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === dialog.current)
      ) {
        event.preventDefault();
        last?.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          document.activeElement === dialog.current)
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  const ratioFor = (value: string) =>
    value === "original" ? size.width / size.height : ratios[value] || 0;
  function choose(value: string) {
    setPreset(value);
    setSnapped("");
    if (!size.width || value === "free") return;
    const ratio =
      value === "original" ? size.width / size.height : ratios[value];
    const width = Math.min(size.width, size.height * ratio),
      height = width / ratio;
    setCrop({
      x: (size.width - width) / 2,
      y: (size.height - height) / 2,
      width,
      height,
    });
  }
  function begin(event: React.PointerEvent<HTMLDivElement>, mode: string) {
    if (busy || !size.width || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    active.current = {
      id: event.pointerId,
      mode,
      x: event.clientX,
      y: event.clientY,
      crop,
    };
    stage.current?.setPointerCapture(event.pointerId);
  }
  // 裁剪框使用原图像素。缩放时固定对角，并在图像边界内应用宽高比。
  function move(event: React.PointerEvent<HTMLDivElement>) {
    const drag = active.current,
      bounds = stage.current?.getBoundingClientRect();
    if (!drag || drag.id !== event.pointerId || !bounds?.width) return;
    const dx = ((event.clientX - drag.x) * size.width) / bounds.width;
    const dy = ((event.clientY - drag.y) * size.height) / bounds.height;
    if (drag.mode === "move") {
      setCrop({
        ...drag.crop,
        x: clamp(drag.crop.x + dx, 0, size.width - drag.crop.width),
        y: clamp(drag.crop.y + dy, 0, size.height - drag.crop.height),
      });
      return;
    }
    const east = drag.mode.includes("e"),
      south = drag.mode.includes("s");
    const anchorX = east ? drag.crop.x : drag.crop.x + drag.crop.width;
    const anchorY = south ? drag.crop.y : drag.crop.y + drag.crop.height;
    const maxWidth = east ? size.width - anchorX : anchorX,
      maxHeight = south ? size.height - anchorY : anchorY;
    let width = clamp(
      drag.crop.width + (east ? dx : -dx),
      Math.min(8, maxWidth),
      maxWidth,
    );
    let height = clamp(
      drag.crop.height + (south ? dy : -dy),
      Math.min(8, maxHeight),
      maxHeight,
    );
    let ratio = ratioFor(preset),
      snapName = "";
    if (!ratio && snap) {
      const candidate = Object.entries(ratios).find(
        ([, common]) => Math.abs(width / height - common) / common < 0.035,
      );
      if (candidate) {
        [snapName, ratio] = candidate;
      }
    }
    if (ratio) {
      width = Math.min(
        Math.max(width, height * ratio),
        maxWidth,
        maxHeight * ratio,
      );
      height = width / ratio;
    }
    setSnapped(snapName);
    setCrop({
      x: east ? anchorX : anchorX - width,
      y: south ? anchorY : anchorY - height,
      width,
      height,
    });
  }
  function keys(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!event.key.startsWith("Arrow") || busy) return;
    event.preventDefault();
    const step = event.shiftKey ? 10 : 1;
    const dx =
      event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0;
    const dy =
      event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
    if (event.altKey) {
      setCrop((current) => {
        const maxWidth = size.width - current.x, maxHeight = size.height - current.y;
        let width = clamp(current.width + dx, Math.min(8, maxWidth), maxWidth);
        let height = clamp(current.height + dy, Math.min(8, maxHeight), maxHeight);
        const ratio = ratioFor(preset);
        if (ratio) {
          width = Math.min(dx ? width : height * ratio, maxWidth, maxHeight * ratio);
          height = width / ratio;
        }
        return { ...current, width, height };
      });
      return;
    }
    setCrop((current) => ({
      ...current,
      x: clamp(current.x + dx, 0, size.width - current.width),
      y: clamp(current.y + dy, 0, size.height - current.height),
    }));
  }
  // 先按最长边限制尺寸。超出体积上限时，有损格式先降质量，PNG 则直接缩小尺寸。
  async function apply() {
    if (!image.current || !size.width || !crop.width || busy) return;
    setError("");
    setBusy(true);
    try {
      const scale = Math.min(1, maxDimension / Math.max(crop.width, crop.height));
      let width = Math.max(1, Math.round(crop.width * scale)),
        height = Math.max(1, Math.round(crop.height * scale));
      const canvas = document.createElement("canvas");
      let output: Blob | null = null;
      let quality = 0.88;
      for (let attempt = 0; attempt < 24; attempt++) {
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法创建图片，请重试");
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(
          image.current,
          crop.x,
          crop.y,
          crop.width,
          crop.height,
          0,
          0,
          width,
          height,
        );
        output = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, outputType, outputType === "image/png" ? undefined : quality),
        );
        if (!output) throw new Error("图片导出失败，请选择另一张图片");
        if (output.size <= maxOutputBytes) break;
        if (outputType !== "image/png" && quality > 0.48) quality = Math.max(0.45, quality - 0.1);
        else {
          width = Math.max(1, Math.floor(width * 0.82));
          height = Math.max(1, Math.floor(height * 0.82));
          quality = 0.82;
        }
      }
      if (!output || output.size > maxOutputBytes)
        throw new Error("图片内容过大，请缩小裁剪区域");
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("图片读取失败"));
        reader.readAsDataURL(output);
      });
      const transparency = outputType === "image/png" ? "，保留透明背景" : "";
      const notice =
        width < Math.round(crop.width) || height < Math.round(crop.height)
          ? `已按上传限制缩小为 ${width} × ${height}${transparency}。`
          : `已裁剪为 ${width} × ${height}${transparency}。`;
      await onApply(data, { width, height, notice });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "图片处理失败");
    } finally {
      setBusy(false);
    }
  }
  const displayWidth = size.width
    ? Math.min(760, size.width, (430 * size.width) / size.height)
    : 760;
  return createPortal(
    <div
      className="crop-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={dialog}
        className="crop-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="crop-title"
        tabIndex={-1}
      >
        <header>
          <div>
            <span>IMAGE CROP</span>
            <h2 id="crop-title">裁剪{label}</h2>
          </div>
          <button
            type="button"
            aria-label="关闭裁剪"
            disabled={busy}
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </header>
        <div className="crop-toolbar">
          <label>
            裁剪比例
            <select
              aria-label="裁剪比例"
              disabled={busy || !size.width || lockAspect}
              value={preset}
              onChange={(event) => choose(event.target.value)}
            >
              {presets.map((value) => (
                <option key={value} value={value}>
                  {value === "original"
                    ? "原图比例"
                    : value === "free"
                      ? "自由裁剪"
                      : value}
                </option>
              ))}
            </select>
          </label>
          <label className="crop-snap">
            <input
              type="checkbox"
              checked={snap}
              disabled={busy}
              onChange={(event) => setSnap(event.target.checked)}
            />
            吸附常用比例
          </label>
          <button
            type="button"
            disabled={busy || !size.width}
            onClick={() => choose(initialAspect)}
          >
            <RotateCcw size={14} />
            重置
          </button>
        </div>
        <div className="crop-canvas">
          <div
            ref={stage}
            className="crop-stage"
            style={{
              width: displayWidth,
              aspectRatio: size.width ? `${size.width}/${size.height}` : "16/9",
            }}
            onPointerMove={move}
            onPointerUp={() => {
              active.current = null;
            }}
            onPointerCancel={() => {
              active.current = null;
            }}
          >
            {url && (
              <img
                ref={image}
                src={url}
                alt="待裁剪原图"
                draggable={false}
                onLoad={(event) => {
                  const { naturalWidth: width, naturalHeight: height } =
                    event.currentTarget;
                  if (!width || !height || width * height > 60000000) {
                    setError("图片尺寸过大，请选择不超过 6000 万像素的图片");
                    return;
                  }
                  setSize({ width, height });
                  const ratio = ratios[initialAspect] || width / height;
                  const cropWidth = Math.min(width, height * ratio), cropHeight = cropWidth / ratio;
                  setCrop({ x: (width - cropWidth) / 2, y: (height - cropHeight) / 2, width: cropWidth, height: cropHeight });
                  setPreset(initialAspect);
                }}
                onError={() =>
                  setError("无法解码图片，请选择有效的 PNG、JPEG 或 WebP")
                }
              />
            )}
            {!!size.width && (
              <div
                className="crop-selection"
                role="group"
            aria-label="裁剪区域，方向键移动，Alt 调整大小，Shift 加速"
                tabIndex={0}
                style={{
                  left: `${(crop.x / size.width) * 100}%`,
                  top: `${(crop.y / size.height) * 100}%`,
                  width: `${(crop.width / size.width) * 100}%`,
                  height: `${(crop.height / size.height) * 100}%`,
                }}
                onPointerDown={(event) => begin(event, "move")}
                onKeyDown={keys}
              >
                <i />
                <i />
                {["nw", "ne", "sw", "se"].map((corner) => (
                  <span
                    key={corner}
                    className={`crop-handle ${corner}`}
                    aria-hidden="true"
                    onPointerDown={(event) =>
                      begin(
                        event as unknown as React.PointerEvent<HTMLDivElement>,
                        corner,
                      )
                    }
                  />
                ))}
              </div>
            )}
          </div>
        </div>
        <p className="crop-instructions">
        拖动裁剪框移动，拖动四角调整大小。方向键移动，Alt + 方向键调整大小，Shift 加速。
          <span>
            {size.width
              ? `${Math.round(crop.width)} × ${Math.round(crop.height)}${snapped ? ` · 已吸附 ${snapped}` : ""}`
              : "正在读取图片…"}
          </span>
        </p>
        {error && (
          <p className="crop-error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <small>
            {outputType === "image/png" ? "输出 PNG，保留透明区域" : `输出 ${outputType === "image/jpeg" ? "JPEG" : "WebP"}`}；超过 {maxOutputBytes >= 1024 * 1024 ? `${Math.round(maxOutputBytes / 1024 / 1024)} MB` : `${Math.round(maxOutputBytes / 1024)} KiB`} 时自动压缩。
          </small>
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || !size.width}
            onClick={() => void apply()}
          >
            <Check size={15} />
            {busy ? "正在处理…" : "应用裁剪并上传"}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
