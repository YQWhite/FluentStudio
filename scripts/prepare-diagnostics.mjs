import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export async function prepareDiagnostics(root) {
  const directory = path.join(root, '.local/presentmon-2.6.0'); fs.mkdirSync(directory, { recursive: true });
  for (const [name, source, expected] of [
    ['PresentMon.exe', 'releases/download/v2.6.0/PresentMon-2.6.0-x64.exe', 'b2a706bc6ad475749e3b7e3409263aa1e6906d45bdcf993f6dbc0f660188f1af'],
    ['PresentMon-LICENSE.txt', 'raw/v2.6.0/LICENSE.txt', '4c949341b1893c8c6ad82f7fb4eedf622cd1fd9c22a9af8f19b2dac19d1947b6'],
  ]) {
    const filename = path.join(directory, name), digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
    if (fs.existsSync(filename) && digest(fs.readFileSync(filename)) === expected) continue;
    const response = await fetch('https://github.com/GameTechDev/PresentMon/' + source, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error('PresentMon download failed: ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer()); if (digest(bytes) !== expected) throw new Error('PresentMon checksum mismatch');
    fs.writeFileSync(filename + '.tmp', bytes); fs.renameSync(filename + '.tmp', filename);
  }
  return directory;
}
