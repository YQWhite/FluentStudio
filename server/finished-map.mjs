import fs from 'node:fs';
import path from 'node:path';
import { normalizeMapName } from '../shared/map-series.mjs';
import { isFinishedMap } from '../shared/match-results.mjs';

// 存档时复制比赛结果和当时的展示设置，让赛果页不受后续对阵配置变化影响。
export function snapshotFinishedMap(match, settings) {
  const { map, mapPhase, phase, score, teamSides, mapSeries, results } = match;
  const { teams, event, stage, veto, matchRules } = settings;
  return structuredClone({ map, mapPhase, phase, score, teamSides, mapSeries, results,
    presentation: { teams, event, stage, veto, matchRules } });
}

export function createFinishedMapStore(dataDir) {
  const filename = path.join(dataDir, 'last-finished-map.json');
  const temporary = `${filename}.tmp`;
  let latest = null;
  let processed;
  let activeMap = '';
  try {
    const { version, report } = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (version !== 1 || !report || !isFinishedMap(report) ||
        !['rounds', 'economy', 'players'].every(key => Array.isArray(report.results[key])) ||
        !report.presentation?.teams?.A || !report.presentation.teams.B || !report.presentation.matchRules ||
        !Array.isArray(report.presentation.veto) ||
        !['event', 'stage'].every(key => typeof report.presentation[key] === 'string')) {
      throw new Error('invalid finished map snapshot');
    }
    latest = report;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Could not restore the last finished map:', error.message);
  }

  return {
    get latest() { return latest; },
    resetTracking() { processed = undefined; activeMap = ''; },
    observe(match, settings) {
      if (!isFinishedMap(match)) {
        if (!match.results && match.map && match.map !== 'unknown' && match.mapPhase === 'live') activeMap = normalizeMapName(match.map);
        return;
      }
      if (processed === match.results) return;
      processed = match.results;
      const map = normalizeMapName(match.map);
      const observedLive = activeMap === map;
      activeMap = '';
      // A spectator can reconnect to the same gameover even after a restart.
      // Keep its earlier complete collection unless we observed a new live map.
      if (!observedLive && latest && normalizeMapName(latest.map) === map &&
          latest.score.CT === match.score.CT && latest.score.T === match.score.T) return;

      latest = snapshotFinishedMap(match, settings);
      try {
        fs.writeFileSync(temporary, JSON.stringify({ version: 1, report: latest }), { mode: 0o600, flush: true });
        fs.renameSync(temporary, filename);
      } catch (error) {
        console.error('Could not save the last finished map:', error.message);
      }
    },
  };
}
