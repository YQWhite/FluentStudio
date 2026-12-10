import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/map-series-v2111-"));
const serverOptions = { port: 32221, dataDir, distDir: process.env.FLUENT_SCORE_DIST };
let service = await startServer(serverOptions);
const base = `http://127.0.0.1:${service.port}`;
const browser = await chromium.launch({ headless: true });
const hud = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const studio = await browser.newPage({
  viewport: { width: 1480, height: 1000 },
});
const errors = [],
  failed = [],
  report = {};
for (const page of [hud, studio]) {
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
  });
}
const request = async (
  route,
  body,
  method = body === undefined ? "GET" : "POST",
) => {
  const response = await fetch(base + route, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  return result;
};
const state = () => request("/api/state");
const ids = ["76561198000000001", "76561198000000002"];
const packet = {
  provider: { appid: 730 },
  auth: {
    token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
  },
  map: {
    name: "workshop/123/de_dust2",
    phase: "live",
    round: 6,
    team_ct: { name: "ALPHA", score: 8 },
    team_t: { name: "BRAVO", score: 6 },
  },
  round: { phase: "live" },
  phase_countdowns: { phase: "live", phase_ends_in: 90 },
  player: { steamid: ids[0] },
  allplayers: Object.fromEntries(
    ids.map((id, i) => [
      id,
      {
        name: `P${i}`,
        team: i === 0 ? "CT" : "T",
        observer_slot: i,
        state: { health: 100 },
        weapons: {},
      },
    ]),
  ),
};
const send = () => request("/gsi", packet);
const cell = (map) => hud.locator(`.veto-item[data-map="${map}"]`);
const waitPips = (A, B) => hud.waitForFunction(([a, b]) => {
  const pips = document.querySelectorAll(".score-main > .series-pips");
  return pips[0]?.querySelectorAll(".won").length === a &&
    pips[1]?.querySelectorAll(".won").length === b;
}, [A, B]);
const waitScore = async (map, text, result = "neutral") => {
  await hud.waitForFunction(
    ({ map, text, result }) => {
      const element = document.querySelector(
        `.veto-item[data-map="${map}"] small`,
      );
      return element?.textContent === text && element.dataset.result === result;
    },
    { map, text, result },
  );
  return cell(map)
    .locator("small")
    .evaluate((el) => ({
      text: el.textContent,
      result: el.dataset.result,
      color: getComputedStyle(el).color,
    }));
};
try {
  const veto = [
    { map: "Dust2", picker: "BRAVO PICK", score: "", state: "next" },
    { map: "Mirage", picker: "ALPHA PICK", score: "", state: "next" },
    { map: "Nuke", picker: "DECIDER", score: "9 : 13", state: "complete" },
    {
      map: "Workshop Custom",
      picker: "OLD CUSTOM PICK",
      score: "OVERTIME",
      state: "next",
    },
  ];
  await request(
    "/api/settings",
    {
      mapScoreSync: true,
      teams: {
        A: { name: "ALPHA", short: "ALP", color: "#70c6f0", roster: [ids[0]] },
        B: { name: "BRAVO", short: "BRV", color: "#e4b351", roster: [ids[1]] },
      },
      veto,
    },
    "PATCH",
  );
  await send();
  await hud.goto(base + "/preview");
  await studio.goto(base);
  report.liveBFirst = await waitScore("dust2", "6 : 8");
  assert.equal(await cell("dust2").getAttribute("aria-current"), "true");
  await waitPips(0, 1);
  assert.equal(await hud.locator(".score-number.a").innerText(), "8");
  assert.equal(await hud.locator(".score-number.b").innerText(), "6");
  assert.equal((await state()).settings.veto[0].score, "8 : 6");
  report.logo = await cell("dust2").evaluate((el) => ({
    background: getComputedStyle(el).backgroundColor,
    texture: getComputedStyle(el).backgroundImage,
    logo: getComputedStyle(el.querySelector("img")).backgroundColor,
    logoWidth: el.querySelector("img").getBoundingClientRect().width,
    logoHeight: el.querySelector("img").getBoundingClientRect().height,
    cardHeight: el.getBoundingClientRect().height,
  }));
  assert.equal(report.logo.background, "rgb(16, 33, 77)");
  assert.ok(report.logo.texture.includes("iem-panel.svg"));
  assert.equal(report.logo.logo, "rgb(228, 179, 81)");
  assert.equal(report.logo.logoWidth, 22);
  assert.equal(report.logo.logoHeight, report.logo.cardHeight);
  assert.equal(
    await cell("mirage")
      .locator("img")
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(112, 198, 240)",
  );
  await studio.locator(".onair-maps > summary").click();
  await studio
    .getByRole("switch", { name: "自动同步当前地图比分", exact: true })
    .waitFor();
  assert.ok(
    await studio.getByLabel("地图 1 队伍 B 比分", { exact: true }).isDisabled(),
  );
  const order = await studio
    .locator(".map-veto-row")
    .first()
    .locator(".map-score-editor input")
    .evaluateAll((inputs) =>
      inputs.map((input) => input.getAttribute("aria-label")),
    );
  assert.deepEqual(order, ["地图 1 队伍 B 比分", "地图 1 队伍 A 比分"]);
  report.editorPickerFirst = order;
  packet.map.round = 12;
  packet.map.team_ct = { name: "BRAVO", score: 6 };
  packet.map.team_t = { name: "ALPHA", score: 8 };
  packet.allplayers[ids[0]].team = "T";
  packet.allplayers[ids[1]].team = "CT";
  packet.phase_countdowns.phase = "freezetime";
  await send();
  report.halftime = await waitScore("dust2", "6 : 8");
  assert.deepEqual((await state()).match.teamSides, { A: "T", B: "CT" });
  packet.map.round = 30;
  packet.map.team_ct.score = 19;
  packet.map.team_t.score = 16;
  packet.phase_countdowns.phase = "live";
  await send();
  report.overtimeStillNeutral = await waitScore("dust2", "19 : 16");
  packet.map.phase = "gameover";
  packet.phase_countdowns.phase = "gameover";
  packet.round = { phase: "over", win_team: "CT" };
  await send();
  report.bWin = await waitScore("dust2", "19 : 16", "won");
  await waitPips(0, 2);
  assert.equal(await cell("dust2").getAttribute("aria-current"), null);
  assert.equal(report.bWin.color, "rgb(120, 223, 155)");
  await request(
    "/api/settings",
    { teams: { B: { name: "RENAMED BRAVO", short: "NEWB" } } },
    "PATCH",
  );
  await waitScore("dust2", "19 : 16", "won");
  assert.equal(await cell("dust2").getAttribute("data-picker"), "B");
  report.renameKeepsPicker = true;
  packet.map.name = "de_mirage";
  packet.map.round = 0;
  packet.map.phase = "live";
  packet.map.team_ct = { name: "RENAMED BRAVO", score: 0 };
  packet.map.team_t = { name: "ALPHA", score: 0 };
  packet.phase_countdowns.phase = "freezetime";
  packet.round = { phase: "freezetime" };
  await send();
  await waitScore("mirage", "0 : 0");
  assert.equal(await cell("mirage").getAttribute("aria-current"), "true");
  await waitScore("dust2", "19 : 16", "won");
  report.newMapKeepsHistory = true;
  packet.map.round = 23;
  packet.map.team_ct.score = 13;
  packet.map.team_t.score = 9;
  packet.map.phase = "gameover";
  packet.phase_countdowns.phase = "gameover";
  packet.round = { phase: "over", win_team: "CT" };
  await send();
  report.aLoss = await waitScore("mirage", "9 : 13", "lost");
  assert.equal(report.aLoss.color, "rgb(255, 107, 112)");
  report.decider = await waitScore("nuke", "9 : 13");
  assert.equal(
    await cell("workshop custom").locator("small").innerText(),
    "OVERTIME",
  );
  report.legacyCustomPreserved = true;
  await hud.waitForFunction(
    () =>
      document.querySelector(".score-number.a .number-measure")?.textContent ===
        "9" &&
      document.querySelector(".score-number.b .number-measure")?.textContent ===
        "13" &&
      [...document.querySelectorAll(".score-number .number-reel")].every(
        (element) =>
          element
            .getAnimations()
            .every((animation) => animation.playState === "finished"),
      ),
  );
  report.finalHeader = {
    A: await hud.locator(".score-number.a .number-measure").textContent(),
    B: await hud.locator(".score-number.b .number-measure").textContent(),
  };
  await hud.screenshot({ path: "test-results/map-series-v2111.png" });
  const history = structuredClone((await state()).settings.veto);
  await request("/api/mode", { mode: "demo" });
  await hud.waitForFunction(() =>
    document
      .querySelector('.veto-item[data-map="mirage"]')
      ?.classList.contains("live"),
  );
  assert.deepEqual((await state()).settings.veto, history);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"))).veto,
    history,
  );
  await request("/api/mode", { mode: "live" });
  await waitScore("mirage", "9 : 13", "lost");
  report.demoDoesNotPersist = true;
  const synced = studio.getByRole("switch", {
    name: "自动同步当前地图比分",
    exact: true,
  });
  await synced.click();
  await waitPips(1, 0);
  await studio.getByLabel("地图 1 队伍 B 比分", { exact: true }).waitFor();
  const input = studio.getByLabel("地图 1 队伍 B 比分", { exact: true });
  assert.equal(await input.isDisabled(), false);
  await input.fill("21");
  await input.press("Enter");
  await waitScore("dust2", "21 : 16", "won");
  assert.equal((await state()).settings.veto[0].score, "16 : 21");
  report.manualPickerFirst = true;
  await service.close();
  service = await startServer(serverOptions);
  assert.equal((await state()).settings.veto[0].score, "16 : 21");
  assert.equal((await state()).settings.veto[0].pickerKey, "B");
  report.restartHistory = true;
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
  report.errors = errors;
  report.failedRequests = failed;
  fs.writeFileSync(
    "test-results/map-series-v2111-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  const current = await state();
  console.error(JSON.stringify({
    errors, failed, map: current.match.map, series: current.match.mapSeries,
    rendered: await hud.locator(".veto-item").allTextContents(),
  }, null, 2));
  throw error;
} finally {
  await browser.close();
  await service.close();
}
