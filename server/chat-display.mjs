import crypto from 'node:crypto';
import { isSteamId, resolveIdentity } from '../shared/library.mjs';

const RETENTION = 2 * 60 * 60 * 1000;
const fail = message => Object.assign(new Error(message), { status: 400 });
const clean = value => value.replace(/[\u0000-\u001f\u007f]/g, '').trim();

// Raw game names are retained privately; every read resolves the same SteamID identity as the HUD.
export function createChatDisplay({ settings, match, identity = () => 'development', canOutput = () => true, publish = () => {}, sources }) {
  let owner, messages = [], program = null, hideTimer, duration = 8;
  function hide() { clearTimeout(hideTimer); program = null; publish(null); }
  function sync() {
    const next = identity();
    if (next === owner) return;
    owner = next; messages = []; duration = 8; hide();
  }
  function prune() { messages = messages.filter(message => message.at > Date.now() - RETENTION).slice(-500); }
  function visible(message) {
    const current = settings();
    return { id: message.id, steamId: message.steamId, text: message.text, side: message.side,
      name: resolveIdentity(current, { id: message.steamId, name: message.gameName, team: message.side }).name,
      teamOnly: message.teamOnly, at: message.at, round: message.round };
  }
  function currentProgram() {
    sync();
    if (program && (!canOutput() || program.endAt && program.endAt <= Date.now())) hide();
    return program;
  }
  function state() {
    sync(); prune();
    const current = settings();
    return { messages: owner ? messages.map(visible) : [], program: currentProgram(), duration, ...(sources && { sources: sources() }),
      colors: { CT: current.broadcast.ctColor, T: current.broadcast.tColor } };
  }
  function add(input, source = 'hlae') {
    sync(); prune();
    if (!owner || !input || input.type !== 'player_chat' || typeof input.id !== 'string' || !/^hlae-[a-z0-9-]{1,76}$/.test(input.id) ||
        !isSteamId(input.steamId) || typeof input.text !== 'string' || input.text.length > 512) return null;
    const frame = match(), player = frame.players.find(player => player.id === input.steamId);
    if (!player || !['CT', 'T'].includes(player.team) || player.teamKnown === false) return null;
    const duplicate = messages.find(message => message.id === input.id);
    if (duplicate) return visible(duplicate);
    const text = clean(input.text);
    if (!text) return null;
    // Pair at most one copy from the other feed. Repeating a callout twice
    // on the same feed must still produce two selectable messages.
    const counterpart = messages.find(entry => !entry.paired && entry.source !== source && entry.at >= Date.now() - 2500 &&
      entry.steamId === input.steamId && entry.text === text);
    if (counterpart) {
      counterpart.paired = true;
      counterpart.teamOnly ||= input.teamOnly === true;
      return visible(counterpart);
    }
    const message = { id: input.id, steamId: player.id, gameName: player.name, side: player.team, text,
      teamOnly: input.teamOnly === true, at: Date.now(), round: frame.round, source };
    messages.push(message); prune();
    return visible(message);
  }
  function command(input) {
    sync(); prune();
    if (!owner) throw fail('请先登录 Fluent Studio');
    if (!input || typeof input !== 'object') throw fail('文字展示操作无效');
    if (input.action === 'show') {
      if (!canOutput()) throw fail('请先启用 UI 输出');
      if (!Array.isArray(input.ids) || input.ids.length < 1 || input.ids.length > 6 ||
          input.ids.some(id => typeof id !== 'string') || new Set(input.ids).size !== input.ids.length)
        throw fail('请选择 1 至 6 条局内聊天');
      const selected = messages.filter(message => input.ids.includes(message.id));
      if (selected.length !== input.ids.length) throw fail('部分聊天已过期，请重新选择');
      const nextDuration = input.duration ?? duration;
      if (!Number.isInteger(nextDuration) || nextDuration !== 0 && (nextDuration < 3 || nextDuration > 60))
        throw fail('展示时长应为 3 至 60 秒，或选择手动收起');
      duration = nextDuration;
      clearTimeout(hideTimer);
      const shownAt = Date.now();
      program = { id: crypto.randomUUID(), shownAt, endAt: duration ? shownAt + duration * 1000 : null,
        messages: selected.map(visible) };
      publish(program);
      if (duration) hideTimer = setTimeout(hide, duration * 1000);
    } else if (input.action === 'hide') hide();
    else if (input.action === 'clear') { messages = []; hide(); }
    else throw fail('未知的文字展示操作');
    return state();
  }
  const maintenance = setInterval(() => { sync(); prune(); currentProgram(); }, 1000);
  maintenance.unref();
  sync();
  return { state, command, add, program: currentProgram, reset() { sync(); messages = []; hide(); },
    close() { clearInterval(maintenance); hide(); } };
}
