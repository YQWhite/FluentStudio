import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CheckCircle2, FolderSearch, HardDrive, RefreshCw, ShieldCheck, X } from "lucide-react";
import "../styles/gsi-install.css";
import { activeModal, useModalSlot } from '../state/modal-queue';

export interface GsiCandidate {
  id: string;
  installDir: string;
  cfgDir: string;
  filePath: string;
  status: "installed" | "missing" | "stale" | "unreadable";
  writable: boolean;
  sources: string[];
  reason?: string;
  files?: { name: string; status: "installed" | "missing" | "stale" }[];
}
export interface GsiScan {
  supported: boolean;
  status: GsiCandidate["status"] | "not-found";
  candidates: GsiCandidate[];
  selectedId: string | null;
  promptRequired: boolean;
  issues: string[];
  scannedAt: number;
}
interface InstallResult {
  installed: boolean;
  changed: boolean;
  candidate: GsiCandidate;
  scan: GsiScan;
  backupPath: string | null;
  backups?: { name: string; path: string }[];
  restartRequired: boolean;
}
interface InstallState {
  scan: GsiScan | null;
  selectedId: string | null;
  busy: boolean;
  error: string;
  message: string;
}
let current: InstallState = { scan: null, selectedId: null, busy: false, error: "", message: "" };
let scanning: Promise<void> | null = null;
const listeners = new Set<() => void>();
function update(patch: Partial<InstallState>) {
  current = { ...current, ...patch };
  listeners.forEach((listener) => listener());
}
function receive(scan: GsiScan, message = "") {
  update({ scan, selectedId: scan.selectedId, message });
}
// 安装提示和设置面板共用扫描状态。已有扫描时复用在途请求，扫描与安装操作共用忙碌状态。
async function scanInstallations(preferredId?: string) {
  if (!window.desktop || current.busy) return scanning;
  scanning = (async () => {
    update({ busy: true, error: "", message: "" });
    try { receive(await window.desktop!.invoke("gsi-scan", { preferredId })); }
    catch (error) { update({ error: error instanceof Error ? error.message : "无法检查 CS2 安装目录" }); }
    finally { scanning = null; update({ busy: false }); }
  })();
  return scanning;
}
function useGsiInstallation() {
  const state = useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => current);
  useEffect(() => { if (window.desktop && !current.scan && !current.busy) void scanInstallations(); }, []);
  return state;
}
async function chooseDirectory() {
  if (!window.desktop || current.busy) return;
  update({ busy: true, error: "", message: "" });
  try {
    const result = await window.desktop.invoke("gsi-select-directory");
    if (result && !result.canceled) receive(result.scan || result);
  } catch (error) { update({ error: error instanceof Error ? error.message : "无法选择 CS2 安装目录" }); }
  finally { update({ busy: false }); }
}
// 安装结果携带重新扫描的状态。安装失败时也尝试刷新候选目录，再显示原始安装错误。
async function installSelected() {
  if (!window.desktop || !current.selectedId || current.busy) return;
  update({ busy: true, error: "", message: "" });
  try {
    const result: InstallResult = await window.desktop.invoke("gsi-install", { candidateId: current.selectedId });
    const savedCinematic = result.backups?.some((backup) => backup.name === "cinematic.cfg");
    const backupMessage = savedCinematic ? "原 cinematic.cfg 已在同一目录保存为 .bak 文件。" : result.backups?.length || result.backupPath ? "原配置已备份。" : "";
    receive(result.scan, result.changed ? `GSI 与广播配置已安装并校验。${backupMessage}若 CS2 已启动，请在合适时机重启游戏以加载配置。` : "此目录的 GSI 与广播配置已是最新版本。");
  } catch (error) {
    try { receive(await window.desktop.invoke("gsi-scan")); } catch { }
    update({ error: error instanceof Error ? error.message : "CS2 配置安装失败" });
  }
  finally { update({ busy: false }); }
}
const statusLabels = { installed: "已安装", missing: "尚未安装", stale: "需要更新", unreadable: "需要检查权限" };

