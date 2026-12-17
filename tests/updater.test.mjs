import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { EventEmitter } from 'node:events';
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {
  createUpdater,
  compareVersions,
  validateReleaseEnvelope,
  extractUpdateZip,
  downloadVerifiedRelease,
  resolveDownloadRelease,
  validateDownloadDescriptor,
  probeWritable,
  zipEntryPath,
  DELTA_BLOCK_SIZE,
  readJsonWithRetry,
} = require("../electron/updater.cjs");
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const apiUrl = "https://fluentapi.shamirocloud.cn";
const hash = (data) => crypto.createHash("sha256").update(data).digest("hex");
const sign = (payload) => ({
  payload,
  signature: crypto
    .sign(null, Buffer.from(JSON.stringify(payload)), privateKey)
    .toString("base64"),
});
const release = (extra = {}) => ({
  version: "2.5.1",
  channel: "lts",
  platform: "win32",
  arch: "x64",
  url: apiUrl + "/v1/client/releases/download?version=2.5.1",
  sha256: "a".repeat(64),
  size: 400,
  publishedAt: Date.now() - 1000,
  notes: "Release notes",
  packageFormat: "zip",
  ...extra,
});
test("update helper readiness retries transient Windows file locks", async () => {
  let attempts = 0;
  const ready = await readJsonWithRetry("helper-ready.json", {
    deadline: Date.now() + 1000,
    readFile: async () => {
      attempts++;
      if (attempts < 3) {
        const error = new Error("The marker is briefly locked by Windows.");
        error.code = "EBUSY";
        throw error;
      }
      return '\ufeff{"token":"ready"}';
    },
  });
  assert.deepEqual(ready, { token: "ready" });
  assert.equal(attempts, 3);
});

test("update helper readiness does not retry permanent file errors", async () => {
  let attempts = 0;
  await assert.rejects(
    readJsonWithRetry("helper-ready.json", {
      deadline: Date.now() + 1000,
      readFile: async () => {
        attempts++;
        throw Object.assign(new Error("Permission denied."), {
          code: "EINVAL",
        });
      },
    }),
    { code: "EINVAL" },
  );
  assert.equal(attempts, 1);
});

function crc32(bytes) {
  let result = -1;
  for (const byte of bytes) {
    result ^= byte;
    for (let bit = 0; bit < 8; bit++)
      result = (result >>> 1) ^ (0xedb88320 & -(result & 1));
  }
  return (result ^ -1) >>> 0;
}
function zip(entries) {
  const locals = [],
    central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.path),
      data = Buffer.from(entry.data || ""),
      crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x314, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x800, 8);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(entry.expanded ?? data.length, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    central.push(record, name);
    offset += 30 + name.length + data.length;
  }
  const table = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, table, end]);
}
const appZip = () =>
  zip([
    { path: "Fluent Studio.exe", data: "signed-executable-content" },
    { path: "resources/app.asar", data: "signed-asar-content" },
  ]);
