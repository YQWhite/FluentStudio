export const canvasHistoryLimit = 80;

/** @template T @param {{past:T[],future:T[]}} history @param {T} entry */
export function recordCanvasHistory(history, entry, clearFuture = true) {
  history.past.push(entry);
  if (history.past.length > canvasHistoryLimit) history.past.splice(0, history.past.length - canvasHistoryLimit);
  if (clearFuture) history.future = [];
}

// A successful response advances the saved baseline. Newer edits remain the current draft.
export function canvasSaveDisposition(submittedVersion, currentVersion) {
  return { replaceDraft: submittedVersion === currentVersion, clearHistory: submittedVersion === currentVersion };
}

export function sameWorkCopyOwner(before, after) {
  return !!before && !!after && before.userId === after.userId && before.workspaceId === after.workspaceId;
}
