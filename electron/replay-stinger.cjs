const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const size = 878593;
const sha256 = 'cb2b0cba5bcdf25bc378712481308c810c598c6140776e292a9f5b799b92aecf';
const filename = 'fluent-replay-stinger.webm';
const route = 'https://fluentapi.shamirocloud.cn/v1/client/broadcast-assets/replay-stinger';
const objectPath = `/fluentstudio/dependencies/broadcast-assets/replay-stinger/${sha256}/${filename}`;
const valid = bytes => bytes.length === size && createHash('sha256').update(bytes).digest('hex') === sha256;

async function ensureReplayStinger(dataDir, fetchImpl = fetch) {
  await fs.mkdir(dataDir, { recursive: true });
  const destination = path.resolve(dataDir, filename);
  if (await fs.stat(destination).then(stat => stat.size === size, () => false) &&
      valid(await fs.readFile(destination))) return destination;
  const signal = AbortSignal.timeout(25000);
  const redirect = await fetchImpl(route, { redirect: 'manual', signal });
  await redirect.body?.cancel();
  const url = new URL(redirect.headers.get('location') || route);
  if (redirect.status !== 302 || url.origin !== 'https://cn-nb2.rains3.com' || url.pathname !== objectPath ||
      url.username || url.password || url.hash) throw new Error('无法取得 OBS 转场素材');
  const response = await fetchImpl(url, { redirect: 'error', signal });
  if (!response.ok || Number(response.headers.get('content-length')) !== size || !response.body) {
    await response.body?.cancel();
    throw new Error('OBS 转场素材下载失败');
  }
  const bytes = Buffer.alloc(size), reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw new Error('OBS 转场素材校验失败');
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (offset !== size || !valid(bytes)) throw new Error('OBS 转场素材校验失败');
  const temp = destination + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx' });
    await fs.rename(temp, destination);
  } finally { await fs.rm(temp, { force: true }); }
  return destination;
}

module.exports = { ensureReplayStinger };
