// Development-only rendering check of the exact obfuscated cloud publication.
// This starts the source server without an account bridge, never the production EXE.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../server/index.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const service = await startServer({ port: 0, dataDir: path.join(root, ".local", "obfuscated-render"), distDir: path.join(root, "build-online", "ui-dist") });
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 1000 } });
  const errors = [];
  const failed = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => { if (response.status() >= 400) failed.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  await page.goto(`http://127.0.0.1:${service.port}`);
  await page.getByRole("button", { name: "模拟对局", exact: true }).click();
  const preview = page.frameLocator("iframe");
  await preview.locator(".player-row").first().waitFor();
  await preview.locator(".radar-canvas canvas").waitFor();
  assert.equal(await preview.locator(".player-row").count(), 10);
  const checked = [];
  for (const label of ["比赛准备", "自定义", "原生小地图", "输出与捕获", "连接与设置", "画布编辑"]) {
    await page.locator("nav").getByRole("button", { name: new RegExp(label) }).click();
    await page.getByRole("heading", { level: 1 }).filter({ hasText: label }).waitFor();
    await page.locator(".panel-loading").waitFor({ state: "detached" });
    if (label === "比赛准备") {
      const jumps = page.getByRole("navigation", { name: "比赛准备分区" });
      await jumps.waitFor();
      assert.equal(await page.locator("[data-match-section]").count(), 4, "Match preparation must retain all four grouped sections");
      for (const name of ["赛事素材", "战队与选手池"]) await jumps.getByRole("button", { name: new RegExp(name) }).click();
      await page.getByRole("button", { name: "添加选手", exact: true }).waitFor();
    }
    checked.push(label);
  }
  await page.getByRole("region", { name: "画布布局编辑器" }).waitFor();
  const canvasPreview = page.frameLocator('iframe[title="画布实时预览"]');
  await canvasPreview.locator(".overlay-stage .scoreboard").waitFor();
  assert.ok(await page.locator('.canvas-layer-row[data-layer-id="focus"]').count(), "Canvas must expose the observed-player layer");
  assert.deepEqual(errors, [], "Obfuscated UI raised runtime errors");
  assert.deepEqual(failed, [], "Obfuscated UI requested missing assets");
  const output = path.join(root, "test-results");
  fs.mkdirSync(output, { recursive: true });
  await page.screenshot({ path: path.join(output, "obfuscated-ui.png"), fullPage: true });
  process.stdout.write(JSON.stringify({ ok: true, obfuscatedModules: "loaded", playerRows: 10, radarWorker: "rendered", canvasPreview: "rendered", canvasFocusLayer: true, panels: checked }, null, 2) + "\n");
} finally {
  await browser?.close();
  await service.close();
}
