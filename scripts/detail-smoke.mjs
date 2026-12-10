import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";
import { demoFrame } from "../server/demo.mjs";
const dataDir = fs.mkdtempSync(path.resolve(".local/detail-ui-"));
const service = await startServer({ port: 32195, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  recordVideo: {
    dir: "test-results/detail-video",
    size: { width: 1920, height: 1080 },
  },
});
const page = await context.newPage();
const errors = [],
  report = {};
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
});
const api = async (route, body, method = "POST") => {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, `${route}: ${await response.text()}`);
};
const model = demoFrame(0);
const packet = {
  provider: { appid: 730, steamid: "76561198000000001" },
  auth: {
    token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
  },
  map: {
    name: "de_mirage",
    round: 7,
    team_ct: { score: 4 },
    team_t: { score: 3 },
  },
  round: { phase: "live" },
  phase_countdowns: { phase: "live", phase_ends_in: 90 },
  player: { steamid: "demo-1" },
  allplayers: Object.fromEntries(
    model.players.map((p) => [
      p.id,
      {
        name: p.name,
        team: p.team,
        observer_slot: p.slot,
        position: p.position.join(","),
        forward: p.forward.join(","),
        state: {
          health: 100,
          armor: 100,
          helmet: true,
          money: p.money,
          round_kills: p.roundKills,
        },
        match_stats: { kills: p.kills, deaths: p.deaths },
        weapons: Object.fromEntries(
          p.weapons.map((w, i) => [
            `weapon_${i}`,
            {
              name: `weapon_${w.name}`,
              type: w.type,
              state: w.active ? "active" : "holstered",
              ammo_clip: w.ammo,
              ammo_reserve: w.reserve,
            },
          ]),
        ),
      },
    ]),
  ),
  grenades: Object.fromEntries(
    model.grenades.map((g) => [g.id, { ...g, position: g.position.join(",") }]),
  ),
};
let heartbeat;
const send = () => api("/gsi", packet);
const wait = (ms) => page.waitForTimeout(ms);
try {
  await send();
  heartbeat = setInterval(() => {
    void send().catch((e) => errors.push(e.message));
  }, 1000);
  await page.goto(`${base}/preview`);
  await page.waitForFunction(() => window.__radarStats?.fps > 0);
  await wait(700);
  assert.equal(
    await page.locator(".alive-counter").count(),
    0,
    "Initial lineup must not show alive popup",
  );
  const row = page.locator('[data-steamid="demo-1"]');
  const observedBackground = await row.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  packet.player.steamid = "demo-6";
  await send();
  await wait(100);
  const normalBackground = await row.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  assert.equal(
    observedBackground,
    normalBackground,
    "POV must not change the whole card background",
  );
  assert.equal(
    await page
      .locator('[data-steamid="demo-6"]')
      .evaluate((el) => getComputedStyle(el).outlineWidth),
    "1px",
  );
  report.observedOutlineOnly = true;
  packet.player.steamid = "demo-2";
  await send();
  await wait(150);
  packet.allplayers["demo-2"].state.health = 76;
  await send();
  const trail = page.locator('[data-steamid="demo-2"] .damage-trail');
  await trail.waitFor();
  await wait(80);
  const first = await trail.evaluate((el) => ({
    width: el.getBoundingClientRect().width,
    opacity: Number(getComputedStyle(el).opacity),
  }));
  await wait(500);
  packet.allplayers["demo-2"].state.health = 52;
  await send();
  await wait(100);
  assert.equal(
    await trail.count(),
    1,
    "Two consecutive hits must merge into one damage region",
  );
  const widths = await trail.evaluateAll((nodes) =>
    nodes.map((el) => el.getBoundingClientRect().width),
  );
  assert.ok(Math.abs(widths[0] - 310 * 0.48) < 0.3);
  const merged = await trail.evaluate((el) => ({
    width: el.getBoundingClientRect().width,
    opacity: Number(getComputedStyle(el).opacity),
    position: el.style.getPropertyValue("--damage-position"),
  }));
  assert.equal(merged.position, "52%");
  assert.ok(
    merged.opacity >= first.opacity - 0.01,
    "A new hit restarts the whole merged segment's hold",
  );
  assert.equal(
    await page
      .locator(".focus-bar .damage-trail-layer")
      .evaluate((el) => el.getBoundingClientRect().height),
    32,
  );
  await wait(1100);
  const last = await trail.first().evaluate((el) => ({
    width: el.getBoundingClientRect().width,
    opacity: Number(getComputedStyle(el).opacity),
  }));
  assert.ok(
    Math.abs(merged.width - last.width) < 0.2,
    "Damage segment must fade without shrinking",
  );
  assert.ok(last.opacity < first.opacity, "Damage segment must fade");
  await wait(600);
  assert.equal(
    await trail.count(),
    1,
    "The first hit's former expiry must not remove the merged trail",
  );
  assert.ok(
    Number(await trail.evaluate((el) => getComputedStyle(el).opacity)) > 0.05,
  );
  await wait(600);
  assert.equal(
    await trail.count(),
    0,
    "A finished damage segment must be removed",
  );
  report.damageFade = { first, merged, last, widths };
  packet.allplayers["demo-4"].state.health = 0;
  await send();
  await page.locator(".alive-counter.is-present").waitFor();
  await wait(1200);
  packet.allplayers["demo-8"].state.health = 0;
  await send();
  await wait(2700);
  assert.equal(
    await page.locator(".alive-counter.is-present").count(),
    1,
    "A second death must restart the display timeout",
  );
  await wait(1200);
  assert.equal(await page.locator(".alive-counter").count(), 0);
  report.transientAlive = true;
  packet.allplayers["demo-6"].state.health = 76;
  packet.allplayers["demo-2"].state.smoked = 220;
  packet.bomb = {
    state: "planting",
    player: "demo-6",
    countdown: 3.2,
    position: model.players[6].position.join(","),
  };
  await send();
  const arrival = page.locator(".bomb-arrival");
  await arrival.waitFor();
  const spawn = await arrival.boundingBox();
  packet.bomb.countdown = 2.2;
  await send();
  await wait(180);
  await page.screenshot({ path: "test-results/detail-planting.png" });
  await wait(550);
  const settled = await arrival.boundingBox();
  assert.ok(
    spawn.width > settled.width,
    "Bomb entry must settle from a larger size",
  );
  assert.equal(
    await page.locator('[data-action="planting"] .player-action-icon').count(),
    1,
  );
  assert.equal(await page.locator(".player-action-progress").count(), 0);
  assert.equal(
    await page.locator('[data-smoked="true"] .player-smoke').count(),
    1,
  );
  packet.bomb.countdown = 1.6;
  await send();
  await wait(250);
  const beforeColor = await page
    .locator(".bomb-icon")
    .evaluate((el) => getComputedStyle(el).color);
  packet.bomb.countdown = 0.15;
  await send();
  await wait(250);
  const afterColor = await page
    .locator(".bomb-icon")
    .evaluate((el) => getComputedStyle(el).color);
  assert.notEqual(beforeColor, afterColor);
  assert.ok(
    Number(afterColor.match(/\d+/g)[1]) < Number(beforeColor.match(/\d+/g)[1]),
    "Planting colour follows the remaining timer towards red",
  );
  packet.bomb = { ...packet.bomb, state: "planted", countdown: 32 };
  packet.phase_countdowns = { phase: "bomb", phase_ends_in: 32 };
  await send();
  await wait(300);
  assert.equal(await page.locator(".score-clock.bomb strong").count(), 0);
  const bar = page.getByRole("progressbar", { name: "炸弹爆炸倒计时" });
  assert.ok(Number(await bar.getAttribute("aria-valuenow")) >= 30);
  const pulseA = await page
    .locator(".bomb-pulse")
    .evaluate((el) => getComputedStyle(el).transform);
  await wait(350);
  const pulseB = await page
    .locator(".bomb-pulse")
    .evaluate((el) => getComputedStyle(el).transform);
  assert.notEqual(pulseA, pulseB);
  await page.screenshot({ path: "test-results/detail-planted.png" });
  packet.bomb = {
    ...packet.bomb,
    state: "defusing",
    countdown: 5,
    player: "demo-1",
  };
  packet.phase_countdowns.phase_ends_in = 26;
  await send();
  await wait(300);
  assert.ok(
    Number(await bar.getAttribute("aria-valuenow")) >= 24,
    "Defuse timer must not replace the explosion timer",
  );
  assert.equal(
    await page.locator('[data-action="defusing"] .player-action-icon').count(),
    1,
  );
  report.bombStates = {
    spawn,
    settled,
    beforeColor,
    afterColor,
    defuseExplosionSeconds: Number(await bar.getAttribute("aria-valuenow")),
  };
  // Remove all moving overlays and keep player positions fixed: a changed canvas
  // then proves the smoke/fire symbols themselves animate.
  delete packet.bomb;
  packet.phase_countdowns = { phase: "live", phase_ends_in: 60 };
  await send();
  await wait(450);
  const canvas = page.locator(".radar-canvas");
  const animatedA = await canvas.screenshot();
  await wait(350);
  const animatedB = await canvas.screenshot();
  assert.notDeepEqual(
    animatedA,
    animatedB,
    "Smoke/fire should animate while players are stationary",
  );
  await api("/api/settings", { broadcast: { motion: "off" } }, "PATCH");
  await wait(450);
  const stillA = await canvas.screenshot();
  await wait(350);
  const stillB = await canvas.screenshot();
  assert.deepEqual(
    stillA,
    stillB,
    "Motion off must freeze smoke/fire animation",
  );
  await api("/api/settings", { broadcast: { motion: "full" } }, "PATCH");
  await wait(300);
  await page.screenshot({ path: "test-results/detail-gameplay.png" });
  report.nativeEffects = true;
  assert.equal(await page.locator("video").count(), 0);
  assert.deepEqual(errors, []);
  fs.writeFileSync(
    "test-results/detail-report.json",
    JSON.stringify({ ...report, errors }, null, 2),
  );
  console.log(JSON.stringify({ ...report, errors }, null, 2));
} finally {
  clearInterval(heartbeat);
  await context.close();
  const videoPath = await page.video().path();
  fs.copyFileSync(videoPath, "test-results/hud-detail-demo.webm");
  await browser.close();
  await service.close();
}
