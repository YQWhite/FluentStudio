import { Input } from '@/components/ui/input';
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CheckCircle2, Download, Play, RefreshCw, ShieldCheck, X } from "lucide-react";
import { useModalSlot } from "../state/modal-queue";
import "../styles/gsi-install.css";
import "../styles/hlae-setup.css";
import { trackInputSave } from '../design/save-feedback';

type HlaeAction = "status" | "install" | "launch" | "save-options";
interface HlaeStatus {
  supported: boolean;
  version: string;
  installation: "missing" | "repair" | "installed";
  fixedOptions: string;
  extraOptions: string;
  launched?: boolean;
}
interface HlaeState {
  status: HlaeStatus | null;
  operation: HlaeAction | null;
  error: string;
  message: string;
}

let state: HlaeState = { status: null, operation: null, error: "", message: "" };
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(patch: Partial<HlaeState>) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

// 快捷入口和设置面板共用操作状态，同一时间只执行一个桌面操作。启动失败时重新读取安装状态。
async function run(action: HlaeAction, extraOptions?: string) {
  if (!window.desktop || state.operation) return;
  update({ operation: action, error: "", message: "" });
  try {
    const status: HlaeStatus = await trackInputSave(action === 'status' ? 'GET' : 'PATCH', () => window.desktop!.invoke("hlae", { action, extraOptions }));
    const message = status.launched
      ? "HLAE 已发出 CS2 启动请求。请在游戏中进入观战或打开录像。"
      : action === "install" ? "HLAE 已安装并校验。"
      : action === "save-options" ? "已保存本机附加启动项。" : "";
    update({ status, message });
    return status;
  } catch (error) {
    if (action === "launch") {
      try { update({ status: await window.desktop.invoke("hlae", { action: "status" }) }); }
      catch {}
    }
    const details = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "";
    update({ error: details || "HLAE 操作失败，请重试。" });
  } finally {
    update({ operation: null });
  }
}

function useHlae() {
  const current = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (window.desktop && !state.status && !state.operation) void run("status");
  }, []);
  return current;
}

const labels = { missing: "尚未安装", repair: "需要修复", installed: "已安装并校验" };

export function HlaeQuickLaunch({ openSetup, notify }: { openSetup: () => void; notify: (message: string) => void }) {
  const { status, operation } = useHlae();
  if (!window.desktop || status?.supported === false) return null;

  async function launch() {
    if (window.desktop?.kind === "browser-preview") {
      notify("网页工作区仅供界面预览；启动 CS2 需要桌面客户端。HLAE 启动配置位于软件设置。" );
      return;
    }
    const current = status ?? await run("status");
    if (!current?.supported) {
      if (state.error) notify(state.error);
      return;
    }
    if (current.installation !== "installed") {
      openSetup();
      notify(`HLAE ${labels[current.installation]}，请在「连接与设置」完成配置。`);
      return;
    }
    await run("launch");
    notify(state.error || state.message);
  }

  return <button type="button" className="button primary hlae-quick-launch" data-tour="launch-cs2-observer" disabled={!!operation} onClick={() => void launch()}>
    {operation === "launch" ? <RefreshCw size={16} className="gsi-scanning" /> : <Play size={16} />}
    {operation === "launch" ? "正在启动 CS2…" : "一键启动 CS2 观战"}
  </button>;
}

