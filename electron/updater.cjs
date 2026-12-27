// Electron's patched fs interprets a staged app.asar as a virtual directory.
// Updates must write archive bytes through the built-in unpatched disk API.
const fs = process.versions.electron
  ? require("original-fs")
  : require("node:fs");
// original-fs is required for on-disk transaction files, while ordinary fs
// must read packaged resources through Electron's app.asar-aware patch.
const appFs = process.versions.electron ? require("fs") : fs;
const fsp = fs.promises;
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
// Import only the central-directory reader. The package's top-level Open API
// also includes optional S3 transports, which do not belong in a local updater.
const openZipDirectory = require("unzipper/lib/Open/directory");

const MAX_ZIP = 1024 * 1024 * 1024;
const MAX_EXPANDED = 2 * 1024 * 1024 * 1024;
const delay = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
function updaterError(message, cause) {
  const error = new Error(message);
  if (cause) error.cause = cause;
  return error;
}
async function readJsonWithRetry(
  filename,
  { deadline, signal, readFile = fsp.readFile } = {},
) {
  let lastError;
  while (Date.now() <= deadline) {
    signal?.throwIfAborted();
    try {
      const contents = await readFile(filename, "utf8");
      return JSON.parse(contents.replace(/^\ufeff/, ""));
    } catch (error) {
      if (!["EBUSY", "EACCES", "EPERM", "ENOENT"].includes(error?.code))
        throw error;
      lastError = error;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(80, remaining));
  }
  throw updaterError("更新安装器验证失败", lastError);
}
function versionParts(value) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
  )
    throw updaterError("更新版本号无效");
  const result = value.split(".").map(Number);
  if (result.some((part) => !Number.isSafeInteger(part)))
    throw updaterError("更新版本号无效");
  return result;
}
function compareVersions(left, right) {
  const a = versionParts(left),
    b = versionParts(right);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}
