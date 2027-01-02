import { toast } from 'sonner';

type SyncTarget = 'personal' | 'workspace';
type Commit = { pending: number; failed: boolean; revision: number; label: string; cloud: boolean; target: SyncTarget; generation: number };
let active: Commit | undefined, revision = 0, cloudEnabled = false;
let syncTarget: SyncTarget = 'personal', contextKey = '', generation = 0;
const syncQueue: Commit[] = [];
let syncing = false, syncTimer: ReturnType<typeof setTimeout> | undefined;
const focusedValues = new WeakMap<HTMLInputElement | HTMLTextAreaElement, string>();
const notifiedErrors = new WeakSet<object>();
export const saveErrorNotified = (error: unknown) => !!error && typeof error === 'object' && notifiedErrors.has(error);
export function setInputSaveCloudEnabled(enabled: boolean, target: SyncTarget = 'personal', key = '') {
  if (syncTarget !== target || contextKey !== key) generation++;
  cloudEnabled = enabled; syncTarget = target; contextKey = key;
}
export function beginInputEdit(input: HTMLInputElement | HTMLTextAreaElement) { focusedValues.set(input, input.value); }
export function withInputCommit(input: HTMLInputElement | HTMLTextAreaElement, action: () => unknown) {
  const before = focusedValues.get(input); focusedValues.set(input, input.value);
  if (before === input.value) return action();
  const label = input.getAttribute('aria-label') || input.labels?.[0]?.textContent?.trim().replace(/\s+/g, ' ').slice(0, 60) || '';
  const previous = active; active = { pending: 0, failed: false, revision: 0, label, cloud: cloudEnabled, target: syncTarget, generation };
  try { return action(); } finally { active = previous; }
}
async function syncCloud(target: SyncTarget) {
  if (!window.desktop) throw new Error('云同步不可用');
  // The native syncNow promise flushes edits made during an earlier automatic sync.
  // A generic desktop-state event may still describe the previous synced revision.
  const result = await window.desktop.invoke(target === 'workspace' ? 'workspace-sync-now' : 'cloud-sync-now');
  if (result?.phase !== 'synced') throw new Error(result?.error || '云端同步失败');
}
async function flushSyncQueue() {
  if (syncing || !syncQueue.length) return;
  const first = syncQueue[0], batch: Commit[] = [];
  while (syncQueue[0]?.generation === first.generation && syncQueue[0]?.target === first.target) batch.push(syncQueue.shift()!);
  syncing = true;
  try {
    if (generation !== first.generation) throw new Error('Sync context changed');
    if (!cloudEnabled) batch.forEach(commit => toast.success('已保存', { description: commit.label || undefined }));
    else { await syncCloud(first.target); if (generation !== first.generation) throw new Error('Sync context changed'); batch.forEach(commit => toast.success('已保存并同步至云端', { description: commit.label || undefined })); }
  } catch { batch.forEach(commit => toast.warning('已保存，云端同步失败', { description: commit.label || undefined })); }
  finally { syncing = false; if (syncQueue.length) syncTimer = setTimeout(() => void flushSyncQueue(), 80); }
}
function saved(commit: Commit) {
  if (commit.failed) return;
  if (!commit.cloud) { toast.success('已保存', { description: commit.label || undefined }); return; }
  syncQueue.push(commit); clearTimeout(syncTimer); syncTimer = setTimeout(() => void flushSyncQueue(), 80);
}
export function trackInputSave<T>(method: string, action: () => Promise<T>): Promise<T> {
  const commit = active;
  if (!commit || ['GET', 'HEAD'].includes(method.toUpperCase())) return action();
  if (!commit.revision) commit.revision = ++revision;
  commit.pending++;
  return action().then(result => { if (--commit.pending === 0) saved(commit); return result; }, error => {
    commit.pending--; commit.failed = true;
    if (error && typeof error === 'object') notifiedErrors.add(error);
    toast.error('保存失败', { description: [commit.label, error instanceof Error ? error.message : '请重试'].filter(Boolean).join('：') });
    throw error;
  });
}
