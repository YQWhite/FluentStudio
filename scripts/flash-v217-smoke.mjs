import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/flash-v217-"));
const service = await startServer({ port: 32193, dataDir });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const base = `http://127.0.0.1:${service.port}`;
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const packet = {
  provider: { appid: 730 },
  auth: {
    token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
  },
  map: {
    name: "de_mirage",
    round: 1,
    team_ct: { score: 1 },
    team_t: { score: 0 },
  },
  phase_countdowns: { phase: "live", phase_ends_in: 90 },
  player: { steamid: "76561198000000001", state: { flashed: 0 } },
  allplayers: {
    "76561198000000001": {
      name: "FLASH TEST",
      team: "CT",
      observer_slot: 0,
      position: "0,0,0",
      forward: "1,0,0",
      state: { health: 100, armor: 100, helmet: true, money: 1200 },
      weapons: {
        rifle: { name: "weapon_m4a1", type: "Rifle", state: "active" },
      },
    },
  },
};
const request = async (route, body, method = "POST") => {
  const response = await fetch(base + route, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, `${route}: ${await response.text()}`);
};
const send = () => request("/gsi", packet);
const blind = page.locator(
  '.player-row[data-steamid="76561198000000001"] > .player-blind',
);
const paint = () =>
  blind.evaluate((el) => {
    const css = getComputedStyle(el);
    const rgba = css.backgroundColor.match(/[\d.]+/g).map(Number);
    const box = el.getBoundingClientRect(),
      parent = el.parentElement.getBoundingClientRect();
    return {
      opacity: Number(css.opacity),
      alpha: rgba[3] ?? 1,
      duration: css.transitionDuration,
      rising: el.dataset.rising,
      width: box.width,
      height: box.height,
      parentWidth: parent.width,
      parentHeight: parent.height,
      coverageRatio: (box.width * box.height) / (parent.width * parent.height),
      boundsError:
        Math.abs(box.width - parent.width) +
        Math.abs(box.height - parent.height),
      layer: Number(css.zIndex),
    };
  });
