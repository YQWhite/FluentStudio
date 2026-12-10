import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";
import { startServer } from "../server/index.mjs";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-workflow-"));
let service, vite, browser;
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  const proxy = {
    target,
    configure(instance) {
      instance.on("proxyReq", (req) => req.removeHeader("origin"));
      instance.on("proxyReqWs", (req) => req.removeHeader("origin"));
    },
  };
  vite = await createViteServer({
    server: {
      port: 0,
      host: "127.0.0.1",
      hmr: false,
      proxy: {
        "/api": proxy,
        "/uploads": proxy,
        "/socket.io": { ...proxy, ws: true },
      },
    },
  });
  await vite.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1480, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}`);
  const primaryNav = page.locator(".sidebar nav");
  await primaryNav.getByRole("button").first().waitFor();
  for (const section of [/导播总览/, /比赛准备/, /画布编辑/]) {
    assert.equal(await primaryNav.getByRole("button", { name: section }).count(), 1);
  }
  await page.getByRole("button", { name: "阵容介绍", exact: true }).click();
  await page.waitForFunction(
    async () =>
      (await (await fetch("/api/settings")).json()).broadcast.scene ===
      "lineup",
  );
  await page.getByRole("button", { name: "比赛 HUD", exact: true }).click();
  await page.waitForFunction(
    async () =>
      (await (await fetch("/api/settings")).json()).broadcast.scene === "game",
  );
  await page.getByLabel("显示赞助商横幅", { exact: true }).click();
  await page.waitForFunction(
    async () =>
      (await (await fetch("/api/settings")).json()).sponsors.enabled === false,
  );
  await page.getByLabel("自动跟随换边", { exact: true }).click();
  await page.waitForFunction(
    async () =>
      (await (await fetch("/api/settings")).json()).matchRules.autoSides ===
      false,
  );
  await page.getByLabel("显示选手头像", { exact: true }).click();
  await page.waitForFunction(
    async () =>
      (await (await fetch("/api/settings")).json()).focus.showAvatar === false,
  );
  assert.equal(
    await page.getByLabel("显示头像背景", { exact: true }).isDisabled(),
    true,
  );
  await page.getByLabel("主标题", { exact: true }).fill("Smoke announcement");
  await page.getByLabel("主标题", { exact: true }).press("Tab");
  await page.getByRole("button", { name: "播出公告", exact: true }).click();
  await page.waitForFunction(async () => {
    const s = await (await fetch("/api/settings")).json();
    return (
      s.announcement.visible &&
      s.visible.announcement &&
      s.announcement.title === "Smoke announcement"
    );
  });
  await page.locator(".onair-maps summary").click();
  await page
    .getByLabel("地图 1 名称", { exact: true })
    .waitFor({ state: "visible" });
  await primaryNav.getByRole("button", { name: /比赛准备/ }).click();
  await page.getByRole("heading", { name: "赛事标识", exact: true }).waitFor();
  await page
    .getByLabel("赛事名称", { exact: true })
    .fill("Workflow tournament");
  await page.getByLabel("赛事名称", { exact: true }).press("Tab");
  await page.waitForFunction(
    async () =>
      (await (await fetch("/api/settings")).json()).event ===
      "Workflow tournament",
  );
  await page
    .getByRole("navigation", { name: "比赛准备分区" })
    .getByRole("button", { name: /战队与选手池/ })
    .click();
  const library = page.locator('[data-match-section="library"]');
  await library.getByRole("button", { name: "添加选手", exact: true }).click();
  await library.getByLabel("比赛显示名", { exact: true }).fill("Unsaved draft");
  await library.locator("summary").click();
  await page
    .getByRole("navigation", { name: "比赛准备分区" })
    .getByRole("button", { name: /战队与选手池/ })
    .click();
  assert.equal(
    await library.getByLabel("比赛显示名", { exact: true }).inputValue(),
    "Unsaved draft",
  );
  await primaryNav.getByRole("button", { name: /导播总览/ }).click();
  assert.equal(
    await page.getByRole("heading", { level: 1 }).innerText(),
    "比赛准备/",
  );
  await page
    .getByRole("status")
    .filter({ hasText: "选手池有未保存修改" })
    .waitFor();
  await library.getByRole("button", { name: "取消编辑", exact: true }).click();
  await primaryNav.getByRole("button", { name: /导播总览/ }).click();
  await page
    .getByRole("heading", { level: 1 })
    .filter({ hasText: "导播总览" })
    .waitFor();
  await page.waitForFunction(() => window.scrollY === 0);
  fs.mkdirSync("test-results", { recursive: true });
  for (const width of [1000, 1480]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
      `Unexpected horizontal overflow at ${width}px`,
    );
    await page.screenshot({
      path: `test-results/workflow-overview-${width}.png`,
      fullPage: true,
    });
    await primaryNav.getByRole("button", { name: /比赛准备/ }).click();
    await page
      .getByRole("heading", { level: 1 })
      .filter({ hasText: "比赛准备" })
      .waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
      `Match preparation overflow at ${width}px`,
    );
    await page.screenshot({
      path: `test-results/workflow-preparation-${width}.png`,
      fullPage: true,
    });
    await primaryNav.getByRole("button", { name: /导播总览/ }).click();
    await page
      .getByRole("heading", { level: 1 })
      .filter({ hasText: "导播总览" })
      .waitFor();
    await page.waitForFunction(() => window.scrollY === 0);
  }
  await page.screenshot({
    path: "test-results/workflow-overview.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  process.stdout.write(
    JSON.stringify({
      ok: true,
      groupedMatch: true,
      onAirControls: true,
      mapToolsInOverview: true,
      draftPreserved: true,
      widths: [1000, 1480],
    }) + "\n",
  );
} finally {
  await browser?.close();
  await vite?.close();
  await service?.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
