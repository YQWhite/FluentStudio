import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";
import { demoFrame } from "../server/demo.mjs";
import { defaults } from "../shared/model.mjs";
import { resolveIdentity } from "../shared/library.mjs";
import { layout } from "../shared/layout.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/revision-v216-"));
const service = await startServer({ port: 32195, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const browser = await chromium.launch({ headless: true });
const hud = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const studio = await browser.newPage({
  viewport: { width: 1480, height: 1000 },
});
const report = {},
  errors = [],
  failedRequests = [];
for (const page of [hud, studio]) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400)
      failedRequests.push(`${response.status()} ${response.url()}`);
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
  const text = await response.text();
  assert.ok(response.ok, `${route}: ${text}`);
  return text ? JSON.parse(text) : null;
};
const state = () => request("/api/state");
const seed = demoFrame(0);
const ids = seed.players.map((_, index) =>
  String(76561198100000001n + BigInt(index)),
);
const packet = {
  provider: { appid: 730, steamid: ids[0] },
  auth: {
    token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
  },
  map: {
    name: "de_mirage",
    phase: "live",
    round: 7,
    team_ct: { name: "ALPHA", score: 4, timeouts_remaining: 2 },
    team_t: { name: "BRAVO", score: 3, timeouts_remaining: 1 },
  },
  round: { phase: "live" },
  phase_countdowns: { phase: "live", phase_ends_in: 90 },
  player: { steamid: ids[0] },
  allplayers: Object.fromEntries(
    seed.players.map((player, index) => [
      ids[index],
      {
        name: `P${index + 1}`,
        team: index < 5 ? "CT" : "T",
        observer_slot: index,
        position: player.position.join(","),
        forward: player.forward.join(","),
        state: {
          health: 100,
          armor: 100,
          helmet: true,
          money: 2000,
          defusekit: index < 3,
          equip_value: 4500,
        },
        match_stats: { kills: index, deaths: index + 1 },
        weapons: Object.fromEntries(
          player.weapons.map((weapon, slot) => [
            `weapon_${slot}`,
            {
              name: `weapon_${weapon.name}`,
              type: weapon.type,
              state: weapon.active ? "active" : "holstered",
              ammo_clip: weapon.ammo,
              ammo_reserve: weapon.reserve,
            },
          ]),
        ),
      },
    ]),
  ),
  grenades: {},
};
const send = () => request("/gsi", packet);
const sleep = (ms) => hud.waitForTimeout(ms);
const score = (side) =>
  hud.locator(`.score-number.${side} .number-measure`).textContent();
