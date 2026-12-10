import { Copy, RadioTower, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "../styles/lan-console-entry.css";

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
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  const [status, setStatus] = useState<LanStatus>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const pending = useRef(false);
  const revision = useRef(0);

  useEffect(() => {
    if (!opened) return;
    let active = true;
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
  }, [opened]);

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
  return <>
    <button type="button" className="button secondary" onClick={() => {
      setError(""); setCopied(false); setOpened(true); dialog.current?.showModal();
    }}><RadioTower size={15} />导播随身控制台</button>
    <dialog className="lan-entry-dialog" ref={dialog} aria-labelledby="lan-entry-title" onClose={() => setOpened(false)}>
      <header>
        <span className="lan-entry-icon"><RadioTower size={20} /></span>
        <h2 id="lan-entry-title">导播随身控制台</h2>
        <button type="button" className="lan-entry-close" aria-label="关闭配对窗口" onClick={() => dialog.current?.close()}><X size={19} /></button>
      </header>
      {error && <p className="lan-entry-error" role="alert">{error}</p>}
      {status?.url ? <>
        <p>让手机连接同一局域网，在浏览器打开下方地址，然后输入配对码。</p>
        <label htmlFor="lan-entry-url">手机访问地址</label>
        <div className="lan-entry-row">
          <input id="lan-entry-url" value={status.url} readOnly onFocus={event => event.target.select()} />
          <button type="button" className="button secondary" onClick={() => void copy(status.url!)}><Copy size={15} />{copied ? "已复制" : "复制地址"}</button>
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
        <label htmlFor="lan-entry-address">局域网网卡</label>
        <select id="lan-entry-address" value={address} disabled={!address || busy} onChange={event => setSelected(event.target.value)}>
          {status?.addresses.length ? status.addresses.map(item => <option key={item.address} value={item.address}>{item.name} · {item.address}</option>)
            : <option value="">{status ? "未找到可用的局域网网卡" : "正在查找网卡…"}</option>}
        </select>
        <footer><button type="button" className="button primary" disabled={!address || busy} onClick={() => void run("start")}>
          {busy ? "正在开启…" : "开启随身控制台"}
        </button></footer>
      </>}
    </dialog>
  </>;
}
