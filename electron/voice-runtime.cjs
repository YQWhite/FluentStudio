const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const openZipDirectory = require('unzipper/lib/Open/directory');

const asset = Object.freeze({ version: 1, filename: 'fluent-voice-runtime-v1-win32-x64.zip',
  size: 412479130, sha256: '4d2a68bea11adbcc0ca5980dafc940e9f97d4d4e0aee92ff9a75fefed8b16b6f' });
const route = 'https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/voice-runtime-v1';
const digest = async file => {
  const hash = crypto.createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
};
function createVoiceRuntime({ directory, fetchImpl = fetch, onChange = () => {} }) {
  const installed = path.join(directory, 'runtime-v1');
  let installing, controller, status = { phase: 'missing', progress: 0, error: '' };
  function update(next) { status = { ...status, ...next }; onChange(); }
  async function check() {
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(installed, 'runtime-manifest.json'), 'utf8'));
      if (manifest.version !== 1 || !Array.isArray(manifest.files) || manifest.files.length > 2000) return false;
      for (const file of manifest.files) {
        if (typeof file.path !== 'string' || !/^[\w ./+-]+$/.test(file.path) || file.path.split('/').includes('..')) return false;
        const local = path.join(installed, ...file.path.split('/'));
        if ((await fs.lstat(local)).isSymbolicLink() || (await fs.stat(local)).size !== file.size || await digest(local) !== file.sha256) return false;
      }
      return manifest.files.some(file => file.path === 'Fluent.VoiceWorker.exe') && manifest.files.some(file => file.path === 'chromium/chrome.exe');
    } catch { return false; }
  }
  async function install() {
    if (installing) return installing;
    installing = (async () => {
      if (await check()) { update({ phase: 'ready', progress: 1, error: '' }); return; }
      controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60 * 1000)]);
      await fs.mkdir(directory, { recursive: true });
      const nonce = crypto.randomUUID();
      const zip = path.join(directory, nonce + '.zip'), staging = path.join(directory, 'install-' + nonce);
      try {
        update({ phase: 'downloading', progress: 0, error: '' });
        const redirect = await fetchImpl(route, { redirect: 'manual', signal });
        await redirect.body?.cancel();
        const url = new URL(redirect.headers.get('location') || route);
        const expected = `/fluentstudio/dependencies/broadcast-assets/voice-runtime-v1/${asset.sha256}/${asset.filename}`;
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
        const backup = installed + '.previous';
        await fs.rm(backup, { force: true, recursive: true });
        await fs.rename(installed, backup).catch(error => { if (error.code !== 'ENOENT') throw error; });
        try { await fs.rename(staging, installed); }
        catch (error) { await fs.rename(backup, installed).catch(() => {}); throw error; }
        await fs.rm(backup, { force: true, recursive: true });
        if (!await check()) throw new Error('语音组件安装校验失败');
        update({ phase: 'ready', progress: 1, error: '' });
      } catch (error) {
        const message = controller.signal.aborted ? '已取消语音组件安装' : error.message;
        update({ phase: 'error', error: message }); throw new Error(message);
      } finally {
        await fs.rm(zip, { force: true });
        await fs.rm(staging, { force: true, recursive: true });
        controller = undefined;
      }
    })();
    try { return await installing; } finally { installing = undefined; }
  }
  return { state: () => status, install, cancel: () => controller?.abort(),
    binary: () => path.join(installed, 'Fluent.VoiceWorker.exe'), assets: () => installed };
}
module.exports = { createVoiceRuntime, voiceRuntimeAsset: asset };
