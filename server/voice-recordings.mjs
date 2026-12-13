import fs from 'node:fs';
import path from 'node:path';

const validId = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
const validDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
const dayOf = value => new Date(value).toISOString().slice(0, 10);
const chronological = (a, b) => a.start - b.start || a.id.localeCompare(b.id);

// Append only journals avoid rewriting hours of metadata for every utterance.
// Paging limits memory and API payloads; it never deletes retained recordings.
export function createRecordingStore(root) {
  const directory = path.join(root, 'segments');
  const cache = new Map();
  function remember(day, records) {
    const stat = fs.statSync(path.join(directory, day + '.jsonl'));
    cache.delete(day); cache.set(day, { size: stat.size, mtime: stat.mtimeMs, records });
    if (cache.size > 8) cache.delete(cache.keys().next().value);
  }
  fs.mkdirSync(directory, { recursive: true });
  const days = () => fs.readdirSync(directory).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).map(name => name.slice(0, 10)).sort();
  function read(day) {
    if (!validDay(day)) throw new Error('录音日期无效');
    const records = new Map();
    try {
      const stat = fs.statSync(path.join(directory, day + '.jsonl')), saved = cache.get(day);
      if (saved && saved.size === stat.size && saved.mtime === stat.mtimeMs) return [...saved.records.values()].sort(chronological);
      for (const line of fs.readFileSync(path.join(directory, day + '.jsonl'), 'utf8').split('\n')) {
        try {
          const clip = JSON.parse(line);
          if (validId(clip.id) && Number.isFinite(clip.start) && clip.end > clip.start && fs.existsSync(path.join(root, clip.id + '.wav'))) records.set(clip.id, clip);
        } catch { /* A truncated final journal line does not hide other clips. */ }
      }
      remember(day, records);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return [...records.values()].sort(chronological);
  }
  function write(clip) {
    const day = dayOf(clip.start);
    fs.appendFileSync(path.join(directory, day + '.jsonl'), JSON.stringify(clip) + '\n');
    const saved = cache.get(day);
    if (saved) { saved.records.set(clip.id, clip); remember(day, saved.records); }
  }
  function recent(limit = 3000, day, before = Infinity, beforeId) {
    const result = [];
    for (const value of day ? [day] : days().reverse()) {
      result.unshift(...read(value).filter(clip => clip.start < before || clip.start === before && beforeId && clip.id.localeCompare(beforeId) < 0));
      if (result.length >= limit) break;
    }
    return result.slice(-limit);
  }
  function prune(cutoff) {
    if (!Number.isFinite(cutoff)) return;
    const boundary = dayOf(cutoff);
    for (const day of days().filter(day => day <= boundary)) {
      const clips = read(day), keep = clips.filter(clip => clip.end >= cutoff);
      if (keep.length === clips.length && day === boundary) continue;
      for (const clip of clips) if (clip.end < cutoff) fs.rmSync(path.join(root, clip.id + '.wav'), { force: true });
      const filename = path.join(directory, day + '.jsonl');
      if (!keep.length) { fs.rmSync(filename, { force: true }); cache.delete(day); }
      else { fs.writeFileSync(filename + '.tmp', keep.map(clip => JSON.stringify(clip)).join('\n') + '\n'); fs.renameSync(filename + '.tmp', filename); remember(day, new Map(keep.map(clip => [clip.id, clip]))); }
    }
  }
  function between(start, end) {
    const first = dayOf(start - 16000), last = dayOf(end);
    return days().filter(day => day >= first && day <= last).flatMap(read).filter(clip => clip.start < end && clip.end > start);
  }
  return { write, recent, prune, between, days, find(id, start) { return Number.isFinite(start) ? read(dayOf(start)).find(clip => clip.id === id) : undefined; } };
}
