import fs from 'node:fs';
import path from 'node:path';
export function packageLicenses(root) {
  const visited = new Set(), components = [], notices = [];
  function resolve(name, from) {
    for (let directory = from; ; directory = path.dirname(directory)) {
      const candidate = path.join(directory, 'node_modules', name, 'package.json');
      if (fs.existsSync(candidate)) return path.dirname(candidate);
      if (directory === root || path.dirname(directory) === directory) return null;
    }
  }
  function visit(name, from) {
    const directory = resolve(name, from); if (!directory || visited.has(directory)) return;
    visited.add(directory); const pkg = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const licenses = fs.readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile() && /^(?:licen[cs]e|copying|notice)(?:[._-]|$)/i.test(entry.name)).map(entry => entry.name);
    components.push({ name: pkg.name, version: pkg.version, license: pkg.license || '', files: licenses });
    for (const filename of licenses) notices.push(pkg.name + '@' + pkg.version + ' — ' + filename + '\n\n' + fs.readFileSync(path.join(directory, filename), 'utf8'));
    for (const dependency of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) visit(dependency, directory);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const dependency of Object.keys(pkg.dependencies || {})) visit(dependency, root);
  return { components, text: 'Third-party package license notices\n\n' + notices.join('\n\n' + '='.repeat(72) + '\n\n') + '\n' };
}
