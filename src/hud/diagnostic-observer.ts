import { diagnosticsRadar, observeDiagnostics, submitDiagnosticSample } from '../state/store';

// 仅在诊断会话期间采样，按采样间隔统计页面帧和雷达帧。雷达未挂载时上报空值。
export function observeProgramPerformance() {
  let timer: number | undefined;
  let animation = 0;
  const stop = () => {
    if (timer !== undefined) window.clearInterval(timer);
    cancelAnimationFrame(animation);
    timer = undefined;
  };
  const unsubscribe = observeDiagnostics(active => {
    stop();
    if (!active) return;
    const kind = 'obsstudio' in window ? 'obs' : window.fluentOutput ? 'native' : 'browser';
    let start = performance.now(), previous = start, frames = 0, longestGap = 0;
    let lastRadar = diagnosticsRadar.frames;
    const frame = (now: number) => {
      if (document.visibilityState === 'visible') {
        longestGap = Math.max(longestGap, now - previous);
        frames++;
      }
      previous = now;
      animation = requestAnimationFrame(frame);
    };
    animation = requestAnimationFrame(frame);
    timer = window.setInterval(() => {
      const now = performance.now(), duration = Math.max(1, now - start);
      const radarFrames = diagnosticsRadar.frames - lastRadar;
      const radarPresent = document.querySelector('.radar-canvas canvas') !== null;
      submitDiagnosticSample({
        kind, fps: radarPresent ? Math.min(240, radarFrames * 1000 / duration) : null,
        drawMs: radarPresent ? diagnosticsRadar.drawMs : null,
        rafGap: Math.min(10000, Math.max(longestGap, now - previous)),
        rafFps: Math.min(240, frames * 1000 / duration),
      });
      start = now;
      lastRadar = diagnosticsRadar.frames;
      frames = longestGap = 0;
    }, 250);
  });
  return () => { unsubscribe(); stop(); };
}
