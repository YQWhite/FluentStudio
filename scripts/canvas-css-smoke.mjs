import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
const output = path.resolve("test-results/canvas-css");
fs.mkdirSync(output, { recursive: true });
fs.writeFileSync(
  path.join(output, "index.html"),
  '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./harness.tsx"></script></body></html>',
);
fs.writeFileSync(
  path.join(output, "harness.tsx"),
  `import React,{useState}from'react';import{createRoot}from'react-dom/client';import CanvasCssEditor from'../../src/studio/CanvasCssEditor';import{compileNodeCss}from'../../shared/canvas-node-css.mjs';function App(){const[open,setOpen]=useState(false),[value,setValue]=useState('');window.cssSource=value;return <><style>{'.overlay-stage [data-ui-node] { color:rgb(20, 30, 40); font-size:12px; }'+compileNodeCss('focus.name',value)}</style><div className="overlay-stage"><div data-ui-node="focus.name" id="target" style={{fontSize:14}}>TARGET<span className="name">CHILD</span></div><div data-ui-node="other" id="other">OTHER</div></div><button id="open" onClick={()=>setOpen(true)}>编辑 CSS</button>{open&&<CanvasCssEditor name="观战昵称" value={value} originalCss="color: rgb(20, 30, 40);\\nfont-size: 14px;" onChange={setValue} onClose={()=>setOpen(false)}/>}</>}createRoot(document.getElementById('root')).render(<App/>);`,
);
const vite = await createServer({
  server: { port: 0, strictPort: false, host: "127.0.0.1" },
  logLevel: "error",
});
await vite.listen();
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [],
  external = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("request", (request) => {
  if (!["127.0.0.1", "localhost"].includes(new URL(request.url()).hostname))
    external.push(request.url());
});
async function replace(text) {
  const input = page.locator(".cm-content");
  await input.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(text);
}
try {
  await page.goto(
    `http://127.0.0.1:${vite.httpServer.address().port}/test-results/canvas-css/index.html`,
  );
  await page.locator("#open").click();
  await page.getByRole("dialog").waitFor();
  await replace(
    "color: rgb(240, 20, 40); font-size: 28px; & .name { opacity: 0.5; }",
  );
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector("#target")).fontSize === "28px",
  );
  assert.equal(
    await page
      .locator("#target")
      .evaluate((element) => getComputedStyle(element).color),
    "rgb(240, 20, 40)",
  );
  assert.equal(
    await page
      .locator("#other")
      .evaluate((element) => getComputedStyle(element).fontSize),
    "12px",
  );
  assert.equal(
    await page
      .locator("#target .name")
      .evaluate((element) => getComputedStyle(element).opacity),
    "0.5",
  );
  assert.ok(
    (await page.locator(".cm-content span[class]").count()) > 0,
    "CSS is syntax-highlighted using bundled CodeMirror",
  );
  await replace("color:");
  await page.getByRole("alert").waitFor();
  assert.equal(
    await page.getByRole("button", { name: "完成", exact: true }).isDisabled(),
    true,
  );
  assert.equal(
    await page
      .locator("#target")
      .evaluate((element) => getComputedStyle(element).fontSize),
    "28px",
    "invalid draft keeps last valid preview",
  );
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(
    await page
      .locator("#target")
      .evaluate((element) => getComputedStyle(element).fontSize),
    "14px",
    "cancel restores initial style",
  );
  await page.locator("#open").click();
  await replace("color: #ff00aa;");
  await page.keyboard.press("Control+Enter");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(
    await page
      .locator("#target")
      .evaluate((element) => getComputedStyle(element).color),
    "rgb(255, 0, 170)",
  );
  await page.locator("#open").click();
  await page.getByText("查看原始样式", { exact: true }).click();
  assert.ok(
    (await page.locator(".canvas-css-original").textContent()).includes(
      "font-size: 14px;",
    ),
  );
  await page.getByRole("button", { name: "恢复默认", exact: true }).click();
  await page.getByRole("button", { name: "完成", exact: true }).click();
  assert.equal(await page.evaluate(() => window.cssSource), "");
  assert.deepEqual(
    external,
    [],
    "editor must load no CDN or external resources",
  );
  assert.deepEqual(errors, []);
  await page.screenshot({ path: path.join(output, "css-editor.png") });
  console.log(
    JSON.stringify(
      {
        ok: true,
        syntaxHighlight: true,
        scopedImportantOverride: true,
        validLivePreview: true,
        invalidKeepsLastValid: true,
        cancelReverts: true,
        shortcutAndReset: true,
        originalStyleAvailable: true,
        externalRequests: 0,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  await vite.close();
}
