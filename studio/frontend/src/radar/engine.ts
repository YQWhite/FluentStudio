import maps from "../../shared/maps.json";
import { project } from "../../shared/radar-math.mjs";
import { RadarMotion, grenadeKind, radarSleepMs, updateDisplayFrameMs } from "../../shared/radar-motion.mjs";
import {
  GrenadeDetonations,
  UtilityClock,
} from "../../shared/radar-utility.mjs";
import type { Grenade, Match, Player, Settings, Side, Vec } from "../types";
import { EffectFrames, EFFECT_FRAME_COUNT, EFFECT_FRAME_MS } from "./effects";
import { drawSymbol } from "./symbols";
import { PlayerMarkers } from "./markers";
import { resolveBombCarrier } from "../../shared/bomb-carrier.mjs";
type Surface = HTMLCanvasElement | OffscreenCanvas;
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const metadata = maps as Record<string, any>;
const UTILITY_EXIT_MS = 300;
const PLAYER_DISC_DIAMETER = 48;
const ICON_REFERENCE_SIZE = 35;
const HELD_UTILITY_COLOR = "#ffe17c";
const smoothScale = (value: number) => {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
};

export type StandaloneRadarOptions = {
  playerSize: number;
  iconSize: number;
  highlightHeldUtility: boolean;
  showTrajectories: boolean;
};

function utilitySymbol(name: string) {
  const type = name.toLowerCase().replace(/^weapon_/, "");
  if (["incendiary", "incgrenade", "incendiarygrenade"].includes(type))
    return "incgrenade";
  if (type === "decoy" || type === "decoygrenade") return "decoy";
  if (type === "tagrenade" || type === "tacticalawarenessgrenade") return "tagrenade";
  const kind = grenadeKind(type);
  return kind === "unknown" || kind === "fire" ? null : kind;
}

function heldUtility(player: Player) {
  const active = player.weapons?.find((weapon) => weapon.active);
  return active ? utilitySymbol(active.name) : null;
}

export function bombCarrierId(frame: Match): string | null {
  return resolveBombCarrier(frame);
}

