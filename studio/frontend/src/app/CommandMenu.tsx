import { InputGroup, InputGroupInput, InputGroupAddon } from '@/components/ui/input-group';
import { Input } from '@/components/ui/input';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { ArrowUpRight, ChevronRight, Search, Settings2, X } from 'lucide-react';
import { t } from '../i18n/runtime';
import { navigation, pageById } from './navigation';
import { filterSearchEntries, jumpToSearchEntry, searchEntries, searchPath } from './control-search';
import type { ControlSearchEntry } from './search-types';
import type { Tab } from '../studio/types';
import type { Settings } from '../types';
import '../design/command-search.css';

export function CommandMenu({ open, onOpenChange, onExitComplete, navigate, anchor, settings, replay = false }: {
  open: boolean; onOpenChange: (value: boolean) => void; navigate: (tab: Tab) => void;
  onExitComplete: () => void;
  anchor: RefObject<HTMLButtonElement | null>; settings: Settings;
  replay?: boolean;
}) {
  const [query, setQuery] = useState(''), [selected, setSelected] = useState(0);
  const [bounds, setBounds] = useState({ left: 14, top: 83, width: 760, height: 570, originWidth: 200, originHeight: 40 });
  const input = useRef<HTMLInputElement>(null), choosing = useRef(false);
  const id = useId(), reducedMotion = useReducedMotion();
  const entries = useMemo(() => searchEntries(settings, open).filter(entry => !replay || entry.page === 'replay' || entry.page === 'setup'), [settings.studio?.fields, open, replay]);
  const { results, count } = useMemo(() => filterSearchEntries(entries, query), [entries, query]);
  const transition = { duration: reducedMotion ? 0 : 0.5, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] };

  useLayoutEffect(() => {
    if (open) { choosing.current = false; setQuery(''); setSelected(0); }
    const measure = () => {
      const origin = anchor.current?.getBoundingClientRect();
      const left = Math.max(12, origin?.left || 14), top = Math.max(12, Math.min(origin?.top || 83, innerHeight - 220));
      const next = { left, top, width: Math.min(780, innerWidth - left - 12), height: Math.min(610, innerHeight - top - 12), originWidth: origin?.width || 200, originHeight: origin?.height || 40 };
      setBounds(previous => Object.entries(next).every(([key, value]) => previous[key as keyof typeof next] === value) ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (anchor.current) observer.observe(anchor.current);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [open, anchor]);
  useEffect(() => {
    if (!open) return;
    document.getElementById(`${id}-${selected}`)?.scrollIntoView({ block: 'nearest' });
  }, [selected, id, open]);
  function choose(entry: ControlSearchEntry) {
    choosing.current = true;
    onOpenChange(false);
    jumpToSearchEntry(entry, navigate);
  }

  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <AnimatePresence initial={false} onExitComplete={onExitComplete}>
      {open && <Dialog.Portal forceMount container={anchor.current?.closest<HTMLElement>('.nx-app')}>
        <m.div className="nx-search-backdrop" aria-hidden initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: reducedMotion ? 0 : 0.18, delay: reducedMotion ? 0 : 0.4 } }} transition={{ duration: reducedMotion ? 0 : 0.18 }} onPointerDown={() => onOpenChange(false)}/>
        <Dialog.Content forceMount asChild aria-describedby={undefined}
          onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus({ preventScroll: true }); }}
          onCloseAutoFocus={event => { event.preventDefault(); if (!choosing.current) anchor.current?.focus({ preventScroll: true }); }}>
          <m.section className="nx-search-popover" data-search-dialog id="nx-control-search"
            style={{ left: bounds.left, top: bounds.top }}
            initial={{ width: bounds.originWidth, height: bounds.originHeight, borderRadius: 7 }}
            animate={{ width: bounds.width, height: bounds.height, borderRadius: 12 }}
            exit={{ width: bounds.originWidth, height: bounds.originHeight, borderRadius: 7, transition: { ...transition, delay: reducedMotion ? 0 : 0.08 } }} transition={transition}>
            <div className="nx-search-inner" style={{ width: bounds.width - 2, height: bounds.height - 2 }}>
              <header className="nx-search-heading">
                <Dialog.Title asChild><m.h2 initial={false} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reducedMotion ? 0 : 0.1 }}><Search size={16}/>快速前往</m.h2></Dialog.Title>
                <Dialog.Close asChild><button type="button" className="nx-button nx-button-ghost nx-button-icon" aria-label="关闭搜索"><X size={17}/></button></Dialog.Close>
              </header>
              <InputGroup className="nx-search-field"><InputGroupAddon><Search size={18}/></InputGroupAddon><InputGroupInput ref={input} aria-label="搜索页面、控件或选项" role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={results[selected] ? `${id}-${selected}` : undefined} aria-autocomplete="list" value={query} placeholder="搜索页面、控件或选项…"
                onChange={event => { setQuery(event.target.value); setSelected(0); }} onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setSelected(current => results.length ? (current + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length : 0); }
                  if (event.key === 'Enter' && results[selected]) { event.preventDefault(); choose(results[selected]); }
                }}/><InputGroupAddon align="inline-end"><kbd>Esc</kbd></InputGroupAddon></InputGroup>
              <div className="nx-search-count" role="status">{query.trim() ? `找到 ${count} 项${count > results.length ? `，显示前 ${results.length} 项` : ''}` : '页面与功能'}</div>
              <div className="nx-search-results" id={`${id}-list`} role="listbox" aria-label="搜索结果">
                {results.map((entry, index) => {
                  const Icon = entry.kind === 'page' ? pageById(entry.page)?.icon || Settings2 : Settings2;
                  const page = navigation.find(page => page.id === entry.page);
                  return <div id={`${id}-${index}`} key={entry.id} role="option" aria-selected={index === selected} className={`nx-search-result${index === selected ? ' active' : ''}`}
                    onMouseMove={() => setSelected(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(entry)}>
                    <span className="nx-search-result-icon"><Icon size={17}/></span>
                    <span className="nx-search-result-copy"><strong>{t(entry.name)}{entry.option && <><ChevronRight size={13}/><span>{t(entry.option)}</span></>}</strong><small>{entry.kind === 'page' ? page?.description : searchPath(entry)}</small></span>
                    <span className="nx-search-kind">{entry.kind === 'page' ? '页面' : entry.kind === 'section' ? '分区' : entry.kind === 'option' ? '选项' : entry.kind === 'action' ? '操作' : '控件'}</span><ArrowUpRight size={14}/>
                  </div>;
                })}
                {!results.length && <p className="nx-search-empty">没有找到相关内容，试试控件名称或选项文字。</p>}
              </div>
              <footer><span><kbd>↑</kbd><kbd>↓</kbd>选择 <kbd>Enter</kbd>定位</span><span>定位后可修改设置</span></footer>
            </div>
          </m.section>
        </Dialog.Content>
      </Dialog.Portal>}
    </AnimatePresence>
  </Dialog.Root>;
}
