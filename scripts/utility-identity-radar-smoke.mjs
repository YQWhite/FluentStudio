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
const maps = ${fs.readFileSync("shared/maps.json", "utf8")};
const shapes = ${fs.readFileSync("shared/radar-glyphs.json", "utf8")};
${["shared/radar-math.mjs", "shared/radar-motion.mjs", "shared/radar-utility.mjs", "shared/bomb-carrier.mjs", "src/radar/effects.ts", "src/radar/symbols.ts", "src/radar/markers.ts", "src/radar/engine.ts"].map(compile).join("\n")}
window.identityCheck = { RadarEngine, unproject, maps, drawSymbol };
})()`;
const browser = await chromium.launch({ headless: true });
fs.mkdirSync("test-results", { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1050, height: 830 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setContent(
    "<style>body{margin:0;background:#10233a;color:white;font:16px Arial}canvas{width:512px;height:512px}h2{margin:20px}</style><h2>KNOWN SMOKE / OWNER OMITTED: SAME CAMP COLOUR</h2>",
  );
  await page.evaluate(code);
  const report = await page.evaluate(async (settings) => {
    const { RadarEngine, unproject, maps, drawSymbol } = window.identityCheck;
    const source = document.createElement("canvas");
    source.width = source.height = 1024;
    const bg = source.getContext("2d");
    bg.fillStyle = "#10233a";
    bg.fillRect(0, 0, 1024, 1024);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1024;
    const engine = new RadarEngine(canvas);
    engine.mapName = "de_mirage";
    engine.mapImage = await createImageBitmap(source);
    engine.settings = settings;
    engine.settings.broadcast.motion = "reduced";
    engine.settings.radar.opacity = 1;
    const position = unproject([0.5, 0.5], maps.de_mirage);
    const grenade = {
      id: "smoke",
      owner: "ct",
      type: "smoke",
      position,
      lifetime: 8,
      effecttime: 5,
      flames: [],
    };
    const frame = (grenades, options = {}) => ({
      map: "de_mirage",
      round: 1,
      phase: "live",
      roundState: "live",
      bomb: null,
      observed: "",
      grenades,
      players: [
        { id: "ct", team: "CT", hp: 0 },
        { id: "t", team: "T", hp: 0 },
      ],
      ...options,
    });
    const pixel = (x, y) => [
      ...engine.ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data,
    ];
    engine.update(frame([grenade]));
    engine.draw(performance.now() + 500);
    const known = {
      image: canvas.toDataURL(),
      side: engine.recentEffects.get("smoke").side,
      seen: engine.recentEffects.get("smoke").seen,
      pixel: pixel(512, 532),
    };
    const picture = document.createElement("img");
    picture.src = known.image;
    picture.style.cssText = "width:512px;height:512px";
    document.body.append(picture);
    engine.update(
      frame([{ ...grenade, owner: "", lifetime: 8.2, effecttime: 5.2 }], {
        players: [],
      }),
    );
    engine.draw(performance.now() + 500);
    const missing = {
      samePixels: canvas.toDataURL() === known.image,
      side: engine.recentEffects.get("smoke").side,
      seen: engine.recentEffects.get("smoke").seen,
      pixel: pixel(512, 532),
    };
    const missingPicture = document.createElement("img");
    missingPicture.src = canvas.toDataURL();
    missingPicture.style.cssText = "width:512px;height:512px";
    document.body.append(missingPicture);
    engine.update(
      frame([{ ...grenade, owner: "", lifetime: 8.4, effecttime: 5.4 }], {
        players: [{ id: "ct", team: "T", hp: 0 }],
      }),
    );
    engine.draw(performance.now() + 500);
    const changedTeam = {
      samePixels: canvas.toDataURL() === known.image,
      side: engine.recentEffects.get("smoke").side,
    };
    const boundary = [];
    for (const [round, phase, age] of [
      [1, "over", 9],
      [2, "over", 10],
      [2, "freezetime", 11],
      [2, "live", 12],
      [2, "live", 12.2],
    ]) {
      engine.update(
        frame([{ ...grenade, owner: "", lifetime: age, effecttime: age - 3 }], {
          round,
          phase,
          roundState: phase === "over" ? "over" : "live",
          players: [],
        }),
      );
      engine.draw(performance.now() + 500);
      boundary.push({
        round,
        phase,
        effects: engine.recentEffects.size,
        blank: canvas.toDataURL() === source.toDataURL(),
      });
    }
    engine.update(
      frame([{ ...grenade, owner: "t", lifetime: 0.4, effecttime: 0.4 }], {
        round: 2,
      }),
    );
    engine.draw(performance.now() + 500);
    const reused = {
      side: engine.recentEffects.get("smoke").side,
      pixel: pixel(512, 532),
    };
    const comparison = document.createElement("canvas");
    comparison.width = 750;
    comparison.height = 190;
    comparison.style.cssText = "display:block;width:750px;height:190px";
    const compare = comparison.getContext("2d");
    compare.fillStyle = "#10233a";
    compare.fillRect(0, 0, 750, 190);
    compare.font = "14px Arial";
    const example = (column, label) => {
      compare.fillStyle = "#fff";
      compare.fillText(label, column * 240 + 20, 22);
      compare.drawImage(canvas, 470, 470, 84, 84, column * 240 + 20, 35, 140, 140);
    };
    const flights = [];
    for (const [type, owner, symbol] of [
      ["firebomb", "ct", "incgrenade"],
      ["incendiary", "ct", "incgrenade"],
      ["incgrenade", "", "incgrenade"],
      ["weapon_incendiarygrenade", "", "incgrenade"],
      ["molotov", "t", "molotov"],
    ]) {
      engine.recentEffects.clear();
      engine.utilityClock.reset();
      engine.update(
        frame(
          [
            {
              ...grenade,
              id: "flight",
              type,
              owner,
              effecttime: 0,
              lifetime: 0.3,
            },
          ],
          { round: 2 },
        ),
      );
      engine.draw(performance.now());
      if (type === "firebomb") example(0, "CT INCENDIARY CANISTER");
      if (type === "molotov") example(1, "T MOLOTOV BOTTLE");
      const color =
        owner === "ct"
          ? settings.broadcast.ctColor
          : owner === "t"
            ? settings.broadcast.tColor
            : "#dfe6e8";
      const expected = document.createElement("canvas");
      expected.width = expected.height = 1024;
      const ec = expected.getContext("2d");
      ec.drawImage(source, 0, 0);
      drawSymbol(ec, symbol, 512, 512, 30, color);
      flights.push({
        type,
        owner,
        symbol,
        exactGlyph: canvas.toDataURL() === expected.toDataURL(),
      });
    }
    engine.recentEffects.clear();
    engine.utilityClock.reset();
    const drop = frame([], {
      round: 2,
      bomb: { state: "dropped", position, countdown: 0 },
    });
    engine.update(drop);
    engine.draw(performance.now());
    example(2, "DROPPED C4 / RED");
    document.body.append(comparison);
    const data = engine.ctx.getImageData(470, 470, 84, 84).data;
    let red = 0,
      gold = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 220 && data[i + 1] < 110 && data[i + 2] < 110) red++;
      if (data[i] > 200 && data[i + 1] > 160 && data[i + 2] < 180) gold++;
    }
    engine.update(
      frame([{ ...grenade, id: "fresh", lifetime: 0.2, effecttime: 0.2 }], {
        round: 2,
      }),
    );
    const fresh = engine.recentEffects.get("fresh").side;
    return {
      known: { side: known.side, seen: known.seen, pixel: known.pixel },
      missing,
      changedTeam,
      boundary,
      reused,
      flights,
      dropped: { red, gold },
      fresh,
    };
  }, structuredClone(defaults));
  assert.equal(report.known.side, "CT");
  assert.equal(report.missing.side, "CT");
  assert.equal(report.missing.samePixels, true);
  assert.equal(
    report.missing.seen,
    report.known.seen,
    "Owner omission must not replay entrance",
  );
  assert.equal(report.changedTeam.samePixels, true);
  assert.equal(report.changedTeam.side, "CT");
  for (const state of report.boundary) {
    assert.equal(state.effects, 0);
    assert.equal(
      state.blank,
      true,
      "Residual grenades must not replay white icons at a round boundary",
    );
  }
  assert.equal(report.reused.side, "T");
  assert.ok(report.reused.pixel[0] > 200 && report.reused.pixel[1] > 160);
  assert.ok(report.flights.every((flight) => flight.exactGlyph));
  assert.ok(report.dropped.red > 100);
  assert.equal(report.dropped.gold, 0);
  assert.equal(report.fresh, "CT");
  assert.deepEqual(errors, []);
  await page.screenshot({
    path: "test-results/utility-identity-radar-v217.png",
  });
  fs.writeFileSync(
    "test-results/utility-identity-radar-v217.json",
    JSON.stringify({ ...report, errors }, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
