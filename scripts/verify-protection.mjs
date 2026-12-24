import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import * as asar from "@electron/asar";
import { getCurrentFuseWire, FuseV1Options } from "@electron/fuses";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const optionIndex = args.indexOf("--client");
const client = path.resolve(optionIndex < 0 ? path.join(root, "..", "客户端") : args[optionIndex + 1]);
const archive = path.join(client, "resources", "app.asar");
const executable = path.join(client, args.includes("--replay") ? "Fluent Studio Replay.exe" : "Fluent Studio.exe");
function normalized(filename) { return filename.replaceAll("\\", "/").replace(/^\/+/, ""); }
function extract(filename) { return asar.extractFile(archive, path.normalize(filename)); }

// 通过静态读取检查 ASAR 内容、版本配置和 EXE 的 Electron 熔断状态，供构建流程在交付前验收。
export async function verifyProtection() {
  assert.ok(fs.existsSync(executable), "Packaged EXE is missing");
  assert.ok(fs.existsSync(archive), "app.asar is missing");
  for (const icon of ['layout-file.ico', 'config-package.ico', 'fluentcampath.ico']) {
    const packaged = path.join(client, icon), source = path.join(root, 'public', icon);
    assert.ok(fs.existsSync(packaged), `${icon} file association icon is missing from the installed client`);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(packaged)).digest('hex'), crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex'), `${icon} differs from the source file association icon`);
  }
  assert.ok(!fs.existsSync(path.join(client, "resources", "app")), "Loose app/ directory must not bypass ASAR loading");
  const entries = asar.listPackage(archive).map(normalized);
  const forbidden = entries.filter((name) => /(^|\/)(src|server|shared|cloud|dist|ui-dist|cloud-ui|\.git|\.local|node_modules)(\/|$)|\.(map|tsx?|jsx|env|pem|key|sqlite|db|bundle\.gz)$/i.test(name));
  assert.deepEqual(forbidden, [], `Private/source files found inside client: ${forbidden.join(", ")}`);
  assert.ok(entries.includes("electron/main.jsc"), "Native bytecode is missing");
  assert.ok(entries.includes("client/ui.enc"), "Encrypted resident UI is missing");
  const loader = extract("electron/main.cjs").toString("utf8");
  assert.ok(loader.length < 500 && loader.includes("main.jsc"), "Main JS must contain only the bytecode loader");
  const bytecode = extract("electron/main.jsc");
  assert.ok(bytecode.length > 1000, "Native bytecode is invalid");
  const encryptedUi = extract("client/ui.enc");
  assert.ok(encryptedUi.length > 1000, "Encrypted resident UI is unexpectedly small");
  assert.throws(() => gunzipSync(encryptedUi), "Resident UI must be encrypted, not merely gzip-compressed");
  assert.ok(!encryptedUi.includes(Buffer.from("<!DOCTYPE html>")), "Resident UI contains raw HTML");
  const config = JSON.parse(extract("client/config.json").toString("utf8"));
  const packagedInfo = JSON.parse(extract("package.json").toString("utf8"));
  assert.equal(config.uiVersion, args.includes('--replay') ? packagedInfo.version + '-replay' : packagedInfo.version, "Client metadata and pinned cloud UI version must match its channel");
  assert.equal(new URL(config.apiUrl).protocol, "https:", "Production API must use HTTPS");
  assert.equal(crypto.createPublicKey(config.publicKey).asymmetricKeyType, "ed25519", "Client must pin an Ed25519 public key");
  assert.ok(!JSON.stringify(config).includes("PRIVATE KEY"), "Private key leaked in client config");
  assert.deepEqual(Object.keys(config).sort(), ["apiUrl", "publicKey", "uiVersion"], "Client config must not contain a resident UI key or encryption parameters");
  assert.deepEqual(entries.filter((name) => name.startsWith("client/bootstrap")), [], "A separate plaintext login UI must not be shipped");
  const allowedScripts = new Set(["electron/main.cjs", "electron/preload.cjs", "electron/overlay-preload.cjs", "bytecode-loader.cjs"]);
  const unexpectedScripts = entries.filter((name) => /\.(c?js|mjs)$/i.test(name) && !allowedScripts.has(name));
  assert.deepEqual(unexpectedScripts, [], `Unexpected plaintext script in protected client: ${unexpectedScripts.join(", ")}`);
  for (const name of entries.filter((name) => /\.(c?js|mjs|json|html|txt|css|svg)$/i.test(name))) {
    const contents = extract(name).toString("utf8");
    assert.ok(!/BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY|SMTP_PASSWORD\s*[=:]\s*["']?[^\s"']{4}/.test(contents), `Secret-like content found in ${name}`);
    assert.ok(!/sourceMappingURL=data:|\.js\.map(?:["'\s]|$)/.test(contents), `Source map found in ${name}`);
  }
  const fuses = await getCurrentFuseWire(executable);
  for (const fuse of [FuseV1Options.RunAsNode, FuseV1Options.EnableNodeOptionsEnvironmentVariable, FuseV1Options.EnableNodeCliInspectArguments, FuseV1Options.GrantFileProtocolExtraPrivileges])
    assert.equal(fuses[fuse], 48, `Fuse ${FuseV1Options[fuse]} must be disabled`);
  for (const fuse of [FuseV1Options.EnableCookieEncryption, FuseV1Options.EnableEmbeddedAsarIntegrityValidation, FuseV1Options.OnlyLoadAppFromAsar])
    assert.equal(fuses[fuse], 49, `Fuse ${FuseV1Options[fuse]} must be enabled`);
  return { ok: true, archiveEntries: entries.length, nativeBytecodeBytes: bytecode.length, encryptedUiBytes: encryptedUi.length, apiUrl: config.apiUrl, uiVersion: config.uiVersion, fuses: "verified", signed: false };
}

async function smoke() {
  const server = await import("node:net");
  const port = args.includes('--replay') ? 3209 : 3199;
  const probe = server.createServer();
  await new Promise((resolve, reject) => probe.once("error", () => reject(new Error(`Port ${port} is occupied. Close the currently running Fluent client before packaged smoke verification.`))).listen(port, "127.0.0.1", resolve));
  await new Promise((resolve) => probe.close(resolve));
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-packaged-smoke-'));
  const environment = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.NODE_OPTIONS;
  delete environment.FLUENT_DEV_URL;
  delete environment.FLUENT_EXTERNAL_SERVER;
  delete environment.FLUENT_PORT;
  delete environment.FLUENT_INSTANCE_DIR;
  const child = spawn(executable, ["--start-hidden", "--user-data-dir=" + profile], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: environment });
  let diagnostic = "";
  child.stdout.on("data", (data) => { diagnostic = (diagnostic + data.toString()).slice(-6000); });
  child.stderr.on("data", (data) => { diagnostic = (diagnostic + data.toString()).slice(-6000); });
  try {
    let account;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && child.exitCode === null) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/account`, { signal: AbortSignal.timeout(1000) });
        if (response.ok) { account = await response.json(); break; }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    assert.ok(account, `Packaged EXE did not start its account bridge (exit=${child.exitCode}, signal=${child.signalCode}): ${diagnostic}`);
    assert.equal(account.usageEnabled, false, "Starting the app must not automatically enable metered usage");
    assert.ok(!account.usage?.allowed, "Startup must not silently grant an active usage lease");
    let homepage;
    const uiDeadline = Date.now() + 10000;
    while (Date.now() < uiDeadline) {
      homepage = await fetch(`http://127.0.0.1:${port}/`);
      if (homepage.ok) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(homepage.ok, "Resident Studio entry did not load");
    const entry = await homepage.text();
    assert.ok(/\/assets\/[^"']+\.js/.test(entry), "Startup must serve the resident React Studio");
    assert.ok(!/\/account\/app\.js/.test(entry), "Startup must not switch to a separate account application");
    const settings = await fetch(`http://127.0.0.1:${port}/api/settings`);
    assert.equal(settings.status, 200, "Resident Studio must be able to read its control settings while usage is off");
    const source = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    if (JSON.parse(extract('package.json').toString('utf8')).version === source.version) {
      const values = await settings.json();
      assert.equal(values.broadcast.pauseBrowserAudio, true);
      assert.equal(values.broadcast.pauseSystemAudio, true);
    }
    const privateState = await fetch(`http://127.0.0.1:${port}/api/state`);
    assert.ok([401, 402, 403].includes(privateState.status), "Live game state must remain locked while usage is off");
    const mutation = await fetch(`http://127.0.0.1:${port}/api/mode`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"mode":"demo"}' });
    assert.equal(mutation.status, args.includes('--replay') ? 403 : 200,
      args.includes('--replay') ? 'Replay must reject main-client game mutations' : 'Configuration actions remain available while output is off');
    const overlay = await fetch(`http://127.0.0.1:${port}/overlay`);
    const overlayText = await overlay.text();
    assert.equal(overlay.status, 200);
    assert.match(overlayText, /\/account\/output-wait\.js/, "Inactive capture must wait for the operator to enable output");
    assert.doesNotMatch(overlayText, /\/assets\/[^"']+\.js/, "Inactive capture must not load the Studio");
    const result = { launched: true, accountBridge: true, residentStudio: true, usageEnabled: false, controlSettings: settings.status, privateGameState: privateState.status, gameMutation: mutation.status, captureWaitsForOutput: true };
    if (args.includes("--browser")) {
      const { chromium } = await import("playwright");
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1480, height: 1000 } });
        const chinese = JSON.parse(fs.readFileSync(path.join(root, 'public/locales/zh-CN.json'), 'utf8')).messages;
        const label = text => chinese[text] || text;
        const errors = [];
        const requested = [];
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("request", (request) => requested.push(new URL(request.url()).pathname));
        await page.goto(`http://127.0.0.1:${port}/`);
        await page.locator('.studio-shell, [data-language-gate="true"]').first().waitFor();
        if (await page.locator('[data-language-gate="true"]').isVisible()) {
          await page.getByRole('button', { name: '简体中文', exact: true }).click();
          await page.locator('[data-language-confirm="true"]').click();
        }
        await page.locator(".studio-shell").waitFor().catch(async error => {
          throw new Error(`${error.message}\nBrowser errors: ${JSON.stringify(errors)}\nPage: ${(await page.locator('body').innerText()).slice(0, 1800)}`);
        });
        const toggle = page.getByRole("switch", { name: label("启用 UI"), exact: true });
        await toggle.waitFor();
        assert.equal(await toggle.getAttribute("aria-checked"), "false", "Resident Studio must start with usage disabled");
        assert.equal(await page.locator("iframe").count(), 0, "Disabled Studio must not create a preview iframe");
        const navigation = page.locator(".sidebar nav");
        for (const name of ['导播总览', '比赛准备', '自定义', '原生小地图', '输出与捕获', '连接与设置'])
          assert.equal(await navigation.getByRole('button', { name: label(name), exact: true }).isEnabled({ timeout: 3000 }).catch(async error => {
            throw new Error(`${error.message}\nNavigation: ${JSON.stringify(await navigation.locator('button').evaluateAll(nodes => nodes.map(node => ({ label: node.getAttribute('aria-label'), text: node.textContent }))))}`);
          }), true, name);
        assert.equal(await navigation.getByRole("button", { name: label('画布编辑'), exact: true }).isDisabled(), true, "Logged-out canvas remains role-locked");
        assert.equal(await navigation.getByRole("button", { name: label('团队空间'), exact: true }).isDisabled(), true, "Logged-out workspace remains role-locked");
        const shell = await page.locator(".studio-shell").elementHandle();
        const identity = page.locator(".account-identity");
        await identity.waitFor();
        const accountDialog = await identity.getAttribute("aria-label");
        await identity.click();
        await page.getByRole("dialog").waitFor();
        assert.equal(await shell.evaluate((node) => node.isConnected && node === document.querySelector(".studio-shell")), true, "Opening the account dialog must keep the same Studio mounted");
        await page.getByRole("button", { name: label("关闭账号窗口"), exact: true }).click();
        const graphPath = path.join(root, "build-online", "cloud-ui", "management-graph.json");
        if (fs.existsSync(graphPath)) {
          const graph = JSON.parse(fs.readFileSync(graphPath, "utf8"));
          assert.deepEqual(requested.filter((url) => graph.cloudOnlyCode.includes(url.replace(/^\//, ""))), [], "Disabled Studio tried to load cloud-only HUD code");
        }
        const output = path.join(root, "test-results");
        fs.mkdirSync(output, { recursive: true });
        await page.screenshot({ path: path.join(output, "packaged-resident-studio.png"), fullPage: true });
        assert.deepEqual(errors, [], "Packaged resident Studio raised browser errors");
        result.browser = { studioMounted: true, usageOff: true, noPreview: true, ordinaryConfigurationAvailable: true, paidNavigationLocked: true, noHudRequested: true, sameStudioForAccount: true, accountDialog };
      } finally { await browser.close(); }
    }
    return result;
  } finally {
    if (child.exitCode === null) child.kill();
    await Promise.race([new Promise((resolve) => child.once("exit", resolve)), new Promise((resolve) => setTimeout(resolve, 3000))]);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

try {
  const result = await verifyProtection();
  if (args.includes("--smoke")) result.smoke = await smoke();
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch (error) {
  process.stderr.write(`Protection verification failed: ${error.stack || error}\n`);
  process.exitCode = 1;
}
