const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const MAX_BYTES = 256 * 1024 * 1024;
function createLayoutFileQueue({ isAllowed = () => false, importBytes, onChange = () => {}, limit = 24 }) {
  const entries = new Map();
  const publicItem = ({ id, name, size, status, error }) => ({ id, name, size, status, ...(error ? { error } : {}) });
  const list = () => [...entries.values()].map(publicItem);
  function changed() { onChange(list()); }
  function enqueue(argv, cwd = process.cwd()) {
    const added = [];
    for (const raw of argv) {
      if (typeof raw !== 'string' || raw.startsWith('-') || raw.includes('\0') || path.extname(raw).toLowerCase() !== '.fluentlayout') continue;
      const filename = path.resolve(cwd, raw);
      if (entries.size >= limit || [...entries.values()].some(item => item.filename.toLowerCase() === filename.toLowerCase())) continue;
      try {
        const info = fs.lstatSync(filename);
        if (!info.isFile() || info.isSymbolicLink() || info.size < 22 || info.size > MAX_BYTES) continue;
        const id = crypto.randomUUID(), item = { id, filename, name: path.basename(filename), size: info.size, status: 'pending', mtimeMs: info.mtimeMs, ino: info.ino };
        entries.set(id, item); added.push(publicItem(item));
      } catch { /* Ignore nonexistent command-line arguments. */ }
    }
    if (added.length) changed();
    return added;
  }
  // 导入资格可能在异步读取期间变化，提交前再次确认 UI 使用授权。
  async function perform(id) {
    const item = entries.get(id);
    if (!item) throw new Error('待导入文件不存在，请重新打开文件。');
    if (item.status === 'importing') throw new Error('该文件正在导入。');
    if (item.status === 'imported') throw new Error('该文件已经导入。');
    if (!isAllowed()) throw new Error('请登录专业版、开发者版或旗舰版账号并启用 UI，再导入布局。');
    item.status = 'importing'; delete item.error; changed();
    let handle;
    try {
      const info = await fsp.lstat(item.filename);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== item.size || info.mtimeMs !== item.mtimeMs || info.ino !== item.ino) throw new Error('文件已改变，请关闭此记录并重新打开文件。');
      handle = await fsp.open(item.filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== item.size || opened.ino !== item.ino || opened.mtimeMs !== item.mtimeMs) throw new Error('文件在读取前已改变。');
      const bytes = await handle.readFile();
      const after = await handle.stat();
      if (bytes.length !== item.size || after.size !== item.size || after.mtimeMs !== item.mtimeMs) throw new Error('文件在读取期间已改变。');
      if (!isAllowed()) throw new Error('使用授权已关闭，请重新启用 UI 后重试。');
      const collection = await importBytes(bytes);
      item.status = 'imported'; changed();
      return { ok: true, id, collection };
    } catch (error) {
      const message = error.code === 'ENOENT' ? '文件已移走，请重新打开文件。' : ['EACCES', 'EPERM'].includes(error.code) ? '无法读取此文件，请检查文件权限后重试。' : error.message;
      item.status = 'error'; item.error = message; changed(); throw new Error(message);
    }
    finally { await handle?.close(); }
  }
  function ack(id) { const item = entries.get(id); if (item?.status === 'importing') throw new Error('导入尚未完成。'); const removed = entries.delete(id); if (removed) changed(); return { ok: removed }; }
  return { enqueue, list, perform, ack };
}
module.exports = { createLayoutFileQueue, MAX_BYTES };
