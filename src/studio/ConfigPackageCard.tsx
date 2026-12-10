import { useRef, useState } from "react";
import { Check, Download, FolderOpen, PackageOpen, ShieldCheck, Upload, Users, X } from "lucide-react";
import { patchSettings } from "../state/store";
import { convertLegacy } from "./controls";
import type { DesktopState } from "../types";

type Notice = { tone: "success" | "error"; text: string } | null;
const fileName = (value?: string) => (value ? value.split(/[\\/]/).pop() : "");

async function browserExport() {
  const response = await fetch("/api/config/export", { cache: "no-store" });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "导出配置失败");
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url; link.download = "FluentStudio-Configuration.fluentconfig"; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function browserImport(file: File) {
  const response = await fetch("/api/config/import", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "导入配置失败");
  return data as { backupName?: string };
}

/** Complete program configuration package (.fluentconfig) — export, import and data folder. */
export default function ConfigPackageCard({ desktop, readOnly = false }: { desktop: DesktopState; readOnly?: boolean }) {
  const [busy, setBusy] = useState<"export" | "import" | "legacy" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const space = desktop.workspace?.workspace;
  const blocked = !!busy || readOnly;
  // 桌面文件对话框取消时返回空提示，仍结束等待并恢复操作按钮。
  async function perform(kind: "export" | "import" | "legacy", action: () => Promise<string | null>) {
    setBusy(kind); setNotice(null);
    try { const text = await action(); if (text) setNotice({ tone: "success", text }); }
    catch (error) { setNotice({ tone: "error", text: error instanceof Error ? error.message : "操作失败" }); }
    finally { setBusy(null); }
  }
  const exportPackage = () => void perform("export", async () => {
    if (!window.desktop) { await browserExport(); return "配置包已开始下载。"; }
    const result = await window.desktop.invoke("config-export");
    return result?.canceled ? null : `完整配置包已导出：${fileName(result?.filePath) || "FluentStudio-Configuration.fluentconfig"}`;
  });
  const imported = (backupName?: string) => `配置已导入${space ? `，正在同步到团队空间「${space.name}」` : ""}。${backupName ? `原配置已备份为 ${backupName}。` : ""}`;
  const importPackage = () => {
    setConfirming(false);
    if (!window.desktop) { fileInput.current?.click(); return; }
    void perform("import", async () => {
      const result = await window.desktop!.invoke("config-import");
      return result?.canceled ? null : imported(result?.backupName);
    });
  };
  return (
    <section className="card setup-config-card" aria-labelledby="setup-config-title">
      <div className="setup-config-main">
        <span className="setup-config-symbol" aria-hidden="true"><PackageOpen size={24} /></span>
        <div className="setup-config-copy">
          <span className="setup-kicker">CONFIGURATION PACKAGE · .FLUENTCONFIG</span>
          <h3 id="setup-config-title">程序配置包</h3>
          <p>将当前工作台已保存的设置、全部布局和上传素材打包。暂停音乐包含选曲、声音输出设置和音频原文件。</p>
          <ul className="setup-config-scope" aria-label="配置包内容">
            <li><Check size={12} />赛事设置与回放时长</li>
            <li><Check size={12} />UI 布局与画布</li>
            <li><Check size={12} />AI 导播、导播地图与 HLAE 附加启动项</li>
            <li><Check size={12} />图片 · 字体 · 音频</li>
            <li className="excluded"><X size={12} />账号凭据与 GSI 密钥</li>
            <li className="excluded"><X size={12} />本机显示器与 NDI 来源</li>
          </ul>
        </div>
        <div className="setup-config-actions">
          <button type="button" className="button primary" disabled={blocked} onClick={exportPackage}><Download size={15} />{busy === "export" ? "正在导出…" : "导出配置包"}</button>
          <button type="button" className="button secondary" disabled={blocked} aria-expanded={confirming} onClick={() => { setNotice(null); setConfirming(!confirming); }}><Upload size={15} />{busy === "import" ? "正在导入…" : "导入配置包"}</button>
          {window.desktop && <button type="button" className="button secondary setup-config-folder" disabled={!!busy} onClick={() => void window.desktop!.invoke("open-data")}><FolderOpen size={15} />打开配置目录</button>}
        </div>
      </div>
      {confirming && <div className="setup-config-confirm" role="alert">
        <div><strong>导入会替换当前的全部配置与素材</strong><p>{space ? `当前位于团队空间「${space.name}」，导入后会同步给全部成员。` : "导入前会自动备份当前配置，可在配置目录的 config-package-backups 中找回。"}</p></div>
        <button type="button" className="button secondary" onClick={() => setConfirming(false)}>取消</button>
        <button type="button" className="button primary" onClick={importPackage}><Upload size={14} />选择配置包</button>
      </div>}
      {notice && <p className={`setup-config-notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>{notice.tone === "success" ? <Check size={14} /> : <X size={14} />}<span>{notice.text}</span></p>}
      <footer className="setup-config-foot">
        <span>{space ? <Users size={13} /> : <ShieldCheck size={13} />}{readOnly ? "当前配置为只读模式，暂不能导出或导入。" : space ? `团队空间「${space.name}」：导出的是空间配置；退出空间后可导出个人配置。` : "导入前自动保留本机备份；开启个人云同步时，导入的配置会随后上传到云端。"}</span>
        <label className={`setup-legacy-import${blocked ? " disabled" : ""}`}>
          {busy === "legacy" ? "正在迁移…" : "迁移旧版 JSON 设置"}
          <input type="file" accept=".json,application/json" disabled={blocked} onChange={(event) => {
            const file = event.target.files?.[0]; event.target.value = "";
            if (file) void perform("legacy", async () => { const input = JSON.parse(await file.text()); await patchSettings(input.tournamentName ? convertLegacy(input) : input); return "旧版 JSON 设置已合并到当前配置。"; });
          }} />
        </label>
      </footer>
      <input ref={fileInput} type="file" hidden accept=".fluentconfig" onChange={(event) => {
        const file = event.target.files?.[0]; event.target.value = "";
        if (file) void perform("import", async () => imported((await browserImport(file)).backupName));
      }} />
    </section>
  );
}
