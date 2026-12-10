// 连接与设置 auto layout: column bottoms must line up whether the GSI card is short (not found)
// or long (installed with path/sources/notes), at wide and narrow widths. Isolated temp server.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";
import { startServer } from "../server/index.mjs";

const out = path.resolve("test-results/setup-layout"); fs.mkdirSync(out, { recursive: true });
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-setup-layout-"));
const installed = { supported: true, promptRequired: false, status: "installed", selectedId: "c1", scannedAt: Date.now(), issues: ["已跳过离线分区 E:\\", "库文件夹 F:\\Games 暂不可读"], candidates: [{ id: "c1", installDir: "D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive", cfgDir: "D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg", filePath: "D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg\\gamestate_integration_fluent.cfg", status: "installed", writable: true, sources: ["Steam CS2 安装清单", "Steam 库中的 CS2"] }] };
const missing = { supported: true, promptRequired: false, status: "not-found", selectedId: null, scannedAt: Date.now(), issues: [], candidates: [] };
let service, vite, browser;
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  const proxy = { target, configure(instance) { instance.on("proxyReq", (req) => req.removeHeader("origin")); instance.on("proxyReqWs", (req) => req.removeHeader("origin")); } };
  vite = await createViteServer({ server: { port: 0, host: "127.0.0.1", hmr: false, proxy: { "/api": proxy, "/uploads": proxy, "/socket.io": { ...proxy, ws: true } } }, logLevel: "error" });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  const results = [];
  for (const [name, scan] of [["missing", missing], ["installed", installed]]) {
    for (const [width, height] of [[1880, 1000], [1480, 1000], [1260, 900], [1100, 900]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.route("**/api/account", (route) => route.fulfill({ json: { user: { id: "demo", nickname: "演示导播", loginId: "demo", email: "demo@example.test", tier: "flagship" }, usage: { allowed: true, unlimited: true }, usageEnabled: true } }));
      await page.addInitScript((scan) => { const state = { overlay: false, shortcuts: true, displays: [], update: { phase: "current", currentVersion: "2.8.7", release: null, downloadedBytes: 0, totalBytes: 0, progress: 0, canCancel: false } }; window.desktop = { invoke: async (action) => action === "gsi-scan" ? scan : state, onState: () => () => {} }; }, scan);
      await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`);
      await page.locator(".sidebar nav button").first().waitFor();
      await page.getByRole("button", { name: /连接与设置/ }).first().evaluate((b) => b.click());
      await page.getByRole("heading", { name: "程序配置包" }).waitFor();
      if (name === "installed") await page.getByText("当前程序的 GSI 配置已安装").waitFor();
      await page.waitForTimeout(400);
      const box = await page.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height }; };
        const gsi = r(document.querySelector(".setup-gsi-card")), status = r(document.querySelector(".setup-status-card")), config = r(document.querySelector(".setup-config-card")), update = r(document.querySelector(".setup-update-card"));
        return { gsi, status, config, update, twoColumn: config.left > gsi.right };
      });
      const entry = { name, width, ...box };
      if (box.twoColumn) assert.ok(Math.abs(box.gsi.bottom - box.config.bottom) < 1.5, `${name}@${width}: column bottoms differ (${box.gsi.bottom} vs ${box.config.bottom})`);
      else if (box.status.left !== box.config.left) assert.ok(Math.abs(box.status.bottom - box.config.bottom) < 1.5, `${name}@${width}: side cards differ in height`);
      assert.ok(box.update.top > Math.max(box.gsi.bottom, box.config.bottom), `${name}@${width}: update card sits below the grid`);
      results.push({ name, width, twoColumn: box.twoColumn, gsiH: Math.round(box.gsi.height), configH: Math.round(box.config.height) });
      await page.locator(".setup-page").screenshot({ path: path.join(out, `${name}-${width}.png`) });
      await page.close();
    }
  }
  console.log(JSON.stringify(results));
  console.log("setup layout ok ·", out);
} finally {
  await browser?.close();
  await vite?.close();
  await service?.close();
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
