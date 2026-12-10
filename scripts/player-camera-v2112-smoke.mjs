import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";
import { layout } from "../shared/layout.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/player-camera-v2112-"));
const events = [];
const markup = (
  id,
  telemetry = true,
) => `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#123646}canvas{display:block;width:100%;height:100%}</style><canvas width="640" height="360"></canvas><script>
window.mockCameraId=${JSON.stringify(id)};window.mockCameraFrames=0;
const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d');
function render(){window.mockCameraFrames++;ctx.fillStyle=${JSON.stringify(id.startsWith("alpha") ? "#164869" : "#61313b")};ctx.fillRect(0,0,640,360);ctx.fillStyle='#f0f4dc';ctx.font='bold 40px Arial';ctx.textAlign='center';ctx.fillText(${JSON.stringify(id.toUpperCase())},320,175);ctx.fillStyle='#a9db66';ctx.fillRect((window.mockCameraFrames*3)%640,315,50,15);}render();setInterval(render,30);
${telemetry ? `fetch('/event?kind=ready&id='+encodeURIComponent(window.mockCameraId));window.addEventListener('pagehide',()=>navigator.sendBeacon('/event?kind=unload&id='+encodeURIComponent(window.mockCameraId),'bye'));` : ""}
</script>`;
const mock = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1:32223");
  const id = url.searchParams.get("id") || "alpha";
  if (url.pathname === "/event") {
    events.push({ kind: url.searchParams.get("kind"), id, at: Date.now() });
    res.writeHead(204);
    res.end();
    return;
  }
  if (url.pathname !== "/camera") {
    res.writeHead(404);
    res.end();
    return;
  }
  events.push({ kind: "document", id, at: Date.now() });
  const send = () => {
    if (res.destroyed) return;
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(markup(id));
  };
  if (id.endsWith("slow")) setTimeout(send, 500);
  else send();
});
await new Promise((resolve, reject) => {
  mock.once("error", reject);
  mock.listen(32223, "127.0.0.1", resolve);
});
let service = await startServer({ port: 32222, dataDir });
const base = "http://127.0.0.1:32222";
const cameraBase = "http://127.0.0.1:32223/camera";
const urls = {
  A: `${cameraBase}?id=alpha`,
  B: `${cameraBase}?id=beta`,
  replacement: `${cameraBase}?id=beta-slow`,
};
const ids = Array.from(
  { length: 11 },
  (_, i) => `765611980000000${String(i + 1).padStart(2, "0")}`,
);
const participantIds = ids.slice(0, 10);
const extraUrl = `${cameraBase}?id=not-in-match`;
const browser = await chromium.launch({ headless: true });
const studio = await browser.newPage({
  viewport: { width: 1480, height: 1000 },
});
const hud = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await studio.addInitScript(() => {
  window.__cameraLibraryDirty = false;
  window.addEventListener("fluent-library-dirty", (event) => {
    window.__cameraLibraryDirty = event.detail;
  });
});
const errors = [],
  failedRequests = [];
