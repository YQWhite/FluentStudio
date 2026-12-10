import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, copyFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const { binaries } = require('../electron/replay-p2p.cjs');
const cache = fileURLToPath(new URL('../.local/easytier-2.6.4', import.meta.url));
const bundles = [
  ['win.zip', 'https://github.com/EasyTier/EasyTier/releases/download/v2.6.4/easytier-windows-x86_64-v2.6.4.zip',
    '27af91e270e554709b048bd32327fefd2dfce5062ae1e8701af7550c6f525f84'],
  ['source.tar.gz', 'https://codeload.github.com/EasyTier/EasyTier/tar.gz/refs/tags/v2.6.4',
    '352c0866da709415a837405a6ce4f51b8dfae27e5d5c1da1fb4d8f7338e46795'],
  ['wintun.zip', 'https://www.wintun.net/builds/wintun-0.14.1.zip',
    '07c256185d6ee3652e09fa55c0b673e2624b565e02c4b9091c79ca7d2f24ef51'],
];
async function check(file, expected) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('EasyTier checksum mismatch: ' + path.basename(file));
}
// 只在缓存缺失时下载，临时文件通过校验后才移入缓存。重命名失败时复验已有缓存，允许复用并发构建的结果。
async function archive([name, url, hash], tmp) {
  const cached = path.join(cache, name);
  try { await check(cached, hash); return cached; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok || !response.body) throw new Error('Could not download ' + name + ': HTTP ' + response.status);
  const downloaded = path.join(tmp, name);
  await pipeline(response.body, createWriteStream(downloaded, { flags: 'wx' }));
  await check(downloaded, hash);
  try { await rename(downloaded, cached); } catch (issue) { await check(cached, hash).catch(() => { throw issue; }); }
  return cached;
}
// 按运行端的清单逐个校验并复制二进制，同时备齐随包交付的源码归档和许可证。
export async function prepareEasyTier(destination) {
  await mkdir(cache, { recursive: true });
  const temporary = await mkdtemp(path.join(cache, 'prepare-'));
  try {
    const [windows, source, wintun] = await Promise.all(bundles.map(item => archive(item, temporary)));
    const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const extract = (file, members) => promisify(execFile)(tar, ['-xf', file, '-C', temporary, ...members], { windowsHide: true });
    const names = Object.keys(binaries);
    await Promise.all([
      extract(windows, names.map(name => 'easytier-windows-x86_64/' + name)),
      extract(source, ['EasyTier-2.6.4/LICENSE']),
      extract(wintun, ['wintun/LICENSE.txt']),
    ]);
    await mkdir(destination, { recursive: true });
    for (const name of names) {
      const file = path.join(temporary, 'easytier-windows-x86_64', name);
      await check(file, binaries[name]);
      await copyFile(file, path.join(destination, name));
    }
    await Promise.all([
      copyFile(source, path.join(destination, 'EasyTier-2.6.4-source.tar.gz')),
      copyFile(path.join(temporary, 'EasyTier-2.6.4', 'LICENSE'), path.join(destination, 'EasyTier-LICENSE.txt')),
      copyFile(path.join(temporary, 'wintun', 'LICENSE.txt'), path.join(destination, 'Wintun-LICENSE.txt')),
      writeFile(path.join(destination, 'NOTICE.txt'),
        'EasyTier 2.6.4 (LGPL-3.0), distributed unmodified as a separate program. https://github.com/EasyTier/EasyTier\r\n' +
        'Wintun 0.14.1, Copyright WireGuard LLC. Unmodified signed binary from https://www.wintun.net/\r\n'),
    ]);
    return destination;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
