import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { build } from "vite";
import { startServer } from "../server/index.mjs";
import { unproject } from "../shared/radar-math.mjs";

const work = path.resolve("test-results");
fs.mkdirSync(work, { recursive: true });
const fixtureDir = fs.mkdtempSync(path.join(work, "standalone-radar-"));
const distDir = process.argv[2] ?? path.join(fixtureDir, "dist");
if (!process.argv[2]) {
  await build({ logLevel: "error", build: { outDir: distDir } });
}
const service = await startServer({ port: 0, distDir: path.resolve(distDir), dataDir: fixtureDir });
const base = `http://127.0.0.1:${service.port}`;
const token = fs.readFileSync(path.join(fixtureDir, "gsi-token"), "utf8").trim();
const map = JSON.parse(fs.readFileSync("shared/maps.json", "utf8")).de_mirage;
const ids = Array.from({ length: 10 }, (_, i) => String(76561198000000000n + BigInt(i)));
const playerPoints = ids.map((_, i) => [0.18 + (i % 5) * 0.15, i < 5 ? 0.24 : 0.70]);
const util = ["smokegrenade", "flashbang", "hegrenade", "incgrenade", "decoy",
  "molotov", "tagrenade", "smokegrenade", "flashbang", "hegrenade"];
const weapon = (name, state, type) => ({ name: `weapon_${name}`, type, state });
const packet = {
  provider: { appid: 730, steamid: ids[0] },
  auth: { token },
  map: { name: "de_mirage", round: 4, phase: "live" },
  round: { phase: "live" },
  phase_countdowns: { phase: "live", phase_ends_in: "65" },
  player: { steamid: ids[0] },
  allplayers: Object.fromEntries(ids.map((id, i) => [id, {
    name: `Player ${i + 1}`,
    team: i < 5 ? "CT" : "T",
    observer_slot: i,
    state: { health: 100 },
    position: unproject(playerPoints[i], map),
    weapons: {
      weapon_0: weapon("ak47", "holstered", "Rifle"),
      weapon_1: weapon(util[i], "active", "Grenade"),
    },
  }])),
  grenades: {},
};
const api = async (url, method, body) => {
  const response = await fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, await response.text().then((text) => response.ok ? "" : text));
};
const send = () => api("/gsi", "POST", packet);

