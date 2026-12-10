import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";

const dataDir = fs.mkdtempSync(path.resolve(".local/roster-binding-v217-"));
let service = await startServer({ port: 32208, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1480, height: 1000 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const state = async () =>
  (await (await fetch(`${base}/api/state`)).json()).settings;
const request = async (route, body, method = "POST") => {
  const res = await fetch(`${base}/api/${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, await res.text());
};
const ids = ["76561198000000001", "76561198000000002", "76561198000000003"];
const players = ids.map((steamId, index) => ({
  steamId,
  name: index < 2 ? "SAME" : "THIRD",
  realName: "",
  country: "",
  avatar: "",
}));
try {
  await request("library", { players, teams: [] }, "PUT");
  await page.goto(base);
  await page.getByRole("button", { name: /赛事与队伍/ }).click();
  const a = page.locator('[data-team-roster="A"]');
  await a.getByRole("button", { name: "选择绑定选手", exact: true }).click();
  await a.getByLabel("队伍 A 绑定选手搜索", { exact: true }).fill(ids[1]);
  await a
    .locator(".roster-picker label")
    .filter({ hasText: ids[1] })
    .locator("input")
    .check();
  await a.getByLabel("队伍 A 绑定选手搜索", { exact: true }).fill("SAME");
  await a
    .locator(".roster-picker label")
    .filter({ hasText: ids[0] })
    .locator("input")
    .check();
  await a
    .getByRole("button", { name: `上移选手 ${ids[0]}`, exact: true })
    .click();
  await a.getByRole("button", { name: "保存阵容绑定", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-team-roster="A"] .lineup-names > span')
        .length === 2,
  );
  let saved = await state();
  assert.deepEqual(saved.teams.A.roster, ids.slice(0, 2));
  assert.equal(saved.library.teams.length, 1);
  const teamId = saved.teams.A.poolId;
  assert.ok(teamId.startsWith("team-"));
  assert.equal(saved.teams.A.side, "CT");
  assert.equal(saved.teams.A.series, 1);
  await a.getByRole("button", { name: "选择绑定选手", exact: true }).click();
  await a
    .getByRole("button", { name: `移除选手 ${ids[0]}`, exact: true })
    .click();
  await page.getByRole("button", { name: /战队与选手池/ }).click();
  await page
    .getByText("阵容有未保存修改，请先保存或取消。", { exact: true })
    .waitFor();
  assert.equal(await a.locator(".lineup-selected > li").count(), 1);
  await a.getByRole("button", { name: "取消", exact: true }).click();
  assert.deepEqual((await state()).teams.A.roster, ids.slice(0, 2));
  await page.getByLabel("队伍 B 战队池", { exact: true }).selectOption(teamId);
  await page.waitForFunction(
    (id) =>
      document.querySelector('[aria-label="队伍 B 战队池"]')?.value === id,
    teamId,
  );
  await page.getByRole("button", { name: /战队与选手池/ }).click();
  await page
    .locator(".library-tabs")
    .getByRole("button", { name: /战队池/ })
    .click();
  await page.locator(".library-items > button").first().click();
  await page
    .locator(".roster-picker label")
    .filter({ hasText: ids[2] })
    .locator("input")
    .check();
  await page.getByRole("button", { name: "保存档案", exact: true }).click();
  await page.getByText("已保存到本机。", { exact: true }).waitFor();
  saved = await state();
  assert.deepEqual(saved.teams.A.roster, ids);
  assert.deepEqual(saved.teams.B.roster, ids);
  assert.equal(saved.teams.B.side, "T");
  assert.equal(saved.teams.B.series, 0);
  assert.equal(saved.library.players.length, 3);
  await page.getByRole("button", { name: /赛事与队伍/ }).click();
  await page.screenshot({
    path: "test-results/roster-binding-v217.png",
    fullPage: true,
  });
  await page.reload();
  await page.getByRole("button", { name: /赛事与队伍/ }).click();
  await page.waitForFunction(
    () =>
      document.querySelectorAll('[data-team-roster="A"] .lineup-names > span')
        .length === 3,
  );
  assert.equal(await a.locator(".lineup-names > span").count(), 3);
  await service.close();
  service = await startServer({ port: 32208, dataDir });
  const restarted = await state();
  assert.deepEqual(restarted.teams.A.roster, ids);
  assert.deepEqual(restarted.library.teams[0].roster, ids);
  assert.equal(restarted.teams.A.poolId, teamId);
  assert.deepEqual(errors, []);
  const report = {
    searchBySteamId: true,
    sameNamesIndependent: true,
    reorder: true,
    cancel: true,
    createdTeamId: teamId,
    reusedInB: true,
    poolEditSynchronizesBothSlots: true,
    restartPreservesBinding: true,
    roster: ids,
    errors,
  };
  fs.writeFileSync(
    "test-results/roster-binding-v217-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(
    JSON.stringify({
      errors,
      body: (await page.locator("body").innerText()).slice(-5000),
    }),
  );
  await page.screenshot({
    path: "test-results/roster-binding-v217-failure.png",
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
  await service.close();
}
