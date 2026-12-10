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
const dataDir = fs.mkdtempSync(path.resolve(".local/gsi-carrier-v219-"));
const service = await startServer({ port: 32214, dataDir });
const browser = await chromium.launch({ headless: true });
const base = `http://127.0.0.1:${service.port}`;
const token = fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim();
const ids = ["76561198000000101", "76561198000000102"];
const maps = JSON.parse(fs.readFileSync("shared/maps.json", "utf8"));
const positions = [0.3, 0.7].map((x) => unproject([x, 0.5], maps.de_mirage));
const ground = unproject([0.5, 0.7], maps.de_mirage);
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
const maps = ${JSON.stringify(maps)}; const shapes = ${fs.readFileSync("shared/radar-glyphs.json", "utf8")};
${["shared/radar-math.mjs", "shared/radar-motion.mjs", "shared/radar-utility.mjs", "shared/bomb-carrier.mjs", "src/radar/effects.ts", "src/radar/symbols.ts", "src/radar/markers.ts", "src/radar/engine.ts"].map(compile).join("\n")}
window.makeCarrierCanvas = async (settings) => {
 const source=document.createElement('canvas'); source.width=source.height=1024;
 source.getContext('2d').fillStyle='#10233a'; source.getContext('2d').fillRect(0,0,1024,1024);
 const canvas=document.createElement('canvas'); canvas.width=canvas.height=1024;
 const engine=new RadarEngine(canvas); engine.settings=settings; engine.settings.broadcast.motion='off';
 engine.mapName='de_mirage'; engine.mapImage=await createImageBitmap(source);
 return {engine,canvas};
};
window.readCarrier = async (frame, settings) => {
 const {engine,canvas}=await window.makeCarrierCanvas(settings); engine.update(frame); engine.draw(performance.now()+600);
 const pixels=engine.ctx.getImageData(0,0,1024,1024).data;
 const reds=[0,0];
 for(let y=470;y<555;y++)for(let x=265;x<760;x++){
  const i=(y*1024+x)*4;
  if(pixels[i]>225&&pixels[i+1]<115&&pixels[i+2]<115){ if(x<400)reds[0]++;if(x>600)reds[1]++; }
 }
 return { carrier: bombCarrierId(frame), reds };
};
})()`;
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
const packet = {
  provider: { appid: 730, steamid: "76561198000000999" },
  auth: { token },
  map: { name: "de_mirage", round: 0, phase: "live" },
  round: { phase: "warmup" },
  phase_countdowns: { phase: "warmup", phase_ends_in: 15 },
  allplayers: Object.fromEntries(
    ids.map((id, index) => [
      id,
      {
        name: "SAME",
        team: "T",
        observer_slot: index,
        state: { health: 100 },
        position: positions[index],
        forward: "1,0,0",
        weapons: {},
      },
    ]),
  ),
  bomb: { state: "exploded", player: "0", position: ground, countdown: 0 },
};
const equip = (owner) => {
  for (const id of ids)
    packet.allplayers[id].weapons =
      id === owner
        ? { weapon_1: { name: "weapon_c4", type: "C4", state: "holstered" } }
        : {};
};
const phase = (value) => {
  packet.phase_countdowns.phase = value;
  packet.round.phase = value;
};
const send = async () => {
  await api("/gsi", packet);
  return (await api("/api/state")).match;
};
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const canvasPage = await browser.newPage();
const errors = [];
for (const current of [page, canvasPage])
  current.on("pageerror", (error) => errors.push(error.message));
const report = {};
const check = async (frame, expected, name) => {
  assert.equal(frame.bombCarrier, expected, name);
  const result = await canvasPage.evaluate(
    ({ frame, settings }) => window.readCarrier(frame, settings),
    { frame, settings: structuredClone(defaults) },
  );
  assert.equal(result.carrier, expected, name);
  result.reds.forEach((pixels, index) =>
    assert.ok(
      expected === ids[index] ? pixels > 100 : pixels === 0,
      `${name}: marker ${index} red=${pixels}`,
    ),
  );
  return result;
};
const worker = async (name, expectedLeft) => {
  await page.locator(".radar-canvas canvas").waitFor();
  await page.waitForFunction(
    () => window.__radarStats?.mode === "worker" && window.__radarStats.fps > 0,
  );
  await page.waitForTimeout(300);
  const png = await page.screenshot({
    omitBackground: true,
    clip: { x: 16, y: 62, width: 452, height: 452 },
  });
  fs.writeFileSync(`test-results/gsi-carrier-v219-${name}.png`, png);
  const pixels = await canvasPage.evaluate(
    async (uri) => {
      const image = new Image();
      image.src = uri;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const rgba = ctx.getImageData(0, 0, image.width, image.height).data;
      let leftRed = 0;
      for (let y = 0; y < image.height; y++)
        for (let x = 0; x < image.width * 0.45; x++) {
          const i = (y * image.width + x) * 4;
          if (rgba[i] > 225 && rgba[i + 1] < 115 && rgba[i + 2] < 115)
            leftRed++;
        }
      return leftRed;
    },
    `data:image/png;base64,${png.toString("base64")}`,
  );
  assert.ok(
    expectedLeft ? pixels > 30 : pixels === 0,
    `${name}: left red pixels ${pixels}`,
  );
  return { mode: "worker", leftRed: pixels };
};
try {
  await canvasPage.setContent("<body></body>");
  await canvasPage.evaluate(code);
  await api("/api/settings", { broadcast: { motion: "off" } }, "PATCH");
  await check(await send(), null, "warmup");
  phase("freezetime");
  await check(await send(), null, "freeze before inventory");
  equip(ids[0]);
  let frame = await send();
  report.firstFreeze = await check(
    frame,
    ids[0],
    "late first freeze inventory",
  );
  await page.goto(`${base}/overlay?layer=radar`);
  report.firstWorker = await worker("first-freeze", true);
  phase("live");
  report.staleTerminalLive = await check(
    await send(),
    ids[0],
    "stale terminal crosses freeze to live",
  );
  report.invalidOwners = [];
  for (const owner of ["0", "-1", "", "76561198000000888"]) {
    packet.bomb = { state: "carried", player: owner };
    report.invalidOwners.push({
      owner,
      ...(await check(await send(), ids[0], `invalid owner ${owner}`)),
    });
  }
  delete packet.bomb;
  await check(await send(), ids[0], "inventory arrives before bomb");
  packet.bomb = { state: "dropped", player: "0", position: ground };
  report.drop = await check(
    await send(),
    null,
    "real drop with stale C4 inventory",
  );
  delete packet.bomb;
  await check(await send(), null, "missing bomb cannot revive stale inventory");
  await page.reload();
  report.dropWorker = await worker("after-drop", false);
  packet.bomb = { state: "dropped", player: "0", position: ground };
  equip(null);
  await check(await send(), null, "drop inventory removal");
  equip(ids[1]);
  packet.bomb = { state: "carried", player: "-1" };
  report.pickup = await check(
    await send(),
    ids[1],
    "picked up by second SteamID",
  );
  packet.bomb = {
    state: "planting",
    player: "0",
    countdown: 2,
    position: ground,
  };
  await check(await send(), ids[1], "planting inventory fallback");
  packet.bomb = {
    state: "planted",
    player: ids[1],
    countdown: 30,
    position: ground,
  };
  phase("bomb");
  frame = await send();
  report.planted = await check(frame, null, "planted clears ring");
  const deadline = frame.bomb.explosionEndsAt;
  packet.bomb = {
    ...packet.bomb,
    state: "defusing",
    player: ids[0],
    countdown: 5,
  };
  phase("defuse");
  frame = await send();
  await check(frame, null, "defusing clears ring");
  assert.equal(frame.bomb.explosionEndsAt, deadline);
  report.explosionDeadlineUnchanged = true;
  packet.map.round = 1;
  phase("freezetime");
  equip(null);
  await check(await send(), null, "next round before assignment");
  equip(ids[0]);
  report.nextRound = await check(
    await send(),
    ids[0],
    "next round fresh inventory",
  );
  packet.bomb = { state: "carried", player: "0" };
  await check(await send(), ids[0], "new carried evidence");
  packet.bomb = { state: "dropped", player: "0", position: ground };
  await check(await send(), null, "new round real drop");
  delete packet.bomb;
  packet.provider.steamid = "76561198000000998";
  phase("live");
  report.providerReset = await check(
    await send(),
    ids[0],
    "new provider does not inherit former ground block",
  );
  assert.deepEqual(errors, []);
  report.errors = errors;
  fs.writeFileSync(
    "test-results/gsi-carrier-v219-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
