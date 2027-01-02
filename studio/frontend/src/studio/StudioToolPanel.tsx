import { createPortal } from 'react-dom';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { currentClientPreferences, mayMigrateToolPositions, patchClientPreferences, subscribeClientPreferences, type ClientPreferences } from '../state/client-preferences';
import '../styles/studio-tool-panels.css';

export type StudioToolMode = 'docked' | 'floating' | 'detached';
export type StudioToolId = 'tools' | 'inspector';
export type StudioToolPanelProps = { id: StudioToolId; side: 'left' | 'right'; mode: StudioToolMode; title: string; children: ReactNode; onModeChange?: (mode: StudioToolMode) => void; className?: string; width?: number };
const validMode = (value: unknown): value is StudioToolMode => ['docked', 'floating', 'detached'].includes(String(value));
type FloatingPosition = { x: number; y: number; height: number; maxWidth: number };
type RelativePosition = NonNullable<ClientPreferences['toolPositions']>[StudioToolId];
const fraction = (n: number) => Math.min(1, Math.max(0, n));
function savedPosition(id: StudioToolId): FloatingPosition | null {
  try {
    const value = JSON.parse(localStorage.getItem(`fluent-studio-tool-position-${id}`) || 'null');
    return value && ['x', 'y', 'height', 'maxWidth'].every(key => Number.isFinite(value[key]) && Math.abs(value[key]) < 100000) && value.height > 0 && value.maxWidth > 0 ? value : null;
  } catch { return null; }
}
// 浮动坐标相对定位容器存储，拖动和窗口变化时按工作区与视口的交集限制位置。
function floatingLayout(element: HTMLElement, preferred: FloatingPosition | null, relative?: RelativePosition, legacyWidth?: number) {
  const parent = (element.offsetParent as HTMLElement | null) || element.parentElement || document.documentElement;
  const workbench = element.closest<HTMLElement>('.canvas-workbench') || parent;
  const parentRect = parent.getBoundingClientRect(), workRect = workbench.getBoundingClientRect(), rect = element.getBoundingClientRect();
  const originX = parentRect.left + parent.clientLeft - parent.scrollLeft, originY = parentRect.top + parent.clientTop - parent.scrollTop;
  const left = Math.max(0, workRect.left + workbench.clientLeft) + 8, top = Math.max(0, workRect.top + workbench.clientTop) + 8;
  const right = Math.min(window.innerWidth, workRect.right - workbench.clientLeft) - 8, bottom = Math.min(window.innerHeight, workRect.bottom - workbench.clientTop) - 8;
  const maxWidth = Math.max(1, right - left), maxHeight = Math.max(1, bottom - top);
  const desiredHeight = relative ? maxHeight * fraction(relative.height) : preferred?.height || rect.height;
  const height = Math.min(maxHeight, Math.max(112, maxHeight * 0.1, desiredHeight));
  const dx = Math.max(0, maxWidth - (legacyWidth ?? rect.width)), dy = maxHeight - height;
  const minX = left - originX, minY = top - originY;
  const x = relative ? fraction(relative.x) : dx ? fraction(((preferred?.x ?? rect.left - originX) - minX) / dx) : 0;
  const y = relative ? fraction(relative.y) : dy ? fraction(((preferred?.y ?? rect.top - originY) - minY) / dy) : 0;
  return { pixels: { x: minX + x * dx, y: minY + y * dy, height, maxWidth }, relative: { x, y, height: Math.max(0.1, height / maxHeight) } };
}
export function useStudioToolMode(id: StudioToolId, defaultMode: StudioToolMode = 'docked') {
  const preferred = useCallback((value: ClientPreferences) => {
    const next = value.toolModes?.[id];
    return validMode(next) ? next : defaultMode;
  }, [id, defaultMode]);
  const [mode, setMode] = useState<StudioToolMode>(() => {
    const value = currentClientPreferences();
    if (value) return preferred(value);
    if (window.desktop) return defaultMode;
    try { const stored = localStorage.getItem(`fluent-studio-tool-mode-${id}`); return validMode(stored) ? stored : defaultMode; } catch { return defaultMode; }
  });
  useEffect(() => subscribeClientPreferences(value => setMode(preferred(value))), [preferred]);
  const change = useCallback((next: StudioToolMode) => {
    if (!validMode(next)) return;
    setMode(next);
    if (window.desktop) patchClientPreferences({ toolModes: { [id]: next } });
    else try { localStorage.setItem(`fluent-studio-tool-mode-${id}`, next); } catch { /* Storage may be disabled. */ }
  }, [id]);
  return [mode, change] as const;
}
// 独立窗口需要自己的样式副本和资源基准，挂载期间持续同步主窗口样式。
function prepareDocument(child: Window, title: string, editor: boolean) {
  const target = child.document;
  target.title = title;
  const shell = document.querySelector<HTMLElement>('.studio-shell.nx-app');
  const sourceRoot = document.documentElement;
  target.body.className = [document.body.className, 'studio-tool-popup', 'nx-app'].join(' ');
  // Keep the same .nx-app > .canvas-editor selector context as in the main window,
  // without applying the main shell grid or loading another copy of the application.
  const root = target.createElement('div');
  root.className = editor ? 'studio-tool-popup-content canvas-editor' : 'studio-tool-popup-content';
  target.body.append(root);
  const attributes = ['data-client-ui', 'data-client-mode', 'data-client-theme', 'data-client-navigation', 'data-client-controls', 'data-wallpaper'];
  const copied = new Set<string>();
  const themeVariables = [
    '--client-accent', '--client-accent-ink',
    '--client-controls-color', '--client-controls-fill', '--client-controls-text', '--client-controls-text-soft', '--client-controls-muted', '--client-controls-border', '--client-controls-hover', '--client-controls-active-fill', '--client-controls-active-text', '--client-controls-edge', '--client-controls-filter',
    '--client-navigation-color', '--client-navigation-fill', '--client-navigation-text', '--client-navigation-text-soft', '--client-navigation-muted', '--client-navigation-border', '--client-navigation-hover', '--client-navigation-active-fill', '--client-navigation-active-text', '--client-navigation-edge', '--client-navigation-filter',
    '--nx-bg', '--nx-sidebar', '--nx-surface', '--nx-surface-raised', '--nx-field', '--nx-text', '--nx-text-soft', '--nx-muted', '--nx-border', '--nx-border-soft', '--nx-good', '--nx-warning', '--nx-danger', '--nx-shadow',
  ];
  const copyAppearance = () => {
    if (child.closed) return;
    target.documentElement.lang = sourceRoot.lang || 'zh-CN';
    target.documentElement.className = sourceRoot.className;
    for (const name of attributes) {
      const value = shell?.getAttribute(name) ?? sourceRoot.getAttribute(name);
      for (const element of [target.documentElement, target.body]) {
        if (value !== null) element.setAttribute(name, value); else element.removeAttribute(name);
      }
    }
    const next = new Set<string>();
    for (const source of [sourceRoot, shell].filter((element): element is HTMLElement => !!element)) {
      const computed = getComputedStyle(source);
      for (const key of themeVariables) {
        const value = computed.getPropertyValue(key).trim();
        if (!value) continue;
        next.add(key);
        target.documentElement.style.setProperty(key, value);
      }
    }
    for (const element of [sourceRoot, shell]) {
      if (!element) continue;
      for (const key of element.style) {
        if (!key.startsWith('--client-') && !key.startsWith('--nx-')) continue;
        next.add(key);
        target.documentElement.style.setProperty(key, element.style.getPropertyValue(key), element.style.getPropertyPriority(key));
      }
    }
    for (const key of copied) if (!next.has(key)) target.documentElement.style.removeProperty(key);
    copied.clear(); next.forEach(key => copied.add(key));
  };
  copyAppearance();
  const base = target.createElement('base'); base.href = document.baseURI; target.head.append(base);
  const viewport = target.createElement('meta'); viewport.name = 'viewport'; viewport.content = 'width=device-width,initial-scale=1'; target.head.append(viewport);
  // about:blank windows may not be allowed to request loopback stylesheets.
  // Reuse the opener's already loaded CSS, including lazy chunks, in cascade order.
  const copies = new Map<HTMLElement, HTMLElement>();
  function copyStyle(source: HTMLElement) {
    if (source instanceof HTMLLinkElement && source.sheet) {
      try {
        const style = target.createElement('style');
        style.media = source.media;
        style.textContent = Array.from(source.sheet.cssRules, rule => rule.cssText).join('\n');
        return style;
      } catch { /* Cross-origin sheets are not readable through CSSOM. */ }
    }
    return source.cloneNode(true) as HTMLElement;
  }
  function copyStyles(dirty?: Set<Element>) {
    if (child.closed) return;
    const styles = [...document.head.querySelectorAll<HTMLElement>('link[rel="stylesheet"],style')];
    for (const [source, clone] of copies) {
      if (!styles.includes(source)) { clone.remove(); copies.delete(source); }
    }
    let previous: Element = viewport;
    for (const source of styles) {
      let copy = copies.get(source);
      if (!copy || dirty?.has(source)) {
        const next = copyStyle(source);
        copy?.remove();
        copies.set(source, next);
        copy = next;
      }
      if (previous.nextElementSibling !== copy) previous.after(copy);
      previous = copy;
    }
  }
  copyStyles();
  const observer = new MutationObserver(records => {
    const dirty = new Set<Element>();
    for (const { target: node } of records) {
      const style = node instanceof Element ? node : node.parentElement;
      if (style?.matches('style,link[rel="stylesheet"]')) dirty.add(style);
    }
    copyStyles(dirty);
  });
  observer.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'media'] });
  const loaded = (event: Event) => {
    if (event.target instanceof HTMLLinkElement && event.target.rel === 'stylesheet') copyStyles(new Set([event.target]));
  };
  document.head.addEventListener('load', loaded, true);
  const appearanceObserver = new MutationObserver(copyAppearance);
  const watch = { attributes: true, attributeFilter: [...attributes, 'class', 'style', 'lang'] };
  appearanceObserver.observe(sourceRoot, watch);
  if (shell) appearanceObserver.observe(shell, watch);
  return { root, dispose: () => { observer.disconnect(); appearanceObserver.disconnect(); document.head.removeEventListener('load', loaded, true); } };
}
export default function StudioToolPanel({ id, side, mode, title, children, onModeChange, className = '', width }: StudioToolPanelProps) {
  const host = useRef<HTMLDivElement>(null);
  // One permanent portal target is moved between documents, preserving even
  // local child component state while detaching and reattaching the panel.
  const [mount] = useState(() => { const element = document.createElement('div'); element.className = 'studio-tool-portal-root'; return element; });
  const [actualMode, setActualMode] = useState(mode), [message, setMessage] = useState('');
  const [floating, setFloating] = useState<FloatingPosition | null>(() => window.desktop || currentClientPreferences() ? null : savedPosition(id));
  const relative = useRef<RelativePosition>(currentClientPreferences()?.toolPositions?.[id]);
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
    if (!window.desktop || !host.current) return;
    const legacy = savedPosition(id);
    if (!legacy) return;
    const element = host.current;
    const workbench = element.closest<HTMLElement>('.canvas-workbench');
    if (!workbench) return;
    const migrate = () => {
      const prefs = currentClientPreferences();
      if (!prefs || !mayMigrateToolPositions() || prefs.toolPositions?.[id] || !workbench.clientWidth || !workbench.clientHeight) return;
      const key = `fluent-studio-tool-position-migrated-${id}`;
      try {
        if (localStorage.getItem(key) === '1') return;
        localStorage.setItem(key, '1');
      } catch { return; }
      const next = floatingLayout(element, legacy, undefined, width || (id === 'tools' ? 96 : 320)).relative;
      patchClientPreferences({ toolPositions: { [id]: next } });
    };
    let active = true;
    const unsubscribe = subscribeClientPreferences(() => queueMicrotask(() => { if (active) migrate(); }));
    const dispose = () => { active = false; unsubscribe(); };
    if (workbench.clientWidth && workbench.clientHeight) return dispose;
    const observer = new ResizeObserver(() => {
      if (!workbench.clientWidth || !workbench.clientHeight) return;
      observer.disconnect();
      migrate();
    });
    observer.observe(workbench);
    return () => { dispose(); observer.disconnect(); };
  }, [id, width]);
  useLayoutEffect(() => subscribeClientPreferences(value => {
    const next = value.toolPositions?.[id], previous = relative.current;
    if (next?.x === previous?.x && next?.y === previous?.y && next?.height === previous?.height) return;
    relative.current = next;
    drag.current = null;
    setDragging(false);
    if (next && actualMode === 'floating' && host.current) {
      updatePosition(floatingLayout(host.current, null, next).pixels);
    } else {
      position.current = null;
      setFloating(null);
    }
  }), [actualMode, id, updatePosition]);
  useLayoutEffect(() => {
    if (actualMode !== 'floating' || !host.current) { drag.current = null; setDragging(false); return; }
    const element = host.current, keepVisible = () => updatePosition(floatingLayout(element, position.current, drag.current ? undefined : relative.current).pixels);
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
    const base = floatingLayout(host.current, position.current).pixels;
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, base };
    event.currentTarget.setPointerCapture(event.pointerId); updatePosition(base); setDragging(true);
  }
  function dragMove(event: ReactPointerEvent<HTMLElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId || !host.current) return;
    event.preventDefault(); event.stopPropagation();
    updatePosition(floatingLayout(host.current, { ...active.base, x: active.base.x + event.clientX - active.x, y: active.base.y + event.clientY - active.y }).pixels);
  }
  function dragEnd(event: ReactPointerEvent<HTMLElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    const { base } = drag.current;
    drag.current = null; setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!position.current || !host.current) return;
    if (event.type === 'pointercancel') { updatePosition(base); return; }
    if (position.current.x === base.x && position.current.y === base.y) return;
    const next = floatingLayout(host.current, position.current).relative;
    relative.current = next;
    if (window.desktop) patchClientPreferences({ toolPositions: { [id]: next } });
    else try { localStorage.setItem(`fluent-studio-tool-position-${id}`, JSON.stringify(position.current)); } catch { /* Storage may be disabled. */ }
  }
  useLayoutEffect(() => {
    if (actualMode !== 'detached') { host.current?.append(mount); return; }
    let popup: Window | null = null, intentional = false, disposeStyles: (() => void) | undefined;
    // 关闭事件和轮询都可能发现窗口已关闭，只回收一次，并将原挂载节点移回主界面。
    const recover = () => { if (intentional) return; intentional = true; host.current?.append(mount); setActualMode('docked'); callback.current?.('docked'); };
    try {
      popup = window.open('about:blank', `studio-tools-${id}-${side}`, `popup=yes,width=${id === 'tools' ? 112 : 340},height=760`);
      if (!popup || popup.closed) throw new Error('blocked');
      const prepared = prepareDocument(popup, `Fluent Studio · ${title}`, !!host.current?.closest('.canvas-editor'));
      disposeStyles = prepared.dispose;
      prepared.root.append(mount); popup.addEventListener('pagehide', recover); popup.addEventListener('beforeunload', recover);
    } catch {
      // A blocked window is local to this machine. Keep the account preference intact.
      intentional = true;
      if (popup && !popup.closed) popup.close();
      host.current?.append(mount);
      setActualMode('docked');
      setMessage('未能打开独立窗口，面板已回到主界面。');
    }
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