export function HlaeSetupPanel({ compact = false }: { compact?: boolean }) {
  const { status, operation, error, message } = useHlae();
  const [draft, setDraft] = useState<string | null>(null);
  const installed = status?.installation === "installed";
  const supported = !!window.desktop && status?.supported !== false;
  const saved = status?.extraOptions ?? "";
  const unsaved = draft !== null && draft.trim() !== saved;
  async function save() {
    if (await run("save-options", draft ?? saved)) setDraft(null);
  }
  return <section className={`gsi-install-panel${compact ? " compact" : ""}`} aria-label="HLAE 观战启动" aria-busy={!!operation}>
    <div className="gsi-install-heading">
      <span className={`gsi-install-symbol${installed ? " ready" : ""}`}><ShieldCheck size={20} /></span>
      <div>
        <strong>HLAE 观战启动</strong>
        {status?.supported && <p>v{status.version} · {labels[status.installation]}</p>}
      </div>
    </div>
    {!supported ? <p className="gsi-install-note">HLAE 安装与启动适用于 Windows 桌面客户端。</p> : <>
      <p className="hlae-setup-description">启动前请打开 Steam 并完成 CS2 GSI 与广播配置。CS2 将以 -insecure 启动，用于观战和录像回放。</p>
      {!compact && status?.fixedOptions && <form className="hlae-options" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div className="hlae-fixed-options"><span>固定启动项</span><code>{status.fixedOptions}</code></div>
        <label>附加启动项
          <Input value={draft ?? saved} onChange={event => setDraft(event.target.value)}
            placeholder="例如 -console -windowed -w 1920 -h 1080" maxLength={1024}
            spellCheck={false} autoComplete="off" disabled={!!operation} />
        </label>
        <div className="hlae-options-footer">
          <span>{unsaved ? "保存后应用于下次一键启动。" : "可留空，保存后随完整配置同步。"}</span>
          <button type="submit" className="button secondary" disabled={!unsaved || !!operation}>
            {operation === "save-options" ? "正在保存…" : "保存启动项"}
          </button>
        </div>
      </form>}
      <div className="gsi-install-actions">
        <button type="button" className="button secondary" onClick={() => void run("status")} disabled={!!operation}>
          <RefreshCw size={14} className={operation === "status" ? "gsi-scanning" : ""} />{operation === "status" ? "正在校验…" : "检查安装"}
        </button>
        {status && (installed
          ? <button type="button" className="button primary" onClick={() => void run("launch")} disabled={!!operation || unsaved}><Play size={15} />{operation === "launch" ? "正在启动…" : "一键启动 CS2 观战"}</button>
          : <button type="button" className="button primary" onClick={() => void run("install")} disabled={!!operation}><Download size={15} />{operation === "install" ? "正在下载并校验…" : status.installation === "repair" ? "修复 HLAE" : "安装 HLAE"}</button>)}
      </div>
    </>}
    {error && <p className="gsi-install-error" role="alert">{error}</p>}
    {message && <div className="gsi-install-success" role="status"><CheckCircle2 size={17} /><p>{message}</p></div>}
  </section>;
}

// 仅首次取得安装状态时决定是否提示，让用户在安装成功后仍能看到结果并主动关闭。
export function HlaeStartupPrompt() {
  const { status } = useHlae();
  const [offerSetup, setOfferSetup] = useState<boolean | null>(null);
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem('fluent.hlae.prompt.dismissed') === '1');
  function dismiss() { sessionStorage.setItem('fluent.hlae.prompt.dismissed', '1'); setDismissed(true); }
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (status && offerSetup === null) setOfferSetup(status.supported && status.installation !== "installed");
  }, [status, offerSetup]);
  const visible = useModalSlot("hlae-setup", offerSetup === true && !dismissed, 25);
  useEffect(() => {
    if (!visible || !dialog.current) return;
    const element = dialog.current;
    element.showModal();
    return () => { element.close(); };
  }, [visible]);
  if (!visible) return null;
  return <dialog ref={dialog} className="gsi-prompt-dialog hlae-prompt" aria-labelledby="hlae-prompt-title" data-testid="hlae-setup-prompt" onCancel={dismiss}>
    <button type="button" className="gsi-prompt-close" aria-label="关闭 HLAE 安装提示" onClick={dismiss}><X size={19} /></button>
    <h2 id="hlae-prompt-title">安装 CS2 观战工具</h2>
    <p className="gsi-prompt-intro">安装 HLAE 后，可从 Fluent Studio 启动 CS2 并自动加载广播配置。也可以稍后在「连接与设置」安装。</p>
    <HlaeSetupPanel compact />
    <div className="gsi-prompt-footer"><button type="button" className="button secondary" onClick={dismiss}>{status?.installation === "installed" ? "完成" : "稍后安装"}</button></div>
  </dialog>;
}
