import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";
import { layout } from "../shared/layout.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/logo-v217-"));
const service = await startServer({ port: 32209, dataDir });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const base = `http://127.0.0.1:${service.port}`;
const errors = [],
  failedRequests = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("response", (response) => {
  if (response.status() >= 400)
    failedRequests.push(`${response.status()} ${response.url()}`);
});
const request = async (route, body, method = "POST") => {
  const response = await fetch(base + route, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.ok(response.ok, `${route}: ${text}`);
  return text ? JSON.parse(text) : null;
};
const upload = async (data) => {
  const { path: image } = await request("/api/assets", { data });
  assert.match(image, /^\/uploads\/[a-f0-9]+\.(webp|png)$/);
  assert.ok(fs.existsSync(path.join(dataDir, image.slice(1))));
  return image;
};
const sourceBounds = (url) =>
  page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let x0 = canvas.width,
      y0 = canvas.height,
      x1 = -1,
      y1 = -1;
    for (let y = 0; y < canvas.height; y++)
      for (let x = 0; x < canvas.width; x++) {
        if (pixels[(y * canvas.width + x) * 4 + 3] <= 12) continue;
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    return {
      imageWidth: canvas.width,
      imageHeight: canvas.height,
      x: x0,
      y: y0,
      width: x1 - x0 + 1,
      height: y1 - y0 + 1,
    };
  }, url);

