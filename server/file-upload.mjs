import fs from 'node:fs/promises';
import { createReadStream, lstatSync, renameSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getLocalWriteLease } from './local-write-guard.mjs';

const identity = stat => [stat.dev, stat.ino, stat.birthtimeMs].join(':');
const fileIdentity = stat => [identity(stat), stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
const scopeConflict = () => Object.assign(new Error('工作副本正在切换'), { status: 409, code: 'WORK_COPY_CONFLICT' });

// Write incoming chunks directly to disk. Neither JSON nor an in-memory body sets a media size cap.
export async function storeFileUpload(stream, uploadDir, inspect, { lease = getLocalWriteLease(stream) } = {}) {
  uploadDir = path.resolve(uploadDir);
  const assertCurrent = () => lease?.assertCurrent();
  assertCurrent();
  await fs.mkdir(uploadDir, { recursive: true });
  assertCurrent();
  const originalDirectory = lstatSync(uploadDir);
  if (!originalDirectory.isDirectory() || originalDirectory.isSymbolicLink()) throw new Error('素材目录无效');
  const assertDestination = () => {
    assertCurrent();
    let current;
    try { current = lstatSync(uploadDir); } catch (error) { if (error.code === 'ENOENT') throw scopeConflict(); throw error; }
    if (!current.isDirectory() || current.isSymbolicLink() || identity(current) !== identity(originalDirectory)) throw scopeConflict();
  };
  // Staging must stay outside the owner-swapped and backed-up uploads tree.
  const staging = path.join(path.dirname(uploadDir), '.pending-uploads');
  await fs.mkdir(staging, { recursive: true });
  if ((await fs.lstat(staging)).isSymbolicLink()) throw new Error('素材目录无效');
  assertDestination();
  const operation = await fs.mkdtemp(path.join(staging, '.upload-'));
  const operationIdentity = identity(lstatSync(operation));
  const temporary = path.join(operation, 'data');
  let handle, existingIdentity;
  try {
    assertDestination();
    handle = await fs.open(temporary, 'wx');
    const digest = crypto.createHash('sha256'); let size = 0;
    for await (const chunk of stream) {
      assertCurrent();
      size += chunk.length;
      if (!Number.isSafeInteger(size)) throw new Error('文件长度无效');
      digest.update(chunk); await handle.writeFile(chunk);
    }
    await handle.close(); handle = await fs.open(temporary, 'r');
    const read = async (offset, length) => {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0 || offset + length > size) throw new Error('文件内容不完整');
      const bytes = Buffer.alloc(length); let filled = 0;
      while (filled < length) { const result = await handle.read(bytes, filled, length - filled, offset + filled); if (!result.bytesRead) throw new Error('文件内容不完整'); filled += result.bytesRead; }
      return bytes;
    };
    const { extension, mime } = await inspect({ size, read });
    if (typeof extension !== 'string' || !/^[a-z0-9]{1,10}$/.test(extension)) throw new Error('文件内容不完整');
    const sha256 = digest.digest('hex'), filename = sha256 + '.' + extension, target = path.join(uploadDir, filename);
    await handle.close(); handle = null;
    try {
      const existing = await fs.lstat(target);
      if (!existing.isFile() || existing.isSymbolicLink() || existing.size !== size) throw new Error('现有素材冲突');
      const verify = crypto.createHash('sha256');
      for await (const chunk of createReadStream(target)) verify.update(chunk);
      if (verify.digest('hex') !== sha256) throw new Error('现有素材冲突');
      existingIdentity = fileIdentity(existing);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    // The lease, directory identity, target check and final rename are one
    // synchronous turn, so a queued owner replacement cannot run between them.
    assertDestination();
    let currentTarget;
    try { currentTarget = lstatSync(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (currentTarget) {
      if (!currentTarget.isFile() || currentTarget.isSymbolicLink() || !existingIdentity || fileIdentity(currentTarget) !== existingIdentity) throw new Error('现有素材冲突');
    } else {
      if (existingIdentity) throw scopeConflict();
      renameSync(temporary, target);
    }
    return { path: '/uploads/' + filename, size, mime, sha256 };
  } finally {
    await handle?.close().catch(() => {});
    // Never resolve cleanup through uploads, which may now belong to someone
    // else. Only remove this operation's still-identical private directory.
    try {
      const current = lstatSync(operation);
      if (!current.isSymbolicLink() && identity(current) === operationIdentity) {
        await fs.rm(temporary, { force: true });
        await fs.rmdir(operation);
      }
    } catch (error) { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; }
  }
}

export const CLIENT_IMAGE_EXTENSIONS = 'png|jpe?g|jpe|jfif|webp|gif|avif|bmp|dib|svg|ico';
export function validateClientBackground(value) {
  if (typeof value !== 'string' || value && !new RegExp('^/uploads/[a-f0-9]{24,64}\\.(' + CLIENT_IMAGE_EXTENSIONS + ')$', 'i').test(value)) throw new Error('客户端背景图片路径无效');
  return value;
}
export async function inspectImageFile({ size, read }) {
  if (size < 12) throw new Error('图片内容无效');
  const head = await read(0, Math.min(size, 4096));
  const text = head.toString('utf8'), ascii = head.toString('ascii');
  let extension, mime;
  if (head.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) [extension,mime] = ['png','image/png'];
  else if (head[0] === 255 && head[1] === 216 && head[2] === 255) [extension,mime] = ['jpg','image/jpeg'];
  else if (/^GIF8[79]a/.test(ascii)) [extension,mime] = ['gif','image/gif'];
  else if (ascii.startsWith('RIFF') && ascii.slice(8,12) === 'WEBP') [extension,mime] = ['webp','image/webp'];
  else if (ascii.slice(4,8) === 'ftyp' && /avif|avis/.test(ascii.slice(8,Math.min(head.readUInt32BE(0),head.length)))) [extension,mime] = ['avif','image/avif'];
  else if (ascii.startsWith('BM')) [extension,mime] = ['bmp','image/bmp'];
  else if (head.readUInt32LE(0) === 0x10000) [extension,mime] = ['ico','image/x-icon'];
  else if (/^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(text)) [extension,mime] = ['svg','image/svg+xml'];
  else throw new Error('支持 PNG、JPEG、WebP、GIF、AVIF、BMP、SVG 和 ICO 图片');
  return { extension, mime };
}