function validateReleaseEnvelope(
  envelope,
  { apiUrl, publicKey, currentVersion, channel = "lts" },
) {
  if (
    !envelope ||
    typeof envelope !== "object" ||
    !envelope.payload ||
    typeof envelope.signature !== "string"
  )
    throw updaterError("更新清单格式无效");
  let valid = false;
  try {
    valid = crypto.verify(
      null,
      Buffer.from(JSON.stringify(envelope.payload)),
      publicKey,
      Buffer.from(envelope.signature, "base64"),
    );
  } catch {}
  if (!valid) throw updaterError("更新签名校验失败");
  const payload = envelope.payload;
  if (
    !["lts", "replay"].includes(channel) || payload.channel !== channel ||
    payload.platform !== "win32" ||
    payload.arch !== "x64" ||
    !["zip", "installer"].includes(payload.packageFormat)
  )
    throw updaterError("更新包不适用于当前客户端");
  if (compareVersions(payload.version, currentVersion) <= 0)
    throw updaterError("更新版本必须高于当前版本");
  const origin = new URL(apiUrl),
    url = new URL(payload.url);
  if (
    origin.protocol !== "https:" ||
    url.protocol !== "https:" ||
    url.origin !== origin.origin ||
    url.username ||
    url.password ||
    url.pathname !== "/v1/client/releases/download" ||
    url.searchParams.get("version") !== payload.version ||
    (url.searchParams.get("channel") ?? "lts") !== channel ||
    url.hash
  )
    throw updaterError("更新下载地址无效");
  // Release storage uses epoch milliseconds; older publishers emitted ISO dates.
  // Validate both signed representations without interpreting numbers as text.
  const publishedAt =
    typeof payload.publishedAt === "number" &&
    Number.isSafeInteger(payload.publishedAt)
      ? payload.publishedAt
      : typeof payload.publishedAt === "string" &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
            payload.publishedAt,
          )
        ? Date.parse(payload.publishedAt)
        : NaN;
  if (
    !/^[a-f0-9]{64}$/.test(payload.sha256) ||
    !Number.isSafeInteger(payload.size) ||
    payload.size < 100 ||
    payload.size > MAX_ZIP ||
    !Number.isFinite(publishedAt) ||
    publishedAt <= 0 ||
    publishedAt > Date.now() + 5 * 60 * 1000 ||
    typeof payload.notes !== "string" ||
    payload.notes.length > 30000
  )
    throw updaterError("更新清单内容无效");
  const policy = payload.updatePolicy ?? "optional";
  const deltas = payload.deltas ?? [];
  if (!["optional", "silent", "required"].includes(policy) ||
      !Array.isArray(deltas) || deltas.length > 12)
    throw updaterError("更新策略无效");
  const bases = new Set();
  for (const delta of deltas) {
    if (!delta || compareVersions(delta.from, payload.version) >= 0 || bases.has(delta.from) ||
        !/^[a-f0-9]{64}$/.test(delta.sha256) || !Number.isSafeInteger(delta.size) ||
        delta.size < 100 || delta.size >= payload.size)
      throw updaterError("差量更新清单无效");
    bases.add(delta.from);
  }
  return { ...structuredClone(payload), updatePolicy: policy, deltas: structuredClone(deltas) };
}
function childPath(parent, candidate) {
  const root = path.resolve(parent),
    target = path.resolve(candidate),
    relative = path.relative(root, target);
  if (
    !relative ||
    relative.startsWith(".." + path.sep) ||
    relative === ".." ||
    path.isAbsolute(relative)
  )
    throw updaterError("更新临时路径无效");
  return target;
}
function zipEntryPath(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 240 ||
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[a-z]:/i.test(value) ||
    /[\u0000-\u001f\u007f:]/.test(value)
  )
    throw updaterError("更新 ZIP 包含不安全路径");
  const parts = value.replace(/\/$/, "").split("/");
  if (
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    )
  )
    throw updaterError("更新 ZIP 包含不安全路径");
  return parts.join("/");
}
async function probeWritable(appDir) {
  const directory = path.resolve(appDir),
    parent = path.dirname(directory);
  if (directory === parent || (await fsp.lstat(directory)).isSymbolicLink())
    throw updaterError("当前安装目录不支持自动更新");
  for (const folder of [parent, directory]) {
    const stat = await fsp.stat(folder);
    if (!stat.isDirectory() || !(stat.mode & 0o222))
      throw updaterError("安装目录不可写，请将客户端放到可写文件夹后重试");
    const name = path.join(
      folder,
      ".fluent-write-test-" + crypto.randomBytes(8).toString("hex"),
    );
    try {
      const handle = await fsp.open(name, "wx");
      await handle.close();
      await fsp.unlink(name);
    } catch (error) {
      throw updaterError(
        "安装目录不可写，请将客户端放到可写文件夹后重试",
        error,
      );
    }
  }
}
async function readUpdateZip(filename) {
  const directory = await openZipDirectory({
    size: async () => (await fsp.stat(filename)).size,
    stream: (start, length) =>
      fs.createReadStream(filename, {
        start,
        end: length ? start + length - 1 : undefined,
      }),
  });
  if (!directory.files.length || directory.files.length > 5000)
    throw updaterError("更新 ZIP 文件数量无效");
  let total = 0;
  const seen = new Map(),
    entries = [];
  for (const entry of directory.files) {
    const relative = zipEntryPath(entry.path);
    const key = relative.toLowerCase();
    const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
    if (
      seen.has(key) ||
      entry.flags & 1 ||
      ![0, 0x8000, 0x4000].includes(mode) ||
      ![0, 8].includes(entry.compressionMethod) ||
      !Number.isSafeInteger(entry.uncompressedSize) ||
      entry.uncompressedSize < 0
    )
      throw updaterError("更新 ZIP 包含重复路径、链接或不支持的文件");
    for (let count = 1; count < relative.split("/").length; count++)
      if (
        seen.get(
          relative.split("/").slice(0, count).join("/").toLowerCase(),
        ) === "File"
      )
        throw updaterError("更新 ZIP 文件与目录冲突");
    total += entry.uncompressedSize;
    if (total > MAX_EXPANDED || entry.uncompressedSize > MAX_ZIP)
      throw updaterError("更新 ZIP 解压大小超出限制");
    seen.set(key, entry.type);
    entries.push({ entry, relative });
  }
  for (const { relative } of entries) {
    const parts = relative.split("/");
    for (let count = 1; count < parts.length; count++)
      if (seen.get(parts.slice(0, count).join("/").toLowerCase()) === "File")
        throw updaterError("更新 ZIP 文件与目录冲突");
  }
  return { entries, total, seen };
}
async function extractUpdateZip(
  filename, destination,
  { signal, exeName = "Fluent Studio.exe", onProgress = () => {} } = {},
) {
  const { entries, total, seen } = await readUpdateZip(filename);
  if (
    seen.get(exeName.toLowerCase()) !== "File" ||
    seen.get("resources/app.asar") !== "File"
  )
    throw updaterError("更新 ZIP 缺少客户端程序或应用资源");
  const root = path.resolve(destination);
  await fsp.mkdir(root, { recursive: false });
  let extracted = 0;
  for (const { entry, relative } of entries) {
    signal?.throwIfAborted();
    const target = childPath(root, path.join(root, ...relative.split("/")));
    if (entry.type === "Directory") {
      await fsp.mkdir(target, { recursive: true });
      continue;
    }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    let bytes = 0;
    const handle = await fsp.open(target, "wx");
    try {
      for await (const chunk of entry.stream()) {
        signal?.throwIfAborted();
        bytes += chunk.length;
        if (bytes > entry.uncompressedSize)
          throw updaterError("更新 ZIP 文件大小与清单不符");
        await handle.writeFile(chunk);
      }
      if (bytes !== entry.uncompressedSize)
        throw updaterError("更新 ZIP 文件不完整");
    } finally {
      await handle.close();
    }
    extracted += bytes;
    onProgress(extracted, total);
  }
  return { totalBytes: total, files: entries.length };
}
async function extractInstallerPayload(filename, destination, { signal } = {}) {
  const info = await fsp.stat(filename);
  if (!info.isFile() || info.size < 104 || info.size > MAX_ZIP) throw updaterError('安装程序大小无效');
  const source = await fsp.open(filename, 'r');
  let offset, size, expected;
  try {
    const magic = Buffer.alloc(2), footer = Buffer.alloc(80), expectedMagic = Buffer.alloc(32);
    await source.read(magic, 0, 2, 0); await source.read(footer, 0, 80, info.size - 80);
    expectedMagic.write('FLUENT_STUDIO_SETUP_V1', 'ascii');
    offset = Number(footer.readBigUInt64LE(32)); size = Number(footer.readBigUInt64LE(40));
    if (magic.toString('ascii') !== 'MZ' || !footer.subarray(0, 32).equals(expectedMagic) || !Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 2 || size < 22 || size > MAX_ZIP || offset + size !== info.size - 80) throw updaterError('安装程序内部载荷无效');
    const zipHeader = Buffer.alloc(4); await source.read(zipHeader, 0, 4, offset);
    if (!zipHeader.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw updaterError('安装程序缺少有效更新载荷');
    expected = footer.subarray(48, 80).toString('hex');
  } finally { await source.close(); }
  let target, created = false, bytes = 0;
  const hash = crypto.createHash('sha256');
  try {
    signal?.throwIfAborted(); target = await fsp.open(destination, 'wx'); created = true;
    for await (const chunk of fs.createReadStream(filename, { start: offset, end: offset + size - 1 })) {
      signal?.throwIfAborted(); bytes += chunk.length; if (bytes > size) throw updaterError('安装程序载荷过大'); hash.update(chunk); await target.writeFile(chunk);
    }
    if (bytes !== size || hash.digest('hex') !== expected) throw updaterError('安装程序内部载荷校验失败');
    await target.close(); target = null;
    return { offset, size, sha256: expected };
  } catch (error) { if (target) await target.close().catch(() => {}); if (created) await fsp.unlink(destination).catch(() => {}); throw error; }
}
const DELTA_INDEX = ".fluent-delta.json";
const DELTA_BLOCK_SIZE = 64 * 1024;
const MAX_DELTA_PATCH = 16 * 1024 * 1024;

async function boundedEntryBuffer(entry, limit, signal) {
  if (!entry || entry.type !== "File" || entry.uncompressedSize > limit)
    throw updaterError("差量包内容超出限制");
  const chunks = [];
  let count = 0;
  for await (const chunk of entry.stream()) {
    signal?.throwIfAborted();
    count += chunk.length;
    if (count > entry.uncompressedSize) throw updaterError("差量包内容超出限制");
    chunks.push(chunk);
  }
  if (count !== entry.uncompressedSize) throw updaterError("差量包内容不完整");
  return Buffer.concat(chunks, count);
}
function patchBytes(file) {
  if (file.blocks === undefined) return null;
  const count = Math.ceil(file.size / DELTA_BLOCK_SIZE);
  if (!file.changed || !Array.isArray(file.blocks) || !file.blocks.length || file.blocks.length >= count)
    throw updaterError("差量块索引无效");
  let size = 0, last = -1;
  for (const block of file.blocks) {
    if (!Number.isSafeInteger(block) || block <= last || block >= count)
      throw updaterError("差量块偏移无效");
    size += Math.min(DELTA_BLOCK_SIZE, file.size - block * DELTA_BLOCK_SIZE);
    last = block;
  }
  if (size > MAX_DELTA_PATCH) throw updaterError("差量块大小超出限制");
  return size;
}
async function* patchedFile(file, installDir, entry, signal) {
  const bytes = await boundedEntryBuffer(entry, MAX_DELTA_PATCH, signal);
  const base = await fsp.open(await checkedFile(installDir, file.path, file.size), "r");
  const buffer = Buffer.allocUnsafe(DELTA_BLOCK_SIZE);
  let block = 0, next = 0, position = 0;
  try {
    for (let i = 0; i < file.size; i += DELTA_BLOCK_SIZE, block++) {
      signal?.throwIfAborted();
      const length = Math.min(DELTA_BLOCK_SIZE, file.size - i);
      if (file.blocks[next] === block) {
        yield bytes.subarray(position, position + length);
        position += length;
        next++;
      } else {
        const { bytesRead } = await base.read(buffer, 0, length, i);
        if (bytesRead !== length) throw updaterError("本地安装文件不完整");
        yield buffer.subarray(0, length);
      }
    }
  } finally { await base.close(); }
}
async function checkedFile(root, relative, size) {
  const parts = relative.split("/");
  let filename = root;
  for (let i = 0; i < parts.length; i++) {
    filename = childPath(root, path.join(filename, parts[i]));
    const stat = await fsp.lstat(filename);
    if (stat.isSymbolicLink() || (i === parts.length - 1
      ? (!stat.isFile() || stat.size !== size)
      : !stat.isDirectory()))
      throw updaterError("本地安装与差量包所需的基线不同");
  }
  return filename;
}
// 在暂存目录重建完整版本，每个文件都按目标清单校验。本地基线不匹配时由安装流程改用整包。
async function materializeDelta(filename, installDir, stage, { from, version, exeName = "Fluent Studio.exe", signal }) {
  const { entries } = await readUpdateZip(filename);
  const files = new Map(entries.map(({ entry, relative }) => [relative, entry]));
  const manifest = JSON.parse((await boundedEntryBuffer(files.get(DELTA_INDEX), 1024 * 1024, signal)).toString("utf8"));
  if (manifest.schema !== 1 || manifest.from !== from || manifest.version !== version ||
      !Array.isArray(manifest.files) || manifest.files.length > 4999)
    throw updaterError("差量包不适用于当前版本");
  files.delete(DELTA_INDEX);
  const seen = new Set();
  let total = 0;
  for (const file of manifest.files) {
    const relative = zipEntryPath(file.path);
    const key = relative.toLowerCase();
    if (relative !== file.path || key === DELTA_INDEX || seen.has(key) ||
        !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.size) ||
        file.size < 0 || file.size > MAX_ZIP || typeof file.changed !== "boolean")
      throw updaterError("差量包文件信息无效");
    seen.add(key);
    total += file.size;
    if (total > MAX_EXPANDED) throw updaterError("差量包展开大小超出限制");
    const patchSize = patchBytes(file);
    if (file.changed) {
      const entry = files.get(relative);
      if (!entry || entry.type !== "File" || entry.uncompressedSize !== (patchSize ?? file.size))
        throw updaterError("差量包缺少变更文件");
      files.delete(relative);
    }
  }
  if (files.size || !seen.has(exeName.toLowerCase()) || !seen.has("resources/app.asar"))
    throw updaterError("差量包文件清单不完整");
  for (const { path: relative } of manifest.files) {
    const parts = relative.toLowerCase().split("/");
    for (let i = 1; i < parts.length; i++)
      if (seen.has(parts.slice(0, i).join("/"))) throw updaterError("差量包文件与目录冲突");
  }
  const root = path.resolve(stage);
  await fsp.mkdir(root, { recursive: false });
  const changed = new Map(entries.map(({ entry, relative }) => [relative, entry]));
  for (const file of manifest.files) {
    signal?.throwIfAborted();
    const target = childPath(root, path.join(root, ...file.path.split("/")));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const handle = await fsp.open(target, "wx");
    const hash = crypto.createHash("sha256");
    let count = 0;
    try {
      const input = file.blocks ? patchedFile(file, installDir, changed.get(file.path), signal) :
        file.changed ? changed.get(file.path).stream() :
        fs.createReadStream(await checkedFile(installDir, file.path, file.size));
      for await (const chunk of input) {
        signal?.throwIfAborted();
        count += chunk.length;
        if (count > file.size) throw updaterError("差量包文件大小校验失败");
        hash.update(chunk);
        await handle.writeFile(chunk);
      }
    } finally {
      await handle.close();
    }
    if (count !== file.size || hash.digest("hex") !== file.sha256)
      throw updaterError("差量包文件完整性校验失败");
  }
}

