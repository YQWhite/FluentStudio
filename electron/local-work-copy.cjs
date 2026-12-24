const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

// A single durable owner for the shared working directory. Unknown legacy files are
// recoverable material, never evidence that the next signed-in account owns them.
const instances = new Map();
function createLocalWorkCopy({ dataDir, readSettings, applySettings, defaultSettings, now = Date.now, onScopeChange }) {
  const key = path.resolve(dataDir);
  if (instances.has(key)) {
    const existing = instances.get(key);
    existing.configure({readSettings,applySettings,defaultSettings});
    if (onScopeChange) existing.subscribe(onScopeChange);
    return existing;
  }
  const marker = path.join(dataDir, 'local-work-copy.json');
  const listeners = new Set(onScopeChange ? [onScopeChange] : []);
  let record = { schemaVersion: 1, userId: null, workspaceId: null, generation: 0, known: false, quarantines: [] };
  try { const saved = JSON.parse(fs.readFileSync(marker, 'utf8')); if (saved.schemaVersion === 1) record = { ...record, ...saved }; } catch {}
  let queue = Promise.resolve(), switching = false, contentGeneration = 0;
  const valid = id => { if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error('本地配置归属无效'); return id; };
  const same = scope => record.known && record.userId === scope.userId && record.workspaceId === (scope.workspaceId || null);
  const scope = () => ({ ...structuredClone(record), switching, contentGeneration });
  const emit = async () => { for (const listener of listeners) await listener(scope()); };
  function persist() {
    const temporary = marker + '.tmp-' + crypto.randomBytes(5).toString('hex');
    try { fs.writeFileSync(temporary, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, marker); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }
  async function copy(source, destination) {
    let entries; try { if((await fsp.lstat(source)).isSymbolicLink())throw new Error('本地配置不能复制目录链接');entries = await fsp.readdir(source, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    await fsp.mkdir(destination, { recursive: true });
    for (const entry of entries) {
      const from = path.join(source, entry.name), to = path.join(destination, entry.name);
      const info = await fsp.lstat(from);
      if (info.isSymbolicLink()) throw new Error('本地配置不能复制目录链接');
      if (info.isDirectory()) await copy(from, to); else if (info.isFile()) await fsp.copyFile(from, to);
    }
  }
  const ownerRoot = owner => path.join(dataDir, 'local-work-copies', valid(owner.userId), owner.workspaceId ? 'workspace-' + valid(owner.workspaceId) : 'personal');
  async function snapshot() {
    const target = record.known && record.userId ? ownerRoot(record) : path.join(dataDir, 'local-work-copy-quarantine', crypto.randomUUID());
    const version = path.join(target, 'versions', crypto.randomUUID());
    await fsp.mkdir(version, { recursive: true });
    await fsp.writeFile(path.join(version, 'settings.json'), JSON.stringify(await readSettings(), null, 2) + '\n', { mode: 0o600 });
    try{const disk=path.join(dataDir,'settings.json');if((await fsp.lstat(disk)).isSymbolicLink())throw new Error('本地配置不能复制文件链接');await fsp.copyFile(disk,path.join(version,'settings.disk.json'));}catch(error){if(error.code!=='ENOENT')throw error;}
    await copy(path.join(dataDir, 'uploads'), path.join(version, 'uploads'));
    await fsp.writeFile(path.join(version, 'owner.json'), JSON.stringify(scope()), { mode: 0o600 });
    if (record.known && record.userId) {
      await fsp.writeFile(path.join(target, 'latest.json'), JSON.stringify({ version: path.basename(version) }), { mode: 0o600 });
    } else record.quarantines = [...record.quarantines, { id: path.basename(target), path: version, savedAt: now() }];
    return version;
  }
  async function replace(source) {
    const settings = source ? JSON.parse(await fsp.readFile(path.join(source, 'settings.json'), 'utf8')) : await defaultSettings();
    const temporary = path.join(dataDir, '.local-work-copy-' + crypto.randomUUID());
    const old = temporary + '-old';
    await fsp.mkdir(temporary, { recursive: true });
    if (source) await copy(path.join(source, 'uploads'), temporary);
    const uploads = path.join(dataDir, 'uploads'), before = await readSettings();
    let moved = false, installed = false;
    try {
      if (fs.existsSync(uploads)) { await fsp.rename(uploads, old); moved = true; }
      await fsp.rename(temporary, uploads); installed = true;
      await applySettings(settings);
    } catch (error) {
      if (installed) await fsp.rename(uploads, temporary).catch(() => {});
      if (moved) await fsp.rename(old, uploads).catch(() => {});
      await Promise.resolve().then(()=>applySettings(before)).catch(() => {});
      throw error;
    } finally {
      await fsp.rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
    if (moved) await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
  }
  function exclusive(task) { const flight = queue.then(task, task); queue = flight.catch(() => {}); return flight; }
  async function change(task) {
    switching = true; record.generation++;
    try { persist(); await emit(); return await task(); } finally { switching = false; await emit(); }
  }
  async function ensurePersonal(userId, assertCurrent = () => {}) {
    valid(userId);
    return exclusive(async () => {
      assertCurrent(); if (same({ userId, workspaceId: null })) return {...scope(),replaced:false};
      return change(async () => {
        await snapshot(); assertCurrent();
        let source = null;
        try { const latest = JSON.parse(await fsp.readFile(path.join(ownerRoot({ userId }), 'latest.json'), 'utf8')); if (/^[a-f0-9-]{36}$/.test(latest.version)) source = path.join(ownerRoot({ userId }), 'versions', latest.version); } catch {}
        // Persist uncertainty before replacement: a crash must never adopt mixed files.
        record = { ...record, known: false, userId: null, workspaceId: null }; persist();
        await replace(source); assertCurrent();
        record = { ...record, known: true, userId, workspaceId: null }; persist(); return {...scope(),replaced:true,restoredFromCopy:!!source};
      });
    });
  }
  function setScope(userId, workspaceId = null) {
    if (userId) valid(userId); if (workspaceId) valid(workspaceId);
    if (same({ userId, workspaceId })) return;
    record = { ...record, known: true, userId, workspaceId, generation: record.generation + 1 }; persist();
    void emit();
  }
  async function importQuarantine(userId, id, assertCurrent = () => {}) {
    return exclusive(async () => {
      assertCurrent();
      if (!same({ userId, workspaceId: null })) throw new Error('只能将隔离备份导入当前账号的个人配置');
      const backup = record.quarantines.find(item => item.id === id);
      if (!backup) throw new Error('隔离备份不存在');
      if(!/^[a-f0-9-]{36}$/.test(id)||path.dirname(path.resolve(backup.path))!==path.resolve(dataDir,'local-work-copy-quarantine',id,'versions')||!/^[a-f0-9-]{36}$/.test(path.basename(backup.path)))throw new Error('隔离备份路径无效');
      return change(async () => { await snapshot(); await replace(backup.path); assertCurrent(); return scope(); });
    });
  }
  const api = { getScope: scope, ensurePersonal, setScope, importQuarantine, snapshotCurrent:snapshot, withReplacement:change, markChanged(){contentGeneration++;}, configure(next){readSettings=next.readSettings;applySettings=next.applySettings;defaultSettings=next.defaultSettings;}, subscribe(listener) { listeners.add(listener); }, same };
  instances.set(key, api); return api;
}
module.exports = { createLocalWorkCopy };
