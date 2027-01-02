import { useLayoutEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { ShieldCheck, X } from 'lucide-react';
import { Button } from '../design/ui';
import PreflightCheck, { type PreflightContext } from '../studio/PreflightCheck';
import { usePopoverPresence } from './usePopoverPresence';
import '../design/preflight-popover.css';

type Placement = { right: number; top?: number; bottom?: number; width: number; maxHeight: number };

export function PreflightPopover({ context }: { context: PreflightContext }) {
  const [open, setOpen] = useState(false);
  const presence = usePopoverPresence(open);
  const [origin, setOrigin] = useState({ width: 84, height: 37 });
  const [panelHeight, setPanelHeight] = useState(220);
  const [placement, setPlacement] = useState<Placement>({ right: 12, top: 12, width: 560, maxHeight: 640 });
  const anchor = useRef<HTMLSpanElement>(null), close = useRef<HTMLButtonElement>(null), inner = useRef<HTMLDivElement>(null);
  const navigating = useRef(false);
  const reducedMotion = useReducedMotion();
  const transition = reducedMotion ? { duration: 0 } : { duration: 0.5, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] };

  function measure() {
    if (!anchor.current) return;
    const bounds = anchor.current.getBoundingClientRect(), gutter = 12;
    const width = Math.min(560, bounds.right - gutter, innerWidth - gutter * 2);
    const below = innerHeight - bounds.top - gutter, above = bounds.bottom - gutter;
    const downward = below >= Math.min(320, above);
    const next: Placement = {
      right: Math.max(gutter, innerWidth - bounds.right),
      width,
      maxHeight: Math.min(680, Math.max(80, downward ? below : above)),
      ...(downward ? { top: Math.max(gutter, bounds.top) } : { bottom: Math.max(gutter, innerHeight - bounds.bottom) }),
    };
    setPlacement(previous => Object.keys(next).length === Object.keys(previous).length && Object.entries(next).every(([key, value]) => previous[key as keyof Placement] === value) ? previous : next);
  }

  function changeOpen(next: boolean) {
    if (next) {
      navigating.current = false;
      const bounds = anchor.current?.getBoundingClientRect();
      if (bounds) setOrigin({ width: bounds.width, height: bounds.height });
      measure();
    }
    setOpen(next);
  }

  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const bounds = anchor.current?.getBoundingClientRect();
      if (bounds && (bounds.bottom <= 60 || bounds.top >= innerHeight)) setOpen(false);
      else measure();
    };
    const observer = new ResizeObserver(update);
    if (anchor.current) observer.observe(anchor.current);
    const main = anchor.current?.closest('main');
    if (main) observer.observe(main);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !inner.current) return;
    const element = inner.current;
    const update = () => setPanelHeight(Math.min(placement.maxHeight, element.getBoundingClientRect().height + 2));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, placement.maxHeight]);

  return <Dialog.Root open={open} onOpenChange={changeOpen} modal={false}>
    <span ref={anchor} className="nx-preflight-anchor">
      <Dialog.Trigger asChild><Button className="nx-preflight-trigger" data-popover-present={presence.present}>
        <span className="nx-preflight-label"><ShieldCheck size={15}/>开播检查</span>
      </Button></Dialog.Trigger>
    </span>
    <AnimatePresence initial={false} onExitComplete={presence.onExitComplete}>
      {open && <Dialog.Portal forceMount container={anchor.current?.closest<HTMLElement>('.nx-app')} key="preflight">
        <Dialog.Content forceMount asChild aria-describedby={undefined}
          onOpenAutoFocus={event => { event.preventDefault(); close.current?.focus({ preventScroll: true }); }}
          onCloseAutoFocus={event => { if (navigating.current) event.preventDefault(); }}>
          <m.section className="nx-preflight-popover nx-panel-content" data-side={placement.bottom === undefined ? 'bottom' : 'top'}
            style={{ right: placement.right, top: placement.top, bottom: placement.bottom, maxHeight: placement.maxHeight }}
            initial={{ ...origin, borderRadius: 7 }} animate={{ width: placement.width, height: panelHeight, borderRadius: 12 }}
            exit={{ ...origin, borderRadius: 7, transition: { ...transition, delay: reducedMotion ? 0 : 0.08 } }} transition={transition}>
            <div ref={inner} className="nx-preflight-inner" style={{ width: placement.width - 2, maxHeight: placement.maxHeight - 2 }}>
              <header className="nx-preflight-heading">
              <Dialog.Title asChild><m.h2 className="nx-preflight-label" initial={false} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reducedMotion ? 0 : 0.1 }}><ShieldCheck size={15}/>开播检查</m.h2></Dialog.Title>
              <Dialog.Close asChild><button ref={close} type="button" className="nx-button nx-button-ghost nx-button-icon" aria-label="关闭开播检查"><X size={17}/></button></Dialog.Close>
              </header>
              <div className="nx-preflight-body">
                <PreflightCheck context={context} embedded onNavigate={() => { navigating.current = true; setOpen(false); }}/>
              </div>
            </div>
          </m.section>
        </Dialog.Content>
      </Dialog.Portal>}
    </AnimatePresence>
  </Dialog.Root>;
}
