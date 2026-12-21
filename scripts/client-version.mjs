import fs from 'node:fs';
import path from 'node:path';
export function clientVersion(root, channel = 'lts') {
  const filename = channel === 'replay' ? 'replay-version.json' : 'package.json';
  const { version } = JSON.parse(fs.readFileSync(path.join(root, filename), 'utf8'));
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error('Invalid client release version');
  return version;
}
export const clientUiVersion = (version, channel) => channel === 'replay' ? version + '-replay' : version;
