import crypto from 'node:crypto';

const conflict = (message, code) => Object.assign(new Error(message), { status: 409, code });

// Tokens belong to a running server and a specific loaded copy, including empty defaults.
// Layout revisions are opaque and change whenever the actual saved item changes.
export function createWorkCopyContext({ readScope, readLibrary, onInvalidate = () => {} }) {
  let token = crypto.randomUUID(), scopeKey = '', scope, replacements = 0;
  const revisions = new Map();
  function invalidate() { token = crypto.randomUUID(); revisions.clear(); onInvalidate(token); }
  function snapshot() {
    const value = readScope() || {};
    const next = {
      userId: value.userId || null,
      workspaceId: value.workspaceId || null,
      generation: value.generation ?? null,
      switching: value.switching === true || value.phase === 'switching',
    };
    const key = JSON.stringify(next);
    if (key !== scopeKey) { scopeKey = key; scope = next; invalidate(); }
    return { ...scope, token, switching: scope.switching || replacements > 0 };
  }
  function library() {
    const workCopy = snapshot(), current = readLibrary(), present = new Set();
    const items = current.items.map(item => {
      present.add(item.id);
      const { revision: ignored, ...saved } = item;
      const signature = JSON.stringify(saved), previous = revisions.get(item.id);
      if (previous?.signature !== signature) revisions.set(item.id, { signature, revision: crypto.randomUUID() });
      return { ...saved, revision: revisions.get(item.id).revision };
    });
    for (const id of revisions.keys()) if (!present.has(id)) revisions.delete(id);
    return { ...current, items, workCopy };
  }
  function assertCurrent({ expectedWorkCopy, expectedRevision } = {}, id, requireRevision = true) {
    const current = library();
    if (current.workCopy.switching) throw conflict('工作副本正在切换，请稍后重试。草稿已保留。', 'WORK_COPY_SWITCHING');
    if (!expectedWorkCopy || expectedWorkCopy !== current.workCopy.token) throw conflict('工作副本已更换，当前草稿未写入。请下载草稿、回到原工作副本另存，或重新加载。', 'WORK_COPY_CONFLICT');
    const item = id && current.items.find(item => item.id === id);
    if (requireRevision && (!item || !expectedRevision || item.revision !== expectedRevision)) throw conflict('布局已由其他操作更新，当前草稿未写入。请另存草稿或重新加载。', 'LAYOUT_REVISION_CONFLICT');
    return current;
  }
  function beginReplacement() {
    replacements++; invalidate();
    let finished = false;
    return () => { if (!finished) { finished = true; replacements--; invalidate(); } };
  }
  return { snapshot, library, assertCurrent, invalidate, beginReplacement };
}
