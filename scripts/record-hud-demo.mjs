import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";
import fs from "node:fs";
import path from "node:path";
fs.mkdirSync(".local", { recursive: true });
const service = await startServer({
  port: 32195,
  dataDir: fs.mkdtempSync(path.resolve(".local/recording-")),
});
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  recordVideo: {
    dir: "test-results/demo-video",
    size: { width: 1920, height: 1080 },
  },
});
const page = await context.newPage();
try {
  const base = `http://127.0.0.1:${service.port}`;
  const post = async (route, body, method = "POST") => {
    const response = await fetch(`${base}/api/${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`${route}: ${await response.text()}`);
    return response.json();
  };
  const sponsorDirectory = process.env.FLUENT_DEMO_SPONSOR_DIR;
  if (sponsorDirectory && fs.existsSync(sponsorDirectory)) {
    const items = [];
    for (const file of fs
      .readdirSync(sponsorDirectory)
      .filter((name) => /\.(png|jpe?g|webp)$/i.test(name))
      .sort()
      .slice(0, 4)) {
      const bytes = fs.readFileSync(path.join(sponsorDirectory, file));
      if (bytes.length > 1024 * 1024) continue;
      const type = /\.png$/i.test(file)
        ? "png"
        : /\.webp$/i.test(file)
          ? "webp"
          : "jpeg";
      const uploaded = await post("assets", {
        data: `data:image/${type};base64,${bytes.toString("base64")}`,
      });
      items.push({
        id: `demo-partner-${items.length}`,
        name: `DEMO PARTNER ${items.length + 1}`,
        image: uploaded.path,
      });
    }
    if (items.length)
      await post(
        "settings",
        { sponsors: { enabled: true, interval: 5, items } },
        "PATCH",
      );
  }
  await page.goto(`${base}/preview`);
  await post("demo", { scenario: "motion" });
  await post("mode", { mode: "demo" });
  await page.waitForTimeout(31000);
  await post("demo", { scenario: "pause" });
  await page.waitForTimeout(4000);
  await post("demo", { scenario: "technical" });
  await page.waitForTimeout(3000);
  await post("demo", { scenario: "normal" });
  await page.waitForTimeout(1500);
} finally {
  await context.close();
  fs.copyFileSync(
    await page.video().path(),
    "test-results/hud-detail-demo.webm",
  );
  await browser.close();
  await service.close();
}