function validateDownloadDescriptor(descriptor, release) {
  const expiresAt = typeof descriptor?.expiresAt === 'number' ? descriptor.expiresAt : Date.parse(descriptor?.expiresAt);
  let url;
  try { url = new URL(descriptor?.url); } catch { throw updaterError('更新直连下载地址无效'); }
  const expectedFile = release.packageFormat === 'installer' ? release.sha256 + '.exe' : release.sha256 + '.zip';
  const objectPath = release.from ? `delta/${release.from}/${expectedFile}` : expectedFile;
  if (descriptor.version !== release.version || (release.from && descriptor.from !== release.from) || descriptor.size !== release.size || descriptor.sha256 !== release.sha256 ||
      !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 15 * 60 * 1000 ||
      url.protocol !== 'https:' || url.hostname !== 'cn-nb2.rains3.com' || url.port || url.username || url.password || url.hash ||
      url.pathname !== `/fluentstudio/releases/${release.channel || 'lts'}/win32/x64/${release.version}/${objectPath}` ||
      typeof descriptor.filename !== 'string' || !descriptor.filename || /[\\/\x00-\x1f]/.test(descriptor.filename) ||
      !descriptor.filename.toLowerCase().endsWith(release.packageFormat === 'installer' ? '.exe' : '.zip'))
    throw updaterError('更新直连信息与签名清单不符');
  return {...release,url:url.href};
}

