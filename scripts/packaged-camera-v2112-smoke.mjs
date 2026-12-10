import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { _electron as electron } from "playwright";

const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));
fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const profile = fs.mkdtempSync(path.resolve(".local/native-camera-v2112-"));
const dataDir = path.join(profile, "data");
const origin = "http://127.0.0.1:32226";
const receiverOrigin = "http://127.0.0.1:32227";
const requests = [],
  events = [],
  errors = [],
  failedRequests = [];
const receiver = http.createServer((req, res) => {
  const url = new URL(req.url, receiverOrigin);
  if (url.pathname === "/event") {
    events.push({
      kind: url.searchParams.get("kind"),
      id: url.searchParams.get("id"),
    });
    res.writeHead(204).end();
    return;
  }
  if (!url.pathname.startsWith("/view/")) {
    res.writeHead(404).end();
    return;
  }
  const id = url.pathname.split("/").at(-1);
  requests.push(id);
  res.writeHead(200, {
    "Content-Type": "text/html",
    "Cache-Control": "no-store",
  });
  res.end(`<!doctype html><style>body{margin:0;overflow:hidden}canvas{width:100vw;height:100vh}</style><canvas width="320" height="180"></canvas><script>
window.receivingFrames=0;window.cameraId=${JSON.stringify(id)};
const c=document.querySelector('canvas').getContext('2d');setInterval(()=>{receivingFrames++;c.fillStyle=${JSON.stringify(id === "b" ? "#175dd6" : "#19bd6b")};c.fillRect(0,0,320,180);c.fillStyle='white';c.font='20px sans-serif';c.fillText('CAM '+receivingFrames,20,40)},50);
window.addEventListener('pagehide',()=>navigator.sendBeacon('/event?kind=unload&id='+window.cameraId,'bye'));
</script>`);
});
await new Promise((resolve, reject) => {
  receiver.once("error", reject);
  receiver.listen(32227, "127.0.0.1", resolve);
});
const env = {
  ...process.env,
  FLUENT_DATA_DIR: dataDir,
  FLUENT_INSTANCE_DIR: profile,
  FLUENT_PORT: "32226",
};
delete env.ELECTRON_RUN_AS_NODE;
const ids = ["76561198000000001", "76561198000000002", "76561198000000003"];
let app;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const eventual = async (check, message, timeout = 10000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await pause(30);
  }
  assert.fail(message);
};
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
const track = (page) => {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400)
      failedRequests.push(`${response.status()} ${response.url()}`);
  });
};
const pixel = (frame) =>
  frame.evaluate(() => [
    ...document
      .querySelector("canvas")
      .getContext("2d")
      .getImageData(300, 150, 1, 1).data,
  ]);
const frameFor = (page, id) =>
  page.frames().find((frame) => frame.url() === `${receiverOrigin}/view/${id}`);
