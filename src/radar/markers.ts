type Surface = HTMLCanvasElement | OffscreenCanvas;
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export class PlayerMarkers {
  private cache = new Map<string, Surface>();
  // 将编号和圆盘一起缓存，免去每帧排字。观战高亮与队色变化时使用对应的缓存项。
  get(label: string, color: string, observed: boolean) {
    const key = `${label}:${color}:${observed}`;
    const old = this.cache.get(key);
    if (old) return old;
    const canvas =
      typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(96, 96)
        : Object.assign(document.createElement("canvas"), {
            width: 96,
            height: 96,
          });
    const c = canvas.getContext("2d") as Context;
    c.fillStyle = observed ? "#f7fbfa" : color;
    c.strokeStyle = observed ? color : "#eef4e69c";
    c.lineWidth = 3;
    c.beginPath();
    c.arc(48, 48, 34.5, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = "#0e1717";
    c.font = "700 43.5px Arial, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(label, 48, 49.5);
    this.cache.set(key, canvas);
    if (this.cache.size > 128)
      this.cache.delete(this.cache.keys().next().value!);
    return canvas;
  }
}
