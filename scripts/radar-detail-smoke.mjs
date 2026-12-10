import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
import { chromium } from "playwright";
import { defaults } from "../shared/model.mjs";

// Exercise the actual renderer in a real Canvas, without a server, socket or
// live game. Keeping the clock deterministic makes expiry an exact-frame check.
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
window.radarCheck = { RadarEngine, EffectFrames, unproject, maps };
})()`;
fs.mkdirSync("test-results", { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1040, height: 610 },
  });
  await page.setContent(
    '<canvas width="1040" height="610"></canvas><style>body{margin:0;background:#10233a}</style>',
  );
  await page.evaluate(code);
  const report = await page.evaluate(async (settings) => {
    const { RadarEngine, EffectFrames, unproject, maps } = window.radarCheck;
    const background = document.createElement("canvas");
    background.width = background.height = 1024;
    const bg = background.getContext("2d");
    bg.fillStyle = "#225566";
    bg.fillRect(0, 0, 1024, 1024);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1024;
    const engine = new RadarEngine(canvas);
    engine.mapName = "de_mirage";
    engine.mapImage = await createImageBitmap(background);
    engine.settings = structuredClone(settings);
    engine.settings.radar.opacity = 1;
    engine.settings.broadcast.motion = "reduced";
    engine.settings.broadcast.tColor = "#f2d98a";
    engine.settings.broadcast.ctColor = "#9bdcf1";
    const position = unproject([0.5, 0.5], maps.de_mirage);
    const frame = (grenades) => ({
      map: "de_mirage",
      round: 1,
      phase: "live",
      roundState: "live",
      players: [
        { id: "t", team: "T", hp: 0 },
        { id: "ct", team: "CT", hp: 0 },
      ],
      observed: "",
      bomb: null,
      grenades,
    });
    const smoke = {
      id: "expiry",
      owner: "t",
      type: "smoke",
      position,
      effecttime: 17,
      lifetime: 19,
      flames: [],
    };
    engine.update(frame([smoke]));
    const end = engine.utilityClock.entries.get(smoke.id).endsAt;
    engine.recentEffects.get(smoke.id).seen = end - 10000;
    const pixel = (x, y) => [
      ...engine.ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data,
    ];
    const goldCount = () => {
      const data = engine.ctx.getImageData(0, 0, 1024, 1024).data;
      let count = 0;
      for (let i = 0; i < data.length; i += 4)
        if (data[i] > 180 && data[i + 1] > 130 && data[i + 2] < 175) count++;
      return count;
    };
    const timerX = 512 + (3 / 64) * 59,
      timerY = 512 + (19 / 64) * 59;
    engine.draw(end - 3000);
    const full = {
      left: pixel(timerX - 5, timerY),
      right: pixel(timerX + 5, timerY),
      gold: goldCount(),
    };
    const examples = [{ title: "3s ORIGINAL ICON", image: canvas.toDataURL() }];
    engine.draw(end - 1500);
    const half = {
      left: pixel(timerX - 5, timerY),
      right: pixel(timerX + 5, timerY),
      gold: goldCount(),
    };
    examples.push({ title: "1.5s HALF", image: canvas.toDataURL() });
    engine.draw(end - 150);
    const last = { gold: goldCount() };
    examples.push({ title: "0.15s SHRINK", image: canvas.toDataURL() });
    engine.draw(end);
    const expired = { gold: goldCount(), centre: pixel(512, 512) };
    examples.push({ title: "0s REMOVED", image: canvas.toDataURL() });

    engine.update(
      frame([
        { ...smoke, id: "rear", owner: "ct", effecttime: 10 },
        { ...smoke, id: "front", effecttime: 18.5 },
      ]),
    );
    const frontEnd = engine.utilityClock.entries.get("front").endsAt;
    for (const entry of engine.recentEffects.values())
      entry.seen = frontEnd - 10000;
    engine.draw(frontEnd - 1500);
    const overlap = {
      holeRight: pixel(timerX + 5, timerY),
      filledLeft: pixel(timerX - 5, timerY),
      gold: goldCount(),
    };
    examples.push({ title: "OVERLAP HOLE", image: canvas.toDataURL() });
    // Remove an unexpired cloud, then inspect the shrink at its actual exit
    // timestamps. No extra frame packets are needed to finish the animation.
    engine.recentEffects.clear();
    engine.utilityClock.reset();
    engine.update(frame([{ ...smoke, id: "early", effecttime: 5 }]));
    engine.recentEffects.get("early").seen = performance.now() - 10000;
    const beforeEarly = performance.now();
    engine.draw(beforeEarly);
    const earlyFull = goldCount();
    engine.update(frame([]));
    const departure = engine.recentEffects.get("early").goneAt;
    engine.draw(departure + 150);
    const earlyHalf = goldCount();
    engine.draw(departure + 300);
    const removed = {
      effects: engine.recentEffects.size,
      timers: engine.utilityClock.entries.size,
      gold: goldCount(),
      earlyFull,
      earlyHalf,
    };
    engine.update(
      frame([{ ...smoke, type: "frag", effecttime: 0, lifetime: 1.2 }]),
    );
    engine.update(frame([]));
    const heShockwaves = engine.shockwaves.length;

    engine.update(
      frame([
        {
          ...smoke,
          id: "residue",
          type: "frag",
          effecttime: 0,
          lifetime: 1.3,
          velocity: [150, 0, 0],
        },
      ]),
    );
    const beforeHe = engine.shockwaves.length;
    engine.update(
      frame([
        {
          ...smoke,
          id: "residue",
          type: "frag",
          effecttime: 0,
          lifetime: 1.5,
          velocity: [0, 0, 0],
        },
      ]),
    );
    const afterHe = engine.shockwaves.length;
    engine.update(
      frame([
        {
          ...smoke,
          id: "residue",
          type: "frag",
          effecttime: 0,
          lifetime: 5.9,
          velocity: [0, 0, 0],
        },
      ]),
    );
    const residue = {
      before: beforeHe,
      after: afterHe,
      final: engine.shockwaves.length,
      hidden: !engine.recentEffects.has("residue"),
    };
    engine.update(frame([]));
    residue.removed = engine.shockwaves.length;

    const fireCells = [
      unproject([0.66, 0.46], maps.de_mirage),
      unproject([0.7, 0.5], maps.de_mirage),
      unproject([0.67, 0.54], maps.de_mirage),
    ];
    engine.shockwaves = [];
    engine.update(
      frame([
        {
          ...smoke,
          id: "cell-fire",
          type: "inferno",
          effecttime: 0,
          lifetime: 1,
          flames: fireCells,
        },
      ]),
    );
    engine.recentEffects.get("cell-fire").seen = performance.now() - 10000;
    const sourceDraw = engine.ctx.drawImage.bind(engine.ctx);
    let fireDrawCount = 0;
    engine.ctx.drawImage = (image, ...args) => {
      if (image.width === 128) fireDrawCount++;
      sourceDraw(image, ...args);
    };
    engine.draw(performance.now());
    engine.ctx.drawImage = sourceDraw;
    const cellOnly = { fireDrawCount, centralPixel: pixel(512, 530) };
    examples.push({
      title: "CELLS ONLY",
      image: canvas.toDataURL(),
      cropX: 570,
    });

    engine.recentEffects.clear();
    engine.utilityClock.reset();
    engine.shockwaves = [];
    engine.update(
      frame([
        {
          ...smoke,
          id: "blue-flight",
          owner: "ct",
          type: "flashbang",
          effecttime: 0,
          lifetime: 0.5,
        },
      ]),
    );
    engine.draw(performance.now());
    const flightColors = {
      known: engine.recentEffects.get("blue-flight").side,
      bluePixels: [...engine.ctx.getImageData(480, 480, 64, 64).data].filter(
        (value, index, data) =>
          index % 4 === 0 &&
          value > 130 &&
          data[index + 1] > 180 &&
          data[index + 2] > 200,
      ).length,
    };
    engine.update({
      ...frame([
        {
          ...smoke,
          id: "blue-flight",
          owner: "ct",
          type: "flashbang",
          effecttime: 0,
          lifetime: 0.6,
        },
      ]),
      players: [],
    });
    flightColors.missingOwner = engine.recentEffects.get("blue-flight").side;
    const beforeSide = canvas.toDataURL();
    engine.draw(performance.now());
    flightColors.changedOnMissingOwner = beforeSide !== canvas.toDataURL();
    engine.update({ ...frame([]), round: 2, players: [] });
    flightColors.cacheAfterRound = engine.ownerSides.size;

    const fx = new EffectFrames();
    const outlined = fx.get("smoke", 0, "#f2d98a");
    const probe = document.createElement("canvas");
    probe.width = probe.height = 128;
    const p = probe.getContext("2d");
    p.drawImage(outlined, 0, 0);
    const data = p.getImageData(0, 0, 128, 128).data;
    let borderPixels = 0;
    for (let i = 0; i < data.length; i += 4)
      if (
        data[i + 3] > 180 &&
        data[i] >= 100 &&
        data[i] < 180 &&
        data[i + 1] < 160
      )
        borderPixels++;
    const offscreenType = outlined.constructor.name;
    const originalOffscreen = window.OffscreenCanvas;
    window.OffscreenCanvas = undefined;
    const fallback = new EffectFrames().get("smoke", 0, "#f2d98a");
    window.OffscreenCanvas = originalOffscreen;
    const fallbackType = fallback.constructor.name;
    p.clearRect(0, 0, 128, 128);
    p.drawImage(fallback, 0, 0);
    const fallbackData = p.getImageData(0, 0, 128, 128).data;
    const fallbackIdentical = data.every((v, i) => v === fallbackData[i]);

    const target = document.querySelector("canvas").getContext("2d");
    target.fillStyle = "#10233a";
    target.fillRect(0, 0, 1040, 610);
    target.font = "15px Arial";
    for (let i = 0; i < examples.length; i++) {
      const img = new Image();
      img.src = examples[i].image;
      await img.decode();
      const row = Math.floor(i / 5);
      target.drawImage(
        img,
        examples[i].cropX ?? 390,
        390,
        244,
        244,
        (i % 5) * 208,
        35 + row * 238,
        208,
        208,
      );
      target.fillStyle = "#fff";
      target.fillText(examples[i].title, (i % 5) * 208 + 12, 22 + row * 238);
    }
    target.fillStyle = "#fff";
    target.fillText(
      "ACTUAL 48px — fine outline / overlapping utility",
      14,
      508,
    );
    for (let i = 0; i < 6; i++) {
      target.drawImage(
        fx.get(i < 3 ? "smoke" : "fire", i * 4, "#f2d98a"),
        24 + i * 134,
        528,
        48,
        48,
      );
      target.drawImage(
        fx.get(i < 3 ? "smoke" : "fire", i * 4 + 6, "#f2d98a"),
        48 + i * 134,
        536,
        48,
        48,
      );
    }
    engine.destroy();
    return {
      full,
      half,
      last,
      expired,
      overlap,
      removed,
      heShockwaves,
      residue,
      cellOnly,
      flightColors,
      borderPixels,
      offscreenType,
      fallbackType,
      fallbackIdentical,
    };
  }, defaults);
  assert.ok(
    report.full.left[0] > 180 && report.full.right[0] > 180,
    "The full countdown must keep the original glyph colour on both halves",
  );
  assert.ok(
    report.half.left[0] > 180,
    "Counterclockwise half must still be full",
  );
  assert.deepEqual(
    report.full.left,
    [242, 217, 138, 255],
    "No extra white stopwatch plate may cover the icon",
  );
  assert.deepEqual(
    report.half.right,
    [34, 85, 102, 255],
    "Clockwise half must reveal intact map pixels",
  );
  assert.ok(
    report.last.gold > 0 && report.last.gold < report.full.gold * 0.6,
    "The final 300ms must retract the utility glyph",
  );
  assert.equal(
    report.expired.gold,
    0,
    "No glyph or fading tail may remain at zero",
  );
  assert.equal(
    report.overlap.holeRight[3],
    255,
    "Hole must not erase previously composited content",
  );
  assert.ok(
    report.overlap.holeRight[2] > 200,
    "A rear grenade must remain visible through the front hole",
  );
  assert.notDeepEqual(
    report.overlap.holeRight,
    report.overlap.filledLeft,
    "Filled stopwatch must stay distinct from utility behind its empty half",
  );
  assert.ok(
    report.removed.earlyHalf > 0 &&
      report.removed.earlyHalf < report.removed.earlyFull * 0.6,
  );
  assert.equal(report.removed.effects, 0);
  assert.equal(report.removed.timers, 0);
  assert.equal(report.removed.gold, 0);
  assert.equal(report.heShockwaves, 1);
  assert.equal(report.residue.after, report.residue.before + 1);
  assert.equal(report.residue.final, report.residue.after);
  assert.equal(report.residue.removed, report.residue.after);
  assert.equal(report.residue.hidden, true);
  assert.equal(
    report.cellOnly.fireDrawCount,
    3,
    "Only three supplied fire cells should be drawn, without an extra central icon",
  );
  assert.deepEqual(report.cellOnly.centralPixel, [34, 85, 102, 255]);
  assert.equal(report.flightColors.known, "CT");
  assert.ok(report.flightColors.bluePixels > 20);
  assert.equal(report.flightColors.missingOwner, "CT");
  assert.equal(report.flightColors.changedOnMissingOwner, false);
  assert.equal(report.flightColors.cacheAfterRound, 0);
  assert.ok(
    report.borderPixels > 100,
    "Smoke should have a subtle contrasting silhouette outline",
  );
  assert.equal(report.offscreenType, "OffscreenCanvas");
  assert.equal(report.fallbackType, "HTMLCanvasElement");
  assert.ok(
    report.fallbackIdentical,
    "Fallback and Worker surfaces must draw the same outlined glyph",
  );
  await page.screenshot({ path: "test-results/radar-detail-v216.png" });
  fs.writeFileSync(
    "test-results/radar-detail-v216.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
