import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import ts from "typescript";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";
import { defaults } from "../shared/model.mjs";

const recorded = JSON.parse(
  fs.readFileSync("tests/fixtures/c4-attached-dropped-v2210.json", "utf8"),
).frames;
const holder = recorded[0].players.find((p) => p.slot === 9).id;
const dataDir = fs.mkdtempSync(path.resolve(".local/live-c4-v2210-"));
const service = await startServer({ port: 32218, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const token = fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim();
const browser = await chromium.launch({ headless: true });
const canvasPage = await browser.newPage();
const workerPage = await browser.newPage({
  viewport: { width: 1920, height: 1080 },
});
const errors = [];
for (const page of [canvasPage, workerPage])
  page.on("pageerror", (error) => errors.push(error.message));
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
const maps=${fs.readFileSync("shared/maps.json", "utf8")};
const shapes=${fs.readFileSync("shared/radar-glyphs.json", "utf8")};
${["shared/radar-math.mjs", "shared/radar-motion.mjs", "shared/radar-utility.mjs", "shared/bomb-carrier.mjs", "src/radar/effects.ts", "src/radar/symbols.ts", "src/radar/markers.ts", "src/radar/engine.ts"].map(compile).join("\n")}
window.carrierPixels=async(frame,settings,id)=>{
 const source=document.createElement('canvas');source.width=source.height=1024;
 source.getContext('2d').fillStyle='#10233a';source.getContext('2d').fillRect(0,0,1024,1024);
 const canvas=document.createElement('canvas');canvas.width=canvas.height=1024;
 const engine=new RadarEngine(canvas);engine.settings=settings;engine.settings.broadcast.motion='off';
 engine.mapName=frame.map;engine.mapImage=await createImageBitmap(source);engine.update(frame);engine.draw(performance.now()+600);
 const origin=project(frame.players.find(p=>p.id===id).position,maps[frame.map]).map(n=>n*1024);
 const data=engine.ctx.getImageData(0,0,1024,1024).data;let ring=0;
 for(let y=Math.max(0,Math.floor(origin[1]-31));y<Math.min(1024,origin[1]+31);y++)for(let x=Math.max(0,Math.floor(origin[0]-31));x<Math.min(1024,origin[0]+31);x++){
  const radius=Math.hypot(x-origin[0],y-origin[1]);const i=(y*1024+x)*4;
  if(radius>22&&radius<30&&data[i]>225&&data[i+1]<115&&data[i+2]<115)ring++;
 }
 return {carrier:bombCarrierId(frame),ring};
};
window.redPixels=async(uri)=>{
 const image=new Image();image.src=uri;await image.decode();const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
 const c=canvas.getContext('2d');c.drawImage(image,0,0);const data=c.getImageData(0,0,canvas.width,canvas.height).data;let red=0;
 for(let i=0;i<data.length;i+=4)if(data[i]>225&&data[i+1]<115&&data[i+2]<115)red++;
 return red;
};
})()`;
const api = async (
  route,
  body,
  method = body === undefined ? "GET" : "POST",
) => {
  const res = await fetch(base + route, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json();
  assert.ok(res.ok, JSON.stringify(data));
  return data;
};
const packet = (frame) => ({
  auth: { token },
  provider: { appid: 730, steamid: frame.providerId || holder },
  map: {
    name: frame.map,
    phase: "live",
    round: frame.round - 1,
    team_ct: { score: frame.score?.CT || 0 },
    team_t: { score: frame.score?.T || 0 },
  },
  round: { phase: frame.roundState || "live" },
  phase_countdowns: {
    phase: frame.phase,
    phase_ends_in: frame.countdown || 90,
  },
  player: { steamid: frame.observed || holder },
  allplayers: Object.fromEntries(
    frame.players.map((p) => [
      p.id,
      {
        name: `PLAYER ${p.slot}`,
        team: p.team,
        observer_slot: p.slot,
        position: p.position,
        forward: p.forward,
        state: { health: p.hp },
        weapons: Object.fromEntries(
          p.weapons.map((w, i) => [
            w.id || `weapon_${i}`,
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
  ...(frame.bomb
    ? {
        bomb: {
          state: frame.bomb.state,
          player: frame.bomb.player,
          position: frame.bomb.position,
          countdown: frame.bomb.countdown,
        },
      }
    : {}),
});
const send = async (frame) => {
  await api("/gsi", packet(frame));
  return (await api("/api/state")).match;
};
const check = async (frame, expected, name) => {
  const enriched = await send(frame);
  assert.equal(enriched.bombCarrier, expected, name);
  const pixels = await canvasPage.evaluate(
    ({ frame, settings, holder }) =>
      window.carrierPixels(frame, settings, holder),
    { frame: enriched, settings: structuredClone(defaults), holder },
  );
  assert.equal(pixels.carrier, expected, name);
  assert.ok(
    expected ? pixels.ring > 100 : pixels.ring === 0,
    `${name}: ${JSON.stringify(pixels)}`,
  );
  return pixels;
};
const worker = async (name, expected) => {
  await workerPage.goto(`${base}/overlay?layer=radar`);
  await workerPage.waitForFunction(
    () => window.__radarStats?.mode === "worker" && window.__radarStats.fps > 0,
  );
  await workerPage.waitForTimeout(350);
  const png = await workerPage.screenshot({
    omitBackground: true,
    clip: { x: 16, y: 62, width: 452, height: 452 },
  });
  fs.writeFileSync(`test-results/live-c4-v2210-${name}.png`, png);
  const red = await canvasPage.evaluate(
    (uri) => window.redPixels(uri),
    `data:image/png;base64,${png.toString("base64")}`,
  );
  assert.ok(expected ? red > 30 : red === 0, `${name}: ${red}`);
  return { mode: "worker", red };
};
const report = { capturedFrames: recorded.length, results: [] };
try {
  await canvasPage.setContent("<body></body>");
  await canvasPage.evaluate(code);
  await api("/api/settings", { broadcast: { motion: "off" } }, "PATCH");
  for (const [i, frame] of recorded.entries())
    report.results.push(await check(frame, holder, `captured frame ${i}`));
  report.workerCarried = await worker("carried", true);
  const current = structuredClone(recorded.at(-1));
  current.bomb.position = current.players
    .find((p) => p.id === holder)
    .position.map((v, i) => v + (i === 0 ? 350 : 0));
  report.trueGroundWithStaleInventory = await check(
    current,
    null,
    "true ground drop despite lagging inventory",
  );
  current.bomb.position = null;
  await check(current, null, "drop without coordinates");
  report.workerDrop = await worker("drop", false);
  const pickedUp = structuredClone(recorded.at(-1));
  report.pickup = await check(pickedUp, holder, "reattached pickup");
  const planted = structuredClone(pickedUp);
  planted.phase = "bomb";
  planted.bomb.state = "planted";
  planted.bomb.countdown = 30;
  planted.bomb.position[0] += 350;
  report.planted = await check(
    planted,
    null,
    "planted cannot inherit attachment",
  );
  for (const state of ["defusing", "defused", "exploded"]) {
    const final = structuredClone(planted);
    final.bomb.state = state;
    await check(final, null, state);
  }
  assert.deepEqual(errors, []);
  report.errors = errors;
  fs.writeFileSync(
    "test-results/live-c4-v2210-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  await service.close();
}
