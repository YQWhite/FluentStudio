import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";
import { layout } from "../shared/layout.mjs";
const dataDir = fs.mkdtempSync(path.resolve(".local/animation-ui-"));
const service = await startServer({
  dataDir,
  port: Number(process.env.FLUENT_PORT || 32196),
});
const browser = await chromium.launch({ headless: true });
const base = `http://127.0.0.1:${service.port}`,
  errors = [],
  failed = [],
  report = {};
const request = async (route, body, method = "POST") => {
  const response = await fetch(`${base}/api/${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
};
const check = async (page, selector, rect) => {
  const box = await page.locator(selector).boundingBox();
  for (const [axis, key] of [
    ["x", "x"],
    ["y", "y"],
    ["width", "w"],
    ["height", "h"],
  ])
    assert.ok(
      Math.abs(box[axis] - rect[key]) < 1.1,
      `${selector} ${axis}: ${box[axis]} != ${rect[key]}`,
    );
  return box;
};
try {
  const studio = await browser.newPage({
    viewport: { width: 1480, height: 1000 },
  });
  const capture = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
  });
  for (const page of [studio, capture]) {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (r) => {
      if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
    });
  }
  await studio.goto(base);
  await studio.getByRole("button", { name: "模拟对局", exact: true }).click();
  await capture.goto(`${base}/preview`);
  await capture.waitForFunction(() => window.__radarStats?.fps > 0);
  await capture.waitForTimeout(500);
  report.scoreboard = await check(capture, ".scoreboard", layout.scoreboard);
  report.roster = await check(capture, ".roster.left", layout.rosterLeft);
  report.focus = await check(capture, ".focus-card", layout.focus);
  const first = await capture
    .locator(".roster.left .player-row")
    .first()
    .boundingBox();
  assert.equal(Math.round(first.y), 656);
  assert.equal(Math.round(first.height), 72);
  assert.equal(Math.round(first.width), 310);
  const dead = await capture
    .locator(".roster.right .player-row.dead")
    .first()
    .boundingBox();
  assert.equal(Math.round(dead.x), 1688);
  assert.equal(Math.round(dead.width), 216);
  for (const [w, h] of [
    [2560, 1440],
    [3840, 2160],
  ]) {
    await capture.setViewportSize({ width: w, height: h });
    await capture.waitForTimeout(200);
    const b = await capture.locator(".scoreboard").boundingBox();
    assert.ok(Math.abs(b.x - (760 * w) / 1920) < 1);
    assert.ok(Math.abs(b.width - (400 * w) / 1920) < 1);
  }
  await capture.screenshot({ path: "test-results/beijing-4k.png" });
  await capture.setViewportSize({ width: 1920, height: 1080 });
  await request("demo", { scenario: "pause" });
  await capture.locator(".timeout-badge").waitFor();
  await capture.locator(".scoreboard").waitFor({ state: "detached" });
  await capture.waitForTimeout(600);
  report.summary = await check(
    capture,
    ".economy-summary",
    layout.economySummary,
  );
  report.equipmentLeft = await check(
    capture,
    ".equipment-table.left",
    layout.equipmentLeft,
  );
  report.equipmentRight = await check(
    capture,
    ".equipment-table.right",
    layout.equipmentRight,
  );
  report.brand = await check(capture, ".timeout-brand", layout.timeoutBrand);
  assert.equal(await capture.locator(".equipment-row").count(), 10);
  assert.equal(await capture.locator(".radar-canvas").count(), 0);
  await capture.screenshot({ path: "test-results/beijing-timeout.png" });
  await request("demo", { scenario: "round" });
  await capture.locator(".winner-panel").waitFor();
  await capture.waitForTimeout(700);
  await capture.screenshot({ path: "test-results/round-win.png" });
  await capture.locator(".show-impact").waitFor();
  report.roundImpact = true;
  await request("demo", { scenario: "defuse" });
  await capture.locator(".defuse-countdown").waitFor();
  await capture.waitForTimeout(500);
  await capture.screenshot({ path: "test-results/defuse.png" });
  await request("demo", { scenario: "motion" });
  await capture.locator(".damage-trail").first().waitFor({ timeout: 7000 });
  await capture
    .locator('[data-steamid="demo-2"].dead')
    .waitFor({ timeout: 4000 });
  await capture
    .locator(".focus-bar>strong")
    .filter({ hasText: "kyousuke" })
    .waitFor({ timeout: 5000 });
  report.damageAndDeath = true;
  await request("demo", { scenario: "normal" });
  await capture.locator("canvas").waitFor();
  await studio.locator(".sidebar nav").getByRole("button", { name: /比赛准备/ }).click();
  await studio
    .getByRole("navigation", { name: "比赛准备分区" })
    .getByRole("button", { name: /战队与选手池/ })
    .click();
  await studio.getByRole("button", { name: "添加选手", exact: true }).click();
  const idA = "76561198000000001",
    idB = "76561198000000002";
  await studio.getByLabel("SteamID64", { exact: true }).fill(idA);
  await studio.getByLabel("比赛显示名", { exact: true }).fill("SAME");
  await studio
    .getByLabel("上传选手头像", { exact: true })
    .setInputFiles("electron/icon.png");
  await studio
    .getByRole("dialog", { name: "裁剪选手头像" })
    .getByRole("button", { name: "应用裁剪并上传", exact: true })
    .click();
  await studio.locator(".pool-large-thumb img").waitFor();
  await studio.getByRole("button", { name: "保存档案", exact: true }).click();
  await studio.getByText("已保存到本机。", { exact: true }).waitFor();
  assert.equal(
    await studio.getByLabel("SteamID64", { exact: true }).isDisabled(),
    true,
  );
  await studio.getByRole("button", { name: "添加选手", exact: true }).click();
  await studio.getByLabel("SteamID64", { exact: true }).fill(idB);
  await studio.getByLabel("比赛显示名", { exact: true }).fill("SAME");
  await studio.getByRole("button", { name: "保存档案", exact: true }).click();
  await studio.getByText("已保存到本机。", { exact: true }).waitFor();
  assert.equal(await studio.locator(".library-items>button").count(), 2);
  await studio
    .locator(".library-items>button")
    .filter({ hasText: idA })
    .click();
  await studio.getByLabel("比赛显示名", { exact: true }).fill("ALPHA");
  await studio
    .locator("nav")
    .getByRole("button", { name: /导播总览/ })
    .click();
  await studio
    .getByText("选手池有未保存修改，请先保存或取消编辑。", { exact: true })
    .waitFor();
  assert.equal(
    await studio.getByLabel("SteamID64", { exact: true }).count(),
    1,
  );
  await studio.getByRole("button", { name: "保存档案", exact: true }).click();
  await studio.getByText("已保存到本机。", { exact: true }).waitFor();
  await studio.getByRole("button", { name: /战队池/ }).click();
  await studio.getByRole("button", { name: "添加战队", exact: true }).click();
  await studio.locator(".library-editor").getByLabel("完整队名", { exact: true }).fill("REFERENCE TEAM");
  await studio.locator(".library-editor").getByLabel("战队缩写", { exact: true }).fill("REF");
  await studio
    .locator(".roster-picker label")
    .filter({ hasText: idA })
    .locator("input")
    .check();
  await studio
    .locator(".roster-picker label")
    .filter({ hasText: idB })
    .locator("input")
    .check();
  await studio.getByRole("button", { name: "保存档案", exact: true }).click();
  await studio.getByText("已保存到本机。", { exact: true }).waitFor();
  await studio
    .getByRole("button", { name: "套用到队伍 A", exact: true })
    .click();
  await studio.getByText("已套用到队伍 A", { exact: true }).waitFor();
  await studio.screenshot({
    path: "test-results/library-teams.png",
    fullPage: true,
  });
  let state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.settings.teams.A.name, "REFERENCE TEAM");
  assert.equal(state.settings.teams.A.side, "CT");
  assert.equal(state.settings.teams.A.series, 1);
  assert.deepEqual(state.settings.teams.A.roster, [idA, idB]);
  assert.equal(state.settings.library.players.length, 2);
  await request("mode", { mode: "live" });
  const cfg = await (await fetch(`${base}/api/gsi-config`)).text(),
    token = /"token" "([a-f0-9]+)"/.exec(cfg)[1];
  const gsi = await fetch(`${base}/gsi`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: {},
      auth: { token },
      map: { name: "de_mirage" },
      phase_countdowns: { phase: "live", phase_ends_in: 90 },
      player: { steamid: idA },
      allplayers: {
        [idA]: {
          name: "Renamed in game",
          team: "CT",
          state: { health: 100 },
          observer_slot: 3,
        },
        [idB]: {
          name: "Another game name",
          team: "T",
          state: { health: 100 },
          observer_slot: 7,
        },
      },
    }),
  });
  assert.equal(gsi.status, 200);
  await capture
    .locator(`[data-steamid="${idA}"] .player-info>strong`)
    .filter({ hasText: "ALPHA" })
    .waitFor();
  await capture
    .locator(`[data-steamid="${idB}"] .player-info>strong`)
    .filter({ hasText: "SAME" })
    .waitFor();
  report.steamIdIdentity = true;
  await studio
    .locator(".library-tabs")
    .getByRole("button", { name: /选手池/ })
    .click();
  await studio
    .locator(".library-items>button")
    .filter({ hasText: idA })
    .click();
  await studio.screenshot({
    path: "test-results/library-players.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
  report.errors = errors;
  report.failedRequests = failed;
  report.library = state.settings.library;
  fs.writeFileSync(
    "test-results/animation-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
