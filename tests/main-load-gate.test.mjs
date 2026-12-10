import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const { captureMainFrameLoad } = createRequire(import.meta.url)(
  "../electron/main-load-gate.cjs",
);

test("main frame load stays observable while startup awaits account initialization", async () => {
  const webContents = new EventEmitter();
  const loaded = captureMainFrameLoad(webContents);
  webContents.emit("did-finish-load");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await loaded, undefined);
});
