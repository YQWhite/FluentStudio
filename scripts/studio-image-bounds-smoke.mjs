// Seeds extreme-aspect uploaded images into every studio image slot and checks that no
// <img> escapes its container. Isolated temp data dir + headless Chromium only.
// Usage: node scripts/studio-image-bounds-smoke.mjs [outDir]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";
import { startServer } from "../server/index.mjs";

const out = path.resolve(process.argv[2] || "test-results/studio-image-bounds");
fs.mkdirSync(out, { recursive: true });
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-image-bounds-"));
let service, vite, browser;
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  const proxy = { target, configure(instance) { instance.on("proxyReq", (req) => req.removeHeader("origin")); instance.on("proxyReqWs", (req) => req.removeHeader("origin")); } };
  vite = await createViteServer({ server: { port: 0, host: "127.0.0.1", hmr: false, proxy: { "/api": proxy, "/uploads": proxy, "/socket.io": { ...proxy, ws: true } } }, logLevel: "error" });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  const report = [];
  for (const [width, height] of [[1480, 1000], [1100, 820]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/account", (route) => route.fulfill({ json: { user: { id: "demo", nickname: "演示导播", loginId: "demo_user", email: "demo@example.test", tier: "flagship" }, usage: { allowed: true, unlimited: true }, usageEnabled: true } }));
    const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
    await page.goto(origin);
    await page.locator(".sidebar nav button").first().waitFor();
    // Upload extreme images through the real asset API and bind them everywhere.
    const seeded = await page.evaluate(async () => {
      const make = (w, h, color) => { const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d"); g.fillStyle = color; g.fillRect(0, 0, w, h); g.fillStyle = "#fff"; g.font = `${Math.min(w, h) / 3}px sans-serif`; g.fillText(`${w}x${h}`, 10, Math.min(w, h) / 1.6); return c.toDataURL("image/png"); };
      const up = async (data) => { const r = await fetch("/api/assets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j.path; };
      const wide = await up(make(2400, 160, "#ff5a36")), tall = await up(make(160, 2400, "#20c997")), huge = await up(make(2600, 2600, "#3a6cf4"));
      const patch = async (body) => { const r = await fetch("/api/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); if (!r.ok) throw new Error((await r.json()).error); };
      const settings = await (await fetch("/api/settings")).json();
      await patch({ teams: { A: { ...settings.teams.A, logo: wide }, B: { ...settings.teams.B, logo: tall } }, sponsors: { enabled: true, interval: 10, items: [{ id: "wide", name: "Wide sponsor", image: wide }, { id: "tall", name: "Tall sponsor", image: tall }, { id: "huge", name: "Huge sponsor", image: huge }] }, broadcast: { ...settings.broadcast, coaches: { A: { name: "COACH A", avatar: tall }, B: { name: "COACH B", avatar: wide } } } });
      const ids = ["76561198000000001", "76561198000000002", "76561198000000003"];
      const library = { ...settings.library, players: [{ steamId: ids[0], name: "WidePlayer", realName: "", country: "", avatar: wide, portrait: tall }, { steamId: ids[1], name: "TallPlayer", realName: "", country: "", avatar: tall, portrait: wide }, { steamId: ids[2], name: "HugePlayer", realName: "", country: "", avatar: huge, portrait: huge }], teams: [{ id: "team-wide", name: "Wide Team", short: "WIDE", color: "#ff5500", logo: wide, roster: [ids[0], ids[1]] }, { id: "team-tall", name: "Tall Team", short: "TALL", color: "#00aa55", logo: tall, roster: [ids[2]] }] };
      const r = await fetch("/api/library", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(library) }); if (!r.ok) throw new Error((await r.json()).error);
      return { wide, tall, huge };
    });
    await page.reload();
    await page.locator(".sidebar nav button").first().waitFor();
    const check = async (label) => {
      await page.waitForTimeout(700);
      await page.evaluate(() => Promise.all([...document.images].map((img) => img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
      const offenders = await page.evaluate(() => {
        const result = [];
        for (const img of document.querySelectorAll("img")) {
          if (!img.src.includes("/uploads/") || !img.offsetParent) continue;
          if (img.closest("iframe, .canvas-stage, .canvas-surface, .monitor-screen")) continue;
          const r = img.getBoundingClientRect();
          // The visible box of the image is clipped by any overflow-hiding ancestor.
          let clip = { left: -1e9, top: -1e9, right: 1e9, bottom: 1e9 }, parent = img.parentElement, box = null;
          for (let el = parent; el && el !== document.body; el = el.parentElement) {
            const style = getComputedStyle(el), b = el.getBoundingClientRect();
            if (!box && b.width > 0 && b.height > 0 && style.display !== "contents") box = { el, b };
            if (style.overflow !== "visible" || style.overflowX !== "visible" || style.overflowY !== "visible") clip = { left: Math.max(clip.left, b.left), top: Math.max(clip.top, b.top), right: Math.min(clip.right, b.right), bottom: Math.min(clip.bottom, b.bottom) };
          }
          const visible = { left: Math.max(r.left, clip.left), top: Math.max(r.top, clip.top), right: Math.min(r.right, clip.right), bottom: Math.min(r.bottom, clip.bottom) };
          const b = box.b, tolerance = 1.5;
          const escapes = visible.left < b.left - tolerance || visible.top < b.top - tolerance || visible.right > b.right + tolerance || visible.bottom > b.bottom + tolerance;
          // A container that grows with the image (unbounded height/width) also counts.
          const oversized = r.width > 420 || r.height > 420;
          if (escapes || oversized) result.push({ src: img.src.split("/").pop(), container: (box.el.className || box.el.tagName).toString().slice(0, 80), img: [Math.round(r.width), Math.round(r.height)], box: [Math.round(b.width), Math.round(b.height)], escapes, oversized });
        }
        return result;
      });
      report.push({ width, label, offenders });
      await page.screenshot({ path: path.join(out, `${width}-${label}.png`), fullPage: true });
      return offenders;
    };
    const nav = page.locator(".sidebar nav button");
    for (let index = 0; index < await nav.count(); index++) {
      const button = nav.nth(index);
      if (await button.isDisabled()) continue;
      const label = (await button.innerText()).split("\n")[0].trim();
      if (label === "画布编辑") continue; // canvas surface renders the HUD itself; checked by canvas smokes
      await button.evaluate((b) => b.click());
      await page.waitForTimeout(500);
      // Expand collapsed preparation sections so every uploader/thumbnail renders.
      for (const toggle of await page.locator(".studio-main [aria-expanded=false]").all()) await toggle.evaluate((b) => b.click()).catch(() => {});
      await check(label);
      const open = async (selector, name) => {
        const target = page.locator(selector).first();
        if (!(await target.count())) { report.push({ width, label: name, offenders: [{ missing: selector }] }); return; }
        await target.evaluate((b) => b.click());
        await check(name);
      };
      if (label === "比赛准备") {
        await open(".library-items > button", "比赛准备-选手档案");
        await open("button:has-text('选择绑定选手')", "比赛准备-阵容选择");
        await page.keyboard.press("Escape");
      }
      if (label === "自定义") await open(".customization-player", "自定义-选手素材");
    }
    await page.close();
    if (errors.length) report.push({ width, errors });
  }
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
  const failures = report.filter((entry) => entry.offenders?.length || entry.errors?.length);
  for (const entry of failures) console.log(JSON.stringify(entry));
  if (!process.argv.includes("--report-only")) assert.equal(failures.length, 0, "images must stay inside their containers");
  console.log(`image bounds ok · ${report.length} page checks · ${out}`);
} finally {
  await browser?.close();
  await vite?.close();
  await service?.close();
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