export function GsiInstallationPanel({
  compact = false, gameConnected, autoInstalling = false, autoScan, replay = gameConnected !== undefined,
}: { compact?: boolean; gameConnected?: boolean; autoInstalling?: boolean; autoScan?: GsiScan; replay?: boolean }) {
  const state = useGsiInstallation();
  const selected = state.scan?.candidates.find((candidate) => candidate.id === state.selectedId);
  useEffect(() => {
    if (!state.busy && autoScan && autoScan.scannedAt > (state.scan?.scannedAt ?? 0)) receive(autoScan);
  }, [autoScan, state.busy, state.scan?.scannedAt]);
  const busy = state.busy || autoInstalling;
  if (!window.desktop) return <div className="gsi-install-note">自动查找与安装配置需要从 Fluent Studio 桌面程序打开。也可使用下方按钮手动导出。</div>;
  return <section className={`gsi-install-panel${compact ? " compact" : ""}`} aria-label="CS2 GSI 配置安装">
    <div className="gsi-install-heading">
      <span className={`gsi-install-symbol${selected?.status === "installed" ? " ready" : ""}`}><HardDrive size={20} /></span>
      <div><strong>{autoInstalling ? "正在检查 CS2 配置…" : selected?.status === "installed" ? "当前程序的 GSI 配置已安装" : state.busy && !state.scan ? "正在查找 Steam 与 CS2…" : "CS2 GSI 与广播配置"}</strong></div>
    </div>
    {state.scan?.supported === false && <p className="gsi-install-note">自动检测适用于 Windows 桌面客户端。</p>}
    {!!state.scan?.candidates.length && <label className="gsi-directory-label">CS2 安装目录
      <select aria-label="CS2 安装目录" value={state.selectedId || ""} disabled={busy} onChange={(event) => void scanInstallations(event.target.value)}>
        {!state.selectedId && <option value="" disabled>选择可用的 CS2 安装目录</option>}
        {state.scan.candidates.map((candidate) => <option value={candidate.id} key={candidate.id}>{candidate.installDir} · {statusLabels[candidate.status]}</option>)}
      </select>
    </label>}
    {selected ? <div className="gsi-target">
      <span className={`gsi-state ${selected.status}`}><i />{statusLabels[selected.status]}</span>
      <code>{selected.files ? selected.cfgDir : selected.filePath}</code>
      {!!selected.files?.length && <ul className="gsi-managed-files" aria-label="配置文件状态">
        {selected.files.map((file) => <li key={file.name}><code>{file.name}</code><span className={`gsi-state ${file.status}`}><i />{statusLabels[file.status]}</span></li>)}
      </ul>}
      {selected.reason && <p>{selected.reason}</p>}
      {selected.sources.length > 0 && !compact && <small>发现来源：{selected.sources.join(" / ")}</small>}
    </div> : state.scan && <div className="gsi-install-empty"><FolderSearch size={22} /><div><strong>{state.scan.candidates.length ? "此前选择的 CS2 安装不可用" : "尚未找到可验证的 CS2 安装"}</strong><p>可手动选择 CS2 安装目录，或其中的 game / csgo / cfg 文件夹。暂时离线的游戏分区可连接后重新扫描。</p></div></div>}
    {gameConnected !== undefined && <div className="gsi-target" role="status">
      <span className={`gsi-state${gameConnected ? " installed" : ""}`}><i />{gameConnected ? "已收到 CS2 游戏数据" : "等待 CS2 游戏数据"}</span>
      {!gameConnected && selected?.status === "installed" && <p>配置已校验。如果 CS2 在安装前就已启动，请重启游戏并进入 GOTV 2 流观战。</p>}
    </div>}
    <div className="gsi-install-actions">
      <button type="button" className="button secondary" onClick={() => void scanInstallations()} disabled={busy}><RefreshCw size={14} className={busy ? "gsi-scanning" : ""} />重新扫描</button>
      <button type="button" className="button secondary" onClick={() => void chooseDirectory()} disabled={busy}><FolderSearch size={14} />手动选择目录</button>
      <button type="button" className="button primary" onClick={() => void installSelected()} disabled={busy || !selected?.writable || selected.status === "installed"}>
        <ShieldCheck size={15} />{busy ? "处理中…" : selected?.status === "stale" ? "更新 CS2 配置" : "安装 CS2 配置"}
      </button>
    </div>
    {state.error && <p className="gsi-install-error" role="alert">{state.error}</p>}
    {state.message && <div className="gsi-install-success" role="status"><CheckCircle2 size={17} /><p>{state.message}</p></div>}
    {!!state.scan?.issues.length && !compact && <details className="gsi-scan-details"><summary>查看扫描说明</summary>{state.scan.issues.map((issue) => <p key={issue}>{issue}</p>)}</details>}
    {!compact && <p className="gsi-install-note">本地连接配置为 <code>{replay ? "gamestate_integration_fluent_replay.cfg" : "gamestate_integration_fluent.cfg"}</code>。更新时，已有的旧配置会在原目录中备份。</p>}
  </section>;
}