async function fixture(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-updater-"));
  try {
    return await run(directory);
  } finally {
    assert.ok(
      path.dirname(directory) === os.tmpdir() &&
        path.basename(directory).startsWith("fluent-updater-"),
    );
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
test("release signatures pin origin, platform, channel, bounds and monotonic versions", () => {
  assert.equal(compareVersions("2.10.0", "2.9.9"), 1);
  assert.equal(compareVersions("2.5.0", "2.5.0"), 0);
  const options = { apiUrl, publicKey, currentVersion: "2.5.0" };
  assert.equal(
    validateReleaseEnvelope(sign(release()), options).version,
    "2.5.1",
  );
  const bad = sign(release());
  bad.payload.notes += "tampered";
  assert.throws(() => validateReleaseEnvelope(bad, options), /签名/);
  for (const patch of [
    { version: "2.4.9" },
    { version: "2.5.0" },
    { version: "2.5.1-beta" },
    { channel: "beta" },
    { arch: "arm64" },
    { platform: "linux" },
    { url: "https://external.example/update.zip" },
    {
      url: "http://fluentapi.shamirocloud.cn/v1/client/releases/download?version=2.5.1",
    },
    { url: apiUrl + "/untrusted?version=2.5.1" },
    { size: 2 ** 40 },
    { sha256: "bad" },
    { notes: 123 },
  ])
    assert.throws(() => validateReleaseEnvelope(sign(release(patch)), options));
});

test("release dates accept the production epoch-millisecond contract and legacy ISO dates with bounded timestamps", () => {
  const options = { apiUrl, publicKey, currentVersion: "2.4.1" };
  const production = release({
    version: "2.5.0",
    url: apiUrl + "/v1/client/releases/download?version=2.5.0",
    size: 173626703,
    sha256: "f019112066bc95eb60a2c4e390f8324c68b1f1042ea9e1502560ecad65b9afd6",
    publishedAt: 1794698329053,
  });
  assert.equal(
    validateReleaseEnvelope(sign(production), options).publishedAt,
    production.publishedAt,
  );
  const legacy = new Date(production.publishedAt).toISOString();
  assert.equal(
    validateReleaseEnvelope(sign({ ...production, publishedAt: legacy }), options)
      .publishedAt,
    legacy,
  );
  for (const publishedAt of [
    NaN,
    Infinity,
    -1,
    0,
    1.5,
    Number.MAX_SAFE_INTEGER,
    Date.now() + 10 * 60 * 1000,
    "1794698329053",
    "not-a-date",
    null,
    {},
  ])
    assert.throws(
      () => validateReleaseEnvelope(sign({ ...production, publishedAt }), options),
      /更新清单内容无效/,
    );
});

test('Replay checks its signed channel, pins its own downloads, and does not install while capturing', async () => fixture(async directory => {
  const signed = sign(release({ channel: 'replay', url: apiUrl + '/v1/client/releases/download?version=2.5.1&channel=replay' }));
  const opts = { apiUrl, publicKey, currentVersion: '2.5.0', channel: 'replay' };
  assert.throws(() => validateReleaseEnvelope(sign(release()), opts), /不适用/);
  assert.throws(() => validateReleaseEnvelope(signed, { ...opts, channel: 'lts' }), /不适用/);
  assert.throws(() => validateReleaseEnvelope(sign({ ...signed.payload, url: release().url }), opts), /下载地址/);
  const descriptor = { version: '2.5.1', filename: 'Replay.zip', sha256: signed.payload.sha256, size: 400,
    expiresAt: Date.now() + 300000, url: `https://cn-nb2.rains3.com/fluentstudio/releases/replay/win32/x64/2.5.1/${signed.payload.sha256}.zip?temporary=fixture` };
  assert.throws(() => validateDownloadDescriptor({ ...descriptor, url: descriptor.url.replace('/replay/', '/lts/') }, signed.payload), /签名清单/);
  const resolved = await resolveDownloadRelease(signed.payload, { apiUrl, fetchImpl: async url => {
    assert.equal(new URL(url).searchParams.get('channel'), 'replay');
    return Response.json(descriptor);
  } });
  assert.equal(resolved.url, descriptor.url);
  const updater = createUpdater({ ...opts, appDir: directory, dataDir: directory, canInstall: () => false,
    fetchImpl: async url => {
      assert.equal(new URL(url).searchParams.get('channel'), 'replay');
      return Response.json(signed);
    } });
  try {
    assert.equal((await updater.check()).phase, 'available');
    await assert.rejects(updater.install(), /停止副机录制/);
  } finally { updater.close(); }
}));
test("signed differential update downloads only changed files and falls back when the installed base differs", async () => {
  for (const corruptBase of [false, true]) await fixture(async (directory) => {
    const installDir = path.join(directory, 'app');
    const dataDir = path.join(directory, 'profile');
    await fsp.mkdir(path.join(installDir, 'resources'), { recursive: true });
    await fsp.mkdir(dataDir);
    const exe = 'Fluent Studio.exe', asar = 'resources/app.asar';
    const baseBlock = 'a'.repeat(DELTA_BLOCK_SIZE), patchBlock = 'b'.repeat(DELTA_BLOCK_SIZE);
    const exeBody = baseBlock + patchBlock, newBody = 'new application resource';
    await fsp.writeFile(path.join(installDir, exe), (corruptBase ? 'x'.repeat(baseBlock.length) : baseBlock) + baseBlock);
    await fsp.writeFile(path.join(installDir, asar), 'old application resource');
    await fsp.writeFile(path.join(installDir, 'removed.dat'), 'old installed asset');
    const from = '2.5.0', version = '2.5.1';
    const index = { schema: 1, from, version, files: [
      { path: exe, size: exeBody.length, sha256: hash(exeBody), changed: true, blocks: [1] },
      { path: asar, size: newBody.length, sha256: hash(newBody), changed: true },
      { path: 'new-file.dat', size: 5, sha256: hash('added'), changed: true },
    ] };
    const deltaBody = zip([
      { path: '.fluent-delta.json', data: JSON.stringify(index) }, { path: asar, data: newBody },
      { path: 'new-file.dat', data: 'added' }, { path: exe, data: patchBlock },
    ]);
    const fullBody = zip([
      { path: exe, data: exeBody }, { path: asar, data: newBody },
      { path: 'new-file.dat', data: 'added' }, { path: 'runtime.dat', data: 'x'.repeat(4000) },
    ]);
    const delta = { from, sha256: hash(deltaBody), size: deltaBody.length };
    const payload = release({ deltas: [{ ...delta, from: '2.4.9' }, delta], sha256: hash(fullBody), size: fullBody.length });
    const direct = `https://cn-nb2.rains3.com/fluentstudio/releases/lts/win32/x64/${version}/delta/${from}/${delta.sha256}.zip`;
    const transfers = [];
    let staged;
    const updater = createUpdater({
      apiUrl, publicKey, currentVersion: from, appDir: installDir, dataDir, helperText: 'mock',
      fetchImpl: async (value) => {
        const u = new URL(value);
        if (u.pathname.endsWith('/latest')) return Response.json(sign(payload));
        if (u.pathname.endsWith('/download-link')) {
          if (!u.searchParams.has('from')) return new Response(null, { status: 404 });
          assert.equal(u.searchParams.get('from'), from);
          assert.equal(u.searchParams.get('version'), version);
          return Response.json({ version, ...delta, url: direct, filename:'delta.zip', expiresAt:Date.now()+300000 });
        }
        if (u.href === direct) { transfers.push('delta'); return new Response(deltaBody); }
        transfers.push('full'); return new Response(fullBody);
      },
      launchHelper(_file, planFile) {
        const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
        staged = plan.stageDir;
        fs.writeFileSync(path.join(plan.transactionDir, 'helper-ready.json'), JSON.stringify({ token: plan.token }));
        return new EventEmitter();
      },
    });
    try {
      assert.equal((await updater.check()).release.updatePolicy, 'optional');
      assert.equal((await updater.install()).phase, 'installing');
      assert.deepEqual(transfers, corruptBase ? ['delta', 'full'] : ['delta']);
      assert.equal(await fsp.readFile(path.join(staged, asar), 'utf8'), newBody);
      assert.equal(await fsp.readFile(path.join(staged, exe), 'utf8'), exeBody);
      assert.equal(await fsp.readFile(path.join(staged, 'new-file.dat'), 'utf8'), 'added');
      assert.equal(fs.existsSync(path.join(staged, 'removed.dat')), false);
      assert.equal(await fsp.readFile(path.join(installDir, asar), 'utf8'), 'old application resource');
    } finally { updater.close(); }
  });
});

test("silent policy waits for idle and required policy defers while output is active", async () => {
  for (const updatePolicy of ['silent', 'required']) await fixture(async (directory) => {
    const appDir = path.join(directory, 'app'), dataDir = path.join(directory, 'profile');
    await fsp.mkdir(appDir); await fsp.mkdir(dataDir);
    let idle = false, resolveDownload, downloads = 0, launches = 0;
    const received = Promise.withResolvers();
    const body = appZip();
    const payload = release({ updatePolicy, sha256: hash(body), size: body.length });
    const updater = createUpdater({
      apiUrl, publicKey, currentVersion: '2.5.0', appDir, dataDir, helperText: 'mock',
      canAutoInstall: () => idle, canPromptRequired: () => idle,
      fetchImpl: async (url) => {
        const pathname = new URL(url).pathname;
        if (pathname.endsWith('/latest')) return Response.json(sign(payload));
        if (pathname.endsWith('/download-link')) return new Response(null, {status:404});
        downloads++;
        received.resolve();
        return new Promise(resolve => { resolveDownload = () => resolve(new Response(body)); });
      },
      launchHelper(_file, planFile) {
        launches++;
        const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
        fs.writeFileSync(path.join(plan.transactionDir, 'helper-ready.json'), JSON.stringify({ token: plan.token }));
        return new EventEmitter();
      },
    });
    try {
      assert.equal((await updater.check()).deferred, updatePolicy === 'required');
      updater.tryAutomaticUpdate();
      if (updatePolicy === 'required') await assert.rejects(() => updater.install(), /直播输出/);
      assert.equal(downloads, 0);
      idle = true;
      updater.tryAutomaticUpdate();
      if (updatePolicy === 'required') assert.equal(downloads, 0);
      const pending = updater.install();
      await received.promise;
      assert.equal(updater.getState().canCancel, updatePolicy !== 'required');
      if (updatePolicy === 'silent') idle = false;
      resolveDownload();
      assert.equal((await pending).phase, updatePolicy === 'silent' ? 'available' : 'installing');
      assert.equal(launches, updatePolicy === 'silent' ? 0 : 1);
    } finally { updater.close(); }
  });
});

test("verified downloads reject wrong hashes, short bodies and oversized streams", async () =>
  fixture(async (directory) => {
    const data = Buffer.from("verified archive");
    for (const [index, declared] of [
      { size: data.length, sha256: "a".repeat(64) },
      { size: data.length + 1, sha256: hash(data) },
      { size: data.length - 1, sha256: hash(data) },
    ].entries()) {
      await assert.rejects(
        downloadVerifiedRelease(
          { ...declared, url: apiUrl },
          path.join(directory, index + ".zip"),
          { fetchImpl: async () => new Response(data) },
        ),
      );
    }
    await downloadVerifiedRelease(
      { size: data.length, sha256: hash(data), url: apiUrl },
      path.join(directory, "valid.zip"),
      { fetchImpl: async () => new Response(data) },
    );
    assert.deepEqual(fs.readFileSync(path.join(directory, "valid.zip")), data);
  }));

test('version-bound direct download descriptors match the signed release and trust only the configured S3 object', async () => fixture(async directory => {
  const data=Buffer.from('verified direct transport fixture'),info=release({packageFormat:'installer',size:data.length,sha256:hash(data)});
  const descriptor={version:info.version,url:`https://cn-nb2.rains3.com/fluentstudio/releases/lts/win32/x64/${info.version}/${info.sha256}.exe?temporary=fixture`,size:info.size,sha256:info.sha256,expiresAt:Date.now()+300000,filename:'Fluent Studio Setup.exe'};
  const requests=[];
  await downloadVerifiedRelease(info,path.join(directory,'direct.exe'),{apiUrl,fetchImpl:async(url,options)=>{requests.push({url:String(url),options});return String(url).includes('/download-link?')?Response.json(descriptor):new Response(data);}});
  assert.equal(new URL(requests[0].url).origin,apiUrl);assert.equal(new URL(requests[0].url).searchParams.get('version'),info.version);assert.equal(new URL(requests[1].url).hostname,'cn-nb2.rains3.com');assert.ok(requests.every(request=>request.options.redirect==='error'));assert.deepEqual(fs.readFileSync(path.join(directory,'direct.exe')),data);
  for(const patch of [{version:'9.9.9'},{sha256:'f'.repeat(64)},{size:123},{expiresAt:Date.now()-1},{expiresAt:Date.now()+3600000},{url:descriptor.url.replace('cn-nb2.rains3.com','untrusted.example')},{url:descriptor.url.replace('https:','http:')},{url:descriptor.url.replace('/2.5.1/','/2.5.0/')},{filename:'../../evil.exe'}])assert.throws(()=>validateDownloadDescriptor({...descriptor,...patch},info));
  let oldProxy=false;await downloadVerifiedRelease(info,path.join(directory,'proxy.exe'),{apiUrl,fetchImpl:async url=>{if(String(url).includes('/download-link?'))return new Response(null,{status:404});oldProxy=true;assert.equal(String(url),info.url);return new Response(data);}});assert.equal(oldProxy,true);
  await assert.rejects(resolveDownloadRelease(info,{apiUrl,fetchImpl:async()=>Response.json({...descriptor,sha256:'0'.repeat(64)})}),/签名清单/);
}));
test("ZIP staging rejects traversal, absolute paths, links, duplicate Windows names, ADS and expansion bombs before touching app files", async () =>
  fixture(async (directory) => {
    let index = 0;
    for (const entry of [
      { path: "../escape.txt" },
      { path: "/absolute.txt" },
      { path: "C:/escape.txt" },
      { path: "dir\\escape.txt" },
      { path: "dir/file.exe:ads" },
      { path: "CON.txt" },
      { path: "dir/hidden. " },
      { path: "linked", mode: 0o120777 },
      { path: "bomb", expanded: 2 ** 31 },
    ]) {
      const file = path.join(directory, "bad" + index + ".zip");
      fs.writeFileSync(
        file,
        zip([
          { path: "Fluent Studio.exe" },
          { path: "resources/app.asar" },
          entry,
        ]),
      );
      await assert.rejects(
        extractUpdateZip(file, path.join(directory, "stage" + index)),
      );
      index++;
    }
    const duplicate = path.join(directory, "duplicate.zip");
    fs.writeFileSync(
      duplicate,
      zip([
        { path: "Fluent Studio.exe" },
        { path: "resources/app.asar" },
        { path: "RESOURCES/APP.ASAR" },
      ]),
    );
    await assert.rejects(
      extractUpdateZip(duplicate, path.join(directory, "duplicate-stage")),
    );
    const valid = path.join(directory, "valid.zip");
    fs.writeFileSync(valid, appZip());
    await extractUpdateZip(valid, path.join(directory, "valid-stage"));
    assert.equal(
      fs.readFileSync(
        path.join(directory, "valid-stage/resources/app.asar"),
        "utf8",
      ),
      "signed-asar-content",
    );
    assert.throws(() => zipEntryPath("../outside"));
  }));
test("read-only install paths are rejected before a package is downloaded", async () =>
  fixture(async (directory) => {
    const app = path.join(directory, "app");
    fs.mkdirSync(app);
    fs.chmodSync(app, 0o555);
    try {
      await assert.rejects(probeWritable(app), /不可写/);
    } finally {
      fs.chmodSync(app, 0o755);
    }
  }));
test("a signed available release does not install until explicitly requested, and verified replacement is deferred to a ready helper", async () =>
  fixture(async (directory) => {
    const app = path.join(directory, "app"),
      userData = path.join(directory, "user-data");
    fs.mkdirSync(app);
    fs.mkdirSync(userData);
    fs.writeFileSync(path.join(app, "original.txt"), "original");
    fs.writeFileSync(
      path.join(userData, "account.bin"),
      "account-secret-fixture",
    );
    const data = appZip(),
      info = sign(release({ size: data.length, sha256: hash(data) }));
    let downloads = 0,
      prepared = 0,
      quit = 0,
      planFile;
    const updater = createUpdater({
      apiUrl,
      publicKey,
      currentVersion: "2.5.0",
      appDir: app,
      dataDir: userData,
      helperText: "# fixture",
      fetchImpl: async (url) => {
        if (String(url).includes("/latest"))
          return new Response(JSON.stringify(info));
        if (String(url).includes('/download-link?')) return new Response(null,{status:404});
        downloads++;
        return new Response(data);
      },
      prepareToQuit: async () => {
        prepared++;
      },
      quit: () => {
        quit++;
      },
      launchHelper: (_script, filename) => {
        planFile = filename;
        const plan = JSON.parse(fs.readFileSync(filename, "utf8"));
        fs.writeFileSync(
          path.join(path.dirname(filename), "helper-ready.json"),
          "\ufeff" + JSON.stringify({ token: plan.token }),
        );
      },
    });
    await updater.check();
    assert.equal(updater.getState().phase, "available");
    assert.equal(downloads, 0);
    assert.equal(quit, 0);
    await updater.install();
    assert.equal(downloads, 1);
    assert.equal(prepared, 1);
    assert.equal(quit, 1);
    assert.equal(updater.getState().phase, "installing");
    assert.equal(
      fs.readFileSync(path.join(app, "original.txt"), "utf8"),
      "original",
      "native preparation never replaces the running app",
    );
    assert.equal(
      fs.readFileSync(path.join(userData, "account.bin"), "utf8"),
      "account-secret-fixture",
    );
    assert.ok(fs.existsSync(path.join(path.dirname(planFile), "commit.json")));
    const plan = JSON.parse(fs.readFileSync(planFile, "utf8"));
    const ack = createUpdater({
      apiUrl,
      publicKey,
      currentVersion: "2.5.1",
      appDir: app,
      dataDir: userData,
      argv: [
        "exe",
        "--fluent-update-plan",
        planFile,
        "--fluent-update-token",
        plan.token,
      ],
    });
    assert.equal(await ack.acknowledgeStartup(), true);
    ack.close();
    updater.close();
  }));
test("partial download failure and cancellation leave current app and user data intact", async () =>
  fixture(async (directory) => {
    const app = path.join(directory, "app");
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app, "current.txt"), "unchanged");
    const data = appZip(),
      info = sign(release({ size: data.length, sha256: hash(data) }));
    for (const cancel of [false, true]) {
      let updater,
        quit = 0,
        launched = 0;
      updater = createUpdater({
        apiUrl,
        publicKey,
        currentVersion: "2.5.0",
        appDir: app,
        dataDir: directory,
        helperText: "# fixture",
        quit: () => quit++,
        launchHelper: () => launched++,
        fetchImpl: async (url) => {
          if (String(url).includes("/latest"))
            return new Response(JSON.stringify(info));
          if (String(url).includes('/download-link?')) return new Response(null,{status:404});
          if (!cancel) return new Response(data.subarray(0, 30));
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(data.subarray(0, 20));
                setTimeout(() => {
                  updater.cancel();
                  controller.error(new DOMException("Cancelled", "AbortError"));
                }, 10);
              },
            }),
          );
        },
      });
      await updater.check();
      await updater.install();
      assert.equal(updater.getState().phase, cancel ? "available" : "error");
      assert.equal(quit, 0);
      assert.equal(launched, 0);
      assert.equal(
        fs.readFileSync(path.join(app, "current.txt"), "utf8"),
        "unchanged",
      );
      updater.close();
    }
  }));