const browser = await chromium.launch();
try {
  await api("/api/settings", "PATCH", {
    radar: { opacity: 1 },
    broadcast: { motion: "off", ctColor: "#63e1ff", tColor: "#ff77b2" },
  });
  await send();
  const initial = await (await fetch(base + "/api/state")).json();
  assert.deepEqual(initial.match.players.map((player) => player.weapons.find((w) => w.active)?.name), util);
  const errors = [];
  for (const mode of ["worker", "fallback"]) {
    const context = await browser.newContext({
      viewport: { width: 720, height: 600 },
      deviceScaleFactor: mode === "worker" ? 2 : 1,
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    // A full square image makes the test's world positions project directly
    // into normalized canvas coordinates. A real map is used for the screenshot.
    const square = await page.evaluate(() => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 1024, height: 1024 });
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#424b54";
      ctx.fillRect(0, 0, 1024, 1024);
      return canvas.toDataURL().split(",")[1];
    });
    const mapURL = "**/radars/de_mirage/radar.png";
    await context.route(mapURL, (route) => route.fulfill({
      contentType: "image/png", body: Buffer.from(square, "base64"),
    }));
    const suffix = mode === "fallback" ? "&mainthread" : "";
    const url = `${base}/overlay?layer=radar${suffix}`;
    const open = page.getByRole("button", { name: "雷达设置", exact: true });
    const close = page.getByRole("button", { name: "关闭雷达设置" });
    const playerSize = page.getByRole("slider", { name: "选手标记大小" });
    const iconSize = page.getByRole("slider", { name: "图标大小" });
    const toggle = page.getByRole("checkbox", { name: "显示投掷物轨迹" });
    const highlight = page.getByRole("checkbox", { name: "高亮手持道具" });
    const ready = async () => {
      try {
        await page.waitForFunction((expected) => window.__radarStats?.mode === expected, mode, { timeout: 5000 });
      } catch (error) {
        console.error(await page.locator("body").innerText(), await page.evaluate(() => window.__radarStats), errors);
        throw error;
      }
    };
    await page.goto(url);
    await ready();

    async function read(target = page) {
      return target.locator(".radar-canvas canvas").evaluate((source, points) => {
        // Reading through a second canvas works for both bitmaprenderer and 2D.
        const canvas = Object.assign(document.createElement("canvas"), { width: source.width, height: source.height });
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(source, 0, 0);
        const css = source.getBoundingClientRect().width;
        const ratio = canvas.width / css;
        const region = (x, y, w, h, predicate) => {
          const pixels = ctx.getImageData(Math.round(x * ratio), Math.round(y * ratio), Math.ceil(w * ratio), Math.ceil(h * ratio));
          let minX = pixels.width, maxX = -1, minY = pixels.height, maxY = -1;
          for (let row = 0; row < pixels.height; row++) {
            for (let col = 0; col < pixels.width; col++) {
              const i = (row * pixels.width + col) * 4;
              if (!predicate(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2], pixels.data[i + 3])) continue;
              minX = Math.min(minX, col);
              maxX = Math.max(maxX, col);
              minY = Math.min(minY, row);
              maxY = Math.max(maxY, row);
            }
          }
          return { width: Math.max(0, maxX - minX + 1) / ratio, height: Math.max(0, maxY - minY + 1) / ratio };
        };
        const gold = (r, g, b, a) => r > 205 && g > 170 && b < 145 && a > 170;
        const blue = (r, g, b, a) => b > 165 && g > 145 && r < 150 && a > 145;
        const pink = (r, g, b, a) => r > 210 && g < 145 && b > 145 && a > 145;
        return {
          css,
          backing: canvas.width,
          markers: points.map(([x, y], i) => {
            const cx = x * css, cy = y * css;
            const ring = region(cx - 28, cy - 28, 56, 35, gold).width;
            return {
              disc: region(cx - 25, cy - 24, 50, 48, i < 5 ? blue : pink).width,
              ring,
              badge: region(cx - 24, cy + Math.max(17, ring * 0.7), 48, 42, gold).height,
            };
          }),
          trail: region(0.40 * css, 0.46 * css - 4, 0.08 * css, 8, blue).width,
          projectile: region(0.60 * css - 45, 0.46 * css - 45, 90, 90, blue).height,
        };
      }, playerPoints);
    }
    const allHeld = async () => {
      const hasAll = ({ markers }) => markers.every(({ ring, badge }) => ring > 20 && badge > 8);
      let metrics;
      for (let i = 0; i < 40; i++) {
        metrics = await read();
        if (hasAll(metrics)) return metrics;
        await page.waitForTimeout(50);
      }
      assert.ok(hasAll(metrics), JSON.stringify(metrics.markers));
      return metrics;
    };
    const original = await allHeld();
    await page.setViewportSize({ width: 1430, height: 1200 });
    await page.waitForFunction((width) => {
      const canvas = document.querySelector(".radar-canvas canvas");
      return canvas?.getBoundingClientRect().width === 1200 && canvas.width === width;
    }, mode === "worker" ? 1600 : 1200);
    const resized = await allHeld();
    assert.equal(resized.backing, mode === "worker" ? 1600 : 1200);
    for (const [i, marker] of resized.markers.entries()) {
      for (const key of ["disc", "ring", "badge"])
        assert.ok(Math.abs(marker[key] - original.markers[i][key]) < 2.5, `${mode} player ${i} ${key}`);
    }
    await open.click();
    assert.equal(await toggle.isChecked(), false);
    assert.equal(await highlight.isChecked(), true);
    await playerSize.fill("32");
    await iconSize.fill("30");
    await highlight.uncheck();
    await page.waitForTimeout(100);
    assert.ok((await read()).markers.every(({ ring, badge }) => !ring && !badge));
    await page.keyboard.press("Escape");
    assert.equal(await close.isVisible(), false);
    await page.reload();
    await ready();
    await open.click();
    assert.equal(await playerSize.inputValue(), "32");
    assert.equal(await iconSize.inputValue(), "30");
    assert.equal(await highlight.isChecked(), false);
    await highlight.check();
    await page.waitForTimeout(100);
    const enlarged = await allHeld();
    assert.ok(enlarged.markers[1].disc > original.markers[1].disc + 7);
    assert.ok(enlarged.markers[1].badge > original.markers[1].badge + 6);
    await close.click();
    assert.equal(await close.isVisible(), false);

    packet.allplayers[ids[1]].weapons.weapon_0.state = "active";
    packet.allplayers[ids[1]].weapons.weapon_1.state = "holstered";
    packet.allplayers[ids[7]].state.health = 0;
    delete packet.allplayers[ids[8]].weapons;
    await send();
    await page.waitForTimeout(120);
    const switched = await read();
    for (const i of [1, 7, 8]) {
      assert.equal(switched.markers[i].badge, 0, `${mode} player ${i}`);
      assert.equal(switched.markers[i].ring, 0, `${mode} player ${i}`);
    }
    assert.ok(switched.markers[0].badge > 15 && switched.markers[9].badge > 15);
    packet.allplayers[ids[1]].weapons.weapon_0.state = "holstered";
    packet.allplayers[ids[1]].weapons.weapon_1.state = "active";
    packet.allplayers[ids[7]].state.health = 100;
    packet.allplayers[ids[8]].weapons = { weapon_1: weapon(util[8], "active", "Grenade") };
    await send();

    const hud = await context.newPage();
    await hud.goto(base + "/overlay?mainthread");
    await hud.locator(".scoreboard").waitFor();
    assert.equal(await hud.locator(".standalone-radar-controls").count(), 0);
    assert.ok((await read(hud)).markers.every(({ ring, badge }) => !ring && !badge));
    await hud.close();

    const smoke = { type: "smoke", owner: ids[0], effecttime: 0 };
    packet.grenades.throw = smoke;
    async function flight() {
      for (const [i, x] of [0.27, 0.34, 0.42, 0.51, 0.60].entries()) {
        smoke.position = unproject([x, 0.46], map);
        smoke.lifetime = 0.12 + i * 0.1;
        await send();
        await page.waitForTimeout(100);
      }
    }
    await flight();
    assert.equal((await read()).trail, 0, "trails default off");
    await open.click();
    await toggle.check();
    await close.click();
    await page.waitForTimeout(100);
    const thrown = await read();
    assert.ok(thrown.trail > 40 && thrown.projectile > 12, JSON.stringify(thrown));
    smoke.effecttime = 1;
    await send();
    await page.waitForTimeout(120);
    const cloud = await read();
    assert.equal(cloud.trail, 0, "a smoke cloud has no trail");
    assert.ok(cloud.projectile > thrown.projectile, "the existing smoke cloud still renders");
    await page.reload();
    await ready();
    await open.click();
    assert.equal(await toggle.isChecked(), true);
    if (mode === "worker") {
      await context.unroute(mapURL);
      await page.setViewportSize({ width: 1050, height: 780 });
      await page.reload();
      await ready();
      await open.click();
      fs.mkdirSync("test-results", { recursive: true });
      await page.screenshot({ path: "test-results/standalone-radar.png", omitBackground: true, scale: "css" });
    }
    packet.grenades = {};
    await send();
    await context.close();
    console.log(`${mode}: ten players, CSS sizes, GSI switching, settings, trajectory, and full HUD passed`);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await service.close();
}
