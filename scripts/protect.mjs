import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { selectManagementResources } from "./protect-management.mjs";
import { prepareReplayFfmpeg } from "./prepare-replay-ffmpeg.mjs";
import { prepareEasyTier } from "./prepare-easytier.mjs";
import { nativeI18nPlugin } from './i18n-plugin.mjs';
import { clientVersion, clientUiVersion } from './client-version.mjs';
import { prepareDelivery } from './delivery-core.mjs';
import { promoteArtifacts } from './artifact-promotion.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const replayBuild = args.has("--replay");
const productName = replayBuild ? "Fluent Studio Replay" : "Fluent Studio";
const buildRoot = path.join(root, replayBuild ? "build-replay" : "build-online");
const stage = path.join(buildRoot, "client-stage");
const packageRoot = path.join(buildRoot, "package");
const cloudOutput = path.join(buildRoot, "cloud-ui");
const outputRoot = path.resolve(root, "..");
const version = clientVersion(root, replayBuild ? 'replay' : 'lts');
const uiVersion = clientUiVersion(version, replayBuild ? 'replay' : 'lts');
const presentMonFiles = [
  ['PresentMon.exe', 'releases/download/v2.6.0/PresentMon-2.6.0-x64.exe', 'b2a706bc6ad475749e3b7e3409263aa1e6906d45bdcf993f6dbc0f660188f1af'],
  ['PresentMon-LICENSE.txt', 'raw/v2.6.0/LICENSE.txt', '4c949341b1893c8c6ad82f7fb4eedf622cd1fd9c22a9af8f19b2dac19d1947b6'],
];
const observerFiles = [
  "data/cinematics.json",
  "data/datasets/default_pro_dataset.json",
  "models/checkpoints/fluent_kill_transformer.json",
  "models/checkpoints/fluent_kill_transformer.pt",
  "models/checkpoints/yuzi_dual_112_192.json",
];
// 主客户端从独立资源目录加载观战数据和原生解析器。打包前确认清单中的必需文件可读。
function observerResources() {
  const assets = path.join(root, "observer-assets");
  const npmScope = path.join(root, "node_modules", "@laihoe");
  const packages = [
    ["demoparser2", ["index.js", "package.json"]],
    ["demoparser2-win32-x64-msvc", ["demoparser2.win32-x64-msvc.node", "package.json"]],
  ];
  for (const file of observerFiles) fs.accessSync(path.join(assets, file), fs.constants.R_OK);
  return [
    { from: assets, to: "observer-assets", filter: [...observerFiles, "hlae/*.cfg", "hlae/*.mjs"] },
    ...packages.map(([name, filter]) => {
      const from = path.join(npmScope, name);
      for (const file of filter) fs.accessSync(path.join(from, file), fs.constants.R_OK);
      return { from, to: `observer-assets/node_modules/@laihoe/${name}`, filter };
    }),
  ];
}
// 缓存文件通过摘要校验才复用。校验失败时重新下载，确认新文件有效后再覆盖。
async function preparePresentMon() {
  const directory = path.join(root, '.local', 'presentmon-2.6.0');
  fs.mkdirSync(directory, { recursive: true });
  for (const [name, source, expected] of presentMonFiles) {
    const filename = path.join(directory, name);
    const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
    if (fs.existsSync(filename) && digest(fs.readFileSync(filename)) === expected) continue;
    const response = await fetch('https://github.com/GameTechDev/PresentMon/' + source, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error('无法下载 PresentMon 文件：' + name);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (digest(bytes) !== expected) throw new Error('PresentMon 文件校验失败：' + name);
    fs.writeFileSync(filename, bytes);
  }
  return directory;
}

function log(message) { process.stdout.write(`[保护构建] ${message}\n`); }
// 在递归清理或覆盖前按相对路径检查目标，拒绝构建根目录本身和越界路径。
function requireInside(target, parent) {
  const relative = path.relative(parent, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error(`Refusing to overwrite path outside build area: ${target}`);
}
function clean(target, parent) {
  requireInside(target, parent);
  fs.rmSync(target, { force: true, recursive: true });
  fs.mkdirSync(target, { recursive: true });
}
// 按固定顺序枚举并统一路径分隔符，使 Vite 清单和包内资源路径可直接比较。
function filesIn(directory, base = directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en")).flatMap((entry) => {
    if (entry.isSymbolicLink()) throw new Error(`Symbolic links not allowed in build: ${entry.name}`);
    const filename = path.join(directory, entry.name);
    return entry.isDirectory() ? filesIn(filename, base) : [{ filename, relative: path.relative(base, filename).split(path.sep).join("/") }];
  });
}
function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { cwd: root, windowsHide: true, stdio: "inherit", ...options });
    child.once("error", reject);
    child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`${path.basename(command)} failed (${code ?? signal})`)));
  });
}
// 构建时固定 UI 版本和验签公钥。优先使用本地客户端配置，未指定公钥时读取独立的公钥文件。
function publicConfiguration() {
  const customFile = path.join(root, ".local", "online-client.json");
  const custom = fs.existsSync(customFile) ? JSON.parse(fs.readFileSync(customFile, "utf8")) : {};
  const keyPath = path.join(root, ".local", "cloud-public-key.pem");
  const publicKey = custom.publicKey || custom.signingPublicKey || custom.publicKeyPem || (fs.existsSync(keyPath) ? fs.readFileSync(keyPath, "utf8") : "");
  if (!publicKey) throw new Error("Missing server signing public key: save .local/cloud-public-key.pem first. Never use a private key.");
  const key = crypto.createPublicKey(publicKey);
  if (key.asymmetricKeyType !== "ed25519" || /PRIVATE KEY/.test(publicKey)) throw new Error("Only an Ed25519 PUBLIC signing key is accepted");
  const apiUrl = custom.apiUrl || "https://fluentapi.shamirocloud.cn";
  const parsed = new URL(apiUrl);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash)
    throw new Error("Production API must be an HTTPS origin without credentials, path, query or fragment");
  return { apiUrl: parsed.origin, uiVersion, publicKey: key.export({ type: "spki", format: "pem" }) };
}

