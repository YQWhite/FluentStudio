import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createRequire } from "node:module";
import { defaults, emptyMatch } from "../shared/model.mjs";
import {
  buildPreflight,
  collectPreflightAssets,
  desktopPreflight,
  summarizePreflight,
} from "../shared/preflight.mjs";
import { startServer } from "../server/index.mjs";
const require = createRequire(import.meta.url),
  { WebSocket } = require("ws"),
  { broadcastToken } = require("../server/broadcast-events.cjs");
const id = "76561198000000001";
const fixture = () => ({
  settings: structuredClone(defaults),
  match: { ...emptyMatch(), players: [{ id, team: "CT" }] },
  status: { mode: "live", lastGsi: 10000 },
  hasAllPlayers: true,
  hudEnabled: true,
  matchId: "match-one",
  now: 11000,
});
const item = (report, id) => report.items.find((item) => item.id === id);

test("simulation and stale GSI cannot pass as a live connection; individual GSI is not a spectator roster", () => {
  const input = fixture();
  assert.equal(item(buildPreflight(input), "gsi").status, "pass");
  input.status.mode = "demo";
  input.status.connected = true;
  const demo = buildPreflight(input);
  assert.equal(item(demo, "mode").status, "fail");
  assert.equal(item(demo, "gsi").status, "fail");
  input.status.mode = "live";
  input.now = 16000;
  assert.equal(item(buildPreflight(input), "gsi").status, "fail");
  input.now = 11000;
  input.hasAllPlayers = false;
  assert.equal(item(buildPreflight(input), "players").status, "warn");
});

test("optional features skip, deliberate HUD-off warns, and defaults do not generate missing-player-image errors", () => {
  const input = fixture();
  input.hudEnabled = false;
  const report = buildPreflight(input);
  for (const id of [
    "events",
    "observer",
    "source",
    "result",
    "gsi-push",
    "kill-push",
  ])
    assert.equal(item(report, id).status, "skip");
  assert.equal(item(report, "hud").status, "warn");
  assert.equal(
    report.items.some((item) => /头像/.test(item.title)),
    false,
  );
  assert.equal(report.summary.fail, 0);
  input.authorized = false;
  input.signedIn = false;
  input.status.settingsReadOnly = true;
  const locked = buildPreflight(input);
  assert.equal(item(locked, "account").status, "fail");
  assert.equal(item(locked, "configuration").status, "fail");
});

test("required game events distinguish authenticated idle connections from disconnected channels", () => {
  const input = fixture();
  input.settings.visible.killfeed = true;
  assert.equal(item(buildPreflight(input), "events").status, "fail");
  input.events = { connected: true, lastEventAt: 0 };
  assert.equal(item(buildPreflight(input), "events").status, "pass");
  input.observer = { enabled: true, connected: false };
  assert.equal(item(buildPreflight(input), "observer").status, "fail");
});

test("push checks reject mismatched IDs and never equate a URL with successful delivery or expose credentials", () => {
  const input = fixture();
  input.result = {
    config: {
      enabled: true,
      url: "https://example.test/?private=secret-token",
      token: "secret-token",
    },
    effectiveMatchId: "other-match",
    reports: [],
  };
  input.realtime = {
    config: {
      token: "secret-token",
      gsi: { enabled: true, url: "https://example.test" },
      kills: { enabled: true, url: "https://example.test" },
    },
    effectiveMatchId: "match-one",
    gsi: { phase: "idle", lastSuccess: 10000 },
    kills: { phase: "idle" },
  };
  let report = buildPreflight(input);
  assert.equal(item(report, "result").status, "fail");
  assert.equal(item(report, "gsi-push").status, "warn");
  assert.equal(JSON.stringify(report).includes("secret-token"), false);
  input.realtime.gsi.phase = "sent";
  input.realtime.kills.phase = "error";
  report = buildPreflight(input);
  assert.equal(item(report, "gsi-push").status, "pass");
  assert.equal(item(report, "kill-push").status, "warn");
  input.realtime.effectiveMatchId = "";
  assert.equal(item(buildPreflight(input), "gsi-push").status, "fail");
});

