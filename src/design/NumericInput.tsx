import { useEffect, useRef, useState, type ChangeEvent, type ComponentProps, type FocusEvent } from 'react';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '../components/ui/number-field';

type Props = ComponentProps<'input'>;
const number = (value: Props['value'] | Props['defaultValue']) => value === '' || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);

// Bridge existing native-input handlers to the coss/Base UI number field.
export function NumericInput({ value, defaultValue, min, max, step, disabled, readOnly, required, name, form, id, className = '', style, onChange, onBlur, ref, ...props }: Props) {
  const [local, setLocal] = useState(number(defaultValue)), input = useRef<HTMLInputElement | null>(null);
  const latest = useRef({ onChange, onBlur }); latest.current = { onChange, onBlur };
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const current = value === undefined ? local : number(value);
  const finite = (value: Props['min']) => value === undefined || !Number.isFinite(Number(value)) ? undefined : Number(value);
  const label = props['aria-label'] || '数值';
  function emit(next: number | null) {
    const element = input.current;
    if (!element) return;
    element.value = next === null ? '' : String(next);
    latest.current.onChange?.({ target: element, currentTarget: element, type: 'change' } as ChangeEvent<HTMLInputElement>);
  }
  return <NumberField id={id} className={`nx-number-control ${className}`} style={style} value={current}
    min={finite(min)} max={finite(max)} step={step === 'any' ? 'any' : finite(step)} disabled={disabled} readOnly={readOnly} required={required} name={name} form={form}
    locale="en-US" format={{ useGrouping: false, maximumFractionDigits: 12 }} allowOutOfRange
    onValueChange={(next, details) => {
      if (value === undefined) setLocal(next);
      if (!['input-change', 'input-clear', 'input-blur'].includes(details.reason)) emit(next);
    }}
    onValueCommitted={(_, details) => {
      if (!['increment-press', 'decrement-press', 'keyboard', 'scrub', 'wheel'].includes(details.reason)) return;
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => { const element = input.current; if (element) latest.current.onBlur?.({ target: element, currentTarget: element, type: 'blur' } as FocusEvent<HTMLInputElement>); });
    }}>
    <NumberFieldGroup>
      <NumberFieldDecrement aria-label={`减少${label}`} tabIndex={-1}/>
      <NumberFieldInput {...props} ref={element => {
        input.current = element;
        if (element) Object.defineProperty(element, 'valueAsNumber', { configurable: true, get() { return element.value.trim() && Number.isFinite(Number(element.value)) ? Number(element.value) : NaN; } });
        if (typeof ref === 'function') ref(element); else if (ref) ref.current = element;
      }} role="spinbutton" aria-valuenow={current ?? undefined} aria-valuemin={finite(min)} aria-valuemax={finite(max)} min={min} max={max} step={step}
        onChange={event => { if (value === undefined) setLocal(number(event.currentTarget.value)); onChange?.(event); }} onBlur={onBlur}/>
      <NumberFieldIncrement aria-label={`增加${label}`} tabIndex={-1}/>
    </NumberFieldGroup>
  </NumberField>;
}
