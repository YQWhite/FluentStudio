// Keep a small reorder window. A frame can only read the snapshot it explicitly names.
export function receiveFinishedMap(cache, snapshot) {
  if (!snapshot || !(snapshot.version === null || typeof snapshot.version === 'string' && snapshot.version.length > 0) || (snapshot.version !== null && !snapshot.report)) return cache;
  if (snapshot.version !== null && cache.get(snapshot.version) === snapshot.report) return cache;
  if (snapshot.version === null) return new Map();
  const next = new Map(cache); next.delete(snapshot.version); next.set(snapshot.version, snapshot.report);
  while (next.size > 3) next.delete(next.keys().next().value);
  return next;
}
export function resolveFinishedMap(match, cache) {
  if (Object.hasOwn(match, 'finishedMapVersion')) return match.finishedMapVersion ? cache.get(match.finishedMapVersion) : undefined;
  return match.finishedMap; // Legacy complete state/API snapshots remain readable.
}
