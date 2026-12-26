import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { prepareDelivery, deliveryPrograms, verifyDeliveryDirectory } from './delivery-core.mjs';
const root = path.resolve(import.meta.dirname, '..'), output = path.join(root, 'build-open-source/backend'); fs.mkdirSync(output, { recursive: true });
const buildId = 'build-' + new Date().toISOString().replace(/[-:.TZ]/g, '') + '-' + crypto.randomBytes(3).toString('hex');
const prepared = await prepareDelivery({ root, outputRoot: output });
const bundle = path.join(output, buildId); fs.mkdirSync(bundle);
const names = { '后端API': 'api', '管理员后台': 'admin', '宣传网站': 'website' }, components = {};
for (const program of deliveryPrograms) {
  const directory = path.join(prepared.stage, program.folder);
  const metadataFile = path.join(directory, 'component-build.json'), metadata = JSON.parse(fs.readFileSync(metadataFile)); metadata.buildId = buildId;
  fs.writeFileSync(metadataFile, JSON.stringify(metadata, null, 2) + '\n');
  await verifyDeliveryDirectory(directory);
  const target = path.join(bundle, names[program.folder]); fs.cpSync(directory, target, { recursive: true, errorOnExist: true });
  components[names[program.folder]] = { directory: target, entry: program.entry, files: Object.keys(metadata.files).length };
}
const archive = path.join(output, buildId + '.tar.gz');
execFileSync('tar', ['-czf', archive, '-C', bundle, 'api', 'admin', 'website'], { windowsHide: true });
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
const report = { buildId, archive, sha256, size: fs.statSync(archive).size, components, sourceStage: prepared.stage, clientArtifactsIncluded: false, deployed: false };
fs.writeFileSync(path.join(output, 'latest-prepared.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
