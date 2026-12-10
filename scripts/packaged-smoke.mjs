import { _electron as electron } from "playwright";
import path from "node:path";
import fs from "node:fs";
import assert from "node:assert/strict";
import { inspectRadarInWindow } from "./render-check.mjs";
const env = {
  ...process.env,
  FLUENT_DATA_DIR: path.resolve(".local/packaged-smoke"),
  FLUENT_PORT: "32196",
  FLUENT_INSTANCE_DIR: path.resolve(".local/packaged-instance"),
};
const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
delete env.ELECTRON_RUN_AS_NODE;
const desktop = await electron.launch({
  executablePath: path.resolve(
    manifest.build.directories.output,
    "win-unpacked/Fluent Observer.exe",
  ),
  args: [],
  env,
});
const errors = [];
try {
  const page = await desktop.firstWindow();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.getByRole("button", { name: "模拟对局", exact: true }).click();
  await page.frameLocator("iframe").locator(".player-row").first().waitFor();
  await page.waitForTimeout(1200);
  const preview = page.frames().find((f) => f.url().includes("/preview"));
  // Inspect complete window frames. An element-only screenshot can force a canvas
  // repaint and miss the intermittent blank radar seen in the real console.
  const radarChecks = {};
  const captureRadar = async (name, windowPage = page, frame = preview) => {
    await frame.locator(".radar-canvas canvas").waitFor();
    await frame.waitForFunction(() => window.__radarStats?.fps > 0);
    await windowPage.waitForTimeout(600);
    const png = await windowPage.screenshot({
      ...(name === "initial" ? { path: "test-results/desktop-exe.png" } : {}),
      ...(name === "native"
        ? { path: "test-results/desktop-radar-layer.png" }
        : {}),
      fullPage: true,
      omitBackground: frame === windowPage,
    });
    const check = await inspectRadarInWindow(windowPage, frame, png);
    radarChecks[name] = check;
    assert.ok(check.ratio > 0.1, `${name}: 整窗画面缺失雷达 (${check.ratio})`);
    return check;
  };
  await captureRadar("initial");
  await preview.locator(".radar-canvas").evaluate((node) => {
    node.style.visibility = "hidden";
  });
  const hiddenPng = await page.screenshot({ fullPage: true });
  const negativeControl = await inspectRadarInWindow(page, preview, hiddenPng);
  assert.ok(negativeControl.ratio < 0.03, "像素检查应能识别隐藏的小地图");
  await preview.locator(".radar-canvas").evaluate((node) => {
    node.style.removeProperty("visibility");
  });
  await captureRadar("restored");
  await desktop.evaluate(({ BrowserWindow }) => {
    const control = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().endsWith(":32196/"),
    );
    control.setSize(1280, 850);
  });
  await captureRadar("resized");
  await desktop.evaluate(({ BrowserWindow }) => {
    const control = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().endsWith(":32196/"),
    );
    control.setSize(1480, 1000);
  });
  await captureRadar("resizeRestored");
  const result = await desktop.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    version: app.getVersion(),
    appPath: app.getAppPath(),
  }));
  assert.equal(result.packaged, true);
  assert.equal(result.version, manifest.version);
  await page.getByRole("button", { name: "开启屏幕遮罩", exact: true }).click();
  await page
    .getByRole("button", { name: "关闭屏幕遮罩", exact: true })
    .waitFor();
  await page.waitForTimeout(1200);
  const layerCount = await desktop.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().filter((w) =>
        w.webContents.getURL().includes("/overlay?layer="),
      ).length,
  );
  assert.equal(layerCount, 3);
  const nativeRadar = desktop
    .windows()
    .find((w) => w.url().includes("layer=radar"));
  nativeRadar.on("pageerror", (e) => errors.push(e.message));
  await captureRadar("native", nativeRadar, nativeRadar);
  await page
    .getByRole("button", { name: "下包与烟雾状态", exact: true })
    .click();
  await preview
    .locator('[data-action="planting"] .player-action-icon')
    .waitFor();
  assert.equal(
    await preview.locator('[data-smoked="true"] .player-smoke').count(),
    1,
  );
  const hud = desktop.windows().find((w) => w.url().includes("layer=hud"));
  await hud.locator(".bomb-arrival").waitFor();
  await page.evaluate(async () => {
    await fetch("/api/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario: "pause" }),
    });
  });
  const announcement = desktop
    .windows()
    .find((w) => w.url().includes("layer=announcement"));
  announcement.on("pageerror", (e) => errors.push(e.message));
  await announcement.locator(".equipment-row").first().waitFor();
  assert.equal(await announcement.locator(".equipment-row").count(), 10);
  await announcement.waitForTimeout(600);
  await announcement.screenshot({
    path: "test-results/desktop-timeout-layer.png",
    omitBackground: true,
  });
  await page.evaluate(async () => {
    await fetch("/api/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario: "normal" }),
    });
  });
  await captureRadar("afterTimeout");
  await captureRadar("nativeAfterTimeout", nativeRadar, nativeRadar);
  await page.getByRole("button", { name: "关闭屏幕遮罩", exact: true }).click();
  await page.getByRole("button", { name: "开启屏幕遮罩", exact: true }).click();
  await captureRadar("nativeAfterToggle", nativeRadar, nativeRadar);
  await page.getByRole("button", { name: "关闭屏幕遮罩", exact: true }).click();
  assert.deepEqual(errors, []);
  fs.writeFileSync(
    "test-results/packaged.json",
    JSON.stringify(
      {
        ...result,
        layerCount,
        radarChecks,
        negativeControl,
        timeoutRows: 10,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify(
      { ...result, layerCount, radarChecks, negativeControl, errors },
      null,
      2,
    ),
  );
} finally {
  await desktop.close();
}
