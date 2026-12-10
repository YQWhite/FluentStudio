import { _electron as electron } from "playwright";
import path from "node:path";
import assert from "node:assert/strict";
import { inspectRadarInWindow } from "./render-check.mjs";
const env = {
  ...process.env,
  FLUENT_DATA_DIR: path.resolve(".local/render-probe"),
};
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ args: ["."], env });
try {
  const page = await app.firstWindow();
  await page.getByRole("button", { name: "模拟对局", exact: true }).click();
  const frame = page.frames().find((f) => f.url().includes("/preview"));
  await frame.waitForFunction(() => window.__radarStats?.fps > 0);
  await page.waitForTimeout(600);
  const results = {};
  for (let i = 0; i < 6; i++) {
    const name = `frame-${i}`;
    await page.waitForTimeout(500);
    const png = await page.screenshot({
      path: `test-results/render-${name}.png`,
      fullPage: true,
    });
    results[name] = await inspectRadarInWindow(page, frame, png);
    assert.ok(results[name].ratio > 0.1, `${name}: missing radar`);
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await app.close();
}
