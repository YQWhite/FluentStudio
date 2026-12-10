import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import { loadDemoParser, observerAssetsDir } from "./models/demo-parser.mjs";
import steamConfig from "../../electron/gsi-install.cjs";

export { loadDemoParser };

const maxDemoBytes = 1024 ** 3;
const startsWithSource2Header = Buffer.from("PBDEMS2\0");
const workerSource = typeof __FLUENT_OBSERVER_TRAINER__ === "string" ? __FLUENT_OBSERVER_TRAINER__ : undefined;

// 从 Steam 库配置和常见独立库位置推导录像目录，覆盖游戏根目录及其 replays 子目录。
function standardDemoDirectories() {
  if (process.platform !== "win32") return [];
  const roots = new Set([process.env.FLUENT_STEAM_DIR, ...[
    process.env["ProgramFiles(x86)"], process.env.ProgramFiles,
  ].filter(Boolean).map((directory) => path.join(directory, "Steam"))].filter(Boolean));
  const libraries = new Set(roots);
  for (const root of roots) {
    try {
      const document = fs.readFileSync(path.join(root, "steamapps", "libraryfolders.vdf"), "utf8");
      for (const entry of steamConfig.extractLibraryPaths(steamConfig.parseVdf(document))) libraries.add(entry);
    } catch {}
  }
  for (const drive of new Set([process.env.SystemDrive, "C:", "D:", "E:", "F:"].filter(Boolean))) {
    libraries.add(path.join(drive + "\\", "SteamLibrary"));
  }
  return [...libraries].flatMap((library) => {
    const root = path.join(library, "steamapps", "common", "Counter-Strike Global Offensive", "game", "csgo");
    return [root, path.join(root, "replays")];
  });
}

function demoFile(value) {
  if (typeof value !== "string" || !path.isAbsolute(value) || path.extname(value).toLowerCase() !== ".dem") return null;
  const stat = fs.lstatSync(value);
  if (!stat.isFile() || stat.size < 1024 ** 2 || stat.size > maxDemoBytes) return null;
  const full = fs.realpathSync(value);
  const probe = Buffer.alloc(startsWithSource2Header.length);
  const descriptor = fs.openSync(full, "r");
  try {
    return fs.readSync(descriptor, probe, 0, probe.length, 0) === probe.length && probe.equals(startsWithSource2Header)
      ? { full, size: stat.size } : null;
  } finally {
    fs.closeSync(descriptor);
  }
}

function boundedNumber(value, fallback, min, max, integer = false) {
  const number = Number(value ?? fallback);
  if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
    throw new Error("训练参数超出允许范围。");
  }
  return number;
}

export class DemoTrainer {
  constructor({ resourcesDir, dataDir, rootDir, demoDirectories, onProgress, onTrained }) {
    this.resourcesDir = resourcesDir;
    this.assetsDir = observerAssetsDir(resourcesDir);
    this.dataDir = dataDir ?? (rootDir && path.join(rootDir, "models"));
    if (!this.dataDir || !path.isAbsolute(this.dataDir)) throw new TypeError("Observer dataDir must be an absolute path");
    this.demoDirectories = demoDirectories;
    this.onProgress = onProgress;
    this.onTrained = onTrained;
    this.training = false;
    this.downloading = false;
    this.lastTrainStatus = null;
    this.cachedDemos = null;
  }

