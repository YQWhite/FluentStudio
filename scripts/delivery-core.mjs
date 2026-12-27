import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { promoteArtifacts } from './artifact-promotion.mjs';

export const deliveryPrograms = [
  { folder: '后端API', name: 'fluentstudio-api', entry: 'api.mjs', service: 'fluentstudio-api.service', proxy: 'nginx-api.conf' },
  { folder: '管理员后台', name: 'fluentstudio-admin', entry: 'admin.mjs', service: 'fluentstudio-admin.service', proxy: 'nginx-admin.conf', assets: 'admin-ui' },
  { folder: '宣传网站', name: 'fluentstudio-website', entry: 'site.mjs', service: 'fluentstudio-site.service', proxy: 'nginx-site.conf', assets: 'public' },
];
const digest = filename => crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
function sourceFile(root, relative) {
  const filename = path.resolve(root, relative), actual = fs.realpathSync(filename), suffix = path.relative(fs.realpathSync(root), actual);
  if (!suffix || suffix === '..' || suffix.startsWith('..' + path.sep) || path.isAbsolute(suffix)) throw new Error('Delivery source escaped its declared root');
  return filename;
}
export async function productionModules(cloud, entries) {
  const result = await build({ absWorkingDir: cloud, entryPoints: entries, bundle: true, packages: 'external', platform: 'node', format: 'esm', write: false,
    metafile: true, logLevel: 'silent', outdir: path.join(cloud, '.delivery-analysis') });
  if (result.warnings.some(warning => /dynamic|resolve|glob/i.test(warning.text))) throw new Error('Undeclared dynamic dependency in server delivery');
  return Object.keys(result.metafile.inputs).map(relative => {
    const filename = sourceFile(cloud, relative), name = path.relative(cloud, filename).replaceAll(path.sep, '/');
    if (!/^[A-Za-z0-9_./-]+\.mjs$/.test(name) || /(^|\/)(tests?|node_modules)(\/|$)/.test(name)) throw new Error('Unexpected production module: ' + name);
    return name;
  }).sort();
}
export async function verifyDeliveryDirectory(directory, { graph = true } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'component-build.json'), 'utf8'));
  for (const [relative, expected] of Object.entries(manifest.files)) {
    const filename = sourceFile(directory, relative);
    if (!fs.statSync(filename).isFile() || digest(filename) !== expected) throw new Error('Missing or changed delivery file: ' + relative);
  }
  if (graph) {
    const modules = await productionModules(directory, [manifest.entry, 'cli.mjs']);
    if (modules.some(file => !Object.hasOwn(manifest.files, file))) throw new Error('Unlisted production import');
  }
  return manifest;
}
function copyTree(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Static resources cannot contain directory links');
    if (/^(?:node_modules|tests?|\.data|\.env|.*\.log)$/.test(entry.name)) continue;
    if (entry.isDirectory()) copyTree(path.join(source, entry.name), path.join(target, entry.name));
    else if (entry.isFile()) fs.copyFileSync(path.join(source, entry.name), path.join(target, entry.name));
  }
}
function filesUnder(directory, prefix = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? filesUnder(path.join(directory, entry.name), prefix + entry.name + '/') : [prefix + entry.name]);
}
export async function prepareDelivery({ root, outputRoot = path.resolve(root, '..') }) {
  root = path.resolve(root); outputRoot = path.resolve(outputRoot);
  const cloud = path.join(root, 'cloud'), pkg = JSON.parse(fs.readFileSync(path.join(cloud, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(cloud, 'package-lock.json'), 'utf8'));
  let commit = null, dirty = null;
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); dirty = !!execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch {}
  const stage = path.join(outputRoot, '.fluent-delivery-' + crypto.randomUUID()); fs.mkdirSync(stage, { recursive: true });
  const entries = [];
  for (const program of deliveryPrograms) {
    const target = path.join(stage, program.folder); fs.mkdirSync(target);
    for (const relative of await productionModules(cloud, [program.entry, 'cli.mjs'])) {
      const destination = path.join(target, relative); fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.copyFileSync(sourceFile(cloud, relative), destination);
    }
    fs.copyFileSync(path.join(cloud, '.env.example'), path.join(target, '.env.example'));
    if (program.assets) copyTree(program.assets === 'public' ? path.join(root, 'site/public') : path.join(cloud, program.assets), path.join(target, program.assets));
    const config = { ...pkg, name: program.name, scripts: { start: `node ${program.entry}`, init: 'node cli.mjs init', 'smtp-check': 'node cli.mjs smtp-check', ...(program.entry === 'api.mjs' ? { publish: 'node cli.mjs publish' } : { 'setup-token': 'node cli.mjs setup-token' }) } };
    fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify(config, null, 2) + '\n');
    const frozen = structuredClone(lock); frozen.name = program.name; frozen.packages[''].name = program.name;
    fs.writeFileSync(path.join(target, 'package-lock.json'), JSON.stringify(frozen, null, 2) + '\n');
    fs.copyFileSync(path.join(cloud, 'README.md'), path.join(target, '服务说明.md'));
    fs.copyFileSync(path.join(root, 'deploy', program.proxy), path.join(target, program.proxy));
    fs.copyFileSync(program.entry === 'site.mjs' ? path.join(cloud, 'deploy/fluent-site.service') : path.join(root, 'deploy', program.service), path.join(target, program.service));
    fs.writeFileSync(path.join(target, '.gitignore'), 'node_modules/\n.data/\n.env\n*.log\n');
    const manifest = { format: 1, component: program.name, entry: program.entry, version: pkg.version, commit, dirty, builtAt: new Date().toISOString(), capabilities: program.entry === 'api.mjs' ? ['desktop-startup-v1', 'desktop-settle-v1', 'workspace-sync-v1', 'replay-compatibility-v1'] : [], files: Object.fromEntries(filesUnder(target).sort().map(file => [file, digest(path.join(target, file))])) };
    fs.writeFileSync(path.join(target, 'component-build.json'), JSON.stringify(manifest, null, 2) + '\n');
    await verifyDeliveryDirectory(target); entries.push({ stage: target, target: path.join(outputRoot, program.folder) });
  }
  const ops = path.join(stage, '部署资料'); fs.mkdirSync(ops);
  for (const file of ['nginx-api.conf', 'nginx-admin.conf', 'nginx-site.conf', 'fluentstudio-api.service', 'fluentstudio-admin.service']) fs.copyFileSync(path.join(root, 'deploy', file), path.join(ops, file));
  fs.copyFileSync(path.join(cloud, 'deploy/fluent-site.service'), path.join(ops, 'fluentstudio-site.service'));
  // Source-only checkouts need no deployment-specific key. Include an explicitly
  // configured public key when exporting for an existing server.
  const publicKeyFile = path.join(root, '.local/cloud-public-key.pem');
  if (fs.existsSync(publicKeyFile)) fs.copyFileSync(publicKeyFile, path.join(ops, '界面签名公钥.pem'));
  entries.push({ stage: ops, target: path.join(outputRoot, '部署资料') });
  return { stage, entries, commit, dirty, version: pkg.version };
}
export async function exportDelivery(options) {
  const prepared = await prepareDelivery(options);
  const outputRoot = path.resolve(options.outputRoot || path.resolve(options.root, '..'));
  const transaction = promoteArtifacts(prepared.entries, { root: outputRoot, backupRoot: path.join(outputRoot, '源码/.local/delivery-backups'), journalPath: path.join(outputRoot, '源码/.local/delivery-last.json') });
  transaction.complete(); return { ...prepared, journalPath: transaction.journalPath };
}
