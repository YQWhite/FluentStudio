import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/center-v218-"));
const service = await startServer({ port: 32213, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const errors = [],
  failed = [],
  report = { announcements: [] };
page.on("pageerror", (error) => errors.push(error.message));
page.on("response", (response) => {
  if (response.status() >= 400)
    failed.push(`${response.status()} ${response.url()}`);
});
const request = async (route, body, method = "POST") => {
  const response = await fetch(base + route, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, `${route}: ${await response.text()}`);
};
const packet = {
  provider: { appid: 730 },
  auth: {
    token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
  },
  map: {
    name: "de_mirage",
    round: 6,
    team_ct: { name: "ALPHA", score: 4 },
    team_t: { name: "BRAVO", score: 3 },
  },
  phase_countdowns: { phase: "live", phase_ends_in: 90 },
  round: { phase: "live" },
  player: { steamid: "76561198000000001" },
  allplayers: {
    "76561198000000001": {
      name: "CENTER TEST",
      team: "CT",
      observer_slot: 0,
      position: "0,0,0",
      forward: "1,0,0",
      state: { health: 100, armor: 100, round_kills: 2, round_totaldmg: 200 },
      weapons: {},
    },
  },
};
const send = () => request("/gsi", packet);
const sampleAnnouncement = () =>
  page.locator(".iem-announcement").evaluate((el) => {
    const ratio = innerWidth / 1920;
    const rect = (node) => {
      const box = node.getBoundingClientRect();
      return {
        x: box.x / ratio,
        y: box.y / ratio,
        width: box.width / ratio,
        height: box.height / ratio,
        right: box.right / ratio,
        bottom: box.bottom / ratio,
      };
    };
    const panel = rect(el),
      logo = rect(el.querySelector(".announcement-brand img")),
      brand = rect(el.querySelector(".announcement-brand")),
      content = rect(el.querySelector(".announcement-content")),
      title = rect(el.querySelector(".announcement-title"));
    return {
      panel,
      logo,
      brand,
      content,
      title,
      logoSource: el
        .querySelector(".announcement-brand img")
        .getAttribute("src"),
      background: getComputedStyle(el).backgroundImage,
      centreOffset: logo.y + logo.height / 2 - content.y - content.height / 2,
    };
  });
try {
  await send();
  await page.goto(`${base}/preview`);
  for (const [name, title] of [
    ["short", "MATCH PAUSED"],
    [
      "long",
      "赛事暂停通知 · TECHNICAL TIMEOUT · PLAYERS ARE GETTING READY FOR THE NEXT ROUND",
    ],
  ]) {
    await request(
      "/api/settings",
      {
        event: "NPL BEIJING 2026",
        announcement: {
          visible: true,
          title,
          subtitle: "TECHNICAL TIMEOUT · 技术暂停",
        },
      },
      "PATCH",
    );
    await page
      .locator(".announcement-title")
      .filter({ hasText: title })
      .waitFor();
    await page.waitForTimeout(600);
    const sample = await sampleAnnouncement();
    assert.equal(sample.panel.x, 640);
    assert.equal(sample.panel.y, 704);
    assert.equal(sample.panel.width, 640);
    assert.ok(sample.panel.height >= 116 && sample.panel.height <= 150);
    assert.ok(
      sample.panel.bottom < 860,
      "Announcement must leave the focus card unobstructed",
    );
    assert.ok(Math.abs(sample.centreOffset) < 0.6);
    assert.ok(
      sample.title.height <= 70.1,
      "Long title uses no more than two lines",
    );
    assert.ok(sample.title.right <= sample.panel.right - 24);
    assert.ok(
      sample.logo.x >= sample.brand.x &&
        sample.logo.right <= sample.brand.right,
    );
    assert.match(sample.logoSource, /fluent-tight\.svg$/);
    assert.match(sample.background, /iem-panel\.svg/);
    report.announcements.push({ name, ...sample });
    await page.screenshot({
      path: `test-results/announcement-v218-${name}.png`,
    });
  }
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.waitForTimeout(150);
  report.announcement4K = await sampleAnnouncement();
  assert.ok(Math.abs(report.announcement4K.centreOffset) < 0.6);
  assert.equal(report.announcement4K.panel.width, 640);
  await page.screenshot({ path: "test-results/announcement-v218-4k.png" });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await request("/api/settings", { announcement: { visible: false } }, "PATCH");
  packet.round = { phase: "over", win_team: "CT" };
  packet.phase_countdowns = { phase: "over", phase_ends_in: 5 };
  await send();
  await page.locator(".winner-panel").waitFor();
  report.entrance = await page.locator(".winner-panel").evaluate((el) => ({
    panel: getComputedStyle(el).animationName,
    sweep: getComputedStyle(el.querySelector(".winner-sweep")).animationName,
  }));
  assert.equal(report.entrance.panel, "winner-open");
  assert.equal(report.entrance.sweep, "winner-sweep");
  await page.locator(".show-impact").waitFor();
  await page.waitForTimeout(500);
  await page.screenshot({
    path: "test-results/round-panel-v218-before-exit.png",
  });
  packet.map.round++;
  packet.round = { phase: "freezetime" };
  packet.phase_countdowns = { phase: "freezetime", phase_ends_in: 15 };
  await send();
  const leaving = page.locator(".round-result.is-leaving");
  await leaving.waitFor();
  report.exit = await leaving.evaluate((el) => {
    const panel = el.querySelector(".winner-panel"),
      sweep = el.querySelector(".winner-sweep");
    const wipe = panel
      .getAnimations()
      .find((animation) => animation.animationName === "winner-close");
    const slide = sweep
      .getAnimations()
      .find((animation) => animation.animationName === "winner-exit-sweep");
    if (!wipe || !slide) throw new Error("Missing round exit wipe");
    wipe.pause();
    slide.pause();
    const duration = Number(wipe.effect.getTiming().duration);
    const samples = [
      0,
      duration * 0.25,
      duration * 0.5,
      duration * 0.75,
      duration,
    ].map((time) => {
      wipe.currentTime = time;
      slide.currentTime = time;
      const style = getComputedStyle(panel);
      return {
        time,
        clip: style.clipPath,
        opacity: Number(style.opacity),
        parentOpacity: Number(getComputedStyle(el).opacity),
        sweepX: new DOMMatrix(getComputedStyle(sweep).transform).m41,
      };
    });
    wipe.currentTime = duration * 0.5;
    slide.currentTime = duration * 0.5;
    return {
      duration,
      parentAnimation: getComputedStyle(el).animationName,
      cachedImpact: panel.classList.contains("show-impact"),
      samples,
    };
  });
  assert.equal(report.exit.duration, 450);
  assert.equal(report.exit.parentAnimation, "none");
  assert.equal(report.exit.cachedImpact, true);
  assert.ok(
    report.exit.samples.every(
      (sample) => sample.opacity === 1 && sample.parentOpacity === 1,
    ),
  );
  assert.match(report.exit.samples.at(-1).clip, /100%/);
  assert.ok(report.exit.samples[2].clip.includes("50%"));
  assert.ok(
    report.exit.samples[0].sweepX < 0 && report.exit.samples.at(-1).sweepX > 0,
  );
  report.exit.contents = await leaving.evaluate(async (el) => {
    const started = performance.now();
    const panel = el.querySelector(".winner-panel");
    const portrait = panel.querySelector(".impact-portrait");
    const name = panel.querySelector(".impact-copy strong");
    const stats = panel.querySelector(".impact-stats");
    const logo = panel.querySelector(".winner-team .team-mark");
    const score = panel.querySelector(".winner-score");
    const samples = [];
    for (const time of [0, 150, 350]) {
      if (time)
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            Math.max(0, time - (performance.now() - started)),
          ),
        );
      samples.push({
        time,
        elapsed: performance.now() - started,
        panel: panel.isConnected,
        samePanel: panel === el.querySelector(".winner-panel"),
        impact: panel.classList.contains("show-impact"),
        name: name.textContent,
        nameConnected: name.isConnected,
        stats: stats.textContent.replace(/\s+/g, " ").trim(),
        statsConnected: stats.isConnected,
        portraitConnected: portrait.isConnected,
        portraitReady: portrait.complete && portrait.naturalWidth > 0,
        logoConnected: logo.isConnected,
        logoReady: logo.complete && logo.naturalWidth > 0,
        score: score.textContent.replace(/\s+/g, " ").trim(),
        scoreConnected: score.isConnected,
      });
    }
    return samples;
  });
  for (const sample of report.exit.contents) {
    assert.equal(sample.panel, true);
    assert.equal(sample.samePanel, true);
    assert.equal(sample.impact, true);
    assert.equal(sample.name, "CENTER TEST");
    assert.ok(
      sample.nameConnected &&
        sample.statsConnected &&
        sample.portraitConnected &&
        sample.portraitReady &&
        sample.logoConnected &&
        sample.logoReady &&
        sample.scoreConnected,
    );
    assert.match(sample.stats, /KILLS/);
    assert.match(sample.score, /4.*3/);
  }
  await page.locator(".round-result").waitFor({ state: "detached" });
  report.removedAfterExit = true;
  // Capture the cut independently so screenshot work cannot delay the real
  // 0/150/350 ms lifecycle observations above.
  packet.round = { phase: "over", win_team: "CT" };
  packet.phase_countdowns = { phase: "over", phase_ends_in: 5 };
  await send();
  await page.locator(".winner-panel").waitFor();
  await page.waitForTimeout(700);
  packet.round = { phase: "freezetime" };
  packet.phase_countdowns = { phase: "freezetime", phase_ends_in: 15 };
  await send();
  await page.locator(".round-result.is-leaving").waitFor();
  await page.locator(".round-result.is-leaving").evaluate((el) => {
    for (const animation of el.getAnimations({ subtree: true })) {
      animation.pause();
      if (
        animation.animationName === "winner-close" ||
        animation.animationName === "winner-exit-sweep"
      )
        animation.currentTime = 225;
    }
  });
  await page.screenshot({
    path: "test-results/round-panel-v218-mid-exit.png",
    clip: { x: 760, y: 150, width: 400, height: 120 },
  });
  await page.locator(".round-result").waitFor({ state: "detached" });
  for (const motion of ["reduced", "off"]) {
    await request("/api/settings", { broadcast: { motion } }, "PATCH");
    packet.round = { phase: "over", win_team: "CT" };
    packet.phase_countdowns = { phase: "over", phase_ends_in: 5 };
    await send();
    await page.locator(".winner-panel").waitFor();
    packet.round = { phase: "freezetime" };
    packet.phase_countdowns = { phase: "freezetime", phase_ends_in: 15 };
    await send();
    await page
      .locator(".round-result.is-leaving")
      .waitFor({ state: "attached" });
    const style = await page.locator(".winner-panel").evaluate((el) => ({
      duration: getComputedStyle(el).animationDuration,
      animation: getComputedStyle(el).animationName,
      hidden: getComputedStyle(el.parentElement).visibility,
    }));
    if (motion === "reduced") assert.equal(style.duration, "0.12s");
    else {
      assert.equal(style.animation, "none");
      assert.equal(style.hidden, "hidden");
    }
    report[motion] = style;
    await page.locator(".round-result").waitFor({ state: "detached" });
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
  report.errors = errors;
  report.failedRequests = failed;
  fs.writeFileSync(
    "test-results/center-panels-v218-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
