import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// Machine-local output preference; importing a layout or syncing a workspace cannot turn it on.
export function createHudOutput(directory, changed = () => {}) {
  const filename = path.join(directory, 'hud-output.json');
  let enabled = true;
  try { const saved = JSON.parse(fs.readFileSync(filename, 'utf8')); if (typeof saved.enabled === 'boolean') enabled = saved.enabled; } catch {}
  const snapshot = () => ({ enabled });
  return { snapshot,
    configure(input) {
      if (!input || typeof input.enabled !== 'boolean' || Object.keys(input).some(k => k !== 'enabled'))
        throw new Error('HUD 输出开关无效');
      if (input.enabled === enabled) return snapshot();
      const temporary = filename + '.' + randomUUID() + '.tmp';
      try { fs.writeFileSync(temporary, JSON.stringify({ enabled: input.enabled }), { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, filename); }
      finally { fs.rmSync(temporary, { force: true }); }
      enabled = input.enabled; changed(snapshot()); return snapshot();
    },
  };
}