// 仅构建 UI 时在云端包生成后返回。完整构建先校验客户端产物，再按发行渠道和参数决定交付位置及是否发布。
async function main() {
  if (replayBuild && args.has("--publish")) throw new Error("副机应用使用独立分发，不得覆盖主客户端更新通道");
  if (process.platform !== "win32") throw new Error("This protected client target is Windows x64; run the script on Windows");
  if (process.arch !== "x64") throw new Error("The current Electron distribution must match the target x64 architecture");
  await run(process.execPath, [path.join(root, "scripts", "build-config-package-icon.mjs")]);
  const { build: esbuild } = await import("esbuild");
  const { build: vite } = await import("vite");
  const { default: JavaScriptObfuscator } = await import("javascript-obfuscator");
  const { build, Platform, Arch } = await import("electron-builder");
  const config = publicConfiguration();
  fs.mkdirSync(buildRoot, { recursive: true });
  clean(stage, buildRoot);
  clean(packageRoot, buildRoot);
  clean(cloudOutput, buildRoot);

  log(`v${version}：检查 TypeScript 并构建云端 UI（不生成 source map）`);
  await run(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"), "--noEmit"]);
  await run(process.execPath, ["--test", path.join(root, "scripts", "protect-management.test.mjs")]);
  await run(process.execPath, ["--test", path.join(root, "scripts", "protect-native.test.mjs")]);
  await run(process.execPath, [path.join(root, "scripts", "updater-bytecode-probe.mjs")]);
  await run(process.execPath, [path.join(root, "scripts", "cloud-sync-bytecode-probe.mjs")]);
  await run(process.execPath, [path.join(root, "scripts", "archive-bytecode-probe.mjs")]);
  const { buildUpdateLauncher } = await import("./build-update-launcher.mjs");
  const updateLauncher = await buildUpdateLauncher({ directory: path.join(buildRoot, "update-launcher") });
  const dist = path.join(buildRoot, "ui-dist");
  await vite({ root, build: { outDir: dist, emptyOutDir: true, sourcemap: false, minify: true, manifest: true } });
  const uiFiles = filesIn(dist).filter((file) => !file.relative.startsWith(".vite/"));
  const viteManifest = JSON.parse(fs.readFileSync(path.join(dist, ".vite", "manifest.json"), "utf8"));
  const management = selectManagementResources(viteManifest, uiFiles.map((file) => file.relative), filesIn(path.join(root, "public")).map((file) => file.relative));
  if (!uiFiles.some((file) => file.relative === "index.html")) throw new Error("UI build has no index.html");
  if (uiFiles.some((file) => /\.map$/i.test(file.relative))) throw new Error("Source map unexpectedly generated; build aborted");
  let obfuscatedFiles = 0;
  for (const file of uiFiles) {
    // Keep the 60 FPS radar worker's hot loops untouched; the worker remains cloud-only.
    if (!/\.js$/i.test(file.relative) || /radar\.worker[-.]/i.test(file.relative)) continue;
    const result = JavaScriptObfuscator.obfuscate(fs.readFileSync(file.filename, "utf8"), {
      compact: true,
      target: "browser-no-eval",
      sourceMap: false,
      seed: crypto.createHash("sha256").update(version + file.relative).digest().readUInt32LE(0),
      identifierNamesGenerator: "hexadecimal",
      renameGlobals: false,
      renameProperties: false,
      controlFlowFlattening: false,
      deadCodeInjection: false,
      debugProtection: false,
      disableConsoleOutput: false,
      selfDefending: false,
      numbersToExpressions: false,
      simplify: true,
      splitStrings: false,
      transformObjectKeys: false,
      stringArray: true,
      stringArrayEncoding: [],
      stringArrayCallsTransform: false,
      stringArrayThreshold: 0.5,
      stringArrayWrappersCount: 1,
      stringArrayWrappersType: "variable",
      unicodeEscapeSequence: false,
    });
    fs.writeFileSync(file.filename, result.getObfuscatedCode());
    obfuscatedFiles++;
  }
  log(`已混淆 ${obfuscatedFiles} 个界面脚本；雷达 Worker 保留原有性能路径`);
  const cloudPaths = new Set(["index.html", ...management.cloudOnly]);
  const cloudFiles = uiFiles.filter((file) => cloudPaths.has(file.relative));
  const bundle = gzipSync(Buffer.from(JSON.stringify({
    version: uiVersion,
    files: cloudFiles.map((file) => ({ path: file.relative, data: fs.readFileSync(file.filename).toString("base64") })),
  })), { level: 9, mtime: 0 });
  const bundlePath = path.join(cloudOutput, "ui.bundle.gz");
  fs.writeFileSync(bundlePath, bundle);
  const managementPaths = new Set(management.files);
  const lanFiles = [];
  if (!replayBuild) {
    const lan = await vite({
      configFile: path.join(root, "vite.lan.config.ts"),
      build: { write: false },
    });
    for (const result of Array.isArray(lan) ? lan : [lan]) {
      for (const item of result.output) {
        lanFiles.push({
          path: "lan-console/" + item.fileName,
          data: Buffer.from(item.type === "asset" ? item.source : item.code).toString("base64"),
        });
      }
    }
    if (!lanFiles.some(file => file.path === "lan-console/index.html")) throw new Error("LAN UI build has no index.html");
  }
  const managementBundle = gzipSync(Buffer.from(JSON.stringify({
    version: uiVersion,
    files: [
      ...uiFiles.filter((file) => managementPaths.has(file.relative)).map((file) => ({ path: file.relative, data: fs.readFileSync(file.filename).toString("base64") })),
      ...lanFiles,
    ],
  })), { level: 9, mtime: 0 });
  fs.writeFileSync(path.join(cloudOutput, "management-graph.json"), JSON.stringify({
    version,
    residentFiles: [...management.files, ...lanFiles.map(file => file.path)].sort(),
    residentNodes: management.nodes,
    cloudOnlyFiles: management.cloudOnly,
    cloudOnlyCode: management.cloudOnlyCode,
    residentBytes: managementBundle.length,
    cloudBytes: bundle.length,
  }, null, 2));
  fs.writeFileSync(path.join(cloudOutput, "build.json"), JSON.stringify({
    version: uiVersion,
    createdAt: new Date().toISOString(),
    files: cloudFiles.length,
    sourceResources: uiFiles.length,
    residentResources: management.files.length,
    bytes: bundle.length,
    obfuscatedFiles,
    sha256: crypto.createHash("sha256").update(bundle).digest("hex"),
    instructions: "Upload ui.bundle.gz to the server and run cloud publish CLI. This plaintext publishing artifact must NEVER be sent to end users.",
  }, null, 2));

  log(`云端 HUD 发布包已生成：${cloudFiles.length} 个资源，${(bundle.length / 1024).toFixed(1)} KiB`);
  log(`本地仅保留管理界面依赖：${management.files.length} 个资源；${management.cloudOnlyCode.length} 个 HUD 专用代码资源只在云端发布包中`);
  if (args.has("--ui-only")) return;
  const electronDir = path.join(stage, "electron");
  fs.mkdirSync(electronDir, { recursive: true });
  fs.mkdirSync(path.join(stage, "client"), { recursive: true });
  fs.writeFileSync(path.join(stage, "client", "config.json"), JSON.stringify(config));
  // Only the management graph is packaged. The native key must NEVER decrypt
  // cloud-only HUD chunks; those retain a separate server-controlled key.
  const localUiKey = crypto.randomBytes(32);
  const localUiIv = crypto.randomBytes(12);
  const localUiCipher = crypto.createCipheriv("aes-256-gcm", localUiKey, localUiIv);
  const localUiBytes = Buffer.concat([localUiCipher.update(managementBundle), localUiCipher.final()]);
  const localUiMetadata = {
    key: localUiKey.toString("base64"),
    iv: localUiIv.toString("base64"),
    tag: localUiCipher.getAuthTag().toString("base64"),
    sha256: crypto.createHash("sha256").update(localUiBytes).digest("hex"),
    size: localUiBytes.length,
    version: uiVersion,
  };
  fs.writeFileSync(path.join(stage, "client", "ui.enc"), localUiBytes);
  for (const filename of ["icon.png", "preload.cjs", "overlay-preload.cjs"])
    fs.copyFileSync(path.join(root, "electron", filename), path.join(electronDir, filename));

  log("打包本地主进程和 GSI 桥接代码，编译为 Electron V8 字节码");
  const observerWorker = replayBuild ? null : await esbuild({
    absWorkingDir: root,
    entryPoints: ["server/observer/models/demo-training-worker.mjs"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    target: "node24",
    minify: true,
    legalComments: "none",
  });
  const temporaryCode = path.join(buildRoot, "compiled-main.cjs");
  const archiveWorker = await esbuild({ absWorkingDir: root, entryPoints: ['server/archive-worker.mjs'], bundle: true, write: false,
    platform: 'node', format: 'cjs', target: 'node24', minify: true, legalComments: 'none' });
  await esbuild({
    absWorkingDir: root,
    entryPoints: [path.join(root, "electron", "main.cjs")],
    outfile: temporaryCode,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    minify: true,
    sourcemap: false,
    legalComments: "none",
    external: ["electron", "bytenode", "original-fs"],
    // Native CJS must use css-tree's CJS entry so esbuild can inline its MDN
    // grammar JSON. The ESM entry calls createRequire(import.meta.url), which
    // becomes undefined inside a bundled CJS/bytecode module.
    alias: { "css-tree": require.resolve("css-tree") },
    plugins: [nativeI18nPlugin()],
    define: { __FLUENT_PROTECTED__: "true", __FLUENT_REPLAY__: JSON.stringify(replayBuild), __FLUENT_LOCAL_UI__: JSON.stringify(localUiMetadata), __FLUENT_RELEASE_NOTES__: JSON.stringify(fs.readFileSync(path.join(root, "docs", replayBuild ? `UPDATE-REPLAY-${version}.txt` : `UPDATE-${version}.txt`), "utf8")), __FLUENT_UPDATE_HELPER__: JSON.stringify(fs.readFileSync(path.join(root, "scripts", "update-helper.ps1"), "utf8")), __FLUENT_UPDATE_LAUNCHER__: JSON.stringify(updateLauncher.base64), __FLUENT_OBSERVER_TRAINER__: observerWorker ? JSON.stringify(observerWorker.outputFiles[0].text) : "undefined", __FLUENT_ARCHIVE_WORKER__: JSON.stringify(archiveWorker.outputFiles[0].text), "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  });
  const electronPath = require("electron");
  const compileEnv = { ...process.env };
  delete compileEnv.ELECTRON_RUN_AS_NODE;
  delete compileEnv.NODE_OPTIONS;
  delete compileEnv.NODE_EXTRA_CA_CERTS;
  try {
    await run(electronPath, [path.join(root, "scripts", "compile-main.cjs"), temporaryCode, path.join(electronDir, "main.jsc")], { env: compileEnv });
  } finally {
    fs.rmSync(temporaryCode, { force: true });
    localUiKey.fill(0);
  }
  await esbuild({
    entryPoints: [require.resolve("bytenode")],
    outfile: path.join(stage, "bytecode-loader.cjs"),
    bundle: true,
    minify: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    sourcemap: false,
    legalComments: "none",
    external: ["electron"],
  });
  fs.writeFileSync(path.join(electronDir, "main.cjs"), '"use strict";require("../bytecode-loader.cjs");require("./main.jsc");\n');
  fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({
    name: replayBuild ? "fluent-studio-replay" : "fluent-studio-protected",
    productName,
    version,
    description: "Fluent Studio authorized CS2 broadcast client",
    main: "electron/main.cjs",
    author: "Fluent Studio",
    license: "UNLICENSED",
    private: true,
  }, null, 2));

  log("生成受保护 Windows 客户端，启用 ASAR 完整性校验及 Electron 安全熔断");
  const presentMonDirectory = replayBuild ? null : await preparePresentMon();
  const replayFfmpegDirectory = replayBuild ? await prepareReplayFfmpeg(path.join(stage, "replay-ffmpeg")) : null;
  const easyTierDirectory = await prepareEasyTier(path.join(stage, 'easytier'));
  const replayNative = path.join(buildRoot, 'replay-native');
  await run('dotnet', ['publish', path.join(root, 'native', 'ReplayWorker', 'ReplayWorker.csproj'), '-c', 'Release',
    '-r', 'win-x64', '--self-contained', 'true', '-p:IncludeNativeLibrariesForSelfExtract=true',
    '-p:EnableCompressionInSingleFile=true', '-o', replayNative]);
  await build({
    projectDir: stage,
    targets: Platform.WINDOWS.createTarget(["dir"], Arch.x64),
    config: {
      appId: replayBuild ? "studio.fluent.observer.replay" : "studio.fluent.observer.online",
      productName,
      electronVersion: JSON.parse(fs.readFileSync(path.join(root, "node_modules", "electron", "package.json"), "utf8")).version,
      electronDist: path.join(root, "node_modules", "electron", "dist"),
      directories: { app: stage, output: packageRoot },
      npmRebuild: false,
      asar: true,
      extraResources: [
        ...(!replayBuild ? observerResources() : []),
        ...(presentMonDirectory ? [{ from: presentMonDirectory, to: 'diagnostics', filter: presentMonFiles.map(([name]) => name) }] : []),
        ...(replayFfmpegDirectory ? [{ from: replayFfmpegDirectory, to: 'replay' }] : []),
        { from: easyTierDirectory, to: 'easytier' },
        { from: replayNative, to: 'replay', filter: ['Fluent.ReplayWorker.exe'] },
      ],
      files: ["package.json", "electron/**", "client/**", "bytecode-loader.cjs"],
      win: { target: "dir", icon: path.join(root, "public", "icon.ico"), signExecutable: false },
      electronFuses: {
        runAsNode: false,
        enableCookieEncryption: true,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        enableEmbeddedAsarIntegrityValidation: true,
        onlyLoadAppFromAsar: true,
        loadBrowserProcessSpecificV8Snapshot: false,
        grantFileProtocolExtraPrivileges: false,
      },
    },
  });
  const unpacked = path.join(packageRoot, "win-unpacked");
  fs.copyFileSync(path.join(root, 'public', 'layout-file.ico'), path.join(unpacked, 'layout-file.ico'));
  fs.copyFileSync(path.join(root, 'public', 'config-package.ico'), path.join(unpacked, 'config-package.ico'));
  fs.copyFileSync(path.join(root, 'public', 'fluentcampath.ico'), path.join(unpacked, 'fluentcampath.ico'));
  await run(process.execPath, [path.join(root, "scripts", "verify-protection.mjs"), "--client", unpacked, ...(replayBuild ? ["--replay"] : [])]);
  if (replayBuild) {
    fs.copyFileSync(path.join(root, "docs", "副机击杀回放.md"), path.join(unpacked, "副机击杀回放.md"));
  }
  const releaseOnly = args.has("--release-only");
  const clientOutput = unpacked;
  const backups = path.join(root, ".local", "build-backups");
  const candidate = path.join(buildRoot, 'release-candidates', version + '-' + crypto.randomUUID());
  fs.mkdirSync(candidate, { recursive: true });
  if (!replayBuild) fs.writeFileSync(path.join(clientOutput, "使用说明.txt"), [
    `Fluent Studio ${version}`,
    "启动 Fluent Studio.exe。整个客户端目录必须一起保留。",
    "1. 点击左上角账号区域登录或注册。注册需填写邮箱并完成验证码验证。",
    "2. 登录后不会自动计时。准备使用时，开启窗口顶部的「启用 UI」开关，开始节目预览、输出与本次计时。",
    "3. 关闭「启用 UI」停止节目画面与计时，仍可调整配置；有权限的账号可使用模拟数据编辑画布。",
    "4. 在账号设置中激活兑换码、查看权益或退出登录；剩余时长和重置周期以账号页面显示为准。",
    "5. 启动授权需要联网。授权成功后，局内 HUD 使用本地授权和计时，网络暂时中断不会关闭节目输出。可用时长耗尽时，节目输出仍会停止。",
    "6. 首次使用可按提示选择已识别的 CS2 目录并安装 GSI 配置，然后重启 CS2。也可在「连接与设置」手动选择目录或导出配置。",
    "7. 专业版、开发者版和旗舰版可使用「画布编辑」：拖动、缩放或新增文字/图片/GSI 元素，右键编辑 CSS；保存布局后同步节目预览和输出。",
    "8. 上传图片会先打开裁剪窗口；选择原图比例保留完整队标，透明 PNG 可保留轮廓。在选手档案中分别设置头像、半身立绘与摄像头。",
    "9. OBS 浏览器源使用 http://127.0.0.1:3199/overlay；先启用 UI，再按「输出与捕获」中的画面尺寸设置浏览器源。",
    "10. 在「比赛准备」统一配置赛制、队伍阵容、地图 BP 和素材；在「导播总览」切换场景、公告、观战卡和图层，展开换图区修改地图与系列赛比分。",
    "11. 在「自定义」按 SteamID64 设置选手显示名、头像和半身立绘。画布中的选手图片可跟随当前观战选手、左右队伍槽位或固定 SteamID，换人时自动更新。",
    "12. 画布顶部「设置控件」可创建自定义主页面控件，选择页面、分组、位置及顺序，再绑定到文字或图片。已有配置也可创建关联控件，始终使用同一份值。控件与画布草稿一同保存。",
    "13. 布局为独立完整 UI。导出包含全部持久化设置、控件、字体及素材；启用方案会恢复其中的赛事与包装设置，本机显示器选择保留。旧布局导入时使用当前设置补全后升级。",
    "14. 在图层属性的「什么时候显示？」组合开关、GSI和图层显隐，并配置如果/否则动作。文字角点直接改变显示区域，Alt拖动保留缩放，溢出可显示、裁切或省略。",
    "15. 导播总览的「背景音乐与音效」可设置暂停/胜利音乐、阵营分轨、续播和淡入淡出，画布「音频」可加入GSI播放规则。预览不会自动播音；OBS请开启浏览器源音频控制，浏览器提示时点击「启用音频」。",
    "16. 「连接与设置」的「程序配置包」可导出或导入 .fluentconfig 完整配置（设置、全部布局与上传素材，不含账号凭据和 GSI 密钥）；导入前会保留本机备份，在团队空间中导入会同步给全部成员。",
  ].join("\r\n"), "utf8");
  const basename = `${productName.replaceAll(' ', '-')}-${version}-win32-x64`;
  const archive = path.join(candidate, basename + '.zip'), installer = path.join(candidate, basename + '-Setup.exe');
  await run(process.execPath, [path.join(root, 'scripts/create-update-package.mjs'), '--client', clientOutput, '--channel', replayBuild ? 'replay' : 'lts', '--output', archive]);
  await run(process.execPath, [path.join(root, 'scripts/build-installer.mjs'), '--channel', replayBuild ? 'replay' : 'lts', '--input', archive, '--output', installer]);
  const entries = [archive, archive + '.json', installer, installer + '.json'].map(filename => ({ stage: filename, target: path.join(buildRoot, 'releases', path.basename(filename)), immutable: true }));
  let delivery;
  if ((!releaseOnly || args.has('--publish')) && !replayBuild) {
    delivery = await prepareDelivery({ root, outputRoot });
    await run(process.execPath, [path.join(root, 'scripts/verify-delivery.mjs'), '--directory', delivery.stage, '--install-production']);
  }
  if (!releaseOnly && !replayBuild) {
    const client = path.join(candidate, 'client'); fs.cpSync(clientOutput, client, { recursive: true });
    entries.push({ stage: client, target: path.join(outputRoot, '客户端') }, ...delivery.entries);
    const primary = path.join(candidate, 'Fluent Studio Setup.exe'); fs.copyFileSync(installer, primary);
    const metadata = JSON.parse(fs.readFileSync(installer + '.json', 'utf8'));
    fs.writeFileSync(primary + '.json', JSON.stringify({ ...metadata, file: path.basename(primary) }, null, 2) + '\n');
    entries.push({ stage: primary, target: path.join(outputRoot, path.basename(primary)) }, { stage: primary + '.json', target: path.join(outputRoot, path.basename(primary) + '.json') });
  }
  const promotion = promoteArtifacts(entries, { root: outputRoot, backupRoot: backups, journalPath: path.join(buildRoot, 'build-status.json') });
  try {
    if (args.has('--publish')) {
      promotion.record('publishing-ui');
      await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts/protect-publish.ps1')]);
      promotion.record('ui-published'); promotion.record('publishing-installer');
      await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts/publish-client-release.ps1')]);
      promotion.record('installer-published');
    }
    promotion.complete();
  } catch (error) {
    promotion.record('publication-failed', { error: error.message, remoteState: 'Check remote active version before retry; UI may already be published.' });
    promotion.rollback(error.message); throw error;
  }
  log(`构建与本地交付验证完成，恢复记录：${promotion.journalPath}`);
  log(`已有交付备份保留在：${backups}`);
  log(`云端发布包：${bundlePath}`);
}

main().catch((error) => {
  process.stderr.write(`[保护构建失败] ${error.stack || error}\n`);
  // electron-builder installs lifecycle handlers which may clear exitCode.
  // End explicitly so .cmd/.ps1 and CI never report a failed build as successful.
  process.exit(1);
});
