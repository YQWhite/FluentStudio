import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startServer } from "../server/index.mjs";

const artifacts = path.resolve("test-results", "map-veto-scene");
fs.mkdirSync(artifacts, { recursive: true });
const dataDir = fs.mkdtempSync(path.resolve(artifacts, "session-"));
const service = await startServer({ port: 0, dataDir });
const base = `http://127.0.0.1:${service.port}`;
const screenshot = path.join(artifacts, "map-veto-1080p.png");
let browser;
const errors = [];
async function settings(patch) {
  const res = await fetch(
    `${base}/api/settings`,
    patch && {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}
const row = (map, pickerKey, extra = {}) => ({
  map,
  pickerKey,
  picker: "",
  score: "",
  state: "next",
  ...extra,
});
try {
  await settings({
    event: "NEO MASTERS",
    stage: "PLAYOFFS · QUARTERFINAL",
    mapScoreSync: false,
    broadcast: { motion: "full" },
    teams: {
      A: {
        name: "Team Falcons",
        short: "FLCN",
        color: "#11bd89",
        logo: "/assets/logos/falcons.webp",
      },
      B: {
        name: "G2 Esports",
        short: "G2",
        color: "#f48b76",
        logo: "/assets/logos/g2.webp",
      },
    },
    veto: [
      row("Mirage", "A", { action: "ban" }),
      row("Nuke", "B", { action: "ban" }),
      row("Inferno", "A", { score: "13 : 10", state: "complete" }),
      row("Dust2", "B", { score: "8 : 10", state: "live" }),
      row("Ancient", "A", { action: "ban" }),
      row("Cache", "B", { action: "ban" }),
      row("Anubis", "decider"),
    ],
  });
  browser = await chromium.launch();
  const studio = await browser.newPage({
    viewport: { width: 1680, height: 1050 },
  });
  const output = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    reducedMotion: "reduce",
  });
  for (const page of [studio, output])
    page.on("pageerror", (error) => errors.push(error.message));
  await Promise.all([studio.goto(base), output.goto(`${base}/overlay`)]);
  const gameMaps = output.locator(".veto-item");
  await output.locator('.veto-item[data-map="anubis"]').waitFor();
  assert.deepEqual(
    await gameMaps.evaluateAll((items) =>
      items.map((item) => item.dataset.map),
    ),
    ["inferno", "dust2", "anubis"],
  );
  assert.match(await gameMaps.nth(1).innerText(), /10 : 8/);

  await studio
    .getByRole("button", { name: "地图 BP 展示", exact: true })
    .click();
  const scene = output.locator(".bp-scene");
  const cards = scene.locator(".bp-card");
  await cards.last().waitFor();
  assert.equal((await settings()).broadcast.scene, "veto");
  assert.deepEqual(
    await cards.evaluateAll((items) =>
      items.map((item) => item.dataset.action),
    ),
    ["ban", "ban", "pick", "pick", "ban", "ban", "decider"],
  );
  assert.equal(
    await scene.locator(".bp-team-name").first().textContent(),
    "Team Falcons",
  );
  assert.equal(await cards.nth(1).locator(".bp-score").count(), 0);
  const cacheCover = scene.locator('.bp-card[data-map="cache"][data-cover="photo"] .bp-cover');
  assert.equal(await cacheCover.getAttribute("src"), "/assets/maps/cache-1.jpg");
  assert.equal(await cards.nth(3).locator(".bp-score").textContent(), "10 : 8");
  await output.waitForFunction(() =>
    [...document.querySelectorAll(".bp-scene img")].every(
      (img) => img.complete && img.naturalWidth > 0,
    ),
  );
  await output.evaluate(() => document.fonts.ready);
  const bounds = await cards.evaluateAll((items) =>
    items.map((item) => item.getBoundingClientRect().toJSON()),
  );
  for (const [i, rect] of bounds.entries()) {
    assert.ok(rect.width > 225 && rect.height > 680 && rect.right <= 1850);
    if (i > 0) assert.ok(rect.left > bounds[i - 1].right);
  }
  assert.equal(await scene.locator(".bp-backdrop").textContent(), "");
  assert.equal(await scene.locator(".bp-flow-sheet").count(), 2);
  assert.ok(await scene.locator(".bp-heading h1, .bp-flow-sheet").evaluateAll((elements) =>
    elements.every((element) => element.getAnimations().length === 0),
  ));
  await output.screenshot({ path: screenshot });

  const motion = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  motion.on("pageerror", (error) => errors.push(error.message));
  await motion.goto(base + "/overlay?layer=announcement");
  const heading = motion.locator(".bp-heading h1");
  const headingState = () => heading.evaluate((element) => {
    const { opacity, clipPath } = getComputedStyle(element);
    return { animations: element.getAnimations().length, opacity, clipPath };
  });
  assert.deepEqual(await headingState(), { animations: 0, opacity: "1", clipPath: "none" });
  assert.equal(await heading.textContent(), "MAP VETO");
  assert.equal(await motion.locator(".bp-backdrop").textContent(), "");
  const sheets = motion.locator(".bp-flow-sheet");
  await sheets.first().waitFor();
  const flow = await sheets.evaluateAll((elements) => elements.map((element) => {
    const animation = element.getAnimations().find((item) => item.animationName === "bp-flow-cross");
    const { delay, duration } = animation.effect.getTiming();
    const parent = element.parentElement.getBoundingClientRect();
    animation.pause();
    const samples = [0.001, 0.25, 0.5, 0.75, 0.999].map((progress) => {
      animation.currentTime = delay + duration * (1 + progress);
      const rect = element.getBoundingClientRect();
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
      return { x: (rect.left + rect.width / 2 - parent.left) / parent.width,
        y: (rect.top + rect.height / 2 - parent.top) / parent.height,
        translationOnly: matrix.a === 1 && matrix.b === 0 && matrix.c === 0 && matrix.d === 1 };
    });
    animation.play();
    const style = getComputedStyle(element);
    return { delay, duration, samples, blur: style.filter, colors: style.backgroundImage };
  }));
  assert.equal(flow.length, 2);
  assert.ok(Math.abs(flow[0].delay - flow[1].delay) >= flow[0].duration / 3);
  for (const { duration, samples, blur, colors } of flow) {
    assert.ok(duration >= 40000 && colors.startsWith("conic-gradient") && blur.startsWith("blur"));
    assert.ok(samples.every((sample, index) => sample.translationOnly && (!index || sample.x > samples[index - 1].x)), JSON.stringify(samples));
    assert.ok(samples[0].x < 0 && samples[2].x > 0.45 && samples[2].x < 0.55 && samples[4].x > 1);
    assert.ok(Math.abs(samples[0].y - samples[4].y) >= 0.3);
  }
  assert.deepEqual(await headingState(), { animations: 0, opacity: "1", clipPath: "none" });
  const initialCanvas = (await settings()).canvas;
  await settings({ broadcast: { motion: "off" } });
  await motion.waitForFunction(() =>
    document.querySelector('.overlay-viewport[data-motion="off"]') &&
    Array.from(document.querySelectorAll(".bp-flow-sheet")).every((sheet) => sheet.getAnimations().length === 0),
  );
  assert.equal(await motion.locator(".bp-backdrop").textContent(), "");
  await motion.close();

  const legacyTextId = "bp.backdrop.ghost";
  const normalized = await settings({ canvas: { ...initialCanvas, nodes: { ...initialCanvas.nodes,
    [legacyTextId]: { text: "OLD BACKDROP TEXT" },
    "bp.backdrop.liquid": { asset: "/assets/maps/cache-1.jpg" },
  }, groups: [
    { id: "old-text", name: "Old text", nodes: [legacyTextId] },
    { id: "old-backdrop", name: "Backdrop", nodes: [legacyTextId, "bp.backdrop.liquid"] },
  ] }, broadcast: { motion: "full" } });
  assert.equal(Object.hasOwn(normalized.canvas.nodes, legacyTextId), false);
  assert.deepEqual(normalized.canvas.groups, [{ id: "old-backdrop", name: "Backdrop", nodes: ["bp.backdrop.liquid"] }]);
  const customBackdrop = scene.locator('.bp-liquid[data-canvas-asset="true"]');
  await customBackdrop.waitFor();
  assert.match(await customBackdrop.evaluate((element) => getComputedStyle(element, "::after").backgroundImage), /cache-1\.jpg/);
  await settings({ canvas: initialCanvas });
  await customBackdrop.waitFor({ state: "detached" });

  await studio.getByText("换图与地图 BP", { exact: true }).click();
  await studio
    .getByLabel("地图 6 选择方", { exact: true })
    .selectOption("ban-A");
  await output.waitForFunction(
    () =>
      document.querySelector('.bp-card[data-map="cache"] .bp-picker')
        ?.textContent === "FLCN",
  );
  await settings({ teams: { A: { name: "Falcons Academy", short: "FCA" } } });
  await output.waitForFunction(
    () =>
      document.querySelector(".bp-team-name")?.textContent ===
        "Falcons Academy" &&
      document.querySelector('.bp-card[data-map="cache"] .bp-picker')
        ?.textContent === "FCA",
  );

  await studio.getByLabel("地图 6 选择方", { exact: true }).selectOption("A");
  await scene.locator('[data-map="cache"][data-action="pick"]').waitFor();
  await studio.getByRole("button", { name: "比赛 HUD", exact: true }).click();
  await output.locator('.veto-item[data-map="cache"]').waitFor();
  assert.deepEqual(
    await gameMaps.evaluateAll((items) => items.map((item) => item.dataset.map)),
    ["inferno", "dust2", "cache", "anubis"],
  );
  await studio.getByRole("button", { name: /画布编辑/ }).click();
  await studio.getByLabel("预览场景").selectOption("veto");
  const preview = studio.frameLocator('iframe[title="画布实时预览"]');
  const title = preview.locator('[data-ui-node="bp.heading.title"]');
  await title.waitFor();
  await preview.locator('[data-ui-node="bp.card7.cover"]').waitFor();
  assert.equal((await settings()).broadcast.scene, "game");
  const titleLayer = studio.locator(
    '[data-layer-id="bp.heading.title"] .canvas-layer-name',
  );
  await studio
    .getByRole("textbox", { name: "搜索图层" })
    .fill("bp.heading.title");
  await titleLayer.click();
  const properties = studio.getByRole("tab", { name: "属性", exact: true });
  if ((await properties.getAttribute("aria-selected")) !== "true")
    await properties.click();
  await studio.getByRole("spinbutton", { name: "相对父层 X 百分比" }).fill("8");
  await studio
    .getByRole("textbox", { name: "自定义文字", exact: true })
    .fill("MAP DRAFT");
  await preview
    .locator(
      '[data-ui-node="bp.heading.title"][data-canvas-rendered="MAP DRAFT"]',
    )
    .waitFor();
  await studio.getByRole("button", { name: "保存 UI", exact: true }).click();
  await studio.getByText("已保存", { exact: true }).waitFor();
  const saved = await settings();
  assert.equal(saved.broadcast.scene, "game");
  assert.equal(saved.canvas.nodes["bp.heading.title"].x, 0.08);
  await settings({ broadcast: { scene: "veto" } });
  await output
    .locator(
      '[data-ui-node="bp.heading.title"][data-canvas-rendered="MAP DRAFT"]',
    )
    .waitFor();
  await output.reload();
  await output.locator('[data-ui-node="bp.heading.title"][data-canvas-rendered="MAP DRAFT"]').waitFor();
  const split = await browser.newPage();
  await split.goto(`${base}/overlay?layer=radar`);
  await split.locator(".overlay-stage").waitFor();
  assert.equal(await split.locator(".bp-scene").count(), 0);
  assert.deepEqual(errors, []);
  console.log(`BP scene smoke passed; ${screenshot}`);
} finally {
  await browser?.close();
  await service.close();
}
