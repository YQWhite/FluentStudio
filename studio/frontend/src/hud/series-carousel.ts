import { useLayoutEffect, useState, type RefObject } from 'react';
import { SERIES_VISIBLE_COUNT, seriesCarouselFrame } from '../../shared/series-carousel.mjs';

// 轮播只累计源可见时的时间。完整动效逐帧滚动，减少动效时按整张卡片跳转。
export function useSeriesCarousel(host: RefObject<HTMLDivElement | null>, count: number, resetKey: string, motion: string) {
  const [frame, setFrame] = useState({ index: 0, direction: 1 });
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    let elapsed = 0, since = performance.now(), timer: ReturnType<typeof setTimeout> | undefined, animation: number | undefined;
    let running = document.visibilityState !== 'hidden' && window.fluentOutput?.isVisible() !== false;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const clear = () => { if (timer !== undefined) clearTimeout(timer); if (animation !== undefined) cancelAnimationFrame(animation); timer = undefined; animation = undefined; };
    const paint = (position: number) => {
      const first = element.children[0] as HTMLElement | undefined, second = element.children[1] as HTMLElement | undefined;
      element.scrollTo({ left: first && second ? position * (second.offsetLeft - first.offsetLeft) : 0, behavior: 'auto' });
    };
    const update = () => {
      clear();
      const next = seriesCarouselFrame(count, elapsed + (running ? performance.now() - since : 0));
      setFrame(previous => previous.index === next.index && previous.direction === next.direction ? previous : { index: next.index, direction: next.direction });
      const reduced = motion !== 'full' || media.matches;
      paint(reduced ? next.direction > 0 ? Math.floor(next.position) : Math.ceil(next.position) : next.position);
      if (running && next.moving && !reduced) animation = requestAnimationFrame(update);
      else if (running && next.nextInMs !== null) timer = setTimeout(update, Math.max(1, Math.ceil(next.nextInMs)));
    };
    const visibility = () => {
      const next = document.visibilityState !== 'hidden' && window.fluentOutput?.isVisible() !== false;
      if (next === running) return;
      if (running) elapsed += performance.now() - since;
      running = next; since = performance.now(); update();
    };
    const immediate = () => update();
    update();
    if (count <= SERIES_VISIBLE_COUNT) return () => clear();
    const observer = new ResizeObserver(immediate); observer.observe(element);
    document.addEventListener('visibilitychange', visibility);
    const unsubscribe = window.fluentOutput?.onVisibility(visibility);
    media.addEventListener('change', immediate);
    return () => { clear(); observer.disconnect(); document.removeEventListener('visibilitychange', visibility); unsubscribe?.(); media.removeEventListener('change', immediate); };
  }, [host, count, resetKey, motion]);
  return frame;
}
