import shapes from "../../shared/radar-glyphs.json";
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const glyphs = Object.fromEntries(
  Object.entries(shapes).map(([name, shape]) => [
    name,
    {
      box: shape.viewBox,
      paths: shape.paths.map((d) => new Path2D(d)),
    },
  ]),
);
// 以图标 viewBox 的较长边为缩放基准，保持原始比例并使图标居中于指定坐标。
export function drawSymbol(
  c: Context,
  kind: string,
  x: number,
  y: number,
  size: number,
  color: string,
) {
  const glyph = glyphs[kind];
  if (!glyph) return;
  const [bx, by, width, height] = glyph.box;
  c.save();
  c.translate(x, y);
  const scale = size / Math.max(width, height);
  c.scale(scale, scale);
  c.translate(-bx - width / 2, -by - height / 2);
  c.fillStyle = color;
  for (const path of glyph.paths) c.fill(path, "evenodd");
  c.restore();
}
