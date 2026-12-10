// 连接与设置 → 程序配置包: desktop IPC path, workspace wording, removal from the profile
// dialog, and a real browser-mode export→import round trip against an isolated server.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";
import { startServer } from "../server/index.mjs";

const out = path.resolve("test-results/setup-config-package"); fs.mkdirSync(out, { recursive: true });
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-setup-config-"));
let service, vite, browser;
const account = { user: { id: "demo", nickname: "演示导播", loginId: "demo_user", email: "demo@example.test", tier: "flagship" }, usage: { allowed: true, unlimited: true }, usageEnabled: true };
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  const proxy = { target, configure(instance) { instance.on("proxyReq", (req) => req.removeHeader("origin")); instance.on("proxyReqWs", (req) => req.removeHeader("origin")); } };
  vite = await createViteServer({ server: { port: 0, host: "127.0.0.1", hmr: false, proxy: { "/api": proxy, "/uploads": proxy, "/socket.io": { ...proxy, ws: true } } }, logLevel: "error" });
  await vite.listen();
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  const openSetup = async (page) => { await page.goto(origin); await page.locator(".sidebar nav button").first().waitFor(); await page.getByRole("button", { name: /连接与设置/ }).first().evaluate((b) => b.click()); await page.getByRole("heading", { name: "程序配置包" }).waitFor(); };

  // 1) Desktop client: actions go through the native IPC bridge.
  {
    const page = await browser.newPage({ viewport: { width: 1480, height: 1000 } }), errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/account", (route) => route.fulfill({ json: account }));
    await page.addInitScript(() => {
      window.__calls = []; window.__state = { overlay: false, shortcuts: true, displays: [], workspace: { eligible: true, canCreate: true, workspace: null, active: false, phase: "idle", error: "" } };
      const listeners = new Set();
      window.__setWorkspace = (workspace) => { window.__state = { ...window.__state, workspace: { ...window.__state.workspace, workspace, active: !!workspace } }; listeners.forEach((fn) => fn(window.__state)); };
      window.desktop = { invoke: async (action) => { window.__calls.push(action); if (action === "state") return window.__state; if (action === "gsi-scan") return { supported: true, promptRequired: false, candidates: [], selectedId: null, issues: [], status: "not-found", scannedAt: Date.now() }; if (action === "config-export") return { saved: true, filePath: "D:\\Backups\\Cup.fluentconfig" }; if (action === "config-import") return { ok: true, backupName: "2026-11-17T08-00-00-000Z" }; return window.__state; }, onState: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
    });
    await openSetup(page);
    assert.equal(await page.getByText("配置备份", { exact: true }).count(), 0, "legacy JSON backup card is replaced");
    await page.getByRole("button", { name: "导出配置包" }).click();
    await page.getByRole("status").filter({ hasText: "完整配置包已导出：Cup.fluentconfig" }).waitFor();
    await page.getByRole("button", { name: "导入配置包" }).click();
    await page.getByText("导入会替换当前的全部配置与素材").waitFor();
    await page.screenshot({ path: path.join(out, "desktop-confirm.png"), fullPage: true });
    await page.getByRole("button", { name: "选择配置包" }).click();
    await page.getByRole("status").filter({ hasText: "原配置已备份为 2026-11-17T08-00-00-000Z" }).waitFor();
    assert.deepEqual((await page.evaluate(() => window.__calls)).filter((a) => a.startsWith("config-")), ["config-export", "config-import"]);
    await page.getByRole("button", { name: "打开配置目录" }).click();
    assert.ok((await page.evaluate(() => window.__calls)).includes("open-data"));
    await page.evaluate(() => window.__setWorkspace({ id: "space-1", name: "周末联赛转播组", role: "admin", owner: true, members: [], passwordEnabled: false, syncEnabled: true, syncReady: true }));
    await page.getByText("团队空间「周末联赛转播组」：导出的是空间配置").waitFor();
    await page.getByRole("button", { name: "导入配置包" }).click();
    await page.getByText("当前位于团队空间「周末联赛转播组」，导入后会同步给全部成员。").waitFor();
    await page.screenshot({ path: path.join(out, "desktop-workspace.png"), fullPage: true });
    await page.getByRole("button", { name: "取消" }).click();
    await page.locator(".account-identity").click();
    await page.getByRole("dialog", { name: "个人资料" }).waitFor();
    assert.equal(await page.getByRole("dialog").getByText("程序配置包").count(), 0, "profile dialog no longer hosts the package actions");
    assert.deepEqual(errors, []);
    await page.close();
  }

  // 2) Browser mode: real export download, then import of the same package through the local API.
  {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, acceptDownloads: true }), errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/account", (route) => route.fulfill({ json: account }));
    await openSetup(page);
    await page.evaluate(async () => { const r = await fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: "Round Trip Cup" }) }); if (!r.ok) throw new Error("patch failed"); });
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "导出配置包" }).click()]);
    const file = path.join(out, "round-trip.fluentconfig"); await download.saveAs(file);
    assert.equal(fs.readFileSync(file).subarray(0, 2).toString(), "PK", "export is a zip package");
    await page.evaluate(async () => { await fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: "Changed after export" }) }); });
    await page.getByRole("button", { name: "导入配置包" }).click();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "选择配置包" }).click()]);
    await chooser.setFiles(file);
    await page.getByRole("status").filter({ hasText: "配置已导入" }).waitFor();
    const restored = await page.evaluate(async () => (await (await fetch("/api/settings")).json()).event);
    assert.equal(restored, "Round Trip Cup");
    assert.ok(fs.readdirSync(path.join(directory, "config-package-backups")).length >= 1, "import keeps a local backup");
    await page.screenshot({ path: path.join(out, "browser-imported.png"), fullPage: true });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("setup config package smoke ok ·", out);
} finally {
  await browser?.close();
  await vite?.close();
  await service?.close();
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
