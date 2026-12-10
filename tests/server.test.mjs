import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";
test("server validates GSI, separates demo, persists settings, and exports matching config", async () => {
  const dataDir = path.resolve(".local/test-server");
  fs.mkdirSync(dataDir, { recursive: true });
  let service = await startServer({ port: 32191, dataDir });
  let base = `http://127.0.0.1:${service.port}`;
  const post = (route, data, method = "POST") =>
    fetch(`${base}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  try {
    const config = await (await fetch(`${base}/api/gsi-config`)).text();
    assert.ok(config.includes(`:${service.port}/gsi`));
    const token = /"token" "([a-f0-9]+)"/.exec(config)[1];
    assert.equal((await post("/gsi", { provider: {} })).status, 401);
    assert.equal(
      (
        await post("/gsi", {
          provider: {},
          auth: { token },
          map: { name: "de_mirage", team_ct: { score: 3 } },
        })
      ).status,
      200,
    );
    let state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.match.score.CT, 3);
    assert.equal(state.status.packets, 1);
    await post("/api/mode", { mode: "demo" });
    await post("/api/demo", { scenario: "stress" });
    await new Promise((r) => setTimeout(r, 150));
    state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.match.grenades.length, 40);
    await post("/gsi", {
      provider: {},
      auth: { token },
      map: { name: "de_nuke" },
    });
    assert.equal(
      (await (await fetch(`${base}/api/state`)).json()).match.map,
      "de_mirage",
    );
    assert.equal(
      (await post("/api/settings", { radar: { fps: 1000 } }, "PATCH")).status,
      400,
    );
    assert.equal(
      (
        await post(
          "/api/settings",
          { event: "TEST EVENT", radar: { fps: 15 } },
          "PATCH",
        )
      ).status,
      200,
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dataDir, "settings.json"))).event,
      "TEST EVENT",
    );
    const denied = await fetch(`${base}/api/mode`, {
      method: "POST",
      headers: {
        Origin: "https://example.com",
        "Content-Type": "application/json",
      },
      body: '{"mode":"demo"}',
    });
    assert.equal(denied.status, 403);
    await service.close();
    service = await startServer({ port: 32192, dataDir });
    base = `http://127.0.0.1:${service.port}`;
    assert.equal(
      (await (await fetch(`${base}/api/settings`)).json()).radar.fps,
      15,
    );
    assert.equal(
      (await (await fetch(`${base}/api/health`)).json()).mode,
      "live",
    );
  } finally {
    await service.close();
  }
});
