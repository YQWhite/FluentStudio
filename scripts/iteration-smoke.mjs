import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../server/index.mjs";
import { demoFrame } from "../server/demo.mjs";
import { defaults } from "../shared/model.mjs";
import { resolveIdentity } from "../shared/library.mjs";

fs.mkdirSync(".local", { recursive: true });
fs.mkdirSync("test-results", { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(".local/iteration-ui-"));
const service = await startServer({ port: 32197, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const report = {},
  errors = [],
  failed = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`);
});
const request = async (
  route,
  body,
  method = body === undefined ? "GET" : "POST",
) => {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.ok(response.ok, `${route}: ${text}`);
  return text ? JSON.parse(text) : null;
};
const seed = demoFrame(0);
const ids = seed.players.map((_, i) => String(76561198000000001n + BigInt(i)));
const aliases = Object.fromEntries(
  seed.players.map((p, i) => [ids[i], resolveIdentity(defaults, p)]),
);
const packet = {
  provider: { appid: 730, steamid: ids[0] },
  auth: {
    token: fs.readFileSync(path.join(dataDir, "gsi-token"), "utf8").trim(),
  },
  map: {
    name: "de_mirage",
    round: 7,
    team_ct: { score: 4 },
    team_t: { score: 3 },
  },
  round: { phase: "live" },
  phase_countdowns: { phase: "live", phase_ends_in: 90 },
  player: { steamid: ids[2] },
  allplayers: Object.fromEntries(
    seed.players.map((p, i) => [
      ids[i],
      {
        name: p.name,
        team: p.team,
        observer_slot: p.slot,
        position: p.position.join(","),
        forward: p.forward.join(","),
        state: {
          health: 100,
          armor: 100,
          helmet: true,
          money: p.money,
          defusekit: p.defuse,
          round_kills: p.roundKills,
          round_totaldmg: p.damage,
        },
        match_stats: { kills: p.kills, deaths: p.deaths },
        weapons: Object.fromEntries(
          p.weapons.map((w, j) => [
            `weapon_${j}`,
            {
              name: `weapon_${w.name}`,
              type: w.type,
              state: w.active ? "active" : "holstered",
              ammo_clip: w.ammo,
              ammo_reserve: w.reserve,
            },
          ]),
        ),
      },
    ]),
  ),
  grenades: Object.fromEntries(
    seed.grenades.map((g) => [g.id, { ...g, position: g.position.join(",") }]),
  ),
};
const send = () => request("/gsi", packet);
const pause = (ms) => page.waitForTimeout(ms);
const row = (i) => page.locator(`.player-row[data-steamid="${ids[i]}"]`);
const inspectActionExit = async (action, kind = "defusing") => {
  await action.waitFor();
  const end = await action.evaluate((el) => {
    const animation = el.getAnimations()[0];
    if (!animation) throw new Error("Missing action exit animation");
    animation.pause();
    const icon = el.querySelector(".player-action-icon");
    const samples = [0, 0.5, 0.997].map((fraction) => {
      animation.currentTime =
        Number(animation.effect.getTiming().duration) * fraction;
      const box = icon.getBoundingClientRect();
      return {
        transform: getComputedStyle(el).transform,
        opacity:
          Number(getComputedStyle(el).opacity) *
          Number(getComputedStyle(icon).opacity),
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
      };
    });
    const box = icon.getBoundingClientRect();
    return {
      connected: el.isConnected,
      width: box.width,
      height: box.height,
      samples,
    };
  });
  assert.ok(end.connected, "Exit content must stay mounted until invisible");
  if (kind === "planting") {
    assert.ok(end.samples[0].opacity > 0.99);
    assert.ok(end.samples[1].opacity > 0 && end.samples[1].opacity < 1);
    assert.ok(end.samples[2].opacity < 0.02);
    for (const sample of end.samples) {
      assert.equal(sample.transform, "none", "Planting C4 must only fade");
      for (const key of ["x", "y", "width", "height"]) {
        assert.ok(Math.abs(sample[key] - end.samples[0][key]) < 0.1);
      }
    }
  } else {
    assert.ok(
      end.height <= 4 && end.width <= 5,
      `Action exit still visibly occupies the card: ${JSON.stringify(end)}`,
    );
  }
  return end;
};
let heartbeat;
const inside = (inner, outer, tolerance = 0.7) =>
  inner.x >= outer.x - tolerance &&
  inner.y >= outer.y - tolerance &&
  inner.x + inner.width <= outer.x + outer.width + tolerance &&
  inner.y + inner.height <= outer.y + outer.height + tolerance;
const healthBounds = async () => {
  const checks = await page
    .locator(".player-hp-value,.focus-hp")
    .evaluateAll((nodes) =>
      nodes.map((el) => {
        const r = el.getBoundingClientRect(),
          p = el.parentElement.getBoundingClientRect(),
          css = getComputedStyle(el),
          text = document.createRange();
        text.selectNodeContents(el);
        const glyph = text.getBoundingClientRect();
        return {
          text: el.textContent,
          box: { x: r.x, y: r.y, width: r.width, height: r.height },
          parent: { x: p.x, y: p.y, width: p.width, height: p.height },
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          sidebar: el.classList.contains("player-hp-value"),
          fontSize: parseFloat(css.fontSize),
          padding: [parseFloat(css.paddingLeft), parseFloat(css.paddingRight)],
          textGaps: [glyph.left - r.left, r.right - glyph.right],
          scale: r.height / el.offsetHeight,
        };
      }),
    );
  assert.equal(checks.length, 11);
  for (const check of checks) {
    assert.ok(
      inside(check.box, check.parent),
      `Health box escaped: ${JSON.stringify(check)}`,
    );
    assert.ok(
      check.scrollWidth <= check.clientWidth + 1,
      `Health digits clipped: ${JSON.stringify(check)}`,
    );
    if (check.sidebar) {
      assert.ok(check.fontSize <= 28);
      assert.ok(check.padding.every((value) => value >= 3));
      assert.ok(
        check.textGaps.every((value) => value >= check.scale * 2.8),
        `Health text needs space from its frame: ${JSON.stringify(check)}`,
      );
    }
  }
  return checks;
};
const paintedTextureDifference = async (
  withTexture,
  withoutTexture,
  filledWidth,
) =>
  page.evaluate(
    async ({ a, b, boundary }) => {
      const read = async (data) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return {
          data: ctx.getImageData(0, 0, c.width, c.height).data,
          width: c.width,
          height: c.height,
        };
      };
      const first = await read(a),
        last = await read(b);
      let filled = 0,
        empty = 0,
        filledTotal = 0,
        emptyTotal = 0;
      for (let y = 0; y < first.height; y++)
        for (let x = 0; x < first.width; x++) {
          const i = (y * first.width + x) * 4;
          const delta = Math.max(
            ...[0, 1, 2].map((k) =>
              Math.abs(first.data[i + k] - last.data[i + k]),
            ),
          );
          if (x < boundary - 2) {
            filledTotal++;
            if (delta > 4) filled++;
          } else if (x > boundary + 2) {
            emptyTotal++;
            if (delta > 4) empty++;
          }
        }
      return { filled: filled / filledTotal, empty: empty / emptyTotal };
    },
    {
      a: withTexture.toString("base64"),
      b: withoutTexture.toString("base64"),
      boundary: filledWidth,
    },
  );
try {
  await request(
    "/api/settings",
    { players: aliases, broadcast: { motion: "full" }, radar: { fps: 60 } },
    "PATCH",
  );
  await send();
  heartbeat = setInterval(() => {
    void send().catch((e) => errors.push(e.message));
  }, 100);
  await page.goto(`${base}/preview`);
  await page.waitForFunction(() => window.__radarStats?.fps > 0);
  await page.evaluate(() => document.fonts.ready);
  await pause(500);

  const baseline = await page
    .locator(".roster,.player-row,.player-fill")
    .evaluateAll((nodes) =>
      nodes.map((el) => getComputedStyle(el).backgroundColor),
    );
  await request(
    "/api/settings",
    { teams: { A: { color: "#e31b54" }, B: { color: "#19cfa4" } } },
    "PATCH",
  );
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".score-logo.a"))
        .backgroundColor === "rgb(227, 27, 84)",
  );
  assert.equal(
    await page
      .locator(".score-logo.b")
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(25, 207, 164)",
  );
  assert.deepEqual(
    await page
      .locator(".roster,.player-row,.player-fill")
      .evaluateAll((nodes) =>
        nodes.map((el) => getComputedStyle(el).backgroundColor),
      ),
    baseline,
    "Team accents must not recolor sidebars",
  );
  report.accentScope = true;
  const observedCard = await row(2).evaluate((el) => ({
    border: getComputedStyle(el, "::after").borderLeftWidth,
    glow: getComputedStyle(el, "::after").boxShadow,
    opacity: Number(getComputedStyle(el, "::after").opacity),
    transition: getComputedStyle(el, "::after").transitionProperty,
    duration: getComputedStyle(el, "::after").transitionDuration,
    background: getComputedStyle(el).backgroundColor,
  }));
  assert.ok(
    parseFloat(observedCard.border) >= 2,
    "Observed card needs a stronger colored border",
  );
  assert.notEqual(observedCard.glow, "none");
  assert.equal(observedCard.opacity, 1);
  assert.ok(observedCard.transition.includes("opacity"));
  assert.ok(parseFloat(observedCard.duration) >= 0.25);
  assert.equal(
    observedCard.background,
    await row(3).evaluate((el) => getComputedStyle(el).backgroundColor),
  );
  report.observedCard = observedCard;
  packet.player.steamid = ids[3];
  await send();
  await pause(100);
  const highlightMid = await Promise.all(
    [row(2), row(3)].map((locator) =>
      locator.evaluate((el) => Number(getComputedStyle(el, "::after").opacity)),
    ),
  );
  assert.ok(
    highlightMid.every((value) => value > 0 && value < 1),
    `Observed border must crossfade: ${highlightMid}`,
  );
  await pause(220);
  const highlightEnd = await Promise.all(
    [row(2), row(3)].map((locator) =>
      locator.evaluate((el) => Number(getComputedStyle(el, "::after").opacity)),
    ),
  );
  assert.deepEqual(highlightEnd, [0, 1]);
  packet.player.steamid = ids[2];
  await send();
  await pause(320);
  report.observedCard.fade = { mid: highlightMid, end: highlightEnd };
  report.health1080 = await healthBounds();
  await page.setViewportSize({ width: 3840, height: 2160 });
  await pause(250);
  report.health4k = await healthBounds();
  await page.screenshot({ path: "test-results/iteration-4k-numbers.png" });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await pause(250);

  packet.allplayers[ids[2]].state.health = 76;
  await send();
  const damage = row(2).locator(".damage-trail");
  await damage.waitFor();
  await pause(150);
  const firstDamage = await damage.evaluate((el) => ({
    opacity: Number(getComputedStyle(el).opacity),
    width: el.getBoundingClientRect().width,
  }));
  const focusTrail = await page
    .locator(".focus-bar>.damage-trail-layer")
    .boundingBox();
  const focusBar = await page.locator(".focus-bar").boundingBox();
  assert.equal(focusTrail.height, 32);
  assert.ok(inside(focusTrail, focusBar));
  await pause(500);
  const heldDamage = await damage.evaluate((el) => ({
    opacity: Number(getComputedStyle(el).opacity),
    width: el.getBoundingClientRect().width,
  }));
  assert.ok(
    Math.abs(firstDamage.opacity - heldDamage.opacity) < 0.03,
    "Damage red must have a visible hold period",
  );
  packet.allplayers[ids[2]].state.health = 52;
  await send();
  await pause(100);
  assert.equal(
    await damage.count(),
    1,
    "Consecutive damage must form one merged trail",
  );
  const mergedDamage = await damage.evaluate((el) => ({
    opacity: Number(getComputedStyle(el).opacity),
    width: el.getBoundingClientRect().width,
    position: el.style.getPropertyValue("--damage-position"),
  }));
  assert.ok(Math.abs(mergedDamage.width - 310 * 0.48) < 0.3);
  assert.equal(mergedDamage.position, "52%");
  assert.ok(
    mergedDamage.opacity >= heldDamage.opacity - 0.01,
    "New damage must restart the whole hold",
  );
  await pause(1200);
  const fadingDamage = await damage.evaluate((el) => ({
    opacity: Number(getComputedStyle(el).opacity),
    width: el.getBoundingClientRect().width,
  }));
  assert.ok(
    fadingDamage.opacity > 0.1 && fadingDamage.opacity < heldDamage.opacity,
  );
  assert.equal(mergedDamage.width, fadingDamage.width);
  await pause(400);
  assert.equal(
    await damage.count(),
    1,
    "The first hit's old expiry must not clear the merged trail",
  );
  await pause(700);
  assert.equal(await damage.count(), 0);
  report.damageHoldFade = {
    firstDamage,
    heldDamage,
    mergedDamage,
    fadingDamage,
    focusHeight: focusTrail.height,
  };

  packet.allplayers[ids[0]].state.health = 12;
  packet.allplayers[ids[1]].state.health = 95;
  await send();
  await pause(100);
  await page.evaluate(() => {
    const card = document.querySelector(".focus-card"),
      content = card.querySelector(".focus-content"),
      camera = card.querySelector(".focus-camera"),
      avatar = camera.querySelector("img"),
      bar = card.querySelector(".focus-bar"),
      nodes = [card, content, camera, avatar, bar];
    const capture = (window.__iterationFocusCapture = {
      nodes,
      frames: [],
      removed: [],
      active: true,
    });
    capture.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const removed of mutation.removedNodes) {
          if (
            nodes.some((node) => removed === node || removed.contains(node))
          ) {
            capture.removed.push(removed.nodeName);
          }
        }
      }
    });
    capture.observer.observe(card.parentElement, {
      childList: true,
      subtree: true,
    });
    const tick = () => {
      if (!capture.active) return;
      const current = [
        ".focus-card",
        ".focus-content",
        ".focus-camera",
        ".focus-camera img",
        ".focus-bar",
      ].map((selector) => document.querySelector(selector));
      capture.frames.push({
        sameNodes: current.every(
          (node, i) => node === nodes[i] && node?.isConnected,
        ),
        opacity: current.reduce(
          (alpha, node) => alpha * Number(getComputedStyle(node).opacity),
          1,
        ),
        entryAnimation: getComputedStyle(current[1]).animationName,
        avatarLoaded: current[3].complete && current[3].naturalWidth > 0,
        damage: current[4].querySelectorAll(".damage-trail").length,
        health: current[4].querySelector(".focus-hp").textContent,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (const index of [0, 1, 0, 1, 0]) {
    packet.player.steamid = ids[index];
    await send();
    await page.waitForFunction(
      (health) =>
        document.querySelector(".focus-hp")?.textContent === String(health),
      packet.allplayers[ids[index]].state.health,
    );
    await pause(90);
  }
  const focusSwitch = await page.evaluate(() => {
    const capture = window.__iterationFocusCapture;
    capture.active = false;
    capture.observer.disconnect();
    return { frames: capture.frames, removed: capture.removed };
  });
  assert.ok(focusSwitch.frames.length >= 8);
  assert.deepEqual(
    focusSwitch.removed,
    [],
    "Observer changes must preserve the focus card DOM",
  );
  for (const frame of focusSwitch.frames) {
    assert.ok(
      frame.sameNodes,
      "Observer changes must reuse the existing focus card elements",
    );
    assert.ok(
      frame.opacity > 0.99,
      "Switching observed player must not flash/fade the card",
    );
    assert.equal(frame.entryAnimation, "none");
    assert.ok(
      frame.avatarLoaded,
      "Observed portrait must remain loaded through each frame",
    );
    assert.equal(
      frame.damage,
      0,
      "Different player health must not create cross-player damage",
    );
  }
  packet.allplayers[ids[0]].state.health = 8;
  await send();
  await page.locator(".focus-bar .damage-trail").waitFor();
  const focusOwnDamage = await page
    .locator(".focus-bar .damage-trail")
    .evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      position: el.style.getPropertyValue("--damage-position"),
    }));
  assert.ok(Math.abs(focusOwnDamage.width - 296 * 0.04) < 0.3);
  assert.equal(focusOwnDamage.position, "8%");
  packet.player.steamid = ids[1];
  await send();
  await page.waitForFunction(
    () => document.querySelector(".focus-hp")?.textContent === "95",
  );
  assert.equal(await page.locator(".focus-bar .damage-trail").count(), 0);
  packet.allplayers[ids[0]].state.health = 100;
  packet.allplayers[ids[1]].state.health = 100;
  packet.player.steamid = ids[2];
  await send();
  await page.waitForFunction(
    () => document.querySelector(".focus-hp")?.textContent === "52",
  );
  assert.equal(await page.locator(".focus-bar .damage-trail").count(), 0);
  report.focusSwitchContinuity = { ...focusSwitch, ownDamage: focusOwnDamage };

  packet.allplayers[ids[4]].state.health = 0;
  await send();
  await pause(400);
  const deadTexture = await row(4).evaluate((el) => ({
    image: getComputedStyle(el, "::before").backgroundImage,
    content: getComputedStyle(el, "::before").content,
  }));
  assert.equal(deadTexture.image, "none");
  const withTexture = await row(2).screenshot();
  const filledWidth = (await row(2).locator(".player-fill").boundingBox())
    .width;
  const suppress = await page.addStyleTag({
    content:
      ".overlay-viewport .player-row>.player-fill::before{background:none!important}",
  });
  const withoutTexture = await row(2).screenshot();
  await suppress.evaluate((node) => node.remove());
  const textureDifference = await paintedTextureDifference(
    withTexture,
    withoutTexture,
    filledWidth,
  );
  assert.ok(
    textureDifference.filled > 0.003,
    `Expected visible texture in healthy fill: ${JSON.stringify(textureDifference)}`,
  );
  assert.ok(
    textureDifference.empty < 0.002,
    `Texture escaped into depleted health: ${JSON.stringify(textureDifference)}`,
  );
  report.textureClipping = { deadTexture, textureDifference };

  // Inventory selection follows slots, not whichever weapon is momentarily
  // active. Exercise a full row on both sides before testing its transitions.
  const inventoryPlayers = [0, seed.players.findIndex((p) => p.team === "T")];
  const inventoryOriginal = inventoryPlayers.map((i) => ({
    index: i,
    weapons: structuredClone(packet.allplayers[ids[i]].weapons),
    state: structuredClone(packet.allplayers[ids[i]].state),
  }));
  const inventory = (active = "ak47") =>
    Object.fromEntries(
      [
        ["flashbang", "Grenade"],
        ["smokegrenade", "Grenade"],
        ["ak47", "Rifle"],
        ["glock", "Pistol"],
        ["molotov", "Grenade"],
        ["hegrenade", "Grenade"],
        ["knife", "Knife"],
        ["c4", "C4"],
      ].map(([name, type], index) => [
        `weapon_${index}`,
        {
          name: `weapon_${name}`,
          type,
          state: name === active ? "active" : "holstered",
          ammo_clip: name === "ak47" ? 30 : 20,
          ammo_reserve: 90,
        },
      ]),
    );
  for (const index of inventoryPlayers) {
    packet.allplayers[ids[index]].weapons = inventory();
    Object.assign(packet.allplayers[ids[index]].state, {
      health: 100,
      armor: 100,
      helmet: true,
      defusekit: true,
    });
  }
  await send();
  await page.waitForFunction(
    (steamids) =>
      steamids.every(
        (id) =>
          document
            .querySelector(`.player-row[data-steamid="${id}"] .secondary`)
            ?.getAttribute("data-equipped") === "glock",
      ),
    inventoryPlayers.map((i) => ids[i]),
  );
  await pause(170);
  const fullInventory = [];
  const mainNodes = new Map();
  for (const index of inventoryPlayers) {
    mainNodes.set(index, await row(index).locator(".primary").elementHandle());
    const measured = await row(index).evaluate((el) => {
      const box = (node) => {
        const r = node.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      };
      const main = el.querySelector(".primary"),
        secondary = el.querySelector(".secondary"),
        grenades = [...el.querySelectorAll(".player-grenades .weapon-icon")],
        equipment = el.querySelector(".player-equipment"),
        equipmentIcons = [...equipment.children];
      return {
        side: el.closest(".roster").classList.contains("left")
          ? "left"
          : "right",
        row: box(el),
        loadout: box(el.querySelector(".player-loadout")),
        tools: box(el.querySelector(".player-tools")),
        main: {
          name: main.dataset.equipped,
          opacity: Number(getComputedStyle(main).opacity),
        },
        secondary: {
          name: secondary.dataset.equipped,
          opacity: Number(getComputedStyle(secondary).opacity),
          source: secondary.getAttribute("src"),
          ...box(secondary),
        },
        grenades: grenades.map((node) => ({
          name: node.dataset.equipped,
          ...box(node),
        })),
        equipment: box(equipment),
        equipmentIcons: equipmentIcons.map((node) => ({
          name: node.dataset.equipped || "armor",
          ...box(node),
        })),
        hp: box(el.querySelector(".player-hp-value")),
        kitsInTools: el.querySelectorAll(
          '.player-tools [data-equipped="defuser"]',
        ).length,
      };
    });
    assert.equal(measured.main.name, "ak47");
    assert.ok(measured.main.opacity > 0.99);
    assert.equal(measured.secondary.name, "glock");
    assert.equal(measured.secondary.width, 40);
    assert.match(
      measured.secondary.source,
      /\/assets\/marks\/weapons\/glock\.svg$/,
    );
    assert.ok(
      measured.secondary.opacity > 0.35 && measured.secondary.opacity < 0.8,
    );
    assert.deepEqual(
      measured.grenades.map((g) => g.name),
      ["hegrenade", "molotov", "smokegrenade", "flashbang"],
    );
    assert.deepEqual(
      measured.equipmentIcons.map((g) => g.name),
      ["c4", "defuser", "armor"],
    );
    assert.equal(measured.kitsInTools, 0);
    assert.ok(inside(measured.tools, measured.loadout));
    for (const icon of [...measured.grenades, measured.secondary]) {
      assert.ok(
        inside(icon, measured.tools),
        `Full lower inventory overflows: ${JSON.stringify(measured)}`,
      );
    }
    assert.ok(inside(measured.equipment, measured.row));
    assert.ok(measured.equipment.y >= measured.hp.y + measured.hp.height - 0.7);
    for (const icon of measured.equipmentIcons)
      assert.ok(inside(icon, measured.equipment));
    for (const tool of [...measured.grenades, measured.secondary]) {
      for (const equipment of measured.equipmentIcons) {
        const overlapX =
            Math.min(tool.x + tool.width, equipment.x + equipment.width) -
            Math.max(tool.x, equipment.x),
          overlapY =
            Math.min(tool.y + tool.height, equipment.y + equipment.height) -
            Math.max(tool.y, equipment.y);
        assert.ok(
          overlapX <= 0.6 || overlapY <= 0.6,
          `Sidearm/utility overlaps the equipment group: ${JSON.stringify({ tool, equipment })}`,
        );
      }
    }
    const byX = [...measured.equipmentIcons].sort((a, b) => a.x - b.x);
    for (let n = 1; n < byX.length; n++) {
      const gap = byX[n].x - (byX[n - 1].x + byX[n - 1].width);
      assert.ok(
        gap >= -0.5 && gap <= 3,
        `Equipment must remain adjacent: ${gap}`,
      );
    }
    if (measured.side === "left") {
      assert.ok(
        measured.secondary.x >=
          Math.max(...measured.grenades.map((g) => g.x + g.width)) - 0.5,
      );
      assert.ok(
        Math.max(...measured.grenades.map((g) => g.x + g.width)) <=
          measured.equipment.x + 0.7,
      );
    } else {
      assert.ok(
        measured.secondary.x + measured.secondary.width <=
          Math.min(...measured.grenades.map((g) => g.x)) + 0.5,
      );
      assert.ok(
        Math.min(...measured.grenades.map((g) => g.x)) >=
          measured.equipment.x + measured.equipment.width - 0.7,
      );
    }
    fullInventory.push(measured);
  }
  await page.screenshot({ path: "test-results/iteration-inventory.png" });
  const normalizedPistols = await page.evaluate(async () => {
    const measurements = [];
    for (const name of [
      "glock",
      "usp_silencer",
      "hkp2000",
      "p250",
      "deagle",
      "elite",
      "fiveseven",
      "tec9",
      "cz75a",
      "revolver",
    ]) {
      const response = await fetch(`/assets/marks/weapons/${name}.svg`);
      if (!response.ok) throw new Error(`Missing normalized pistol: ${name}`);
      const documentSvg = new DOMParser().parseFromString(
        await response.text(),
        "image/svg+xml",
      );
      const svg = document.importNode(documentSvg.documentElement, true);
      svg.style.cssText =
        "position:fixed;left:-1000px;top:-1000px;width:80px;height:32px;opacity:0;pointer-events:none";
      document.body.append(svg);
      const box = svg.getBBox();
      measurements.push({
        name,
        viewBox: svg.getAttribute("viewBox"),
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
      });
      svg.remove();
    }
    return measurements;
  });
  for (const pistol of normalizedPistols) {
    assert.equal(pistol.viewBox, "0 0 80 32");
    assert.ok(
      Math.abs(pistol.height - 26) < 0.15,
      `Pistol silhouettes need a consistent ink height: ${JSON.stringify(pistol)}`,
    );
    assert.ok(Math.abs(pistol.y - 3) < 0.15);
    assert.ok(Math.abs(pistol.x + pistol.width / 2 - 40) < 0.15);
    assert.ok(pistol.x >= 0 && pistol.x + pistol.width <= 80.15);
  }
  report.normalizedPistols = normalizedPistols;
  const selectionStates = [];
  for (const active of ["glock", "knife", "reload"]) {
    for (const index of inventoryPlayers) {
      packet.allplayers[ids[index]].weapons = inventory(active);
      if (active === "reload")
        packet.allplayers[ids[index]].weapons.weapon_2.state = "reloading";
    }
    await send();
    await pause(180);
    for (const index of inventoryPlayers) {
      const state = await row(index).evaluate((el) => ({
        main: el.querySelector(".primary")?.dataset.equipped,
        mainOpacity: Number(
          getComputedStyle(el.querySelector(".primary")).opacity,
        ),
        secondary: el.querySelector(".secondary")?.dataset.equipped,
        secondaryOpacity: Number(
          getComputedStyle(el.querySelector(".secondary")).opacity,
        ),
        knives: [...el.querySelectorAll(".player-loadout .weapon-icon")].filter(
          (node) => /knife|bayonet/.test(node.dataset.equipped),
        ).length,
      }));
      assert.equal(
        state.main,
        "ak47",
        "Sidearm/knife/reload must not replace the main gun",
      );
      assert.equal(state.secondary, "glock");
      assert.ok(state.mainOpacity > 0.35 && state.mainOpacity < 0.8);
      assert.ok(
        active === "glock"
          ? state.secondaryOpacity > 0.99
          : state.secondaryOpacity < 0.8,
      );
      assert.equal(state.knives, 0);
      assert.ok(
        await mainNodes.get(index).evaluate((node) => node.isConnected),
        "Changing held weapon or reloading must preserve the main gun node",
      );
      selectionStates.push({ active, index, ...state });
    }
  }
  for (const index of inventoryPlayers) {
    packet.allplayers[ids[index]].weapons = inventory("glock");
    delete packet.allplayers[ids[index]].weapons.weapon_2;
  }
  await send();
  await pause(180);
  for (const index of inventoryPlayers) {
    assert.equal(
      await row(index).locator(".primary").getAttribute("data-equipped"),
      "glock",
    );
    assert.equal(
      await row(index).locator(".secondary").count(),
      0,
      "Only sidearm must not be duplicated below",
    );
  }
  for (const index of inventoryPlayers) {
    packet.allplayers[ids[index]].weapons = {
      weapon_0: { name: "weapon_knife", type: "Knife", state: "active" },
    };
  }
  await send();
  await pause(150);
  for (const index of inventoryPlayers)
    assert.equal(await row(index).locator(".primary,.secondary").count(), 0);
  // Four legal slots may contain two flashes; sort before taking visible slots.
  for (const index of inventoryPlayers) {
    packet.allplayers[ids[index]].weapons = Object.fromEntries(
      [
        ["flashbang", "Grenade"],
        ["smokegrenade", "Grenade"],
        ["flashbang", "Grenade"],
        ["hegrenade", "Grenade"],
        ["decoy", "Grenade"],
      ].map(([name, type], n) => [
        `weapon_${n}`,
        { name: `weapon_${name}`, type, state: "holstered" },
      ]),
    );
  }
  await send();
  await pause(150);
  for (const index of inventoryPlayers) {
    assert.deepEqual(
      await row(index)
        .locator(".player-grenades .weapon-icon")
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.equipped)),
      ["hegrenade", "smokegrenade", "flashbang", "flashbang"],
    );
    packet.allplayers[ids[index]].state.health = 0;
  }
  await send();
  await pause(340);
  for (const index of inventoryPlayers)
    assert.equal(await row(index).locator(".player-equipment").count(), 0);
  for (const original of inventoryOriginal) {
    packet.allplayers[ids[original.index]].weapons = original.weapons;
    packet.allplayers[ids[original.index]].state = original.state;
  }
  await send();
  await pause(350);
  report.inventoryLayout = {
    fullInventory,
    selectionStates,
    sidearmFallback: true,
    knifeHidden: true,
    duplicateFlashSorted: true,
    deadEquipmentHidden: true,
  };

  packet.allplayers[ids[3]].state.smoked = 220;
  packet.allplayers[ids[3]].state.flashed = 0;
  await send();
  await row(3).locator(".player-smoke").waitFor();
  assert.equal(
    await row(3)
      .locator(".player-blind")
      .evaluate((el) => Number(getComputedStyle(el).opacity)),
    0,
  );
  assert.equal(
    await row(3)
      .locator(".player-smoke")
      .evaluate((el) => getComputedStyle(el).backgroundImage),
    "none",
  );
  const smoke = row(3).locator(".player-smoke");
  await smoke.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const plume = smoke.locator(".smoke-front");
  const smokeBefore = await plume.evaluate((el) => getComputedStyle(el).transform);
  await pause(300);
  const smokeAfter = await plume.evaluate((el) => getComputedStyle(el).transform);
  assert.notEqual(smokeBefore, smokeAfter);
  const readUtilityPaint = (el) => {
    const css = getComputedStyle(el), silhouette = el.querySelector("svg path").getBBox();
    return {
      origin: css.transformOrigin, bottom: css.bottom, height: el.offsetHeight, width: el.offsetWidth,
      bodyWidth: silhouette.width, bodyHeight: silhouette.height,
      fills: [...el.querySelectorAll("svg path")].map((path) => getComputedStyle(path).fill),
    };
  };
  const smokePaint = await smoke.evaluate(readUtilityPaint);
  assert.equal(smokePaint.origin, "88px 64px");
  assert.equal(smokePaint.bottom, "0px");
  assert.equal(smokePaint.width, 176);
  assert.equal(smokePaint.height, 64);
  assert.ok(smokePaint.bodyWidth >= 150 && smokePaint.bodyHeight >= 57);
  assert.deepEqual(smokePaint.fills, ["rgb(83, 107, 120)", "rgb(96, 123, 136)"]);
  const tUtilityIndex = seed.players.findIndex((p) => p.team === "T");
  packet.allplayers[ids[tUtilityIndex]].state.smoked = 220;
  await send();
  await row(tUtilityIndex).locator(".player-smoke").waitFor();
  const tSmokeFills = await row(tUtilityIndex)
    .locator(".player-smoke path")
    .evaluateAll((nodes) => nodes.map((el) => getComputedStyle(el).fill));
  assert.deepEqual(tSmokeFills, ["rgb(119, 110, 77)", "rgb(134, 125, 89)"]);
  packet.allplayers[ids[tUtilityIndex]].state.smoked = 0;
  const smokeNode = await row(3).locator(".player-smoke").elementHandle();
  packet.allplayers[ids[3]].state.smoked = 0;
  await send();
  await row(3).locator(".player-smoke.is-leaving").waitFor();
  assert.ok(
    await smokeNode.evaluate((el) => el.isConnected),
    "Smoke must stay mounted for its exit",
  );
  const smokeExitHeight = await smokeNode.evaluate(el => {
    const exit = el.getAnimations().find(animation => animation.animationName === "player-utility-close");
    exit.currentTime = exit.effect.getTiming().duration * .8;
    return el.getBoundingClientRect().height;
  });
  assert.ok(
    smokeExitHeight < 39,
    "Smoke must retract towards its bottom anchor",
  );
  await row(3).locator(".player-smoke").waitFor({ state: "detached" });
  packet.allplayers[ids[3]].state.burning = 255;
  await send();
  await row(3).locator(".player-fire").waitFor();
  const fire = row(3).locator(".player-fire");
  await fire.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const firePaint = await fire.evaluate(readUtilityPaint);
  assert.equal(firePaint.origin, "88px 56px");
  assert.equal(firePaint.bottom, "0px");
  assert.ok(firePaint.bodyWidth >= 150 && firePaint.bodyHeight >= 48 && firePaint.bodyHeight <= 56);
  assert.deepEqual(firePaint.fills.slice(0, 2), smokePaint.fills);
  const fragments = fire.locator(".player-fire-fragment");
  assert.equal(await fragments.count(), 3);
  const motion = () => fragments.evaluateAll((nodes) => nodes.map((el) => {
    const style = getComputedStyle(el);
    return { transform: style.transform, name: style.animationName, delay: style.animationDelay };
  }));
  const first = await motion();
  await pause(300);
  const second = await motion();
  assert.equal(new Set(first.map((value) => value.delay)).size, 3);
  assert.ok(first.every((value, i) => value.name === "player-fire-fragment-rise" && value.transform !== second[i].transform));
  await page.screenshot({ path: "test-results/iteration-sidebar-fire.png" });
  packet.allplayers[ids[3]].state.burning = 0;
  await send();
  await row(3).locator(".player-fire.is-leaving").waitFor();
  await row(3).locator(".player-fire").waitFor({ state: "detached" });
  packet.allplayers[ids[3]].state.flashed = 255;
  await send();
  await pause(200);
  const flashPeak = await row(3)
    .locator(".player-blind")
    .evaluate((el) => {
      const css = getComputedStyle(el),
        channels = css.backgroundColor.match(/[\d.]+/g).map(Number);
      return {
        opacity: Number(css.opacity),
        alpha: channels.length === 4 ? channels[3] : 1,
        duration: css.transitionDuration,
      };
    });
  assert.ok(
    flashPeak.opacity * flashPeak.alpha >= 0.65 &&
      flashPeak.opacity * flashPeak.alpha <= 0.7,
  );
  packet.allplayers[ids[3]].state.flashed = 0;
  await send();
  await row(3).locator('.player-blind[data-rising="false"]').waitFor();
  await page.waitForFunction(
    ({ id, peak }) => {
      const element = document.querySelector(
        `[data-steamid="${id}"] .player-blind`,
      );
      const opacity = element ? Number(getComputedStyle(element).opacity) : 0;
      return opacity > 0 && opacity < peak;
    },
    { id: ids[3], peak: flashPeak.opacity },
  );
  const flashFade = await row(3)
    .locator(".player-blind")
    .evaluate((el) => Number(getComputedStyle(el).opacity));
  assert.ok(flashFade > 0 && flashFade < flashPeak.opacity);
  await page.waitForFunction((id) => {
    const element = document.querySelector(
      `[data-steamid="${id}"] .player-blind`,
    );
    return element && Number(getComputedStyle(element).opacity) === 0;
  }, ids[3]);
  assert.equal(
    await row(3)
      .locator(".player-blind")
      .evaluate((el) => Number(getComputedStyle(el).opacity)),
    0,
  );
  report.smokeAndFlashDistinct = {
    smokePaint,
    smokeMotionPhases: [smokeBefore, smokeAfter],
    tSmokeFills,
    smokeExitHeight,
    firePaint,
    fireFragments: { first, second },
    flashPeak,
    flashFade,
  };

  packet.bomb = {
    state: "planting",
    countdown: 3.2,
    player: ids[6],
    position: seed.players[6].position.join(","),
  };
  await send();
  const arrival = page.locator(".bomb-arrival");
  await arrival.waitFor();
  const sidebarPlant = row(6).locator(".action-planting");
  await sidebarPlant.waitFor();
  const plantArrival = await sidebarPlant.evaluate((el) => {
    const animation = el.getAnimations()[0],
      elapsed = animation.currentTime,
      samples = [];
    animation.pause();
    for (const fraction of [0, 0.5, 1]) {
      animation.currentTime =
        Number(animation.effect.getTiming().duration) * fraction;
      const icon = el.querySelector(".player-action-icon"),
        box = icon.getBoundingClientRect();
      samples.push({
        transform: getComputedStyle(el).transform,
        opacity: Number(getComputedStyle(el).opacity),
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
      });
    }
    animation.currentTime = elapsed;
    animation.play();
    return {
      name: getComputedStyle(el).animationName,
      duration: getComputedStyle(el).animationDuration,
      pulse: getComputedStyle(document.querySelector(".bomb-pulse"))
        .animationName,
      sway: getComputedStyle(document.querySelector(".bomb-sway"))
        .animationName,
      samples,
    };
  });
  assert.notEqual(plantArrival.name, "none");
  assert.ok(parseFloat(plantArrival.duration) > 0);
  assert.equal(plantArrival.pulse, "none");
  assert.equal(plantArrival.sway, "none");
  assert.equal(plantArrival.samples[0].opacity, 0);
  assert.ok(
    plantArrival.samples[1].opacity > 0 && plantArrival.samples[1].opacity < 1,
  );
  assert.equal(plantArrival.samples[2].opacity, 1);
  for (const sample of plantArrival.samples) {
    assert.equal(sample.transform, "none");
    for (const key of ["x", "y", "width", "height"]) {
      assert.ok(Math.abs(sample[key] - plantArrival.samples[0][key]) < 0.1);
    }
  }
  await page.evaluate(() => {
    window.__iterationC4 = document.querySelector(".bomb-icon");
    window.__iterationArrival = document.querySelector(".bomb-arrival");
  });
  const entry = await arrival.evaluate((el) => {
    const animation = el.getAnimations()[0],
      effect = animation.effect;
    return {
      duration: effect.getTiming().duration,
      firstTransform: effect.getKeyframes()[0].transform,
    };
  });
  assert.equal(entry.duration, 1000);
  assert.equal(entry.firstTransform, "scale(1.3)");
  assert.equal(await page.locator(".bomb-icon .c4-key").count(), 12);
  const inspectC4Input = async (expected) => {
    await page.waitForFunction(
      (count) =>
        document
          .querySelector(".c4-input-progress")
          ?.getAttribute("data-filled-count") === String(count),
      expected,
    );
    const cells = await page.locator(".c4-input-cell").evaluateAll((nodes) =>
      nodes.map((el) => ({
        filled: el.getAttribute("data-filled") === "true",
        fill: getComputedStyle(el).fill,
        stroke: getComputedStyle(el).stroke,
        opacity: Number(getComputedStyle(el).opacity),
        width: el.getBBox().width,
        height: el.getBBox().height,
      })),
    );
    assert.equal(cells.length, 3);
    for (const [index, cell] of cells.entries()) {
      assert.equal(cell.filled, index < expected);
      assert.equal(cell.width, 8);
      assert.equal(cell.height, 8);
      assert.match(cell.stroke, /^rgb\(/);
      if (index < expected) {
        assert.match(
          cell.fill,
          /^rgb\(/,
          "Completed C4 input cell must actually be filled",
        );
        assert.ok(cell.opacity > 0.99);
      } else {
        assert.equal(cell.fill, "none");
        assert.ok(cell.opacity > 0 && cell.opacity < 0.6);
      }
    }
    return cells;
  };
  const c4InputProgress = [{ target: 0, cells: await inspectC4Input(0) }];
  const code = "7355608",
    observedCode = [];
  for (let i = 0; i < code.length; i++) {
    packet.bomb.countdown = 3.2 * (1 - (i + 0.15) / code.length);
    await send();
    await page.waitForFunction(
      (index) =>
        document.querySelector(".bomb-icon")?.getAttribute("data-code-step") ===
        String(index),
      i,
    );
    observedCode.push(
      await page.locator(".c4-key.is-pressed").getAttribute("data-digit"),
    );
    await pause(100);
  }
  assert.equal(observedCode.join(""), code);
  for (const [progress, filled] of [
    [0.4, 1],
    [0.75, 2],
    [1, 3],
  ]) {
    packet.bomb.countdown = 3.2 * (1 - progress);
    await send();
    c4InputProgress.push({
      target: progress,
      cells: await inspectC4Input(filled),
    });
  }
  assert.equal(await page.locator(".player-action-progress").count(), 0);
  await pause(350);
  assert.equal(
    await arrival.evaluate((el) => getComputedStyle(el).transform),
    "matrix(1, 0, 0, 1, 0, 0)",
  );
  report.c4 = { entry, observedCode, inputProgress: c4InputProgress };

  const preInstall = await page.locator(".bomb-icon").evaluate((el) => ({
    color: getComputedStyle(el).color,
    opacity: getComputedStyle(el).opacity,
  }));
  // A short missing component must not re-create the icon or replay its arrival.
  const plantingPacket = packet.bomb;
  delete packet.bomb;
  await send();
  await pause(70);
  assert.ok(
    await page.evaluate(
      () => window.__iterationC4 === document.querySelector(".bomb-icon"),
    ),
  );
  packet.bomb = { ...plantingPacket, state: "planted", countdown: 20 };
  packet.phase_countdowns = { phase: "bomb", phase_ends_in: 20 };
  const plantedDeadline = Date.now() + 20000;
  await send();
  await page.locator(".bomb-countdown").waitFor();
  const installedInput = await inspectC4Input(3);
  const plantExit = await inspectActionExit(
    row(6).locator(".action-planting.is-leaving"),
    "planting",
  );
  assert.ok(
    await page.evaluate(
      () =>
        window.__iterationC4 === document.querySelector(".bomb-icon") &&
        window.__iterationArrival === document.querySelector(".bomb-arrival"),
    ),
    "Installation must retain the same SVG and arrival element",
  );
  const installFrames = await page
    .locator(".bomb-icon")
    .evaluate(async (el) => {
      const frames = [];
      for (let i = 0; i < 12; i++) {
        await new Promise(requestAnimationFrame);
        const css = getComputedStyle(el),
          parent = getComputedStyle(el.closest(".bomb-symbol-c4"));
        frames.push({
          color: css.color,
          opacity: Number(css.opacity) * Number(parent.opacity),
          connected: el.isConnected,
        });
      }
      return frames;
    });
  assert.ok(
    installFrames.every((f) => f.connected && f.opacity > 0.99),
    "Planting-to-installed must never show an empty icon frame",
  );
  const previousGreen = Number(preInstall.color.match(/[\d.]+/g)[1]);
  assert.ok(
    installFrames.every(
      (f) => Number(f.color.match(/[\d.]+/g)[1]) <= previousGreen + 3,
    ),
    "Installed icon must not flash back towards white",
  );
  await row(6).locator(".action-planting").waitFor({ state: "detached" });
  const installedMotion = await page.locator(".bomb-pulse").evaluate((el) => ({
    duration: getComputedStyle(el).animationDuration,
    frames: el
      .getAnimations()[0]
      ?.effect.getKeyframes()
      .map((frame) => frame.transform),
    swayDuration: getComputedStyle(el.querySelector(".bomb-sway"))
      .animationDuration,
    swayFrames: el
      .querySelector(".bomb-sway")
      .getAnimations()[0]
      ?.effect.getKeyframes()
      .map((frame) => frame.transform),
  }));
  assert.equal(installedMotion.duration, "3s");
  assert.ok(installedMotion.frames.includes("scale(1.01)"));
  assert.equal(installedMotion.swayDuration, "5s");
  installedMotion.swaySamples = await page
    .locator(".bomb-sway")
    .evaluate((el) => {
      const animation = el.getAnimations()[0],
        elapsed = animation.currentTime;
      animation.pause();
      const samples = [
        0, 2000, 3900, 4100, 4200, 4300, 4400, 4500, 4800, 4999,
      ].map((time) => {
        animation.currentTime = time;
        const matrix = new DOMMatrix(getComputedStyle(el).transform);
        return {
          time,
          angle: (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI,
          x: matrix.m41,
        };
      });
      animation.currentTime = elapsed;
      animation.play();
      return samples;
    });
  assert.ok(
    installedMotion.swaySamples
      .slice(0, 3)
      .every((s) => Math.abs(s.angle) < 0.01),
  );
  assert.ok(installedMotion.swaySamples.some((s) => s.angle <= -5.9));
  assert.ok(installedMotion.swaySamples.some((s) => s.angle >= 5.9));
  assert.ok(
    installedMotion.swaySamples.every((s) => Math.abs(s.angle) <= 6.05),
  );
  assert.ok(installedMotion.swaySamples.some((s) => s.x <= -1.99));
  assert.ok(installedMotion.swaySamples.some((s) => s.x >= 1.99));
  assert.ok(
    installedMotion.swaySamples
      .filter((s) => s.time >= 4500)
      .every((s) => Math.abs(s.angle) < 0.01 && Math.abs(s.x) < 0.01),
  );
  await request("/api/settings", { broadcast: { motion: "off" } }, "PATCH");
  await pause(80);
  const bombMotionOff = await page
    .locator(".bomb-arrival,.bomb-pulse,.bomb-sway")
    .evaluateAll((nodes) =>
      nodes.map((el) => getComputedStyle(el).animationName),
    );
  assert.ok(bombMotionOff.every((name) => name === "none"));
  await request("/api/settings", { broadcast: { motion: "full" } }, "PATCH");
  report.installTransition = {
    preInstall,
    installFrames,
    installedMotion,
    installedInput,
    plantArrival,
    plantExit,
    bombMotionOff,
  };
  packet.bomb = {
    ...packet.bomb,
    state: "defusing",
    countdown: 5,
    player: ids[1],
  };
  packet.allplayers[ids[1]].state.defusekit = true;
  await send();
  await page.locator(".defuse-countdown").waitFor();
  const defuseSide = row(1).locator(".action-defusing");
  await defuseSide.waitFor();
  await pause(30);
  const defuseBlend = await page.locator(".bomb-symbols").evaluate((el) => ({
    c4: Number(getComputedStyle(el.querySelector(".bomb-symbol-c4")).opacity),
    pliers: Number(
      getComputedStyle(el.querySelector(".bomb-defuse-icon")).opacity,
    ),
  }));
  assert.ok(
    defuseBlend.c4 > 0 &&
      defuseBlend.c4 < 1 &&
      defuseBlend.pliers > 0 &&
      defuseBlend.pliers < 1,
    "C4 and pliers must crossfade",
  );
  await pause(270);
  const defuseStart = await page
    .locator(".bomb-defuse-icon")
    .evaluate((el) => ({
      opacity: Number(getComputedStyle(el).opacity),
      color: getComputedStyle(el).color,
      mask: getComputedStyle(el).maskImage,
    }));
  assert.equal(defuseStart.opacity, 1);
  assert.match(defuseStart.mask, /icon_defuse_default\.svg/);
  const defusingMotion = await page
    .locator(".bomb-pulse,.bomb-sway")
    .evaluateAll((nodes) =>
      nodes.map((el) => getComputedStyle(el).animationName),
    );
  assert.ok(defusingMotion.every((name) => name === "none"));
  packet.bomb.countdown = 2.5;
  await send();
  await pause(250);
  const defuseMiddle = await page
    .locator(".bomb-defuse-icon")
    .evaluate((el) => getComputedStyle(el).color);
  const middleGreen = Number(defuseMiddle.match(/[\d.]+/g)[1]);
  assert.ok(
    middleGreen > 100 && middleGreen < 200,
    "Pliers must gradually whiten with defuse progress",
  );
  const barGeometry = await page
    .locator(".bomb-countdown,.defuse-countdown")
    .evaluateAll((bars) =>
      bars.map((el) => {
        const r = el.getBoundingClientRect(),
          fill = el.firstElementChild,
          f = fill.getBoundingClientRect(),
          css = getComputedStyle(el);
        return {
          class: el.className,
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          fill: { x: f.x, y: f.y, width: f.width, height: f.height },
          background: css.backgroundColor,
          image: css.backgroundImage,
          origin: getComputedStyle(fill).transformOrigin,
          fillColor: getComputedStyle(fill).backgroundColor,
          sampledAt: Date.now(),
        };
      }),
    );
  const [red, blue] = barGeometry;
  assert.equal(barGeometry.length, 2);
  assert.ok(
    blue.y - (red.y + red.height) >= 3.9,
    "Blue must be below red with at least a four-pixel gap",
  );
  assert.equal(blue.fillColor, "rgb(23, 59, 196)");
  for (const bar of barGeometry) {
    assert.equal(bar.background, "rgba(0, 0, 0, 0)");
    assert.equal(bar.image, "none");
    assert.ok(Math.abs(parseFloat(bar.origin) - bar.width / 2) < 0.2);
    const expectedFraction =
      bar.class === "bomb-countdown"
        ? Math.max(0, (plantedDeadline - bar.sampledAt) / 40000)
        : 0.5;
    assert.ok(
      Math.abs(bar.fill.width / bar.width - expectedFraction) < 0.035,
      `${bar.class} must follow its independent deadline: ${JSON.stringify({ actual: bar.fill.width / bar.width, expectedFraction })}`,
    );
    assert.ok(
      Math.abs(
        bar.fill.x - bar.x - (bar.x + bar.width - bar.fill.x - bar.fill.width),
      ) < 0.7,
      `${bar.class} must shrink symmetrically`,
    );
  }
  await page.screenshot({ path: "test-results/iteration-defusing.png" });
  const transparent = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
  });
  await transparent.goto(`${base}/overlay?layer=hud`);
  await transparent.locator(".defuse-countdown").waitFor();
  await transparent.waitForTimeout(250);
  const alphaPng = await transparent.screenshot({
    path: "test-results/iteration-transparent-bars.png",
    omitBackground: true,
  });
  const outerAlpha = await transparent.evaluate(
    async ({ data, bars }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      return bars.flatMap((r) =>
        [r.x + 3, r.x + r.width - 3].map(
          (x) =>
            ctx.getImageData(
              Math.round(x),
              Math.round(r.y + r.height / 2),
              1,
              1,
            ).data[3],
        ),
      );
    },
    { data: alphaPng.toString("base64"), bars: barGeometry },
  );
  assert.deepEqual(outerAlpha, [0, 0, 0, 0]);
  await transparent.close();
  report.countdownBars = { barGeometry, outerAlpha };
  packet.bomb.countdown = 0.05;
  await send();
  await pause(250);
  const defuseEnd = await page
    .locator(".bomb-defuse-icon")
    .evaluate((el) => getComputedStyle(el).color);
  assert.ok(Number(defuseEnd.match(/[\d.]+/g)[1]) > 230);
  packet.bomb.countdown = 0;
  await send();
  await pause(120);
  assert.equal(
    await page.locator(".score-clock").getAttribute("data-bomb-state"),
    "defusing",
  );
  assert.equal(
    await page.locator(".bomb-symbols").getAttribute("data-defused"),
    "false",
  );
  packet.bomb = { ...packet.bomb, state: "planted", countdown: 18 };
  packet.phase_countdowns.phase_ends_in = 18;
  await send();
  await row(1).locator(".action-defusing.is-leaving").waitFor();
  assert.equal(
    await row(1)
      .locator('.player-action-icon[data-action-icon="defusing"]')
      .count(),
    1,
  );
  const defuseExit = await inspectActionExit(
    row(1).locator(".action-defusing.is-leaving"),
  );
  await pause(350);
  assert.equal(await row(1).locator(".action-defusing").count(), 0);
  const canceledDefuse = await page.locator(".bomb-symbols").evaluate((el) => ({
    c4: Number(getComputedStyle(el.querySelector(".bomb-symbol-c4")).opacity),
    pliers: Number(
      getComputedStyle(el.querySelector(".bomb-defuse-icon")).opacity,
    ),
    color: getComputedStyle(el.querySelector(".bomb-icon")).color,
    defused: el.getAttribute("data-defused"),
  }));
  assert.equal(canceledDefuse.c4, 1);
  assert.equal(canceledDefuse.pliers, 0);
  assert.equal(canceledDefuse.defused, "false");
  assert.ok(Number(canceledDefuse.color.match(/[\d.]+/g)[1]) < 50);
  assert.ok(
    await page.evaluate(
      () =>
        window.__iterationC4 === document.querySelector(".bomb-icon") &&
        window.__iterationArrival === document.querySelector(".bomb-arrival"),
    ),
  );
  report.defuseTransition = {
    defuseBlend,
    defuseStart,
    defuseMiddle,
    defuseEnd,
    canceledDefuse,
    defuseExit,
    defusingMotion,
  };

  // Only explicit GSI success latches a green tool; neither zero nor CT victory does.
  packet.round = { phase: "over", win_team: "CT" };
  packet.phase_countdowns = { phase: "over", phase_ends_in: 5 };
  await send();
  await pause(250);
  assert.equal(
    await page.locator(".scoreboard").getAttribute("data-defused"),
    "false",
  );
  assert.equal(await page.locator(".bomb-arrival").count(), 0);
  packet.round = { phase: "live" };
  packet.phase_countdowns = { phase: "bomb", phase_ends_in: 18 };
  packet.bomb = {
    ...packet.bomb,
    state: "defusing",
    countdown: 0.5,
    player: ids[1],
  };
  await send();
  await page.locator('.score-clock[data-bomb-state="defusing"]').waitFor();
  packet.bomb = { ...packet.bomb, state: "defused", countdown: 0 };
  await send();
  await page.locator('.score-clock[data-bomb-state="defused"]').waitFor();
  await pause(260);
  const successTool = await page.locator(".bomb-defuse-icon").elementHandle();
  const readSuccess = () =>
    successTool.evaluate((el) => ({
      connected: el.isConnected,
      color: getComputedStyle(el).color,
      opacity: Number(getComputedStyle(el).opacity),
      c4Opacity: Number(
        getComputedStyle(el.parentElement.querySelector(".bomb-symbol-c4"))
          .opacity,
      ),
      state: document
        .querySelector(".score-clock")
        .getAttribute("data-bomb-state"),
      bars: document.querySelectorAll(".bomb-countdown,.defuse-countdown")
        .length,
      motions: [...document.querySelectorAll(".bomb-pulse,.bomb-sway")].map(
        (node) => getComputedStyle(node).animationName,
      ),
    }));
  const successfulDefuse = [await readSuccess()];
  packet.round = { phase: "over", win_team: "CT" };
  packet.phase_countdowns = { phase: "over", phase_ends_in: 5 };
  await send();
  await pause(150);
  successfulDefuse.push(await readSuccess());
  delete packet.bomb;
  await send();
  await pause(2200);
  successfulDefuse.push(await readSuccess());
  for (const state of successfulDefuse) {
    assert.ok(
      state.connected,
      "Success tool must survive round-over and missing packets",
    );
    assert.equal(state.color, "rgb(112, 213, 139)");
    assert.equal(state.opacity, 1);
    assert.equal(state.c4Opacity, 0);
    assert.equal(state.state, "defused");
    assert.equal(state.bars, 0);
    assert.ok(state.motions.every((name) => name === "none"));
  }
  await page.screenshot({ path: "test-results/iteration-defused.png" });
  packet.map.round += 1;
  packet.round = { phase: "live" };
  packet.phase_countdowns = { phase: "live", phase_ends_in: 90 };
  packet.bomb = { state: "defused", countdown: 0 };
  await send();
  await pause(350);
  assert.equal(
    await page.locator(".bomb-arrival").count(),
    0,
    "A trailing previous-round defused packet must not relatch",
  );
  packet.bomb = { state: "planted", countdown: 18 };
  packet.phase_countdowns = { phase: "bomb", phase_ends_in: 18 };
  await send();
  await page.locator('.score-clock[data-bomb-state="planted"]').waitFor();
  packet.bomb = { state: "defused", countdown: 0 };
  await send();
  await page.locator('.score-clock[data-bomb-state="defused"]').waitFor();
  packet.phase_countdowns = { phase: "freezetime", phase_ends_in: 10 };
  await send();
  await pause(150);
  assert.equal(
    await page.locator(".bomb-arrival").count(),
    0,
    "Freezetime must reset success even before round number advances",
  );
  report.successfulDefuse = {
    samples: successfulDefuse,
    nextRoundCleared: true,
    freezetimeCleared: true,
    zeroAndCtWinDoNotInferSuccess: true,
  };

  delete packet.bomb;
  clearInterval(heartbeat);
  heartbeat = undefined;
  packet.phase_countdowns = { phase: "freezetime", phase_ends_in: 8.9 };
  await send();
  const freeze = page.locator('.score-clock[data-phase="freezetime"]');
  await freeze.waitFor();
  const fullFreeze = await freeze.evaluate((el) => ({
    parentAnimation: getComputedStyle(el).animationName,
    labelAnimation: getComputedStyle(el.querySelector("small")).animationName,
    digitAnimation: getComputedStyle(el.querySelector("strong")).animationName,
    duration: getComputedStyle(el.querySelector("strong")).animationDuration,
    iterations: getComputedStyle(el.querySelector("strong"))
      .animationIterationCount,
  }));
  assert.equal(fullFreeze.parentAnimation, "none");
  assert.equal(fullFreeze.labelAnimation, "none");
  assert.equal(fullFreeze.digitAnimation, "score-freeze-tick");
  assert.equal(fullFreeze.iterations, "1");
  assert.ok(
    parseFloat(fullFreeze.duration) > 0.1 &&
      parseFloat(fullFreeze.duration) < 0.3,
  );
  await pause(280);
  await freeze
    .locator("strong")
    .evaluate((el) => (window.__iterationFreezeDigit = el));
  await pause(250);
  const fixedDigit = await freeze.locator("strong").evaluate((el) => ({
    same: window.__iterationFreezeDigit === el,
    text: el.textContent,
    opacity: Number(getComputedStyle(el).opacity),
    running: el.getAnimations().filter((a) => a.playState === "running").length,
  }));
  assert.ok(fixedDigit.same);
  assert.equal(fixedDigit.text, "0:08");
  assert.equal(fixedDigit.running, 0);
  assert.equal(fixedDigit.opacity, 1);
  packet.phase_countdowns.phase_ends_in = 7.9;
  await send();
  await freeze.locator("strong").filter({ hasText: "0:07" }).waitFor();
  const changedDigit = await freeze.locator("strong").evaluate((el) => ({
    replaced: window.__iterationFreezeDigit !== el,
    elapsed: el.getAnimations()[0]?.currentTime,
    opacity: Number(getComputedStyle(el).opacity),
  }));
  assert.ok(
    changedDigit.replaced,
    "A changed second must trigger a fresh tick",
  );
  assert.ok(
    changedDigit.elapsed < 150,
    "The flash must start at replacement, rather than after a delay",
  );
  await request("/api/settings", { broadcast: { motion: "reduced" } }, "PATCH");
  await pause(150);
  const reducedFreeze = await freeze.evaluate((el) => ({
    parent: getComputedStyle(el).animationName,
    label: getComputedStyle(el.querySelector("small")).animationName,
    digit: getComputedStyle(el.querySelector("strong")).animationDuration,
    iterations: getComputedStyle(el.querySelector("strong"))
      .animationIterationCount,
  }));
  assert.equal(reducedFreeze.parent, "none");
  assert.equal(reducedFreeze.label, "none");
  assert.ok(
    parseFloat(reducedFreeze.digit) > 0.1 &&
      parseFloat(reducedFreeze.digit) < 0.3,
  );
  assert.equal(reducedFreeze.iterations, "1");
  await request("/api/settings", { broadcast: { motion: "off" } }, "PATCH");
  await pause(80);
  const offFreeze = await freeze
    .locator("strong")
    .evaluate((el) => getComputedStyle(el).animationName);
  assert.equal(offFreeze, "none");
  await request("/api/settings", { broadcast: { motion: "full" } }, "PATCH");
  heartbeat = setInterval(() => {
    void send().catch((e) => errors.push(e.message));
  }, 100);
  report.freezeTiming = {
    fullFreeze,
    fixedDigit,
    changedDigit,
    reducedFreeze,
    offFreeze,
  };

  await request("/api/settings", { visible: { killfeed: true } }, "PATCH");
  await request("/api/events", {
    id: "iteration-disabled-killfeed",
    attackerSteamId: ids[0],
    victimSteamId: ids[5],
    weapon: "ak47",
  });
  await pause(150);
  assert.equal(await page.locator(".killfeed").count(), 0);
  report.killfeedDisabled = true;
  await request(
    "/api/settings",
    {
      announcement: {
        visible: true,
        title: "MATCH UPDATE · 技术暂停",
        subtitle: "双方选手准备中 / PLAYERS ARE GETTING READY",
      },
    },
    "PATCH",
  );
  const notice = page.locator(".iem-announcement");
  await notice.waitFor();
  await pause(650);
  const announcement = await notice.evaluate((el) => {
    const brand = el
        .querySelector(".announcement-brand img")
        .getBoundingClientRect(),
      content = el
        .querySelector(".announcement-content")
        .getBoundingClientRect();
    return {
      centreOffset: brand.y + brand.height / 2 - content.y - content.height / 2,
      backgroundImage: getComputedStyle(el).backgroundImage,
    };
  });
  assert.ok(Math.abs(announcement.centreOffset) < 0.6);
  assert.match(announcement.backgroundImage, /iem-panel\.svg/);
  assert.equal(
    await notice.getByText("OFFICIAL BROADCAST", { exact: true }).count(),
    0,
  );
  await page.screenshot({ path: "test-results/iteration-announcement.png" });
  await request(
    "/api/settings",
    {
      announcement: { visible: false },
      players: {
        [ids[1]]: { name: "！？☒☒？！_SPECIAL_PLAYER_NAME_TOO_LONG" },
      },
    },
    "PATCH",
  );
  packet.round = { phase: "over", win_team: "CT" };
  packet.phase_countdowns = { phase: "over", phase_ends_in: 5 };
  packet.allplayers[ids[1]].state.round_kills = 5;
  packet.allplayers[ids[1]].state.round_totaldmg = 489;
  packet.map.team_ct.score = 5;
  await send();
  await page.locator(".show-impact").waitFor();
  await pause(550);
  const impact = await page.locator(".winner-impact-body").evaluate((body) => {
    const r = body.getBoundingClientRect(),
      centre = r.y + r.height / 2;
    return {
      parts: [...body.children].map((el) => {
        const b = el.getBoundingClientRect();
        return {
          class: el.className,
          centreOffset: b.y + b.height / 2 - centre,
          x: b.x,
          right: b.right,
          leftLimit: r.x,
          rightLimit: r.right,
        };
      }),
      name: body.querySelector(".impact-copy strong").textContent.trim(),
      nameOverflow: getComputedStyle(body.querySelector(".impact-copy strong"))
        .overflow,
      background: getComputedStyle(body.closest(".winner-panel"))
        .backgroundImage,
    };
  });
  for (const part of impact.parts) {
    assert.ok(Math.abs(part.centreOffset) < 0.6);
    assert.ok(
      part.x >= part.leftLimit - 0.6 && part.right <= part.rightLimit + 0.6,
    );
  }
  assert.equal(impact.name, "！？☒☒？！_SPECIAL_PLAYER_NAME_TOO_LONG");
  assert.equal(impact.nameOverflow, "hidden");
  assert.match(impact.background, /iem-panel\.svg/);
  await page.screenshot({ path: "test-results/iteration-round-impact.png" });
  report.panels = { announcement, impact };
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, []);
  report.errors = errors;
  report.failedRequests = failed;
  fs.writeFileSync(
    "test-results/iteration-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  clearInterval(heartbeat);
  await browser.close();
  await service.close();
}
