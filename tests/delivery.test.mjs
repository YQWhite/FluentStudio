import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { productionModules, prepareDelivery, verifyDeliveryDirectory, deliveryPrograms } from '../scripts/delivery-core.mjs';
import { promoteArtifacts, recoverArtifactPromotion } from '../scripts/artifact-promotion.mjs';
import { copyComponentModules } from '../cloud/deploy/copy-components.mjs';
const root = path.resolve(import.meta.dirname, '..');
function temporary(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-delivery-unit-')); t.after(() => { assert.equal(path.dirname(dir), path.resolve(os.tmpdir())); assert.ok(path.basename(dir).startsWith('fluent-delivery-unit-')); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }); return dir; }

test('production closures include startup, settlement, SSO, diagnostics and each shipped CLI dependency', async t => {
  const output = temporary(t), cleanRoot = path.join(output, 'source');
  fs.mkdirSync(cleanRoot);
  for (const directory of ['cloud', 'site/public', 'deploy']) fs.cpSync(path.join(root, directory), path.join(cleanRoot, directory), {
    recursive: true, filter: filename => !/^(?:node_modules|\.data|\.env|\.env\..+)$/.test(path.basename(filename)) || path.basename(filename) === '.env.example',
  });
  assert.equal(fs.existsSync(path.join(cleanRoot, '.local')), false);
  const prepared = await prepareDelivery({ root: cleanRoot, outputRoot: output });
  assert.equal(fs.existsSync(path.join(prepared.stage, '部署资料', '界面签名公钥.pem')), false);
  for (const program of deliveryPrograms) {
    const directory = path.join(prepared.stage, program.folder), manifest = await verifyDeliveryDirectory(directory);
    assert.ok(manifest.files['desktop-usage.mjs']); assert.ok(manifest.files['cli.mjs']); assert.ok(manifest.files['logto-oidc.mjs']);
    assert.ok(!Object.keys(manifest.files).some(file => /(^|\/)(node_modules|tests|\.data)(\/|$)|(^|\/)\.env$|private.*\.pem$/.test(file)));
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'package-lock.json'), 'utf8')).packages[''].name, program.name);
  }
  const api = path.join(prepared.stage, '后端API'); fs.unlinkSync(path.join(api, 'desktop-usage.mjs'));
  await assert.rejects(verifyDeliveryDirectory(api));
  const publicKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  fs.mkdirSync(path.join(cleanRoot, '.local'));
  fs.writeFileSync(path.join(cleanRoot, '.local/cloud-public-key.pem'), publicKey);
  const configured = await prepareDelivery({ root: cleanRoot, outputRoot: output });
  assert.equal(fs.readFileSync(path.join(configured.stage, '部署资料', '界面签名公钥.pem'), 'utf8'), publicKey);
});
test('missing transitive modules fail before replacing an existing delivery', async t => {
  const directory = temporary(t); fs.writeFileSync(path.join(directory, 'entry.mjs'), "import './required.mjs';\n");
  await assert.rejects(productionModules(directory, ['entry.mjs']));
});

test('Linux upgrade copies the complete production graph for every service without maintenance probes', async t => {
  const source = path.join(root, 'cloud'), directory = temporary(t);
  const copied = copyComponentModules(source, directory);
  for (const program of deliveryPrograms) {
    const required = await productionModules(source, [program.entry, 'cli.mjs']);
    for (const filename of required) assert.ok(copied.includes(filename), `${program.name} requires ${filename}`);
  }
  for (const filename of ['desktop-usage.mjs', 'open-source.mjs', 'graceful-server.mjs', 'service-info.mjs', 'logto-oidc.mjs', 'workspaces.mjs']) assert.ok(copied.includes(filename));
  assert.ok(!copied.some(filename => filename.startsWith('verify-') || filename.endsWith('.test.mjs')));
});
test('a promotion failure restores every old artifact and retains rejected candidates and recovery journal', t => {
  const directory = temporary(t), entries = ['client', 'api', 'setup.exe'].map(name => ({ stage: path.join(directory, name + '.new'), target: path.join(directory, name) }));
  for (const entry of entries) { fs.writeFileSync(entry.stage, 'new'); fs.writeFileSync(entry.target, 'old'); }
  const journalPath = path.join(directory, 'records/last.json'); let calls = 0;
  assert.throws(() => promoteArtifacts(entries, { root: directory, backupRoot: path.join(directory, 'backups'), journalPath, rename(from, to) { if (++calls === 4) throw new Error('Copy/swap fixture failure'); fs.renameSync(from, to); } }));
  for (const entry of entries) assert.equal(fs.readFileSync(entry.target, 'utf8'), 'old');
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')); assert.equal(journal.phase, 'rolled-back'); assert.ok(journal.entries[0].rejected);
});
test('a failed second publishing step can roll back a fully promoted local delivery', t => {
  const directory = temporary(t), old = path.join(directory, 'client'), stage = path.join(directory, 'client.stage'); fs.mkdirSync(old); fs.mkdirSync(stage);
  fs.writeFileSync(path.join(old, 'app'), 'old'); fs.writeFileSync(path.join(stage, 'app'), 'new');
  const tx = promoteArtifacts([{ stage, target: old }], { root: directory, backupRoot: path.join(directory, 'backups'), journalPath: path.join(directory, 'journal.json') });
  tx.record('ui-published'); tx.rollback('installer publication failed'); assert.equal(fs.readFileSync(path.join(old, 'app'), 'utf8'), 'old');
});

