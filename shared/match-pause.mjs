/**
 * GSI and the demo emit "paused" for technical pauses. Keep the legacy
 * "technical" value and generic timeout phases readable by canvas rules.
 * @param {unknown} phase
 * @returns {{ active: boolean, technical: boolean, side: 'CT' | 'T' | null }}
 */
export function classifyMatchPause(phase) {
  const technical = ['paused', 'technical', 'technical_timeout', 'timeout_technical'].includes(phase);
  const side = phase === 'timeout_ct' ? 'CT' : phase === 'timeout_t' ? 'T' : null;
  return {
    active: technical || (typeof phase === 'string' && phase.startsWith('timeout')),
    technical,
    side,
  };
}

export function gsiMatchPhase(data) {
  const phases = [data.phase_countdowns?.phase, data.round?.phase, data.map?.phase];
  const phase = phases.find(value => typeof value === 'string' && value) || 'waiting';
  if (classifyMatchPause(phase).active && phases.some(value => classifyMatchPause(value).technical)) {
    return 'paused';
  }
  return phase;
}

export function tacticalTimeoutCount(value) {
  const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

const isMatchBoundary = phase => ['waiting', 'warmup', 'gameover', 'intermission'].includes(phase);
const statsKey = side => side === 'CT' ? 'team_ct' : 'team_t';

export function createMatchPauseTracker() {
  let previous = null;
  let confirmedSide = null;
  let technical = false;

  function reset() {
    previous = null;
    confirmedSide = null;
    technical = false;
  }

  function resolve(frame, data) {
    if (isMatchBoundary(frame.phase) || isMatchBoundary(frame.mapPhase)) {
      reset();
      return frame;
    }

    const pause = classifyMatchPause(frame.phase);
    const counts = { CT: frame.teamStats.CT.timeouts, T: frame.teamStats.T.timeouts };
    // Compare counters only within the same live feed, including a normal round advance.
    const consecutive = previous && frame.map !== 'unknown' && previous.map === frame.map &&
      !(frame.providerId && previous.providerId && previous.providerId !== frame.providerId) &&
      frame.roundIndex >= previous.roundIndex && frame.roundIndex <= previous.roundIndex + 1 &&
      frame.receivedAt - previous.receivedAt <= 8000;

    const timer = frame.countdown;
    const samePause = consecutive && previous.roundIndex === frame.roundIndex &&
      previous.active && pause.active;
    const restartedTimer = samePause && Number.isFinite(previous.timer) && timer > previous.timer + 2;
    if (!samePause) technical = false;
    if (!samePause || restartedTimer || confirmedSide !== pause.side) confirmedSide = null;

    // The team label alone does not show whether a tactical charge was spent.
    // Keep explicit technical pauses neutral through trailing side-labelled packets.
    if (pause.technical) {
      technical = true;
    } else if (pause.side && Number.isFinite(timer) && timer > 0 && data.map?.name) {
      const side = pause.side;
      const other = side === 'CT' ? 'T' : 'CT';
      const oldMap = data.previously?.map;
      const sameOldMap = oldMap && (!previous || consecutive) &&
        (!oldMap.name || oldMap.name === data.map.name) &&
        !isMatchBoundary(oldMap.phase) && (!Number.isSafeInteger(oldMap.round) ||
          (frame.roundIndex >= oldMap.round && frame.roundIndex <= oldMap.round + 1));
      const before = consecutive ? previous.counts : { CT: null, T: null };
      const was = before[side] ?? (sameOldMap ? tacticalTimeoutCount(oldMap[statsKey(side)]?.timeouts_remaining) : null);
      const otherWas = before[other] ?? (sameOldMap ? tacticalTimeoutCount(oldMap[statsKey(other)]?.timeouts_remaining) : null);
      if (was !== null && counts[side] !== null && was - counts[side] === 1 &&
          (otherWas === null || counts[other] === null || counts[other] === otherWas)) {
        confirmedSide = side;
        technical = false;
      }
    }

    previous = {
      map: frame.map, providerId: frame.providerId, roundIndex: frame.roundIndex,
      receivedAt: frame.receivedAt, active: pause.active, timer, counts,
    };
    if (!pause.active) return frame;
    if (technical) return frame.phase === 'paused' ? frame : { ...frame, phase: 'paused' };
    if (!pause.side) return frame;
    if (confirmedSide !== pause.side) return { ...frame, phase: 'timeout' };
    return frame;
  }

  return { reset, resolve };
}
