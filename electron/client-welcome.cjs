const fs = require('node:fs');
const path = require('node:path');

const campaign = 'client-theme-2026';
function createClientWelcome({ directory }) {
  const filename = path.join(directory, 'client-welcome.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(filename, 'utf8')); } catch {}
  function snapshot() {
    const valid = saved?.campaign === campaign;
    return {
      campaign,
      stage: valid && ['gift', 'complete'].includes(saved.stage) ? saved.stage : 'appearance',
      mode: valid && saved.mode === 'light' ? 'light' : 'dark',
      choice: valid && ['opened', 'skipped'].includes(saved.choice) ? saved.choice : null,
    };
  }
  function decide({ action, mode } = {}) {
    if (!['choose-mode', 'open-gift', 'skip-gift'].includes(action) || !['dark', 'light'].includes(mode)) throw new Error('Invalid welcome choice');
    const current = snapshot();
    // A completed campaign is immutable, including after a client update.
    if (current.stage === 'complete') return current;
    if (action !== 'choose-mode' && current.stage !== 'gift') throw new Error('Choose an appearance first');
    const next = { campaign, mode, stage: action === 'choose-mode' ? 'gift' : 'complete',
      choice: action === 'open-gift' ? 'opened' : action === 'skip-gift' ? 'skipped' : null };
    fs.mkdirSync(directory, { recursive: true });
    const temporary = filename + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2));
    fs.renameSync(temporary, filename);
    saved = next;
    return snapshot();
  }
  return { snapshot, decide };
}
module.exports = { createClientWelcome };
