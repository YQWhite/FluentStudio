import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
const output = path.resolve("test-results/camera-stream");
fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(
  path.join(output, "index.html"),
  '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./harness.tsx"></script></body></html>',
);
fs.writeFileSync(
  path.join(output, "harness.tsx"),
  `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{PlayerCamera}from'../../src/components/PlayerCamera';function App(){const[state,setState]=useState('avatar');return <><div style={{position:'relative',width:320,height:180}}><PlayerCamera source="https://vdo.ninja/?view=alpha" avatar="/assets/logos/niko.webp" name="ALPHA" steamId="76561198000000001" onState={setState}/></div><span id="state">{state}</span></>}createRoot(document.getElementById('root')).render(<App/>);`,
);
const vite = await createServer({
  server: { port: 0, strictPort: false, host: "127.0.0.1" },
  logLevel: "error",
});
await vite.listen();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
const errors = [];
let loads = 0;
page.on("pageerror", (error) => errors.push(error.message));
await page.route("https://vdo.ninja/**", async (route) => {
  loads++;
  await route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><style>html,body{margin:0;background:#126578}</style><script>window.mockReady=true;window.videoFrames=false;window.requests=[];window.streamEvent=(data)=>parent.postMessage(data,'*');addEventListener('message',event=>{if(event.source!==parent)return;window.requests.push(event.data);if(event.data.getStats)parent.postMessage({stats:{inbound:window.videoFrames?{alpha:{videoTrack:{type:'Video Stream',FPS:30,Resolution:'1280 x 720'}}}:{}},cib:event.data.cib},event.origin);});</script>`,
  });
});
try {
  await page.goto(
    `http://127.0.0.1:${vite.httpServer.address().port}/test-results/camera-stream/index.html`,
  );
  const frame = page.frameLocator("iframe");
  await frame.locator("body").waitFor({ state: "attached" });
  await page.waitForFunction(
    () => document.querySelector("iframe")?.contentWindow !== null,
  );
  const inner = page
    .frames()
    .find((item) => item.url().startsWith("https://vdo.ninja/"));
  await inner.waitForFunction(() => window.mockReady);
  assert.equal(
    await page.locator(".camera-view").getAttribute("data-camera-state"),
    "connecting",
    "a loaded VDO document without a stream must retain the avatar",
  );
  assert.equal(
    await page
      .locator(".camera-view-avatar")
      .evaluate((element) => getComputedStyle(element).visibility),
    "visible",
  );
  const videoStats = {
    stats: {
      inbound: { alpha: { videoTrack: { type: "Video Stream", FPS: 30 } } },
    },
  };
  await page.evaluate(
    (data) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data,
          source: window,
          origin: "https://vdo.ninja",
        }),
      ),
    videoStats,
  );
  await page.evaluate(
    (data) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          data,
          source: document.querySelector("iframe").contentWindow,
          origin: "https://evil.example",
        }),
      ),
    videoStats,
  );
  await inner.evaluate(() => {
    window.streamEvent({
      action: "view-connection",
      value: true,
      streamID: "alpha",
    });
    window.streamEvent({
      action: "video-element-created",
      value: "videosource_uuid",
    });
  });
  await page.waitForTimeout(200);
  assert.equal(
    await page.locator(".camera-view").getAttribute("data-camera-state"),
    "connecting",
    "connection and element creation do not prove video",
  );
  const iframeNode = await page.locator("iframe").elementHandle();
  await inner.evaluate(() => {
    window.videoFrames = true;
  });
  await page.locator('.camera-view[data-camera-state="ready"]').waitFor();
  assert.equal(
    await page
      .locator(".camera-view-avatar")
      .evaluate((element) => getComputedStyle(element).visibility),
    "hidden",
  );
  await inner.evaluate(() => {
    window.videoFrames = false;
    window.streamEvent({
      action: "view-connection",
      value: false,
      streamID: "alpha",
    });
  });
  await page.locator('.camera-view[data-camera-state="failed"]').waitFor();
  assert.equal(
    await page
      .locator(".camera-view-avatar")
      .evaluate((element) => getComputedStyle(element).visibility),
    "visible",
  );
  await inner.evaluate(() => {
    window.videoFrames = true;
  });
  await page.locator('.camera-view[data-camera-state="ready"]').waitFor();
  assert.equal(
    await iframeNode.evaluate(
      (element) =>
        element.isConnected && element === document.querySelector("iframe"),
    ),
    true,
    "recovery retains the same receiver",
  );
  await inner.evaluate(() => {
    window.videoFrames = false;
  });
  await page
    .locator('.camera-view[data-camera-state="failed"]')
    .waitFor({ timeout: 7000 });
  const commands = await inner.evaluate(() => window.requests);
  assert.ok(
    commands.length > 0 &&
      commands.every(
        (item) =>
          item.getStats === true &&
          Object.keys(item).every((key) => ["getStats", "cib"].includes(key)),
      ),
    "monitoring must only request stats and never alter stream/frame settings",
  );
  assert.equal(loads, 1);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        ok: true,
        documentWithoutStreamKeepsAvatar: true,
        trustChecks: true,
        videoFramesRequired: true,
        disconnectAndStaleFallback: true,
        recoveredWithoutReload: true,
        onlyReadOnlyStatsRequests: commands.length,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  await vite.close();
}