const uploaded = async (
  input,
  filename,
  file = "public/assets/logos/g2.webp",
) => {
  await input.setInputFiles({
    name: filename,
    mimeType: "image/webp",
    buffer: fs.readFileSync(file),
  });
};
const assertSavedAsset = (url) => {
  assert.match(url, /^\/uploads\/[a-f0-9]+\.(png|jpg|webp)$/);
  assert.ok(
    fs.existsSync(path.join(dataDir, url.slice(1))),
    `Upload must exist on disk: ${url}`,
  );
};
const waitSetting = async (read, expected) => {
  for (let i = 0; i < 80; i++) {
    const current = read(await state());
    if (
      typeof expected === "function" ? expected(current) : current === expected
    )
      return current;
    await sleep(50);
  }
  throw new Error("Timed out waiting for persisted setting");
};
let heartbeat;
try {
  await request(
    "/api/settings",
    {
      matchRules: {
        bestOf: 3,
        autoSides: true,
        regulationHalf: 12,
        overtimeHalf: 3,
      },
      teams: {
        A: { name: "ALPHA", short: "ALP", side: "CT", roster: ids.slice(0, 5) },
        B: { name: "BRAVO", short: "BRV", side: "T", roster: ids.slice(5) },
      },
      players: Object.fromEntries(
        seed.players.map((player, index) => [
          ids[index],
          { ...resolveIdentity(defaults, player), name: `P${index + 1}` },
        ]),
      ),
      broadcast: { motion: "full" },
    },
    "PATCH",
  );
  await send();
  heartbeat = setInterval(
    () => void send().catch((e) => errors.push(e.message)),
    100,
  );
  await Promise.all([hud.goto(base + "/preview"), studio.goto(base)]);
  await hud.locator(".roster.left .player-row").first().waitFor();
  await hud.evaluate(() => document.fonts.ready);
  await sleep(500);
  assert.equal(await score("a"), "4");
  assert.equal(await score("b"), "3");
  assert.equal(
    await hud.locator(".roster.left .roster-label").textContent(),
    "ALPHA",
  );
  // With identity established by GSI names, the same players changing side
  // must win over one delayed team-name packet at halftime.
  await request(
    "/api/settings",
    { teams: { A: { roster: [] }, B: { roster: [] } } },
    "PATCH",
  );
  await send();
  packet.map.round = 12;
  for (let index = 0; index < ids.length; index++)
    packet.allplayers[ids[index]].team = index < 5 ? "T" : "CT";
  packet.phase_countdowns = { phase: "freezetime", phase_ends_in: 15 };
  await send();
  await hud.locator('.roster.left[data-side="T"]').waitFor();
  const staleNames = (await state()).match;
  assert.equal(packet.map.team_ct.name, "ALPHA");
  assert.equal(staleNames.teamSides.A, "T");
  assert.notEqual(staleNames.teamSideSource, "gsi-name");
  report.staleNames = {
    sideA: staleNames.teamSides.A,
    source: staleNames.teamSideSource,
  };
  await request(
    "/api/settings",
    { teams: { A: { roster: ids.slice(0, 5) }, B: { roster: ids.slice(5) } } },
    "PATCH",
  );
  report.swaps = [];
  for (const [round, sideA, ct, t] of [
    [12, "T", 5, 7],
    [24, "T", 12, 12],
    [27, "CT", 15, 12],
    [30, "CT", 15, 15],
    [33, "T", 16, 17],
  ]) {
    packet.map.round = round;
    packet.map.team_ct = {
      ...packet.map.team_ct,
      name: sideA === "CT" ? "ALPHA" : "BRAVO",
      score: ct,
    };
    packet.map.team_t = {
      ...packet.map.team_t,
      name: sideA === "T" ? "ALPHA" : "BRAVO",
      score: t,
    };
    for (let index = 0; index < ids.length; index++)
      packet.allplayers[ids[index]].team =
        index < 5 ? sideA : sideA === "CT" ? "T" : "CT";
    packet.phase_countdowns = { phase: "freezetime", phase_ends_in: 15 };
    await send();
    await hud.locator(`.roster.left[data-side="${sideA}"]`).waitFor();
    assert.equal(
      await hud
        .locator(`.roster.left .player-row[data-steamid="${ids[0]}"]`)
        .count(),
      1,
    );
    const live = await state();
    assert.equal(live.match.teamSides.A, sideA);
    assert.equal(await score("a"), String(sideA === "CT" ? ct : t));
    assert.equal(await score("b"), String(sideA === "CT" ? t : ct));
    const marker = await hud
      .locator(".side-marker.a")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.equal(
      marker,
      sideA === "CT" ? "rgb(155, 220, 241)" : "rgb(242, 212, 137)",
    );
    report.swaps.push({
      round,
      sideA,
      scoreA: await score("a"),
      scoreB: await score("b"),
      marker,
    });
  }
  packet.phase_countdowns = { phase: "timeout_t", phase_ends_in: 23 };
  await send();
  await hud
    .locator('.timeout-badge[data-kind="tactical"][data-side="T"]')
    .waitFor();
  const tactical = await hud.locator(".timeout-badge").evaluate((el) => ({
    color: getComputedStyle(el).backgroundColor,
    texture: getComputedStyle(el).backgroundImage,
    text: getComputedStyle(el).color,
    logo: el.querySelector(".team-mark")?.alt,
  }));
  assert.equal(tactical.color, "rgb(89, 69, 31)");
  assert.ok(tactical.texture.includes("iem-panel-gold.svg"));
  assert.equal(tactical.text, "rgb(255, 247, 229)");
  assert.equal(tactical.logo, "ALP");
  const names = await hud
    .locator(".equipment-table .equipment-identity")
    .evaluateAll((nodes) =>
      nodes.map((el) => ({
        name: el.textContent,
        background: getComputedStyle(el).backgroundColor,
      })),
    );
  assert.equal(names.length, 10);
  assert.ok(names.every((item) => item.background !== "rgba(0, 0, 0, 0)"));
  assert.ok(names[0].name.includes("P1"));
  assert.ok(names[5].name.includes("P6"));
  await sleep(450);
  await hud.screenshot({ path: "test-results/revision-v216-timeout.png" });
  packet.phase_countdowns = { phase: "paused", phase_ends_in: 0 };
  await send();
  await hud
    .locator('.timeout-badge[data-kind="technical"] svg[aria-label="不限时"]')
    .waitFor();
  const technical = await hud.locator(".timeout-badge").evaluate((el) => ({
    background: getComputedStyle(el).backgroundColor,
    infinity: getComputedStyle(el.querySelector("b svg")).color,
  }));
  assert.equal(technical.background, "rgb(16, 33, 77)");
  assert.equal(technical.infinity, "rgb(255, 255, 255)");
  await hud.locator(".game-information").waitFor({ state: "detached" });
  packet.phase_countdowns = { phase: "live", phase_ends_in: 90 };
  await send();
  await hud.locator(".roster.right .player-row").first().waitFor();
  const entry = await hud.locator(".roster").evaluateAll((rosters) =>
    rosters.map((roster) => {
      const row = roster.querySelector(".player-row");
      const animation = row
        .getAnimations()
        .find(
          (candidate) =>
            candidate instanceof CSSAnimation &&
            /row-enter/.test(candidate.animationName),
        );
      if (!animation) throw new Error("Player row has no entrance animation");
      animation.pause();
      animation.currentTime = 0;
      const startX = new DOMMatrix(getComputedStyle(row).transform).m41;
      animation.finish();
      const endX = new DOMMatrix(getComputedStyle(row).transform).m41;
      return {
        side: roster.classList.contains("left") ? "left" : "right",
        animation: animation.animationName,
        startX,
        endX,
      };
    }),
  );
  assert.ok(entry.find((item) => item.side === "left").startX <= -24.9);
  assert.ok(entry.find((item) => item.side === "right").startX >= 24.9);
  assert.ok(entry.every((item) => Math.abs(item.endX) < 0.1));
  report.pause = { tactical, technical, names, entry };

  await studio.getByRole("button", { name: /赛事与队伍/ }).click();
  report.bestOf = [];
  for (const bestOf of [1, 3, 5]) {
    const wins = Math.ceil(bestOf / 2);
    await studio
      .getByLabel("系列赛规则", { exact: true })
      .selectOption(String(bestOf));
    await hud
      .locator(`.scoreboard .series-pips[data-total="${wins}"]`)
      .first()
      .waitFor();
    assert.equal(
      await hud.locator(".scoreboard .series-pips > i").count(),
      wins * 2,
    );
    await request(
      "/api/settings",
      { teams: { A: { series: wins }, B: { series: wins - 1 } } },
      "PATCH",
    );
    await hud.waitForFunction((expected) => {
      const pips = [...document.querySelectorAll(".scoreboard .series-pips")];
      return (
        pips.length === 2 &&
        pips[0].querySelectorAll(".won").length === expected &&
        pips[1].querySelectorAll(".won").length === expected - 1
      );
    }, wins);
    const alignment = await hud.locator(".score-main").evaluate((el) =>
      ["a", "b"].map((side) => {
        const a = el
            .querySelector(`.score-number.${side}`)
            .getBoundingClientRect(),
          b = el.querySelector(`.side-marker.${side}`).getBoundingClientRect();
        return Math.abs(a.x + a.width / 2 - b.x - b.width / 2);
      }),
    );
    assert.ok(alignment.every((delta) => delta < 0.1));
    packet.phase_countdowns = { phase: "timeout_t", phase_ends_in: 23 };
    await send();
    await hud.locator(".economy-match .series-pips").first().waitFor();
    const pausePips = await hud
      .locator(".economy-match .series-pips")
      .evaluateAll((nodes) =>
        nodes.map((node) => ({
          total: Number(node.getAttribute("data-total")),
          count: node.querySelectorAll("i").length,
          won: node.querySelectorAll("i.won").length,
        })),
      );
    assert.deepEqual(pausePips, [
      { total: wins, count: wins, won: wins },
      { total: wins, count: wins, won: wins - 1 },
    ]);
    packet.phase_countdowns = { phase: "live", phase_ends_in: 90 };
    await send();
    await hud.locator(".scoreboard").waitFor();
    report.bestOf.push({ bestOf, winsRequired: wins, alignment, pausePips });
  }
  assert.equal(
    await studio.getByLabel("本地队标路径", { exact: true }).count(),
    0,
  );
  await uploaded(
    studio.getByLabel("上传队伍 A 队标", { exact: true }),
    "alpha.webp",
  );
  const teamAsset = await waitSetting(
    (value) => value.settings.teams.A.logo,
    (value) => value.startsWith("/uploads/"),
  );
  assertSavedAsset(teamAsset);

  packet.bomb = {
    state: "planted",
    countdown: 30,
    player: ids[6],
    position: "0,0,0",
  };
  packet.phase_countdowns = { phase: "bomb", phase_ends_in: 30 };
  await send();
  await hud.locator(".bomb-countdown").waitFor();
  const deadline = (await state()).match.bomb.explosionEndsAt;
  await sleep(400);
  packet.bomb = {
    ...packet.bomb,
    state: "defusing",
    countdown: 5,
    player: ids[1],
  };
  packet.phase_countdowns = { phase: "defuse", phase_ends_in: 5 };
  await send();
  await hud.locator(".defuse-countdown").waitFor();
  await sleep(200);
  const during = await state();
  assert.equal(during.match.bomb.explosionEndsAt, deadline);
  const redDuring = Number(
    await hud.locator(".bomb-countdown").getAttribute("aria-valuenow"),
  );
  const blueDuring = Number(
    await hud.locator(".defuse-countdown").getAttribute("aria-valuenow"),
  );
  assert.ok(redDuring > 25 && redDuring <= 30);
  assert.ok(blueDuring <= 5 && blueDuring > 3.5);
  packet.bomb = { ...packet.bomb, state: "planted", countdown: 4 };
  packet.phase_countdowns = { phase: "bomb", phase_ends_in: 4 };
  await send();
  await hud.locator(".defuse-countdown").waitFor({ state: "detached" });
  assert.equal((await state()).match.bomb.explosionEndsAt, deadline);
  packet.bomb = {
    ...packet.bomb,
    state: "defusing",
    countdown: 4,
    player: ids[1],
  };
  packet.phase_countdowns = { phase: "defuse", phase_ends_in: 4 };
  await send();
  await hud.locator(".defuse-countdown").waitFor();
  assert.equal((await state()).match.bomb.explosionEndsAt, deadline);
  await hud.screenshot({ path: "test-results/revision-v216-double-clock.png" });
  const beforePause = (await state()).match;
  const remainingBeforePause =
    (beforePause.bomb.explosionEndsAt - beforePause.clockAt) / 1000;
  packet.phase_countdowns = { phase: "paused", phase_ends_in: 0 };
  await send();
  await hud.locator('.timeout-badge[data-kind="technical"]').waitFor();
  const pauseStart = (await state()).match;
  const frozenRemaining =
    (pauseStart.bomb.explosionEndsAt - pauseStart.clockAt) / 1000;
  assert.ok(Math.abs(frozenRemaining - remainingBeforePause) < 0.25);
  await sleep(850);
  const pauseEnd = (await state()).match;
  const stillFrozen = (pauseEnd.bomb.explosionEndsAt - pauseEnd.clockAt) / 1000;
  assert.ok(
    Math.abs(stillFrozen - frozenRemaining) < 0.15,
    "Technical pause must freeze the explosion clock",
  );
  packet.phase_countdowns = { phase: "defuse", phase_ends_in: 4 };
  await send();
  await hud.locator(".defuse-countdown").waitFor();
  const resumed = (await state()).match;
  assert.ok(
    resumed.bomb.explosionEndsAt - deadline > 650,
    "Resume must shift the saved explosion deadline by the pause duration",
  );
  assert.ok(
    Math.abs(
      (resumed.bomb.explosionEndsAt - resumed.clockAt) / 1000 - frozenRemaining,
    ) < 0.25,
  );
  const technicalPause = {
    frozenRemaining,
    stillFrozen,
    resumedDeadline: resumed.bomb.explosionEndsAt,
  };
  packet.bomb = { ...packet.bomb, state: "defused", countdown: 0 };
  await send();
  await hud.locator('.score-clock[data-bomb-state="defused"]').waitFor();
  assert.equal(
    await hud.locator(".bomb-countdown,.defuse-countdown").count(),
    0,
  );
  report.bombClock = {
    deadline,
    redDuring,
    blueDuring,
    canceledAndRestartedKeepDeadline: true,
    successClearsBars: true,
    technicalPause,
  };
  delete packet.bomb;
  packet.map.round += 1;
  packet.phase_countdowns = { phase: "live", phase_ends_in: 90 };
  await send();

  await studio.getByRole("button", { name: /图层与播报/ }).click();
  await uploaded(
    studio.getByLabel("上传队伍 A 教练头像", { exact: true }),
    "coach.webp",
  );
  const coachAsset = await waitSetting(
    (value) => value.settings.broadcast.coaches.A.avatar,
    (value) => value.startsWith("/uploads/"),
  );
  assertSavedAsset(coachAsset);
  await studio.getByRole("button", { name: "添加赞助商", exact: true }).click();
  await uploaded(
    studio.getByLabel("上传赞助商 1 图片", { exact: true }),
    "partner-a.webp",
  );
  const firstSponsorAsset = await waitSetting(
    (value) => value.settings.sponsors.items[0]?.image,
    (value) => value?.startsWith("/uploads/"),
  );
  assertSavedAsset(firstSponsorAsset);
  await studio.getByRole("button", { name: "添加赞助商", exact: true }).click();
  await uploaded(
    studio.getByLabel("上传赞助商 2 图片", { exact: true }),
    "partner-b.webp",
    "public/assets/logos/falcons.webp",
  );
  const secondSponsorAsset = await waitSetting(
    (value) => value.settings.sponsors.items[1]?.image,
    (value) => value?.startsWith("/uploads/"),
  );
  assertSavedAsset(secondSponsorAsset);
  const interval = studio
    .locator("label.field")
    .filter({ hasText: "轮播间隔（秒）" })
    .locator("input");
  await interval.fill("3");
  await interval.press("Enter");
  await waitSetting((value) => value.settings.sponsors.interval, 3);
  await studio
    .getByRole("switch", { name: "显示赞助商横幅", exact: true })
    .click();
  await hud.locator(".sponsor-banner .sponsor-slide.active").waitFor();
  await sleep(600);
  const banner = await hud.locator(".sponsor-banner").evaluate((el) => {
    const r = el.getBoundingClientRect(),
      css = getComputedStyle(el);
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      background: css.backgroundColor,
      border: css.borderRightWidth,
    };
  });
  assert.deepEqual(
    { x: banner.x, y: banner.y, width: banner.width, height: banner.height },
    {
      x: layout.sponsor.x,
      y: layout.sponsor.y,
      width: layout.sponsor.w,
      height: layout.sponsor.h,
    },
  );
  assert.equal(banner.background, "rgba(0, 0, 0, 0)");
  assert.equal(banner.border, "2px");
  const firstId = await hud
    .locator(".sponsor-slide.active")
    .getAttribute("data-sponsor-id");
  await hud.waitForFunction(
    (id) =>
      document
        .querySelector(".sponsor-slide.active")
        ?.getAttribute("data-sponsor-id") !== id,
    firstId,
    { timeout: 6000 },
  );
  await sleep(120);
  const fade = await hud
    .locator(".sponsor-slide")
    .evaluateAll((nodes) =>
      nodes.map((el) => Number(getComputedStyle(el).opacity)),
    );
  assert.equal(fade.length, 2);
  const fadeState = await hud.locator(".sponsor-slide").evaluateAll((nodes) =>
    nodes.map((el) => ({
      classes: el.className,
      opacity: getComputedStyle(el).opacity,
      animation: getComputedStyle(el).animationName,
      transition: getComputedStyle(el).transitionDuration,
      animations: el.getAnimations().map((animation) => ({
        type: animation.constructor.name,
        time: animation.currentTime,
        duration: animation.effect.getComputedTiming().duration,
      })),
    })),
  );
  assert.ok(
    fade.every((alpha) => alpha > 0 && alpha < 1),
    JSON.stringify(fadeState),
  );
  const secondId = await hud
    .locator(".sponsor-slide.active")
    .getAttribute("data-sponsor-id");
  const oldOrder = (await state()).settings.sponsors.items.map(
    (item) => item.id,
  );
  await studio
    .getByRole("button", { name: "上移赞助商 2", exact: true })
    .click();
  await waitSetting(
    (value) => value.settings.sponsors.items[0]?.id,
    oldOrder[1],
  );
  await sleep(500);
  await hud.screenshot({ path: "test-results/revision-v216-sponsor.png" });
  const beforeHiddenId = await hud
    .locator(".sponsor-slide.active")
    .getAttribute("data-sponsor-id");
  await studio
    .getByRole("switch", { name: "显示赞助商横幅", exact: true })
    .click();
  await hud.locator(".sponsor-banner").waitFor({ state: "detached" });
  await sleep(3200);
  await studio
    .getByRole("switch", { name: "显示赞助商横幅", exact: true })
    .click();
  await hud.locator(".sponsor-slide.active").waitFor();
  assert.equal(
    await hud.locator(".sponsor-slide.active").getAttribute("data-sponsor-id"),
    beforeHiddenId,
    "Hidden carousel must stop advancing",
  );
  await studio
    .getByRole("button", { name: "移除赞助商 2", exact: true })
    .click();
  await waitSetting((value) => value.settings.sponsors.items.length, 1);
  await studio
    .getByRole("switch", { name: "显示赞助商横幅", exact: true })
    .click();
  await hud.locator(".sponsor-banner").waitFor({ state: "detached" });
  await studio
    .getByRole("button", { name: "清除赞助商 1 图片", exact: true })
    .click();
  await waitSetting((value) => value.settings.sponsors.items[0]?.image, "");
  await studio
    .getByRole("switch", { name: "显示赞助商横幅", exact: true })
    .click();
  await sleep(500);
  assert.equal(await hud.locator(".sponsor-banner").count(), 0);
  report.sponsors = {
    banner,
    firstId,
    secondId,
    fade,
    sorted: true,
    hiddenStopsRotation: true,
    deletion: true,
    hiddenAndEmptyRemoveBanner: true,
  };
  report.uploads = {
    teamAsset,
    coachAsset,
    firstSponsorAsset,
    secondSponsorAsset,
    files: fs.readdirSync(path.join(dataDir, "uploads")),
  };
  await studio.screenshot({
    path: "test-results/revision-v216-sponsor-settings.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(failedRequests, []);
  fs.writeFileSync(
    "test-results/revision-v216-report.json",
    JSON.stringify({ ...report, errors, failedRequests }, null, 2),
  );
  console.log(JSON.stringify({ ...report, errors, failedRequests }, null, 2));
} finally {
  clearInterval(heartbeat);
  await browser.close();
  await service.close();
}
