import fs from 'node:fs';
import path from 'node:path';

const valid = name => /^[a-f0-9-]{36}\.wav$/.test(name);
const lifetime = 10 * 60000;

export function createTemporaryAudioStore(root, now = Date.now) {
  const directory = path.join(root, 'temporary-audio'), index = path.join(directory, 'index.json');
  fs.mkdirSync(directory, { recursive: true });
  let entries = {};
  try {
    const saved = JSON.parse(fs.readFileSync(index, 'utf8')).files;
    if (saved && typeof saved === 'object' && !Array.isArray(saved))
      entries = Object.fromEntries(Object.entries(saved).filter(([name, value]) => valid(name) && value && typeof value === 'object'));
  } catch {}
  function save() {
    const temporary = index + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, files: entries }));
    fs.renameSync(temporary, index);
  }
  function prune(active, all = false) {
    let changed = false;
    let names;
    try { names = fs.readdirSync(directory); }
    catch (issue) { if (issue.code === 'ENOENT') { entries = {}; return; } throw issue; }
    for (const name of names) {
      if (!valid(name) || name === active) continue;
      const file = path.join(directory, name);
      let stat;
      try { stat = fs.lstatSync(file); }
      catch (issue) { if (issue.code === 'ENOENT') { delete entries[name]; changed = true; continue; } throw issue; }
      if (!stat.isFile()) continue;
      const created = Number(entries[name]?.createdAt) || stat.mtimeMs;
      if (all || now() - created >= lifetime) {
        try { fs.rmSync(file, { force: true }); }
        catch (issue) { if (['EBUSY', 'EPERM', 'EACCES'].includes(issue.code)) continue; throw issue; }
        delete entries[name]; changed = true;
      }
    }
    for (const name of Object.keys(entries)) {
      if (!valid(name) || !fs.existsSync(path.join(directory, name))) { delete entries[name]; changed = true; }
      else if (entries[name].playing !== (name === active)) { entries[name].playing = name === active; changed = true; }
    }
    if (changed) {
      try { save(); }
      catch (issue) { if (issue.code !== 'ENOENT') throw issue; }
    }
  }
  prune();
  return { directory, prune,
    add(name) { if (!valid(name)) throw new Error('音频标识无效'); entries[name] = { createdAt: now(), playing: false }; save(); },
    playing(name) { if (entries[name]) { entries[name].playing = true; save(); } },
    clear() { prune(undefined, true); },
    file(name) { return valid(name) && fs.existsSync(path.join(directory, name)) ? path.join(directory, name) : undefined; } };
}

export function pruneTemporaryAudioAccounts(directory, now = Date.now) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && /^[a-f0-9]{32}$/.test(entry.name)) {
      const root = path.join(directory, entry.name);
      if (fs.existsSync(path.join(root, 'temporary-audio'))) createTemporaryAudioStore(root, now).prune();
    }
  }
}
