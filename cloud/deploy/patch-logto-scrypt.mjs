import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';

const [source, destination, expectedSha] = process.argv.slice(2);
assert.match(expectedSha || '', /^[a-f0-9]{64}$/);
const original = fs.readFileSync(source, 'utf8');
assert.equal(crypto.hash('sha256', original), expectedSha, 'Logto build changed; review compatibility before retrying');
// 每个兼容补丁锚点必须在基线构建中恰好出现一次，上游实现变化时中止修改。
function edit(needle, replacement) {
  assert.equal(original.split(needle).length, 2, 'Logto compatibility hook no longer matches');
  patched = patched.replace(needle, () => replacement);
}
let patched = original;
edit(
  'function isLegacyHashAlgorithm(algorithm) {\n',
  'function isLegacyHashAlgorithm(algorithm) {\n  if (algorithm === "fluentstudio-scrypt") return true;\n',
);
edit(
  '    const calculatedHash = await executeLegacyHash(parsed, inputPassword);\n',
  '    if (parsed.algorithm === "fluentstudio-scrypt") {\n' +
  '      const [encodedSalt, placeholder] = parsed.args;\n' +
  '      if (parsed.args.length !== 2 || placeholder !== "@" ||\n' +
  '          !/^[A-Za-z0-9+/]{22}==$/.test(encodedSalt) ||\n' +
  '          !/^[A-Za-z0-9+/]{86}==$/.test(parsed.encryptedPassword) ||\n' +
  '          typeof inputPassword !== "string" || inputPassword.length > 128) return false;\n' +
  '      const salt = Buffer.from(encodedSalt, "base64");\n' +
  '      const expected = Buffer.from(parsed.encryptedPassword, "base64");\n' +
  '      if (salt.length !== 16 || expected.length !== 64) return false;\n' +
  '      const actual = await new Promise((resolve, reject) => {\n' +
  '        crypto4.scrypt(inputPassword, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },\n' +
  '          (error, key) => error ? reject(error) : resolve(key));\n' +
  '      });\n' +
  '      return crypto4.timingSafeEqual(actual, expected);\n' +
  '    }\n' +
  '    const calculatedHash = await executeLegacyHash(parsed, inputPassword);\n',
);
// Exercise the exact installed verifier body with a known password and salt.
const verifyCode = /var legacyVerify = (async \(storedPassword, inputPassword\) => \{[\s\S]*?\n\});\nvar encryptPassword/.exec(patched)?.[1];
assert.ok(verifyCode);
const verify = Function('crypto4', 'parseLegacyPassword', 'executeLegacyHash', 'return ' + verifyCode)(
  crypto, value => value, async () => 'existing-legacy-format-hash',
);
const password = 'Fluent-测试-legacy-password', salt = crypto.randomBytes(16);
const digest = await promisify(crypto.scrypt)(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const entry = { algorithm: 'fluentstudio-scrypt', args: [salt.toString('base64'), '@'], encryptedPassword: digest.toString('base64') };
assert.equal(await verify(entry, password), true);
assert.equal(await verify(entry, password + '!'), false);
assert.equal(await verify({ ...entry, args: ['invalid', '@'] }, password), false);
assert.equal(await verify({ algorithm: 'sha256', encryptedPassword: 'existing-legacy-format-hash' }, password), true);
fs.writeFileSync(destination, patched, { flag: 'wx', mode: 0o644 });
console.log('Logto scrypt compatibility passed against the installed verifier');
