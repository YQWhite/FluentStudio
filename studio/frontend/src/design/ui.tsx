import { useEffect, useId, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import * as Tabs from '@radix-ui/react-tabs';
import { Loader2, X } from 'lucide-react';
import { m, useReducedMotion } from 'motion/react';
import { useSectionViewport } from './useSectionViewport';
import './components.css';
import './subnavigation.css';

export function Button({ variant = 'secondary', size = 'default', busy, className = '', children, disabled, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'default' | 'small' | 'icon'; busy?: boolean }) {
  return <button type="button" {...props} disabled={disabled || busy} aria-busy={busy || undefined} className={`nx-button nx-button-${variant} nx-button-${size} ${className}`}>{busy && <Loader2 size={15} className="nx-spin"/>}{children}</button>;
}
export function Badge({ children, tone = 'neutral', dot = false }: { children: ReactNode; tone?: 'neutral' | 'good' | 'warning' | 'danger'; dot?: boolean }) {
  return <span className={`nx-badge nx-badge-${tone}`}>{dot && <i/>}{children}</span>;
}
export function Surface({ title, description, action, children, className = '', 'data-tour': tour }: { title?: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; 'data-tour'?: string }) {
  const id = useId();
  return <section data-tour={tour} className={`nx-surface ${className}`} aria-labelledby={title ? id : undefined}>{title && <header className="nx-surface-heading"><div><h2 id={id}>{title}</h2>{description && <p>{description}</p>}</div>{action}</header>}{children}</section>;
}
export function SwitchControl({ checked, onCheckedChange, label, disabled, id, onPointerDown, onPointerUp, onPointerCancel, onKeyDown, onKeyUp, onBlur, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'onChange'> & { checked: boolean; onCheckedChange?: (value: boolean) => void; label: string; 'data-search-id'?: string; 'data-testid'?: string }) {
  const [pressed, setPressed] = useState(false), reduced = useReducedMotion();
  return <Switch.Root {...props} id={id} className="nx-switch" checked={checked} onCheckedChange={onCheckedChange} aria-label={label} disabled={disabled}
    onPointerDown={event => { if (!disabled) setPressed(true); onPointerDown?.(event); }} onPointerUp={event => { setPressed(false); onPointerUp?.(event); }}
    onPointerCancel={event => { setPressed(false); onPointerCancel?.(event); }} onBlur={event => { setPressed(false); onBlur?.(event); }}
    onKeyDown={event => { if (!disabled && [' ', 'Enter'].includes(event.key)) setPressed(true); onKeyDown?.(event); }} onKeyUp={event => { setPressed(false); onKeyUp?.(event); }}>
    <Switch.Thumb asChild><m.span className="nx-switch-thumb" initial={false} animate={{ x: checked ? pressed ? 12 : 16 : 0, width: pressed && !disabled ? 18 : 14 }} transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 30, mass: .7 }}/></Switch.Thumb>
  </Switch.Root>;
}
export function Modal({ open, onOpenChange, title, description, children, className = '' }: { open: boolean; onOpenChange: (value: boolean) => void; title: string; description: string; children: ReactNode; className?: string }) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="nx-dialog-overlay"/><Dialog.Content aria-modal="true" className={`nx-dialog ${className}`}><div className="nx-dialog-heading"><Dialog.Title>{title}</Dialog.Title><Dialog.Close asChild><Button size="icon" variant="ghost" aria-label={`关闭${title}`}><X size={18}/></Button></Dialog.Close></div><Dialog.Description className="nx-dialog-description">{description}</Dialog.Description>{children}</Dialog.Content></Dialog.Portal></Dialog.Root>;
}
export type SectionNavItem = { id: string; label: string; description?: string; icon?: ReactNode; disabled?: boolean };
export type SectionTab = SectionNavItem & { content: ReactNode };
function SectionNavigation({ items, label, vertical }: { items: SectionNavItem[]; label: string; vertical: boolean }) {
  const id = useId();
  return <Tabs.List className="nx-tab-list" aria-label={label}>{items.map(item => <Tabs.Trigger className="nx-tab-trigger" data-section-id={item.id} key={item.id} value={item.id} disabled={item.disabled} aria-label={item.label} aria-describedby={vertical && item.description ? `${id}-${item.id}` : undefined}>{item.icon}<span>{item.label}{vertical && item.description && <small id={`${id}-${item.id}`}>{item.description}</small>}</span></Tabs.Trigger>)}</Tabs.List>;
}
function useSectionOrientation(vertical: boolean) {
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 900px)').matches);
  useEffect(() => { const query = matchMedia('(max-width: 900px)'), change = () => setCompact(query.matches); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }, []);
  return vertical && !compact ? 'vertical' as const : 'horizontal' as const;
}
export function SubpageLayout({ items, label, value, onChange, children, vertical = true, className = '' }: { items: SectionNavItem[]; label: string; value: string; onChange: (value: string) => void; children: ReactNode; vertical?: boolean; className?: string }) {
  const orientation = useSectionOrientation(vertical);
  const viewport = useSectionViewport(vertical, value);
  return <Tabs.Root ref={viewport} className={`nx-section-tabs${vertical ? ' nx-section-tabs-vertical nx-section-tabs-viewport' : ''} ${className}`} value={value} onValueChange={onChange} orientation={orientation} activationMode="manual"><SectionNavigation items={items} label={label} vertical={vertical}/><div className="nx-tab-panels"><Tabs.Content className="nx-tab-content nx-subpage-content" value={value}>{children}</Tabs.Content></div></Tabs.Root>;
}
export function SectionTabs({ items, label, initial, value: controlled, onChange, vertical = true }: { items: SectionTab[]; label: string; initial?: string; value?: string; onChange?: (value: string) => void; vertical?: boolean }) {
  const [selected, setSelected] = useState(initial || items[0].id);
  const orientation = useSectionOrientation(vertical);
  const value = controlled || selected;
  const viewport = useSectionViewport(vertical, value);
  const [visited, setVisited] = useState(() => new Set([value]));
  useEffect(() => { setVisited(current => current.has(value) ? current : new Set([...current, value])); }, [value]);
  function change(next: string) { setSelected(next); setVisited(current => new Set([...current, next])); onChange?.(next); }
  return <Tabs.Root ref={viewport} className={`nx-section-tabs${vertical ? ' nx-section-tabs-vertical nx-section-tabs-viewport' : ''}`} value={value} onValueChange={change} orientation={orientation} activationMode="manual">
    <SectionNavigation items={items} label={label} vertical={vertical}/>
    <div className="nx-tab-panels">{items.map(item => (visited.has(item.id) || item.id === value) && <Tabs.Content className="nx-tab-content" key={item.id} value={item.id} forceMount hidden={value !== item.id}>{item.content}</Tabs.Content>)}</div>
  </Tabs.Root>;
}
export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description: string; action?: ReactNode }) {
  return <div className="nx-empty">{icon && <span className="nx-empty-icon">{icon}</span>}<h3>{title}</h3><p>{description}</p>{action}</div>;
}
export function PageLoading() { return <div className="nx-page-loading" role="status" aria-label="正在加载页面"><div/><div/><div/></div>; }
export function SettingRow({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return <div className="nx-form-row"><div className="nx-form-copy"><strong>{title}</strong>{description && <p>{description}</p>}</div><div className="nx-form-control">{children}</div></div>;
}
export function ActionGroup({ children, label, className = '' }: { children: ReactNode; label: string; className?: string }) {
  return <div className={`nx-action-group ${className}`} role="group" aria-label={label}>{children}</div>;
}