test('launcher permission and early-exit errors preserve the running app and record actionable diagnostics',async()=>fixture(async directory=>{
  const app=path.join(directory,'app');fs.mkdirSync(app);fs.writeFileSync(path.join(app,'keep.txt'),'current version');
  const data=appZip(),info=sign(release({size:data.length,sha256:hash(data)}));
  for(const permission of [true,false]){
    let prepared=0,quit=0;
    const updater=createUpdater({apiUrl,publicKey,currentVersion:'2.5.0',appDir:app,dataDir:directory,helperText:'# fixture',fetchImpl:async url=>String(url).includes('/latest')?Response.json(info):String(url).includes('/download-link?')?new Response(null,{status:404}):new Response(data),prepareToQuit:async()=>{prepared++;},quit:()=>{quit++;},launchHelper:()=>{const child=new EventEmitter();queueMicrotask(()=>permission?child.emit('error',Object.assign(new Error('Denied'),{code:'EACCES'})):child.emit('exit',0,null));return child;}});
    await updater.check();await updater.install();assert.equal(updater.getState().phase,'error');assert.match(updater.getState().error,permission?/EACCES/:/exit 0/);assert.equal(prepared,0);assert.equal(quit,0);assert.equal(fs.readFileSync(path.join(app,'keep.txt'),'utf8'),'current version');updater.close();
  }
  const transactions=fs.readdirSync(directory).filter(name=>name.startsWith('.fluent-update-'));assert.equal(transactions.length,2);for(const name of transactions)assert.ok(fs.existsSync(path.join(directory,name,'helper-launch-diagnostic.json')));
}));

