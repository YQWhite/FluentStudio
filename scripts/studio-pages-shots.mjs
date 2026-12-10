// Headless screenshots of every Studio page using an isolated temp data dir.
// Usage: node scripts/studio-pages-shots.mjs [outDir] [--seed-images]
// Does not touch the real client, the user data directory or any game.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";
import { startServer } from "../server/index.mjs";

const out = path.resolve(process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "test-results/studio-pages");
const seedImages = process.argv.includes("--seed-images");
fs.mkdirSync(out, { recursive: true });
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-pages-"));
let service, vite, browser;
const desktopState = {
  overlay: false, shortcuts: true, displays: [{ id: 1, label: "Display 1", primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
  update: { phase: "current", currentVersion: "2.8.7", release: null, downloadedBytes: 0, totalBytes: 0, progress: 0, canCancel: false },
  cloudSync: { phase: "synced", enabled: true, prompt: false, decidedAt: 1, revision: 3, lastSyncedAt: Date.now(), progress: 1, error: "" },
  workspace: { eligible: true, canCreate: true, workspace: null, active: false, phase: "idle", error: "" },
};
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  const proxy = { target, configure(instance) { instance.on("proxyReq", (req) => req.removeHeader("origin")); instance.on("proxyReqWs", (req) => req.removeHeader("origin")); } };
  vite = await createViteServer({ server: { port: 0, host: "127.0.0.1", hmr: false, proxy: { "/api": proxy, "/uploads": proxy, "/socket.io": { ...proxy, ws: true } } }, logLevel: "error" });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  for (const [width, height] of [[1480, 1000], [1100, 820]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/account", (route) => route.fulfill({ json: { user: { id: "demo", nickname: "演示导播", loginId: "demo_user", email: "demo@example.test", tier: "flagship" }, usage: { allowed: true, unlimited: true }, usageEnabled: true } }));
    // 在应用脚本执行前注入桌面桥接替身，使纯浏览器环境能渲染依赖 Electron 状态的界面。
    await page.addInitScript((state) => {
      window.__calls = [];
      window.desktop = { invoke: async (action, payload) => { window.__calls.push({ action, payload }); if (action === "state") return state; if (action === "gsi-scan") return { supported: true, promptRequired: false, candidates: [], selectedId: null, issues: [], status: "not-found", scannedAt: Date.now() }; if (action === "config-export" || action === "config-import") return { canceled: true }; return state; }, onState: () => () => {} };
    }, desktopState);
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`);
    await page.locator(".sidebar nav button").first().waitFor();
    if (seedImages) {
      // Wide / tall images exercise container bounds for logos, avatars and sponsor thumbnails.
      const wide = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="300"><rect width="2400" height="300" fill="#ff5a36"/><text x="20" y="200" font-size="160" fill="#fff">WIDE LOGO 2400x300</text></svg>`);
      const tall = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="2400"><rect width="300" height="2400" fill="#20c997"/><text x="20" y="200" font-size="60" fill="#000">TALL</text></svg>`);
      await page.evaluate(async ({ wide, tall }) => {
        const up = async (svg, name) => { const r = await fetch(`/api/upload?name=${name}`, { method: "POST", headers: { "Content-Type": "image/svg+xml" }, body: svg }); return r.ok ? (await r.json()).path : null; };
        const w = await up(wide, "wide.svg"), t = await up(tall, "tall.svg");
        window.__seeded = { w, t };
      }, { wide: wide.toString(), tall: tall.toString() });
    }
    const buttons = page.locator(".sidebar nav button");
    const count = await buttons.count();
    for (let index = 0; index < count; index++) {
      const button = buttons.nth(index);
      if (await button.isDisabled()) continue;
      const label = (await button.innerText()).split("\n")[0].trim();
      await button.evaluate((b) => b.click());
      await page.waitForTimeout(900);
      await page.screenshot({ path: path.join(out, `${width}-${String(index).padStart(2, "0")}-${label}.png`), fullPage: true });
    }
    await page.locator(".account-identity").evaluate((b) => b.click());
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(out, `${width}-profile.png`) });
    await page.close();
    if (errors.length) console.log(`[${width}] page errors:`, errors);
  }
  console.log(`screenshots: ${out}`);
} finally {
  await browser?.close();
  await vite?.close();
  await service?.close();
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