// This reads the PNG captured from the actual transparent HUD, not the source
// asset or a reconstructed DOM. Alpha 96 measures the artwork rather than its
// black drop-shadow; alpha 24 also records the complete soft-shadow bounds.
const screenshotBounds = async (clip, name, scale) => {
  const png = await page.screenshot({
    omitBackground: true,
    clip,
    path: `test-results/logo-v217-${name}.png`,
  });
  return page.evaluate(
    async ({ data, clip, scale }) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(
        new Blob([bytes], { type: "image/png" }),
      );
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(
        0,
        0,
        canvas.width,
        canvas.height,
      ).data;
      const bounds = (threshold) => {
        let x0 = canvas.width,
          y0 = canvas.height,
          x1 = -1,
          y1 = -1;
        for (let y = 0; y < canvas.height; y++)
          for (let x = 0; x < canvas.width; x++) {
            if (pixels[(y * canvas.width + x) * 4 + 3] < threshold) continue;
            x0 = Math.min(x0, x);
            y0 = Math.min(y0, y);
            x1 = Math.max(x1, x);
            y1 = Math.max(y1, y);
          }
        if (x1 < x0) return null;
        return {
          x: (clip.x + x0) / scale,
          y: (clip.y + y0) / scale,
          width: (x1 - x0 + 1) / scale,
          height: (y1 - y0 + 1) / scale,
          centerY: (clip.y + (y0 + y1 + 1) / 2) / scale,
        };
      };
      return {
        artwork: bounds(96),
        includingShadow: bounds(24),
        cornerAlpha: pixels[3],
        bitmapWidth: canvas.width,
        bitmapHeight: canvas.height,
      };
    },
    { data: png.toString("base64"), clip, scale },
  );
};
const waitActive = async (id) => {
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(".sponsor-slide.active")
        ?.getAttribute("data-sponsor-id") === id,
    id,
  );
  await page.waitForTimeout(650);
};
const measure = async (id, scale) => {
  await page.setViewportSize({ width: 1920 * scale, height: 1080 * scale });
  await page.waitForTimeout(100);
  const active = page.locator(".sponsor-slide.active");
  assert.equal(await active.getAttribute("data-sponsor-id"), id);
  const dom = await active.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const image = element.querySelector("img"),
      imageBox = image.getBoundingClientRect();
    return {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      imageWidth: imageBox.width,
      imageHeight: imageBox.height,
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
      opacity: Number(getComputedStyle(element).opacity),
    };
  });
  assert.ok(dom.opacity > 0.99);
  assert.ok(
    Math.abs(
      dom.imageWidth / dom.imageHeight - dom.naturalWidth / dom.naturalHeight,
    ) < 0.001,
    "Uploaded artwork must retain its aspect ratio",
  );
  const sponsor = await screenshotBounds(
    {
      x: (layout.sponsor.x - 15) * scale,
      y: 20 * scale,
      width: 260 * scale,
      height: 130 * scale,
    },
    `${id}-${scale}x-sponsor`,
    scale,
  );
  const watermark = await screenshotBounds(
    { x: 1820 * scale, y: 30 * scale, width: 90 * scale, height: 110 * scale },
    `${id}-${scale}x-watermark`,
    scale,
  );
  assert.equal(
    sponsor.cornerAlpha,
    0,
    "The HUD screenshot must have a transparent backdrop",
  );
  assert.ok(
    sponsor.artwork && watermark.artwork,
    "Both actual rendered logos must paint pixels",
  );
  assert.ok(
    Math.abs(sponsor.artwork.centerY - watermark.artwork.centerY) <= 1,
    `Visual centres differ: ${JSON.stringify({ sponsor, watermark })}`,
  );
  assert.ok(Math.abs(watermark.artwork.centerY - 85) <= 0.5);
  assert.ok(Math.abs(watermark.artwork.height - 64) <= 1);
  assert.ok(sponsor.artwork.width <= 234 && sponsor.artwork.height <= 65);
  if (id !== "logo-wide")
    assert.ok(Math.abs(sponsor.artwork.height - 64) <= 1.5);
  const separator = layout.sponsor.x + layout.sponsor.w;
  const gaps = {
    left: separator - 2 - (sponsor.artwork.x + sponsor.artwork.width),
    right: watermark.artwork.x - separator,
  };
  assert.ok(gaps.left >= 22 && gaps.left <= 28, JSON.stringify(gaps));
  assert.ok(gaps.right >= 22 && gaps.right <= 28, JSON.stringify(gaps));
  assert.ok(
    Math.abs(gaps.left - gaps.right) <= 2,
    "Separator must have balanced visual gaps",
  );
  return { dom, sponsor, watermark, gaps };
};
const report = { sources: {}, samples: {} };
try {
  await page.goto(base + "/overlay?layer=announcement");
  await page.locator(".broadcast-watermark").waitFor();
  const g2 = await upload(
    `data:image/webp;base64,${fs.readFileSync("public/assets/logos/g2.webp").toString("base64")}`,
  );
  const falcons = await upload(
    `data:image/webp;base64,${fs.readFileSync("public/assets/logos/falcons.webp").toString("base64")}`,
  );
  const fixtures = await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const padded = document.createElement("canvas");
    padded.width = 1000;
    padded.height = 700;
    padded
      .getContext("2d")
      .drawImage(
        image,
        412,
        93,
        240,
        (240 * image.naturalHeight) / image.naturalWidth,
      );
    const wide = document.createElement("canvas");
    wide.width = 1024;
    wide.height = 400;
    const context = wide.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(173, 213, 700, 100);
    context.globalCompositeOperation = "destination-out";
    context.beginPath();
    context.arc(230, 263, 25, 0, Math.PI * 2);
    context.fill();
    return { padded: padded.toDataURL(), wide: wide.toDataURL() };
  }, g2);
  const padded = await upload(fixtures.padded),
    wide = await upload(fixtures.wide);
  const items = [
    { id: "logo-g2", name: "G2", image: g2 },
    { id: "logo-falcons", name: "Falcons", image: falcons },
    { id: "logo-g2-padded", name: "G2 padded", image: padded },
    { id: "logo-wide", name: "Wide fixture", image: wide },
  ];
  for (const item of items)
    report.sources[item.id] = await sourceBounds(item.image);
  await request(
    "/api/settings",
    {
      sponsors: { enabled: true, interval: 3, items },
      broadcast: { motion: "full" },
    },
    "PATCH",
  );
  for (const { id } of items) {
    await waitActive(id);
    report.samples[id] = {
      hd: await measure(id, 1),
      uhd: await measure(id, 2),
    };
    const { hd, uhd } = report.samples[id];
    for (const property of ["width", "height", "centerY"]) {
      assert.ok(
        Math.abs(
          hd.sponsor.artwork[property] - uhd.sponsor.artwork[property],
        ) <= 1,
        `4K must preserve the 1080p proportions: ${id} ${property}`,
      );
    }
    await page.setViewportSize({ width: 1920, height: 1080 });
  }
  const regular = report.samples["logo-g2"].hd.sponsor.artwork;
  const paddedLogo = report.samples["logo-g2-padded"].hd.sponsor.artwork;
  assert.ok(Math.abs(regular.height - paddedLogo.height) <= 1);
  assert.ok(Math.abs(regular.width - paddedLogo.width) <= 2);
  assert.ok(Math.abs(regular.centerY - paddedLogo.centerY) <= 0.5);
  const wideLogo = report.samples["logo-wide"].hd.sponsor.artwork;
  assert.ok(Math.abs(wideLogo.width - 233) <= 1);
  assert.ok(Math.abs(wideLogo.width / wideLogo.height - 7) <= 0.2);
  await waitActive("logo-g2");
  report.repeat = await measure("logo-g2", 1);
  assert.deepEqual(
    report.repeat.sponsor.artwork,
    regular,
    "Carousel return must keep the same artwork size and position",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(failedRequests, []);
  report.errors = errors;
  report.failedRequests = failedRequests;
  fs.writeFileSync(
    "test-results/logo-alignment-v217-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