async function resolveDownloadRelease(release, {apiUrl, fetchImpl = fetch, signal} = {}) {
  if (!apiUrl) return release;
  const origin = new URL(apiUrl);
  if (origin.protocol !== 'https:' || new URL(release.url).origin !== origin.origin) throw updaterError('更新下载服务配置无效');
  const query = new URLSearchParams({ version: release.version });
  if (release.channel === "replay") query.set("channel", release.channel);
  if (release.from) query.set("from", release.from);
  const response = await fetchImpl(new URL('/v1/client/releases/download-link?' + query, origin), {
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]), redirect:'error', headers:{Accept:'application/json'},
  });
  if ([404,405,501].includes(response.status) && !release.from) return release;
  if (!response.ok) throw updaterError(`无法获取更新直连地址 (${response.status})`);
  // Legacy test/development servers may answer an unknown route with HTML or
  // the binary proxy. Only the original pinned proxy is used as a fallback.
  if (!response.headers.get('content-type')?.includes('application/json')) {
    await response.body?.cancel();
    if (release.from) throw updaterError("差量更新直连不可用");
    return release;
  }
  if (Number(response.headers.get('content-length') || 0) > 16384) throw updaterError('更新直连信息过大');
  const text = await response.text();
  if (Buffer.byteLength(text) > 16384) throw updaterError('更新直连信息过大');
  return validateDownloadDescriptor(JSON.parse(text), release);
}

