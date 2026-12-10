import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import ts from "typescript";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";
import { unproject } from "../shared/radar-math.mjs";
import { defaults } from "../shared/model.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/gsi-grenade-v218-"));
const service = await startServer({ port: 32211, dataDir });
const browser = await chromium.launch({ headless: true });
const base = `http://127.0.0.1:${service.port}`;
const token = fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim();
const ct = "76561198000000001",
  t = "76561198000000002";
const maps = JSON.parse(fs.readFileSync("shared/maps.json", "utf8"));
const smokePosition = unproject([0.5, 0.5], maps.de_mirage);
const firePosition = unproject([0.2, 0.25], maps.de_mirage);
const compile = (file) =>
  ts
    .transpileModule(fs.readFileSync(file, "utf8"), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
      },
    })
    .outputText.replace(/^import .+;$/gm, "")
    .replace(/^export /gm, "");
const code = `(() => {
const maps = ${JSON.stringify(maps)};
const shapes = ${fs.readFileSync("shared/radar-glyphs.json", "utf8")};
${["shared/radar-math.mjs", "shared/radar-motion.mjs", "shared/radar-utility.mjs", "shared/bomb-carrier.mjs", "src/radar/effects.ts", "src/radar/symbols.ts", "src/radar/markers.ts", "src/radar/engine.ts"].map(compile).join("\n")}
window.makeOwnerCanvas = async (settings) => {
  const source = document.createElement('canvas'); source.width = source.height = 1024;
  source.getContext('2d').fillStyle = '#10233a'; source.getContext('2d').fillRect(0,0,1024,1024);
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1024;
  const engine = new RadarEngine(canvas); engine.settings = settings; engine.settings.broadcast.motion = 'reduced'; engine.settings.radar.opacity = 1;
  engine.mapName = 'de_mirage'; engine.mapImage = await createImageBitmap(source);
  return { engine, canvas };
};
})()`;
const packet = {
  auth: { token },
  provider: { appid: 730 },
  map: { name: "de_mirage", phase: "live", round: 7 },
  phase_countdowns: { phase: "live", phase_ends_in: 90 },
  round: { phase: "live" },
  allplayers: {
    [ct]: { team: "CT", state: { health: 100 } },
    [t]: { team: "T", state: { health: 100 } },
  },
  grenades: {},
};
const api = async (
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
const send = async () => {
  await api("/gsi", packet);
  return (await api("/api/state")).match;
};
const page = await browser.newPage({ viewport: { width: 1050, height: 620 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const workerPage = await browser.newPage({
  viewport: { width: 1920, height: 1080 },
});
workerPage.on("pageerror", (error) => errors.push(error.message));
const workerPixels = async (name) => {
  await workerPage.locator(".radar-canvas canvas").waitFor();
  await workerPage.waitForFunction(
    () => window.__radarStats?.mode === "worker" && window.__radarStats.fps > 0,
  );
  await workerPage.waitForTimeout(600);
  const screenshot = await workerPage.screenshot({
    omitBackground: true,
    clip: { x: 16, y: 62, width: 452, height: 452 },
  });
  fs.writeFileSync(
    `test-results/gsi-grenade-owner-v218-${name}.png`,
    screenshot,
  );
  const ctPixels = await page.evaluate(
    async (data) => {
      const image = new Image();
      image.src = data;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const rgba = context.getImageData(0, 0, image.width, image.height).data;
      let count = 0;
      for (let i = 0; i < rgba.length; i += 4)
        if (
          rgba[i] > 80 &&
          rgba[i + 1] > rgba[i] + 12 &&
          rgba[i + 2] > rgba[i] + 20
        )
          count++;
      return count;
    },
    `data:image/png;base64,${screenshot.toString("base64")}`,
  );
  return {
    mode: await workerPage.evaluate(() => window.__radarStats.mode),
    ctPixels,
  };
};
try {
  await api("/api/settings", { broadcast: { motion: "reduced" } }, "PATCH");
  await page.setContent(
    "<style>body{margin:0;background:#10233a;color:white;font:16px Arial}canvas{width:500px;height:500px}h2{padding:0 20px}</style><h2>REAL GSI → SERVER OWNERSHIP → CANVAS / THROWER REMOVED</h2>",
  );
  await page.evaluate(code);
  await page.evaluate(async (settings) => {
    window.ownerCanvas = await window.makeOwnerCanvas(settings);
    document.body.append(window.ownerCanvas.canvas);
    window.paintOwnerFrame = async (frame, fresh = false) => {
      const holder = fresh
        ? await window.makeOwnerCanvas(settings)
        : window.ownerCanvas;
      holder.engine.update(frame);
      holder.engine.draw(performance.now() + 600);
      const rgba = holder.engine.ctx.getImageData(0, 0, 1024, 1024).data;
      let ctPixels = 0,
        neutralPixels = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        if (
          rgba[i] > 80 &&
          rgba[i + 1] > rgba[i] + 12 &&
          rgba[i + 2] > rgba[i] + 20
        )
          ctPixels++;
        if (
          rgba[i] > 180 &&
          Math.abs(rgba[i] - rgba[i + 1]) < 12 &&
          Math.abs(rgba[i + 1] - rgba[i + 2]) < 12
        )
          neutralPixels++;
      }
      if (fresh) document.body.append(holder.canvas);
      return {
        sides: [...holder.engine.recentEffects.values()].map((e) => e.side),
        image: holder.canvas.toDataURL(),
        ctPixels,
        neutralPixels,
        effects: holder.engine.recentEffects.size,
      };
    };
  }, structuredClone(defaults));
  const paint = (frame, fresh = false) =>
    page.evaluate(({ frame, fresh }) => window.paintOwnerFrame(frame, fresh), {
      frame,
      fresh,
    });
  const report = {};
  packet.grenades = {
    projectile: {
      owner: ct,
      type: "smoke",
      position: smokePosition,
      lifetime: 1.5,
      effecttime: 0,
    },
  };
  let frame = await send();
  await paint(frame);
  assert.equal(frame.grenades[0].ownerSide, "CT");
  packet.allplayers[ct] = { state: { health: 0 } }; // Dead GSI record no longer gives team.
  packet.grenades.projectile = {
    ...packet.grenades.projectile,
    owner: "-1",
    lifetime: 1.7,
  };
  frame = await send();
  await paint(frame);
  assert.equal(frame.grenades[0].owner, ct);
  assert.equal(frame.grenades[0].ownerSide, "CT");
  packet.allplayers = { [t]: packet.allplayers[t] }; // Thrower disappears entirely.
  packet.grenades = {
    smokeCloud: {
      owner: "0",
      type: "smoke",
      position: smokePosition,
      lifetime: 1.9,
      effecttime: 0.2,
    },
  };
  frame = await send();
  const baseline = await paint(frame);
  assert.equal(frame.grenades[0].ownerSide, "CT");
  assert.ok(baseline.ctPixels > 1000);
  assert.equal(baseline.neutralPixels, 0);
  packet.grenades.smokeCloud = {
    owner: "-1",
    type: "smoke",
    position: smokePosition,
  }; // Age fields omitted after death.
  frame = await send();
  const missing = await paint(frame);
  assert.ok(frame.grenades[0].effecttime >= 0.2);
  assert.equal(missing.image, baseline.image);
  const fresh = await paint(frame, true);
  assert.equal(fresh.image, baseline.image);
  report.deathAndLateConsumer = {
    owner: frame.grenades[0].owner,
    side: frame.grenades[0].ownerSide,
    ctPixels: missing.ctPixels,
    neutralPixels: missing.neutralPixels,
    samePixelsAfterDeath: true,
    freshWorkerSamePixels: true,
  };
  await workerPage.goto(`${base}/overlay?layer=radar`);
  report.realWorker = await workerPixels("worker-smoke");
  assert.ok(report.realWorker.ctPixels > 150);

  packet.allplayers[ct] = { team: "CT", state: { health: 100 } };
  packet.grenades.incProjectile = {
    owner: ct,
    type: "incgrenade",
    position: firePosition,
    lifetime: 1.4,
  };
  await paint(await send());
  delete packet.allplayers[ct];
  delete packet.grenades.incProjectile;
  packet.grenades.inferno = {
    owner: "0",
    type: "inferno",
    lifetime: 0.1,
    flames: {
      a: firePosition,
      b: [firePosition[0] + 160, firePosition[1], firePosition[2]],
    },
  };
  frame = await send();
  await paint(frame);
  assert.equal(frame.grenades.find((g) => g.id === "inferno").ownerSide, "CT");
  packet.grenades.inferno.owner = "-1";
  packet.grenades.inferno.lifetime = 0.3;
  delete packet.grenades.inferno.flames.a;
  frame = await send();
  const fire = await paint(frame);
  assert.ok(fire.sides.every((side) => side === "CT"));
  assert.equal(fire.neutralPixels, 0);
  report.infernoEntityReplacement = {
    side: "CT",
    flameCellRemovalPreservesSide: true,
    neutralPixels: fire.neutralPixels,
  };

  report.boundaries = [];
  for (const [round, phase] of [
    [7, "over"],
    [8, "over"],
    [8, "freezetime"],
    [8, "live"],
  ]) {
    packet.map.round = round;
    packet.round.phase = phase;
    packet.phase_countdowns.phase = phase;
    frame = await send();
    assert.equal(frame.grenades.length, 0);
    const image = await paint(frame, true);
    assert.equal(image.effects, 0);
    report.boundaries.push({
      round,
      phase,
      publishedGrenades: frame.grenades.length,
      freshWorkerEffects: image.effects,
    });
  }
  await workerPage.reload();
  report.freshWorkerAfterRound = await workerPixels("worker-retired");
  assert.equal(report.freshWorkerAfterRound.ctPixels, 0);
  packet.grenades = {
    smokeCloud: {
      owner: t,
      type: "smoke",
      position: smokePosition,
      lifetime: 0.1,
      effecttime: 0.1,
    },
  };
  frame = await send();
  assert.equal(frame.grenades[0].ownerSide, "T");
  report.realNewThrow = frame.grenades[0].ownerSide;
  await api("/api/mode", { mode: "demo" });
  await api("/api/mode", { mode: "live" });
  packet.allplayers = {};
  packet.grenades = {
    unknown: {
      owner: "0",
      type: "smoke",
      position: smokePosition,
      lifetime: 4,
      effecttime: 2,
    },
  };
  frame = await send();
  assert.equal(frame.grenades[0].ownerSide, null);
  report.sourceResetDoesNotGuess = true;
  assert.deepEqual(errors, []);
  report.errors = errors;
  fs.writeFileSync(
    "test-results/gsi-grenade-owner-v218-report.json",
    JSON.stringify(report, null, 2),
  );
  await page.screenshot({ path: "test-results/gsi-grenade-owner-v218.png" });
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
