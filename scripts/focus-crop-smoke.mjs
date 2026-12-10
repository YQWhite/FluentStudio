import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { chromium } from "playwright";
import { createServer as createViteServer } from "vite";
import { startServer } from "../server/index.mjs";
import { demoFrame } from "../server/demo.mjs";
import { defaults } from "../shared/model.mjs";

const out = path.resolve("test-results/focus-crop");
const originalStyles = path.resolve("../../FluentUI/src/styles");
const lateLegacyCss =
  ["overlay.css", "players.css"]
    .map((name) => {
      const filename = path.join(originalStyles, name);
      return fs.readFileSync(
        fs.existsSync(filename) ? filename : path.resolve("src/styles", name),
        "utf8",
      );
    })
    .join("\n") +
  "\n.overlay-viewport .focus-bar>.focus-ammo{position:absolute;top:-28px;right:8px;bottom:auto;left:auto}";
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
  path.join(out, "index.html"),
  '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./harness.tsx"></script></body></html>',
);
fs.writeFileSync(
  path.join(out, "harness.tsx"),
  `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{AssetField}from'../../src/studio/controls';import{FocusCard}from'../../src/components/FocusCard';import{connect,settingsStore}from'../../src/state/store';import{layoutVariables}from'../../shared/layout.mjs';import{merge}from'../../shared/model.mjs';import'../../src/styles/base.css';import'../../src/styles/studio.css';import'../../src/styles/overlay.css';connect();window.configure=(patch)=>settingsStore.set(merge(settingsStore.get(),patch));function App(){const[value,setValue]=useState('/assets/logos/niko.webp');return <><div style={{position:'relative',zIndex:10,width:500,padding:20,background:'#15191b'}}><AssetField label="测试图片" value={value} onSave={next=>{window.savedAsset=next;setValue(next)}}/></div><div className="overlay-viewport" style={{width:3840,height:2160,position:'absolute',left:0,top:0,pointerEvents:'none'}}><div className="overlay-stage" style={{...layoutVariables(),width:1920,height:1080,'--offset':'0px',left:0,top:0,transform:'scale(2)',transformOrigin:'0 0'}}><FocusCard/></div></div></>}createRoot(document.getElementById('root')).render(<App/>);`,
);
const documents = [];
const mock = http.createServer((request, response) => {
  const id =
    new URL(request.url, "http://localhost").searchParams.get("id") || "a";
  documents.push(id);
  if (id === "never") return;
  setTimeout(
    () => {
      if (!response.destroyed) {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end(
          `<!doctype html><style>body{margin:0;background:#124f57}</style><script>window.cameraIdentity=${JSON.stringify(id)};window.framesCount=0;setInterval(()=>window.framesCount++,30)</script>`,
        );
      }
    },
    id === "a" ? 700 : 50,
  );
});
await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
const dataDir = fs.mkdtempSync(path.resolve(".local/focus-crop-"));
const service = await startServer({
  port: 0,
  dataDir,
  distDir: path.resolve("build-online/ui-dist"),
});
const base = `http://127.0.0.1:${service.port}`;
const vite = await createViteServer({
  server: {
    port: 0,
    strictPort: false,
    host: "127.0.0.1",
    proxy: {
      "/api": { target: base, headers: { Origin: base } },
      "/uploads": base,
      "/socket.io": {
        target: base,
        ws: true,
        headers: { Origin: base },
        rewriteWsOrigin: true,
      },
    },
  },
  logLevel: "error",
});
await vite.listen();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 3840, height: 2160 } });
page.setDefaultTimeout(12000);
const errors = [];
let uploads = 0;
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (
    request.method() === "POST" &&
    new URL(request.url()).pathname === "/api/assets"
  )
    uploads++;
});
const barCases = [];
async function checkBar(target, camera, sourceHarness = true) {
  for (const width of [1920, 3840]) {
    const height = (width * 9) / 16;
    await target.setViewportSize({ width, height });
    if (sourceHarness)
      await target.evaluate(
        ({ width, height }) => {
          const viewport = document.querySelector(".overlay-viewport"),
            stage = document.querySelector(".overlay-stage");
          viewport.style.width = width + "px";
          viewport.style.height = height + "px";
          stage.style.transform = `scale(${width / 1920})`;
        },
        { width, height },
      );
    await target.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    const bar = await target
      .locator('[data-ui-node="focus.bar"]')
      .boundingBox();
    const boxes = {};
    for (const part of ["hp", "name", "ammo", "weapon"]) {
      const box = await target
        .locator(`[data-ui-node="focus.${part}"]`)
        .boundingBox();
      assert.ok(
        box &&
          box.x >= bar.x - 1 &&
          box.y >= bar.y - 1 &&
          box.x + box.width <= bar.x + bar.width + 1 &&
          box.y + box.height <= bar.y + bar.height + 1,
        `${sourceHarness ? "source" : "built"} ${width} ${camera}: ${part} must stay INSIDE bar: ${JSON.stringify({ bar, box })}`,
      );
      boxes[part] = box;
    }
    assert.ok(
      boxes.hp.x + boxes.hp.width <= boxes.name.x + 1 &&
        boxes.name.x + boxes.name.width <= boxes.ammo.x + 1,
      "HP/name/ammo must occupy distinct left/center/right cells",
    );
    assert.ok(
      Math.abs(boxes.name.x + boxes.name.width / 2 - bar.x - bar.width / 2) < 2,
      "name remains centered",
    );
    const css = await target
      .locator('[data-ui-node="focus.ammo"]')
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          position: style.position,
          top: style.top,
          right: style.right,
          row: style.gridRowStart,
        };
      });
    assert.equal(css.position, "relative");
    assert.equal(css.row, "1");
    assert.ok(["auto", "0px"].includes(css.top) && ["auto", "0px"].includes(css.right), "late legacy CSS must not move ammunition outside the grid");
    barCases.push(`${sourceHarness ? "source" : "built"}-${width}-${camera}`);
  }
}
try {
  await page.goto(
    `http://127.0.0.1:${vite.httpServer.address().port}/test-results/focus-crop/index.html`,
  );
  await page.locator(".asset-uploader").waitFor();
  const uri = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 200;
    const context = canvas.getContext("2d");
    context.fillStyle = "#64b346";
    context.fillRect(200, 0, 200, 200);
    context.fillRect(0, 100, 200, 100);
    return canvas.toDataURL("image/png");
  });
  const imageFile = {
    name: "transparent.png",
    mimeType: "image/png",
    buffer: Buffer.from(uri.split(",")[1], "base64"),
  };
  const select = () =>
    page.getByLabel("上传测试图片", { exact: true }).setInputFiles(imageFile);
  await select();
  await page.getByRole("dialog").waitFor();
  assert.equal(uploads, 0, "opening crop must not upload");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(uploads, 0);
  assert.equal(
    await page.locator(".asset-uploader-preview img").getAttribute("src"),
    "/assets/logos/niko.webp",
  );
  await select();
  const ratio = page.getByRole("combobox", { name: "裁剪比例" });
  await ratio.selectOption("free");
  const handle = await page.locator(".crop-handle.se").boundingBox();
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(handle.x - 194, handle.y + handle.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await page.getByText(/已吸附 1:1/).waitFor();
  const selection = page.getByRole("group", { name: /裁剪区域/ });
  await selection.focus();
  await page.keyboard.press("Shift+ArrowRight");
  assert.ok(
    parseFloat(await selection.evaluate((element) => element.style.left)) > 0,
    "keyboard moves crop",
  );
  await page.getByRole("button", { name: "重置", exact: true }).click();
  assert.equal(await ratio.inputValue(), "original");
  await ratio.selectOption("1:1");
  await page.getByRole("button", { name: "应用裁剪并上传" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(uploads, 1);
  const saved = await page.evaluate(() => window.savedAsset);
  assert.ok(saved.startsWith("/uploads/"));
  const pixel = await page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const c = document.createElement("canvas");
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(image, 0, 0);
    return {
      width: image.width,
      height: image.height,
      alpha: ctx.getImageData(0, 0, 1, 1).data[3],
    };
  }, saved);
  assert.deepEqual(
    pixel,
    { width: 200, height: 200, alpha: 0 },
    "PNG crop preserves transparent pixels",
  );
  const noise = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 1300;
    c.height = 900;
    const ctx = c.getContext("2d"),
      data = ctx.createImageData(c.width, c.height);
    crypto.getRandomValues(data.data.subarray(0, 65536));
    for (let at = 65536; at < data.data.length; at += 65536)
      crypto.getRandomValues(
        data.data.subarray(at, Math.min(at + 65536, data.data.length)),
      );
    ctx.putImageData(data, 0, 0);
    return c.toDataURL("image/png");
  });
  await page.getByLabel("上传测试图片", { exact: true }).setInputFiles({
    name: "large.png",
    mimeType: "image/png",
    buffer: Buffer.from(noise.split(",")[1], "base64"),
  });
  await page.getByRole("button", { name: "应用裁剪并上传" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByText(/按上传限制缩小/).waitFor();
  const largePath = await page.evaluate(() => window.savedAsset);
  const resultBytes = await (await fetch(base + largePath)).arrayBuffer();
  assert.ok(
    resultBytes.byteLength <= 1024 * 1024,
    "PNG upload always fits server limit",
  );

  const frame = demoFrame(1, "normal", defaults.teams);
  const first = frame.players[0].id,
    second = frame.players[1].id;
  frame.observed = first;
  const cameraBase = `http://127.0.0.1:${mock.address().port}/camera`;
  const profile = (steamId, name) => ({
    steamId,
    name,
    realName: "",
    country: "",
    avatar: "/assets/logos/niko.webp",
    portrait: "/assets/logos/hunter.webp",
    cameraUrl: "",
    cameraEnabled: true,
  });
  const profiles = [profile(first, "ALPHA"), profile(second, "BRAVO")];
  await page.evaluate(
    (players) =>
      window.configure({
        library: { players, teams: [] },
        focus: {
          showAvatar: true,
          showAvatarBackground: true,
          showPortrait: true,
        },
      }),
    profiles,
  );
  service.io.emit("match", frame);
  await page.locator(".focus-card:not([hidden])").waitFor();
  // Reproduce the production chunk ordering: the old private Overlay/players
  // stylesheet arrives AFTER management's focus-settings stylesheet.
  await page.addStyleTag({ content: lateLegacyCss });
  await checkBar(page, "no-camera");
  await page.locator(".camera-fallback").waitFor({ state: "visible" });
  assert.notEqual(
    await page
      .locator(".camera-fallback")
      .evaluate((element) => getComputedStyle(element).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  await page.evaluate(() =>
    window.configure({
      focus: { showAvatar: false, showAvatarBackground: true },
    }),
  );
  assert.equal(await page.locator(".camera-fallback").count(), 0);
  assert.equal(
    await page
      .locator(".focus-camera")
      .evaluate((element) => getComputedStyle(element).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  assert.equal(
    await page.locator('[data-ui-node="focus.portrait"]').count(),
    1,
    "portrait independent from avatar",
  );
  await page.evaluate(() =>
    window.configure({
      focus: { showAvatar: true, showAvatarBackground: false },
    }),
  );
  assert.equal(
    await page
      .locator(".camera-fallback")
      .evaluate((element) => getComputedStyle(element).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  profiles[0].cameraUrl = cameraBase + "?id=a";
  profiles[1].cameraUrl = cameraBase + "?id=b";
  await page.evaluate(
    (players) =>
      window.configure({
        library: { players, teams: [] },
        focus: { showAvatarBackground: true },
      }),
    profiles,
  );
  await page
    .locator(
      '.camera-view[data-selected="true"][data-camera-state="connecting"]',
    )
    .waitFor();
  await page.locator(".camera-fallback").waitFor({ state: "visible" });
  await page
    .locator('.camera-view[data-selected="true"][data-camera-state="ready"]')
    .waitFor();
  await page.locator(".camera-fallback").waitFor({ state: "hidden" });
  assert.equal(
    await page.locator(".camera-view-frame").count(),
    2,
    "all configured match receivers stay preloaded",
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.camera-view[data-camera-state="ready"]')
        .length === 2,
  );
  await checkBar(page, "camera-ready");
  const original = await page
    .locator(`.camera-view[data-steamid="${first}"] iframe`)
    .elementHandle();
  frame.observed = second;
  service.io.emit("match", frame);
  await page
    .locator(`.camera-view[data-steamid="${second}"][data-selected="true"]`)
    .waitFor();
  frame.observed = first;
  service.io.emit("match", frame);
  await page
    .locator(`.camera-view[data-steamid="${first}"][data-selected="true"]`)
    .waitFor();
  assert.equal(
    await original.evaluate((element) => element.isConnected),
    true,
    "switching observed player does not reconnect camera",
  );
  assert.deepEqual([...documents].sort(), ["a", "b"]);
  profiles[0].cameraUrl = cameraBase + "?id=never";
  await page.evaluate(
    (players) => window.configure({ library: { players, teams: [] } }),
    profiles,
  );
  await page
    .locator('.camera-view[data-selected="true"][data-camera-state="failed"]')
    .waitFor({ state: "attached", timeout: 18000 });
  await page.locator(".camera-fallback").waitFor({ state: "visible" });
  const hp = await page.locator('[data-ui-node="focus.hp"]').boundingBox(),
    name = await page.locator('[data-ui-node="focus.name"]').boundingBox(),
    ammo = await page.locator('[data-ui-node="focus.ammo"]').boundingBox(),
    bar = await page.locator('[data-ui-node="focus.bar"]').boundingBox();
  assert.ok(
    hp.x < name.x && name.x < ammo.x,
    "HP left, player name center, ammunition right",
  );
  assert.ok(
    Math.abs(name.x + name.width / 2 - bar.x - bar.width / 2) < 2,
    "player name centered on full bar",
  );
  await page.screenshot({
    path: path.join(out, "focus-4k.png"),
    clip: {
      x: Math.max(0, bar.x - 30),
      y: Math.max(0, bar.y - 470),
      width: bar.width + 60,
      height: 560,
    },
  });
  if (process.argv.includes("--built")) {
    const built = await browser.newPage({
      viewport: { width: 1920, height: 1080 },
    });
    built.on("pageerror", (error) => errors.push(error.message));
    try {
      const id = "76561198000000001";
      const libraryProfile = {
        steamId: id,
        name: "ALPHA",
        realName: "",
        country: "",
        avatar: "/assets/logos/niko.webp",
        portrait: "",
        cameraUrl: "",
        cameraEnabled: true,
      };
      const post = (url, body, method = "POST") =>
        fetch(base + url, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      assert.equal(
        (
          await post(
            "/api/library",
            { players: [libraryProfile], teams: [] },
            "PUT",
          )
        ).status,
        200,
      );
      const config = await (await fetch(base + "/api/gsi-config")).text();
      const token = /"token" "([a-f0-9]+)"/.exec(config)[1];
      const packet = {
        auth: { token },
        provider: { name: "headless-focus-test" },
        map: {
          name: "de_mirage",
          phase: "live",
          team_ct: { score: 3 },
          team_t: { score: 2 },
        },
        round: { phase: "live" },
        phase_countdowns: { phase: "live", phase_ends_in: "40" },
        player: { steamid: id },
        allplayers: {
          [id]: {
            name: "ALPHA",
            team: "CT",
            observer_slot: 0,
            state: { health: 100, armor: 100, helmet: true },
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
        },
      };
      assert.equal((await post("/gsi", packet)).status, 200);
      await built.goto(base + "/overlay");
      await built.locator('[data-ui-node="focus.bar"]').waitFor();
      await built.addStyleTag({ content: lateLegacyCss });
      await checkBar(built, "no-camera", false);
      libraryProfile.cameraUrl = cameraBase + "?id=a";
      assert.equal(
        (
          await post(
            "/api/library",
            { players: [libraryProfile], teams: [] },
            "PUT",
          )
        ).status,
        200,
      );
      await built
        .locator(
          '.camera-view[data-selected="true"][data-camera-state="ready"]',
        )
        .waitFor();
      assert.equal((await post("/gsi", packet)).status, 200);
      await checkBar(built, "camera-ready", false);
    } finally {
      await built.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        ok: true,
        cropCancelNoUpload: true,
        aspectSnap: true,
        pointerAndKeyboard: true,
        transparentPng: pixel,
        largePngFits: resultBytes.byteLength,
        avatarToggles: true,
        cameraFallbackAndReuse: true,
        portraitIndependent: true,
        focusOrder: true,
        focusCascadeCases: barCases,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(
    await page.locator(".camera-view").evaluateAll((elements) =>
      elements.map((element) => ({
        html: element.outerHTML.slice(0, 220),
        rect: element.getBoundingClientRect().toJSON(),
      })),
    ),
  );
  await page.screenshot({
    path: path.join(out, "failure.png"),
    fullPage: true,
  });
  throw error;
} finally {
  await browser.close();
  await vite.close();
  await service.close();
  await new Promise((resolve) => mock.close(resolve));
}
