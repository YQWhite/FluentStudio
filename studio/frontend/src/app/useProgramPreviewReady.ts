import { useEffect } from 'react';

export function useProgramPreviewReady(preview: boolean) {
  useEffect(() => {
    if (!preview || window.parent === window || new URLSearchParams(location.search).get('embedded') !== 'program') return;
    let active = true, ready = false, firstFrame = 0, secondFrame = 0;
    const announce = () => { if (active && ready) window.parent.postMessage({ type: 'fluent-program-preview-ready' }, location.origin); };
    const receive = (event: MessageEvent) => {
      if (event.origin === location.origin && event.source === window.parent && event.data?.type === 'fluent-program-preview-status') announce();
    };
    window.addEventListener('message', receive);
    const images = Array.from(document.images).map(image => image.decode());
    const backdrop = document.querySelector('.preview-backdrop');
    if (backdrop) for (const match of getComputedStyle(backdrop).backgroundImage.matchAll(/url\(["']?(.*?)["']?\)/g)) {
      const image = new Image(); image.src = match[1]; images.push(image.decode());
    }
    void Promise.allSettled([document.fonts.ready, ...images]).then(() => {
      if (!active) return;
      firstFrame = requestAnimationFrame(() => { secondFrame = requestAnimationFrame(() => { ready = true; announce(); }); });
    });
    return () => { active = false; cancelAnimationFrame(firstFrame); cancelAnimationFrame(secondFrame); window.removeEventListener('message', receive); };
  }, [preview]);
}
