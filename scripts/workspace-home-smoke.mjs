import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-workspace-home-"));
const outputDir = path.resolve("test-results");
fs.mkdirSync(outputDir, { recursive: true });
const service = await startServer({ port: 0, dataDir, distDir: path.resolve("dist") });
const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1480, height: 1000 } });
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/account", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ user: { id: "workspace-smoke", loginId: "studio-user", email: "studio@example.test", nickname: "Studio User", tier: "professional" }, usage: { allowed: false }, development: false }),
  }));
  await page.addInitScript(() => {
    const state = { overlay: false, displays: [], shortcuts: false, workspace: { eligible: true, canCreate: true, workspace: null, active: false, phase: "idle", error: "" } };
    Object.defineProperty(window, "desktop", { value: { invoke: async action => action === "state" ? state : {}, onState: () => () => {} } });
  });
  await page.goto(`http://127.0.0.1:${service.port}`);
  await page.getByRole("button", { name: /团队空间/ }).waitFor({ state: "visible" });
  assert.equal(await page.getByRole("button", { name: /团队空间/ }).isDisabled(), false, "paid members can manage spaces without starting a usage session");
  await page.getByRole("button", { name: /团队空间/ }).click();
  await page.getByText("创建工作空间", { exact: true }).waitFor();
  await page.getByText("加入工作空间", { exact: true }).waitFor();
  await page.screenshot({ path: path.join(outputDir, "workspace-home.png"), fullPage: true });
  await page.getByRole("button", { name: "查看账号信息" }).click();
  assert.equal(await page.locator(".account-dialog .account-workspace-settings").count(), 0, "workspace management is no longer inside account settings");
  await page.getByRole("button", { name: "关闭账号窗口" }).click();
  await page.route("**/api/account", route => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ user: { id: "personal-smoke", loginId: "studio-user", email: "studio@example.test", nickname: "Studio User", tier: "personal" }, usage: { allowed: false }, development: false }),
  }));
  await page.reload();
  await page.getByRole("button", { name: /团队空间/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /团队空间/ }).isDisabled(), true, "personal-tier workspace navigation is locked even while output is off");
  assert.equal(await page.getByRole("button", { name: /画布编辑/ }).isDisabled(), true, "personal-tier canvas navigation remains locked");
  assert.equal(await page.locator("nav").getByRole("button", { name: /比赛准备/ }).isDisabled(), false, "ordinary configuration remains available while output is off");
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, page: "workspace", paidTier: true, usageStopped: true, accountSettingsSeparated: true, errors }));
} finally {
  await browser.close();
  await service.close();
  await fs.promises.rm(dataDir, { recursive: true, force: true });
}
