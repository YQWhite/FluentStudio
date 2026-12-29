const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { setTimeout: delay } = require('node:timers/promises');
const openZipDirectory = require('unzipper/lib/Open/directory');

const asset = Object.freeze({ version: 3, filename: 'fluent-voice-runtime-v3-win32-x64.zip',
  size: 412489658, sha256: '12eeeb3fa2863c90c8b816ad858283aa404d48ee3e5ef8a3a3cb163ad48efcc1' });
const route = 'https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/voice-runtime-v3';
const digest = async file => {
  const hash = crypto.createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
};
const busy = error => ['EPERM', 'EACCES', 'EBUSY'].includes(error?.code);
async function retryBusy(operation, signal) {
  // Windows scanners may hold an extracted executable without FILE_SHARE_DELETE.
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try { return await operation(); }
    catch (error) {
      if (!busy(error) || attempt >= 10) throw error;
      await delay(Math.min(100 * 2 ** attempt, 1000), undefined, { signal });
    }
  }
}
const discard = (file, recursive = false) => fs.rm(file, { force: true, recursive, maxRetries: 3, retryDelay: 150 }).catch(() => {});
function createVoiceRuntime({ directory, fetchImpl = fetch, onChange = () => {} }) {
  const installed = path.join(directory, 'runtime-v3');
  const backup = installed + '.previous';
  const cache = path.join(directory, asset.filename);
  let installing, controller, status = { phase: 'missing', progress: 0, error: '' };
  function update(next) { status = { ...status, ...next }; onChange(); }
  async function check(root, signal) {
    try {
      const manifest = JSON.parse(await retryBusy(() => fs.readFile(path.join(root, 'runtime-manifest.json'), 'utf8'), signal));
      if (manifest?.version !== 3 || !Array.isArray(manifest.files) || manifest.files.length > 2000) return false;
      for (const file of manifest.files) {
        if (typeof file?.path !== 'string' || !/^[\w ./+-]+$/.test(file.path) || file.path.split('/').includes('..')) return false;
        const local = path.join(root, ...file.path.split('/'));
        const stat = await retryBusy(() => fs.lstat(local), signal);
        if (!stat.isFile() || stat.size !== file.size || await retryBusy(() => digest(local), signal) !== file.sha256) return false;
      }
      return manifest.files.some(file => file.path === 'Fluent.VoiceWorker.exe') && manifest.files.some(file => file.path === 'chromium/chrome.exe');
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
      throw error;
    }
  }
  async function download(zip, signal) {
    update({ phase: 'downloading', progress: 0, error: '' });
    const redirect = await fetchImpl(route, { redirect: 'manual', signal });
    await redirect.body?.cancel();
    const url = new URL(redirect.headers.get('location') || route);
    const expected = `/fluentstudio/dependencies/broadcast-assets/voice-runtime-v3/${asset.sha256}/${asset.filename}`;
    if (redirect.status !== 302 || url.origin !== 'https://cn-nb2.rains3.com' || url.pathname !== expected || url.username || url.password || url.hash)
      throw new Error('无法取得语音组件，请稍后重试。');
    const response = await fetchImpl(url, { redirect: 'error', signal });
    if (!response.ok || Number(response.headers.get('content-length')) !== asset.size || !response.body) {
      await response.body?.cancel(); throw new Error('语音组件下载失败。');
    }
    const hash = crypto.createHash('sha256');
    let size = 0, updated = 0;
    async function* source() {
      for await (const bytes of response.body) {
        size += bytes.length;
        if (size > asset.size) throw new Error('语音组件大小校验失败');
        hash.update(bytes);
        if (Date.now() - updated > 200) { updated = Date.now(); update({ progress: size / asset.size }); }
        yield bytes;
      }
    }
    await pipeline(source(), createWriteStream(zip, { flags: 'wx' }), { signal });
    if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw new Error('语音组件完整性校验失败，请重新下载。');
  }
  async function activate(staging, signal) {
    // Validate inside the staging directory so an interrupted extraction never displaces a working copy.
    if (!await check(staging, signal)) throw new Error('语音组件安装校验失败');
    let moved = false;
    try {
      await retryBusy(() => fs.rename(installed, backup), signal);
      moved = true;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { await retryBusy(() => fs.rename(staging, installed), signal); }
    catch (error) {
      // Never delete a destination created by another installer while we were waiting.
      if (!signal.aborted && await check(installed, signal).catch(() => false)) return;
      if (moved) {
        try { await retryBusy(() => fs.rename(backup, installed)); }
        catch { throw new Error('语音组件目录被占用，旧版已保留。请完全退出 Fluent Studio 后重新打开。'); }
      }
      throw error;
    }
  }
  async function install() {
    if (installing) return installing;
    installing = (async () => {
      controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60 * 1000)]);
      const nonce = crypto.randomUUID();
      const partial = path.join(directory, nonce + '.zip'), staging = path.join(directory, 'install-' + nonce);
      let downloaded = false;
      try {
        await fs.mkdir(directory, { recursive: true });
        if (await check(installed, signal)) {
          await discard(backup, true);
          await discard(cache);
          update({ phase: 'ready', progress: 1, error: '' }); return;
        }
        // Recover if the application was interrupted between the two renames.
        const exists = file => fs.lstat(file).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; });
        if (await exists(backup)) {
          // Only an invalid current copy can reach here. Keep the backup intact if it is locked.
          if (await exists(installed)) await retryBusy(() => fs.rename(installed, staging), signal);
          await retryBusy(() => fs.rename(backup, installed), signal);
          if (await check(installed, signal)) {
            await discard(cache);
            update({ phase: 'ready', progress: 1, error: '' }); return;
          }
          await discard(staging, true);
        }
        let zip = partial;
        if (await exists(cache)) {
          const stat = await fs.lstat(cache);
          if (stat.isFile() && stat.size === asset.size && await retryBusy(() => digest(cache), signal) === asset.sha256) zip = cache;
          else await retryBusy(() => fs.unlink(cache), signal);
        }
        if (zip === partial) {
          await download(zip, signal);
          downloaded = true;
        }
        update({ phase: 'installing', progress: 1 });
        await fs.mkdir(staging);
        const archive = await openZipDirectory({
          size: async () => (await fs.stat(zip)).size,
          stream: (start, length) => createReadStream(zip, { start, end: length ? start + length - 1 : undefined }),
        });
        let expanded = 0;
        const names = new Set();
        for (const entry of archive.files) {
          signal.throwIfAborted();
          const name = entry.path;
          if (!/^[\w ./+-]+$/.test(name) || name.startsWith('/') || name.split('/').some(part => part === '..' || part === '.') ||
              names.has(name.toLowerCase()) || entry.type !== 'File' || entry.uncompressedSize > 400 * 1024 * 1024)
            throw new Error('语音组件内容无效');
          names.add(name.toLowerCase()); expanded += entry.uncompressedSize;
          if (expanded > 1500 * 1024 * 1024) throw new Error('语音组件内容超出限制');
          const target = path.join(staging, ...name.split('/'));
          await fs.mkdir(path.dirname(target), { recursive: true });
          await pipeline(entry.stream(), createWriteStream(target, { flags: 'wx' }), { signal });
        }
        await activate(staging, signal);
        await discard(backup, true);
        await discard(cache);
        update({ phase: 'ready', progress: 1, error: '' });
      } catch (error) {
        if (downloaded) await retryBusy(() => fs.rename(partial, cache)).catch(() => {});
        const message = controller.signal.aborted ? '已取消语音组件安装'
          : busy(error) ? '语音组件被占用或没有写入权限。请稍后重试，仍失败请完全退出 Fluent Studio 后重新打开。'
          : error.message;
        update({ phase: 'error', error: message }); throw new Error(message);
      } finally {
        await discard(partial);
        await discard(staging, true);
        controller = undefined;
      }
    })();
    try { return await installing; } finally { installing = undefined; }
  }
  return { state: () => status, install, cancel: () => controller?.abort(),
    binary: () => path.join(installed, 'Fluent.VoiceWorker.exe'), assets: () => installed };
}
module.exports = { createVoiceRuntime, voiceRuntimeAsset: asset };
