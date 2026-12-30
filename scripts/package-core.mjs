import fs from 'node:fs';
import path from 'node:path';
import { transformUiSource } from './i18n-source.mjs';
import { clientVersion } from './client-version.mjs';
import { packageLicenses } from './package-licenses.mjs';

export function stageApplication({ root, stage, replay = false, publicKey = '' }) {
  const relative = path.relative(path.resolve(root, 'build-open-source'), path.resolve(stage));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Package stage must be inside build-open-source');
  fs.mkdirSync(stage, { recursive: true });
  function copy(directory, output) {
    fs.mkdirSync(output, { recursive: true });
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Package source cannot contain links');
      const source = path.join(directory, entry.name), target = path.join(output, entry.name);
      if (entry.isDirectory()) copy(source, target);
      else {
        const relative = path.relative(root, source).replaceAll('\\', '/');
        if (relative === 'electron/dev.cjs' || relative === 'server/desktop-meter.cjs') continue;
        const transform = /^(electron|server|shared)\//.test(relative) && /\.[cm]?js$/.test(relative);
        const contents = transform ? fs.readFileSync(source, 'utf8') : null;
        const translated = contents === null ? null : transformUiSource(contents, source, { native: true });
        if (translated) fs.writeFileSync(target, translated); else fs.copyFileSync(source, target);
      }
    }
  }
  for (const directory of ['dist', 'electron', 'server', 'shared', 'public']) copy(path.join(root, directory), path.join(stage, directory));
  for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) fs.copyFileSync(path.join(root, file), path.join(stage, file));
  const licenses = packageLicenses(root);
  fs.writeFileSync(path.join(stage, 'THIRD_PARTY_LICENSES.txt'), licenses.text);
  fs.mkdirSync(path.join(stage, 'scripts'), { recursive: true }); fs.copyFileSync(path.join(root, 'scripts/update-helper.ps1'), path.join(stage, 'scripts/update-helper.ps1'));
  fs.mkdirSync(path.join(stage, 'client'), { recursive: true });
  fs.writeFileSync(path.join(stage, 'client/config.json'), JSON.stringify({ apiUrl: 'https://fluentapi.shamirocloud.cn', role: replay ? 'replay' : 'main', ...(publicKey ? { publicKey } : {}) }, null, 2));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  const dependencies = Object.fromEntries(['express', 'socket.io', 'unzipper', 'css-tree', 'ws'].map(name => [name, pkg.dependencies[name]]));
  const application = { name: replay ? 'fluent-studio-replay' : 'fluent-studio', productName: replay ? 'Fluent Studio Replay' : 'Fluent Studio', version: clientVersion(root, replay ? 'replay' : 'lts'), main: 'electron/main.cjs', author: 'Fluent Studio contributors', description: 'Open source CS2 broadcast workspace', license: 'MIT', type: 'module', dependencies };
  const notesPath = path.join(root, 'docs', `UPDATE-${replay ? 'REPLAY-' : ''}${application.version}.txt`);
  const notes = fs.readFileSync(notesPath, 'utf8').trim();
  if (!notes || notes.length > 30000) throw new Error('Missing or invalid client release notes: ' + notesPath);
  fs.writeFileSync(path.join(stage, 'client/release-notes.txt'), notes, 'utf8');
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify(application, null, 2));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  lock.name = application.name; lock.version = application.version;
  lock.packages[''] = { name: application.name, version: application.version, license: 'MIT', dependencies };
  fs.writeFileSync(path.join(stage, 'package-lock.json'), JSON.stringify(lock, null, 2));
  return { stage, dependencies: Object.keys(dependencies), thirdPartyNotices: licenses.components.length, encryptedUI: false, obfuscated: false, bytecode: false };
}
