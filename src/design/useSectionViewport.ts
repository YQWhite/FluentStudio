import { useLayoutEffect, useRef } from 'react';

// Constrain each section to its available workspace. Only its content scrolls.
export function useSectionViewport(enabled: boolean, section: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current, main = element?.closest<HTMLElement>('.nx-main');
    if (!enabled || !element || !main) return;
    const parentPanels = element.parentElement?.closest<HTMLElement>('.nx-section-tabs-viewport > .nx-tab-panels');
    const viewport = parentPanels || main;
    element.querySelector<HTMLElement>(':scope > .nx-tab-panels')?.scrollTo({ top: 0, behavior: 'instant' });
    let frame = 0;
    const measure = () => {
      const top = element.getBoundingClientRect().top, bottom = viewport.getBoundingClientRect().bottom;
      const space = `${Math.max(80, Math.floor(bottom - top - 12))}px`;
      if (element.style.getPropertyValue('--nx-section-space') !== space) element.style.setProperty('--nx-section-space', space);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(viewport);
    for (let parent: HTMLElement | null = element; parent && parent !== viewport; parent = parent.parentElement) observer.observe(parent);
    window.addEventListener('resize', schedule);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); window.removeEventListener('resize', schedule); };
  }, [enabled, section]);
  return ref;
}
