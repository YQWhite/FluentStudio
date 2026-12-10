import test from "node:test";
import assert from "node:assert/strict";
import {
  validateLibrary,
  resolveIdentity,
  importPlayers,
} from "../shared/library.mjs";
import { defaults, merge } from "../shared/model.mjs";
const id = "76561198000000001";
const player = {
  steamId: id,
  name: "PLAYER",
  realName: "",
  country: "",
  avatar: "/uploads/avatar.png",
  portrait: "/uploads/portrait.png",
};
test("half-body portraits are independent from avatars, persist on reimport, and bind to SteamID", () => {
  const library = validateLibrary({ players: [player], teams: [] });
  const settings = merge(defaults, { library });
  const identity = resolveIdentity(settings, {
    id,
    name: "OTHER NAME",
    team: "CT",
    slot: 9,
  });
  assert.equal(identity.avatar, "/uploads/avatar.png");
  assert.equal(identity.portrait, "/uploads/portrait.png");
  assert.equal(
    importPlayers(library, [{ id, name: "NEW NAME" }]).library.players[0]
      .portrait,
    "/uploads/portrait.png",
  );
  assert.equal(
    resolveIdentity(settings, {
      id: "76561198000000002",
      name: "PLAYER",
      team: "CT",
    }).portrait,
    "",
  );
});
test("portrait validates local image paths while legacy profiles remain accepted", () => {
  for (const portrait of [
    "https://external.example/p.png",
    "/uploads/../secret.png",
    "data:image/png;base64,abc",
    42,
  ])
    assert.throws(() =>
      validateLibrary({ players: [{ ...player, portrait }], teams: [] }),
    );
  const { portrait, ...legacy } = player;
  assert.deepEqual(
    validateLibrary({ players: [legacy], teams: [] }).players[0],
    legacy,
  );
});
