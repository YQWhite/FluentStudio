import fs from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
import { chromium } from "playwright";
import { defaults } from "../shared/model.mjs";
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
const maps=${fs.readFileSync("shared/maps.json", "utf8")};const shapes=${fs.readFileSync("shared/radar-glyphs.json", "utf8")};
${["shared/radar-math.mjs", "shared/radar-motion.mjs", "shared/radar-utility.mjs", "shared/bomb-carrier.mjs", "src/radar/effects.ts", "src/radar/symbols.ts", "src/radar/markers.ts", "src/radar/engine.ts"].map(compile).join("\n")}
window.flashCheck={RadarEngine,unproject,maps};
})()`;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1050, height: 640 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent(
    "<style>body{margin:0;background:#10233a;color:white;font:16px Arial}canvas{width:500px;height:500px}h2{padding:0 20px}</style><h2>FLASH DETONATION / SAME EXPANDING RIPPLE AS HE</h2>",
  );
  await page.evaluate(code);
  const report = await page.evaluate(async (settings) => {
    const { RadarEngine, unproject, maps } = window.flashCheck;
    const position = unproject([0.5, 0.5], maps.de_mirage);
    const make = async () => {
      const bg = document.createElement("canvas");
      bg.width = bg.height = 1024;
      bg.getContext("2d").fillStyle = "#10233a";
      bg.getContext("2d").fillRect(0, 0, 1024, 1024);
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1024;
      const engine = new RadarEngine(canvas);
      engine.settings = structuredClone(settings);
      engine.settings.radar.opacity = 1;
      engine.settings.broadcast.motion = "full";
      engine.mapName = "de_mirage";
      engine.mapImage = await createImageBitmap(bg);
      return { engine, canvas };
    };
    const frame = (type, age, options = {}) => ({
      map: "de_mirage",
      round: 1,
      phase: "live",
      roundState: "live",
      observed: "",
      bomb: null,
      players: [{ id: "ct", team: "CT", hp: 0, position: null, slot: 0 }],
      grenades: [
        {
          id: "flash",
          owner: "ct",
          type,
          position,
          lifetime: age,
          effecttime: 0,
          flames: [],
          velocity: [150, 0, 0],
          ...options,
        },
      ],
    });
    const flash = await make();
    flash.engine.update(frame("flashbang", 1.3));
    flash.engine.draw(performance.now() + 100);
    const projectile = flash.engine.recentEffects.has("flash");
    flash.engine.update(frame("flashbang", 1.5, { detonated: true }));
    const born = flash.engine.shockwaves[0].born;
    const sample = (engine, at) => {
      engine.draw(at);
      const data = engine.ctx.getImageData(0, 0, 1024, 1024).data;
      let pixels = 0,
        radius = 0,
        brightness = 0;
      for (let y = 430; y < 595; y++)
        for (let x = 430; x < 595; x++) {
          const i = (y * 1024 + x) * 4;
          if (data[i] > 18 && data[i + 1] > 37 && data[i + 2] > 60) {
            pixels++;
            radius = Math.max(radius, Math.hypot(x - 512, y - 512));
            brightness = Math.max(brightness, data[i + 2] - 58);
          }
        }
      return { pixels, radius, brightness, image: engine.canvas.toDataURL() };
    };
    const early = sample(flash.engine, born + 70);
    const earlyImage = new Image();
    earlyImage.src = early.image;
    earlyImage.style.cssText = "width:500px;height:500px";
    document.body.append(earlyImage);
    const middle = sample(flash.engine, born + 220);
    document.body.append(flash.canvas);
    const faded = sample(flash.engine, born + 440);
    const gone = sample(flash.engine, born + 450);
    const hiddenAtExplosion = !flash.engine.recentEffects.has("flash");
    for (const age of [2, 3, 6])
      flash.engine.update(frame("flashbang", age, { owner: "271" }));
    const wavesAfterResidue = flash.engine.shockwaves.length;
    const remainsHidden = !flash.engine.recentEffects.has("flash");
    const he = await make();
    he.engine.update(frame("frag", 1.3));
    he.engine.update(frame("frag", 1.5, { detonated: true }));
    const heSample = sample(he.engine, he.engine.shockwaves[0].born + 70);
    flash.engine.update(frame("flashbang", 0.1));
    const freshThrowVisible = flash.engine.recentEffects.has("flash");
    const clean = ({ image, ...result }) => result;
    return {
      projectile,
      hiddenAtExplosion,
      early: clean(early),
      middle: clean(middle),
      faded: clean(faded),
      gone: clean(gone),
      wavesAfterResidue,
      remainsHidden,
      freshThrowVisible,
      identicalToHE: early.image === heSample.image,
    };
  }, structuredClone(defaults));
  assert.equal(report.projectile, true);
  assert.equal(report.hiddenAtExplosion, true);
  assert.equal(report.remainsHidden, true);
  assert.equal(report.wavesAfterResidue, 1);
  assert.equal(report.freshThrowVisible, true);
  assert.ok(report.early.pixels > 100);
  assert.ok(report.middle.radius > report.early.radius + 12);
  assert.ok(report.middle.brightness < report.early.brightness);
  assert.ok(report.faded.brightness < report.middle.brightness);
  assert.equal(report.gone.pixels, 0);
  assert.equal(report.identicalToHE, true);
  assert.deepEqual(errors, []);
  fs.writeFileSync(
    "test-results/flashbang-radar-v219-report.json",
    JSON.stringify({ ...report, errors }, null, 2),
  );
  await page.screenshot({ path: "test-results/flashbang-radar-v219.png" });
  console.log(JSON.stringify({ ...report, errors }, null, 2));
} finally {
  await browser.close();
}