const screenshotPaint = async (name) => {
  const png = await blind.locator("..").screenshot({
    path: `test-results/flash-v217-${name}.png`,
  });
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (character) =>
      character.charCodeAt(0),
    );
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: "image/png" }),
    );
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    // A blank part below the rifle avoids glyph and portrait pixels.
    const patch = context.getImageData(230, 38, 20, 10).data;
    const rgb = [0, 0, 0];
    for (let i = 0; i < patch.length; i += 4)
      for (let channel = 0; channel < 3; channel++)
        rgb[channel] += patch[i + channel];
    return {
      width: bitmap.width,
      height: bitmap.height,
      rgb: rgb.map((sum) => sum / (patch.length / 4)),
    };
  }, png.toString("base64"));
};
const report = {};
try {
  const targetId = packet.player.steamid;
  const controlId = "76561198000000002";
  packet.allplayers[controlId] = structuredClone(packet.allplayers[targetId]);
  packet.allplayers[controlId].name = "UNFLASHED CONTROL";
  packet.allplayers[controlId].observer_slot = 1;
  packet.allplayers[controlId].state.flashed = 0;
  await send();
  await page.goto(base + "/preview");
  await blind.waitFor();
  await page.waitForTimeout(700);
  report.baseline = await paint();
  assert.equal(report.baseline.opacity, 0);
  report.baselinePixels = await screenshotPaint("baseline-card");
  // The captured live feed reports 1; it must visibly flash just like 255.
  // Focused state fallback: allplayers deliberately has no flashed property.
  packet.player.state.flashed = 1;
  await send();
  await page.waitForFunction(
    () =>
      Number(
        getComputedStyle(document.querySelector(".player-blind")).opacity,
      ) >= 0.99,
  );
  report.peak = await paint();
  report.peak.input = 1;
  assert.ok(report.peak.opacity * report.peak.alpha >= 0.65);
  assert.ok(report.peak.opacity * report.peak.alpha <= 0.7);
  assert.ok(Number.parseFloat(report.peak.duration) <= 0.1);
  assert.equal(report.peak.width, 310);
  assert.equal(report.peak.height, 72);
  assert.equal(report.peak.coverageRatio, 1);
  assert.ok(report.peak.boundsError < 0.1 && report.peak.layer >= 3);
  report.peakPixels = await screenshotPaint("peak-card");
  const white = [242, 243, 237];
  report.pixelDifference = report.peakPixels.rgb.map(
    (value, channel) => value - report.baselinePixels.rgb[channel],
  );
  for (let channel = 0; channel < 3; channel++) {
    const expected =
      report.baselinePixels.rgb[channel] * 0.32 + white[channel] * 0.68;
    assert.ok(Math.abs(report.peakPixels.rgb[channel] - expected) < 2);
    assert.ok(
      report.pixelDifference[channel] > 95 &&
        report.pixelDifference[channel] < 150,
    );
  }
  report.gainVsPrevious = report.pixelDifference.map(
    (difference, channel) =>
      difference /
      ((white[channel] - report.baselinePixels.rgb[channel]) * 0.48),
  );
  assert.ok(report.gainVsPrevious.every((gain) => gain > 1.35 && gain < 1.5));
  const previousIndicatorAlpha = 0.48 * (0.45 + 0.55 * Math.sqrt(1 / 255));
  report.gainVsPreviousIndicator1 = report.pixelDifference.map(
    (difference, channel) =>
      difference /
      ((white[channel] - report.baselinePixels.rgb[channel]) *
        previousIndicatorAlpha),
  );
  assert.ok(
    report.gainVsPreviousIndicator1.every((gain) => gain > 2.8 && gain < 3.05),
  );
  await page.screenshot({ path: "test-results/flash-v217-peak.png" });
  packet.player.state.flashed = 0;
  await send();
  await page.waitForTimeout(320);
  report.fade = await paint();
  assert.ok(Number.parseFloat(report.fade.duration) >= 1.25);
  assert.ok(
    report.fade.opacity > 0.3 && report.fade.opacity < report.peak.opacity,
  );
  // Re-flashing during release must brighten the existing layer again.
  packet.player.state.flashed = 255;
  await send();
  await page.waitForTimeout(150);
  report.reflash = await paint();
  assert.ok(report.reflash.opacity > report.fade.opacity);
  packet.player.state.flashed = 0;
  await send();
  await page.waitForTimeout(1700);
  assert.equal((await paint()).opacity, 0);
  // Short, partial flashes stay visible despite a zero packet 30ms later.
  packet.player.state.flashed = 64;
  await send();
  await page.waitForTimeout(30);
  packet.player.state.flashed = 0;
  await send();
  await page.waitForTimeout(120);
  report.shortPartial = await paint();
  assert.ok(report.shortPartial.opacity * report.shortPartial.alpha > 0.5);
  await page.waitForTimeout(1600);
  assert.equal((await paint()).opacity, 0);
  // A rapidly declining nonzero GSI value must still complete the peak attack.
  packet.player.state.flashed = 255;
  await send();
  await page.waitForTimeout(30);
  packet.player.state.flashed = 64;
  await send();
  await page.waitForTimeout(120);
  report.decliningPacketPeak = await paint();
  assert.ok(report.decliningPacketPeak.opacity > 0.95);
  packet.player.state.flashed = 0;
  await send();
  await page.waitForTimeout(1700);
  assert.equal((await paint()).opacity, 0);
  // An explicit zero from allplayers wins over a nonzero focused fallback.
  packet.player.state.flashed = 255;
  packet.allplayers[packet.player.steamid].state.flashed = 0;
  await send();
  await page.waitForTimeout(150);
  assert.equal((await paint()).opacity, 0);
  // Blindness belongs to the player's state, independently of who is observed.
  packet.player.steamid = controlId;
  packet.allplayers[targetId].state.flashed = 1;
  await send();
  await page.waitForFunction(
    (id) =>
      Number(
        getComputedStyle(
          document.querySelector(`[data-steamid="${id}"] .player-blind`),
        ).opacity,
      ) >= 0.99,
    targetId,
  );
  const controlOpacity = await page
    .locator(`[data-steamid="${controlId}"] .player-blind`)
    .evaluate((el) => Number(getComputedStyle(el).opacity));
  assert.equal(controlOpacity, 0);
  report.observerIndependent = {
    flashed: (await paint()).opacity,
    controlOpacity,
  };
  packet.allplayers[targetId].state.health = 0;
  await send();
  await blind.waitFor({ state: "detached" });
  packet.allplayers[targetId].state.health = 100;
  packet.allplayers[targetId].state.flashed = 0;
  await send();
  await blind.waitFor();
  assert.equal((await paint()).opacity, 0);
  report.deathClearsFlash = true;
  assert.deepEqual(errors, []);
  report.errors = errors;
  fs.writeFileSync(
    "test-results/flash-v217-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
