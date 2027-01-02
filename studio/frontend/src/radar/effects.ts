type Surface = HTMLCanvasElement | OffscreenCanvas;
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export const EFFECT_FRAME_COUNT = 24;
export const EFFECT_FRAME_MS = 75;
// Small, code-drawn animation frames are cached once per renderer. Playback only
// chooses a frame and composites it; there is no media decoder or particle DOM.
export class EffectFrames {
  private cache = new Map<string, Surface>();
  get(kind: "smoke" | "fire", phase: number, color: string) {
    const step =
      ((phase % EFFECT_FRAME_COUNT) + EFFECT_FRAME_COUNT) % EFFECT_FRAME_COUNT;
    const key = `${kind}:${color}:${step}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const canvas =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(128, 128)
        : Object.assign(document.createElement("canvas"), {
            width: 128,
            height: 128,
          });
    const c = canvas.getContext("2d") as Context;
    const t = (step / EFFECT_FRAME_COUNT) * Math.PI * 2;
    c.lineJoin = "round";
    const rgb = /^#([a-f0-9]{6})$/i.exec(color)?.[1];
    c.strokeStyle = rgb
      ? `#${[0, 2, 4]
          .map((i) =>
            Math.round(parseInt(rgb.slice(i, i + 2), 16) * 0.53)
              .toString(16)
              .padStart(2, "0"),
          )
          .join("")}`
      : "#61727d";
    c.lineWidth = 2.2;
    if (kind === "smoke") {
      const left = Math.sin(t + 0.5) * 7,
        middle = Math.sin(t + 2.3) * 9,
        right = Math.sin(t + 4.4) * 7,
        sway = Math.cos(t) * 5;
      c.beginPath();
      c.moveTo(21, 107);
      c.bezierCurveTo(3, 107, 2, 88, 18, 81);
      c.bezierCurveTo(
        10,
        60 + left,
        27 + sway,
        46 + left,
        43 + sway,
        59 + left,
      );
      c.bezierCurveTo(
        38 + sway,
        31 + middle,
        75 + sway,
        24 + middle,
        85,
        56 + middle,
      );
      c.bezierCurveTo(104, 43 + right, 122, 61 + right, 112, 81);
      c.bezierCurveTo(128, 84, 127, 107, 109, 107);
      c.closePath();
      c.fillStyle = color;
      c.fill();
      c.stroke();
    } else {
      // Short, swept tongues leave space for detached flame tips. The tips
      // rise and pinch off without alpha fading, retaining the flat broadcast
      // silhouette even when composited at the real 48px radar size.
      const left = Math.sin(t) * 5,
        middle = Math.sin(t + 2.1) * 6,
        right = Math.sin(t + 4.2) * 5,
        leftSway = Math.cos(t + 0.4) * 4,
        middleSway = Math.cos(t + 2.5) * 5,
        rightSway = Math.cos(t + 4.6) * 4;
      c.beginPath();
      c.moveTo(22, 112);
      c.bezierCurveTo(10, 112, 6, 104, 13, 92);
      c.bezierCurveTo(22, 79, 28 + leftSway, 74, 25 + leftSway, 61 + left);
      c.bezierCurveTo(39 + leftSway, 69 + left, 43, 78, 40, 87);
      c.bezierCurveTo(57, 74, 47, 62, 63 + middleSway, 43 + middle);
      c.bezierCurveTo(60 + middleSway, 64 + middle, 81, 70, 76, 87);
      c.bezierCurveTo(87, 79, 94 + rightSway, 69, 94 + rightSway, 56 + right);
      c.bezierCurveTo(101 + rightSway, 72 + right, 119, 85, 116, 99);
      c.bezierCurveTo(120, 107, 115, 112, 105, 112);
      c.closePath();
      c.fillStyle = color;
      c.fill();
      c.stroke();
      const tips = [
        { x: 27 + leftSway, y: 54 + left, width: 13, height: 22, phase: 0 },
        {
          x: 64 + middleSway,
          y: 36 + middle,
          width: 15,
          height: 25,
          phase: 0.34,
        },
        {
          x: 96 + rightSway,
          y: 49 + right,
          width: 12,
          height: 21,
          phase: 0.67,
        },
      ];
      for (const tip of tips) {
        const life = (step / EFFECT_FRAME_COUNT + tip.phase) % 1;
        const size = Math.sin(life * Math.PI);
        c.save();
        c.translate(
          tip.x + Math.sin(life * Math.PI * 2) * 2,
          tip.y - life * 22,
        );
        c.scale(size, size);
        const w = tip.width / 2,
          h = tip.height / 2;
        c.beginPath();
        c.moveTo(0, h);
        c.bezierCurveTo(-w * 1.4, h * 0.8, -w, 0, w * 0.1, -h);
        c.bezierCurveTo(-w * 0.2, -h * 0.1, w * 1.8, h * 0.2, 0, h);
        c.closePath();
        c.fill();
        c.stroke();
        c.restore();
      }
    }
    this.cache.set(key, canvas);
    if (this.cache.size > 192)
      this.cache.delete(this.cache.keys().next().value!);
    return canvas;
  }
}