test("asset collection includes active identities and CSS/font references but excludes unrelated library and layout snapshots", () => {
  const { settings, match } = fixture();
  settings.library.players = [
    {
      steamId: id,
      avatar: "/uploads/active.png",
      portrait: "/uploads/body.png",
    },
    { steamId: "76561198000000002", avatar: "/uploads/unused.png" },
  ];
  settings.layoutLibrary.items = [
    { configuration: { image: "/uploads/archived.png" } },
  ];
  settings.canvas.nodes.focus = {
    css: 'background-image:url("/uploads/canvas.webp");',
    typography: { fontAsset: "/uploads/type.woff2" },
  };
  settings.focus.defaultAvatarCT = "/uploads/default.png";
  const assets = collectPreflightAssets(settings, match),
    refs = assets.map((asset) => asset.path);
  for (const ref of [
    "active.png",
    "body.png",
    "default.png",
    "canvas.webp",
    "type.woff2",
  ])
    assert.ok(refs.includes("/uploads/" + ref), ref);
  assert.equal(refs.includes("/uploads/unused.png"), false);
  assert.equal(refs.includes("/uploads/archived.png"), false);
  assert.equal(
    assets.find((asset) => asset.path.endsWith("woff2")).kind,
    "font",
  );
});

test("desktop checks are optional, reuse API compatibility rather than matching versions, and surface unready peers", () => {
  assert.equal(
    desktopPreflight({ available: false }).find((item) => item.id === "obs")
      .status,
    "skip",
  );
  const ready = {
    paired: true,
    synchronized: true,
    obsConnected: true,
    obsReady: true,
    peerReady: true,
    network: {
      compatibility: {
        compatible: true,
        mainVersion: "2.13.2",
        replayVersion: "2.12.2",
      },
    },
  };
  const read = (replay) =>
    desktopPreflight({
      available: true,
      scan: { status: "installed" },
      replay,
      scope: { replay: true },
    });
  assert.equal(read(ready).find((item) => item.id === "replay").status, "pass");
  assert.equal(
    read({ ...ready, peerReady: false }).find((item) => item.id === "replay")
      .status,
    "fail",
  );
  assert.equal(
    read({ ...ready, network: { compatibility: { compatible: false } } }).find(
      (item) => item.id === "replay",
    ).status,
    "fail",
  );
  assert.equal(
    read({ ...ready, network: { compatibility: { compatible: null } } }).find(
      (item) => item.id === "replay",
    ).status,
    "warn",
  );
  assert.equal(
    summarizePreflight(read({ ...ready, obsConnected: false })).status,
    "fail",
  );
});

test("the real preflight endpoint is read-only, detects live GSI and observes event sockets without requiring a kill", async (t) => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "fluent-preflight-"),
  );
  let service, peer;
  t.after(async () => {
    peer?.terminate();
    await service?.close();
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith("fluent-preflight-"));
    await fs.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });
  service = await startServer({ port: 0, dataDir: directory });
  const base = `http://127.0.0.1:${service.port}`;
  const call = async (route, body) => {
    const response = await fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const token = (
    await fs.readFile(path.join(directory, "gsi-token"), "utf8")
  ).trim();
  await fetch(base + "/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ visible: { killfeed: true }, mapScoreSync: false }),
  });
  const before = await fs.readFile(
    path.join(directory, "settings.json"),
    "utf8",
  );
  const idle = await call("/api/preflight");
  assert.equal(item(idle, "gsi").status, "fail");
  assert.equal(item(idle, "events").status, "fail");
  peer = new WebSocket(
    `ws://127.0.0.1:${service.port}/broadcast-events?token=${broadcastToken(token)}`,
  );
  await once(peer, "open");
  const connected = await call("/api/preflight");
  assert.equal(item(connected, "events").status, "pass");
  const raw = {
    auth: { token },
    provider: { appid: 730 },
    map: {
      name: "de_mirage",
      phase: "live",
      team_ct: { score: 0 },
      team_t: { score: 0 },
    },
    round: { phase: "freezetime" },
    allplayers: {
      [id]: { name: "Fixture", team: "CT", state: { health: 100 } },
    },
  };
  await call("/gsi", raw);
  const live = await call("/api/preflight");
  assert.equal(item(live, "gsi").status, "pass");
  assert.equal(item(live, "players").status, "pass");
  assert.equal(JSON.stringify(live).includes(token), false);
  assert.equal(
    await fs.readFile(path.join(directory, "settings.json"), "utf8"),
    before,
  );
  const closed = once(peer, "close");
  peer.close();
  await closed;
  assert.equal(item(await call("/api/preflight"), "events").status, "fail");
});
