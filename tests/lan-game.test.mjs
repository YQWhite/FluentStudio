import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startServer } from "../server/index.mjs";
import { createDesktopLanConsole } from "../electron/lan-console.cjs";
import { once } from "node:events";
import vm from "node:vm";
import WebSocket from "ws";
import { buildBroadcastEventScript } from "../electron/broadcast-files.cjs";

test("paired phone sees the live map and deduplicated GSI events without exposing the local service", async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "fluent-lan-game-"));
  const service = await startServer({ port: 0, dataDir, distDir: path.resolve("public") });
  const lan = createDesktopLanConsole({ readUi: () => "<!doctype html>", getService: () => service, getAccount: () => null });
  t.after(async () => {
    await lan.stop();
    await service.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const address = lan.status().addresses[0]?.address;
  if (!address) return t.skip("No private IPv4 interface for the LAN listener");
  const { url, code } = await lan.start(address);
  let cookie;
  async function request(route, body) {
    return fetch(url + route, {
      headers: {
        ...(cookie && { Cookie: cookie }),
        ...(body && { Origin: url, "Content-Type": "application/json" }),
      },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
  }
  const mapAsset = "/api/lan/game-assets/de_mirage/radar.png";
  const killAssets = "/api/lan/game-assets/kill/";
  assert.equal((await request("/api/lan/game")).status, 401);
  assert.equal((await request(mapAsset)).status, 401);
  assert.equal((await request(killAssets + "ak47.svg")).status, 401);
  const paired = await request("/api/lan/pair", { code });
  assert.equal(paired.status, 204);
  cookie = paired.headers.get("set-cookie").split(";")[0];
  assert.equal((await request("/api/state")).status, 404);
  assert.equal((await request("/api/lan/game-assets/de_invalid/radar.png")).status, 404);
  const image = await request(mapAsset);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await image.arrayBuffer()).slice(0, 4)], [137, 80, 78, 71]);
  assert.match((await request(killAssets + "ak47.svg")).headers.get("content-type"), /image\/svg\+xml/);
  assert.equal((await request(killAssets + "wallbang.png")).status, 200);
  assert.equal((await request(killAssets + "not-allowed.png")).status, 404);
  assert.equal((await (await request("/api/lan/game")).json()).connected, false);

  const attacker = "76561198000000001", victim = "76561198000000002";
  const token = (await fs.readFile(path.join(dataDir, "gsi-token"), "utf8")).trim();
  const packet = {
    auth: { token }, provider: { appid: 730, steamid: attacker },
    map: { name: "de_mirage", round: 4, phase: "live", team_ct: { score: 2 }, team_t: { score: 2 } },
    round: { phase: "freezetime" }, phase_countdowns: { phase: "freezetime", phase_ends_in: "8" },
    player: { steamid: attacker },
    allplayers: {
      [attacker]: {
        team: "CT", name: "Alpha", observer_slot: 0, match_stats: { kills: 5 },
        state: { health: 100, money: 5000 }, position: "100,200,300", forward: "1,0,0",
        weapons: { weapon_0: { name: "weapon_smokegrenade", state: "active", type: "Grenade" } },
      },
      [victim]: { team: "T", name: "Bravo", observer_slot: 5, match_stats: { kills: 4 }, state: { health: 100 } },
    },
  };
  async function push(route = "gsi", body = packet) {
    const response = await fetch("http://127.0.0.1:" + service.port + "/" + route, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, await response.text());
  }
  async function phase(phaseName, roundState = "live") {
    packet.phase_countdowns.phase = phaseName;
    packet.round.phase = roundState;
    await push();
  }
  await push();
  await phase("live");
  packet.allplayers[attacker].match_stats.kills = 6;
  await push();
  const hooks = new Map();
  const entries = [null, attacker, victim];
  let delivery;
  const mirv = {
    events: {
      gameEvent: { on: (_name, callback) => hooks.set("event", callback) },
      clientFrameStageNotify: { on: (_name, callback) => hooks.set("frame", callback) },
    },
    async connect_async(url) {
      const socket = new WebSocket(url);
      t.after(() => socket.terminate());
      await once(socket, "open");
      return {
        in: { next: () => new Promise(resolve => socket.once("close", () => resolve(null))), drop() {} },
        out: { drop: () => socket.terminate(), send(payload) {
          delivery = new Promise((resolve, reject) => socket.send(payload, error => error ? reject(error) : resolve()));
          return delivery;
        } },
      };
    },
    getEntityFromIndex(index) {
      const id = entries[index];
      return id ? { isPlayerController: () => true, getSteamId: () => BigInt(id) } : null;
    },
    message() {},
  };
  vm.runInNewContext(buildBroadcastEventScript({ port: service.port, token }), { mirv });
  hooks.get("frame")({ curStage: 0, isBefore: true });
  hooks.get("event")({ name: "player_death", data: JSON.stringify({
    attacker: 0, userid: 1, assister: 65535, weapon: "ak47", headshot: true, penetrated: 1, thrusmoke: 1,
  }) });
  for (let attempt = 0; !delivery && attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    hooks.get("frame")({ curStage: 0, isBefore: true });
  }
  assert.ok(delivery, "the HLAE script must send its event through the loopback bridge");
  await delivery;
  await new Promise(resolve => setTimeout(resolve, 35));
  packet.allplayers[victim].match_stats.kills = 5;
  await push();
  packet.bomb = { state: "planted", position: "100,200,300", countdown: "35" };
  await phase("bomb");
  await phase("paused");
  await phase("paused");
  await phase("bomb");
  packet.round.win_team = "CT";
  packet.map.round = 5; // GSI may advance the index in the same packet as the result.
  packet.map.team_ct.score = 3;
  await phase("over", "over");
  await phase("over", "over");
  const state = await (await request("/api/lan/game")).json();
  assert.equal(state.connected, true);
  assert.equal(state.round, 5);
  assert.equal(state.match.map, "de_mirage");
  assert.equal(state.match.players[0].weapons[0].name, "smokegrenade");
  assert.equal(state.match.players[0].money, undefined);
  assert.equal(state.gsi, undefined);
  assert.equal(state.teams.CT.score, 3);
  assert.deepEqual(state.events.map(event => event.kind), [
    "round-end", "resume", "pause", "bomb", "kill", "kill", "round-start",
  ]);
  assert.deepEqual(state.events.filter(event => event.kind === "kill").map(event => event.text), [
    "Bravo 完成击杀", "Alpha 击杀 Bravo",
  ]);
  assert.equal(state.events.find(event => event.text === "Bravo 完成击杀").kill, undefined);
  assert.deepEqual(state.events.find(event => event.text === "Alpha 击杀 Bravo").kill, {
    attacker: { name: "Alpha", side: "CT" }, victim: { name: "Bravo", side: "T" }, assist: null,
    weapon: "ak47", flags: ["headshot", "wallbang", "throughSmoke"],
  });
  assert.equal(state.events[0].round, 5);
  await phase("freezetime", "freezetime");
  await phase("live");
  assert.equal((await (await request("/api/lan/game")).json()).events[0].text, "第 6 回合开始");
});