test('overlapping sources, targets and recovery records fail before moving any artifact', t => {
  for (const variant of ['source-target', 'target-parent', 'duplicate-source', 'records']) {
    const directory = temporary(t), stage = path.join(directory, 'stage'); fs.mkdirSync(stage); fs.writeFileSync(path.join(stage, 'new'), 'candidate');
    const entries = [{ stage, target: path.join(directory, 'target') }];
    if (variant === 'source-target') entries[0].target = path.join(stage, 'nested');
    if (variant === 'target-parent') entries.push({ stage: path.join(stage, 'new'), target: path.join(directory, 'target/child') });
    if (variant === 'duplicate-source') entries.push({ stage, target: path.join(directory, 'other') });
    if (variant === 'records') entries[0].target = path.join(directory, 'backups/delivery');
    assert.throws(() => promoteArtifacts(entries, { root: directory, backupRoot: path.join(directory, 'backups'), journalPath: path.join(directory, 'journal.json') }), /overlap/);
    assert.equal(fs.readFileSync(path.join(stage, 'new'), 'utf8'), 'candidate'); assert.ok(!fs.existsSync(path.join(directory, 'journal.json')));
  }
});

test('unfinished delivery cannot be overwritten; explicit recovery retains publication evidence', t => {
  const directory = temporary(t), stage = path.join(directory, 'stage'), target = path.join(directory, 'target'), journalPath = path.join(directory, 'journal.json');
  fs.writeFileSync(stage, 'new'); fs.writeFileSync(target, 'old');
  const tx = promoteArtifacts([{ stage, target }], { root: directory, backupRoot: path.join(directory, 'backups'), journalPath }); tx.record('ui-published');
  fs.writeFileSync(stage, 'second');
  assert.throws(() => promoteArtifacts([{ stage, target }], { root: directory, backupRoot: path.join(directory, 'backups'), journalPath }), /unfinished/);
  assert.equal(recoverArtifactPromotion({ root: directory, journalPath }).phase, 'rolled-back'); assert.equal(fs.readFileSync(target, 'utf8'), 'old');
  const first = JSON.parse(fs.readFileSync(journalPath)); assert.ok(first.events.some(event => event.phase === 'ui-published')); assert.equal(fs.readFileSync(first.entries[0].rejected, 'utf8'), 'new');
  promoteArtifacts([{ stage, target }], { root: directory, backupRoot: path.join(directory, 'backups'), journalPath }).complete();
  assert.equal(JSON.parse(fs.readFileSync(first.recordPath)).phase, 'rolled-back'); assert.equal(fs.readFileSync(target, 'utf8'), 'second');
});

test('recovery reconciles a process exit between rename and journal acknowledgement in either direction', t => {
  for (const stop of [1, 2, 3, 4]) {
    const directory = temporary(t), stage = path.join(directory, 'stage'), target = path.join(directory, 'target'), journalPath = path.join(directory, 'journal.json');
    fs.writeFileSync(stage, 'new'); fs.writeFileSync(target, 'old');
    const module = new URL('../scripts/artifact-promotion.mjs', import.meta.url).href;
    const program = `import fs from 'node:fs'; import {promoteArtifacts} from ${JSON.stringify(module)}; let calls=0; const tx=promoteArtifacts([{stage:${JSON.stringify(stage)},target:${JSON.stringify(target)}}],{root:${JSON.stringify(directory)},backupRoot:${JSON.stringify(path.join(directory, 'backups'))},journalPath:${JSON.stringify(journalPath)},rename(from,to){fs.renameSync(from,to);if(++calls===${stop})process.exit(23);}});tx.rollback('publication failed');`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8', windowsHide: true }); assert.equal(result.status, 23, result.stderr);
    const interrupted = JSON.parse(fs.readFileSync(journalPath)); assert.ok(interrupted.pendingMove);
    try { assert.equal(recoverArtifactPromotion({ root: directory, journalPath }).phase, 'rolled-back'); }
    catch (error) { throw new Error(`Interrupted move ${stop}: ${fs.readFileSync(journalPath, 'utf8')}`, { cause: error }); }
    assert.equal(fs.readFileSync(target, 'utf8'), 'old');
    const recovered = JSON.parse(fs.readFileSync(journalPath)); assert.equal(recovered.phase, 'rolled-back');
    if (stop > 1) assert.equal(fs.readFileSync(recovered.entries[0].rejected, 'utf8'), 'new');
  }
});
