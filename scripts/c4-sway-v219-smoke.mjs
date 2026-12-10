import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";

const style = fs.readFileSync("src/styles/scoreboard-motion.css", "utf8");
const reference = JSON.parse(
  fs.readFileSync("shared/c4-reference.json", "utf8"),
);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 460, height: 220 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.setContent(
    `<style>body{margin:0;background:#10214d}.scoreboard{position:absolute;left:180px;top:60px}.bomb-pulse,.bomb-sway,.bomb-icon{display:block;width:60px;height:76px;color:#ed1420}${style}</style><div class="overlay-viewport" data-motion="full"><div class="scoreboard"><div class="score-clock" data-bomb-state="planted"><span class="bomb-pulse"><span class="bomb-sway"><svg class="bomb-icon" viewBox="${reference.viewBox.join(" ")}"><path fill="currentColor" d="${reference.path}"/></svg></span></span></div></div></div>`,
  );
  const report = await page.locator(".bomb-sway").evaluate((el) => {
    const animation = el.getAnimations()[0];
    if (!animation) throw new Error("Missing planted C4 sway");
    animation.pause();
    const duration = Number(animation.effect.getTiming().duration);
    const frames = animation.effect
      .getKeyframes()
      .map((frame) => ({
        offset: frame.computedOffset,
        transform: frame.transform,
      }));
    const samples = [];
    for (let time = 0; time <= 10000; time += 25) {
      animation.currentTime = time;
      const matrix = new DOMMatrix(getComputedStyle(el).transform);
      samples.push({
        time,
        x: matrix.m41,
        angle: (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI,
      });
    }
    const pulse = el.parentElement;
    const breathe = pulse.getAnimations()[0];
    animation.currentTime = 4100;
    return {
      duration,
      iterations:
        animation.effect.getTiming().iterations === Infinity
          ? "infinite"
          : animation.effect.getTiming().iterations,
      frames,
      samples,
      breatheDuration: Number(breathe.effect.getTiming().duration),
      breatheFrames: breathe.effect
        .getKeyframes()
        .map((frame) => frame.transform),
    };
  });
  assert.equal(
    report.duration,
    5000,
    "Trigger interval must remain five seconds",
  );
  assert.equal(report.iterations, "infinite");
  assert.equal(report.breatheDuration, 3000);
  assert.deepEqual(report.breatheFrames, [
    "scale(1)",
    "scale(1.01)",
    "scale(1)",
  ]);
  const neutral = (sample) =>
    Math.abs(sample.x) < 0.001 && Math.abs(sample.angle) < 0.001;
  const first = report.samples.filter((sample) => sample.time <= 5000);
  const before = first.filter((sample) => sample.time <= 4000);
  const after = first.filter((sample) => sample.time >= 4500);
  assert.ok(
    before.every(neutral),
    "Keep the original first trigger at four seconds",
  );
  assert.ok(
    after.every(neutral),
    "The faster burst must finish at 4.5 s and rest until the next cycle",
  );
  const active = first.filter((sample) => !neutral(sample));
  assert.ok(active.length > 0);
  assert.ok(active.every((sample) => sample.time > 4000 && sample.time < 4500));
  const minAngle = Math.min(...active.map((sample) => sample.angle));
  const maxAngle = Math.max(...active.map((sample) => sample.angle));
  assert.ok(minAngle < -5.99 && maxAngle > 5.99);
  assert.ok(Math.min(...active.map((sample) => sample.x)) <= -2);
  assert.ok(Math.max(...active.map((sample) => sample.x)) >= 2);
  for (const time of [4000, 4100, 4200, 4300, 4400, 4500]) {
    const a = report.samples.find((sample) => sample.time === time);
    const b = report.samples.find((sample) => sample.time === time + 5000);
    assert.ok(
      Math.abs(a.x - b.x) < 0.001 && Math.abs(a.angle - b.angle) < 0.001,
      "Successive bursts must be exactly five seconds apart",
    );
  }
  report.summary = {
    triggerInterval: 5000,
    firstStart: 4000,
    burstEnd: 4500,
    burstDuration: 500,
    minAngle,
    maxAngle,
    minX: Math.min(...active.map((sample) => sample.x)),
    maxX: Math.max(...active.map((sample) => sample.x)),
  };
  await page.screenshot({ path: "test-results/c4-sway-v219-peak.png" });
  report.inactive = [];
  for (const state of ["planting", "defusing", "defused"]) {
    await page
      .locator(".score-clock")
      .evaluate((el, next) => el.setAttribute("data-bomb-state", next), state);
    const motion = await page
      .locator(".bomb-sway")
      .evaluate((el) => ({
        state: el.closest(".score-clock").getAttribute("data-bomb-state"),
        sway: getComputedStyle(el).animationName,
        breathe: getComputedStyle(el.parentElement).animationName,
      }));
    assert.equal(motion.sway, "none");
    assert.equal(motion.breathe, "none");
    report.inactive.push(motion);
  }
  await page
    .locator(".score-clock")
    .evaluate((el) => el.setAttribute("data-bomb-state", "planted"));
  await page
    .locator(".overlay-viewport")
    .evaluate((el) => el.setAttribute("data-motion", "off"));
  report.off = await page
    .locator(".bomb-sway")
    .evaluate((el) => ({
      sway: getComputedStyle(el).animationName,
      breathe: getComputedStyle(el.parentElement).animationName,
    }));
  assert.equal(report.off.sway, "none");
  assert.equal(report.off.breathe, "none");
  assert.deepEqual(errors, []);
  report.errors = errors;
  fs.mkdirSync("test-results", { recursive: true });
  fs.writeFileSync(
    "test-results/c4-sway-v219-report.json",
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        ...report.summary,
        breatheDuration: report.breatheDuration,
        inactive: report.inactive,
        off: report.off,
        errors,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
