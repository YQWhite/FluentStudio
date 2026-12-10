import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/map-veto-v217-"));
const service = await startServer({ port: 32207, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const browser = await chromium.launch({ headless: true });
const studio = await browser.newPage({
  viewport: { width: 1480, height: 1000 },
});
const hud = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const errors = [];
for (const page of [studio, hud])
  page.on("pageerror", (error) => errors.push(error.message));
const request = async (route, body) => {
  const response = await fetch(base + route, {
    method: body ? "PATCH" : "GET",
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.ok(response.ok, await response.clone().text());
  return response.json();
};
const read = async () => (await request("/api/state")).settings;
const wait = async (condition) => {
  for (let attempt = 0; attempt < 80; attempt++) {
    const settings = await read();
    if (condition(settings)) return settings;
    await studio.waitForTimeout(40);
  }
  throw new Error("Timed out waiting for persisted BP edit");
};
try {
  const original = {
    map: "Workshop Arena",
    picker: "LEGACY TEAM PICK",
    score: "OVERTIME",
    state: "next",
  };
  await request("/api/settings", {
    mapScoreSync: false,
    veto: [original],
    matchRules: { bestOf: 5 },
  });
  await studio.goto(base);
  await hud.goto(base + "/overlay");
  await studio.getByRole("button", { name: /图层与播报/ }).click();
  await studio.getByLabel("地图 1 名称", { exact: true }).waitFor();
  assert.equal(
    await studio.getByLabel("地图 1 名称", { exact: true }).inputValue(),
    original.map,
  );
  assert.equal(
    await studio.getByLabel("地图 1 选择方", { exact: true }).inputValue(),
    "saved",
  );
  await studio.getByLabel("地图 1 队伍 A 比分", { exact: true }).focus();
  await studio
    .getByRole("heading", { name: "地图 BP 序列", exact: true })
    .click();
  assert.deepEqual(
    (await read()).veto,
    [original],
    "Merely focusing a legacy score must preserve it",
  );

  await studio.getByLabel("地图 1 名称", { exact: true }).selectOption("Dust2");
  await wait((s) => s.veto[0].map === "Dust2");
  await studio.getByLabel("地图 1 选择方", { exact: true }).selectOption("A");
  await wait((s) => s.veto[0].picker === `${s.teams.A.name} PICK`);
  await studio
    .getByLabel("地图 1 状态", { exact: true })
    .selectOption("complete");
  await wait((s) => s.veto[0].state === "complete");
  await studio.getByLabel("地图 1 队伍 A 比分", { exact: true }).fill("13");
  await studio.getByLabel("地图 1 队伍 B 比分", { exact: true }).fill("11");
  await studio.getByLabel("地图 1 队伍 B 比分", { exact: true }).press("Enter");
  const edited = await wait((s) => s.veto[0].score === "13 : 11");
  assert.equal(edited.veto[0].map, "Dust2");
  await hud.waitForFunction(
    () => document.querySelector(".veto-item strong")?.textContent === "DUST2",
  );
  assert.equal(
    await hud.locator(".veto-item img.veto-logo").count(),
    1,
    "A/B picker must still resolve the HUD team logo",
  );
  assert.match(await hud.locator(".veto-item").innerText(), /13 : 11/);

  await studio
    .getByRole("button", { name: "补齐 BO5 地图", exact: true })
    .click();
  const filled = await wait((s) => s.veto.length === 5);
  assert.deepEqual(
    filled.veto[0],
    edited.veto[0],
    "Filling must preserve edited maps and results",
  );
  assert.equal(
    new Set(filled.veto.map((row) => row.map)).size,
    5,
    "New maps should avoid duplicates",
  );
  await studio.getByLabel("上移地图 2", { exact: true }).click();
  const moved = await wait((s) => s.veto[1].map === "Dust2");
  assert.deepEqual(
    moved.veto[1],
    edited.veto[0],
    "Reordering must move the complete row",
  );
  await studio.getByLabel("下移地图 1", { exact: true }).click();
  await wait((s) => s.veto[0].map === "Dust2");
  await studio.getByRole("button", { name: /赛事与队伍/ }).click();
  await studio.getByLabel("系列赛规则", { exact: true }).selectOption("1");
  await wait((s) => s.matchRules.bestOf === 1);
  await studio.getByRole("button", { name: /图层与播报/ }).click();
  assert.equal(
    (await read()).veto.length,
    5,
    "Changing BO must not discard configured maps",
  );
  await studio
    .getByText("地图数量多于 BO1，保留现有配置，可手动删除多余地图。", {
      exact: true,
    })
    .waitFor();

  await studio.getByLabel("删除地图 2", { exact: true }).click();
  await wait((s) => s.veto.length === 4);
  for (let count = 5; count <= 7; count++) {
    await studio.getByRole("button", { name: "添加地图", exact: true }).click();
    await wait((s) => s.veto.length === count);
  }
  await studio.locator(".map-veto-row").nth(6).waitFor();
  assert.ok(
    await studio
      .getByRole("button", { name: "添加地图", exact: true })
      .isDisabled(),
  );
  await studio.getByLabel("清除地图 1 比分", { exact: true }).click();
  await wait((s) => s.veto[0].score === "");
  await studio
    .getByLabel("地图 1 选择方", { exact: true })
    .selectOption("decider");
  await wait((s) => s.veto[0].picker === "DECIDER");

  const editor = studio.locator(".map-veto-editor");
  await editor.screenshot({ path: "test-results/map-veto-v217.png" });
  const desktopOverflow = await editor.evaluate(
    (el) => el.scrollWidth - el.clientWidth,
  );
  assert.ok(
    desktopOverflow <= 1,
    `BP editor overflows by ${desktopOverflow}px`,
  );
  await studio.setViewportSize({ width: 900, height: 1000 });
  await studio.waitForTimeout(100);
  const compactOverflow = await editor.evaluate(
    (el) => el.scrollWidth - el.clientWidth,
  );
  assert.ok(
    compactOverflow <= 1,
    `Compact BP editor overflows by ${compactOverflow}px`,
  );
  await editor.screenshot({ path: "test-results/map-veto-v217-compact.png" });
  for (let count = 6; count >= 0; count--) {
    await studio.getByLabel("删除地图 1", { exact: true }).click();
    await wait((s) => s.veto.length === count);
  }
  await studio
    .getByRole("button", { name: "补齐 BO1 地图", exact: true })
    .click();
  await wait((s) => s.veto.length === 1);
  await studio.setViewportSize({ width: 1480, height: 1000 });
  await studio.reload();
  await studio.getByRole("button", { name: /图层与播报/ }).click();
  await studio.locator(".map-veto-row").first().waitFor();
  assert.equal(await studio.locator(".map-veto-row").count(), 1);
  assert.deepEqual(errors, []);
  const report = {
    legacyPreserved: true,
    dropdowns: true,
    numericScores: true,
    hudPickerLogo: true,
    fillWithoutLoss: true,
    reorder: true,
    boChangePreserved: true,
    sevenMapLimit: true,
    clearScores: true,
    emptyRebuild: true,
    reloadPersistence: true,
    desktopOverflow,
    compactOverflow,
    errors,
  };
  fs.writeFileSync(
    "test-results/map-veto-v217-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
