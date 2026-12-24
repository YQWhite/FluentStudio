import { randomUUID } from 'node:crypto';

// The heavy immutable report travels once per change. Ordered match frames name it.
export function createFinishedMapChannel() {
  let previous, signature = '', current = { version: null, report: null };
  const metrics = { reportSerializations: 0, changes: 0 };
  function update(report) {
    if (report === previous) return current;
    previous = report;
    const nextSignature = report ? (metrics.reportSerializations++, JSON.stringify(report)) : '';
    if (nextSignature !== signature) {
      signature = nextSignature; metrics.changes++;
      current = { version: report ? randomUUID() : null, report: report || null };
    }
    return current;
  }
  return {
    metrics,
    snapshot: () => current,
    frame(input, report) {
      const snapshot = update(report);
      const { finishedMap: ignored, finishedMapVersion: previousVersion, ...frame } = input;
      return { ...frame, finishedMapVersion: snapshot.version };
    },
    fullFrame(frame) {
      return current.report && frame.finishedMapVersion === current.version ? { ...frame, finishedMap: current.report } : frame;
    },
  };
}
