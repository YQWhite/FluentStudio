const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Cache digests by file identity; retain a bounded set of bytes for missing peers.
function createReplayAssetCache(directory, { maxBytes = 12 * 1024 * 1024 } = {}) {
  const entries = new Map();
  let epoch = 0, retained = 0, reads = 0, readBytes = 0;
  const signature = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
  function trim() {
    for (const entry of entries.values()) {
      if (retained <= maxBytes) break;
      if (entry.bytes) { retained -= entry.bytes.length; entry.bytes = undefined; }
    }
  }
  async function read(ref, withBytes = false) {
    const file = path.join(directory, path.basename(ref)), generation = epoch;
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.size > 6 * 1024 * 1024) throw new Error('回放图片无效');
    const identity = signature(stat);
    let entry = entries.get(ref);
    if (entry?.identity === identity && entry.pending) return entry.pending;
    if (entry?.identity === identity && (!withBytes || entry.bytes)) return entry;
    if (entry?.bytes) retained -= entry.bytes.length;
    entry = { identity };
    entries.set(ref, entry);
    entry.pending = (async () => {
      const bytes = await fs.promises.readFile(file);
      reads++; readBytes += bytes.length;
      const after = await fs.promises.lstat(file);
      if (signature(after) !== identity)
        throw new Error('回放图片正在更新');
      const digest = crypto.createHash('sha256').update(bytes).digest('hex');
      if (generation === epoch && entries.get(ref) === entry) {
        Object.assign(entry, { digest, bytes, pending: undefined });
        retained += bytes.length; trim();
      }
      return { identity, digest, bytes };
    })();
    try { return await entry.pending; }
    catch (issue) { if (entries.get(ref) === entry) entries.delete(ref); throw issue; }
  }
  async function manifest(refs) {
    const list = [...refs], result = {}, generation = epoch;
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(4, list.length) }, async () => {
      while (index < list.length) {
        const ref = list[index++];
        try { result[ref] = (await read(ref)).digest; } catch { /* Missing images are not advertised. */ }
      }
    }));
    for (const [ref, entry] of entries) if (generation === epoch && !refs.has(ref)) {
      if (entry.bytes) retained -= entry.bytes.length;
      entries.delete(ref);
    }
    return result;
  }
  async function remember(ref, bytes, digest) {
    const generation = epoch, stat = await fs.promises.lstat(path.join(directory, path.basename(ref)));
    if (generation !== epoch || !stat.isFile() || stat.size !== bytes.length) return;
    const old = entries.get(ref);
    if (old?.bytes) retained -= old.bytes.length;
    entries.set(ref, { identity: signature(stat), bytes, digest });
    retained += bytes.length; trim();
  }
  return { read, manifest, remember, clear() { epoch++; entries.clear(); retained = 0; },
    diagnostics: () => ({ reads, readBytes, retainedBytes: retained, entries: entries.size }) };
}
module.exports = { createReplayAssetCache };
