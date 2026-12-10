import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { _electron as electron } from "playwright";

const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
const profile = fs.mkdtempSync(path.resolve(".local/native-camera-v2111-"));
const dataDir = path.join(profile, "data");
const origin = "http://127.0.0.1:32226";
const receiverOrigin = "http://127.0.0.1:32227";
const receiver = http.createServer((req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/html",
    "Cache-Control": "no-store",
  });
  res.end(
    `<!doctype html><style>body{margin:0;overflow:hidden}canvas{width:100vw;height:100vh}</style><canvas width="320" height="180"></canvas><script>window.receivingFrames=0;const c=document.querySelector('canvas').getContext('2d');setInterval(()=>{receivingFrames++;c.fillStyle=${JSON.stringify(req.url?.includes("/b") ? "#175dd6" : "#19bd6b")};c.fillRect(0,0,320,180);c.fillStyle='white';c.font='20px sans-serif';c.fillText('CAM '+receivingFrames,20,40)},50)</script>`,
  );
});
await new Promise((resolve) => receiver.listen(32227, "127.0.0.1", resolve));
const env = {
  ...process.env,
  FLUENT_DATA_DIR: dataDir,
  FLUENT_INSTANCE_DIR: profile,
  FLUENT_PORT: "32226",
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const errors = [];
const ids = ["76561198000000001", "76561198000000002"];
const request = async (route, body, method = "POST") => {
  const response = await fetch(origin + route, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.ok(response.ok, `${route}: ${text}`);
  return text ? JSON.parse(text) : null;
};
try {
  app = await electron.launch({
    executablePath: path.resolve(
      manifest.build.directories.output,
      "win-unpacked/Fluent Observer.exe",
    ),
    env,
  });
  const studio = await app.firstWindow();
  studio.on("pageerror", (error) => errors.push(error.message));
  await studio.getByRole("button", { name: /赛事与队伍/ }).waitFor();
  await request(
    "/api/library",
    {
      players: ids.map((steamId, i) => ({
        steamId,
        name: "SAME",
        realName: "",
        country: "",
        avatar: "",
        cameraEnabled: true,
        cameraUrl: `${receiverOrigin}/view/${i === 0 ? "a" : "b"}`,
      })),
      teams: [],
    },
    "PUT",
  );
  const config = await (await fetch(origin + "/api/gsi-config")).text();
  const token = /"token" "([a-f0-9]+)"/.exec(config)[1];
  const packet = {
    provider: { appid: 730 },
    auth: { token },
    map: {
      name: "de_mirage",
      round: 2,
      phase: "live",
      team_ct: { score: 2 },
      team_t: { score: 1 },
    },
    phase_countdowns: { phase: "live", phase_ends_in: 90 },
    round: { phase: "live" },
    player: { steamid: ids[0] },
    allplayers: Object.fromEntries(
      ids.map((id, i) => [
        id,
        {
          name: "SAME",
          team: i === 0 ? "CT" : "T",
          observer_slot: i,
          state: { health: 100 },
          position: "0,0,0",
          forward: "1,0,0",
          weapons: {},
        },
      ]),
    ),
  };
  await request("/gsi", packet);
  await studio
    .frameLocator("iframe")
    .locator('.camera-view[data-camera-state="ready"]')
    .waitFor();
  const preview = studio
    .frames()
    .find((frame) => frame.url().includes("/preview"));
  const receiverFrame = studio
    .frames()
    .find((frame) => frame.url().includes("/view/a"));
  await receiverFrame.waitForFunction(() => window.receivingFrames >= 3);
  const previewPixel = await receiverFrame.evaluate(() => [
    ...document
      .querySelector("canvas")
      .getContext("2d")
      .getImageData(300, 150, 1, 1).data,
  ]);
  assert.deepEqual(previewPixel, [25, 189, 107, 255]);
  await studio
    .getByRole("button", { name: "开启屏幕遮罩", exact: true })
    .click();
  let hud;
  const windowDeadline = Date.now() + 10000;
  while (!hud && Date.now() < windowDeadline) {
    hud = app.windows().find((page) => page.url().includes("layer=hud"));
    if (!hud) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(hud);
  hud.on("pageerror", (error) => errors.push(error.message));
  await hud.locator('.camera-view[data-camera-state="ready"] iframe').waitFor();
  const nativeFrame = hud
    .frames()
    .find((frame) => frame.url().includes("/view/a"));
  await nativeFrame.waitForFunction(() => window.receivingFrames >= 2);
  assert.equal(await hud.locator(".camera-view iframe").count(), 1);
  assert.equal(
    await hud.locator(".camera-view").getAttribute("data-steamid"),
    ids[0],
  );
  const focus = await hud.locator(".focus-camera").boundingBox();
  packet.player.steamid = ids[1];
  await request("/gsi", packet);
  await hud
    .locator(
      `.camera-view[data-steamid="${ids[1]}"][data-camera-state="ready"]`,
    )
    .waitFor();
  const nextFrame = hud
    .frames()
    .find((frame) => frame.url().includes("/view/b"));
  await nextFrame.waitForFunction(() => window.receivingFrames >= 2);
  assert.equal(nativeFrame.isDetached(), true);
  assert.equal(await hud.locator(".camera-view iframe").count(), 1);
  const nextPixel = await nextFrame.evaluate(() => [
    ...document
      .querySelector("canvas")
      .getContext("2d")
      .getImageData(300, 150, 1, 1).data,
  ]);
  assert.deepEqual(nextPixel, [23, 93, 214, 255]);
  await hud.screenshot({
    path: "test-results/packaged-camera-v2111.png",
    omitBackground: true,
  });
  await studio
    .getByRole("button", { name: "关闭屏幕遮罩", exact: true })
    .click();
  assert.deepEqual(errors, []);
  const report = {
    version: manifest.version,
    packaged: true,
    crossOriginReceiverScriptsRun: true,
    previewPixel,
    nativeFocusBounds: focus,
    switchedSteamId: true,
    oldReceiverDetached: true,
    nextPixel,
    errors,
  };
  fs.writeFileSync(
    "test-results/packaged-camera-v2111-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await app?.close();
  await new Promise((resolve) => receiver.close(resolve));
}
