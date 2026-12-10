import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";
import fs from "node:fs";
import path from "node:path";
const service = await startServer({
  port: Number(process.env.FLUENT_PORT || 32196),
  dataDir: path.resolve(".local/benchmark"),
});
const browser = await chromium.launch({ headless: true });
const base = `http://127.0.0.1:${service.port}`;
const post = (route, body, method = "POST") =>
  fetch(`${base}/api/${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const report = {
  viewport: "3840x2160",
  scenario: "40 smoke/inferno + 10 players",
  results: [],
};
try {
  await post("mode", { mode: "demo" });
  await post("demo", { scenario: "stress" });
  const page = await browser.newPage({
    viewport: { width: 3840, height: 2160 },
  });
  await page.goto(`${base}/overlay`);
  await page.waitForFunction(() => window.__radarStats?.fps > 0);
  for (const preset of [
    { fps: 30, quality: "balanced" },
    { fps: 15, quality: "low" },
    { fps: 60, quality: "balanced" },
  ]) {
    await post("settings", { radar: preset }, "PATCH");
    await page.waitForTimeout(1200);
    const samples = [];
    for (let i = 0; i < 5; i++) {
      await page.waitForTimeout(1050);
      samples.push(await page.evaluate(() => window.__radarStats));
    }
    report.results.push({
      preset,
      samples,
      averageFps: samples.reduce((n, s) => n + s.fps, 0) / samples.length,
      averageDrawMs: samples.reduce((n, s) => n + s.drawMs, 0) / samples.length,
    });
  }
  report.canvas = await page.locator("canvas").evaluate((c) => ({
    width: c.width,
    height: c.height,
    displayWidth: c.getBoundingClientRect().width,
  }));
  fs.mkdirSync("test-results", { recursive: true });
  fs.writeFileSync(
    "test-results/benchmark.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
