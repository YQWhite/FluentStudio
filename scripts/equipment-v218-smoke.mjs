import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/equipment-v218-"));
const service = await startServer({ port: 32212, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const errors = [],
  report = {};
page.on("pageerror", (error) => errors.push(error.message));
const ids = Array.from({ length: 10 }, (_, i) =>
  String(76561198000000001n + BigInt(i)),
);
const gun = (name, type, active = false) => ({
  name: `weapon_${name}`,
  type,
  state: active ? "active" : "holstered",
  ammo_clip: 20,
  ammo_reserve: 60,
});
const grenade = (name, active = false, count = 1) => ({
  name: `weapon_${name}`,
  type: "Grenade",
  state: active ? "active" : "holstered",
  ammo_clip: count,
  ammo_reserve: 0,
});
const loadouts = [
  { knife: gun("knife", "Knife", true) },
  { pistol: gun("usp_silencer", "Pistol", true) },
  { rifle: gun("m4a1", "Rifle", true) },
  {
    rifle: gun("ak47", "Rifle", true),
    pistol: gun("glock", "Pistol"),
    he: grenade("hegrenade"),
    fire: grenade("molotov"),
    smoke: grenade("smokegrenade"),
    flash: grenade("flashbang"),
  },
  { pistol: gun("p250", "Pistol", true), smoke: grenade("smokegrenade") },
];
const packet = {
  provider: { appid: 730 },
  auth: {
    token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
  },
  map: {
    name: "de_mirage",
    phase: "live",
    round: 1,
    team_ct: { score: 1 },
    team_t: { score: 0 },
  },
  round: { phase: "live" },
  phase_countdowns: { phase: "timeout_t", phase_ends_in: 23 },
  player: { steamid: ids[0] },
  allplayers: Object.fromEntries(
    ids.map((id, i) => [
      id,
      {
        name: `PLAYER ${i + 1}`,
        team: i < 5 ? "CT" : "T",
        observer_slot: i,
        position: "0,0,0",
        forward: "1,0,0",
        state: {
          health: 100,
          armor: i % 5 < 2 ? 0 : 100,
          helmet: true,
          money: 1234,
        },
        weapons: structuredClone(loadouts[i % 5]),
      },
    ]),
  ),
};
const send = async () => {
  const response = await fetch(`${base}/gsi`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(packet),
  });
  assert.equal(response.status, 200, await response.text());
};
const firstRow = page.locator(`.player-row[data-steamid="${ids[0]}"]`);
const readGrenades = () =>
  firstRow.locator(".player-grenades > img").evaluateAll((images) =>
    images.map((img) => ({
      name: img.dataset.equipped,
      instance: img.dataset.instance,
      active: img.dataset.active === "true",
      opacity: Number(getComputedStyle(img).opacity),
    })),
  );
const waitHeld = async (instance) => {
  await page.waitForFunction(
    ({ id, instance }) => {
      const images = [
        ...document.querySelectorAll(
          `.player-row[data-steamid="${id}"] .player-grenades > img`,
        ),
      ];
      const active = images.filter((image) => image.dataset.active === "true");
      return instance === null
        ? active.length === 0
        : active.length === 1 && active[0].dataset.instance === instance;
    },
    { id: ids[0], instance },
  );
  await page.waitForFunction((id) => {
    const images = [
      ...document.querySelectorAll(
        `.player-row[data-steamid="${id}"] .player-grenades > img`,
      ),
    ];
    return images.every(
      (image) =>
        Math.abs(
          Number(getComputedStyle(image).opacity) -
            (image.dataset.active === "true" ? 1 : 0.58),
        ) < 0.01,
    );
  }, ids[0]);
  const images = await readGrenades();
  assert.equal(
    images.filter((img) => img.active).length,
    instance === null ? 0 : 1,
  );
  for (const image of images)
    assert.ok(
      Math.abs(image.opacity - (image.active ? 1 : 0.58)) < 0.01,
      JSON.stringify(images),
    );
  return images;
};
try {
  await send();
  await page.goto(`${base}/preview`);
  await page.locator(".equipment-row").first().waitFor();
  await page.waitForTimeout(650);
  report.pause = [];
  for (const scale of [1, 2]) {
    await page.setViewportSize({ width: 1920 * scale, height: 1080 * scale });
    await page.waitForTimeout(160);
    for (const side of ["left", "right"]) {
      const geometry = await page
        .locator(`.equipment-table.${side} .equipment-row`)
        .evaluateAll((rows) =>
          rows.map((row) => {
            const outer = row.getBoundingClientRect();
            const parts = [
              ".equipment-identity",
              ".equipment-armor",
              ".equipment-grenades",
              ".equipment-primary",
              ".equipment-secondary",
              ".equipment-money",
            ];
            return Object.fromEntries(
              parts.map((selector) => {
                const el = row.querySelector(selector),
                  box = el.getBoundingClientRect();
                return [
                  selector,
                  {
                    left: box.left - outer.left,
                    width: box.width,
                    right: box.right - outer.left,
                    images: el.querySelectorAll("img").length,
                  },
                ];
              }),
            );
          }),
        );
      for (const part of Object.keys(geometry[0]))
        for (const row of geometry) {
          assert.ok(Math.abs(row[part].left - geometry[0][part].left) < 0.1);
          assert.ok(Math.abs(row[part].width - geometry[0][part].width) < 0.1);
          assert.ok(
            row[part].left >= 0 && row[part].right <= 646 * scale + 0.1,
          );
        }
      assert.equal(geometry[0][".equipment-primary"].images, 0);
      assert.equal(geometry[1][".equipment-primary"].images, 0);
      assert.equal(geometry[1][".equipment-secondary"].images, 1);
      assert.equal(geometry[2][".equipment-secondary"].images, 0);
      const transforms = await page
        .locator(`.equipment-table.${side} .equipment-row`)
        .evaluateAll((rows) =>
          rows.flatMap((row) =>
            [...row.querySelectorAll("img, .equipment-armor > svg")].map(
              (image) => {
                const matrix = new DOMMatrix(getComputedStyle(image).transform);
                return {
                  gun: image.classList.contains("table-gun"),
                  a: matrix.a,
                  d: matrix.d,
                };
              },
            ),
          ),
        );
      assert.ok(transforms.some((image) => image.gun));
      for (const image of transforms) {
        assert.equal(image.a, side === "right" && image.gun ? -1 : 1);
        assert.equal(image.d, 1);
      }
      report.pause.push({ scale, side, geometry, transforms });
    }
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.screenshot({ path: "test-results/equipment-v218-pause.png" });
  packet.phase_countdowns = { phase: "live", phase_ends_in: 90 };
  const p = packet.allplayers[ids[0]];
  p.weapons = {
    he: grenade("hegrenade"),
    fire: grenade("incgrenade"),
    smoke: grenade("smokegrenade"),
    flash: grenade("flashbang"),
  };
  await send();
  await firstRow.waitFor();
  const transitions = await page
    .locator(".player-loadout .weapon-icon")
    .evaluateAll((images) =>
      images.map((image) => ({
        name: image.getAttribute("data-equipped"),
        duration: getComputedStyle(image).transitionDuration,
      })),
    );
  assert.ok(transitions.length > 4);
  assert.ok(
    transitions.every((image) =>
      image.duration.split(",").every((duration) => parseFloat(duration) === 0),
    ),
    "Held weapon/grenade highlighting must switch without a transition",
  );
  report.immediateHighlight = transitions;
  report.heldKinds = [];
  for (const name of ["he", "fire", "smoke", "flash"]) {
    for (const [key, weapon] of Object.entries(p.weapons))
      weapon.state = key === name ? "active" : "holstered";
    await send();
    report.heldKinds.push(await waitHeld(`${name}:0`));
  }
  p.weapons = {
    he: grenade("hegrenade"),
    smoke: grenade("smokegrenade"),
    weapon_4: grenade("flashbang"),
    weapon_5: grenade("flashbang", true),
  };
  await send();
  report.secondDistinctFlash = await waitHeld("weapon_5:0");
  p.weapons.weapon_4.state = "active";
  p.weapons.weapon_5.state = "holstered";
  await send();
  report.firstDistinctFlash = await waitHeld("weapon_4:0");
  p.weapons = {
    he: grenade("hegrenade"),
    smoke: grenade("smokegrenade"),
    counted: grenade("flashbang", true, 2),
  };
  await send();
  report.countedFirst = await waitHeld("counted:0");
  assert.equal(
    report.countedFirst.filter((img) => img.name === "flashbang").length,
    2,
  );
  p.weapons.counted = grenade("flashbang", false, 1);
  await send();
  await waitHeld(null);
  p.weapons.counted.state = "active";
  await send();
  report.countedSecond = await waitHeld("counted:1");
  packet.player.steamid = ids[1];
  await send();
  await waitHeld("counted:1");
  packet.player.steamid = ids[0];
  packet.map.round += 1;
  p.weapons.counted = grenade("flashbang", true, 2);
  await send();
  report.nextRound = await waitHeld("counted:0");
  await firstRow.screenshot({ path: "test-results/equipment-v218-held.png" });
  const state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(
    state.match.players[0].weapons.find((weapon) => weapon.name === "flashbang")
      .id,
    "counted",
  );
  assert.deepEqual(errors, []);
  report.errors = errors;
  fs.writeFileSync(
    "test-results/equipment-v218-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        fixedPauseSlots: true,
        resolutions: [1080, 2160],
        heldKinds: true,
        distinctFlashes: true,
        countedFlashes: true,
        roundReset: true,
        errors,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  await service.close();
}
