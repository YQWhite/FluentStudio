import { useLayoutEffect, useRef, useState } from 'react';
import { m, useReducedMotion } from 'motion/react';
import { navigation, navigationGroups } from './navigation';
import type { Tab } from '../studio/types';
import '../design/navigation-motion.css';

export function SidebarNavigation({ page, collapsed, resizing, onNavigate, replay = false }: {
  page: Tab; collapsed: boolean; resizing: boolean; onNavigate: (page: Tab) => void; replay?: boolean;
}) {
  const inner = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<{ top: number; height: number } | null>(null);
  const reducedMotion = useReducedMotion();
  useLayoutEffect(() => {
    const element = inner.current;
    if (!element) return;
    const measure = () => {
      const selected = element.querySelector<HTMLButtonElement>('[aria-current="page"]');
      if (!selected) return;
      const bounds = selected.getBoundingClientRect(), parent = element.getBoundingClientRect();
      const next = { top: bounds.top - parent.top, height: bounds.height };
      setHighlight(previous => previous?.top === next.top && previous.height === next.height ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [page, collapsed]);
  return <nav className="nx-navigation"><div ref={inner} className="nx-navigation-inner">
    {highlight && <m.div className="nx-nav-highlight" aria-hidden="true" data-active-page={page} initial={false}
      animate={{ y: highlight.top, height: highlight.height }}
      transition={{ duration: reducedMotion || resizing ? 0 : 0.3, ease: [0.22, 1, 0.36, 1] }}><i/></m.div>}
    {navigationGroups.filter(group => navigation.some(entry => entry.group === group && (!replay || entry.id === 'replay' || entry.id === 'setup'))).map(group => <section key={group} className="nx-nav-group"><h2><span>{group}</span></h2>{navigation.filter(entry => entry.group === group && (!replay || entry.id === 'replay' || entry.id === 'setup')).map(entry => <button key={entry.id} aria-label={entry.label} title={collapsed ? entry.label : undefined} aria-current={page === entry.id ? 'page' : undefined} className={`nx-nav-item${page === entry.id ? ' selected' : ''}`} onClick={() => onNavigate(entry.id)}><entry.icon size={17}/><span>{entry.label}</span></button>)}</section>)}
  </div></nav>;
}
