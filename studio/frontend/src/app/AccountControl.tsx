import { Input } from '@/components/ui/input';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { LogOut, Settings2, UserRound, Users, X } from 'lucide-react';
import { toast } from 'sonner';
import { accountRequest, refreshAccount, useAccount, type AccountUser } from '../state/account';
import { cloudSyncStatus, CloudSyncSettings } from '../components/Account';
import { Badge, Button } from '../design/ui';
import type { DesktopState, WorkspaceProfile } from '../types';
import { usePopoverPresence } from './usePopoverPresence';
import { errorText } from '../i18n/runtime';
import '../design/command-search.css';
import '../design/account-popover.css';

function AccountAvatar({ user, workspace, iconSize = 16 }: { user: AccountUser | null | undefined; workspace?: WorkspaceProfile | null; iconSize?: number }) {
  const [failed, setFailed] = useState('');
  const avatar = workspace ? workspace.avatar : user?.avatar;
  return avatar && failed !== avatar ? <img src={avatar} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(avatar)}/> : workspace ? <Users size={iconSize}/> : user ? user.nickname.slice(0, 1) : <UserRound size={iconSize}/>;
}

export function AccountControl({ desktop, replay = false }: { desktop?: DesktopState; replay?: boolean }) {
  const account = useAccount(), user = account?.user;
  const workspace = !replay && desktop?.workspace?.active ? desktop.workspace.workspace : null;
  const avatarKey = `${workspace?.id || ''}:${workspace ? workspace.avatar || '' : user?.avatar || ''}`;
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const [handoff, setHandoff] = useState<{ code: string; expiresAt: number; copied?: boolean } | null>(null);
  const openRef = useRef(open); openRef.current = open;
  const presence = usePopoverPresence(open);
  const anchor = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), close = useRef<HTMLButtonElement>(null);
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const [bounds, setBounds] = useState({ left: 12, bottom: 12, width: 460, maxHeight: 600, originLeft: 12, originBottom: 12, originWidth: 205, originHeight: 42, originRadius: 7 });
  const [height, setHeight] = useState(370);
  const reducedMotion = useReducedMotion();
  const transition = { duration: reducedMotion ? 0 : 0.5, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] };
  function measure() {
    const group = anchor.current;
    if (!group) return;
    const collapsed = group.closest<HTMLElement>('.nx-app')?.dataset.collapsed === 'true';
    const source = collapsed ? group.querySelector<HTMLElement>('.workspace-icon') || group : group;
    const origin = source.getBoundingClientRect();
    const width = Math.min(460, innerWidth - 24);
    const left = Math.max(12, Math.min(origin.left, innerWidth - width - 12));
    const bottom = Math.max(12, innerHeight - origin.bottom);
    const next = { left, bottom, width, maxHeight: Math.max(80, Math.min(600, innerHeight - bottom - 12)), originLeft: origin.left, originBottom: innerHeight - origin.bottom, originWidth: origin.width, originHeight: origin.height, originRadius: collapsed ? parseFloat(getComputedStyle(source).borderTopLeftRadius) || 7 : 7 };
    setBounds(previous => Object.entries(next).every(([key, value]) => previous[key as keyof typeof next] === value) ? previous : next);
  }
  function changeOpen(next: boolean) { if (next) measure(); setOpen(next); }
  useEffect(() => { const show = () => changeOpen(true); window.addEventListener('fluent-account-open', show); return () => window.removeEventListener('fluent-account-open', show); }, []);
  useEffect(() => { if (open) void accountRequest('refresh').catch(() => {}); }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    measure();
    const observer = new ResizeObserver(measure);
    if (anchor.current) observer.observe(anchor.current);
    const icon = anchor.current?.querySelector('.workspace-icon');
    if (icon) observer.observe(icon);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !inner.current) return;
    const element = inner.current;
    const measure = () => setHeight(Math.min(bounds.maxHeight, element.getBoundingClientRect().height + 2));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, bounds.maxHeight]);
  async function run(action: () => Promise<unknown>) { setBusy(true); try { await action(); } catch (error) { toast.error(errorText(error, '账户操作失败')); } finally { setBusy(false); } }
  useEffect(() => {
    if (!open && handoff) { setHandoff(null); void window.desktop?.invoke('sso-cancel').catch(() => {}); return; }
    if (!handoff) return;
    let cancelled = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        if (performance.now() >= handoff.expiresAt) throw new Error('登录确认码已过期');
        const result = await window.desktop!.invoke('sso-poll');
        if (cancelled) return;
        if (result.pending) timer = setTimeout(poll, 2500);
        else { await refreshAccount(); if (!cancelled) { setHandoff(null); toast.success('已登录'); } }
      } catch (error) { if (!cancelled) { setHandoff(null); toast.error(error instanceof Error ? error.message : '登录失败'); } }
    };
    timer = setTimeout(poll, 1000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, handoff]);
  function login() {
    if (!window.desktop) { location.assign('https://fluent.shamirocloud.cn/api/auth/sso/start'); return; }
    void run(async () => { const result = await window.desktop!.invoke('sso-begin'); if (openRef.current) setHandoff({ code: result.code, copied: result.copied, expiresAt: performance.now() + result.expiresInMs }); else await window.desktop!.invoke('sso-cancel'); });
  }
  const syncAction = (action: string, payload?: unknown) => void run(async () => {
    const result = await window.desktop!.invoke(action, payload);
    if (['cloud-sync-now', 'cloud-sync-use-cloud', 'cloud-sync-use-local'].includes(action) && result?.phase !== 'synced') throw new Error(result?.error || '同步未完成');
    if (action === 'local-work-copy-import') toast.success('已恢复本地配置');
    else if (action !== 'cloud-sync-set-enabled') toast.success('已同步');
  });
  function show(trigger: HTMLButtonElement) { lastTrigger.current = trigger; changeOpen(true); }
  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <div ref={anchor} className="workspace account-workspace" data-popover-present={presence.present}>
      <button type="button" className="account-identity" aria-label={replay ? '账户与设备' : '账户与云同步'} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'nx-account-panel' : undefined} onClick={event => show(event.currentTarget)}><span className="workspace-icon"><AccountAvatar key={avatarKey} user={user} workspace={workspace}/></span><span className="account-identity-text"><strong>{workspace?.name || user?.nickname || '本地工作区'}</strong><small>{user ? replay ? '击杀回放' : cloudSyncStatus(workspace ? desktop?.workspaceSync : desktop?.cloudSync) : replay ? '未登录' : '未登录 · 云同步关闭'}</small></span></button>
      <button type="button" className="account-settings" aria-label="账户与云同步设置" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'nx-account-panel' : undefined} onClick={event => show(event.currentTarget)}><Settings2 size={14}/></button>
    </div>
    <AnimatePresence initial={false} onExitComplete={presence.onExitComplete}>
      {open && <Dialog.Portal forceMount container={anchor.current?.closest<HTMLElement>('.nx-app')}>
        <m.div className="nx-search-backdrop nx-account-backdrop" aria-hidden initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: reducedMotion ? 0 : 0.18, delay: reducedMotion ? 0 : 0.4 } }} transition={{ duration: reducedMotion ? 0 : 0.18 }} onPointerDown={() => setOpen(false)}/>
        <Dialog.Content forceMount asChild
          onOpenAutoFocus={event => { event.preventDefault(); close.current?.focus({ preventScroll: true }); }}
          onCloseAutoFocus={event => { event.preventDefault(); (lastTrigger.current || anchor.current?.querySelector<HTMLButtonElement>('.account-identity'))?.focus({ preventScroll: true }); }}>
          <m.section id="nx-account-panel" className="nx-search-popover nx-account-popover"
            initial={{ left: bounds.originLeft, bottom: bounds.originBottom, width: bounds.originWidth, height: bounds.originHeight, borderRadius: bounds.originRadius }}
            animate={{ left: bounds.left, bottom: bounds.bottom, width: bounds.width, height, borderRadius: 12 }}
            exit={{ left: bounds.originLeft, bottom: bounds.originBottom, width: bounds.originWidth, height: bounds.originHeight, borderRadius: bounds.originRadius, transition: { ...transition, delay: reducedMotion ? 0 : 0.08 } }} transition={transition}>
            <div ref={inner} className="nx-account-inner" style={{ width: bounds.width - 2, maxHeight: bounds.maxHeight - 2 }}>
              <header className="nx-search-heading nx-account-heading">
                <Dialog.Title asChild><m.h2 initial={false} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reducedMotion ? 0 : 0.1 }}><UserRound size={16}/>{replay ? '账户与设备' : '账户与云同步'}</m.h2></Dialog.Title>
                <Dialog.Close asChild><button ref={close} type="button" className="nx-button nx-button-ghost nx-button-icon" aria-label="关闭账户与云同步"><X size={17}/></button></Dialog.Close>
              </header>
              <div className="nx-account-body">
                <div className="nx-account-profile"><span className="nx-account-avatar"><AccountAvatar key={avatarKey} user={user} workspace={workspace} iconSize={22}/></span><div><strong>{workspace?.name || user?.nickname || '本地工作区'}</strong><small>{workspace ? [user?.nickname, user?.email].filter(Boolean).join(' · ') : user?.email || '未登录'}</small></div><Badge>{workspace ? '团队空间' : user ? '已登录' : '本地'}</Badge></div>
                {!user && <div className="nx-account-login">
                  {handoff && <><p>{handoff.copied ? '确认码已复制，请在浏览器完成登录。' : '请在浏览器输入确认码。'}</p><Input aria-label="登录确认码" readOnly value={handoff.code}/></>}
                  <Button busy={busy} className="nx-full-width" onClick={login}><UserRound size={15}/>{handoff ? '重新登录' : '登录 ShamiroCloud'}</Button>
                </div>}
                {user ? !replay && <CloudSyncSettings state={desktop?.cloudSync} busy={busy} workspacePaused={!!desktop?.workspace?.workspace} action={syncAction}/> : <p className="nx-account-sync-status">{replay ? '请使用与直播主机相同的账号。' : '登录后可同步配置、画布与素材。'}</p>}
                {account?.error && <p role="alert">{account.error}</p>}
              </div>
              <footer className="nx-account-footer">{user && <div className="nx-account-actions"><Button size="small" busy={busy} title="管理账户" onClick={() => void run(() => window.desktop ? window.desktop.invoke('sso-profile') : Promise.resolve(window.open('https://profile.shamirocloud.cn', '_blank', 'noopener')))}><Settings2 size={14}/><span>管理账户</span></Button><Button size="small" busy={busy} title="退出登录" onClick={() => void run(async () => { await accountRequest('logout'); toast.success('已退出登录'); })}><LogOut size={14}/><span>退出登录</span></Button></div>}<Dialog.Description>{replay ? '比赛配置由主机同步。' : '登录用于云同步与团队协作，本地功能无需登录。'}</Dialog.Description></footer>
            </div>
          </m.section>
        </Dialog.Content>
      </Dialog.Portal>}
    </AnimatePresence>
  </Dialog.Root>;
}
