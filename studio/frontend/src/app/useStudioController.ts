import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { api, patchSettings, useConnection, useSettings, useStatus } from '../state/store';
import type { DesktopState } from '../types';
import type { PanelContext, Tab } from '../studio/types';
import { readPage } from './navigation';
import { saveErrorNotified, setInputSaveCloudEnabled, trackInputSave } from '../design/save-feedback';
import { receiveAccount, useAccount } from '../state/account';
import { errorText } from '../i18n/runtime';

type LocalDesktop = DesktopState & { observerHud?: boolean; restoringLegacy?: boolean };
type DirtyKind = 'canvas' | 'library' | 'customization' | 'rosterA' | 'rosterB';
const draftLabels: Record<DirtyKind, string> = { canvas: '画布', library: '选手池', customization: '素材与布局', rosterA: 'A 队阵容', rosterB: 'B 队阵容' };
const draftPages: Record<DirtyKind, Tab> = { canvas: 'canvas', library: 'match', customization: 'customize', rosterA: 'match', rosterB: 'match' };

export function useStudioController({ replay = false }: { replay?: boolean } = {}) {
  const settings = useSettings(), status = useStatus(), connection = useConnection();
  const account = useAccount();
  const [tab, updateTab] = useState<Tab>(() => replay ? readPage() === 'setup' ? 'setup' : 'replay' : readPage());
  const tabRef = useRef(tab); tabRef.current = tab;
  const pageTransition = useRef<ViewTransition | null>(null), navigationVersion = useRef(0);
  useEffect(() => () => pageTransition.current?.skipTransition(), []);
  const [desktop, setDesktop] = useState<LocalDesktop>({ overlay: false, displays: [], shortcuts: false });
  const workspaceId = desktop.workspace?.active ? desktop.workspace.workspace?.id : undefined;
  const cloudEnabled = !!account?.user && !!(workspaceId ? desktop.workspaceSync?.enabled : desktop.cloudSync?.enabled);
  useEffect(() => { setInputSaveCloudEnabled(cloudEnabled, workspaceId ? 'workspace' : 'personal', `${account?.user?.id || ''}:${workspaceId || ''}`); }, [cloudEnabled, account?.user?.id, workspaceId]);
  const [pending, setPending] = useState(0), [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [scenario, setScenario] = useState('normal');
  const [dirty, setDirty] = useState<Partial<Record<DirtyKind, boolean>>>({});
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const customizationTarget = useRef<Record<string, unknown> | null>(null);
  const importedScheme = useRef<any>(null);
  useEffect(() => {
    let active = true;
    let previous = false;
    const receive = (state: LocalDesktop) => {
      if (!active) return;
      if (!!state.restoringLegacy !== previous) {
        previous = !!state.restoringLegacy;
        if (previous) toast.loading('正在恢复旧版登录和外观', { id: 'legacy-recovery', description: '首次需要下载兼容组件，请保持客户端开启。' });
        else toast.dismiss('legacy-recovery');
      }
      setDesktop(state); if (state.account) receiveAccount(state.account); };
    window.desktop?.invoke('state').then(receive).catch(error => toast.error(error.message));
    const unsubscribe = window.desktop?.onState(receive);
    return () => { active = false; unsubscribe?.(); };
  }, []);
  useEffect(() => {
    const names = ['canvas', 'library', 'customization'] as const;
    const handlers = names.map(name => {
      const eventName = `fluent-${name}-dirty`;
      const handler = (event: Event) => setDirty(current => ({ ...current, [name]: !!(event as CustomEvent).detail }));
      window.addEventListener(eventName, handler);
      return () => window.removeEventListener(eventName, handler);
    });
    const roster = (event: Event) => { const { slot, dirty } = (event as CustomEvent).detail; setDirty(current => ({ ...current, [`roster${slot}`]: !!dirty })); };
    const unload = (event: BeforeUnloadEvent) => { if (Object.values(dirtyRef.current).some(Boolean)) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('fluent-roster-dirty', roster); window.addEventListener('beforeunload', unload);
    return () => { handlers.forEach(close => close()); window.removeEventListener('fluent-roster-dirty', roster); window.removeEventListener('beforeunload', unload); };
  }, []);
  const navigate = useCallback((next: SetStateAction<Tab>) => {
    const value = typeof next === 'function' ? next(tabRef.current) : next;
    if (replay && value !== 'replay' && value !== 'setup') return;
    const unsaved = (Object.keys(dirtyRef.current) as DirtyKind[]).find(kind => dirtyRef.current[kind] && draftPages[kind] !== value);
    if (unsaved) { toast.warning(`${draftLabels[unsaved]}有未保存修改`, { description: '请先保存或取消修改，再离开当前页面。' }); return; }
    pageTransition.current?.skipTransition();
    const version = ++navigationVersion.current;
    const commit = () => {
      if (version !== navigationVersion.current) return;
      updateTab(value);
      if (location.hash !== `#/${value}`) history.pushState(null, '', `#/${value}`);
    };
    const animate = value !== tabRef.current && typeof document.startViewTransition === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches && !document.querySelector('[role="dialog"]');
    if (!animate) { commit(); return; }
    const transition = document.startViewTransition(() => { flushSync(commit); });
    pageTransition.current = transition;
    void transition.ready.catch(() => {});
    const clear = () => { if (pageTransition.current === transition) pageTransition.current = null; };
    void transition.finished.then(clear, clear);
  }, [replay]);
  useEffect(() => { const change = () => { navigate(readPage()); if (Object.values(dirtyRef.current).some(Boolean)) history.replaceState(null, '', `#/${tabRef.current}`); }; window.addEventListener('popstate', change); return () => window.removeEventListener('popstate', change); }, [navigate]);
  useEffect(() => {
    const customize = (event: Event) => { customizationTarget.current = (event as CustomEvent).detail || {}; navigate('customize'); if (tabRef.current === 'customize') window.dispatchEvent(new CustomEvent('fluent-customization-target', { detail: customizationTarget.current })); };
    const ready = () => { if (customizationTarget.current) { window.dispatchEvent(new CustomEvent('fluent-customization-target', { detail: customizationTarget.current })); customizationTarget.current = null; } };
    const canvas = () => { if (importedScheme.current) { window.dispatchEvent(new CustomEvent('fluent-open-ui-scheme', { detail: importedScheme.current })); importedScheme.current = null; } };
    window.addEventListener('fluent-open-customization', customize); window.addEventListener('fluent-customization-ready', ready); window.addEventListener('fluent-canvas-ready', canvas);
    return () => { window.removeEventListener('fluent-open-customization', customize); window.removeEventListener('fluent-customization-ready', ready); window.removeEventListener('fluent-canvas-ready', canvas); };
  }, [navigate]);
  const run = useCallback(async (action: () => Promise<unknown>, success?: string) => {
    setPending(count => count + 1);
    try { await action(); if (success) toast.success(success); }
    catch (error) { if (!saveErrorNotified(error)) toast.error(errorText(error, '操作失败，请重试。')); }
    finally { setPending(count => count - 1); }
  }, []);
  const save = useCallback((patch: unknown) => { void run(() => patchSettings(patch)); }, [run]);
  const copy = useCallback((text: string) => { void run(() => navigator.clipboard.writeText(text), '已复制到剪贴板'); }, [run]);
  const open = useCallback((value: string) => window.desktop ? window.desktop.invoke('open-url', value) : Promise.resolve(window.open(value, '_blank', 'noopener')), []);
  const toggleOverlay = useCallback(() => { void run(async () => {
    if (window.desktop?.kind === 'browser-preview') {
      setDesktop(current => ({ ...current, overlay: !current.overlay }));
      toast.info('仅切换网页预览状态；桌面屏幕遮罩需要桌面客户端。');
      return;
    }
    setDesktop(await window.desktop!.invoke('toggle-overlay'));
  }); }, [run]);
  const download = useCallback(() => { void run(() => window.desktop!.invoke('export-gsi')); }, [run]);
  const setMode = useCallback((mode: 'live' | 'demo') => { void run(() => api('mode', 'POST', { mode })); }, [run]);
  const context = useMemo<Omit<PanelContext, 'match'>>(() => ({ settings, status, connection, desktop, scenario, save, run, copy, setMode, toggleOverlay, download, setScenario, setTab: navigate, url: `${location.origin}/overlay`, port: status.gsiPort, open }), [settings, status, connection, desktop, scenario, save, run, copy, setMode, toggleOverlay, download, navigate, open]);
  const runWorkspace = async (action: string, payload?: unknown, notice?: string) => {
    setWorkspaceBusy(true);
    try { const result = await trackInputSave('PATCH', () => window.desktop!.invoke(action, payload)); if (action.includes('sync-now') && result?.phase !== 'synced') throw new Error(result?.error || '同步未完成'); if (notice) toast.success(notice); return true; }
    catch (error) { if (!saveErrorNotified(error)) toast.error(error instanceof Error ? error.message : '团队操作失败'); return false; }
    finally { setWorkspaceBusy(false); }
  };
  return { tab, replay, desktop, context, navigate, run, busy: pending > 0, workspaceBusy, runWorkspace, hasDraft: Object.values(dirty).some(Boolean), draftBlocked: () => Object.values(dirtyRef.current).some(Boolean),
    onImported(collection: any) { importedScheme.current = collection; navigate('canvas'); if (tabRef.current === 'canvas') window.dispatchEvent(new CustomEvent('fluent-open-ui-scheme', { detail: collection })); toast.success('已导入 UI 方案'); },
    async toggleObserverHud() { setDesktop(await window.desktop!.invoke('toggle-observer-hud')); },
  };
}
export type StudioController = ReturnType<typeof useStudioController>;