test("a restored client reports rollback on startup without silently retrying the failed update", async () =>
  fixture(async (directory) => {
    const app = path.join(directory, "app");
    fs.mkdirSync(app);
    fs.writeFileSync(
      path.join(directory, "update-result.json"),
      "\ufeff" +
        JSON.stringify({
          status: "rolled-back",
          appDir: app,
          version: "2.5.1",
          message: "The new client did not confirm successful startup.",
        }),
    );
    let requests = 0;
    const updater = createUpdater({
      apiUrl,
      publicKey,
      currentVersion: "2.5.0",
      appDir: app,
      dataDir: directory,
      fetchImpl: async () => {
        requests++;
        return new Response(null, { status: 204 });
      },
    });
    updater.start();
    assert.equal(updater.getState().phase, "error");
    assert.equal(updater.getState().recoveryError, true);
    assert.match(updater.getState().error, /已恢复上一版本/);
    assert.match(updater.getState().error, /did not confirm successful startup/);
    assert.equal(requests, 0);
    assert.ok(!fs.existsSync(path.join(directory, "update-result.json")));
    await updater.check();
    assert.equal(updater.getState().phase, "current");
    assert.equal(updater.getState().recoveryError, false);
    assert.equal(requests, 1);
    updater.close();
  }));

test("startup acknowledgment refuses arbitrary paths, wrong tokens and wrong release versions", async () =>
  fixture(async (directory) => {
    const app = path.join(directory, "app");
    fs.mkdirSync(app);
    const transaction = path.join(
      directory,
      ".fluent-update-" + crypto.randomBytes(16).toString("hex"),
    );
    fs.mkdirSync(transaction);
    const token = crypto.randomBytes(32).toString("hex"),
      planFile = path.join(transaction, "plan.json");
    fs.writeFileSync(
      planFile,
      JSON.stringify({
        token,
        version: "2.5.1",
        appDir: app,
        transactionDir: transaction,
        userDataDir: directory,
      }),
    );
    for (const [filename, suppliedToken, version] of [
      [path.join(directory, "outside-plan.json"), token, "2.5.1"],
      [planFile, "wrong", "2.5.1"],
      [planFile, token, "2.5.0"],
    ]) {
      const updater = createUpdater({
        apiUrl,
        publicKey,
        currentVersion: version,
        appDir: app,
        dataDir: directory,
        argv: [
          "exe",
          "--fluent-update-plan",
          filename,
          "--fluent-update-token",
          suppliedToken,
        ],
      });
      assert.equal(await updater.acknowledgeStartup(), false);
      assert.ok(!fs.existsSync(path.join(transaction, "health.json")));
      updater.close();
    }
  }));