export class RadarEngine {
  canvas: Surface;
  ctx: Context;
  frame: Match | null = null;
  settings: Settings | null = null;
  standalone?: StandaloneRadarOptions;
  cssSide = 0;
  mapImage: ImageBitmap | null = null;
  mapName = "";
  crop = { x: 0, y: 0, size: 1024 };
  loadedMap = "";
  mapError = false;
  disposed = false;
  suspended = false;
  seq = 0;
  effects = new EffectFrames();
  markers = new PlayerMarkers();
  motion = new RadarMotion();
  utilityClock = new UtilityClock();
  detonations = new GrenadeDetonations();
  ownerSides = new Map<string, Side>();
  shockwaves: { position: Vec; born: number; side: Side | null }[] = [];
  recentEffects = new Map<
    string,
    {
      grenade: Grenade;
      seen: number;
      side: Side | null;
      instance: number;
      endsAt: number | null;
      goneAt: number | null;
      exitFrom: number;
    }
  >();
  timer: ReturnType<typeof setTimeout> | undefined;
  animationFrame: number | undefined;
  stats = { fps: 0, drawMs: 0, mode: "", effects: 0 };
  frames = 0;
  time = performance.now();
  constructor(canvas: Surface) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: true }) as Context;
  }
  // 切图时立即释放旧底图。只接收仍对应当前地图的加载结果，并关闭已过期的位图。
  async loadMap(name: string) {
    this.mapName = name;
    const seq = ++this.seq;
    this.mapImage?.close();
    this.mapImage = null;
    this.mapError = false;
    if (!Object.hasOwn(metadata, name)) {
      this.mapError = true;
      return;
    }
    try {
      const response = await fetch(`/assets/logos/radars/${name}/radar.png`);
      if (!response.ok) throw new Error("Missing map");
      const bitmap = await createImageBitmap(await response.blob());
      if (this.disposed || seq !== this.seq) {
        bitmap.close();
        return;
      }
      this.mapImage = bitmap;
      this.loadedMap = name;
      // Remove padding once per map. Projection and world-space radii use exactly the same crop.
      const probe =
          typeof OffscreenCanvas !== "undefined"
            ? new OffscreenCanvas(1024, 1024)
            : Object.assign(document.createElement("canvas"), {
                width: 1024,
                height: 1024,
              }),
        context = probe.getContext("2d", { willReadFrequently: true }) as Context;
      context.drawImage(bitmap, 0, 0, 1024, 1024);
      const pixels = context.getImageData(0, 0, 1024, 1024).data;
      let left = 1024,
        right = 0,
        top = 1024,
        bottom = 0;
      for (let y = 0; y < 1024; y += 2)
        for (let x = 0; x < 1024; x += 2) {
          const i = (y * 1024 + x) * 4;
          if (
            pixels[i + 3] > 40 &&
            Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > 35
          ) {
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
      if (right > left && bottom > top) {
        const size = Math.min(1024, Math.max(right - left, bottom - top) + 12);
        this.crop = { x: Math.max(0, left - 6), y: Math.max(0, top - 6), size };
      }
    } catch {
      if (seq === this.seq) this.mapError = true;
    }
  }
  // 用同一接收时刻推进位置插值和道具计时。地图或回合变更时清理用于退场的显示状态。
  update(frame: Match) {
    const now = performance.now();
    if (this.frame?.map !== frame.map || this.frame?.round !== frame.round) {
      this.recentEffects.clear();
      this.ownerSides.clear();
      this.shockwaves = [];
    }
    for (const player of frame.players)
      if (player.teamKnown !== false)
        this.ownerSides.set(player.id, player.team);
    while (this.ownerSides.size > 64)
      this.ownerSides.delete(this.ownerSides.keys().next().value!);
    this.motion.push(frame, now);
    this.utilityClock.push(frame, now);
    if (this.utilityClock.roundInactive) this.recentEffects.clear();
    this.shockwaves = this.shockwaves.filter((wave) => now - wave.born < 450);
    const combat =
      ["live", "bomb", "defuse"].includes(frame.phase) &&
      frame.roundState !== "over";
    if (!combat) this.shockwaves = [];
    for (const event of this.detonations.push(frame, now)) {
      this.shockwaves.push({
        position: event.position as Vec,
        born: now,
        side:
          this.ownerSides.get(event.owner) ||
          this.utilityClock.identities.get(event.id)?.side ||
          null,
      });
    }
    if (this.shockwaves.length > 12)
      this.shockwaves.splice(0, this.shockwaves.length - 12);
    const eligible = frame.grenades.filter((g) =>
      this.utilityClock.liveIds.has(g.id),
    );
    const live = new Set(eligible.map((g) => g.id));
    for (const [id, effect] of this.recentEffects) {
      if (!live.has(id)) {
        const kind = grenadeKind(effect.grenade.type);
        const cloud =
          kind === "fire" ||
          (kind === "smoke" && effect.grenade.effecttime > 0);
        if (!cloud) {
          this.recentEffects.delete(id);
          continue;
        }
        const remaining =
          effect.endsAt === null ? Infinity : effect.endsAt - now;
        if (remaining <= 0 || this.settings?.broadcast.motion === "off") {
          this.recentEffects.delete(id);
          continue;
        }
        if (effect.goneAt === null) {
          effect.goneAt = now;
          effect.exitFrom =
            Math.min(1, 0.35 + (now - effect.seen) / 450) *
            smoothScale(remaining / UTILITY_EXIT_MS);
        }
        if (now - effect.goneAt >= UTILITY_EXIT_MS)
          this.recentEffects.delete(id);
      }
    }
    for (const incoming of eligible.slice(0, 40)) {
      const identity = this.utilityClock.identities.get(incoming.id);
      const grenade = {
        ...incoming,
        owner: identity?.owner || incoming.owner,
        lifetime: identity?.lifetime ?? incoming.lifetime,
        effecttime: identity?.effecttime ?? incoming.effecttime,
      };
      if (
        ["frag", "flashbang"].includes(grenadeKind(grenade.type)) &&
        this.detonations.suppressed(grenade.id)
      ) {
        this.recentEffects.delete(grenade.id);
        continue;
      }
      const old = this.recentEffects.get(grenade.id);
      this.recentEffects.set(grenade.id, {
        grenade,
        side: identity?.side || null,
        instance: identity?.instance ?? 0,
        endsAt: this.utilityClock.entries.get(grenade.id)?.endsAt ?? null,
        goneAt: null,
        exitFrom: 1,
        seen:
          old &&
          old.instance === identity?.instance &&
          grenadeKind(old.grenade.type) === grenadeKind(grenade.type) &&
          !(
            grenadeKind(grenade.type) === "smoke" &&
            old.grenade.effecttime <= 0 &&
            grenade.effecttime > 0
          )
            ? old.seen
            : now,
      });
    }
    // Bound presentation state even during rapid projectile turnover.
    while (this.recentEffects.size > 64)
      this.recentEffects.delete(this.recentEffects.keys().next().value!);
    this.frame = frame;
    if (frame.map !== this.mapName) void this.loadMap(frame.map);
  }
  resize(size: number, cssSide = size) {
    this.cssSide = cssSide;
    if (this.canvas.width !== size) this.canvas.width = size;
    if (this.canvas.height !== size) this.canvas.height = size;
  }
  // 绘制优先随浏览器帧调度，无可用 rAF 时使用定时器。暂停期间重置帧率统计窗口，恢复时从当前时刻排帧。
  start(report: (s: typeof this.stats) => void, onFrame?: () => void) {
    let nextDraw = 0;
    let frameMs = 16.7;
    let calibrated = false;
    let lastRafAt: number | null = null;
    let viaRaf = false;
    let useAnimationFrame = typeof requestAnimationFrame === "function";
    const schedule = () => {
      if (this.disposed) return;
      // Sleep through unused display refreshes on 120–360 Hz monitors.
      // Keep the frame deadline anchored to the radar FPS configured by the user.
      const sleep = radarSleepMs(
        nextDraw - performance.now(),
        frameMs,
        this.suspended,
      );
      if (sleep !== null) {
        viaRaf = false;
        lastRafAt = null;
        this.timer = setTimeout(loop, sleep);
        return;
      }
      if (useAnimationFrame) {
        try {
          viaRaf = true;
          this.animationFrame = requestAnimationFrame(loop);
          return;
        } catch {
          useAnimationFrame = false;
        }
      }
      viaRaf = false;
      lastRafAt = null;
      this.timer = setTimeout(
        loop,
        this.suspended ? 200 : Math.max(1, nextDraw - performance.now()),
      );
    };
    const loop = () => {
      if (this.disposed) return;
      const start = performance.now();
      if (viaRaf) {
        if (lastRafAt !== null) {
          const updated = updateDisplayFrameMs(
            frameMs,
            start - lastRafAt,
            calibrated,
          );
          if (updated !== null) {
            frameMs = updated;
            calibrated = true;
          }
        }
        lastRafAt = start;
      } else {
        lastRafAt = null;
      }
      if (this.suspended) {
        this.time = start;
        this.frames = 0;
        nextDraw = 0;
        lastRafAt = null;
        schedule();
        return;
      }
      if (start + 0.75 < nextDraw) {
        schedule();
        return;
      }
      const interval = 1000 / (this.settings?.radar.fps || 30);
      nextDraw = nextDraw ? nextDraw + interval : start + interval;
      if (nextDraw < start) nextDraw = start + interval;
      this.draw(start);
      onFrame?.();
      const duration = performance.now() - start;
      this.frames++;
      if (start - this.time >= 1000) {
        this.stats = {
          fps: Math.round((this.frames * 1000) / (start - this.time)),
          drawMs: Math.round(duration * 100) / 100,
          mode: "canvas",
          effects: this.settings?.radar.effects
            ? Math.min(
                this.frame?.grenades.length || 0,
                this.settings.radar.quality === "low" ? 16 : 40,
              )
            : 0,
        };
        this.frames = 0;
        this.time = start;
        report(this.stats);
      }
      schedule();
    };
    loop();
  }
  destroy() {
    this.disposed = true;
    clearTimeout(this.timer);
    if (this.animationFrame !== undefined)
      cancelAnimationFrame(this.animationFrame);
    this.mapImage?.close();
  }
  draw(now: number) {
    const c = this.ctx,
      frame = this.frame,
      settings = this.settings;
    c.resetTransform();
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!frame || !settings) return;
    c.setTransform(
      this.canvas.width / 1024,
      0,
      0,
      this.canvas.height / 1024,
      0,
      0,
    );
    if (this.mapImage) {
      c.globalAlpha = settings.radar.opacity;
      const { x, y, size } = this.crop;
      c.drawImage(
        this.mapImage,
        (x / 1024) * this.mapImage.width,
        (y / 1024) * this.mapImage.height,
        (size / 1024) * this.mapImage.width,
        (size / 1024) * this.mapImage.height,
        0,
        0,
        1024,
        1024,
      );
      c.globalAlpha = 1;
    }
    const meta = metadata[frame.map];
    if (!meta || this.mapError) {
      c.fillStyle = "#a3a89f";
      c.font = "26px sans-serif";
      c.textAlign = "center";
      c.fillText(`NO RADAR · ${frame.map}`, 512, 512);
      return;
    }
    const point = (pos: Vec | null) =>
      project(pos, meta)?.map(
        (n: number, i: number) =>
          ((n * 1024 - (i === 0 ? this.crop.x : this.crop.y)) * 1024) /
          this.crop.size,
      ) as number[] | undefined;
    const standalone = this.standalone;
    // The map projects into 1024 units. Convert CSS pixels independently of
    // the backing buffer, which can be capped below the display's native DPR.
    const unitsPerCssPixel = this.cssSide > 0 ? 1024 / this.cssSide : 1;
    const playerScale = standalone
      ? (standalone.playerSize * unitsPerCssPixel) / PLAYER_DISC_DIAMETER
      : 1;
    const iconScale = standalone
      ? (standalone.iconSize * unitsPerCssPixel) / ICON_REFERENCE_SIZE
      : 1;
    if (settings.radar.effects)
      for (const effect of [...this.recentEffects.values()]
        .sort((a, b) => Number(a.goneAt !== null) - Number(b.goneAt !== null))
        .slice(0, settings.radar.quality === "low" ? 16 : 40)) {
        const g = effect.grenade;
        if (
          effect.goneAt !== null &&
          (settings.broadcast.motion === "off" ||
            now - effect.goneAt >= UTILITY_EXIT_MS)
        ) {
          this.recentEffects.delete(g.id);
          continue;
        }
        const kind = grenadeKind(g.type);
        const smoke = kind === "smoke",
          fire = kind === "fire";
        const cloud = fire || (smoke && g.effecttime > 0);
        const color =
          effect.side === "CT"
            ? settings.broadcast.ctColor
            : effect.side === "T"
              ? settings.broadcast.tColor
              : "#dfe6e8";
        const p = point(
          cloud
            ? g.position || g.flames[0]
            : (this.motion.sampleGrenade(g.id, now) as Vec | null) ||
                g.position,
        );
        if (!p) continue;
        const symbol = standalone ? utilitySymbol(g.type) : null;
        if (standalone?.showTrajectories && symbol && !cloud && !g.detonated) {
          const trail = this.motion.grenadeTrail(g.id, now);
          if (trail.length > 1) {
            c.save();
            c.strokeStyle = color;
            c.globalAlpha = 0.85;
            c.lineWidth = 2 * unitsPerCssPixel;
            c.lineJoin = "round";
            c.lineCap = "round";
            c.beginPath();
            for (const position of trail) {
              const q = point(position as Vec);
              if (q) c.lineTo(q[0], q[1]);
            }
            c.stroke();
            c.restore();
          }
        }
        // GSI smoke projectiles become an active cloud only after effecttime > 0.
        if (smoke && g.effecttime <= 0) {
          drawSymbol(c, "smoke", p[0], p[1], 22 * iconScale, color);
          continue;
        }
        if (smoke || fire) {
          const remaining =
            effect.endsAt === null
              ? Infinity
              : Math.max(0, (effect.endsAt - now) / 1000);
          const countdown =
            this.utilityClock.sample(g.id, now) ??
            (effect.endsAt === null
              ? null
              : {
                  remaining,
                  expired: remaining <= 0,
                  show: remaining > 0 && remaining <= 3,
                  fraction: Math.min(1, remaining / 3),
                });
          if (countdown?.expired) {
            this.recentEffects.delete(g.id);
            continue;
          }
          const elapsed = now - effect.seen;
          const grow =
            settings.broadcast.motion === "off"
              ? 1
              : Math.min(1, 0.35 + elapsed / 450);
          // A glyph communicates the active utility; it is intentionally larger
          // than a projectile and remains legible at the reference 452px size.
          const naturalExit = smoothScale((remaining * 1000) / UTILITY_EXIT_MS);
          const departure =
            effect.goneAt === null
              ? 1
              : effect.exitFrom *
                smoothScale(1 - (now - effect.goneAt) / UTILITY_EXIT_MS);
          const scale =
            settings.broadcast.motion === "off"
              ? 1
              : Math.min(grow * naturalExit, departure);
          if (scale <= 0.001) continue;
          const glyphScale = scale * iconScale;
          const radius = (smoke ? 59 : 61) * glyphScale;
          const animate = settings.broadcast.motion === "full";
          let phaseOffset = 0;
          for (let i = 0; i < g.id.length; i++)
            phaseOffset =
              (phaseOffset * 31 + g.id.charCodeAt(i)) % EFFECT_FRAME_COUNT;
          const stride = settings.radar.quality === "low" ? 2 : 1;
          const step = animate
            ? Math.floor(now / (EFFECT_FRAME_MS * stride)) * stride +
              phaseOffset
            : 0;
          const image = this.effects.get(smoke ? "smoke" : "fire", step, color);
          const drawUtility = (
            x: number,
            y: number,
            width: number,
            height: number,
          ) => {
            c.save();
            if (countdown?.show && countdown.fraction < 1) {
              const timerX = x + (67 / 128) * width;
              const timerY = y + ((smoke ? 83 : 91) / 128) * height;
              const timerRadius = (18 / 128) * Math.min(width, height);
              // The elapsed clockwise sector is cut from this glyph itself.
              // There is no extra stopwatch plate, ring, or canvas erasure.
              c.beginPath();
              c.rect(0, 0, 1024, 1024);
              c.moveTo(timerX, timerY);
              c.arc(
                timerX,
                timerY,
                timerRadius,
                -Math.PI / 2,
                -Math.PI / 2 + Math.PI * 2 * (1 - countdown.fraction),
              );
              c.closePath();
              c.clip("evenodd");
            }
            c.drawImage(image, x, y, width, height);
            c.restore();
          };
          // Real flame cells already describe the footprint. Do not place a
          // second, oversized fire icon underneath their cluster.
          if (fire && g.flames.length) {
            for (const cell of g.flames.slice(0, 12)) {
              const q = point(cell);
              if (q)
                drawUtility(
                  q[0] - 25 * glyphScale,
                  q[1] - 28 * glyphScale,
                  50 * glyphScale,
                  56 * glyphScale,
                );
            }
          } else
            drawUtility(p[0] - radius, p[1] - radius, radius * 2, radius * 2);
        } else {
          if (symbol || ["flashbang", "molotov", "frag"].includes(kind))
            drawSymbol(
              c,
              kind === "molotov" &&
                (effect.side === "CT" ||
                  /^(?:weapon_)?(?:incendiary|incgrenade|incendiarygrenade)$/i.test(
                    g.type,
                  ))
                ? "incgrenade"
                : symbol || kind,
              p[0],
              p[1],
              (kind === "molotov" ? 30 : 25) * iconScale,
              color,
            );
          else {
            c.fillStyle = color;
            c.beginPath();
            c.arc(p[0], p[1], 5 * iconScale, 0, Math.PI * 2);
            c.fill();
          }
        }
      }
    for (const wave of this.shockwaves) {
      const age = (now - wave.born) / 450;
      if (
        !settings.radar.effects ||
        age < 0 ||
        age >= 1 ||
        settings.broadcast.motion === "off"
      )
        continue;
      const p = point(wave.position);
      if (!p) continue;
      c.save();
      c.strokeStyle =
        wave.side === "CT"
          ? settings.broadcast.ctColor
          : wave.side === "T"
            ? settings.broadcast.tColor
            : "#dfe6e8";
      c.globalAlpha = (1 - age) ** 2 * 0.85;
      c.lineWidth = (4 - age * 2) * iconScale;
      c.beginPath();
      c.arc(p[0], p[1], (8 + age * 58) * iconScale, 0, Math.PI * 2);
      c.stroke();
      if (age > 0.18) {
        c.globalAlpha *= 0.5;
        c.beginPath();
        c.arc(p[0], p[1], (4 + age * 40) * iconScale, 0, Math.PI * 2);
        c.stroke();
      }
      c.restore();
    }
    const carrier = bombCarrierId(frame);
    const bombPosition =
      frame.bomb?.state === "dropped"
        ? this.motion.sampleBomb(now) || frame.bomb.position
        : frame.bomb?.position;
    if (
      bombPosition &&
      frame.bomb &&
      !carrier &&
      !["carried", "defused", "exploded"].includes(frame.bomb.state)
    ) {
      const p = point(bombPosition);
      if (p) {
        const planted = ["planted", "defusing"].includes(frame.bomb.state);
        if (planted) {
          c.fillStyle = "#ed14202b";
          c.beginPath();
          c.arc(p[0], p[1], 29 * iconScale, 0, Math.PI * 2);
          c.fill();
        }
        drawSymbol(
          c,
          "bomb",
          p[0],
          p[1],
          (planted
            ? 43 +
                (settings.broadcast.motion === "full"
                  ? Math.sin(now / 180) * 2
                  : 0)
            : 35) * iconScale,
          "#ff463e",
        );
      }
    }
    for (const corpse of this.motion.deadMarkers.values()) {
      const p = point(corpse.position as Vec);
      if (!p) continue;
      c.strokeStyle =
        corpse.team === "CT"
          ? settings.broadcast.ctColor
          : settings.broadcast.tColor;
      c.globalAlpha = 0.9;
      c.lineWidth = 5 * playerScale;
      const arm = 13 * playerScale;
      c.beginPath();
      c.moveTo(p[0] - arm, p[1] - arm);
      c.lineTo(p[0] + arm, p[1] + arm);
      c.moveTo(p[0] + arm, p[1] - arm);
      c.lineTo(p[0] - arm, p[1] + arm);
      c.stroke();
      c.globalAlpha = 1;
    }
    const ordered = frame.players.slice(0, 20).filter((player) => player.hp > 0);
    const highlights = standalone?.highlightHeldUtility
      ? new Map(ordered.map((player) => [player.id, heldUtility(player)])) : null;
    const layer = (player: Player) => (highlights?.get(player.id) ? 2 : 0) + Number(player.id === frame.observed);
    ordered.sort((a, b) => layer(a) - layer(b));
    for (const player of ordered) {
      const pose = this.motion.sample(player.id, now);
      const pos = pose?.position as Vec | undefined;
      if (!pos) continue;
      const p = point(pos);
      if (!p) continue;
      const color =
        player.team === "CT"
          ? settings.broadcast.ctColor
          : settings.broadcast.tColor;
      c.save();
      c.translate(p[0], p[1]);
      if (standalone) c.scale(playerScale, playerScale);
      const observed = player.id === frame.observed;
      const utility = highlights?.get(player.id);
      c.fillStyle = observed ? "#f7fbfa" : color;
      c.strokeStyle = observed ? color : "#eef4e69c";
      c.lineWidth = 2;
      if (pose?.heading !== null && pose?.heading !== undefined) {
        c.save();
        c.rotate(pose.heading);
        c.beginPath();
        c.moveTo(37, 0);
        c.lineTo(11.5, -20);
        c.lineTo(11.5, 20);
        c.closePath();
        c.fill();
        c.stroke();
        c.restore();
      }
      if (player.id === carrier) {
        c.beginPath();
        c.arc(0, 0, 25.25, 0, Math.PI * 2);
        // Layered strokes keep the restrained red halo proportional at 4K.
        c.strokeStyle = "#ff39252b";
        c.lineWidth = 9;
        c.stroke();
        c.strokeStyle = "#ff39254d";
        c.lineWidth = 6;
        c.stroke();
        c.strokeStyle = "#ff3b36";
        c.lineWidth = 3.5;
        c.stroke();
      }
      if (utility) {
        c.beginPath();
        c.arc(0, 0, player.id === carrier ? 30 : 26.5, 0, Math.PI * 2);
        c.strokeStyle = "#121922";
        c.lineWidth = 5;
        c.stroke();
        c.strokeStyle = HELD_UTILITY_COLOR;
        c.lineWidth = 2.8;
        c.stroke();
      }
      // The disc and upright number are a single cached image, with one shared
      // translation. Turning only rotates the small pointer behind that image.
      c.drawImage(
        this.markers.get(
          String(player.slot === 9 ? 0 : player.slot + 1),
          color,
          observed,
        ),
        -32,
        -32,
        64,
        64,
      );
      c.restore();
      if (utility && standalone) {
        const size = standalone.iconSize * unitsPerCssPixel;
        const y = p[1] + 32 * playerScale + size * 0.55;
        c.save();
        c.fillStyle = "#111b25";
        c.beginPath();
        c.roundRect(p[0] - size * 0.55, y - size * 0.55, size * 1.1, size * 1.1, size * 0.24);
        c.fill();
        drawSymbol(c, utility, p[0], y, size, HELD_UTILITY_COLOR);
        c.restore();
      }
    }
  }
}
