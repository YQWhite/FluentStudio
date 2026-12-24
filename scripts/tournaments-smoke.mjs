import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";
import { startServer } from "../server/index.mjs";

const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), "fluent-tournaments-ui-"),
);
const evidence = path.resolve("test-results/tournaments");
fs.mkdirSync(evidence, { recursive: true });
let service, vite, browser, page;
const errors = [];
try {
  service = await startServer({ port: 0, dataDir: directory });
  const target = `http://127.0.0.1:${service.port}`;
  async function request(
    route,
    body,
    method = body === undefined ? "GET" : "POST",
  ) {
    const response = await fetch(target + route, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  const fixture = JSON.parse(
    fs.readFileSync("public/examples/tournament-data.example.json", "utf8"),
  );
  await request("/api/tournaments/import", fixture);
  await request("/api/mode", { mode: "demo" });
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
        "/gsi": proxy,
        "/socket.io": { ...proxy, ws: true },
      },
    },
  });
  await vite.listen();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto(base);
  await page.locator("[data-language-gate]").waitFor();
  await page.locator("[data-language-selection]").selectOption("zh-CN");
  await page.locator("[data-language-confirm]").click();
  await page.locator("[data-language-gate]").waitFor({ state: "detached" });
  const onboarding = page.locator("dialog.li-modal");
  if (
    await onboarding
      .waitFor({ state: "visible", timeout: 5000 })
      .then(() => true)
      .catch(() => false)
  )
    await onboarding.getByRole("button", { name: "使用手动剪选" }).click();
  await page
    .locator(".sidebar nav button")
    .filter({ hasText: "锦标赛管理" })
    .click();
  await page.locator(".tournament-page").waitFor();
  await page
    .getByRole("combobox", { name: "选择锦标赛" })
    .selectOption(fixture.tournamentId);
  const tabs = page.getByRole("navigation", { name: "锦标赛分区" });
  const originalCup = (await request("/api/settings")).tournaments.items[0];
  await page.getByRole("button", { name: "新建锦标赛", exact: true }).click();
  let newCupForm = page.getByRole("dialog", { name: "编辑锦标赛" });
  await newCupForm
    .getByRole("textbox", { name: "锦标赛 ID", exact: true })
    .fill("ui-new-cup");
  await newCupForm.getByRole("button", { name: "保存", exact: true }).click();
  await newCupForm.waitFor({ state: "detached" });
  let created = (await request("/api/settings")).tournaments.items;
  assert.deepEqual(
    created.find((row) => row.id === originalCup.id),
    originalCup,
  );
  assert.deepEqual(created.find((row) => row.id === "ui-new-cup").matches, []);
  await page.getByRole("button", { name: "新建锦标赛", exact: true }).click();
  newCupForm = page.getByRole("dialog", { name: "编辑锦标赛" });
  await newCupForm
    .getByRole("textbox", { name: "锦标赛 ID", exact: true })
    .fill(originalCup.id);
  await newCupForm.getByRole("button", { name: "保存", exact: true }).click();
  await newCupForm.getByRole("alert").filter({ hasText: "已存在" }).waitFor();
  assert.deepEqual(
    (await request("/api/settings")).tournaments.items.find(
      (row) => row.id === originalCup.id,
    ),
    originalCup,
  );
  await newCupForm.getByRole("button", { name: "取消", exact: true }).click();
  await request("/api/tournaments/import", {
    format: "fluent-tournament-data",
    version: 1,
    tournamentId: "ui-new-cup",
    teams: [
      { id: "a", name: "Correction A" },
      { id: "b", name: "Correction B" },
    ],
    matches: [
      {
        id: "correction",
        name: "Correction match",
        teamAId: "a",
        teamBId: "b",
      },
    ],
  });
  await page
    .getByRole("combobox", { name: "选择锦标赛" })
    .selectOption("ui-new-cup");
  await tabs.getByRole("button", { name: "赛程", exact: true }).click();
  await page
    .locator(".tournament-table tbody tr")
    .filter({ hasText: "Correction match" })
    .locator("td")
    .first()
    .click();
  const enterResult = async (a, b, adjudication = false) => {
    await page
      .getByRole("button", { name: "录入系列赛结果", exact: true })
      .click();
    const resultForm = page.getByRole("dialog", { name: "录入系列赛结果" });
    assert.equal(
      await resultForm
        .getByRole("combobox", { name: "系列赛判定方式" })
        .inputValue(),
      "score",
    );
    await resultForm
      .getByRole("spinbutton", { name: "赛果 A 队比分" })
      .fill(String(a));
    await resultForm
      .getByRole("spinbutton", { name: "赛果 B 队比分" })
      .fill(String(b));
    if (adjudication) {
      await resultForm
        .getByRole("combobox", { name: "系列赛判定方式" })
        .selectOption("adjudication");
      await resultForm
        .getByRole("combobox", { name: "系列赛获胜队伍" })
        .selectOption("a");
      await resultForm
        .getByRole("textbox", { name: "系列赛裁决原因" })
        .fill("B 队弃权测试");
    }
    await resultForm.getByRole("button", { name: "保存", exact: true }).click();
    await resultForm.waitFor({ state: "detached" });
    return (await request("/api/settings")).tournaments.items.find(
      (row) => row.id === "ui-new-cup",
    ).matches[0];
  };
  assert.equal((await enterResult(2, 1)).winnerId, "a");
  assert.equal((await enterResult(1, 2)).winnerId, "b");
  const adjudicated = await enterResult(1, 2, true);
  assert.equal(adjudicated.winnerId, "a");
  assert.equal(adjudicated.resultReason, "B 队弃权测试");
  await request("/api/tournaments/ui-new-cup", undefined, "DELETE");
  await page
    .getByRole("combobox", { name: "选择锦标赛" })
    .selectOption(fixture.tournamentId);
  await tabs.getByRole("button", { name: "赛程", exact: true }).click();
  const semi = page
    .locator(".tournament-table tbody tr")
    .filter({ hasText: "半决赛一" });
  await semi.getByRole("button", { name: "加载到导播", exact: true }).click();
  await page.waitForFunction(async () => {
    const s = await (await fetch("/api/tournaments")).json();
    return s.active?.matchId === "demo-semi-1";
  });
  assert.equal(
    (await request("/api/result-push")).effectiveMatchId,
    "demo-semi-1",
  );
  assert.equal(
    (await request("/api/realtime-push")).effectiveMatchId,
    "demo-semi-1",
  );
  const loaded = await request("/api/settings");
  assert.equal(loaded.teams.A.name, "ALPHA");
  assert.equal(loaded.veto.length, 3);
  const other = page
    .locator(".tournament-table tbody tr")
    .filter({ hasText: "半决赛二" });
  await other.locator("td").first().click();
  assert.equal(
    (await request("/api/tournaments")).active.matchId,
    "demo-semi-1",
    "Browsing a fixture must not load it",
  );
  await other.getByRole("button", { name: "编辑", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑单场比赛" });
  await dialog.getByRole("combobox", { name: "比赛 BO 数" }).selectOption("1");
  await dialog.getByRole("textbox", { name: "比赛直播线路" }).fill("secondary");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  let cup = (await request("/api/settings")).tournaments.items[0];
  assert.equal(cup.matches[1].bestOf, 1);
  assert.equal(cup.matches[1].streamId, "secondary");
  await page.screenshot({ path: path.join(evidence, "schedule.png") });
  await page.getByRole("button", { name: "导入 JSON", exact: true }).click();
  await page
    .locator('input[type=file][accept=".json,application/json"]')
    .setInputFiles("public/examples/tournament-data.minimal.json");
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="选择锦标赛"]').value ===
      "minimal-cup",
  );
  await tabs.getByRole("button", { name: "赛程", exact: true }).click();
  const minimalRow = page
    .locator(".tournament-table tbody tr")
    .filter({ hasText: "minimal-match-1" });
  await minimalRow.getByRole("button", { name: "加载到导播" }).click();
  await page.waitForFunction(
    async () =>
      (await (await fetch("/api/tournaments")).json()).active?.matchId ===
      "minimal-match-1",
  );
  const minimalSettings = await request("/api/settings");
  assert.equal(minimalSettings.teams.A.name, "Alpha");
  assert.deepEqual(minimalSettings.veto, []);
  assert.equal(minimalSettings.broadcast.coaches.A.steamId, "");
  await tabs.getByRole("button", { name: "队伍与选手", exact: true }).click();
  await page.getByRole("button", { name: "添加选手", exact: true }).click();
  let form = page.getByRole("dialog", { name: "编辑参赛选手" });
  await form
    .getByRole("textbox", { name: "选手 SteamID64" })
    .fill("76561198000999999");
  await form
    .getByRole("textbox", { name: "选手显示名称" })
    .fill("UI TEST PLAYER");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await form.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "添加队伍", exact: true }).click();
  form = page.getByRole("dialog", { name: "编辑参赛队伍" });
  await form.getByRole("textbox", { name: "条目 ID" }).fill("extra");
  await form.getByRole("textbox", { name: "条目名称" }).fill("EXTRA");
  await form
    .getByRole("textbox", { name: "队伍阵容 SteamID" })
    .fill("76561198000999999");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await form.waitFor({ state: "detached" });
  await tabs.getByRole("button", { name: "设置与同步", exact: true }).click();
  await page.getByRole("button", { name: "添加阶段", exact: true }).click();
  form = page.getByRole("dialog", { name: "编辑赛事阶段" });
  await form.getByRole("textbox", { name: "条目 ID" }).fill("group");
  await form.getByRole("textbox", { name: "条目名称" }).fill("Group Stage");
  await form
    .getByRole("combobox", { name: "阶段赛制" })
    .selectOption("round-robin");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await form.waitFor({ state: "detached" });
  await page
    .locator(".tournament-stage-row")
    .filter({ hasText: "Group Stage" })
    .getByRole("button", { name: "自动编排", exact: true })
    .click();
  form = page.getByRole("dialog", { name: "自动编排赛程" });
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await form.waitFor({ state: "detached" });
  cup = (await request("/api/settings")).tournaments.items.find(
    (row) => row.id === "minimal-cup",
  );
  assert.equal(cup.matches.filter((row) => row.stageId === "group").length, 3);
  await tabs.getByRole("button", { name: "对阵与积分", exact: true }).click();
  await page.getByRole("heading", { name: "积分榜", exact: true }).waitFor();
  await page.screenshot({ path: path.join(evidence, "bracket.png") });
  const formats = JSON.parse(
    fs.readFileSync("public/examples/tournament-formats.example.json", "utf8"),
  );
  await request("/api/tournaments/import", formats);
  await page
    .getByRole("combobox", { name: "选择锦标赛" })
    .selectOption(formats.tournamentId);
  await tabs.getByRole("button", { name: "对阵与积分", exact: true }).click();
  const stageSelect = page.getByRole("combobox", { name: "查看对阵阶段" });
  await stageSelect.selectOption("single");
  await page.getByRole("img", { name: "单淘汰赛制图", exact: true }).waitFor();
  assert.equal(
    await page
      .locator('[data-edge-from="single-1"][data-edge-to="single-final"]')
      .count(),
    1,
  );
  await page.getByRole("button", { name: "调整队伍位置", exact: true }).click();
  await page
    .getByRole("combobox", { name: "single-1 A 队伍位置", exact: true })
    .selectOption("delta");
  await page.waitForFunction(async () => {
    const s = await (await fetch("/api/settings")).json();
    const c = s.tournaments.items.find((c) => c.id === "format-diagrams-demo");
    return (
      c.matches.find((m) => m.id === "single-1").teamAId === "delta" &&
      c.matches.find((m) => m.id === "single-2").teamBId === "alpha"
    );
  });
  await page.getByRole("button", { name: "调整图中位置", exact: true }).click();
  const handle = page.locator('[data-diagram-match="single-1"] > header');
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + 25, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + 105, box.y + 38, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(async () => {
    const s = await (await fetch("/api/settings")).json();
    const c = s.tournaments.items.find((c) => c.id === "format-diagrams-demo");
    return c.stages
      .find((stage) => stage.id === "single")
      .diagramPositions.some(
        (p) => p.id === "single-1" && p.x === 104 && p.y === 94,
      );
  });
  await page.screenshot({
    path: path.join(evidence, "single-elimination.png"),
  });
  await stageSelect.selectOption("double");
  await page.getByRole("img", { name: "双淘汰赛制图", exact: true }).waitFor();
  assert.ok(
    (await page.locator(".tournament-diagram-edges path.is-loser").count()) >=
      3,
  );
  await page.locator('[data-diagram-match="grand-final"]').waitFor();
  await page.screenshot({
    path: path.join(evidence, "double-elimination.png"),
  });
  await stageSelect.selectOption("group");
  await page
    .getByRole("img", { name: "小组循环赛制图", exact: true })
    .waitFor();
  const matrix = page.getByRole("table", { name: "循环赛队伍位置矩阵" });
  assert.match(await matrix.locator("thead th").nth(1).innerText(), /CHARLIE/);
  if (
    (await page
      .getByRole("button", { name: "调整队伍位置", exact: true })
      .getAttribute("aria-pressed")) !== "true"
  )
    await page
      .getByRole("button", { name: "调整队伍位置", exact: true })
      .click();
  await page
    .getByRole("button", { name: "上移种子 ALPHA", exact: true })
    .click();
  await page.waitForFunction(async () => {
    const s = await (await fetch("/api/settings")).json();
    return (
      s.tournaments.items
        .find((c) => c.id === "format-diagrams-demo")
        .stages.find((stage) => stage.id === "group").teamOrder[0] === "alpha"
    );
  });
  await page.screenshot({ path: path.join(evidence, "round-robin.png") });
  await stageSelect.selectOption("swiss");
  await page.getByRole("img", { name: "瑞士轮赛制图", exact: true }).waitFor();
  await page
    .getByRole("heading", { name: "队伍当前战绩位置", exact: true })
    .waitFor();
  await page.screenshot({ path: path.join(evidence, "swiss.png") });
  await page.reload();
  await page
    .locator(".sidebar nav button")
    .filter({ hasText: "锦标赛管理" })
    .click();
  await page
    .getByRole("combobox", { name: "选择锦标赛" })
    .selectOption(formats.tournamentId);
  await page
    .getByRole("navigation", { name: "锦标赛分区" })
    .getByRole("button", { name: "对阵与积分", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "查看对阵阶段" })
    .selectOption("single");
  assert.equal(
    await page
      .locator('[data-diagram-match="single-1"]')
      .evaluate((node) => node.style.left),
    "104px",
  );
  // Real GSI archives each map under the loaded fixture and promotes a winner only after BO3 completes.
  await request("/api/tournaments/unload", {});
  await request("/api/tournaments/import", {
    ...fixture,
    tournamentId: "gsi-cup",
  });
  await request("/api/tournaments/gsi-cup/load", { matchId: "demo-semi-1" });
  const pushConfig = await request("/api/result-push");
  await request(
    "/api/result-push",
    { ...pushConfig.config, usePulledMatchId: false, matchId: "provider-901" },
    "PUT",
  );
  await request("/api/mode", { mode: "live" });
  const config = await (await fetch(target + "/api/gsi-config")).text(),
    token = /"token" "([a-f0-9]+)"/.exec(config)[1];
  const allplayers = Object.fromEntries(
    fixture.teams.slice(0, 2).flatMap((team, index) =>
      team.roster.map((steamid, slot) => [
        steamid,
        {
          steamid,
          name: team.short + " " + slot,
          team: index ? "T" : "CT",
          observer_slot: index * 5 + slot,
          state: { health: 100, armor: 100, money: 800 },
          match_stats: { kills: 0, deaths: 0, assists: 0 },
          weapons: {},
        },
      ]),
    ),
  );
  const send = async (map, phase, scoreA, scoreB) =>
    request("/gsi", {
      auth: { token },
      provider: { appid: 730, name: "Counter-Strike 2" },
      map: {
        name: map,
        phase,
        round: phase === "gameover" ? scoreA + scoreB - 1 : 0,
        team_ct: { score: scoreA },
        team_t: { score: scoreB },
      },
      round: { phase: phase === "gameover" ? "over" : "live" },
      allplayers,
      player: Object.values(allplayers)[0],
    });
  const stale = await send("de_mirage", "gameover", 13, 0);
  assert.equal(stale.ignored, "previous fixture gameover");
  await send("de_mirage", "live", 0, 0);
  const blocked = await fetch(target + "/api/tournaments/gsi-cup/load", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ matchId: "demo-semi-2", force: true }),
  });
  assert.equal(blocked.status, 400);
  await send("de_mirage", "gameover", 13, 8);
  cup = (await request("/api/settings")).tournaments.items.find(
    (row) => row.id === "gsi-cup",
  );
  assert.equal(cup.matches[0].mapResults.length, 1);
  assert.equal(cup.matches[0].status, "live");
  assert.equal(cup.matches[2].teamAId, "");
  await send("de_nuke", "live", 0, 0);
  await send("de_nuke", "gameover", 13, 10);
  cup = (await request("/api/settings")).tournaments.items.find(
    (row) => row.id === "gsi-cup",
  );
  assert.equal(cup.matches[0].scoreA, 2);
  assert.equal(cup.matches[0].status, "finished");
  assert.equal(cup.matches[2].teamAId, "alpha");
  const reports = await request("/api/result-push");
  const report = await request(
    "/api/result-push/reports/" + reports.reports[0].reportId,
  );
  assert.equal(report.tournamentId, "gsi-cup");
  assert.equal(report.matchId, "provider-901");
  assert.deepEqual(errors, []);
  const result = {
    ok: true,
    oneClickLoad: true,
    consecutiveCreateAndCollision: true,
    scoreCorrectionAndAdjudication: true,
    externalIdIndependentArchive: true,
    browsingDoesNotSwitch: true,
    editMatch: true,
    minimalJson: true,
    teamAndPlayerForms: true,
    roundRobinGeneration: true,
    bracketAndStandings: true,
    fourFormatDiagrams: true,
    winnerAndLoserEdges: true,
    manualTeamSlotSwap: true,
    manualDiagramDrag: true,
    websiteSeedOrder: true,
    manualSeedOrder: true,
    diagramPositionsSurviveReload: true,
    realGsiArchive: true,
    bo3Advancement: true,
    liveSwitchBlocked: true,
    previousGameoverIgnored: true,
    reportHasTournamentId: true,
    errors,
  };
  fs.writeFileSync(
    path.join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result));
} catch (issue) {
  if (page) {
    await page
      .screenshot({ path: path.join(evidence, "failure.png") })
      .catch(() => {});
    console.error(
      (await page.locator(".tournament-error").allTextContents()).join("\n"),
    );
  }
  throw issue;
} finally {
  await browser?.close();
  await vite?.close();
  await service?.close();
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
  assert.ok(path.basename(directory).startsWith("fluent-tournaments-ui-"));
  fs.rmSync(directory, { recursive: true, force: true });
}