async function helperFixture(
  directory,
  shouldAck,
  cancelBeforeCommit = false,
  options = {},
) {
  const app = path.join(directory, "app"),
    transaction = path.join(
      directory,
      ".fluent-update-" + crypto.randomBytes(16).toString("hex"),
    ),
    userData = path.join(directory, "roaming");
  fs.mkdirSync(app);
  fs.mkdirSync(transaction);
  fs.mkdirSync(userData);
  fs.mkdirSync(path.join(transaction, "new-app/resources"), {
    recursive: true,
  });
  fs.writeFileSync(path.join(userData, "account.bin"), "unchanged-profile");
  // GUI-subsystem fixture creates no windows, even when the helper requests a
  // normal application launch. It records STARTUPINFO instead of showing UI.
  const fixtureSource=path.join(directory,'FakeClient.cs'),fixtureExe=path.join(directory,'FakeClient.exe');
  fs.writeFileSync(fixtureSource,`using System;using System.IO;using System.Text;using System.Diagnostics;using System.Threading;using System.Collections.Generic;using System.Runtime.InteropServices;using System.Web.Script.Serialization;
class FakeClient{
[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct STARTUPINFO{public int cb;public IntPtr lpReserved,lpDesktop,lpTitle;public int dwX,dwY,dwXSize,dwYSize,dwXCountChars,dwYCountChars,dwFillAttribute,dwFlags;public short wShowWindow,cbReserved2;public IntPtr lpReserved2,hStdInput,hStdOutput,hStdError;}
[DllImport("kernel32.dll",EntryPoint="GetStartupInfoW")]static extern void GetStartupInfo(out STARTUPINFO info);
[STAThread]static int Main(string[]args){try{return Run(args);}catch(Exception error){File.WriteAllText(Path.Combine(Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location),"fake-error.log"),error.ToString());return 9;}}static int Run(string[]args){string own=Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);int fixtureAt=Array.IndexOf(args,"--fixture-directory");if(fixtureAt<0)return 8;string root=args[fixtureAt+1];bool old=File.Exists(Path.Combine(own,"old-version.txt"));var json=new JavaScriptSerializer();STARTUPINFO info;GetStartupInfo(out info);File.WriteAllText(Path.Combine(root,old?"startup-show-rollback.json":"startup-show-new.json"),json.Serialize(new{flags=info.dwFlags,show=info.wShowWindow,windowCreated=false}),new UTF8Encoding(false));if(old){File.WriteAllText(Path.Combine(root,"rollback-launched"),"yes");return 0;}string mode=File.ReadAllText(Path.Combine(own,"fake-mode.txt"));if(mode=="fail")return 7;if(mode=="noAck"){Thread.Sleep(Timeout.Infinite);return 0;}int at=Array.IndexOf(args,"--fluent-update-plan");var plan=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(args[at+1],Encoding.UTF8));File.WriteAllText(Path.Combine(Convert.ToString(plan["transactionDir"]),"health.json"),json.Serialize(new{pid=Process.GetCurrentProcess().Id,token=plan["token"],version=plan["version"]}),new UTF8Encoding(false));Thread.Sleep(700);return 0;}}`);
  const framework=path.join(process.env.WINDIR||'C:\\Windows','Microsoft.NET/Framework64/v4.0.30319');
  await new Promise((resolve,reject)=>{const compiler=spawn(path.join(framework,'csc.exe'),['/nologo','/target:winexe','/out:'+fixtureExe,'/reference:'+path.join(framework,'System.Web.Extensions.dll'),fixtureSource],{windowsHide:true,stdio:['ignore','pipe','pipe']});let output='';compiler.stdout.on('data',data=>output+=data);compiler.stderr.on('data',data=>output+=data);compiler.once('error',reject);compiler.once('exit',code=>code===0?resolve():reject(new Error(output)));});
  fs.copyFileSync(fixtureExe, path.join(app, "Fluent Studio.exe"));
  fs.writeFileSync(path.join(app, "old-version.txt"), "old");
  fs.copyFileSync(
    fixtureExe,
    path.join(transaction, "new-app/Fluent Studio.exe"),
  );
  fs.writeFileSync(
    path.join(transaction, "new-app/resources/app.asar"),
    "new-asar",
  );
  fs.writeFileSync(path.join(transaction,'new-app/fake-mode.txt'),options.noAck?'noAck':shouldAck?'ack':'fail');
  const plan = {
    version: "2.5.1",
    appDir: app,
    transactionDir: transaction,
    stageDir: path.join(transaction, "new-app"),
    backupDir: path.join(transaction, "old-app"),
    exeName: "Fluent Studio.exe",
    appPid: options.oldPid || 1999999999,
    appStartedAt: 0,
    token: crypto.randomBytes(32).toString("hex"),
    launchArgs: ["--fixture-directory",directory],
    healthTimeoutSeconds: 3,
    userDataDir: userData,
  };
  const planFile = path.join(transaction, "plan.json");
  fs.writeFileSync(planFile, JSON.stringify(plan));
  const helper = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-WindowStyle",
      "Hidden",
      "-File",
      path.resolve("scripts/update-helper.ps1"),
      "-PlanPath",
      planFile,
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let diagnostics = "";
  helper.stdout.on("data", (data) => {
    diagnostics += data;
  });
  helper.stderr.on("data", (data) => {
    diagnostics += data;
  });
  const exit = new Promise((resolve) =>
    helper.once("exit", (code, signal) => resolve({ code, signal })),
  );
  const deadline = Date.now() + 12000;
  while (!fs.existsSync(path.join(transaction, "helper-ready.json"))) {
    if (Date.now() > deadline || helper.exitCode !== null)
      throw new Error("Helper failed readiness: " + diagnostics);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(fs.existsSync(path.join(app, "old-version.txt")));
  fs.writeFileSync(
    path.join(transaction, cancelBeforeCommit ? "cancel.json" : "commit.json"),
    JSON.stringify({ token: plan.token }),
  );
  if (options.beforeExit) await options.beforeExit({ app, transaction });
  const result = await Promise.race([
    exit,
    new Promise((_, reject) =>
      setTimeout(() => {
        helper.kill();
        reject(new Error("Helper timed out: " + diagnostics));
      }, 15000).unref(),
    ),
  ]);
  const report = JSON.parse(
    fs
      .readFileSync(path.join(transaction, "result.json"), "utf8")
      .replace(/^\ufeff/, ""),
  );
  assert.equal(
    fs.readFileSync(path.join(userData, "account.bin"), "utf8"),
    "unchanged-profile",
  );
  if(!cancelBeforeCommit){
    const startup=JSON.parse(fs.readFileSync(path.join(directory,'startup-show-new.json'),'utf8'));
    assert.equal(startup.show,1,'replacement app must receive SW_SHOWNORMAL');
    assert.equal(startup.flags&1,1,'replacement app must have an explicit show-window startup state');
    assert.equal(startup.windowCreated,false,'test client must never create a window');
    if(report.status==='rolled-back'){
      const rollbackFile=path.join(directory,'startup-show-rollback.json'),until=Date.now()+3000;
      while(!fs.existsSync(rollbackFile)){if(Date.now()>until)throw new Error('Rollback startup state was not recorded');await new Promise(resolve=>setTimeout(resolve,40));}
      const rollback=JSON.parse(fs.readFileSync(rollbackFile,'utf8'));
      assert.equal(rollback.show,1,'restored app must receive SW_SHOWNORMAL');assert.equal(rollback.windowCreated,false);
    }
  }else assert.equal(fs.existsSync(path.join(directory,'startup-show-new.json')),false);
  return { report, result, app, transaction, diagnostics, directory };
}
test(
  "hidden Windows helper launches the replacement normally and requires health acknowledgment without opening a test window",
  { skip: process.platform !== "win32" },
  async () =>
    fixture(async (directory) => {
      const { report, app, transaction, result, diagnostics } =
        await helperFixture(directory, true);
      assert.equal(result.code, 0, diagnostics);
      assert.equal(report.status, "installed");
      assert.ok(fs.existsSync(path.join(app, "resources/app.asar")));
      assert.ok(
        fs.existsSync(path.join(transaction, "old-app/old-version.txt")),
      );
      await new Promise((resolve) => setTimeout(resolve, 900));
    }),
);

test('hidden Windows helper handles Chinese installation paths and spaces from UTF-8 plans', {skip:process.platform !== 'win32'}, async () =>
  fixture(async root => {
    const directory = path.join(root, '中文客户端 空格'); fs.mkdirSync(directory);
    const {report, result, diagnostics, app} = await helperFixture(directory, true);
    assert.equal(result.code,0,diagnostics); assert.equal(report.status,'installed');
    assert.ok(fs.existsSync(path.join(app,'resources/app.asar')));
    await new Promise(resolve=>setTimeout(resolve,900));
  }));
test(
  "hidden Windows helper restores and normally launches the previous fake app when new startup fails",
  { skip: process.platform !== "win32" },
  async () =>
    fixture(async (directory) => {
      const { report, app, transaction } = await helperFixture(
        directory,
        false,
      );
      assert.equal(report.status, "rolled-back");
      assert.ok(fs.existsSync(path.join(app, "old-version.txt")));
      assert.ok(fs.existsSync(path.join(transaction, "failed-app")));
      const deadline = Date.now() + 3000;
      while (!fs.existsSync(path.join(directory, "rollback-launched"))) {
        if (Date.now() > deadline)
          throw new Error("Original app was not restarted");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }),
);
test(
  "hidden Windows helper cancellation before commit keeps the old application untouched",
  { skip: process.platform !== "win32" },
  async () =>
    fixture(async (directory) => {
      const { report, app, transaction } = await helperFixture(
        directory,
        true,
        true,
      );
      assert.equal(report.status, "cancelled");
      assert.ok(fs.existsSync(path.join(app, "old-version.txt")));
      assert.ok(!fs.existsSync(path.join(transaction, "old-app")));
    }),
);
test(
  "hidden Windows helper rolls back an alive but unhealthy new app and leaves the profile intact",
  { skip: process.platform !== "win32" },
  async () =>
    fixture(async (directory) => {
      const { report, app } = await helperFixture(directory, false, false, {
        noAck: true,
      });
      assert.equal(report.status, "rolled-back");
      assert.match(report.message, /did not confirm/);
      assert.ok(fs.existsSync(path.join(app, "old-version.txt")));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }),
);
test(
  "helper waits for the original exact PID to exit before replacing its directory",
  { skip: process.platform !== "win32" },
  async () =>
    fixture(async (directory) => {
      const sleeper = spawn(
        process.execPath,
        ["-e", "setTimeout(()=>{},4000)"],
        { windowsHide: true, stdio: "ignore" },
      );
      try {
        const { report } = await helperFixture(directory, true, false, {
          oldPid: sleeper.pid,
          beforeExit: async ({ app, transaction }) => {
            await new Promise((resolve) => setTimeout(resolve, 300));
            assert.ok(
              fs.existsSync(path.join(app, "old-version.txt")),
              "old client must not be moved while its process is alive",
            );
            assert.ok(!fs.existsSync(path.join(transaction, "old-app")));
          },
        });
        assert.equal(report.status, "installed");
        await new Promise((resolve) => setTimeout(resolve, 900));
      } finally {
        if (sleeper.exitCode === null) sleeper.kill();
      }
    }),
);