async function downloadVerifiedRelease(
  release,
  filename,
  { fetchImpl = fetch, signal, onProgress = () => {}, apiUrl } = {},
) {
  const download = await resolveDownloadRelease(release, {apiUrl, fetchImpl, signal});
  const response = await fetchImpl(download.url, {
    signal,
    redirect: "error",
    headers: { "Accept-Encoding": "identity" },
  });
  if (!response.ok || !response.body)
    throw updaterError(`更新下载失败 (${response.status})`);
  const length = response.headers.get("content-length");
  if (length && Number(length) !== release.size)
    throw updaterError("更新下载长度与签名清单不符");
  const hash = crypto.createHash("sha256"),
    handle = await fsp.open(filename, "wx");
  let bytes = 0;
  try {
    for await (const chunk of response.body) {
      signal?.throwIfAborted();
      bytes += chunk.length;
      if (bytes > release.size) throw updaterError("更新下载超过签名大小");
      hash.update(chunk);
      await handle.writeFile(chunk);
      onProgress(bytes, release.size);
    }
    if (bytes !== release.size || hash.digest("hex") !== release.sha256)
      throw updaterError("更新文件完整性校验失败，请重新下载");
  } finally {
    await handle.close();
  }
}

function createUpdater({
  apiUrl,
  publicKey,
  currentVersion,
  channel = "lts",
  appDir,
  exeName = "Fluent Studio.exe",
  dataDir,
  prepareToQuit = async () => {},
  canAutoInstall = () => false,
  canPromptRequired = () => true,
  canInstall = () => true,
  installBlockedMessage = "请先停止副机录制和回放，再安装更新",
  quit = () => {},
  onState = () => {},
  fetchImpl = fetch,
  launchHelper,
  helperText,
  argv = process.argv,
}) {
  if (
    !["lts", "replay"].includes(channel) || new URL(apiUrl).protocol !== "https:" ||
    (publicKey?.type === "public"
      ? publicKey
      : crypto.createPublicKey(publicKey)
    ).asymmetricKeyType !== "ed25519"
  )
    throw updaterError("更新服务配置无效");
  versionParts(currentVersion);
  const installDir = path.resolve(appDir),
    parent = path.dirname(installDir);
  const state = {
    phase: "idle",
    currentVersion,
    release: null,
    downloadedBytes: 0,
    totalBytes: 0,
    progress: 0,
    error: "",
    canCancel: false,
    deferred: false,
    recoveryError: false,
  };
  let envelope = null,
    checking = null,
    installing = null,
    controller = null,
    timer = null,
    autoTimer = null,
    autoAttempt = null,
    closed = false;
  const notify = (patch) => {
    Object.assign(state, patch);
    try {
      onState(structuredClone(state));
    } catch {}
  };
  const getState = () => structuredClone(state);
  async function check() {
    if (closed || installing) return getState();
    if (checking) return checking;
    checking = (async () => {
      notify({ phase: "checking", error: "", recoveryError: false });
      try {
        const response = await fetchImpl(
          new URL(
            "/v1/client/releases/latest?platform=win32&arch=x64&channel=" + channel,
            apiUrl,
          ),
          { signal: AbortSignal.timeout(15000), redirect: "error" },
        );
        if (response.status === 204) {
          envelope = null;
          notify({ phase: "current", release: null, deferred: false });
          return getState();
        }
        if (
          !response.ok ||
          Number(response.headers.get("content-length") || 0) > 65536
        )
          throw updaterError("无法读取更新信息");
        const text = await response.text();
        if (Buffer.byteLength(text) > 65536) throw updaterError("更新清单过大");
        const next = JSON.parse(text);
        // An older pointer is a normal "current" result, but only after its
        // signature and all release constraints are verified.
        const baseline =
          compareVersions(next.payload?.version || "", currentVersion) <= 0
            ? "0.0.0"
            : currentVersion;
        const release = validateReleaseEnvelope(next, {
          apiUrl,
          publicKey,
          currentVersion: baseline,
          channel,
        });
        if (compareVersions(release.version, currentVersion) <= 0) {
          envelope = null;
          notify({ phase: "current", release: null, deferred: false });
        } else {
          envelope = next;
          notify({
            phase: "available",
            deferred: release.updatePolicy === 'required' && !canPromptRequired(),
            release: {
              version: release.version,
              notes: release.notes,
              publishedAt: release.publishedAt,
              size: release.size,
              updatePolicy: release.updatePolicy,
            },
          });
        }
      } catch (error) {
        notify({ phase: "error", error: error.message || "检查更新失败" });
      }
      return getState();
    })().finally(() => {
      checking = null;
    });
    return checking;
  }
  // 先下载和验证待更新文件，等助手就绪且仍允许安装时再收尾退出，交由助手替换已安装文件。
  async function install({ automatic = false } = {}) {
    if (closed || installing) return installing || getState();
    if (!envelope) throw updaterError("请先检查是否有可用更新");
    if (automatic && !canAutoInstall()) return getState();
    if (!canInstall()) throw updaterError(installBlockedMessage);
    if (state.release?.updatePolicy === "required" && !canPromptRequired()) {
      notify({ deferred: true });
      throw updaterError("当前仍在直播输出，停止输出后再安装必要更新");
    }
    installing = (async () => {
      controller = new AbortController();
      const signal = controller.signal;
      let committed = false, transaction = null;
      try {
        const installAllowed = (policy) => canInstall() && (automatic ? canAutoInstall() :
          policy !== "required" || canPromptRequired());
        const release = validateReleaseEnvelope(envelope, {
          apiUrl,
          publicKey,
          currentVersion,
          channel,
        });
        await probeWritable(installDir);
        transaction = path.join(
          parent,
          ".fluent-update-" + crypto.randomBytes(16).toString("hex"),
        );
        await fsp.mkdir(transaction, { recursive: false });
        const zip = path.join(transaction, "package.zip"),
          downloaded = release.packageFormat === 'installer' ? path.join(transaction, 'setup.exe') : zip,
          stage = path.join(transaction, "new-app");
        const deltaFile = path.join(transaction, "delta.zip");
        const download = (artifact, file) => {
          notify({
          phase: "downloading",
          totalBytes: artifact.size,
          downloadedBytes: 0,
          progress: 0,
          error: "",
          canCancel: release.updatePolicy !== 'required',
          });
          return downloadVerifiedRelease(artifact, file, {
          fetchImpl,
          signal,
          apiUrl,
          onProgress: (downloadedBytes, totalBytes) =>
            notify({
              downloadedBytes,
              totalBytes,
              progress: downloadedBytes / totalBytes,
            }),
          });
        };
        let staged = false;
        const delta = release.deltas.find(item => item.from === currentVersion);
        if (delta) {
          try {
            await download({ ...release, ...delta, packageFormat: "zip" }, deltaFile);
            notify({ phase: "verifying", progress: 1 });
            await materializeDelta(deltaFile, installDir, stage, { from: currentVersion, version: release.version, signal, exeName });
            staged = true;
          } catch {
            signal.throwIfAborted();
            await fsp.rm(stage, { recursive: true, force: true });
          } finally {
            await fsp.rm(deltaFile, { force: true });
          }
        }
        if (!staged) {
          await download(release, downloaded);
          notify({ phase: "verifying", progress: 1 });
          if (release.packageFormat === 'installer') await extractInstallerPayload(downloaded, zip, { signal });
          await extractUpdateZip(zip, stage, { signal, exeName });
        }
        signal.throwIfAborted();
        // An operator may have resumed using the console while the download was running.
        if (!installAllowed(release.updatePolicy)) {
          if (automatic) autoAttempt = null;
          notify({ phase: "available", deferred: !automatic, canCancel: false, progress: 0, downloadedBytes: 0 });
          return getState();
        }
        notify({ phase: "ready" });
        const token = crypto.randomBytes(32).toString("hex");
        const plan = {
          version: release.version,
          appDir: installDir,
          transactionDir: transaction,
          stageDir: stage,
          backupDir: path.join(transaction, "old-app"),
          exeName,
          appPid: process.pid,
          appStartedAt: process.getCreationTime?.() || 0,
          token,
          launchArgs: [],
          healthTimeoutSeconds: 120,
          userDataDir: path.resolve(dataDir),
        };
        const planFile = path.join(transaction, "plan.json");
        await fsp.writeFile(planFile, JSON.stringify(plan), {
          flag: "wx",
          mode: 0o600,
        });
        const script =
          helperText ||
          (typeof __FLUENT_UPDATE_HELPER__ !== "undefined"
            ? __FLUENT_UPDATE_HELPER__
            : appFs.readFileSync(
                path.join(__dirname, "../scripts/update-helper.ps1"),
                "utf8",
              ));
        const scriptFile = path.join(transaction, "helper.ps1");
        await fsp.writeFile(scriptFile, "\ufeff" + script, {
          flag: "wx",
          mode: 0o600,
        });
        const launchLog = path.join(transaction, 'helper-launch.log');
        const launcherFile = path.join(transaction, 'helper-host.exe');
        if (!launchHelper) {
          const launcherBytes = typeof __FLUENT_UPDATE_LAUNCHER__ !== 'undefined'
            ? Buffer.from(__FLUENT_UPDATE_LAUNCHER__, 'base64')
            : appFs.readFileSync(path.join(__dirname, '../.local/update-launcher.exe'));
          if (launcherBytes.length < 1024 || launcherBytes.subarray(0,2).toString() !== 'MZ') throw updaterError('原生更新辅助程序无效，请重新安装客户端');
          await fsp.writeFile(launcherFile, launcherBytes, {flag:'wx',mode:0o700});
        }
        const logHandle = await fsp.open(launchLog, 'ax', 0o600);
        const launch =
          launchHelper ||
          (() => {
            const child = spawn(
              launcherFile,
              [],
              {
                cwd: transaction,
                detached: true,
                windowsHide: true,
                stdio: ['ignore', logHandle.fd, logHandle.fd],
              },
            );
            child.unref();
            return child;
          });
        let helper, launchError, helperExit;
        try {
          helper = launch(scriptFile, planFile);
          helper?.once?.('error', (error) => { launchError = error; });
          helper?.once?.('exit', (code, signal) => { helperExit = {code, signal}; });
          await fsp.appendFile(launchLog, JSON.stringify({pid:helper?.pid,spawnfile:helper?.spawnfile,spawnargs:helper?.spawnargs}) + '\n');
        }
        finally { await logHandle.close(); }
        const waitUntil = Date.now() + 12000;
        while (!fs.existsSync(path.join(transaction, "helper-ready.json"))) {
          signal.throwIfAborted();
          if (
            launchError || helperExit ||
            fs.existsSync(path.join(transaction, "result.json")) ||
            Date.now() > waitUntil
          ) {
            const detail = launchError?.code || (helperExit ? `exit ${helperExit.code ?? helperExit.signal}` : 'timeout');
            const output = (await fsp.readFile(launchLog, 'utf8').catch(() => '')) + (await fsp.readFile(path.join(transaction,'helper-host.log'),'utf8').catch(() => ''));
            await fsp.writeFile(path.join(transaction, 'helper-launch-diagnostic.json'), JSON.stringify({error:launchError?.message,exit:helperExit,output},null,2)).catch(() => {});
            throw updaterError(`无法启动更新安装器（${detail}），请重试`, launchError);
          }
          await delay(80);
        }
        const ready = await readJsonWithRetry(
          path.join(transaction, "helper-ready.json"),
          { deadline: waitUntil, signal },
        );
        if (ready.token !== token) throw updaterError("更新安装器验证失败");
        signal.throwIfAborted();
        if (!installAllowed(release.updatePolicy)) {
          if (automatic) autoAttempt = null;
          notify({ phase: "available", deferred: !automatic, canCancel: false, progress: 0, downloadedBytes: 0 });
          return getState();
        }
        notify({ phase: "installing", canCancel: false });
        await prepareToQuit();
        await fsp.writeFile(
          path.join(transaction, "commit.json"),
          JSON.stringify({ token }),
          { flag: "wx" },
        );
        committed = true;
        quit();
      } catch (error) {
        if (transaction && fs.existsSync(transaction))
          await fsp
            .writeFile(path.join(transaction, "cancel.json"), "{}")
            .catch(() => {});
        notify({
          phase: signal.aborted ? "available" : "error",
          error: signal.aborted ? "" : error.message || "更新失败",
          canCancel: false,
          progress: 0,
          downloadedBytes: 0,
        });
      } finally {
        if (!committed && transaction && fs.existsSync(transaction)) {
          // Keep only the tiny result/log for diagnosis if a helper is running;
          // no client files have been replaced and no user data was touched.
          await fsp.writeFile(path.join(transaction, "cancel.json"), "{}").catch(() => {});
          for (const file of ["package.zip", "setup.exe", "delta.zip", "new-app"])
            await fsp
              .rm(childPath(transaction, path.join(transaction, file)), {
                recursive: file === "new-app",
                force: true,
              })
              .catch(() => {});
        }
        controller = null;
      }
      return getState();
    })().finally(() => {
      installing = null;
    });
    return installing;
  }
  function cancel() {
    if (state.canCancel && controller) controller.abort();
    return getState();
  }
  function tryAutomaticUpdate() {
    const release = state.release;
    if (closed || checking || installing || state.phase !== "available" ||
        release?.updatePolicy !== "silent" || autoAttempt === release.version ||
        !canAutoInstall()) return;
    autoAttempt = release.version;
    void install({ automatic: true });
  }
  function start() {
    if (timer || closed) return;
    let recoveredError = false;
    const resultFile = path.join(dataDir, "update-result.json");
    try {
      const report = JSON.parse(
        fs.readFileSync(resultFile, "utf8").replace(/^\ufeff/, ""),
      );
      if (
        path.resolve(report.appDir).toLowerCase() === installDir.toLowerCase()
      ) {
        if (
          ["rolled-back", "rollback-error", "error"].includes(report.status)
        ) {
          const detail = typeof report.message === "string"
            ? report.message.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 240)
            : "";
          recoveredError = true;
          notify({
            phase: "error",
            recoveryError: true,
            error:
              report.status === "rolled-back"
                ? `更新未完成，已恢复上一版本。${detail ? `原因：${detail}` : ""}可稍后重新检查更新。`
                : `上次更新未完成，当前客户端文件已保留。${detail ? `原因：${detail}` : ""}请重新检查更新。`,
          });
        }
        fs.unlinkSync(resultFile);
      }
    } catch {}
    if (!recoveredError) void check();
    timer = setInterval(() => void check(), 30 * 60 * 1000);
    timer.unref?.();
    autoTimer = setInterval(() => {
      if (!installing && state.release?.updatePolicy === "required") {
        const deferred = !canPromptRequired();
        if (deferred !== state.deferred) notify({ deferred });
      }
      tryAutomaticUpdate();
    }, 5000);
    autoTimer.unref?.();
  }
  // 由新版本在控制台页面加载后确认本次更新，供助手判断是否保留新版本。
  async function acknowledgeStartup() {
    const planIndex = argv.indexOf("--fluent-update-plan"),
      tokenIndex = argv.indexOf("--fluent-update-token");
    if (planIndex < 0 || tokenIndex < 0) return false;
    const planFile = path.resolve(argv[planIndex + 1] || ""),
      folder = path.dirname(planFile);
    if (
      path.basename(planFile) !== "plan.json" ||
      !/^\.fluent-update-[a-f0-9]{32}$/.test(path.basename(folder)) ||
      path.dirname(folder).toLowerCase() !== parent.toLowerCase()
    )
      return false;
    const plan = JSON.parse(await fsp.readFile(planFile, "utf8"));
    if (
      plan.token !== argv[tokenIndex + 1] ||
      !/^[a-f0-9]{64}$/.test(plan.token) ||
      path.resolve(plan.appDir).toLowerCase() !== installDir.toLowerCase() ||
      path.resolve(plan.transactionDir).toLowerCase() !==
        folder.toLowerCase() ||
      plan.version !== currentVersion ||
      path.resolve(plan.userDataDir).toLowerCase() !==
        path.resolve(dataDir).toLowerCase() ||
      (await fsp.lstat(folder)).isSymbolicLink()
    )
      return false;
    await fsp.writeFile(
      path.join(folder, "health.json"),
      JSON.stringify({
        token: plan.token,
        version: currentVersion,
        pid: process.pid,
      }),
      { flag: "wx" },
    );
    return true;
  }
  function close() {
    closed = true;
    if (timer) clearInterval(timer);
    if (autoTimer) clearInterval(autoTimer);
    timer = autoTimer = null;
    if (state.phase !== 'installing') controller?.abort();
  }
  return { start, check, install, cancel, getState, acknowledgeStartup, close, tryAutomaticUpdate };
}
module.exports = {
  createUpdater,
  compareVersions,
  validateReleaseEnvelope,
  extractUpdateZip,
  extractInstallerPayload,
  downloadVerifiedRelease,
  resolveDownloadRelease,
  validateDownloadDescriptor,
  probeWritable,
  zipEntryPath,
  readUpdateZip,
  materializeDelta,
  DELTA_INDEX,
  DELTA_BLOCK_SIZE,
  MAX_DELTA_PATCH,
  readJsonWithRetry,
};
