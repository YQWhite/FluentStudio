import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../server/index.mjs";

const ids = ["76561198000000001", "76561198000000002", "76561198000000003"];
const fixture = () => ({
  players: [
    {
      steamId: ids[0],
      name: "SAME",
      realName: "Curated real name",
      country: "CN",
      avatar: "/assets/logos/niko.webp",
      portrait: "/assets/logos/hunter.webp",
      cameraUrl: "https://vdo.ninja/?view=existing&password=keep",
      cameraEnabled: false,
      lastSeenName: "GSI renamed player",
    },
    {
      steamId: ids[1],
      name: "SAME",
      realName: "Second player",
      country: "US",
      avatar: "",
      portrait: "",
      cameraUrl: "",
      cameraEnabled: true,
    },
  ],
  teams: [
    {
      id: "team-customization",
      name: "CUSTOM TEAM",
      short: "CUSTOM",
      color: "#234567",
      logo: "/assets/logos/g2.webp",
      roster: [ids[1], ids[0]],
    },
  ],
});
async function withServer(run) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "fluent-customization-api-"),
  );
  let service = await startServer({ port: 0, dataDir: directory });
  let base = `http://127.0.0.1:${service.port}`;
  const request = (route, body, method = "POST") =>
    fetch(base + "/api/" + route, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const settings = async () => (await fetch(base + "/api/settings")).json();
  const canonical = fixture();
  assert.equal((await request("library", canonical, "PUT")).status, 200);
  assert.equal(
    (await request("library/apply", { id: canonical.teams[0].id, slot: "A" }))
      .status,
    200,
  );
  try {
    await run({
      request,
      settings,
      raw: (source) =>
        fetch(base + "/api/customization/player", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: source,
        }),
      gsi: async (packet) => {
        const config = await (await fetch(base + "/api/gsi-config")).text();
        const token = /"token" "([a-f0-9]+)"/.exec(config)[1];
        return fetch(base + "/gsi", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...packet,
            auth: { token },
            provider: { name: "customization-test" },
          }),
        });
      },
      restart: async () => {
        await service.close();
        service = await startServer({ port: 0, dataDir: directory });
        base = `http://127.0.0.1:${service.port}`;
      },
    });
  } finally {
    await service.close();
    const relative = path.relative(os.tmpdir(), directory);
    assert.ok(
      relative.startsWith("fluent-customization-api-") &&
        !relative.includes(path.sep),
    );
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("customization player patches one SteamID without replacing unrelated identity, camera or roster settings", async () =>
  withServer(async ({ request, settings, restart }) => {
    assert.equal(
      (
        await request(
          "settings",
          {
            players: {
              [ids[0]]: { name: "LEGACY NAME", avatar: "/uploads/legacy.png" },
              [ids[1]]: { name: "KEEP SECOND" },
            },
          },
          "PATCH",
        )
      ).status,
      200,
    );
    const before = await settings();
    const response = await request("customization/player", {
      steamId: ids[0],
      name: "CUSTOM DISPLAY",
      avatar: "/uploads/avatar.png",
    });
    assert.equal(response.status, 200);
    const canonical = await response.json();
    assert.ok(
      Array.isArray(canonical.players) && Array.isArray(canonical.teams),
      "response is the complete canonical library",
    );
    const expected = {
      ...before.library.players[0],
      name: "CUSTOM DISPLAY",
      avatar: "/uploads/avatar.png",
    };
    assert.deepEqual(canonical.players[0], expected);
    assert.deepEqual(
      canonical.players[1],
      before.library.players[1],
      "duplicate display names never conflate SteamIDs",
    );
    assert.deepEqual(canonical.teams, before.library.teams);
    let after = await settings();
    assert.deepEqual(after.library, canonical);
    assert.deepEqual(
      after.teams,
      before.teams,
      "event names, sides, series and linked roster remain intact",
    );
    assert.deepEqual(after.canvas, before.canvas);
    assert.ok(
      !after.players[ids[0]]?.name && !after.players[ids[0]]?.avatar,
      "explicit saved fields remove only their competing legacy overrides",
    );
    assert.deepEqual(
      after.players[ids[1]],
      before.players[ids[1]],
      "another player legacy override stays intact",
    );
    await restart();
    after = await settings();
    assert.deepEqual(
      after.library,
      canonical,
      "partial profile changes persist across restart",
    );
  }));

test("independent name, avatar and portrait patches merge at commit time instead of overwriting another editor", async () =>
  withServer(async ({ request, settings }) => {
    const before = await settings();
    const updates = [
      { steamId: ids[0], name: "CONCURRENT NAME" },
      { steamId: ids[0], avatar: "/uploads/concurrent-avatar.png" },
      { steamId: ids[0], portrait: "/uploads/concurrent-portrait.png" },
      { steamId: ids[1], name: "SECOND NAME" },
    ];
    const results = await Promise.all(
      updates.map(async (update) => {
        const response = await request("customization/player", update);
        assert.equal(response.status, 200);
        return response.json();
      }),
    );
    assert.ok(results.every((library) => library.players.length === 2));
    const after = await settings();
    assert.deepEqual(after.library.players[0], {
      ...before.library.players[0],
      name: "CONCURRENT NAME",
      avatar: "/uploads/concurrent-avatar.png",
      portrait: "/uploads/concurrent-portrait.png",
    });
    assert.equal(after.library.players[1].name, "SECOND NAME");
    assert.deepEqual(after.library.teams, before.library.teams);
    assert.deepEqual(after.teams, before.teams);
    const cleared = await request("customization/player", {
      steamId: ids[0],
      avatar: "",
      portrait: "",
    });
    assert.equal(cleared.status, 200);
    assert.equal(
      (await settings()).library.players[0].cameraUrl,
      before.library.players[0].cameraUrl,
    );
    assert.equal((await settings()).library.players[0].name, "CONCURRENT NAME");
    assert.equal((await settings()).library.players[0].avatar, "");
  }));

test("customization rejects invalid IDs, asset paths and unsupported fields without modifying the library", async () =>
  withServer(async ({ request, settings, raw }) => {
    const before = await settings();
    for (const body of [
      {},
      { steamId: ids[0] },
      { steamId: Number(ids[0]), name: "BAD" },
      { steamId: "demo-0", name: "BAD" },
      { steamId: "constructor", name: "BAD" },
      { steamId: ids[0], name: "" },
      { steamId: ids[0], name: "   " },
      { steamId: ids[0], name: "x".repeat(61) },
      { steamId: ids[0], name: {} },
      { steamId: ids[0], name: "BAD\u0000NAME" },
      { steamId: ids[0], name: "BAD\nNAME" },
      { steamId: ids[0], avatar: "https://external.example/a.png" },
      { steamId: ids[0], avatar: "/uploads/../private.png" },
      { steamId: ids[0], avatar: "/uploads/%2e%2e/private.png" },
      { steamId: ids[0], portrait: "javascript:alert(1)" },
      { steamId: ids[0], portrait: "data:image/png;base64,AAAA" },
      { steamId: ids[0], portrait: null },
      { steamId: ids[0], cameraUrl: "https://changed.example" },
      { steamId: ids[0], realName: "Overwrite" },
      { steamId: ids[0], country: "Overwrite" },
      { steamId: ids[0], cameraEnabled: true },
      { steamId: ids[0], roster: [] },
    ]) {
      const response = await request("customization/player", body);
      assert.equal(response.status, 400, JSON.stringify(body));
      assert.deepEqual((await settings()).library, before.library);
    }
    for (const source of [
      `{"steamId":"${ids[0]}","name":"BAD","__proto__":{"polluted":true}}`,
      `{"steamId":"${ids[0]}","name":"BAD","constructor":{"prototype":{"polluted":true}}}`,
      `{"steamId":"${ids[0]}","name":"BAD","prototype":{"polluted":true}}`,
    ]) {
      assert.equal((await raw(source)).status, 400);
      assert.deepEqual((await settings()).library, before.library);
      assert.equal({}.polluted, undefined);
    }
  }));

test("new customization profiles receive defaults and concurrent edits create only one SteamID entry", async () =>
  withServer(async ({ request, settings }) => {
    const responses = await Promise.all([
      request("customization/player", {
        steamId: ids[2],
        avatar: "/uploads/new-avatar.png",
      }),
      request("customization/player", {
        steamId: ids[2],
        portrait: "/uploads/new-portrait.png",
      }),
    ]);
    for (const response of responses) assert.equal(response.status, 200);
    const library = (await settings()).library;
    const entries = library.players.filter(
      (player) => player.steamId === ids[2],
    );
    assert.equal(entries.length, 1);
    assert.deepEqual(entries[0], {
      steamId: ids[2],
      name: ids[2],
      realName: "",
      country: "",
      avatar: "/uploads/new-avatar.png",
      portrait: "/uploads/new-portrait.png",
    });
    assert.deepEqual(library.teams, fixture().teams);
  }));

test("portrait-only edits preserve unrelated legacy name and avatar overrides", async () =>
  withServer(async ({ request, settings }) => {
    const legacy = { name: "LEGACY NAME", avatar: "/uploads/legacy.png" };
    assert.equal(
      (await request("settings", { players: { [ids[0]]: legacy } }, "PATCH"))
        .status,
      200,
    );
    assert.equal(
      (
        await request("customization/player", {
          steamId: ids[0],
          portrait: "/uploads/new-portrait.png",
        })
      ).status,
      200,
    );
    assert.deepEqual((await settings()).players[ids[0]], legacy);
    assert.equal(
      (await settings()).library.players[0].portrait,
      "/uploads/new-portrait.png",
    );
  }));

test("a new customized SteamID uses the live GSI name, while an explicit name remains authoritative", async () =>
  withServer(async ({ request, settings, gsi }) => {
    assert.equal(
      (
        await gsi({
          map: { name: "de_mirage", phase: "live" },
          allplayers: {
            [ids[2]]: {
              name: "LIVE DISPLAY",
              team: "CT",
              state: { health: 100 },
            },
          },
        })
      ).status,
      200,
    );
    const created = await request("customization/player", {
      steamId: ids[2],
      avatar: "/uploads/live-avatar.png",
    });
    assert.equal(created.status, 200);
    assert.equal(
      (await settings()).library.players.find(
        (player) => player.steamId === ids[2],
      ).name,
      "LIVE DISPLAY",
    );
    assert.equal(
      (
        await request("customization/player", {
          steamId: ids[2],
          name: "  CURATED NAME  ",
        })
      ).status,
      200,
    );
    assert.equal(
      (await settings()).library.players.find(
        (player) => player.steamId === ids[2],
      ).name,
      "CURATED NAME",
    );
    assert.equal(
      (
        await gsi({
          map: { name: "de_mirage", phase: "live" },
          allplayers: {
            [ids[2]]: {
              name: "LATE GSI RENAME",
              team: "CT",
              state: { health: 100 },
            },
          },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await request("customization/player", {
          steamId: ids[2],
          portrait: "/uploads/live-portrait.png",
        })
      ).status,
      200,
    );
    assert.equal(
      (await settings()).library.players.find(
        (player) => player.steamId === ids[2],
      ).name,
      "CURATED NAME",
    );
  }));
