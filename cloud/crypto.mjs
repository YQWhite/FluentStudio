import crypto from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(crypto.scrypt);
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export function timingEqual(a, b) {
  const first = Buffer.from(String(a));
  const second = Buffer.from(String(b));
  return first.length === second.length && crypto.timingSafeEqual(first, second);
}
export function keyedHash(key, value) {
  return crypto.createHmac('sha256', key).update(value).digest('hex');
}
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128)
    throw Object.assign(new Error('密码需要 12–128 个字符'), { status: 400 });
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}
// 按存档中记录的 scrypt 参数验证，使现有账号沿用创建密码时使用的参数。
export async function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || password.length > 128) return false;
  const [, n, r, p, salt, hash] = String(encoded || '').split('$');
  if (!salt || !hash) return false;
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), 64, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return timingEqual(actual.toString('base64'), hash);
}
export function encrypt(key, value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}
export function decrypt(key, value) {
  const [iv, tag, data] = value.split('.').map((part) => Buffer.from(part, 'base64'));
  const cipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8');
}
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(bytes) {
  let bits = 0, value = 0, result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { result += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}
export function base32Decode(input) {
  let bits = 0, value = 0;
  const result = [];
  for (const char of input.toUpperCase().replace(/=+$/, '')) {
    const n = alphabet.indexOf(char);
    if (n < 0) throw new Error('Invalid base32');
    value = (value << 5) | n;
    bits += 5;
    if (bits >= 8) { result.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(result);
}
export function totp(secret, time = Date.now(), { digits = 6, algorithm = 'sha1', period = 30 } = {}) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(time / (period * 1000))));
  const digest = crypto.createHmac(algorithm, base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}
// 允许相邻时间步的时钟偏差，返回步号供调用方持久化，以便拒绝重放。
export function verifyTotp(secret, code, time = Date.now(), lastStep = -1) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const step = Math.floor(time / 30000);
  for (const shift of [0, -1, 1]) {
    if (step + shift > lastStep && timingEqual(totp(secret, (step + shift) * 30000), code)) return step + shift;
  }
  return null;
}
