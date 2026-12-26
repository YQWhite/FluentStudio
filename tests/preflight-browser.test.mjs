import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { build } from "vite";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";

test(
  "Overview preflight checks real resources, filters issues, links to settings, handles unavailable services and never operates the broadcast",
  { timeout: 90000 },
  async (t) => {
    if (!existsSync(chromium.executablePath()))
      return t.skip("Playwright Chromium is not installed");
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "fluent-preflight-browser-"),
    );
    let service, browser;
    const stage = value => console.log(`[preflight-browser] ${value}`);
    t.after(async () => {
      stage('closing browser');
      try { await browser?.close(); }
      finally {
        stage('closing service');
        try { await service?.close(); }
        finally {
          stage('removing fixture');
          assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
          assert.ok(path.basename(directory).startsWith("fluent-preflight-browser-"));
          await fs.rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
        }
      }
      stage('closed');
    });
    const distDir = path.join(directory, "dist");
    stage('building UI');
    await build({
      configFile: path.resolve("vite.config.ts"),
      logLevel: "error",
      build: { outDir: distDir, sourcemap: false },
    });
    stage('starting service');
    service = await startServer({
      port: 0,
      dataDir: path.join(directory, "data"),
      distDir,
    });
    stage('disabling voice recognition');
    await service.listenIn.command({
      action: "preferences",
      recognition: false,
    });
    stage('preparing browser fixture');
    const base = `http://127.0.0.1:${service.port}`;
    const call = async (route, body, method = body ? "POST" : "GET") => {
      const response = await fetch(base + route, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    await fs.writeFile(
      path.join(directory, "data/uploads/broken.png"),
      "this is not an image",
    );
    await fs.writeFile(
      path.join(directory, "data/uploads/music.wav"),
      "file exists; it must not be played",
    );
    await call(
      "/api/settings",
      {
        mapScoreSync: false,
        focus: { defaultAvatarCT: "/uploads/broken.png" },
        media: { pause: { enabled: true, asset: "/uploads/music.wav" } },
      },
      "PATCH",
    );
    browser = await chromium.launch({
      headless: true,
      args: ["--no-proxy-server"],
    });
    stage('opening overview');
    const page = await browser.newPage({
        locale: "zh-CN",
        viewport: { width: 1500, height: 1100 },
      }),
      errors = [];
    page.setDefaultTimeout(12000);
    page.on("pageerror", (error) => errors.push(error.message));
    const requests = [];
    page.on("request", (request) =>
      requests.push({
        url: new URL(request.url()).pathname,
        method: request.method(),
      }),
    );
    await page.goto(base);
    await page.locator("[data-language-selection]").selectOption("zh-CN");
    await page.locator("[data-language-confirm]").click();
    const card = page.locator(".preflight-content");
    await page.getByRole("button", { name: "开播检查", exact: true }).click();
    await card.getByRole("button", { name: "开始检查", exact: true }).waitFor();
    await page.evaluate(() => {
      window.__preflightInvocations = [];
      window.__preflightCopied = "";
      window.__preflightReplay = {
        enabled: false,
        paired: false,
        obsConnected: false,
      };
      window.desktop = {
        invoke: async (action, payload) => {
          window.__preflightInvocations.push({ action, payload });
          if (action === "gsi-scan")
            return {
              status: "installed",
              supported: true,
              candidates: [],
              selectedId: null,
              scannedAt: Date.now(),
            };
          if (action === "replay" && payload?.action === "status")
            return window.__preflightReplay;
          if (action === "hlae")
            return { supported: false, installation: "missing" };
          if (action === "state")
            return { overlay: false, shortcuts: true, displays: [] };
          return null;
        },
        onState: () => () => {},
      };
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value) => {
            window.__preflightCopied = value;
          },
        },
      });
    });
    await call("/api/mode", { mode: "demo" });
    const settingsBefore = JSON.stringify(await call("/api/settings"));
    requests.length = 0;
    await card.getByRole("button", { name: "开始检查", exact: true }).click();
    await card.getByRole("button", { name: "重新检查", exact: true }).waitFor();
    await card.locator('[data-preflight-status="fail"]').waitFor();
    assert.equal(await card.locator('[data-check-id="mode"].fail').count(), 1);
    assert.equal(
      await card.locator('[data-check-id="assets"].warn').count(),
      1,
      "a 200 response containing invalid PNG data is still a failed resource",
    );
    await card.locator(".preflight-resources summary").click();
    assert.match(
      await card.locator(".preflight-resources").innerText(),
      /broken\.png/,
    );
    assert.ok(
      requests.some(
        (r) => r.url === "/uploads/music.wav" && r.method === "HEAD",
      ),
    );
    assert.equal(
      requests.some(
        (r) => r.url === "/uploads/music.wav" && r.method === "GET",
      ),
      false,
      "large audio is neither downloaded nor played",
    );
    assert.equal(
      requests.some((r) => r.method !== "GET" && r.method !== "HEAD"),
      false,
      "running checks makes no broadcast mutation requests",
    );
    assert.equal(JSON.stringify(await call("/api/settings")), settingsBefore);
    const invocations = await page.evaluate(
      () => window.__preflightInvocations,
    );
    assert.ok(
      invocations.every(
        (call) =>
          ["gsi-scan", "state"].includes(call.action) ||
          (["replay", "hlae"].includes(call.action) &&
            call.payload.action === "status"),
      ),
      JSON.stringify(invocations),
    );
    await fs.mkdir(path.resolve('test-results/preflight'), { recursive: true });
    await card.screenshot({ path: path.resolve('test-results/preflight/overview-check.png') });
    await card.getByLabel("只看待处理项").uncheck();
    await card.locator('[data-check-id="obs"].skip').waitFor();
    await card
      .getByRole("button", { name: "复制报告", exact: true })
      .click();
    const copied = JSON.parse(
      await page.evaluate(() => window.__preflightCopied),
    );
    assert.equal(copied.summary.status, "fail");
    assert.ok(
      copied.resources.some((asset) => asset.path === "/uploads/broken.png"),
    );
    await call("/api/hud-output", { enabled: false }, "PUT");
    await card.locator(".preflight-stale").waitFor();
    await call("/api/hud-output", { enabled: true }, "PUT");
    await card.locator(".preflight-scope summary").click();
    await card
      .getByRole("switch", { name: "本场使用击杀回放", exact: true })
      .click();
    await card.getByRole("button", { name: "重新检查", exact: true }).click();
    await card.locator('[data-check-id="obs"].fail').waitFor();
    await card.locator('[data-check-id="replay"].fail').waitFor();
    await page.evaluate(() => {
      window.__preflightReplay = {
        enabled: true,
        paired: true,
        synchronized: true,
        obsConnected: true,
        obsReady: true,
        peerReady: true,
        network: {
          compatibility: {
            compatible: true,
            mainVersion: "2.13.2",
            replayVersion: "2.12.2",
          },
        },
      };
    });
    const token = (
        await fs.readFile(path.join(directory, "data/gsi-token"), "utf8")
      ).trim(),
      id = "76561198000000001";
    await call("/api/mode", { mode: "live" });
    await call("/gsi", {
      auth: { token },
      provider: { appid: 730 },
      map: {
        name: "de_mirage",
        phase: "live",
        team_ct: { score: 0 },
        team_t: { score: 0 },
      },
      round: { phase: "freezetime" },
      allplayers: {
        [id]: { name: "Live", team: "CT", state: { health: 100 } },
      },
    });
    await card.getByRole("button", { name: "重新检查", exact: true }).click();
    await card.locator('[data-check-id="replay"].pass').waitFor();
    await card.locator('[data-check-id="gsi"].pass').waitFor();
    await call("/api/settings", { focus: { defaultAvatarCT: "" } }, "PATCH");
    await card.locator(".preflight-stale").waitFor();
    await card.getByRole("button", { name: "重新检查", exact: true }).click();
    await card.locator('[data-check-id="assets"].pass').waitFor();
    await card
      .getByRole("button", { name: "处理比赛ID", exact: true })
      .click();
    await page.locator(".tournament-page").waitFor();
    await page
      .locator(".sidebar nav button")
      .filter({ hasText: "导播工作台" })
      .click();
    await page.route("**/api/preflight", (route) =>
      route.fulfill({ status: 503, json: { error: "unavailable" } }),
    );
    await page.getByRole('button', { name: '开播检查', exact: true }).click();
    await page
      .locator(".preflight-content")
      .getByRole("button", { name: "开始检查", exact: true })
      .click();
    await page
      .locator('.preflight-content [data-check-id="local"].fail')
      .waitFor();
    assert.deepEqual(errors, []);
    stage('assertions passed');
  },
);
