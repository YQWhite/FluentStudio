import { Input } from '@/components/ui/input';
import { Copy, RadioTower, RotateCcw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
import { usePopoverPresence } from '../app/usePopoverPresence';
import "../styles/lan-console-entry.css";
import '../design/command-search.css';

type LanStatus = {
  addresses: { name: string; address: string }[];
  address?: string;
  url?: string;
  code?: string;
  expiresAt?: number;
  devices: number;
};

const call = (action: string, address?: string): Promise<LanStatus> =>
  window.desktop!.invoke("lan-console", { action, address });
const message = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method 'desktop': (?:Error: )?/, "")
  : "操作未完成";

export function LanConsoleEntry() {
  const browserPreview = window.desktop?.kind === "browser-preview";
  const anchor = useRef<HTMLSpanElement>(null), trigger = useRef<HTMLButtonElement>(null), close = useRef<HTMLButtonElement>(null), inner = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const presence = usePopoverPresence(opened), reducedMotion = useReducedMotion();
  const transition = { duration: reducedMotion ? 0 : 0.5, ease: [0.22, 1, 0.36, 1] as [number, number, number, number] };
  const [bounds, setBounds] = useState({ left: 12, top: 90, width: 480, maxHeight: 640, originLeft: 12, originTop: 90, originWidth: 140, originHeight: 37, originRadius: 7 });
  const [height, setHeight] = useState(230);
  const [status, setStatus] = useState<LanStatus>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);

  function measure() {
    const source = trigger.current;
    if (!source) return;
    const origin = source.getBoundingClientRect(), width = Math.min(480, innerWidth - 24);
    const top = Math.max(12, Math.min(origin.top, innerHeight - 180));
    const next = {
      left: Math.max(12, Math.min(origin.right - width, innerWidth - width - 12)), top, width,
      maxHeight: Math.max(80, Math.min(640, innerHeight - top - 12)),
      originLeft: origin.left, originTop: origin.top, originWidth: origin.width, originHeight: origin.height,
      originRadius: parseFloat(getComputedStyle(source).borderTopLeftRadius) || 7,
    };
    setBounds(previous => Object.entries(next).every(([key, value]) => previous[key as keyof typeof next] === value) ? previous : next);
  }
  function changeOpen(next: boolean) {
    if (next) { measure(); setError(""); setCopied(false); }
    setOpened(next);
  }
  useLayoutEffect(() => {
    if (!opened) return;
    measure();
    const observer = new ResizeObserver(measure);
    if (anchor.current) observer.observe(anchor.current);
    const main = anchor.current?.closest('main');
    if (main) observer.observe(main);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [opened]);
  useLayoutEffect(() => {
    if (!opened || !inner.current) return;
    const element = inner.current;
    const measureHeight = () => setHeight(Math.min(bounds.maxHeight, element.getBoundingClientRect().height + 2));
    measureHeight();
    const observer = new ResizeObserver(measureHeight);
    observer.observe(element);
    return () => observer.disconnect();
  }, [opened, bounds.maxHeight]);

  useEffect(() => {
    if (!opened) return;
    let active = true;
    if (browserPreview) {
      setStatus(undefined);
      return () => { active = false; };
    }
    // 只应用本轮弹窗内、且仍对应当前操作版本的状态响应，避免旧轮询结果覆盖手动操作。
    const refresh = async () => {
      if (pending.current) return;
      const version = revision.current;
      try {
        const next = await call("status");
        if (active && version === revision.current) setStatus(next);
      } catch (issue) {
        if (active && version === revision.current) setError(message(issue));
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => { active = false; clearInterval(timer); };
  }, [opened, browserPreview]);

  const address = status?.addresses.some(item => item.address === selected) ? selected : status?.addresses[0]?.address || "";
  const run = async (action: string) => {
    if (pending.current) return;
    pending.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      setStatus(await call(action, address));
    } catch (issue) {
      setError(message(issue));
    } finally {
      setBusy(false);
      pending.current = false;
    }
  };
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setError("复制失败，请选中地址手动复制。");
    }
  };
  const minutes = Math.max(0, Math.ceil(((status?.expiresAt ?? 0) - Date.now()) / 60_000));
  return <Dialog.Root open={opened} onOpenChange={changeOpen} modal={false}>
    <span ref={anchor} className="nx-lan-console-anchor">
      <button ref={trigger} type="button" className="button secondary nx-lan-console-trigger" data-popover-present={presence.present}
        aria-haspopup="dialog" aria-expanded={opened} aria-controls={opened ? 'nx-lan-console-panel' : undefined} onClick={() => changeOpen(true)}><RadioTower size={15} />导播随身控制台</button>
    </span>
    <AnimatePresence initial={false} onExitComplete={presence.onExitComplete}>
      {opened && <Dialog.Portal forceMount container={anchor.current?.closest<HTMLElement>('.nx-app')}>
        <Dialog.Content forceMount asChild aria-describedby={undefined}
          onOpenAutoFocus={event => { event.preventDefault(); close.current?.focus({ preventScroll: true }); }}
          onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus({ preventScroll: true }); }}>
          <m.section id="nx-lan-console-panel" className="nx-search-popover nx-lan-console-popover lan-entry-dialog"
            initial={{ left: bounds.originLeft, top: bounds.originTop, width: bounds.originWidth, height: bounds.originHeight, borderRadius: bounds.originRadius }}
            animate={{ left: bounds.left, top: bounds.top, width: bounds.width, height, borderRadius: 12 }}
            exit={{ left: bounds.originLeft, top: bounds.originTop, width: bounds.originWidth, height: bounds.originHeight, borderRadius: bounds.originRadius, transition: { ...transition, delay: reducedMotion ? 0 : 0.08 } }} transition={transition}>
            <div ref={inner} className="nx-lan-console-inner" style={{ width: bounds.width - 2, maxHeight: bounds.maxHeight - 2 }}>
              <header className="nx-search-heading nx-lan-console-heading">
                <Dialog.Title asChild><m.h2 initial={false} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reducedMotion ? 0 : 0.1 }}><RadioTower size={16}/>导播随身控制台</m.h2></Dialog.Title>
                <Dialog.Close asChild><button ref={close} type="button" className="nx-button nx-button-ghost nx-button-icon" aria-label="关闭配对窗口"><X size={17}/></button></Dialog.Close>
              </header>
              <div className="nx-lan-console-body nx-panel-content">
      {browserPreview ? <div className="lan-entry-preview-note" role="status"><RadioTower size={18}/><div><strong>随身控制台入口已就位</strong><p>网页预览暂不支持局域网配对。桌面端可生成配对码并连接手机。</p></div></div> : <>{error && <p className="lan-entry-error" role="alert">{error}</p>}{status?.url ? <>
        <p>让手机连接同一局域网，在浏览器打开下方地址，然后输入配对码。</p>
        <div className="lan-entry-field">
        <label htmlFor="lan-entry-url">手机访问地址</label>
        <div className="lan-entry-row">
          <Input id="lan-entry-url" value={status.url} readOnly onFocus={event => event.target.select()} />
          <button type="button" className="button secondary" onClick={() => void copy(status.url!)}><Copy size={15} />{copied ? "已复制" : "复制地址"}</button>
        </div>
        </div>
        <div className="lan-entry-pair">
          <div><span>一次性配对码</span><strong>{status.code || "······"}</strong>
            <small>{status.code ? `约 ${minutes} 分钟内有效` : "生成新配对码以连接手机"}</small></div>
          <button type="button" className="button secondary" disabled={busy} onClick={() => void run("rotate")}><RotateCcw size={15} />生成新码</button>
        </div>
        <footer><span role="status">已连接 {status.devices} 台设备</span>
          <button type="button" className="button secondary" disabled={busy} onClick={() => void run("stop")}>关闭控制台</button></footer>
      </> : <>
        <p>开启后，已配对的手机可切换播出场景、控制 HUD 图层、管理公告及操作回放。请在可信的局域网使用。</p>
        <div className="lan-entry-field"><label htmlFor="lan-entry-address">局域网网卡</label>
        <select id="lan-entry-address" value={address} disabled={!address || busy} onChange={event => setSelected(event.target.value)}>
          {status?.addresses.length ? status.addresses.map(item => <option key={item.address} value={item.address}>{item.name} · {item.address}</option>)
            : <option value="">{status ? "未找到可用的局域网网卡" : "正在查找网卡…"}</option>}
        </select>
        </div>
        <footer><button type="button" className="button primary" disabled={!address || busy} onClick={() => void run("start")}>
          {busy ? "正在开启…" : "开启随身控制台"}
        </button></footer>
      </>}</>}
              </div>
            </div>
          </m.section>
        </Dialog.Content>
      </Dialog.Portal>}
    </AnimatePresence>
  </Dialog.Root>;
}
