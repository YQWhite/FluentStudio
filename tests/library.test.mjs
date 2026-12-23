import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  isSteamId,
  validateLibrary,
  importPlayers,
  resolveIdentity,
  applyTeam,
  bindRoster,
  syncRosterBindings,
} from "../shared/library.mjs";
import { defaults, merge } from "../shared/model.mjs";
import { startServer } from "../server/index.mjs";
const idA = "76561198000000001",
  idB = "76561198000000002";
const player = (steamId, name = "SAME") => ({
  steamId,
  name,
  realName: "",
  country: "",
  avatar: "",
});
test("SteamID64 stays a string, duplicate nicknames remain independent, duplicate IDs are rejected", () => {
  assert.equal(isSteamId(idA), true);
  assert.equal(isSteamId(Number(idA)), false);
  assert.equal(isSteamId("demo-1"), false);
  const library = validateLibrary({
    players: [player(idA), player(idB)],
    teams: [],
  });
  assert.equal(JSON.parse(JSON.stringify(library)).players[1].steamId, idB);
  assert.throws(() =>
    validateLibrary({
      players: [player(idA), player(idA, "Other")],
      teams: [],
    }),
  );
  const settings = merge(defaults, { library });
  assert.equal(
    resolveIdentity(settings, { id: idA, name: "GSI rename", team: "CT" }).name,
    "SAME",
  );
  assert.equal(
    resolveIdentity(
      { ...settings, players: { [idA]: { name: "MATCH ALIAS" } } },
      { id: idA, name: "GSI", team: "CT" },
    ).name,
    "MATCH ALIAS",
  );
});
test('side defaults replace only fallback images and remain classified as defaults', () => {
  const settings = merge(defaults, {focus:{defaultAvatarCT:'/uploads/ct.png',defaultAvatarT:'/uploads/t.png'}});
  const live = {id:idA,name:'Live',team:'CT'};
  assert.equal(resolveIdentity(settings, live).avatar, '/uploads/ct.png');
  assert.equal(resolveIdentity(settings, {...live,team:'T'}).avatar, '/uploads/t.png');
  assert.equal(resolveIdentity(settings, live).hasAvatar, false);
  assert.equal(resolveIdentity(settings, live).portrait, '');
  settings.library.players = [{...player(idA),avatar:'/uploads/profile.png',portrait:'/uploads/portrait.png'}];
  assert.equal(resolveIdentity(settings, live).avatar, '/uploads/profile.png');
  assert.equal(resolveIdentity(settings, live).portrait, '/uploads/portrait.png');
  assert.equal(resolveIdentity(settings, live).hasAvatar, true);
  settings.players[idA] = {avatar:'/uploads/match.png'};
  assert.equal(resolveIdentity(settings, live).avatar, '/uploads/match.png');
  settings.focus.defaultAvatarT = '';
  assert.equal(resolveIdentity(settings, {id:idB,name:'Other',team:'T'}).avatar, '/assets/logos/player_T_default.png');
});

