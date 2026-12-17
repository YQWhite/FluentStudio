const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { MAX_BYTES } = require('../shared/fluentcampath.cjs');

function createCampathFileQueue({ importBytes, onChange = () => {}, limit = 24 }) {
  if (typeof importBytes !== 'function') throw new TypeError('Camera path import callback is required');
  const entries = new Map();
  const publicItem = ({ id, name, size, status, error }) => ({ id, name, size, status, ...(error ? { error } : {}) });
  const list = () => [...entries.values()].map(publicItem);
  const changed = () => onChange(list());
  function enqueue(argv, cwd = process.cwd()) {
    const added = [];
    for (const raw of argv) {
      if (typeof raw !== 'string' || raw.startsWith('-') || raw.includes('\0') || path.extname(raw).toLowerCase() !== '.fluentcampath') continue;
      const filename = path.resolve(cwd, raw);
      if (entries.size >= limit || [...entries.values()].some(item => item.filename.toLowerCase() === filename.toLowerCase())) continue;
      try {
        const info = fs.lstatSync(filename);
        if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > MAX_BYTES) continue;
        const item = { id: crypto.randomUUID(), filename, name: path.basename(filename), size: info.size, status: 'pending', mtimeMs: info.mtimeMs, ino: info.ino };
        entries.set(item.id, item); added.push(publicItem(item));
      } catch { /* Ignore unrelated command-line arguments. */ }
    }
    if (added.length) changed();
    return added;
  }
  async function perform(id) {
    const item = entries.get(id);
    if (!item) throw new Error('待导入的镜头文件不存在，请重新打开文件。');
    if (item.status === 'importing') throw new Error('该镜头文件正在导入。');
    if (item.status === 'imported') throw new Error('该镜头文件已经导入。');
    item.status = 'importing'; delete item.error; changed();
    let handle;
    try {
      const before = await fsp.lstat(item.filename);
      if (!before.isFile() || before.isSymbolicLink() || before.size !== item.size || before.mtimeMs !== item.mtimeMs || before.ino !== item.ino) throw new Error('镜头文件已改变，请关闭提示后重新打开。');
      handle = await fsp.open(item.filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== item.size || opened.ino !== item.ino || opened.mtimeMs !== item.mtimeMs) throw new Error('镜头文件在读取前已改变。');
      const bytes = await handle.readFile();
      const after = await handle.stat();
      if (bytes.length !== item.size || bytes.length > MAX_BYTES || after.size !== item.size || after.mtimeMs !== item.mtimeMs) throw new Error('镜头文件在读取期间已改变。');
      const checksum = crypto.createHash('sha256').update(bytes).digest('hex');
      const result = await importBytes(bytes, checksum);
      item.status = 'imported'; changed();
      return { ok: true, id, result };
    } catch (error) {
      const message = error.code === 'ENOENT' ? '镜头文件已移走，请重新打开文件。' : ['EACCES', 'EPERM'].includes(error.code) ? '无法读取镜头文件，请检查文件权限。' : error.message;
      item.status = 'error'; item.error = message; changed(); throw new Error(message);
    } finally { await handle?.close(); }
  }
  function ack(id) {
    const item = entries.get(id);
    if (item?.status === 'importing') throw new Error('镜头文件导入尚未完成。');
    const removed = entries.delete(id);
    if (removed) changed();
    return { ok: removed };
  }
  return { enqueue, list, perform, ack };
}

module.exports = { createCampathFileQueue };
