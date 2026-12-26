import { createPortal } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import '../styles/studio-tool-panels.css';

export type StudioToolMode = 'docked' | 'floating' | 'detached';
export type StudioToolId = 'tools' | 'inspector';
export type StudioToolPanelProps = { id: StudioToolId; side: 'left' | 'right'; mode: StudioToolMode; title: string; children: ReactNode; onModeChange?: (mode: StudioToolMode) => void; className?: string; width?: number };
const validMode = (value: unknown): value is StudioToolMode => ['docked', 'floating', 'detached'].includes(String(value));
type FloatingPosition = { x: number; y: number; height: number; maxWidth: number };
function savedPosition(id: StudioToolId): FloatingPosition | null {
  try {
    const value = JSON.parse(localStorage.getItem(`fluent-studio-tool-position-${id}`) || 'null');
    return value && ['x', 'y', 'height', 'maxWidth'].every(key => Number.isFinite(value[key]) && Math.abs(value[key]) < 100000) && value.height > 0 && value.maxWidth > 0 ? value : null;
  } catch { return null; }
}
// 浮动坐标相对定位容器存储，拖动和窗口变化时按工作区与视口的交集限制位置。
function clampFloating(element: HTMLElement, preferred: FloatingPosition | null): FloatingPosition {
  const parent = (element.offsetParent as HTMLElement | null) || element.parentElement || document.documentElement;
  const workbench = element.closest<HTMLElement>('.canvas-workbench') || parent;
  const parentRect = parent.getBoundingClientRect(), workRect = workbench.getBoundingClientRect(), rect = element.getBoundingClientRect();
  const originX = parentRect.left + parent.clientLeft - parent.scrollLeft, originY = parentRect.top + parent.clientTop - parent.scrollTop;
  const left = Math.max(0, workRect.left + workbench.clientLeft) + 8, top = Math.max(0, workRect.top + workbench.clientTop) + 8;
  const right = Math.min(window.innerWidth, workRect.right - workbench.clientLeft) - 8, bottom = Math.min(window.innerHeight, workRect.bottom - workbench.clientTop) - 8;
  const maxWidth = Math.max(1, right - left), height = Math.max(1, Math.min(preferred?.height || rect.height, bottom - top)), width = Math.min(rect.width, maxWidth);
  return { x: Math.max(left - originX, Math.min(preferred?.x ?? rect.left - originX, right - originX - width)), y: Math.max(top - originY, Math.min(preferred?.y ?? rect.top - originY, bottom - originY - height)), height, maxWidth };
}
export function useStudioToolMode(id: StudioToolId, defaultMode: StudioToolMode = 'docked') {
  const [mode, setMode] = useState<StudioToolMode>(() => {
    try { const stored = localStorage.getItem(`fluent-studio-tool-mode-${id}`); return validMode(stored) ? stored : defaultMode; } catch { return defaultMode; }
  });
  const change = useCallback((next: StudioToolMode) => {
    if (!validMode(next)) return;
    setMode(next); try { localStorage.setItem(`fluent-studio-tool-mode-${id}`, next); } catch { /* Storage may be disabled. */ }
  }, [id]);
  return [mode, change] as const;
}
// 独立窗口需要自己的样式副本和资源基准，挂载期间持续同步主窗口样式。
function prepareDocument(child: Window, title: string, editor: boolean) {
  const target = child.document;
  target.title = title; target.documentElement.lang = document.documentElement.lang || 'zh-CN';
  target.documentElement.className = document.documentElement.className;
  const copyAppearance = () => {
    for (const name of ['data-client-ui', 'data-client-mode', 'data-client-theme', 'data-client-navigation', 'data-client-controls']) {
      const value = document.documentElement.getAttribute(name);
      if (value) target.documentElement.setAttribute(name, value); else target.documentElement.removeAttribute(name);
    }
    for (const name of [...target.documentElement.style, ...document.documentElement.style].filter(name => name.startsWith('--client-'))) {
      target.documentElement.style.setProperty(name, document.documentElement.style.getPropertyValue(name));
    }
  };
  copyAppearance();
  target.body.className = `${document.body.className} studio-tool-popup${editor ? ' canvas-editor' : ''}`;
  const base = target.createElement('base'); base.href = document.baseURI; target.head.append(base);
  const viewport = target.createElement('meta'); viewport.name = 'viewport'; viewport.content = 'width=device-width,initial-scale=1'; target.head.append(viewport);
  const copies = new Map<Element, Node>();
  function copyStyles() {
    const styles = [...document.head.querySelectorAll('link[rel="stylesheet"],style')];
    for (const [source, clone] of copies) if (!styles.includes(source)) { clone.parentNode?.removeChild(clone); copies.delete(source); }
    for (const source of styles) { const old = copies.get(source), copy = source.cloneNode(true); if (old) old.parentNode?.replaceChild(copy, old); else target.head.append(copy); copies.set(source, copy); }
  }
  copyStyles();
  const observer = new MutationObserver(copyStyles);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'media'] });
  const appearanceObserver = new MutationObserver(copyAppearance);
  appearanceObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-client-ui', 'data-client-mode', 'data-client-theme', 'data-client-navigation', 'data-client-controls', 'style'] });
  return () => { observer.disconnect(); appearanceObserver.disconnect(); };
}
export default function StudioToolPanel({ id, side, mode, title, children, onModeChange, className = '', width }: StudioToolPanelProps) {
  const host = useRef<HTMLDivElement>(null);
  // One permanent portal target is moved between documents, preserving even
  // local child component state while detaching and reattaching the panel.
  const [mount] = useState(() => { const element = document.createElement('div'); element.className = 'studio-tool-portal-root'; return element; });
  const [actualMode, setActualMode] = useState(mode), [message, setMessage] = useState('');
  const [floating, setFloating] = useState<FloatingPosition | null>(() => savedPosition(id));
  const position = useRef(floating), drag = useRef<{ pointer: number; x: number; y: number; base: FloatingPosition } | null>(null);
  const [dragging, setDragging] = useState(false);
  const updatePosition = useCallback((next: FloatingPosition) => {
    position.current = next;
    setFloating(previous => previous && previous.x === next.x && previous.y === next.y && previous.height === next.height && previous.maxWidth === next.maxWidth ? previous : next);
  }, []);
  const callback = useRef(onModeChange); callback.current = onModeChange;
  const change = useCallback((next: StudioToolMode) => { setActualMode(next); callback.current?.(next); setMessage(''); }, []);
  useEffect(() => setActualMode(mode), [mode]);
  useLayoutEffect(() => {
    if (actualMode !== 'floating' || !host.current) { drag.current = null; setDragging(false); return; }
    const element = host.current, keepVisible = () => updatePosition(clampFloating(element, position.current));
    keepVisible();
    const observer = new ResizeObserver(keepVisible);
    observer.observe(element.closest('.canvas-workbench') || element.offsetParent || element.parentElement || document.documentElement);
    observer.observe(element);
    window.addEventListener('resize', keepVisible); window.addEventListener('scroll', keepVisible, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', keepVisible); window.removeEventListener('scroll', keepVisible, true); drag.current = null; };
  }, [actualMode, id, width, updatePosition]);
  function dragStart(event: ReactPointerEvent<HTMLElement>) {
    if (actualMode !== 'floating' || event.button !== 0 || !host.current || (event.target as HTMLElement).closest('button,select,input,textarea,a,[data-no-drag]')) return;
    event.preventDefault(); event.stopPropagation();
    const base = clampFloating(host.current, position.current);
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, base };
    event.currentTarget.setPointerCapture(event.pointerId); updatePosition(base); setDragging(true);
  }
  function dragMove(event: ReactPointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId || !host.current) return;
    event.preventDefault(); event.stopPropagation();
    updatePosition(clampFloating(host.current, { ...active.base, x: active.base.x + event.clientX - active.x, y: active.base.y + event.clientY - active.y }));
  }
  function dragEnd(event: ReactPointerEvent<HTMLElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null; setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    try { if (position.current) localStorage.setItem(`fluent-studio-tool-position-${id}`, JSON.stringify(position.current)); } catch { /* Storage may be disabled. */ }
  }
  useLayoutEffect(() => {
    if (actualMode !== 'detached') { host.current?.append(mount); return; }
    let popup: Window | null = null, intentional = false, disposeStyles: (() => void) | undefined;
    // 关闭事件和轮询都可能发现窗口已关闭，只回收一次，并将原挂载节点移回主界面。
    const recover = () => { if (intentional) return; intentional = true; host.current?.append(mount); setActualMode('docked'); callback.current?.('docked'); };
    try {
      popup = window.open('about:blank', `studio-tools-${id}-${side}`, `popup=yes,width=${id === 'tools' ? 112 : 340},height=760`);
      if (!popup || popup.closed) throw new Error('blocked');
      disposeStyles = prepareDocument(popup, `Fluent Studio · ${title}`, !!host.current?.closest('.canvas-editor'));
      popup.document.body.append(mount); popup.addEventListener('pagehide', recover); popup.addEventListener('beforeunload', recover);
    } catch { if (popup && !popup.closed) popup.close(); recover(); setMessage('未能打开独立窗口，面板已回到主界面。'); }
    const timer = window.setInterval(() => { if (popup?.closed) recover(); }, 250);
    return () => {
      intentional = true; window.clearInterval(timer); disposeStyles?.();
      if (popup) { popup.removeEventListener('pagehide', recover); popup.removeEventListener('beforeunload', recover); }
      host.current?.append(mount); if (popup && !popup.closed) popup.close();
    };
  }, [actualMode, id, side, mount, title]);
  const style = { '--studio-tool-width': `${width || (id === 'tools' ? 96 : 320)}px` } as CSSProperties;
  const hostStyle: CSSProperties = actualMode === 'floating' && floating ? { ...style, left: floating.x, top: floating.y, right: 'auto', bottom: 'auto', height: floating.height, maxWidth: floating.maxWidth } : style;
  return <div ref={host} className={`studio-tool-host studio-tool-${side} studio-tool-${actualMode} studio-tool-id-${id}${dragging ? ' studio-tool-dragging' : ''} ${className}`} data-tool-id={id} data-mode={actualMode} style={hostStyle}>
    {createPortal(<section className={`studio-tool-panel studio-tool-panel-${id}`} style={style} aria-label={title} data-testid={`studio-tool-${id}`}>
      <header className="studio-tool-header" title={actualMode === 'floating' ? '拖动标题栏调整位置' : undefined} onPointerDown={dragStart} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd} onLostPointerCapture={dragEnd}><strong>{title}</strong><select aria-label={`${title}面板位置`} value={actualMode} onChange={event => change(event.target.value as StudioToolMode)}>
        <option value="docked">内嵌面板</option><option value="floating">界面悬浮</option><option value="detached">独立窗口</option>
      </select>{actualMode !== 'docked' && <button type="button" title="回到主界面" aria-label={`${title}回到主界面`} onClick={() => change('docked')}>↙</button>}</header>
      {message && <p className="studio-tool-message" role="status">{message}</p>}<div className="studio-tool-content">{children}</div>
    </section>, mount)}
  </div>;
}
