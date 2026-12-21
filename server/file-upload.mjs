import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Write incoming chunks directly to disk. Neither JSON nor an in-memory body sets a media size cap.
export async function storeFileUpload(stream, uploadDir, inspect) {
  await fs.mkdir(uploadDir, { recursive: true });
  if ((await fs.lstat(uploadDir)).isSymbolicLink()) throw new Error('素材目录无效');
  const temporary = path.join(uploadDir, '.upload-' + crypto.randomUUID());
  let handle;
  try {
    handle = await fs.open(temporary, 'wx');
    const digest = crypto.createHash('sha256'); let size = 0;
    for await (const chunk of stream) {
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
    const sha256 = digest.digest('hex'), filename = sha256 + '.' + extension, target = path.join(uploadDir, filename);
    await handle.close(); handle = null;
    try {
      const existing = await fs.lstat(target);
      if (!existing.isFile() || existing.isSymbolicLink() || existing.size !== size) throw new Error('现有素材冲突');
      const verify = crypto.createHash('sha256');
      for await (const chunk of createReadStream(target)) verify.update(chunk);
      if (verify.digest('hex') !== sha256) throw new Error('现有素材冲突');
    } catch (error) { if (error.code !== 'ENOENT') throw error; await fs.rename(temporary, target); }
    return { path: '/uploads/' + filename, size, mime, sha256 };
  } finally { await handle?.close().catch(() => {}); await fs.rm(temporary, { force: true }); }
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