export function GsiInstallPrompt({ replay = false, observerAccount }: { replay?: boolean; observerAccount?: string }) {
  const state = useGsiInstallation();
  const [dismissed, setDismissed] = useState(false);
  const [presented, setPresented] = useState(false);
  const lastObserverAccount = useRef(observerAccount);
  useEffect(() => {
    if (lastObserverAccount.current === observerAccount || state.busy) return;
    lastObserverAccount.current = observerAccount;
    setDismissed(false);
    setPresented(false);
    void scanInstallations(state.selectedId ?? undefined);
  }, [observerAccount, state.busy, state.selectedId]);
  const selected = state.scan?.candidates.find((candidate) => candidate.id === state.selectedId);
  const migration = selected?.status === "stale" && selected.files?.some((file) => !file.name.startsWith("gamestate_integration_") && file.status !== "installed");
  const migrationVersion = selected?.files?.some(file => file.name === 'fluent_observer_hlae.mjs' && file.status !== 'installed') ? 'observer-v2' : 'broadcast-v2';
  const dismissalKey = migration ? `fluent:gsi-${migrationVersion}:${replay ? "replay" : "main"}:${selected?.id}` : null;
  let deferred = false;
  try { deferred = !!dismissalKey && window.localStorage.getItem(dismissalKey) === "deferred"; } catch { }
  // 迁移提示按迁移版本、设备角色和安装目录记住延期选择，普通安装提示仅在当前组件内关闭。
  const dismiss = () => {
    if (dismissalKey) {
      try { window.localStorage.setItem(dismissalKey, "deferred"); } catch { }
    }
    setDismissed(true);
  };
  const requested = !!window.desktop && !dismissed && !!state.scan?.supported
    && ((state.scan.promptRequired && !deferred) || (presented && !!state.message));
  const visible = useModalSlot('gsi-install', requested, 20);
  useEffect(() => { if (visible) setPresented(true); }, [visible]);
  useEffect(() => {
    if (!visible) return;
    const dialog = document.querySelector<HTMLElement>('.gsi-prompt-dialog'), previous = document.activeElement as HTMLElement | null;
    const controls = () => [...(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)') || [])];
    controls()[0]?.focus();
    const key = (event: KeyboardEvent) => {
      event.stopImmediatePropagation();
      if (event.key === 'Escape') { event.preventDefault(); if (!current.busy) dismiss(); }
      if (event.key === 'Tab') {
        const items = controls(), index = items.indexOf(document.activeElement as HTMLElement);
        if (!items.length || index < 0 || event.shiftKey && index === 0 || !event.shiftKey && index === items.length - 1) { event.preventDefault(); items[event.shiftKey ? items.length - 1 : 0]?.focus(); }
      }
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); if (!activeModal() && previous?.isConnected) previous.focus(); };
  }, [visible, dismissalKey]);
  if (!visible) return null;
  return <div className="gsi-prompt-backdrop" data-testid="gsi-install-prompt">
    <section className="gsi-prompt-dialog" role="dialog" aria-modal="true" aria-labelledby="gsi-prompt-title">
      <button type="button" className="gsi-prompt-close" aria-label="关闭 GSI 安装提示" disabled={state.busy} onClick={dismiss}><X size={19} /></button>
      <h2 id="gsi-prompt-title">{state.message ? "CS2 配置已就绪" : selected?.status === "stale" ? "需要更新 CS2 配置" : "准备好接收比赛数据"}</h2>
      <p className="gsi-prompt-intro">{state.message ? "本机连接和广播文件已校验。" : selected?.status === "stale" ? "所选 CS2 目录缺少新的广播文件，或现有配置需要更新。更新会备份被替换的文件。也可稍后到「连接与设置」完成。" : "在所选 CS2 目录安装本机连接与广播文件。也可稍后到「连接与设置」安装。"}</p>
      <GsiInstallationPanel compact replay={replay} />
      <div className="gsi-prompt-footer"><button type="button" className="button secondary" disabled={state.busy} onClick={dismiss}>{state.scan?.promptRequired ? (migration ? "稍后配置" : "稍后安装") : "完成"}</button></div>
    </section>
  </div>;
}
