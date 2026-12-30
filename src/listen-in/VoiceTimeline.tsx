import { useEffect, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import type { VoiceClip } from './types';
import { voiceTime } from './types';

export default function VoiceTimeline({ clips, range, onRange, progress, broadcastTime }: {
  clips: VoiceClip[]; range: [number, number]; onRange: (next: [number, number]) => void; progress?: number; broadcastTime?: number;
}) {
  const ref = useRef<HTMLDivElement>(null), [zoom, setZoom] = useState(1), [width, setWidth] = useState(800);
  const [drag, setDrag] = useState(false);
  const initialized = useRef(false), anchor = useRef<string>('');
  const min = clips.length ? Math.min(...clips.map(clip => clip.start)) - 1500 : Date.now() - 60000;
  const max = clips.length ? Math.max(...clips.map(clip => clip.end)) + 1500 : min + 60000;
  const duration = Math.max(10000, max - min), pixels = width * zoom, scale = pixels / duration;
  const people = [...new Map(clips.map(clip => [clip.steamId || clip.uid, clip])).values()];
  const pan = useRef<{ x: number; scroll: number; moved: boolean } | null>(null);
  const current = useRef({ min, scale, range, onRange }); current.current = { min, scale, range, onRange };
  useEffect(() => {
    if (!clips.length || initialized.current) return;
    initialized.current = true;
    setZoom(Math.max(1, Math.min(240, duration / 60000)));
    requestAnimationFrame(() => { if (ref.current) ref.current.scrollLeft = ref.current.scrollWidth; });
  }, [clips.length]);
  useEffect(() => {
    const key = `${Math.round(range[0])}:${Math.round(range[1])}`;
    if (drag || !ref.current || key === anchor.current) return;
    anchor.current = key;
    const left = (range[0] - min) * scale, right = (range[1] - min) * scale, element = ref.current;
    if (left < element.scrollLeft || right > element.scrollLeft + element.clientWidth) element.scrollLeft = Math.max(0, (left + right - element.clientWidth) / 2);
  }, [range, min, scale, drag]);
  useEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth)); observer.observe(element);
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      if (!event.altKey) {
        const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? element.clientWidth : 1;
        element.scrollLeft += (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY) * unit;
        return;
      }
      const x = event.clientX - element.getBoundingClientRect().left;
      setZoom(value => {
        const next = Math.min(240, Math.max(1, value * (event.deltaY < 0 ? 1.25 : .8)));
        const cursor = (element.scrollLeft + x) / value;
        requestAnimationFrame(() => { element.scrollLeft = cursor * next - x; }); return next;
      });
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); element.removeEventListener('wheel', wheel); };
  }, []);
  function handle(event: React.PointerEvent, edge: 0 | 1) {
    event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); setDrag(true);
    const element = ref.current!;
    const move = (e: PointerEvent) => {
      const { min, scale, range, onRange } = current.current;
      const position = min + (e.clientX - element.getBoundingClientRect().left + element.scrollLeft) / scale;
      if (e.clientX < element.getBoundingClientRect().left + 24) element.scrollLeft -= 16;
      if (e.clientX > element.getBoundingClientRect().right - 24) element.scrollLeft += 16;
      const value = Math.max(min, Math.min(max, position));
      const next: [number, number] = edge === 0 ? [Math.min(value, range[1] - 100), range[1]] : [range[0], Math.max(value, range[0] + 100)];
      if (next[1] - next[0] <= 180000) onRange(next);
    };
    const finish = () => { setDrag(false); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', finish); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', finish, { once: true }); window.addEventListener('pointercancel', finish, { once: true });
  }
  return <section className="voice-timeline" aria-label="录音时间轴">
    <header><div><strong>独立语音轨</strong><span>滚轮或拖动左右平移 · Alt + 滚轮缩放</span></div>
      <div className="li-zoom"><button title="缩小时间轴" onClick={() => setZoom(value => Math.max(1, value / 1.5))}><Minus size={15} /></button>
        <span>{zoom.toFixed(1)}×</span><button title="放大时间轴" onClick={() => setZoom(value => Math.min(240, value * 1.5))}><Plus size={15} /></button>
        <button title="重置时间轴" onClick={() => setZoom(1)}><RotateCcw size={14} /></button></div></header>
    <div className={`li-timeline-scroll${drag ? ' dragging' : ''}`} ref={ref}
      onPointerDown={event => {
        if (event.pointerType === 'touch' || (event.target as HTMLElement).closest('button')) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pan.current = { x: event.clientX, scroll: event.currentTarget.scrollLeft, moved: false };
      }} onPointerMove={event => { if (pan.current) { const delta = event.clientX - pan.current.x; if (Math.abs(delta) > 4) pan.current.moved = true; event.currentTarget.scrollLeft = pan.current.scroll - delta; } }}
      onPointerUp={event => {
        if (pan.current && !pan.current.moved && clips.length) {
          const point = min + (event.clientX - event.currentTarget.getBoundingClientRect().left + event.currentTarget.scrollLeft) / scale;
          const span = Math.min(30000, range[1] - range[0]);
          onRange([Math.max(min, point), Math.min(max, point + span)]);
        }
        pan.current = null;
      }} onPointerCancel={() => { pan.current = null; }}>
      <div className="li-timeline-content" style={{ width: pixels, minHeight: 90 + Math.max(1, people.length) * 68 }}>
        <div className="li-ruler">{Array.from({ length: Math.ceil(zoom * 7) + 1 }, (_, i) => {
          const fraction = i / Math.ceil(zoom * 7);
          return <span key={i} style={{ left: `${fraction * 100}%` }}>{voiceTime(min + fraction * duration)}</span>;
        })}</div>
        {people.map((person, row) => <div className="li-audio-lane" key={person.steamId || person.uid} style={{ top: 43 + row * 68 }}>
          <span className="li-lane-name">{person.name}{person.isCoach && ' · 教练'}</span>
          {clips.filter(clip => (clip.steamId || clip.uid) === (person.steamId || person.uid)).map(clip => <div key={clip.id} className="li-wave-clip" title={`${clip.name} · ${voiceTime(clip.start)}`}
            style={{ left: (clip.start - min) * scale, width: Math.max(3, (clip.end - clip.start) * scale) }}>
            <svg preserveAspectRatio="none" viewBox={`0 0 ${Math.max(1, clip.peaks.length)} 44`} aria-hidden="true">
              <path d={clip.peaks.map((value, index) => {
                const amplitude = Math.sqrt(value) * 21;
                return `M${index + .5} ${(22 - amplitude).toFixed(1)}v${Math.max(2, amplitude * 2).toFixed(1)}`;
              }).join('')}/>
            </svg>
          </div>)}
        </div>)}
        {clips.length > 0 && <div className="li-selected-range" style={{ left: (range[0] - min) * scale, width: Math.max(8, (range[1] - range[0]) * scale) }}>
          <button className="li-range-handle start" aria-label="拖动录音起点" onPointerDown={event => handle(event, 0)}><i /></button>
          <button className="li-range-handle end" aria-label="拖动录音终点" onPointerDown={event => handle(event, 1)}><i /></button>
        </div>}
        {progress !== undefined && <i className="li-playhead" style={{ left: (range[0] + progress * 1000 - min) * scale }} />}
        {broadcastTime !== undefined && <i className="li-playhead li-program-playhead" aria-label="浏览器源正在播放" style={{ left: (broadcastTime - min) * scale }} />}
        {!clips.length && <div className="li-timeline-empty">等待队伍语音，录音按选手显示。</div>}
      </div>
    </div>
  </section>;
}
