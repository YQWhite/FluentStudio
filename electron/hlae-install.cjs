const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const openZip = require('unzipper/lib/Open/directory');

const RELEASE = Object.freeze({
  version: '2.193.2',
  size: 9137061,
  sha256: '44eec643c4abbe2965b17a0b5e0a9afce5cb77f437b1907a5dd359c021e0dd86',
  officialUrl: 'https://github.com/advancedfx/advancedfx/releases/download/v2.193.2/hlae_2_193_2.zip',
  mirrorUrl: 'https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/hlae',
});
const EXECUTABLE = 'HLAE.exe';
const SOURCE2_HOOK = 'x64/AfxHookSource2.dll';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Fingerprint of the sorted [ZIP path, file SHA-256] pairs in the pinned release.
// This also checks the loader's dependencies and detects unexpected files.
const TREE_SHA256 = '0d54286ec41f1e13edef7d266f8ce7573f5d2a3d91d18e6adf06f70af207db5b';
const RELEASE_FILE_COUNT = 211;
const RELEASE_EXPANDED_SIZE = 25084516;

async function fetchVerifiedArchive(fetchFile, url, timeout) {
  const response = await fetchFile(url, { signal: AbortSignal.timeout(timeout), credentials: 'omit' });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const archive = Buffer.alloc(RELEASE.size);
  const reader = response.body.getReader();
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > RELEASE.size) throw new Error('ZIP 文件大小不匹配');
      archive.set(value, length);
      length += value.byteLength;
    }
    if (length !== RELEASE.size || sha256(archive) !== RELEASE.sha256) {
      throw new Error('ZIP 文件大小或 SHA-256 不匹配');
    }
    return archive;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function extractRelease(bytes, destination) {
  const archive = await openZip({
    size: async () => bytes.length,
    stream: (start, length) => Readable.from([bytes.subarray(start, length ? start + length : undefined)]),
  });
  for (const entry of archive.files) {
    const parts = entry.path.replace(/\/$/, '').split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part))) {
      throw new Error('HLAE ZIP 包含无效路径');
    }
    if (entry.type === 'Directory') continue;
    const filename = path.join(destination, ...parts);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, await entry.buffer(), { flag: 'wx' });
  }
}

async function verifyRelease(root) {
  const entries = [];
  let total = 0;
  async function visit(directory, prefix = '', depth = 0) {
    if (depth > 12) throw new Error('HLAE 安装目录无效');
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory()) {
        await visit(filename, relative + '/', depth + 1);
        continue;
      }
      if (!entry.isFile() || entries.length >= RELEASE_FILE_COUNT) throw new Error('HLAE 安装包含未知文件');
      total += (await fs.stat(filename)).size;
      if (total > RELEASE_EXPANDED_SIZE) throw new Error('HLAE 安装文件大小不匹配');
      entries.push([relative, sha256(await fs.readFile(filename))]);
    }
  }
  if (!(await fs.lstat(root)).isDirectory()) throw new Error('HLAE 安装目录无效');
  await visit(root);
  entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  if (sha256(JSON.stringify(entries)) !== TREE_SHA256) throw new Error('HLAE 安装文件校验失败');
}

function createHlaeInstaller({ dataDir, fetchFile = globalThis.fetch }) {
  const base = path.join(path.resolve(dataDir), 'hlae');
  const root = path.join(base, RELEASE.version);
  let installing;

  async function status() {
    try {
      if (!(await fs.lstat(base)).isDirectory()) return 'repair';
      await verifyRelease(root);
      return 'installed';
    } catch (error) {
      return error.code === 'ENOENT' ? 'missing' : 'repair';
    }
  }

  // 先在临时目录解包并校验整套文件，再替换现有版本。回退失败时保留临时目录中的旧版。
  async function performInstall() {
    if (await status() === 'installed') return;
    let bytes;
    try {
      bytes = await fetchVerifiedArchive(fetchFile, RELEASE.mirrorUrl, 12000);
    } catch {
      try {
        bytes = await fetchVerifiedArchive(fetchFile, RELEASE.officialUrl, 90000);
      } catch (error) {
        throw new Error(`无法下载并校验 HLAE ${RELEASE.version}。请检查网络后重试。(${error.message})`, { cause: error });
      }
    }

    await fs.mkdir(base, { recursive: true });
    if (!(await fs.lstat(base)).isDirectory()) throw new Error('HLAE 安装目录无效');
    const staging = await fs.mkdtemp(path.join(base, '.install-'));
    const ready = path.join(staging, 'release');
    const previous = path.join(staging, 'previous');
    let restoreFailed = false;
    try {
      await fs.mkdir(ready);
      await extractRelease(bytes, ready);
      await verifyRelease(ready);
      let movedPrevious = false;
      try {
        await fs.rename(root, previous);
        movedPrevious = true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      try {
        await fs.rename(ready, root);
      } catch (error) {
        if (movedPrevious) {
          await fs.rename(previous, root).catch(() => { restoreFailed = true; });
        }
        throw error;
      }
    } finally {
      if (!restoreFailed) await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }

  function install() {
    installing ??= performInstall().finally(() => { installing = undefined; });
    return installing;
  }

  return {
    status, install, root,
    executable: path.join(root, EXECUTABLE),
    hook: path.join(root, SOURCE2_HOOK),
  };
}

module.exports = { createHlaeInstaller, RELEASE };