test("GSI reimport keeps curated identity and roster links use IDs", () => {
  const library = {
    players: [player(idA, "Curated")],
    teams: [
      {
        id: "team-fixture",
        name: "FIXTURE",
        short: "FIX",
        color: "#123456",
        logo: "",
        roster: [idA],
      },
    ],
  };
  const result = importPlayers(library, [
    { id: idA, name: "Changed GSI" },
    { id: idB, name: "New" },
    { id: "demo-0", name: "Fake" },
  ]);
  assert.equal(result.added, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.library.players[0].name, "Curated");
  const applied = merge(
    defaults,
    applyTeam(result.library, "team-fixture", "A"),
  );
  assert.equal(applied.teams.A.side, "CT");
  assert.equal(applied.teams.A.series, 1);
  assert.deepEqual(applied.teams.A.roster, [idA]);
  assert.throws(() =>
    validateLibrary({
      ...library,
      teams: [{ ...library.teams[0], roster: [idB] }],
    }),
  );
});
test("library survives server restart; uploads remain local; apply keeps live state; demo cannot pollute real pool", async () => {
  const dir = fs.mkdtempSync(path.resolve(".local/library-test-"));
  let service = await startServer({ port: 32193, dataDir: dir });
  let base = `http://127.0.0.1:${service.port}`;
  const request = (route, data, method = "POST") =>
    fetch(`${base}/api/${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  try {
    const library = {
      players: [player(idA), player(idB)],
      teams: [
        {
          id: "team-fixture",
          name: "FIXTURE",
          short: "FIX",
          logo: "/assets/logos/g2.webp",
          color: "#aabbcc",
          roster: [idA, idB],
        },
      ],
    };
    assert.equal((await request("library", library, "PUT")).status, 200);
    await request("library/apply", { id: "team-fixture", slot: "A" });
    let settings = await (await fetch(`${base}/api/settings`)).json();
    assert.equal(settings.teams.A.side, "CT");
    assert.equal(settings.teams.A.series, 1);
    assert.deepEqual(settings.teams.A.roster, [idA, idB]);
    assert.equal(
      (
        await request(
          "library",
          { ...library, players: [...library.players, player(idA)] },
          "PUT",
        )
      ).status,
      400,
    );
    const image = fs.readFileSync("electron/icon.png").toString("base64");
    const upload = await (
      await request("assets", { data: `data:image/png;base64,${image}` })
    ).json();
    assert.match(upload.path, /^\/uploads\/[a-f0-9]+\.png$/);
    assert.equal((await fetch(`${base}${upload.path}`)).status, 200);
    await request("mode", { mode: "demo" });
    assert.equal((await request("library/import-current", {})).status, 409);
    await service.close();
    service = await startServer({ port: 32194, dataDir: dir });
    base = `http://127.0.0.1:${service.port}`;
    settings = await (await fetch(`${base}/api/settings`)).json();
    assert.equal(settings.library.players[0].steamId, idA);
    assert.equal(settings.library.teams[0].roster[1], idB);
    assert.equal((await fetch(`${base}${upload.path}`)).status, 200);
  } finally {
    await service.close();
  }
});

test("binding creates one reusable team; edits and deletions sync SteamID rosters without replacing event fields", () => {
  let settings = merge(defaults, {
    library: { players: [player(idA), player(idB)], teams: [] },
  });
  settings = merge(
    settings,
    bindRoster(settings, "A", [idB, idA], "team-bound"),
  );
  assert.equal(settings.library.teams.length, 1);
  assert.equal(settings.teams.A.poolId, "team-bound");
  assert.deepEqual(settings.teams.A.roster, [idB, idA]);
  assert.equal(settings.teams.A.side, "CT");
  assert.equal(settings.teams.A.series, defaults.teams.A.series);
  settings = merge(settings, applyTeam(settings.library, "team-bound", "B"));
  settings.teams.A.name = "EVENT NAME";
  settings = merge(settings, bindRoster(settings, "A", [idA], "team-unused"));
  assert.equal(settings.library.teams.length, 1);
  assert.deepEqual(settings.teams.B.roster, [idA]);
  assert.equal(settings.teams.A.name, "EVENT NAME");
  assert.equal(settings.teams.B.side, "T");
  for (const roster of [[idA, idA], ["76561198000000003"], undefined])
    assert.throws(() => bindRoster(settings, "A", roster, "team-invalid"));
  assert.throws(() => bindRoster(settings, "C", [], "team-invalid"));
  const library = structuredClone(settings.library);
  library.players = [];
  library.teams[0].roster = [];
  settings = merge(
    settings,
    syncRosterBindings(settings, validateLibrary(library)),
  );
  assert.deepEqual(settings.teams.A.roster, []);
  assert.deepEqual(settings.teams.B.roster, []);
  settings = merge(
    settings,
    syncRosterBindings(settings, { players: [], teams: [] }),
  );
  assert.equal(settings.teams.A.poolId, "");
  assert.equal(settings.teams.A.name, "EVENT NAME");
});
