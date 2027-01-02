export const SERIES_VISIBLE_COUNT = 3;
export const SERIES_STEP_MS = 3000;
export const SERIES_EDGE_PAUSE_MS = 10000;

// Elapsed time excludes hidden/suspended output. Travel has constant velocity
// (one card width per three seconds), with a pause only at either endpoint.
export function seriesCarouselFrame(count, elapsedMs) {
  const last = Math.max(0, (Number.isSafeInteger(count) ? count : 0) - SERIES_VISIBLE_COUNT);
  if (!last) return { index: 0, position: 0, direction: 1, moving: false, nextInMs: null };
  const travel = last * SERIES_STEP_MS, period = 2 * (SERIES_EDGE_PAUSE_MS + travel);
  let phase = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0) % period;
  if (phase < SERIES_EDGE_PAUSE_MS) return { index: 0, position: 0, direction: 1, moving: false, nextInMs: SERIES_EDGE_PAUSE_MS - phase };
  phase -= SERIES_EDGE_PAUSE_MS;
  if (phase < travel) { const position = phase / SERIES_STEP_MS; return { index: Math.floor(position), position, direction: 1, moving: true, nextInMs: SERIES_STEP_MS - phase % SERIES_STEP_MS }; }
  phase -= travel;
  if (phase < SERIES_EDGE_PAUSE_MS) return { index: last, position: last, direction: -1, moving: false, nextInMs: SERIES_EDGE_PAUSE_MS - phase };
  phase -= SERIES_EDGE_PAUSE_MS;
  const position = last - phase / SERIES_STEP_MS;
  return { index: Math.floor(position), position, direction: -1, moving: true, nextInMs: SERIES_STEP_MS - phase % SERIES_STEP_MS };
}