for (const page of [studio, hud]) {
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400)
      failedRequests.push(`${response.status()} ${response.url()}`);
  });
}
const report = {
  version: JSON.parse(fs.readFileSync("package.json", "utf8")).version,
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const eventual = async (check, message, timeout = 5000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await pause(30);
  }
  assert.fail(message);
};
const request = async (
  route,
  body,
  method = body === undefined ? "GET" : "POST",
  status = 200,
) => {
  const response = await fetch(`${base}/api/${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return data;
};
const settings = () => request("settings");
const count = (kind, id) =>
  events.filter((event) => event.kind === kind && event.id === id).length;
const select = async (id) => {
  await studio
    .locator(".library-items > button")
    .filter({ hasText: id })
    .click();
  await studio.getByLabel("SteamID64", { exact: true }).waitFor();
};
const savePlayer = async (id, url, enabled = true) => {
  await studio.waitForFunction(() => window.__cameraLibraryDirty === true);
  await Promise.all([
    studio.waitForResponse(
      (response) =>
        response.url() === `${base}/api/library` &&
        response.request().method() === "PUT",
    ),
    studio.getByRole("button", { name: "保存档案", exact: true }).click(),
  ]);
  await eventual(async () => {
    const entry = (await settings()).library.players.find(
      (p) => p.steamId === id,
    );
    return (
      entry?.cameraUrl === url && (entry.cameraEnabled !== false) === enabled
    );
  }, "Player camera configuration did not persist");
  await studio.waitForFunction(() => window.__cameraLibraryDirty === false);
};
const viewFor = (id) =>
  hud.locator(`.focus-camera .camera-view[data-steamid="${id}"]`);
const receiverFor = (id) => viewFor(id).locator("iframe");
const selectedView = hud.locator(
  '.focus-camera .camera-view[data-selected="true"]',
);
const camera = selectedView.locator("iframe");
const allCameras = hud.locator(".focus-camera .camera-view-frame");
const avatar = hud.locator(".focus-camera .camera-deck > .camera-view-avatar");
const packet = {
  provider: { appid: 730, steamid: "76561198000000999" },
  auth: {
    token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
  },
  map: {
    name: "de_mirage",
    phase: "live",
    round: 3,
    team_ct: { score: 2 },
    team_t: { score: 2 },
  },
  round: { phase: "live" },
  phase_countdowns: { phase: "live", phase_ends_in: 90 },
  player: { steamid: ids[0] },
  allplayers: Object.fromEntries(
    participantIds.map((id, index) => [
      id,
      {
        name: "SAME GSI",
        team: index === 1 ? "T" : "CT",
        observer_slot: index,
        state: { health: 100, armor: 100, helmet: true },
        weapons: {
          weapon_0: {
            name: "weapon_glock",
            type: "Pistol",
            state: "active",
            ammo_clip: 20,
            ammo_reserve: 60,
          },
        },
      },
    ]),
  ),
};
const send = async () => {
  const response = await fetch(`${base}/gsi`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(packet),
  });
  assert.equal(response.status, 200, await response.text());
};
const waitReceiver = async (steamId, url, mockId) => {
  await receiverFor(steamId).waitFor({ state: "attached" });
  await hud.waitForFunction(
    ({ steamId, url }) => {
      const view = document.querySelector(
        `.focus-camera .camera-view[data-steamid="${steamId}"]`,
      );
      return (
        view?.dataset.cameraState === "ready" &&
        view.querySelector("iframe")?.src === url
      );
    },
    { steamId, url },
  );
  const frame = hud.frames().find((frame) => frame.url() === url);
  assert.ok(frame, "Embedded receiver frame missing");
  await frame.waitForFunction(() => window.mockCameraFrames > 2);
  assert.equal(await frame.evaluate(() => window.mockCameraId), mockId);
  return frame;
};
const waitCamera = async (url, id, steamId = packet.player.steamid) => {
  const frame = await waitReceiver(steamId, url, id);
  await hud.waitForFunction((expected) => {
    const frame = document.querySelector(
      '.focus-camera .camera-view[data-selected="true"] iframe',
    );
    return (
      frame?.src === expected &&
      getComputedStyle(frame).visibility === "visible"
    );
  }, url);
  assert.equal(
    await avatar.count(),
    1,
    "The shared avatar fallback must remain mounted below the receivers",
  );
  assert.equal(
    await selectedView.evaluate((view) => getComputedStyle(view).opacity),
    "1",
  );
};

try {
  await request(
    "library",
    {
      players: ids.map((steamId, index) => ({
        steamId,
        name: "SAME",
        realName: "",
        country: "",
        avatar: "/assets/logos/player_CT_default.png",
        cameraUrl:
          index < 2
            ? ""
            : index === 10
              ? extraUrl
              : `${cameraBase}?id=player-${index + 1}`,
        cameraEnabled: true,
      })),
      teams: [],
    },
    "PUT",
  );
  await studio.goto(base);
  await studio.getByRole("button", { name: /战队与选手池/ }).click();
  await select(ids[0]);
  const urlField = studio.getByLabel("摄像头播放器网页链接", { exact: true });
  await urlField.fill(urls.A);
  await studio.getByRole("button", { name: "预览摄像头", exact: true }).click();
  const preview = studio.locator(".camera-preview-surface .camera-view-frame");
  await preview.waitFor({ state: "visible" });
  await eventual(
    () => count("ready", "alpha") === 1,
    "Preview receiver did not run",
  );
  const firstPreview = await preview.elementHandle();
  await studio
    .getByRole("button", { name: "重新连接预览", exact: true })
    .click();
  await eventual(
    () => count("document", "alpha") === 2,
    "Reconnect must request a fresh receiver",
  );
  assert.equal(await firstPreview.evaluate((node) => node.isConnected), false);
  await preview.waitFor({ state: "visible" });
  await studio.getByRole("button", { name: "关闭预览", exact: true }).click();
  await preview.waitFor({ state: "detached" });
  await eventual(
    () => count("unload", "alpha") >= 2,
    "Closing/reloading the preview must release both receivers",
  );
  await savePlayer(ids[0], urls.A);
  await select(ids[1]);
  await urlField.fill(urls.B);
  await savePlayer(ids[1], urls.B);
  assert.equal(
    count("document", "beta"),
    0,
    "Saving another player must not load their stream",
  );
  report.configuration = {
    previewRunsCrossOriginScripts: true,
    reconnectReplacesReceiver: true,
    closeUnloads: true,
    saveDoesNotLoadAllPlayers: true,
  };

  // Let the server persist one draft, but hold its response while the user
  // continues editing. The earlier request must not mark the newer draft clean.
  const submittedUrl = `${urls.B}&revision=submitted`;
  let releaseSave;
  let notifySaveHeld;
  const releaseSaveResponse = new Promise((resolve) => {
    releaseSave = resolve;
  });
  const saveHeld = new Promise((resolve) => {
    notifySaveHeld = resolve;
  });
  await studio.route(
    `${base}/api/library`,
    async (route) => {
      assert.equal(route.request().method(), "PUT");
      const submitted = route.request().postDataJSON();
      const response = await route.fetch();
      notifySaveHeld(submitted);
      await releaseSaveResponse;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await urlField.fill(submittedUrl);
  const saveButton = studio.getByRole("button", {
    name: "保存档案",
    exact: true,
  });
  await saveButton.click();
  try {
    const submitted = await saveHeld;
    assert.equal(
      submitted.players.find((player) => player.steamId === ids[1]).cameraUrl,
      submittedUrl,
    );
    assert.equal(await saveButton.isDisabled(), true);
    assert.equal(
      await studio
        .getByRole("button", { name: "取消编辑", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await studio
        .getByRole("button", { name: "移除条目", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(await urlField.isEnabled(), true);
    await urlField.fill(urls.B);
    assert.equal(await urlField.inputValue(), urls.B);
  } finally {
    releaseSave();
  }
  await eventual(
    () => saveButton.isEnabled(),
    "Edits made during an outstanding save must remain saveable",
  );
  assert.equal(
    await studio.evaluate(() => window.__cameraLibraryDirty),
    true,
    "An earlier save response must not mark newer camera edits clean",
  );
  assert.equal(await urlField.inputValue(), urls.B);
  assert.equal(
    (await settings()).library.players.find(
      (player) => player.steamId === ids[1],
    ).cameraUrl,
    submittedUrl,
    "The first save must persist its captured draft rather than later edits",
  );
  await savePlayer(ids[1], urls.B);
  report.concurrentSave = {
    responseHeldAfterServerPersisted: true,
    cameraRemainsEditableWhilePending: true,
    cancelAndDeleteLockedWhilePending: true,
    newerDraftStaysDirty: true,
    newerDraftCanBeSaved: true,
  };

  await send();
  await hud.goto(`${base}/preview`);
  await waitCamera(urls.A, "alpha");
  assert.equal(await camera.count(), 1);
  await Promise.all(
    participantIds
      .slice(1)
      .map((id, index) =>
        waitReceiver(
          id,
          index === 0 ? urls.B : `${cameraBase}?id=player-${index + 2}`,
          index === 0 ? "beta" : `player-${index + 2}`,
        ),
      ),
  );
  assert.equal(await allCameras.count(), 10);
  assert.equal(
    count("document", "not-in-match"),
    0,
    "Unused library players must not be preloaded",
  );
  const persistentNodes = new Map(
    await Promise.all(
      participantIds.map(async (id) => [
        id,
        await receiverFor(id).elementHandle(),
      ]),
    ),
  );
  const documentsBeforeSwitch = events.filter(
    (event) => event.kind === "document",
  ).length;
  const backgroundFrames = hud
    .frames()
    .filter(
      (frame) => frame.url().startsWith(cameraBase) && frame.url() !== urls.A,
    );
  const backgroundProgress = await Promise.all(
    backgroundFrames.map(async (frame) => ({
      frame,
      before: await frame.evaluate(() => window.mockCameraFrames),
    })),
  );
  await eventual(
    async () =>
      (
        await Promise.all(
          backgroundProgress.map(
            async ({ frame, before }) =>
              (await frame.evaluate(() => window.mockCameraFrames)) > before,
          ),
        )
      ).every(Boolean),
    "Background receiver canvases must continue updating",
  );
  assert.equal(
    await hud.locator(".focus-camera > span").count(),
    0,
    "The old PLAYER CAM/PLAYER VIEW label must be removed",
  );
  await camera.evaluate((node) => {
    window.__cameraStableNode = node;
  });
  const documentsBeforeUpdates = count("document", "alpha");
  for (let index = 0; index < 4; index++) {
    packet.allplayers[ids[0]].state.health = 99 - index;
    await send();
  }
  await hud.locator(".focus-hp").filter({ hasText: "96" }).waitFor();
  assert.equal(
    await camera.evaluate((node) => node === window.__cameraStableNode),
    true,
  );
  assert.equal(
    count("document", "alpha"),
    documentsBeforeUpdates,
    "GSI health updates must not reconnect the camera",
  );
  packet.player.steamid = ids[1];
  await send();
  await waitCamera(urls.B, "beta");
  assert.equal(await camera.count(), 1);
  assert.equal(await selectedView.getAttribute("data-steamid"), ids[1]);
  for (const id of [ids[0], ids[1], ids[0], ids[1]]) {
    packet.player.steamid = id;
    await send();
    await waitCamera(
      id === ids[0] ? urls.A : urls.B,
      id === ids[0] ? "alpha" : "beta",
    );
  }
  assert.equal(
    events.filter((event) => event.kind === "document").length,
    documentsBeforeSwitch,
    "Observation switching must not request any receiver again",
  );
  for (const [id, node] of persistentNodes) {
    assert.equal(
      await node.evaluate((element) => element.isConnected),
      true,
      `Switching detached ${id}`,
    );
    assert.equal(
      await receiverFor(id).evaluate(
        (element, reference) => element === reference,
        node,
      ),
      true,
      `Switching replaced ${id}`,
    );
  }
  const documentsBeforeFreeCamera = events.filter(
    (event) => event.kind === "document",
  ).length;
  for (const thirdPerson of [
    undefined,
    {},
    { steamid: "" },
    { steamid: "0" },
    { steamid: "76561198000000999" },
  ]) {
    packet.player = thirdPerson;
    await send();
    await hud.locator(".focus-card").waitFor({ state: "hidden" });
    assert.equal(
      await allCameras.count(),
      10,
      "Third-person view must hide the card without unloading receivers",
    );
    assert.equal(await selectedView.count(), 0);
    for (const node of persistentNodes.values())
      assert.equal(await node.evaluate((element) => element.isConnected), true);
    packet.player = { steamid: ids[1] };
    await send();
    await hud.locator(".focus-card").waitFor({ state: "visible" });
    await waitCamera(urls.B, "beta");
    assert.equal(
      events.filter((event) => event.kind === "document").length,
      documentsBeforeFreeCamera,
      "Returning from third-person must reuse every preloaded receiver",
    );
  }
  report.thirdPersonRetainsReceivers = {
    missingPlayer: true,
    missingSteamId: true,
    emptySteamId: true,
    zeroSteamId: true,
    observerOutsideParticipants: true,
    centerCardHidden: true,
    iframeNodesRetained: true,
    noNewDocumentRequestsOnFirstPersonReturn: true,
  };
  const documentsBeforeTimeout = events.filter(
    (event) => event.kind === "document",
  ).length;
  packet.phase_countdowns = { phase: "timeout_ct", phase_ends_in: 30 };
  await send();
  await hud.locator(".timeout-badge").waitFor({ state: "visible" });
  await eventual(
    async () =>
      await hud
        .locator(".focus-information")
        .evaluate(
          (element) =>
            getComputedStyle(element).display === "none" ||
            getComputedStyle(element).visibility === "hidden" ||
            getComputedStyle(element).opacity === "0",
        ),
    "Focus card must leave the visible HUD during a timeout",
  );
  assert.equal(
    await allCameras.count(),
    10,
    "Timeout presentation must retain every preloaded receiver",
  );
  packet.phase_countdowns = { phase: "live", phase_ends_in: 85 };
  await send();
  await waitCamera(urls.B, "beta");
  for (const node of persistentNodes.values())
    assert.equal(await node.evaluate((element) => element.isConnected), true);
  assert.equal(
    events.filter((event) => event.kind === "document").length,
    documentsBeforeTimeout,
    "Returning from timeout must not reconnect the camera deck",
  );
  report.observation = {
    sameNamesKeepIndependentSteamIds: true,
    preloadedParticipantCount: 10,
    unusedLibraryPlayerNotLoaded: true,
    oneSelectedReceiverOnly: true,
    switchingPreservesAllIframeNodes: true,
    switchingDoesNotRequestReceiversAgain: true,
    allNineBackgroundCanvasesContinueUpdating: true,
    timeoutRetainsAllReceivers: true,
    noReloadOnHealthUpdates: true,
  };

  const departed = structuredClone(packet.allplayers[ids[9]]);
  delete packet.allplayers[ids[9]];
  await send();
  await viewFor(ids[9]).waitFor({ state: "detached" });
  assert.equal(await allCameras.count(), 9);
  assert.equal(
    await persistentNodes
      .get(ids[0])
      .evaluate((element) => element.isConnected),
    true,
  );
  packet.allplayers[ids[9]] = departed;
  await send();
  await waitReceiver(ids[9], `${cameraBase}?id=player-10`, "player-10");
  assert.equal(await allCameras.count(), 10);
  report.departureReleasesOnlyDepartedReceiver = true;

  const oldBeta = await camera.elementHandle();
  await urlField.fill(urls.replacement);
  await savePlayer(ids[1], urls.replacement);
  await eventual(
    async () => (await camera.getAttribute("src")) === urls.replacement,
    "Replacement source not selected",
  );
  assert.equal(await oldBeta.evaluate((node) => node.isConnected), false);
  assert.equal(
    await persistentNodes
      .get(ids[0])
      .evaluate((element) => element.isConnected),
    true,
    "Replacing B must retain A's preloaded frame",
  );
  assert.equal(
    await avatar.evaluate((image) => getComputedStyle(image).visibility),
    "visible",
    "A new source must show its avatar until load completes",
  );
  await waitCamera(urls.replacement, "beta-slow");
  report.replacementWaitsForLoad = true;

  await hud.evaluate(() => {
    window.__cameraVisibility = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__cameraVisibility,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await eventual(
    async () => (await allCameras.count()) === 0,
    "Hidden HUD must release all receivers",
  );
  await eventual(
    () => count("unload", "beta-slow") >= 1,
    "Hidden HUD must release the embedded receiver",
  );
  await hud.evaluate(() => {
    window.__cameraVisibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await camera.waitFor({ state: "attached" });
  assert.equal(
    await avatar.evaluate((image) => getComputedStyle(image).visibility),
    "visible",
    "Hidden→visible must wait for the new receiver load",
  );
  await waitCamera(urls.replacement, "beta-slow");
  await eventual(
    async () => (await allCameras.count()) === 10,
    "Visible HUD must restore the participant camera deck",
  );
  report.visibility = {
    method:
      "Dispatched document.visibilityState transitions; actual iframe load/unload",
    hiddenUnloadsAllTenReceivers: true,
    visibleRestoresAllTenReceivers: true,
    restoreWaitsForLoad: true,
  };

  const enabled = studio.getByRole("switch", {
    name: "启用选手摄像头",
    exact: true,
  });
  await enabled.click();
  await savePlayer(ids[1], urls.replacement, false);
  await camera.waitFor({ state: "detached" });
  assert.equal(
    await allCameras.count(),
    9,
    "Disabling B must remove only its receiver",
  );
  assert.equal(
    await avatar.evaluate((image) => getComputedStyle(image).visibility),
    "visible",
  );
  await enabled.click();
  await savePlayer(ids[1], urls.replacement, true);
  await camera.waitFor({ state: "attached" });
  assert.equal(
    await avatar.evaluate((image) => getComputedStyle(image).visibility),
    "visible",
    "Re-enabling the same URL must not reuse its old loaded flag",
  );
  await waitCamera(urls.replacement, "beta-slow");
  await urlField.fill("");
  await savePlayer(ids[1], "");
  await camera.waitFor({ state: "detached" });
  assert.equal(
    await allCameras.count(),
    9,
    "Clearing B must remove only its receiver",
  );
  assert.equal(
    await avatar.evaluate((image) => getComputedStyle(image).visibility),
    "visible",
  );
  await urlField.fill(urls.replacement);
  await savePlayer(ids[1], urls.replacement);
  await waitCamera(urls.replacement, "beta-slow");
  report.disabledAndEmptyFallback = true;

  for (const scale of [1, 2]) {
    await hud.setViewportSize({ width: 1920 * scale, height: 1080 * scale });
    await hud.waitForFunction(
      ({ x, y, width, scale }) => {
        const box = document
          .querySelector(".focus-card")
          ?.getBoundingClientRect();
        return (
          box &&
          Math.abs(box.x - x * scale) < 1 &&
          Math.abs(box.y - y * scale) < 1 &&
          Math.abs(box.width - width * scale) < 1
        );
      },
      { x: layout.focus.x, y: layout.focus.y, width: layout.focus.w, scale },
    );
    const focus = await hud.locator(".focus-card").boundingBox();
    const aperture = await hud.locator(".focus-camera").boundingBox();
    const box = await camera.boundingBox();
    assert.ok(Math.abs(focus.x - layout.focus.x * scale) < 1);
    assert.ok(Math.abs(focus.y - layout.focus.y * scale) < 1);
    assert.ok(Math.abs(focus.width - layout.focus.w * scale) < 1);
    assert.ok(
      box.width >= aperture.width - 1 && box.height >= aperture.height - 1,
      "A 16:9 receiver must cover the complete camera aperture",
    );
    assert.ok(
      Math.abs(box.width / box.height - 16 / 9) < 0.01,
      "Receiver viewport must preserve 16:9",
    );
    assert.ok(
      Math.abs(box.x + box.width / 2 - aperture.x - aperture.width / 2) < 1,
      "Receiver must remain horizontally centered while cropped",
    );
    assert.ok(
      Math.abs(box.y + box.height / 2 - aperture.y - aperture.height / 2) < 1,
      "Receiver must remain vertically centered while cropped",
    );
    const weaponAndAmmoVisible = await hud
      .locator(".focus-ammo")
      .evaluate((el) => {
        // Enable hit testing without changing the click-through HUD's painting.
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
            return (
              rect.width > 0 && rect.height > 0 && !!hit && el.contains(hit)
            );
          });
        } finally {
          overlay.style.pointerEvents = previous;
        }
      });
    assert.equal(
      weaponAndAmmoVisible,
      true,
      "Weapon icon, clip and reserve must paint above the loaded camera",
    );
    report[`layout${scale}x`] = {
      focus,
      aperture,
      camera: box,
      centered16by9Cover: true,
      weaponAndAmmoVisible,
    };
  }
  await hud
    .locator(".focus-card")
    .screenshot({ path: "test-results/player-camera-v2112-hud-4k.png" });
  await hud.setViewportSize({ width: 1920, height: 1080 });

  await hud.route("https://vdo.ninja/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: markup("vdo-mock", false),
    }),
  );
  const vdoUrl =
    "https://vdo.ninja/?view=fixture-only&password=local%2Btest&bitrate=1500";
  packet.player.steamid = ids[0];
  await send();
  await select(ids[0]);
  await urlField.fill(vdoUrl);
  await savePlayer(ids[0], vdoUrl);
  await hud.waitForFunction(() =>
    document
      .querySelector(
        ".camera-view[data-selected='true'][data-camera-state='ready'] .camera-view-frame",
      )
      ?.src.startsWith("https://vdo.ninja/"),
  );
  const embedded = new URL(await camera.getAttribute("src"));
  assert.equal(embedded.searchParams.get("view"), "fixture-only");
  assert.equal(embedded.searchParams.get("password"), "local+test");
  assert.equal(embedded.searchParams.get("cleanoutput"), "1");
  assert.equal(embedded.searchParams.get("noaudio"), "1");
  assert.equal(embedded.searchParams.get("cover"), "1");
  assert.equal(embedded.searchParams.get("scale"), "100");
  assert.equal(embedded.searchParams.get("bitrate"), "1500");
  assert.equal(embedded.searchParams.has("videobitrate"), false);
  const mockedVdo = hud
    .frames()
    .find((frame) => frame.url().startsWith("https://vdo.ninja/"));
  await mockedVdo.waitForFunction(() => window.mockCameraFrames > 2);
  report.vdoEmbed = {
    routedLocalFixture: true,
    originalUrlUnchangedInSettings:
      (await settings()).library.players[0].cameraUrl === vdoUrl,
    viewAndPasswordPreserved: true,
    cleanoutput: true,
    noaudio: true,
    cover: true,
    scale: true,
    explicitBitratePreserved: true,
    remoteVdoConnectionTested: false,
  };
  await urlField.fill(urls.A);
  await savePlayer(ids[0], urls.A);
  await waitCamera(urls.A, "alpha");
  await select(ids[2]);
  await urlField.fill("");
  await savePlayer(ids[2], "");
  await receiverFor(ids[2]).waitFor({ state: "detached" });
  assert.equal(await allCameras.count(), 9);
  packet.player.steamid = ids[2];
  await send();
  await camera.waitFor({ state: "detached" });
  assert.equal(
    await avatar.evaluate((image) => getComputedStyle(image).visibility),
    "visible",
  );
  packet.player.steamid = ids[0];
  await send();
  await waitCamera(urls.A, "alpha");
  report.unconfiguredObservationUsesAvatar = true;
  assert.equal(count("document", "not-in-match"), 0);
  await select(ids[0]);

  const saved = await settings();
  for (const badUrl of [
    "javascript:window.cameraInjected=true",
    "rtmp://example.invalid/live/test",
  ]) {
    const invalid = structuredClone(saved.library);
    invalid.players[0].cameraUrl = badUrl;
    const rejected = await request("library", invalid, "PUT", 400);
    assert.match(rejected.error, /HTTP|网页|链接/);
  }
  assert.equal((await settings()).library.players[0].cameraUrl, urls.A);
  report.invalidSchemesRejectedWithoutSaving = true;

  await studio.screenshot({
    path: "test-results/player-camera-v2112-settings.png",
    fullPage: true,
  });
  await hud
    .locator(".focus-card")
    .screenshot({ path: "test-results/player-camera-v2112-hud.png" });
  await service.close();
  service = await startServer({ port: 32222, dataDir });
  const restarted = await settings();
  assert.equal(restarted.library.players[0].cameraUrl, urls.A);
  assert.equal(restarted.library.players[1].cameraUrl, urls.replacement);
  assert.equal(
    restarted.library.players[0].name,
    restarted.library.players[1].name,
  );
  await send();
  await hud.reload();
  await waitCamera(urls.A, "alpha");
  report.restartPreservesCameraMapping = true;
  assert.deepEqual(errors, []);
  assert.deepEqual(failedRequests, []);
  report.errors = errors;
  report.failedRequests = failedRequests;
  report.mockPlayerRequests = events;
  fs.writeFileSync(
    "test-results/player-camera-v2112-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        configuration: report.configuration,
        concurrentSave: report.concurrentSave,
        observation: report.observation,
        replacementWaitsForLoad: true,
        visibility: report.visibility,
        disabledAndEmptyFallback: true,
        vdoEmbed: report.vdoEmbed,
        restartPreservesCameraMapping: true,
        errors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  await hud
    .screenshot({
      path: "test-results/player-camera-v2112-failure.png",
      fullPage: true,
    })
    .catch(() => {});
  console.error(JSON.stringify({ errors, failedRequests, events }));
  throw error;
} finally {
  await browser.close();
  await service.close();
  mock.closeAllConnections();
  await new Promise((resolve) => mock.close(resolve));
}
