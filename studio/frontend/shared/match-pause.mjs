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
  let pendingCharge = null;

  function reset() {
    previous = null;
    confirmedSide = null;
    technical = false;
    pendingCharge = null;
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
    const samePause = consecutive && previous.active && pause.active;
    const restartedTimer = samePause && Number.isFinite(previous.timer) && timer > previous.timer + 2;
    if (!samePause) technical = false;
    if (!samePause || restartedTimer || (pause.side && confirmedSide && confirmedSide !== pause.side)) confirmedSide = null;
    if (!consecutive || pendingCharge && frame.receivedAt - pendingCharge.at > 8000 || restartedTimer) pendingCharge = null;

    // The team label alone does not show whether a tactical charge was spent.
    // Keep explicit technical pauses neutral through trailing side-labelled packets.
    const explicitlyTechnical = [data.phase_countdowns?.phase, data.round?.phase, data.map?.phase]
      .some(value => ['technical', 'technical_timeout', 'timeout_technical'].includes(value));
    const oldMap = data.previously?.map;
    const sameOldMap = oldMap && (!previous || consecutive) &&
      (!oldMap.name || oldMap.name === data.map?.name) && !isMatchBoundary(oldMap.phase) &&
      (!Number.isSafeInteger(oldMap.round) || (frame.roundIndex >= oldMap.round && frame.roundIndex <= oldMap.round + 1));
    const before = Object.fromEntries(['CT', 'T'].map(side => [side,
      (consecutive ? previous.counts[side] : null) ?? (sameOldMap ? tacticalTimeoutCount(oldMap[statsKey(side)]?.timeouts_remaining) : null)]));
    const spent = ['CT', 'T'].filter(side => before[side] !== null && counts[side] !== null && before[side] - counts[side] === 1);
    const refill = ['CT', 'T'].some(side => before[side] !== null && counts[side] !== null && counts[side] > before[side]);
    const charge = spent.length === 1 && !refill && ['CT', 'T'].every(side => side === spent[0] || before[side] === null || counts[side] === null || counts[side] === before[side]) ? spent[0] : null;
    if (refill || spent.length > 1) { pendingCharge = null; confirmedSide = null; }
    if (charge && !explicitlyTechnical) pendingCharge = { side: charge, at: frame.receivedAt };

    if (explicitlyTechnical) {
      technical = true;
      confirmedSide = null; pendingCharge = null;
    } else if (pause.active && pendingCharge && Number.isFinite(timer) && timer > 0 && data.map?.name && (!pause.side || pause.side === pendingCharge.side)) {
      confirmedSide = pendingCharge.side; technical = false; pendingCharge = null;
    } else if (pause.technical && !confirmedSide) technical = true;

    previous = {
      map: frame.map, providerId: frame.providerId, roundIndex: frame.roundIndex,
      receivedAt: frame.receivedAt, active: pause.active, timer,
      counts: Object.fromEntries(['CT', 'T'].map(side => [side, counts[side] ?? (consecutive ? previous.counts[side] : null)])),
    };
    if (!pause.active) return frame;
    if (confirmedSide) return { ...frame, phase: confirmedSide === 'CT' ? 'timeout_ct' : 'timeout_t' };
    if (technical) return frame.phase === 'paused' ? frame : { ...frame, phase: 'paused' };
    if (!pause.side) return frame;
    if (confirmedSide !== pause.side) return { ...frame, phase: 'timeout' };
    return frame;
  }

  return { reset, resolve };
}