  // 按真实路径去重，同一录像可能出现在多个扫描目录。坏文件或不可读目录不妨碍列出其他录像。
  scanDemos(force = false) {
    if (this.cachedDemos && !force) return this.cachedDemos;
    const local = path.join(this.dataDir, "demos");
    fs.mkdirSync(local, { recursive: true });
    const directories = new Set([local, path.join(path.dirname(this.dataDir), "data", "demos"),
      ...(this.demoDirectories ?? standardDemoDirectories())]);
    const seen = new Set();
    const results = [];
    for (const directory of directories) {
      let entries;
      try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".dem") continue;
        try {
          const demo = demoFile(path.join(directory, entry.name));
          if (!demo || seen.has(demo.full)) continue;
          seen.add(demo.full);
          const header = loadDemoParser(this.resourcesDir).parseHeader(demo.full);
          results.push({ id: demo.full, name: entry.name, path: demo.full, map: header.map_name || "unknown",
            sizeMb: Number((demo.size / (1024 ** 2)).toFixed(1)) });
        } catch {}
      }
    }
    return this.cachedDemos = results;
  }

  // 只使用扫描结果列出的录像，并在使用前复查文件，避免依赖已过时的缓存。
  resolveDemoPath(filename) {
    const listed = this.scanDemos().find(item => item.path === filename);
    if (!listed) return null;
    try { return demoFile(listed.path)?.full ?? null; } catch { return null; }
  }

  getGithubModelStatus() {
    return { upstream_ready: false, checkpoints: [], bundled: true };
  }

  downloadGithubCheckpoint() {
    throw new Error("预训练模型已随安装包提供，可在本地检查点列表中使用。");
  }

  // 将录像解析和训练交给 Worker。安装包使用内嵌脚本，源码运行时加载独立模块。
  startTraining({ demoPaths, useBuiltInDataset = false, epochs, lr, lookaheadTicks, modelName } = {}) {
    if (this.training) throw new Error("当前正在训练 Demo 模型。");
    const builtIn = useBuiltInDataset === true;
    if (!builtIn && (!Array.isArray(demoPaths) || demoPaths.length < 1 || demoPaths.length > 8)) {
      throw new Error("请选择 1 到 8 个本地 CS2 .dem 文件。");
    }
    const accepted = new Set();
    if (!builtIn) {
      for (const filename of demoPaths) {
        let demo;
        try { demo = demoFile(filename); } catch {}
        if (!demo) throw new Error("至少一个录像不可读取、不是 CS2 Demo 或超过 1 GB。");
        accepted.add(demo.full);
      }
    }
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
    const cleanName = typeof modelName === "string" && modelName.trim()
      ? modelName.trim().slice(0, 80) : `FluentKill-Custom-${stamp}`;
    const outJson = path.join(this.dataDir, "checkpoints", `custom_${stamp}_${randomUUID()}.json`);
    const workerData = {
      resourcesDir: this.resourcesDir, outJson, demoPaths: [...accepted], useBuiltInDataset: builtIn, modelName: cleanName,
      epochs: boundedNumber(epochs, 24, 1, 100, true),
      lr: boundedNumber(lr, 0.0015, 0.000001, 0.05),
      lookaheadTicks: boundedNumber(lookaheadTicks, 112, 16, 320, true),
    };
    const worker = new Worker(workerSource ?? path.join(path.dirname(this.assetsDir), "server", "observer", "models", "demo-training-worker.mjs"), {
      eval: workerSource !== undefined,
      workerData,
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 384 },
    });
    this.training = true;
    this.lastTrainStatus = null;
    let reportedEnd = false;
    const report = (payload) => this.onProgress?.({ channel: "train", ...payload });
    worker.on("message", (payload) => {
      if (payload.event === "train_done" || payload.event === "train_error") {
        reportedEnd = true;
        this.training = false;
      }
      if (payload.event === "train_done") {
        try { this.onTrained?.(outJson, payload.metadata); } catch {
          report({ event: "train_error", message: "模型已保存，但自动载入失败。可在检查点中手动载入。" });
          return;
        }
        this.lastTrainStatus = payload;
      }
      report(payload);
    });
    worker.on("error", (error) => {
      if (!reportedEnd) report({ event: "train_error", message: error.message });
      reportedEnd = true;
      this.training = false;
    });
    worker.on("exit", (code) => {
      if (!reportedEnd) {
        this.training = false;
        report({ event: "train_error", message: `训练进程提前退出 (${code})。` });
      }
    });
    report({ event: "extract_start", message: builtIn ? "载入内置训练数据…" : `开始解析 ${accepted.size} 个 CS2 Demo…` });
    return { started: true, modelName: cleanName };
  }
}
