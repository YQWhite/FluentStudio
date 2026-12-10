import { chromium } from "playwright";
import fs from "node:fs";
const source = "docs/references/beijing-c4-source.png";
if (!fs.existsSync(source))
  fs.copyFileSync(
    "C:/Users/WWC/Pictures/Screenshots/屏幕截图 2026-11-13 080637.png",
    source,
  );
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const result = await page.evaluate(async (encoded) => {
    const img = new Image();
    img.src = `data:image/png;base64,${encoded}`;
    await img.decode();
    const crop = { x: 344, y: 71, width: 103, height: 125 };
    const canvas = document.createElement("canvas");
    canvas.width = crop.width;
    canvas.height = crop.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, -crop.x, -crop.y);
    const pixels = ctx.getImageData(0, 0, crop.width, crop.height).data;
    const mask = Array.from({ length: crop.width * crop.height }, (_, n) => {
      const r = pixels[n * 4],
        g = pixels[n * 4 + 1],
        b = pixels[n * 4 + 2];
      return (
        Math.min(r, g, b) > 115 && Math.max(r, g, b) - Math.min(r, g, b) < 65
      );
    });
    for (let y = 59; y < 112; y++)
      for (let x = 40; x < 80; x++) mask[y * crop.width + x] = false;
    // Merge equal horizontal pixel spans into rectangles, retaining the actual
    // reference silhouette, keypad holes and cable. No imagined new device shape.
    const rects = [],
      active = new Map();
    for (let y = 0; y < crop.height; y++) {
      const spans = new Map();
      for (let x = 0; x < crop.width; x++)
        if (mask[y * crop.width + x]) {
          const start = x;
          while (x + 1 < crop.width && mask[y * crop.width + x + 1]) x++;
          const key = `${start}:${x - start + 1}`,
            old = active.get(key);
          spans.set(
            key,
            old
              ? { ...old, h: old.h + 1 }
              : { x: start, y, w: x - start + 1, h: 1 },
          );
        }
      for (const [key, rect] of active) if (!spans.has(key)) rects.push(rect);
      active.clear();
      for (const [key, rect] of spans) active.set(key, rect);
    }
    rects.push(...active.values());
    return { crop, pixels: mask.filter(Boolean).length, rects };
  }, fs.readFileSync(source).toString("base64"));
  const d = result.rects
    .map(({ x, y, w, h }) => `M${x} ${y}h${w}v${h}h-${w}z`)
    .join("");
  const keys = [62, 74, 86, 98]
    .flatMap((y) =>
      [42, 56, 70].map(
        (x) => `<rect x="${x}" y="${y}" width="8" height="8" fill="#fff"/>`,
      ),
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 103 125"><path fill="#fff" d="${d}"/>${keys}</svg>\n`;
  fs.writeFileSync("public/assets/marks/broadcast-c4.svg", svg);
  fs.writeFileSync(
    "shared/c4-reference.json",
    JSON.stringify({
      viewBox: [0, 0, 103, 125],
      path: d,
      columns: [42, 56, 70],
      rows: [62, 74, 86, 98],
      keySize: 8,
    }),
  );
  fs.writeFileSync(
    "docs/references/c4-trace.json",
    JSON.stringify({ ...result, rects: result.rects.length }, null, 2),
  );
  await page.setContent(
    `<body style="margin:0;background:#11204b"><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}" style="width:412px;height:500px"></body>`,
  );
  await page
    .locator("img")
    .screenshot({ path: "test-results/c4-reference-trace.png" });
  console.log({
    crop: result.crop,
    pixels: result.pixels,
    rectangles: result.rects.length,
  });
} finally {
  await browser.close();
}
