import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const terminal = new Set(['complete', 'rolled-back']);
const key = filename => path.resolve(filename).toLowerCase();
function within(root, filename) {
  const relative = path.relative(path.resolve(root), path.resolve(filename));
  return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
function overlaps(a, b) { return key(a) === key(b) || within(key(a), key(b)) || within(key(b), key(a)); }
function rejectLinkedParents(root, filename) {
  for (let cursor = path.resolve(filename); key(cursor) !== key(root); cursor = path.dirname(cursor)) {
    if (!within(root, cursor)) throw new Error('Delivery path escaped its root');
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) throw new Error('Delivery paths cannot contain directory links');
  }
}
function checkedRecords(root, backupRoot, journalPath) {
  if (!within(root, backupRoot) || !within(root, journalPath) || overlaps(backupRoot, journalPath)) throw new Error('Promotion records must stay in separate locations inside the delivery root');
  rejectLinkedParents(root, backupRoot); rejectLinkedParents(root, journalPath);
}
// NTFS may tunnel the destination's creation time across a rename. Its file ID
// remains stable; keep it as a decimal string instead of losing 64-bit precision.
function identity(filename) { const value = fs.lstatSync(filename, { bigint: true }); return { dev: String(value.dev), ino: String(value.ino) }; }
function sameIdentity(a, b) { return a.dev === b.dev && a.ino === b.ino; }
function readJournal(journalPath, root) {
  const latest = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
  if (latest.recordPath) {
    if (!within(root, latest.recordPath)) throw new Error('Recovery journal escaped its delivery root');
    rejectLinkedParents(root, latest.recordPath);
    const durable = JSON.parse(fs.readFileSync(latest.recordPath, 'utf8'));
    if (durable.id !== latest.id) throw new Error('Delivery recovery journal does not match its pointer');
    return durable;
  }
  return latest;
}
function transaction(journal, { root, journalPath, rename }) {
  const record = (phase, detail) => {
    journal.phase = phase; journal.updatedAt = new Date().toISOString();
    (journal.events ||= []).push({ phase, at: journal.updatedAt, ...(detail && { detail }) });
    if (detail) journal.detail = detail;
    const bytes = JSON.stringify(journal, null, 2) + '\n';
    // The immutable per-run journal is authoritative if updating the last-run pointer fails.
    for (const filename of [journal.recordPath, journalPath].filter((value, index, all) => value && all.indexOf(value) === index)) {
      const temporary = filename + '.tmp-' + journal.id;
      fs.writeFileSync(temporary, bytes); fs.renameSync(temporary, filename);
    }
  };
  const moved = (entry, operation) => {
    if (operation === 'backup') entry.previousMoved = true;
    if (operation === 'promote') entry.promoted = true;
    if (operation === 'reject') { entry.rejected = entry.backup + '.candidate'; entry.promoted = false; }
    if (operation === 'restore') entry.previousMoved = false;
  };
  const reconcile = () => {
    const pending = journal.pendingMove; if (!pending) return;
    const entry = journal.entries[pending.index];
    if (!entry || !['backup', 'promote', 'reject', 'restore'].includes(pending.operation)) throw new Error('Invalid pending delivery move');
    const locations = { backup: [entry.target, entry.backup], promote: [entry.stage, entry.target], reject: [entry.target, entry.backup + '.candidate'], restore: [entry.backup, entry.target] };
    const [from, to] = locations[pending.operation];
    if (pending.from !== from || pending.to !== to) throw new Error('Pending delivery move paths do not match the journal');
    const existsFrom = fs.existsSync(from), existsTo = fs.existsSync(to);
    if (existsFrom === existsTo || !sameIdentity(identity(existsFrom ? from : to), pending.identity)) throw new Error('Interrupted delivery move is ambiguous; preserve files and inspect the journal');
    if (existsTo) moved(entry, pending.operation);
    delete journal.pendingMove; record('recovering');
  };
  const move = (entry, operation, from, to, phase) => {
    if (fs.existsSync(to)) throw new Error('Delivery move would overwrite an unexpected file: ' + to);
    journal.pendingMove = { index: journal.entries.indexOf(entry), operation, from, to, identity: identity(from) };
    record(phase); rename(from, to); moved(entry, operation); delete journal.pendingMove; record(phase);
  };
  const rollback = reason => {
    const failures = [];
    try { reconcile(); } catch (error) { failures.push({ error: error.message }); }
    if (!failures.length) for (const entry of [...journal.entries].reverse()) {
      try {
        if (entry.promoted) move(entry, 'reject', entry.target, entry.backup + '.candidate', 'rolling-back');
        if (entry.previousMoved) move(entry, 'restore', entry.backup, entry.target, 'rolling-back');
      } catch (error) { failures.push({ target: entry.target, error: error.message }); break; }
    }
    record(failures.length ? 'recovery-required' : 'rolled-back', { reason: String(reason), failures });
    if (failures.length) throw new Error('Delivery rollback requires recovery; see ' + journalPath);
  };
  return { journalPath, record, rollback, complete() { record('complete'); }, move };
}

