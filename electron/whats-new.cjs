const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function versionParts(value) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) return null;
  const parts = value.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}
function newer(current, previous) {
  const a = versionParts(current), b = versionParts(previous);
  if (!a || !b) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// 首次安装不弹升级说明。升级说明在确认关闭前保留待展示状态，重启后仍可继续阅读。
function createVersionNotice({ currentVersion, dataDir, notes, previousVersion, updated = false }) {
  if (!versionParts(currentVersion)) throw new Error('版本说明的版本号无效');
  if (typeof notes !== 'string' || notes.length > 100000) throw new Error('版本说明内容无效');
  fs.mkdirSync(dataDir, { recursive: true });
  const filename = path.join(dataDir, 'version-history.json');
  let history = { schemaVersion: 1, currentVersion: null, dismissedVersions: [], pendingVersion: null };
  try {
    if (fs.statSync(filename).size <= 64 * 1024) {
      const saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (saved?.schemaVersion === 1 && versionParts(saved.currentVersion) && Array.isArray(saved.dismissedVersions)) {
        history = {
          schemaVersion: 1,
          currentVersion: saved.currentVersion,
          dismissedVersions: saved.dismissedVersions.filter(versionParts).slice(-64),
          pendingVersion: versionParts(saved.pendingVersion) ? saved.pendingVersion : null,
        };
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      // Keep a damaged history available for recovery rather than overwriting it.
      try { fs.copyFileSync(filename, filename + '.invalid-' + crypto.randomBytes(4).toString('hex'), fs.constants.COPYFILE_EXCL); } catch {}
    }
  }
  const dismissed = history.dismissedVersions.includes(currentVersion);
  const upgraded = newer(currentVersion, history.currentVersion) || newer(currentVersion, previousVersion);
  let visible = Boolean(notes.trim()) && !dismissed && (updated === true || upgraded || history.pendingVersion === currentVersion);
  if (!history.currentVersion || newer(currentVersion, history.currentVersion)) history.currentVersion = currentVersion;
  if (visible) history.pendingVersion = currentVersion;
  function persist() {
    const temporary = filename + '.tmp-' + crypto.randomBytes(6).toString('hex');
    try {
      fs.writeFileSync(temporary, JSON.stringify(history, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, filename);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
  persist();
  function getState() { return { version: currentVersion, notes, visible }; }
  function dismiss() {
    const previous = structuredClone(history);
    history.dismissedVersions = [...new Set([...history.dismissedVersions, currentVersion])].slice(-64);
    if (history.pendingVersion === currentVersion) history.pendingVersion = null;
    try { persist(); }
    catch (error) { history = previous; throw error; }
    visible = false;
    return getState();
  }
  return { getState, dismiss };
}

module.exports = { createVersionNotice };
