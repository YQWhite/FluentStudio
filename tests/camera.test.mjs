import test from "node:test";
import assert from "node:assert/strict";
import { cameraUrl, cameraEmbedUrl } from "../shared/camera.mjs";
import {
  validateLibrary,
  resolveIdentity,
  importPlayers,
} from "../shared/library.mjs";
import { defaults, merge } from "../shared/model.mjs";
const ids = ["76561198000000001", "76561198000000002"];
const player = (steamId, camera) => ({
  steamId,
  name: "SAME",
  realName: "",
  country: "",
  avatar: "",
  ...(camera ? { cameraUrl: camera } : {}),
});

test("camera view links accept HTTP(S), preserve query values and reject executable or sender protocols", () => {
  const link = "https://camera.example/watch?view=one&password=A%2BB#camera";
  assert.equal(cameraUrl(`  ${link}  `), link);
  assert.equal(cameraUrl(undefined), "");
  assert.equal(cameraUrl("   "), "");
  for (const value of [
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///C:/test",
    "rtmp://host/cam",
    "rtsp://host/cam",
    "not a url",
    123,
    "https://" + "a".repeat(4096),
  ])
    assert.throws(() => cameraUrl(value));
  assert.equal(cameraEmbedUrl(link), link);
  const view = new URL(
    cameraEmbedUrl("https://vdo.ninja/?view=one&password=A%2BB"),
  );
  assert.equal(view.searchParams.get("view"), "one");
  assert.equal(view.searchParams.get("password"), "A+B");
  assert.equal(view.searchParams.get("cleanoutput"), "1");
  assert.equal(view.searchParams.get("noaudio"), "1");
  assert.equal(view.searchParams.get("cover"), "1");
  assert.equal(view.searchParams.get("scale"), "100");
  assert.equal(view.searchParams.get("videobitrate"), "4000");
  const explicit = new URL(
    cameraEmbedUrl(
      "https://vdo.ninja/?view=one&cleanoutput=false&noaudio=false&cover=false&scale=50&bitrate=2000",
    ),
  );
  assert.equal(explicit.searchParams.get("cleanoutput"), "false");
  assert.equal(explicit.searchParams.get("noaudio"), "false");
  assert.equal(explicit.searchParams.get("cover"), "false");
  assert.equal(explicit.searchParams.get("scale"), "50");
  assert.equal(explicit.searchParams.get("bitrate"), "2000");
  assert.equal(explicit.searchParams.has("videobitrate"), false);
  for (const resolution of ["viewwidth", "vw", "viewheight", "vh"])
    assert.equal(
      new URL(
        cameraEmbedUrl(`https://vdo.ninja/?view=one&${resolution}=720`),
      ).searchParams.has("scale"),
      false,
    );
});

test("camera configuration remains optional and is bound to SteamID rather than name or observation slot", () => {
  const legacy = { players: [player(ids[0])], teams: [] };
  assert.deepEqual(validateLibrary(legacy), legacy);
  const library = validateLibrary({
    players: [
      player(ids[0], "http://camera.test/a"),
      player(ids[1], "http://camera.test/b"),
    ],
    teams: [],
  });
  const settings = merge(defaults, {
    library,
    players: { [ids[0]]: { name: "MATCH ALIAS" } },
  });
  assert.equal(
    resolveIdentity(settings, { id: ids[0], name: "SAME", slot: 9, team: "T" })
      .cameraUrl,
    "http://camera.test/a",
  );
  assert.equal(
    resolveIdentity(settings, { id: ids[1], name: "SAME", slot: 0, team: "CT" })
      .cameraUrl,
    "http://camera.test/b",
  );
  assert.equal(
    resolveIdentity(settings, { id: "demo-0", name: "SAME", team: "CT" })
      .cameraUrl,
    "",
  );
  settings.library.players[0].cameraEnabled = false;
  assert.equal(
    resolveIdentity(settings, { id: ids[0], name: "SAME", team: "CT" })
      .cameraUrl,
    "",
  );
  const reimported = importPlayers(
    library,
    ids.map((id) => ({ id, name: "NEW GSI NAME" })),
  );
  assert.equal(reimported.library.players[1].cameraUrl, "http://camera.test/b");
  assert.equal(reimported.library.players[0].name, "SAME");
  assert.throws(() =>
    validateLibrary({
      players: [{ ...player(ids[0]), cameraUrl: "javascript:alert(1)" }],
      teams: [],
    }),
  );
  assert.throws(() =>
    validateLibrary({
      players: [{ ...player(ids[0]), cameraEnabled: "yes" }],
      teams: [],
    }),
  );
});
