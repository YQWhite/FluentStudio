const fs = require('node:fs');
const path = require('node:path');

const campaign = 'client-holiday-2026-reopen';
const previousCampaign = 'client-theme-2026';
function createClientWelcome({ directory }) {
  const filename = path.join(directory, 'client-welcome.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(filename, 'utf8')); } catch {}
  function snapshot() {
    const valid = saved?.campaign === campaign;
    // Reopen just the gift for users who finished 2.11.6's appearance campaign.
    // Keep their saved mode and do not make them choose the workspace theme again.
    const replayGift = saved?.campaign === previousCampaign && ['gift', 'complete'].includes(saved.stage) &&
      ['dark', 'light'].includes(saved.mode);
    return {
      campaign,
      stage: valid && ['gift', 'complete'].includes(saved.stage) ? saved.stage : replayGift ? 'gift' : 'appearance',
      mode: valid || replayGift ? saved.mode : 'dark',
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
