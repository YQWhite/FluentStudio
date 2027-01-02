import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type InputHTMLAttributes } from 'react';
import { m, useMotionValue, useReducedMotion, useSpring, useTransform } from 'motion/react';
import './slider.css';

type Props = InputHTMLAttributes<HTMLInputElement> & { 'data-search-id'?: string; label?: string; formatValue?: (value: number) => string };

// Keep the native range for form, keyboard and pointer behavior. Elasticity is visual only.
export const SliderControl = forwardRef<HTMLInputElement, Props>(function SliderControl({
  className = '', style, value, defaultValue, min = 0, max = 100, disabled, label, formatValue,
  onChange, onPointerDown, onPointerUp, onPointerCancel, onBlur, ...props
}, forwardedRef) {
  const input = useRef<HTMLInputElement>(null), rail = useRef<HTMLSpanElement>(null), outputs = useRef<(HTMLSpanElement | null)[]>([]);
  const initial = useRef(Number(value ?? defaultValue ?? min));
  const [active, setActive] = useState(false), dragging = useRef(false);
  const frame = useRef(0), latestValue = useRef(initial.current), lastCommit = useRef(0);
  const pending = useRef<ChangeEvent<HTMLInputElement> | undefined>(undefined), commitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const change = useRef(onChange), format = useRef(formatValue); change.current = onChange; format.current = formatValue;
  const reduced = useReducedMotion(), offset = useMotionValue(0);
  const elastic = useSpring(offset, { stiffness: 420, damping: 28, mass: .55 });
  const lower = Number(min), upper = Number(max);
  const percentage = (next: number) => Number.isFinite(next) && upper > lower ? Math.max(0, Math.min(100, (next - lower) / (upper - lower) * 100)) : 0;
  const progress = useMotionValue(percentage(initial.current));
  const fill = useTransform(progress, next => `${next}%`), textClip = useTransform(progress, next => `inset(0 ${100 - next}% 0 0)`);
  function writeVisual(next: number) {
    latestValue.current = next;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0; progress.set(percentage(latestValue.current));
      const text = format.current?.(latestValue.current) ?? String(Number(latestValue.current.toFixed(4)));
      for (const output of outputs.current) if (output) output.textContent = text;
    });
  }
  function commit() {
    clearTimeout(commitTimer.current); commitTimer.current = undefined;
    const event = pending.current; pending.current = undefined;
    if (event) { lastCommit.current = performance.now(); change.current?.(event); }
  }
  function finish() { commit(); dragging.current = false; setActive(false); offset.set(0); }
  useLayoutEffect(() => {
    if (dragging.current || !input.current || value === undefined) return;
    input.current.value = String(value); writeVisual(input.current.valueAsNumber);
  }, [value, min, max]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); clearTimeout(commitTimer.current); }, []);
  useEffect(() => {
    if (!active) return;
    function move(event: PointerEvent) {
      if (reduced || !rail.current) return;
      const box = rail.current.getBoundingClientRect();
      const beyond = event.clientX < box.left ? event.clientX - box.left : event.clientX > box.right ? event.clientX - box.right : 0;
      offset.set(Math.sign(beyond) * Math.min(10, Math.sqrt(Math.abs(beyond)) * 1.2));
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish); window.removeEventListener('pointercancel', finish); window.removeEventListener('blur', finish); };
  }, [active, reduced, offset]);
  useEffect(() => { if (disabled) finish(); }, [disabled]);
  return <span ref={rail} className={`nx-slider ${className}`} style={style} data-active={active} data-inline-label={!!label} data-disabled={disabled || undefined}>
    <m.span className="nx-slider-visual" aria-hidden="true" style={{ x: elastic }}>
      <span className="nx-slider-track"><m.span className="nx-slider-fill" style={{ width: fill }}/></span>
      {label && <><span className="nx-slider-copy"><span>{label}</span><span ref={element => { outputs.current[0] = element; }}>{formatValue?.(initial.current) ?? initial.current}</span></span>
        <m.span className="nx-slider-copy nx-slider-copy-filled" style={{ clipPath: textClip }}><span>{label}</span><span ref={element => { outputs.current[1] = element; }}>{formatValue?.(initial.current) ?? initial.current}</span></m.span></>}
    </m.span>
    <input {...props} ref={element => { input.current = element; if (typeof forwardedRef === 'function') forwardedRef(element); else if (forwardedRef) forwardedRef.current = element; }}
      className="nx-slider-input" type="range" min={min} max={max} disabled={disabled} defaultValue={initial.current} aria-label={props['aria-label'] || label}
      onChange={event => {
        writeVisual(event.currentTarget.valueAsNumber);
        pending.current = Object.assign(Object.create(Object.getPrototypeOf(event)), event, { target: event.currentTarget, currentTarget: event.currentTarget });
        if (!dragging.current || performance.now() - lastCommit.current >= 48) commit();
        else if (!commitTimer.current) commitTimer.current = setTimeout(commit, 48 - (performance.now() - lastCommit.current));
      }}
      onPointerDown={event => { if (!disabled) { dragging.current = true; setActive(true); } onPointerDown?.(event); }}
      onPointerUp={event => { finish(); onPointerUp?.(event); }} onPointerCancel={event => { finish(); onPointerCancel?.(event); }}
      onBlur={event => { finish(); onBlur?.(event); }}/>
  </span>;
});
