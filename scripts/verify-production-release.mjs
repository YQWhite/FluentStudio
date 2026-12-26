import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { clientVersion } from './client-version.mjs';

// This verifier only reads public production endpoints and temporary local files.
// It deliberately never imports the installer launcher or creates an updater.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const {
  compareVersions,
  validateReleaseEnvelope,
  downloadVerifiedRelease,
  extractInstallerPayload,
  extractUpdateZip,
  materializeDelta,
  readUpdateZip,
} = require('../electron/updater.cjs');

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

// 错误报告只保留 URL 的源和路径，避免把短期下载凭据写入日志。
function redact(message) {
  return String(message).replace(/https?:\/\/[^\s"'<>]+/g, (value) => {
    try { const url = new URL(value); return url.origin + url.pathname; }
    catch { return '[redacted URL]'; }
  });
}

function origin(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} must be an HTTPS origin`); }
  ensure(url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash, `${label} must be an HTTPS origin`);
  return url.origin;
}

function optionsFromArgs(args) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const options = { version: pkg.version, channel: 'lts', api: 'https://fluentapi.shamirocloud.cn', site: 'https://fluent.shamirocloud.cn', timeoutMs: 300000 };
  const names = new Map([
    ['--version', 'version'], ['--api', 'api'], ['--site', 'site'],
    ['--channel', 'channel'],
    ['--public-key', 'publicKey'], ['--output', 'output'],
    ['--sha256', 'sha256'], ['--inner-sha256', 'innerSha256'],
    ['--size', 'size'], ['--timeout-ms', 'timeoutMs'], ['--delta-from', 'deltaFrom'],
  ]);
  for (let index = 0; index < args.length; index++) {
    const name = names.get(args[index]);
    ensure(name && args[index + 1] && !args[index + 1].startsWith('--'), 'Unknown option or missing option value; use --help');
    options[name] = args[++index];
  }
  compareVersions(options.version, '0.0.0');
  ensure(['lts', 'replay'].includes(options.channel), 'Channel must be lts or replay');
  if (!args.includes('--version')) options.version = clientVersion(root, options.channel);
  if (options.deltaFrom) ensure(compareVersions(options.version, options.deltaFrom) > 0, 'The delta base must be older than the release');
  ensure(compareVersions(options.version, '0.0.0') > 0, 'Expected version must be greater than 0.0.0');
  options.api = origin(options.api, 'API');
  options.site = origin(options.site, 'Website');
  options.timeoutMs = Number(options.timeoutMs);
  ensure(Number.isSafeInteger(options.timeoutMs) && options.timeoutMs >= 15000 && options.timeoutMs <= 600000, 'Timeout must be between 15000 and 600000 milliseconds');
  if (options.size !== undefined) {
    options.size = Number(options.size);
    ensure(Number.isSafeInteger(options.size) && options.size >= 100, 'Expected package size is invalid');
  }
  for (const name of ['sha256', 'innerSha256']) if (options[name] !== undefined) ensure(/^[a-f0-9]{64}$/.test(options[name]), 'Expected SHA256 is invalid');
  options.output = path.resolve(root, options.output || `.local/production-release-validation-${options.version}.json`);
  return options;
}

// 验签信任根来自本地，依次采用显式公钥文件、客户端构建配置或默认公钥文件。
function pinnedKey(options) {
  const configPath = path.join(root, '.local', 'online-client.json');
  const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
  const pem = options.publicKey
    ? fs.readFileSync(path.resolve(root, options.publicKey), 'utf8')
    : config.publicKey || config.signingPublicKey || config.publicKeyPem || fs.readFileSync(path.join(root, '.local', 'cloud-public-key.pem'), 'utf8');
  ensure(typeof pem === 'string' && !pem.includes('PRIVATE KEY'), 'Only the existing public signing key is accepted');
  const key = crypto.createPublicKey(pem);
  ensure(key.asymmetricKeyType === 'ed25519', 'The pinned signing key must be Ed25519');
  const normalized = key.export({ type: 'spki', format: 'pem' });
  return { key, sha256: crypto.createHash('sha256').update(normalized).digest('hex') };
}

async function digest(filename) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  for await (const chunk of fs.createReadStream(filename)) { bytes += chunk.length; hash.update(chunk); }
  return { bytes, sha256: hash.digest('hex') };
}

// 先固定验签后的版本，再验证安装包、官网跳转和可选的增量重建。失败也会记录报告和临时文件清理结果。
async function verify(options) {
  const report = {
    ok: false, startedAt: new Date().toISOString(), version: options.version, channel: options.channel,
    apiOrigin: options.api, websiteOrigin: options.site, transport: [],
    installerLaunched: false, userClientProcessTouched: false,
    sourceChanged: false, temporaryFilesCleaned: false,
  };
  let temporary, failure, release, delta;
  const signal = AbortSignal.timeout(options.timeoutMs);
  const storageHost = 'cn-nb2.rains3.com';
  const storagePath = () => `/fluentstudio/releases/${options.channel}/win32/x64/${release.version}/${release.sha256}.exe`;
  const deltaStoragePath = () => delta ? `/fluentstudio/releases/${options.channel}/win32/x64/${release.version}/delta/${delta.from}/${delta.sha256}.zip` : null;

  // The native helper can support older API proxies. This production verifier
  // explicitly forbids that fallback, proving the complete package used S3.
  async function readOnlyFetch(input, init = {}) {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const method = String(init.method || 'GET').toUpperCase();
    ensure(['GET', 'HEAD'].includes(method), 'A mutating request was blocked');
    ensure([new URL(options.api).host, new URL(options.site).host, storageHost].includes(url.host), 'An unexpected request host was blocked');
    ensure(url.protocol === 'https:' && !url.username && !url.password, 'An unsafe request URL was blocked');
    ensure(!(url.origin === options.api && url.pathname === '/v1/client/releases/download'), 'API package proxy fallback was blocked; S3 direct download is required');
    if (url.hostname === storageHost) ensure(release && [storagePath(), deltaStoragePath()].includes(url.pathname) && !url.port && !url.hash, 'S3 package path does not match the signed release');
    const record = { method, host: url.host, path: url.pathname };
    if (url.origin === options.api && url.pathname.endsWith('/download-link')) {
      record.version = url.searchParams.get('version');
      ensure(record.version === options.version, 'Download link must be pinned to the expected version');
      record.from = url.searchParams.get('from');
      ensure(!record.from || record.from === options.deltaFrom, 'Delta link must be pinned to the expected base');
    }
    const range = new Headers(init.headers).get('range');
    if (range) record.range = range;
    report.transport.push(record);
    const response = await fetch(url, {
      ...init, method, redirect: init.redirect || 'error',
      signal: AbortSignal.any([signal, ...(init.signal ? [init.signal] : [])]),
    });
    Object.assign(record, { status: response.status, contentType: response.headers.get('content-type'), contentLength: response.headers.get('content-length') });
    return response;
  }

  async function json(input, label) {
    const response = await readOnlyFetch(input, { headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(15000) });
    ensure(response.status === 200 && response.headers.get('content-type')?.includes('application/json'), `${label} did not return JSON with status 200 (received ${response.status})`);
    const text = await response.text();
    ensure(Buffer.byteLength(text) <= 128 * 1024, `${label} response exceeded the metadata limit`);
    return JSON.parse(text);
  }

  try {
    const pinned = pinnedKey(options);
    const envelope = await json(new URL('/v1/client/releases/latest?platform=win32&arch=x64&channel='+options.channel, options.api), 'Latest release');
    release = validateReleaseEnvelope(envelope, { apiUrl: options.api, publicKey: pinned.key, currentVersion: '0.0.0', channel: options.channel });
    ensure(release.version === options.version, 'Production latest release differs from the expected version');
    ensure(release.packageFormat === 'installer', 'The production release must be a Windows installer');
    if (options.sha256) ensure(release.sha256 === options.sha256, 'Signed package SHA256 differs from the expected SHA256');
    if (options.size !== undefined) ensure(release.size === options.size, 'Signed package size differs from the expected size');
    Object.assign(report, { signatureVerifiedWithPinnedKey: true, pinnedPublicKeySha256: pinned.sha256, packageFormat: release.packageFormat, size: release.size, sha256: release.sha256 });

    temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'fluent-production-release-'));
    const installer = path.join(temporary, 'package.exe'), innerZip = path.join(temporary, 'payload.zip');
    const started = performance.now();
    await downloadVerifiedRelease(release, installer, { apiUrl: options.api, fetchImpl: readOnlyFetch, signal });
    const elapsed = (performance.now() - started) / 1000;
    const direct = report.transport.find((entry) => entry.host === storageHost && !entry.range && entry.status === 200);
    ensure(direct && direct.contentType?.split(';')[0].trim() === 'application/vnd.microsoft.portable-executable', 'Native download did not receive the installer directly from S3');
    ensure(report.transport.some((entry) => entry.path === '/v1/client/releases/download-link' && entry.version === release.version && entry.status === 200), 'Native download did not obtain the exact-version link');
    const whole = await digest(installer);
    ensure(whole.bytes === release.size && whole.sha256 === release.sha256, 'Independent whole-installer SHA256 check failed');
    Object.assign(report, { directS3: true, versionBoundLink: true, wholeHashIndependentlyVerified: true, downloadSeconds: Number(elapsed.toFixed(3)), averageMiBPerSecond: Number((release.size / 1048576 / elapsed).toFixed(3)) });

    const inner = await extractInstallerPayload(installer, innerZip, { signal });
    const independent = await digest(innerZip);
    ensure(independent.bytes === inner.size && independent.sha256 === inner.sha256, 'Independent inner ZIP SHA256 check failed');
    if (options.innerSha256) ensure(inner.sha256 === options.innerSha256, 'Inner ZIP SHA256 differs from the expected SHA256');
    report.inner = { ...inner, independentHashVerified: true };

    const websiteRelease = await json(new URL('/portal-api/release?channel='+options.channel, options.site), 'Website release');
    ensure(websiteRelease.version === release.version && websiteRelease.size === release.size && websiteRelease.packageFormat === release.packageFormat, 'Website release metadata does not match the signed API release');
    const download = await readOnlyFetch(new URL('/portal-api/download?channel='+options.channel, options.site), { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    ensure(download.status === 302, 'Website download did not return status 302');
    let location;
    try { location = new URL(download.headers.get('location')); } catch { throw new Error('Website download did not return a valid absolute destination'); }
    await download.body?.cancel();
    ensure(location.protocol === 'https:' && location.hostname === storageHost && !location.port && !location.username && !location.password && !location.hash && location.pathname === storagePath(), 'Website download points to an unexpected storage package');
    const range = await readOnlyFetch(location, { headers: { Range: 'bytes=0-1', 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(15000) });
    if (range.status !== 206) { await range.body?.cancel(); throw new Error(`S3 did not honor the two-byte installer range (received ${range.status})`); }
    const contentRange = range.headers.get('content-range');
    ensure(contentRange === `bytes 0-1/${release.size}`, 'S3 range size differs from the signed installer size');
    const magic = Buffer.from(await range.arrayBuffer());
    ensure(magic.length === 2 && magic.toString('ascii') === 'MZ', 'Website download does not point to an MZ executable');
    report.website = { releaseStatus: 200, version: websiteRelease.version, downloadStatus: 302, s3Host: location.hostname, s3Path: location.pathname, rangeStatus: 206, contentRange, magic: 'MZ' };
    if (options.deltaFrom) {
      delta = release.deltas.find(item => item.from === options.deltaFrom);
      ensure(delta, 'The signed release does not have a delta for the expected base');
      const deltaZip = path.join(temporary, 'delta.zip');
      const baseZip = path.join(temporary, 'baseline.zip'), base = path.join(temporary, 'baseline');
      const staged = path.join(temporary, 'staged');
      const localBase = path.join(root, options.channel === 'replay' ? 'build-replay/releases' : 'build-online/releases', `${options.channel === 'replay' ? 'Fluent-Studio-Replay' : 'Fluent-Studio'}-${delta.from}-win32-x64-Setup.exe`);
      await Promise.all([
        downloadVerifiedRelease({ ...release, ...delta, packageFormat: 'zip' }, deltaZip, { apiUrl: options.api, fetchImpl: readOnlyFetch, signal }),
        extractInstallerPayload(localBase, baseZip, { signal }),
      ]);
      await extractUpdateZip(baseZip, base, { signal, exeName: options.channel === 'replay' ? 'Fluent Studio Replay.exe' : 'Fluent Studio.exe' });
      await materializeDelta(deltaZip, base, staged, { from: delta.from, version: release.version, signal, exeName: options.channel === 'replay' ? 'Fluent Studio Replay.exe' : 'Fluent Studio.exe' });
      const { entries } = await readUpdateZip(innerZip);
      const files = entries.filter(({ entry }) => entry.type === 'File');
      for (const { entry, relative } of files) {
        const expected = crypto.createHash('sha256');
        for await (const chunk of entry.stream()) expected.update(chunk);
        const actual = await digest(path.join(staged, ...relative.split('/')));
        ensure(actual.bytes === entry.uncompressedSize && actual.sha256 === expected.digest('hex'), 'A reconstructed file differs from the full installer');
      }
      const fileCount = (await fsp.readdir(staged, { withFileTypes:true, recursive:true })).filter(file => file.isFile()).length;
      ensure(fileCount === files.length, 'The reconstructed installer includes extra files');
      report.delta = { ...delta, reconstructedFiles: files.length, matchesFullInstaller: true };
    }
    report.ok = true;
  } catch (error) {
    failure = error;
    report.error = redact(error.message);
  } finally {
    if (temporary) {
      try { await fsp.rm(temporary, { recursive: true, force: true }); report.temporaryFilesCleaned = true; }
      catch (error) { report.ok = false; report.cleanupError = redact(error.message); failure ||= error; }
    } else report.temporaryFilesCleaned = true;
    report.validatedAt = new Date().toISOString();
    await fsp.mkdir(path.dirname(options.output), { recursive: true });
    await fsp.writeFile(options.output, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  console.log(`${report.ok ? 'PASS' : 'FAIL'} ${options.version}: ${options.output}`);
  if (report.ok) console.log(`Verified Ed25519 signature, ${report.size} installer bytes, inner ZIP, and website S3 redirect; download ${report.downloadSeconds}s (${report.averageMiBPerSecond} MiB/s). Temporary packages removed.`);
  if (failure) throw failure;
  return report;
}

if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
  console.log(`Usage: node scripts/verify-production-release.mjs [--version 2.6.0] [--channel lts|replay] [--sha256 HEX] [--inner-sha256 HEX] [--size BYTES]
       [--api HTTPS_ORIGIN] [--site HTTPS_ORIGIN] [--public-key PEM_PATH] [--output JSON_PATH] [--timeout-ms 300000] [--delta-from BASE_VERSION]

Defaults to the selected channel's source version, production API/website, and the protected client's existing public signing key.
Performs GET requests only, validates the S3 installer and inner ZIP, and removes temporary files.
With --delta-from, downloads the signed delta and proves the reconstructed files match the full installer.
Does not launch an installer or alter a client, account, release, or production service. Reports omit signed URL queries.`);
} else {
  try { await verify(optionsFromArgs(process.argv.slice(2))); }
  catch (error) { console.error(redact(error.message)); process.exitCode = 1; }
}