try {
  app = await electron.launch({
    executablePath: path.resolve(
      manifest.build.directories.output,
      "win-unpacked/Fluent Observer.exe",
    ),
    env,
  });
  const studio = await app.firstWindow();
  track(studio);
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
        cameraUrl: `${receiverOrigin}/view/${["a", "b", "unused"][i]}`,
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
      ids.slice(0, 2).map((id, i) => [
        id,
        {
          name: "SAME",
          team: i === 0 ? "CT" : "T",
          observer_slot: i,
          state: { health: 100 },
          position: "0,0,0",
          forward: "1,0,0",
          weapons: {
            weapon_0: {
              name: "weapon_ak47",
              type: "Rifle",
              state: "active",
              ammo_clip: 24,
              ammo_reserve: 90,
            },
          },
        },
      ]),
    ),
  };
  await request("/gsi", packet);
  await studio
    .frameLocator("iframe")
    .locator('.camera-view[data-selected="true"][data-camera-state="ready"]')
    .waitFor();
  const preview = studio
    .frames()
    .find((frame) => frame.url().includes("/preview"));
  await eventual(
    () => !!frameFor(studio, "a") && !!frameFor(studio, "b"),
    "Control preview must preload both participating cameras",
  );
  await Promise.all(
    [frameFor(studio, "a"), frameFor(studio, "b")].map((frame) =>
      frame.waitForFunction(() => window.receivingFrames >= 3),
    ),
  );
  assert.equal(await preview.locator(".focus-camera iframe").count(), 2);
  const previewPixel = await pixel(frameFor(studio, "a"));
  assert.deepEqual(previewPixel, [25, 189, 107, 255]);
  assert.equal(requests.includes("unused"), false);
  await studio
    .getByRole("button", { name: "开启屏幕遮罩", exact: true })
    .click();
  let hud;
  await eventual(() => {
    hud = app.windows().find((page) => page.url().includes("layer=hud"));
    return !!hud;
  }, "Native HUD window missing");
  track(hud);
  const allCameras = hud.locator(".focus-camera .camera-view-frame");
  const selectedView = hud.locator(
    '.focus-camera .camera-view[data-selected="true"]',
  );
  const receiverFor = (id) =>
    hud.locator(`.focus-camera .camera-view[data-steamid="${id}"] iframe`);
  await eventual(
    async () => (await allCameras.count()) === 2,
    "Native HUD must preload both cameras",
  );
  await Promise.all(
    ["a", "b"].map(async (id) => {
      await eventual(() => !!frameFor(hud, id), `Native camera ${id} missing`);
      await frameFor(hud, id).waitForFunction(
        () => window.receivingFrames >= 3,
      );
    }),
  );
  const originalA = await receiverFor(ids[0]).elementHandle();
  const originalB = await receiverFor(ids[1]).elementHandle();
  const nativeA = frameFor(hud, "a"),
    nativeB = frameFor(hud, "b");
  const requestsBeforeSwitch = requests.length;
  for (const thirdPerson of [undefined, {}, { steamid: "76561198000000999" }]) {
    packet.player = thirdPerson;
    await request("/gsi", packet);
    await hud.locator(".focus-card").waitFor({ state: "hidden" });
    assert.equal(await allCameras.count(), 2);
    assert.equal(await selectedView.count(), 0);
    assert.equal(await originalA.evaluate((node) => node.isConnected), true);
    assert.equal(await originalB.evaluate((node) => node.isConnected), true);
    packet.player = { steamid: ids[0] };
    await request("/gsi", packet);
    await hud.locator(".focus-card").waitFor({ state: "visible" });
    await eventual(
      async () => (await selectedView.getAttribute("data-steamid")) === ids[0],
      "First-person return did not restore the selected receiver",
    );
    assert.equal(requests.length, requestsBeforeSwitch);
  }
  const backgroundStart = await nativeB.evaluate(() => window.receivingFrames);
  await eventual(
    async () =>
      (await nativeB.evaluate(() => window.receivingFrames)) > backgroundStart,
    "Unselected native camera must keep rendering",
  );
  for (const id of [ids[1], ids[0], ids[1]]) {
    packet.player.steamid = id;
    await request("/gsi", packet);
    await eventual(
      async () => (await selectedView.getAttribute("data-steamid")) === id,
      "Selected camera did not follow SteamID",
    );
  }
  assert.equal(await allCameras.count(), 2);
  assert.equal(await originalA.evaluate((node) => node.isConnected), true);
  assert.equal(await originalB.evaluate((node) => node.isConnected), true);
  assert.equal(
    await receiverFor(ids[0]).evaluate(
      (node, original) => node === original,
      originalA,
    ),
    true,
  );
  assert.equal(
    await receiverFor(ids[1]).evaluate(
      (node, original) => node === original,
      originalB,
    ),
    true,
  );
  assert.equal(
    requests.length,
    requestsBeforeSwitch,
    "Switching in native HUD must not reconnect either stream",
  );
  assert.equal(nativeA.isDetached(), false);
  assert.equal(nativeB.isDetached(), false);
  const nextPixel = await pixel(nativeB);
  assert.deepEqual(nextPixel, [23, 93, 214, 255]);
  const focus = await hud.locator(".focus-camera").boundingBox();
  const image = await receiverFor(ids[1]).boundingBox();
  assert.ok(image.width >= focus.width - 1 && image.height >= focus.height - 1);
  assert.ok(Math.abs(image.width / image.height - 16 / 9) < 0.01);
  assert.ok(
    Math.abs(image.x + image.width / 2 - focus.x - focus.width / 2) < 1,
  );
  assert.ok(
    Math.abs(image.y + image.height / 2 - focus.y - focus.height / 2) < 1,
  );
  assert.equal(await hud.locator(".focus-camera > span").count(), 0);
  const weaponAndAmmoVisible = await hud
    .locator(".focus-ammo")
    .evaluate((el) => {
      const overlay = el.closest(".overlay-viewport");
      const previous = overlay.style.pointerEvents;
      overlay.style.pointerEvents = "auto";
      try {
        return [".weapon-icon", "b", "small"].every((selector) => {
          const part = el.querySelector(selector);
          if (!part) return false;
          const rect = part.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          );
          return rect.width > 0 && rect.height > 0 && !!hit && el.contains(hit);
        });
      } finally {
        overlay.style.pointerEvents = previous;
      }
    });
  assert.equal(weaponAndAmmoVisible, true);
  assert.equal(await hud.locator(".focus-ammo b").innerText(), "24");
  assert.equal(await hud.locator(".focus-ammo small").innerText(), "/90");
  assert.equal(requests.includes("unused"), false);
  await hud.screenshot({
    path: "test-results/packaged-camera-v2112.png",
    omitBackground: true,
  });

  await studio
    .getByRole("button", { name: "关闭屏幕遮罩", exact: true })
    .click();
  await eventual(
    async () => (await allCameras.count()) === 0,
    "Hiding the native overlay must release all camera receivers",
  );
  const hiddenVisibility = await hud.evaluate(() => document.visibilityState);
  assert.equal(nativeA.isDetached(), true);
  assert.equal(nativeB.isDetached(), true);
  await studio
    .getByRole("button", { name: "开启屏幕遮罩", exact: true })
    .click();
  await eventual(
    async () => (await allCameras.count()) === 2,
    "Showing native overlay must restore the participating cameras",
  );
  await eventual(
    () => !!frameFor(hud, "a") && !!frameFor(hud, "b"),
    "Restored native receiver documents missing",
  );
  await Promise.all(
    [frameFor(hud, "a"), frameFor(hud, "b")].map((frame) =>
      frame.waitForFunction(() => window.receivingFrames >= 2),
    ),
  );
  assert.equal(await selectedView.getAttribute("data-steamid"), ids[1]);
  await studio
    .getByRole("button", { name: "关闭屏幕遮罩", exact: true })
    .click();
  assert.deepEqual(errors, []);
  assert.deepEqual(failedRequests, []);
  const report = {
    version: manifest.version,
    packaged: true,
    localFixtureOnly: true,
    remoteVdoConnectionTested: false,
    crossOriginReceiverScriptsRun: true,
    previewPreloadsBothParticipants: true,
    unusedLibraryPlayerNotLoaded: true,
    nativePreloadsBothParticipants: true,
    backgroundReceiverContinuesRendering: true,
    switchingRetainsBothFrames: true,
    switchingMakesNoNewRequests: true,
    thirdPersonHidesCardAndRetainsReceivers: true,
    firstPersonReturnMakesNoNewRequests: true,
    previewPixel,
    nativeFocusBounds: focus,
    nativeReceiverBounds: image,
    centered16by9Cover: true,
    oldLabelRemoved: true,
    weaponAndAmmoVisible,
    nextPixel,
    realNativeHideReleasesAll: true,
    hiddenVisibility,
    showRestoresBoth: true,
    requests,
    events,
    errors,
    failedRequests,
  };
  fs.writeFileSync(
    "test-results/packaged-camera-v2112-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await app?.close();
  receiver.closeAllConnections();
  await new Promise((resolve) => receiver.close(resolve));
}
