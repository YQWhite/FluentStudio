import { chromium, _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";
const out = path.resolve("test-results");
fs.mkdirSync(out, { recursive: true });
const service = await startServer({
  port: Number(process.env.FLUENT_PORT || 32196),
  dataDir: path.resolve(".local/browser-smoke"),
});
const browser = await chromium.launch({ headless: true });
const errors = [],
  failed = [];
const report = {};
const base = `http://127.0.0.1:${service.port}`;
try {
  const page = await browser.newPage({
    viewport: { width: 1480, height: 1000 },
    deviceScaleFactor: 1,
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400)
      failed.push(`${response.status()} ${response.url()}`);
  });
  await page.goto(base);
  await page.getByRole("button", { name: "模拟对局", exact: true }).click();
  const preview = page.frameLocator("iframe");
  await preview.locator(".player-row").first().waitFor();
  await preview.locator(".radar-canvas canvas").waitFor();
  await page.screenshot({ path: path.join(out, "studio.png"), fullPage: true });
  for (const label of [
    "导播总览",
    "比赛准备",
    "团队空间",
    "原生小地图",
    "输出与捕获",
    "连接与设置",
  ]) {
    if (label === "团队空间") {
      const workspaceNav = page.locator("nav").getByRole("button", { name: /团队空间/ });
      assert.equal(await workspaceNav.isDisabled(), true, "logged-out accounts cannot open the team-space page");
      continue;
    }
    await page
      .locator("nav")
      .getByRole("button", { name: new RegExp(label) })
      .click();
    assert.equal(await page.locator("h1").count(), 1);
  }
  await page
    .locator("nav")
    .getByRole("button", { name: /输出与捕获/ })
    .click();
  await page.getByRole("combobox", { name: "输出分辨率" }).selectOption("3840");
  await page.waitForTimeout(200);
  const capture = await browser.newPage({
    viewport: { width: 3840, height: 2160 },
  });
  capture.on("pageerror", (e) => errors.push(e.message));
  capture.on("response", (r) => {
    if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
  });
  await capture.goto(`${base}/overlay`);
  await capture.waitForFunction(() => window.__radarStats?.fps > 0);
  assert.equal(await capture.locator("video").count(), 0);
  assert.equal(await capture.locator(".player-row").count(), 10);
  const alpha = await capture.evaluate(
    () => getComputedStyle(document.body).backgroundColor,
  );
  assert.equal(alpha, "rgba(0, 0, 0, 0)");
  const radarWidth = (await (await fetch(`${base}/api/settings`)).json()).radar
    .size;
  assert.equal(
    await capture.locator("canvas").evaluate((c) => c.width),
    radarWidth * 2,
  );
  await capture.screenshot({
    path: path.join(out, "overlay-4k.png"),
    omitBackground: true,
  });
  for (const [w, h] of [
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
  ]) {
    await capture.setViewportSize({ width: w, height: h });
    await capture.waitForTimeout(200);
    const bounds = await capture.locator(".scoreboard").boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= w);
    report[`${w}x${h}`] = bounds;
  }
  await page
    .locator("nav")
    .getByRole("button", { name: /导播总览/ })
    .click();
  await page.getByRole("button", { name: "40 组烟火", exact: true }).click();
  await capture.waitForFunction(() => window.__radarStats?.effects === 40);
  await capture.waitForTimeout(1500);
  report.stress = await capture.evaluate(() => window.__radarStats);
  await page.getByRole("switch", { name: "原生小地图", exact: true }).click();
  await capture.locator("canvas").waitFor({ state: "detached" });
  await page.getByRole("switch", { name: "原生小地图", exact: true }).click();
  await capture.locator("canvas").waitFor();
  await capture.goto(`${base}/overlay?mainthread`);
  await capture.waitForFunction(() => window.__radarStats?.mode === "fallback");
  report.canvasFallback = true;
  await capture.goto(`${base}/overlay?layer=radar`);
  await capture.locator("canvas").waitFor();
  assert.equal(await capture.locator(".scoreboard").count(), 0);
  await capture.goto(`${base}/overlay?layer=hud`);
  await capture.locator(".scoreboard").waitFor();
  assert.equal(await capture.locator("canvas").count(), 0);
  await page.getByRole("button", { name: "炸弹已安放", exact: true }).click();
  await capture.locator(".score-clock.bomb").waitFor();
  await page.getByRole("button", { name: "正常对局", exact: true }).click();
  await page.screenshot({
    path: path.join(out, "studio-final.png"),
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
} finally {
  await browser.close();
  await service.close();
}
const env = {
  ...process.env,
  FLUENT_DATA_DIR: path.resolve(".local/electron-smoke"),
  FLUENT_DIAGNOSTICS: "1",
  FLUENT_PORT: String(service.port),
  FLUENT_INSTANCE_DIR: path.resolve(".local/electron-smoke-instance"),
};
delete env.ELECTRON_RUN_AS_NODE;
const desktop = await electron.launch({ args: ["."], env });
try {
  const page = await desktop.firstWindow();
  const gsiPrompt = page.getByTestId("gsi-install-prompt");
  if (await gsiPrompt.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await gsiPrompt.locator(".gsi-prompt-footer button").click();
  }
  const hlaePrompt = page.getByTestId("hlae-setup-prompt");
  if (await hlaePrompt.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await hlaePrompt.locator(".gsi-prompt-footer button").click();
  }
  await page.getByRole("button", { name: "模拟对局", exact: true }).click();
  await page.getByRole("button", { name: "开启屏幕遮罩", exact: true }).click();
  await page
    .getByRole("button", { name: "关闭屏幕遮罩", exact: true })
    .waitFor();
  await page.waitForTimeout(1800);
  const windows = await desktop.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().map((w) => ({
      title: w.getTitle(),
      pid: w.webContents.getOSProcessId(),
      focusable: w.isFocusable(),
      alwaysOnTop: w.isAlwaysOnTop(),
      bounds: w.getBounds(),
      url: w.webContents.getURL(),
    })),
  );
  report.renderers = windows;
  assert.equal(windows.length, 2);
  assert.equal(new Set(windows.map((w) => w.pid)).size, 2);
  const overlay = windows.find((w) => w.url.includes("layer=all"));
  assert.ok(overlay);
  const overlayPage = desktop.windows().find((window) => window.url().includes("layer=all"));
  assert.ok(overlayPage);
  const setScene = async (scene) => {
    const response = await fetch(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ broadcast: { scene, motion: "full" } }),
    });
    assert.equal(response.status, 200);
  };
  await setScene("veto");
  const gradient = overlayPage.locator('.bp-flow-upper');
  await gradient.waitFor();
  report.desktopVetoFlow = await gradient.evaluate((element) => getComputedStyle(element).backgroundImage.startsWith("conic-gradient"));
  assert.ok(report.desktopVetoFlow);
  await setScene("game");
  await gradient.waitFor({ state: "detached" });
  await desktop.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().includes("layer=all"))
      .webContents.forcefullyCrashRenderer();
  });
  const deadline = Date.now() + 10000;
  let recovered;
  do {
    await new Promise((resolve) => setTimeout(resolve, 200));
    recovered = await desktop.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes("layer=all"))
        ?.webContents.getOSProcessId(),
    );
  } while (Date.now() < deadline && (!recovered || recovered === overlay.pid));
  assert.ok(recovered && recovered !== overlay.pid);
  report.overlayRecovery = true;
  await page.getByRole("button", { name: "关闭屏幕遮罩", exact: true }).click();
  await page.getByRole("button", { name: "收起到托盘", exact: true }).click();
  assert.equal(
    await desktop.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().endsWith("/"))
        ?.isVisible(),
    ),
    false,
  );
  report.trayHide = true;
  report.errors = errors;
  report.failedRequests = failed;
} finally {
  await desktop.close();
}
fs.writeFileSync(
  path.join(out, "report.json"),
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify(report, null, 2));
