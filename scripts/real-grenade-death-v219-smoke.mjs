import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import ts from "typescript";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";
import { defaults } from "../shared/model.mjs";
const captured = JSON.parse(
  fs.readFileSync("tests/fixtures/grenade-owner-death-v219.json", "utf8"),
);
const dataDir = fs.mkdtempSync(path.resolve(".local/real-death-v219-"));
const service = await startServer({ port: 32214, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const token = fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const pixelsPage = await browser.newPage();
const errors = [];
for (const current of [page, pixelsPage])
  current.on("pageerror", (error) => errors.push(error.message));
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
const code = `(()=>{const maps=${fs.readFileSync("shared/maps.json", "utf8")};const shapes=${fs.readFileSync("shared/radar-glyphs.json", "utf8")};
${["shared/radar-math.mjs", "shared/radar-motion.mjs", "shared/radar-utility.mjs", "shared/bomb-carrier.mjs", "src/radar/effects.ts", "src/radar/symbols.ts", "src/radar/markers.ts", "src/radar/engine.ts"].map(compile).join("\n")}
window.sampleColours=(data)=>{let ct=0,t=0,white=0;for(let i=0;i<data.length;i+=4){const r=data[i],g=data[i+1],b=data[i+2];if(r>80&&g>r+12&&b>r+20)ct++;if(r>180&&g>130&&b<190&&r>g+10)t++;if(r>180&&Math.abs(r-g)<12&&Math.abs(g-b)<12)white++;}return{ct,t,white};};
window.paintDeathFrame=async(frame,settings)=>{const source=document.createElement('canvas');source.width=source.height=1024;source.getContext('2d').fillStyle='#10233a';source.getContext('2d').fillRect(0,0,1024,1024);const canvas=document.createElement('canvas');canvas.width=canvas.height=1024;const engine=new RadarEngine(canvas);engine.mapName=frame.map;engine.settings=settings;engine.settings.broadcast.motion='off';engine.settings.radar.opacity=1;engine.mapImage=await createImageBitmap(source);engine.update(frame);engine.draw(performance.now()+600);return window.sampleColours(engine.ctx.getImageData(0,0,1024,1024).data);};})();`;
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
const origins = new Map(),
  cases = [],
  tested = new Set();
let assertions = 0;
try {
  await pixelsPage.setContent("<body></body>");
  await pixelsPage.evaluate(code);
  await api("/api/settings", { broadcast: { motion: "off" } }, "PATCH");
  for (const original of captured) {
    const raw = {
      provider: { appid: 730, steamid: "76561198000000997" },
      auth: { token },
      map: { name: original.map, round: original.round - 1, phase: "live" },
      round: { phase: original.roundState },
      phase_countdowns: { phase: original.phase, phase_ends_in: 90 },
      allplayers: Object.fromEntries(
        original.players.map((p) => [
          p.id,
          { team: p.team, state: { health: p.hp } },
        ]),
      ),
      grenades: Object.fromEntries(
        original.grenades.map((g) => [
          g.id,
          {
            ...g,
            ...(g.effecttimeKnown === false ? { effecttime: undefined } : {}),
          },
        ]),
      ),
    };
    await api("/gsi", raw);
    const frame = (await api("/api/state")).match;
    for (const grenade of original.grenades) {
      if (!origins.has(grenade.id)) {
        const owner = original.players.find((p) => p.id === grenade.owner);
        assert.ok(owner);
        origins.set(grenade.id, { owner: owner.id, side: owner.team });
      }
      const expected = origins.get(grenade.id),
        tracked = frame.grenades.find((g) => g.id === grenade.id);
      assert.ok(tracked);
      assert.equal(tracked.owner, expected.owner);
      assert.equal(tracked.ownerSide, expected.side);
      assertions++;
    }
    const deaths = original.grenades.filter(
      (g) => !/^7656119\d{10}$/.test(g.owner) && !tested.has(g.id),
    );
    if (!deaths.length) continue;
    for (const grenade of deaths) {
      tested.add(grenade.id);
      const expected = origins.get(grenade.id);
      const source = await pixelsPage.evaluate(
        ({ frame, settings }) => window.paintDeathFrame(frame, settings),
        { frame, settings: structuredClone(defaults) },
      );
      assert.equal(
        source.white,
        0,
        `${grenade.id}: fresh Canvas must contain no neutral utility`,
      );
      assert.ok(source[expected.side === "CT" ? "ct" : "t"] > 100);
      await page.goto(`${base}/overlay?layer=radar`);
      await page.locator(".radar-canvas canvas").waitFor();
      await page.waitForFunction(
        () =>
          window.__radarStats?.mode === "worker" && window.__radarStats.fps > 0,
      );
      await page.waitForTimeout(100);
      const png = await page.screenshot({
        omitBackground: true,
        clip: { x: 16, y: 62, width: 452, height: 452 },
      });
      fs.writeFileSync(
        `test-results/real-grenade-death-v219-${grenade.id}.png`,
        png,
      );
      const worker = await pixelsPage.evaluate(
        async (uri) => {
          const image = new Image();
          image.src = uri;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(image, 0, 0);
          return window.sampleColours(
            ctx.getImageData(0, 0, image.width, image.height).data,
          );
        },
        `data:image/png;base64,${png.toString("base64")}`,
      );
      assert.ok(
        worker[expected.side === "CT" ? "ct" : "t"] > 50,
        `${grenade.id}: actual Worker lost ${expected.side}`,
      );
      // Remove only utility rendering in this isolated server, so white map
      // walls do not count as neutral smoke. Compare real Worker screenshots.
      await api("/api/settings", { radar: { effects: false } }, "PATCH");
      await page.waitForTimeout(120);
      const background = await page.screenshot({
        omitBackground: true,
        clip: { x: 16, y: 62, width: 452, height: 452 },
      });
      const workerUtility = await pixelsPage.evaluate(
        async ({ before, after }) => {
          const decode = async (uri) => {
            const image = new Image();
            image.src = uri;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(image, 0, 0);
            return ctx.getImageData(0, 0, image.width, image.height).data;
          };
          const [data, base] = await Promise.all([
            decode(before),
            decode(after),
          ]);
          const only = new Uint8ClampedArray(data.length);
          let changed = 0;
          for (let i = 0; i < data.length; i += 4)
            if (
              Math.max(
                Math.abs(data[i] - base[i]),
                Math.abs(data[i + 1] - base[i + 1]),
                Math.abs(data[i + 2] - base[i + 2]),
              ) > 20
            ) {
              only.set(data.slice(i, i + 4), i);
              changed++;
            }
          return { ...window.sampleColours(only), changed };
        },
        {
          before: `data:image/png;base64,${png.toString("base64")}`,
          after: `data:image/png;base64,${background.toString("base64")}`,
        },
      );
      assert.ok(workerUtility.changed > 100);
      assert.ok(
        workerUtility.white / workerUtility.changed < 0.01,
        `${grenade.id}: actual Worker utility turned neutral (excluding map walls and antialiased edges)`,
      );
      await api("/api/settings", { radar: { effects: true } }, "PATCH");
      cases.push({
        id: grenade.id,
        actualDeathOwnerHandle: grenade.owner,
        retainedOwner: expected.owner,
        retainedSide: expected.side,
        source,
        worker,
        workerUtility,
      });
    }
  }
  assert.deepEqual([...tested].sort(), ["198", "241", "479"]);
  assert.deepEqual(errors, []);
  const report = {
    capturedFrames: captured.length,
    ownershipAssertions: assertions,
    cases,
    errors,
  };
  fs.writeFileSync(
    "test-results/real-grenade-death-v219-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
