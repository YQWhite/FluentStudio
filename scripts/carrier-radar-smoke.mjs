import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
import { chromium } from "playwright";
import { defaults, normalizeGsi } from "../shared/model.mjs";
import { unproject } from "../shared/radar-math.mjs";

// Run the actual Canvas renderer, including normalized GSI inventory, without
// connecting to the user's server or needing a live match.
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
const maps = ${fs.readFileSync("shared/maps.json", "utf8")};
const shapes = ${fs.readFileSync("shared/radar-glyphs.json", "utf8")};
${[
  "shared/radar-math.mjs",
  "shared/radar-motion.mjs",
  "shared/radar-utility.mjs",
  "shared/bomb-carrier.mjs",
  "src/radar/effects.ts",
  "src/radar/symbols.ts",
  "src/radar/markers.ts",
  "src/radar/engine.ts",
]
  .map(compile)
  .join("\n")}
window.carrierCheck = { RadarEngine, bombCarrierId };
})()`;
const maps = JSON.parse(fs.readFileSync("shared/maps.json", "utf8"));
const ids = ["76561198000000101", "76561198000000102", "76561198000000103"];
const positions = [0.3, 0.5, 0.7].map((x) =>
  unproject([x, 0.5], maps.de_mirage),
);
const packet = {
  map: { name: "de_mirage", round: 1 },
  round: { phase: "live" },
  phase_countdowns: { phase: "live", phase_ends_in: 80 },
  player: { steamid: ids[1] },
  allplayers: Object.fromEntries(
    ids.map((id, index) => [
      id,
      {
        name: "SAME NAME",
        team: index === 2 ? "CT" : "T",
        observer_slot: index,
        position: positions[index].join(","),
        forward: "1,0,0",
        state: { health: 100 },
        weapons: {
          weapon_0: { name: "weapon_ak47", type: "Rifle", state: "active" },
          ...(index === 0
            ? {
                weapon_1: { name: "weapon_c4", type: "C4", state: "holstered" },
              }
            : {}),
        },
      },
    ]),
  ),
  bomb: { state: "carried", player: ids[0] },
};
const frame = normalizeGsi(packet);
const browser = await chromium.launch({ headless: true });
fs.mkdirSync("test-results", { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 640 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent(
    "<style>body{margin:0;background:#111a22;color:white;font:16px Arial}canvas{width:512px;height:512px}h2{margin:20px}</style><h2>C4 CARRIER: RED OUTLINE / OBSERVED: WHITE CENTRE</h2>",
  );
  await page.evaluate(code);
  const report = await page.evaluate(
    async ({ settings, frame, ids }) => {
      const { RadarEngine, bombCarrierId } = window.carrierCheck;
      const source = document.createElement("canvas");
      source.width = source.height = 1024;
      const background = source.getContext("2d");
      background.fillStyle = "#10233a";
      background.fillRect(0, 0, 1024, 1024);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1024;
      document.body.append(canvas);
      const engine = new RadarEngine(canvas);
      engine.mapName = frame.map;
      engine.mapImage = await createImageBitmap(source);
      engine.settings = settings;
      engine.settings.radar.opacity = 1;
      engine.settings.broadcast.motion = "off";
      const pixel = (x, y) => [
        ...engine.ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data,
      ];
      const redPixels = (index, scale = 1) => {
        const cx = [0.3, 0.5, 0.7][index] * 1024 * scale;
        const cy = 512 * scale;
        const size = Math.ceil(76 * scale);
        const data = engine.ctx.getImageData(
          Math.floor(cx - size / 2),
          Math.floor(cy - size / 2),
          size,
          size,
        ).data;
        let count = 0;
        for (let i = 0; i < data.length; i += 4)
          if (
            data[i] > 220 &&
            data[i + 1] < 95 &&
            data[i + 2] < 90 &&
            data[i + 3] > 200
          )
            count++;
        return count;
      };
      const draw = (value, width = 1024) => {
        engine.resize(width);
        engine.motion.reset();
        engine.update(value);
        engine.draw(performance.now() + 500);
        return {
          owner: bombCarrierId(value),
          reds: ids.map((_, index) => redPixels(index, width / 1024)),
        };
      };
      const normal = draw(frame);
      const ring = pixel(0.3 * 1024, 512 - 25);
      const observedFrame = structuredClone(frame);
      observedFrame.observed = ids[0];
      const observed = draw(observedFrame);
      // Avoid the upright number in the centre when checking white fill.
      observed.centre = pixel(0.3 * 1024 - 12, 512);
      const snapshot = document.createElement("img");
      snapshot.src = canvas.toDataURL();
      snapshot.style.cssText = "width:512px;height:512px";
      document.body.append(snapshot);
      const highResolution = draw(observedFrame, 2048);
      const transferredFrame = structuredClone(frame);
      transferredFrame.bomb.player = ids[1];
      const transferred = draw(transferredFrame);
      const terminal = {};
      for (const state of [
        "dropped",
        "planted",
        "defusing",
        "defused",
        "exploded",
      ]) {
        const value = structuredClone(frame);
        value.bomb.state = state;
        terminal[state] = draw(value);
      }
      const deadFrame = structuredClone(frame);
      deadFrame.players[0].hp = 0;
      const dead = draw(deadFrame);
      const plantingFrame = structuredClone(frame);
      plantingFrame.bomb.state = "planting";
      const planting = draw(plantingFrame);
      const inventoryFrame = structuredClone(frame);
      inventoryFrame.bomb = null;
      const inventory = draw(inventoryFrame);
      inventoryFrame.players[0].weapons = [];
      const removed = draw(inventoryFrame);
      const noOwnerFrame = structuredClone(frame);
      delete noOwnerFrame.bomb.player;
      const noOwner = draw(noOwnerFrame);
      noOwnerFrame.players[1].weapons.push({
        name: "c4",
        type: "C4",
        active: false,
      });
      const ambiguous = draw(noOwnerFrame);
      const overlapFrame = structuredClone(observedFrame);
      overlapFrame.players[1].position = [...overlapFrame.players[0].position];
      // Put the observed player first to verify the engine still draws it last.
      draw(overlapFrame);
      const observedOnTop = pixel(0.3 * 1024 - 12, 512);
      draw(frame);
      return {
        normal,
        ring,
        observed,
        highResolution,
        transferred,
        terminal,
        dead,
        planting,
        inventory,
        removed,
        noOwner,
        ambiguous,
        observedOnTop,
      };
    },
    { settings: structuredClone(defaults), frame, ids },
  );
  assert.equal(report.normal.owner, ids[0]);
  assert.ok(
    report.normal.reds[0] > 300,
    "Carrier must have a clear close-fitting red outline",
  );
  assert.deepEqual(report.normal.reds.slice(1), [0, 0]);
  assert.deepEqual(report.ring, [255, 59, 54, 255]);
  assert.equal(report.observed.owner, ids[0]);
  assert.ok(report.observed.reds[0] > 300);
  assert.deepEqual(report.observed.centre, [247, 251, 250, 255]);
  assert.deepEqual(report.observedOnTop, [247, 251, 250, 255]);
  assert.ok(
    report.highResolution.reds[0] > report.observed.reds[0] * 3.8,
    "Ring must scale with the radar output resolution",
  );
  assert.equal(report.transferred.owner, ids[1]);
  assert.equal(report.transferred.reds[0], 0);
  assert.ok(report.transferred.reds[1] > 300);
  for (const value of Object.values(report.terminal)) {
    assert.equal(value.owner, null);
    assert.deepEqual(
      value.reds,
      [0, 0, 0],
      "Dropped or planted bomb must override stale inventory",
    );
  }
  assert.equal(report.dead.owner, null);
  assert.deepEqual(report.dead.reds, [0, 0, 0]);
  for (const key of ["planting", "inventory", "noOwner"]) {
    assert.equal(report[key].owner, ids[0]);
    assert.ok(report[key].reds[0] > 300);
  }
  for (const key of ["removed", "ambiguous"]) {
    assert.equal(report[key].owner, null);
    assert.deepEqual(report[key].reds, [0, 0, 0]);
  }
  assert.deepEqual(errors, []);
  await page.screenshot({ path: "test-results/carrier-radar-v217.png" });
  fs.writeFileSync(
    "test-results/carrier-radar-v217.json",
    JSON.stringify({ ...report, errors }, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
