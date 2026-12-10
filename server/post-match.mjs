import { demoMatchResults, isFinishedMap } from '../shared/match-results.mjs';
import { demoFrame } from './demo.mjs';

export const AUTO_RESULTS_DELAY_MS = 5000;

export function demoResultsFrame(tick, settings) {
  const match = {
    ...demoFrame(Math.min(tick, 240), 'normal', settings.teams),
    round: 22, roundIndex: 22, mapPhase: 'gameover', phase: 'gameover',
    score: { CT: 13, T: 9 }, roundState: 'over', winner: 'CT',
    teamSides: { A: 'CT', B: 'T' }, countdown: 0, bomb: null, grenades: [],
  };
  return { ...match, results: demoMatchResults({ ...match, players: [] }, settings) };
}

export function createAutoResultsSwitch(getSettings, switchScene, canSwitch) {
  let timer, finish = '';
  function cancel() { clearTimeout(timer); timer = undefined; }
  return {
    reset() { cancel(); finish = ''; },
    settingsChanged() {
      const { autoResults, scene } = getSettings().broadcast;
      if (!autoResults || scene !== 'game') cancel();
    },
    // 同一张图的完赛帧只安排一次切换。延迟期间可能手动换场景，执行前须重新检查当前设置。
    observe(match) {
      const settings = getSettings();
      if (!isFinishedMap(match)) {
        if (!match.map || match.map === 'unknown' || match.phase === 'waiting' || match.mapPhase === 'waiting') return;
        if (finish && (finish !== match.map || match.mapPhase === 'warmup' || (match.score.CT + match.score.T === 0 && match.roundIndex === 0))) {
          cancel(); finish = '';
        }
        return;
      }
      if (finish === match.map) return;
      cancel();
      finish = match.map;
      if (!settings.broadcast.autoResults || settings.broadcast.scene !== 'game' || !canSwitch()) return;
      timer = setTimeout(() => {
        timer = undefined;
        const current = getSettings().broadcast;
        if (current.autoResults && current.scene === 'game' && canSwitch()) switchScene();
      }, AUTO_RESULTS_DELAY_MS);
    },
  };
}
