import { isSteamId } from '../shared/library.mjs';

// Keep the last playing identity: the controller can disappear before the game event arrives.
// Only an otherwise continuous, stable observer roster can substitute for an explicit event.
export function createDisconnectTracker(announce) {
  const entries = new Map();
  let source, last, round;
  function reset() {
    entries.clear();
    source = last = round = undefined;
  }

  function confirm(id, now = Date.now()) {
    const entry = entries.get(id);
    if (!entry || now - last >= 6000 || entry.reported) return;
    entry.reported = true;
    announce(entry.player);
  }

  function observe(frame, allplayers, coaches) {
    const now = frame.receivedAt;
    if (!frame.map || frame.map === 'unknown' || frame.mapPhase !== 'live' || !allplayers) return reset();
    const key = frame.map + ':' + frame.providerId;
    if (key !== source || now - last >= 6000 || frame.roundIndex < round) reset();
    source = key;
    last = now;
    round = frame.roundIndex;
    const current = new Map();
    for (const player of frame.players) {
      if (player.teamKnown && isSteamId(player.id) && !coaches.has(player.id)) current.set(player.id, player);
    }
    if (!current.size) return reset();

    let missing = 0, replaced = false;
    for (const id of current.keys()) if (!entries.has(id)) replaced = true;
    for (const [id, entry] of entries) {
      if (current.has(id)) continue;
      if (coaches.has(id) || Object.hasOwn(allplayers, id) ||
          (entry.absentAt !== undefined && now - entry.absentAt > 12000)) {
        entries.delete(id);
        continue;
      }
      if (!entry.reported) missing++;
    }
    for (const [id, entry] of entries) {
      if (current.has(id)) continue;
      if (entry.absentAt === undefined) entry.absentAt = now;
      // A replacement, wholesale roster change or cut to one spectator is ambiguous.
      if (replaced || missing > 2 || current.size < missing || !entry.stable) entry.ambiguous = true;
      if (!entry.ambiguous && now - entry.absentAt >= 1500) confirm(id, now);
    }
    for (const [id, { name, team }] of current) {
      const previous = entries.get(id);
      if (previous && previous.absentAt === undefined) {
        previous.stable = true;
        previous.player.name = name;
        previous.player.team = team;
      } else {
        entries.set(id, { player: { id, name, team } });
      }
    }
  }

  return { observe, confirm, reset };
}