// Every source is complete before any destination changes. All moves stay on the
// caller's checked volume; failed candidates and previous deliveries are retained.
export function promoteArtifacts(entries, { root, backupRoot, journalPath, rename = fs.renameSync } = {}) {
  root = path.resolve(root); backupRoot = path.resolve(backupRoot); journalPath = path.resolve(journalPath);
  checkedRecords(root, backupRoot, journalPath);
  if (fs.existsSync(journalPath) && !terminal.has(readJournal(journalPath, root).phase)) throw new Error('An unfinished delivery must be recovered before building again: ' + journalPath);
  const paths = [];
  const normalized = entries.map(entry => ({ ...entry, stage: path.resolve(entry.stage), target: path.resolve(entry.target) }));
  if (!normalized.length) throw new Error('No delivery artifacts were provided');
  for (const entry of normalized) {
    if (!within(root, entry.stage) || !within(root, entry.target) || !fs.existsSync(entry.stage) || (entry.immutable && fs.existsSync(entry.target))) throw new Error('Invalid or already published delivery artifact');
    for (const filename of [entry.stage, entry.target]) {
      if (paths.some(other => overlaps(other, filename)) || overlaps(filename, backupRoot) || overlaps(filename, journalPath)) throw new Error('Delivery sources, targets and records must not overlap');
      rejectLinkedParents(root, filename); paths.push(filename);
    }
  }
  const id = crypto.randomUUID(), directory = path.join(backupRoot, id);
  fs.mkdirSync(directory, { recursive: true }); fs.mkdirSync(path.dirname(journalPath), { recursive: true });
  const journal = { id, root, startedAt: new Date().toISOString(), phase: 'prepared', recordPath: path.join(directory, 'journal.json'), entries: normalized.map((entry, i) => ({ ...entry, backup: path.join(directory, String(i)), previousMoved: false, promoted: false })) };
  const tx = transaction(journal, { root, journalPath, rename });
  tx.record('prepared');
  try {
    for (const entry of journal.entries) {
      if (fs.existsSync(entry.target)) tx.move(entry, 'backup', entry.target, entry.backup, 'promoting');
      fs.mkdirSync(path.dirname(entry.target), { recursive: true });
      tx.move(entry, 'promote', entry.stage, entry.target, 'promoting');
    }
    tx.record('local-ready');
  } catch (error) { tx.rollback(error.message); throw error; }
  return tx;
}

// Recovery only restores local artifacts. Publication events remain in the journal;
// callers must inspect remote state separately before retrying a failed publication.
export function recoverArtifactPromotion({ root, journalPath, rename = fs.renameSync }) {
  root = path.resolve(root); journalPath = path.resolve(journalPath);
  if (!within(root, journalPath)) throw new Error('Recovery journal escaped its delivery root');
  rejectLinkedParents(root, journalPath);
  const journal = readJournal(journalPath, root);
  if (journal.root && key(journal.root) !== key(root)) throw new Error('Recovery delivery root does not match');
  for (const entry of journal.entries) for (const filename of [entry.stage, entry.target, entry.backup, ...(entry.rejected ? [entry.rejected] : [])]) {
    if (!within(root, filename)) throw new Error('Recovery artifact escaped its delivery root');
    rejectLinkedParents(root, filename);
  }
  if (terminal.has(journal.phase)) return { journalPath, phase: journal.phase };
  const tx = transaction(journal, { root, journalPath, rename }); tx.rollback('Explicit recovery of interrupted delivery');
  return { journalPath, phase: 'rolled-back' };
}
