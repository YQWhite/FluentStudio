import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isSteamId } from '../shared/library.mjs';

const channel = /^(?:(?:\d{2}\/\d{2}(?:\/\d{2,4})?\s+)?\d{2}:\d{2}:\d{2}(?:\.\d+)?\s+)?(?:\[(?:Console|Client|ClientGame|Chat|Panorama|Game)\]\s*)*(?:\*DEAD\*\s*)?\[(ALL|TEAM|T|CT|全体|所有人|队伍|队内)\]\s*(.+)$/iu;
const strip = text => text.replace(/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/g, '').trim();

// Match the real GSI name, never the operator's display name. Match the
// separator *after* the complete name so a colon in a nickname is harmless.
export function parseChatLine(line, players) {
  if (!line || line.length > 2048) return null;
  const found = channel.exec(strip(line));
  if (!found) return null;
  const side = found[1].toUpperCase(), body = found[2];
  const matches = [];
  for (const player of players) {
    if (!isSteamId(player.id) || player.teamKnown === false || !['CT', 'T'].includes(player.team)) continue;
    if ((side === 'CT' || side === 'T') && side !== player.team) continue;
    const name = strip(player.name || '');
    if (!name || !body.startsWith(name)) continue;
    const tail = body.slice(name.length);
    const parsed = /^\s*(?:\[DEAD\]|\*DEAD\*|\[阵亡\])?\s*(?:[﹫＠@][^:：]{1,128})?\s*[:：]\s*(.+)$/iu.exec(tail);
    if (parsed && parsed[1].length <= 512) matches.push({ id: player.id, text: parsed[1].trim(), length: name.length });
  }
  matches.sort((a, b) => b.length - a.length);
  if (!matches[0]?.text || matches[0].length === matches[1]?.length) return null;
  return { type: 'player_chat', id: 'hlae-log-' + randomUUID(), steamId: matches[0].id, text: matches[0].text,
    teamOnly: !['ALL', '全体', '所有人'].includes(side) };
}

// The log belongs to CS2. Only read appended, complete lines. Never clear it,
// replay old history, or keep unrelated console output in Studio.
export function followChatLog({ getPath, onLine, interval = 400 }) {
  let file, offset, identity, tail = Buffer.alloc(0), discard = false, busy = false, closed = false;
  let status = 'missing';
  async function poll() {
    if (closed || busy) return;
    busy = true;
    let handle;
    try {
      const next = getPath();
      if (next !== file) {
        file = next; offset = undefined; identity = undefined; tail = Buffer.alloc(0); discard = false; status = 'missing';
      }
      if (!file) return;
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) { status = 'unavailable'; return; }
      const key = stat.dev + '/' + stat.ino;
      if (offset === undefined) { offset = stat.size; status = 'waiting'; }
      else if ((identity && key !== identity) || stat.size < offset) {
        offset = 0; tail = Buffer.alloc(0); discard = false;
      }
      identity = key;
      if (stat.size === offset) return;
      if (stat.size - offset > 65536) { offset = stat.size - 65536; tail = Buffer.alloc(0); discard = true; }
      handle = await fs.open(file, 'r');
      const current = await handle.stat();
      if (current.ino !== stat.ino || current.dev !== stat.dev) return;
      const buffer = Buffer.alloc(stat.size - offset);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (!bytesRead || closed || getPath() !== file) return;
      offset += bytesRead; status = 'reading';
      const data = Buffer.concat([tail, buffer.subarray(0, bytesRead)]);
      let start = 0;
      for (let end; (end = data.indexOf(10, start)) !== -1; start = end + 1) {
        if (!discard && end - start <= 4096) {
          const line = data.toString('utf8', start, end);
          if (channel.test(strip(line))) onLine(line);
        }
        discard = false;
      }
      if (data.length - start > 4096) discard = true;
      tail = discard ? Buffer.alloc(0) : Buffer.from(data.subarray(start));
    } catch (error) {
      if (error.code === 'ENOENT') { status = 'missing'; offset = 0; identity = undefined; tail = Buffer.alloc(0); discard = false; }
      else status = 'unavailable';
    } finally { if (handle) await handle.close().catch(() => {}); busy = false; }
  }
  const timer = setInterval(poll, interval);
  timer.unref();
  const ready = poll();
  return { ready, poll, status: () => status, close() { closed = true; clearInterval(timer); } };
}
