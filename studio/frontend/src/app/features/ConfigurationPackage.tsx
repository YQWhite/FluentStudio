import { useRef, useState } from 'react';
import { Check, Download, FolderOpen, PackageOpen, ShieldCheck, Upload, X } from 'lucide-react';
import { ActionGroup, Badge, Button, Surface } from '../../design/ui';
import { patchSettings } from '../../state/store';
import { convertLegacy } from '../../studio/controls';
import type { DesktopState } from '../../types';
import '../../design/configuration-package.css';

type Notice = { tone: 'success' | 'error'; text: string } | null;
async function exportInBrowser() {
  const response = await fetch('/api/config/export', { cache: 'no-store' });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || '导出配置失败');
  const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
  link.href = url; link.download = 'FluentStudio-Configuration.fluentconfig'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function importInBrowser(file: File) {
  const response = await fetch('/api/config/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || '导入配置失败');
  return data as { backupName?: string };
}
export default function ConfigurationPackage({ desktop, readOnly = false }: { desktop: DesktopState; readOnly?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null), [confirming, setConfirming] = useState(false), [notice, setNotice] = useState<Notice>(null);
  const packageInput = useRef<HTMLInputElement>(null), legacyInput = useRef<HTMLInputElement>(null);
  const native = !!window.desktop && window.desktop.kind !== 'browser-preview';
  const workspace = desktop.workspace?.workspace, blocked = !!busy || readOnly;
  async function perform(kind: string, action: () => Promise<string | null>) {
    setBusy(kind); setNotice(null);
    try { const text = await action(); if (text) setNotice({ tone: 'success', text }); }
    catch (error) { setNotice({ tone: 'error', text: error instanceof Error ? error.message : '配置操作失败' }); }
    finally { setBusy(null); }
  }
  const imported = (backup?: string) => `配置已导入${workspace ? `，正在同步到团队空间「${workspace.name}」` : ''}。${backup ? `原配置已备份为 ${backup}。` : ''}`;
  const exportPackage = () => void perform('export', async () => {
    if (!native) { await exportInBrowser(); return '配置包已开始下载。'; }
    const result = await window.desktop!.invoke('config-export');
    return result?.canceled ? null : `配置包已导出：${result?.filePath?.split(/[\\/]/).pop() || 'FluentStudio-Configuration.fluentconfig'}`;
  });
  const importPackage = () => {
    setConfirming(false);
    if (!native) { packageInput.current?.click(); return; }
    void perform('import', async () => { const result = await window.desktop!.invoke('config-import'); return result?.canceled ? null : imported(result?.backupName); });
  };
  return <Surface title="程序配置包" description="打包当前保存的设置、全部布局与上传素材，便于备份或迁移设备。" action={<Badge>.FLUENTCONFIG</Badge>} className="nx-configuration-package">
    <div className="nx-package-summary"><span className="nx-package-icon"><PackageOpen size={25}/></span><div><strong>完整备份你的转播工作台</strong><p>暂停音乐包含选曲、输出设置与音频原文件。账号凭据和本机连接信息不随包导出。</p></div></div>
    <ul className="nx-package-scope" aria-label="配置包内容">{['赛事设置与回放时长', 'UI 布局与画布', '自动导播与 HLAE 配置', '图片、字体与音频'].map(label => <li key={label}><Check size={13}/>{label}</li>)}{['账号凭据与 GSI 密钥', '本机显示器与 NDI 来源'].map(label => <li className="excluded" key={label}><X size={13}/>{label}</li>)}</ul>
    <ActionGroup label="配置包操作" className="nx-package-actions"><Button variant="primary" busy={busy === 'export'} disabled={blocked} onClick={exportPackage}><Download size={15}/>导出配置包</Button><Button busy={busy === 'import'} disabled={blocked} aria-expanded={confirming} onClick={() => { setNotice(null); setConfirming(!confirming); }}><Upload size={15}/>导入配置包</Button><Button disabled={!!busy || !native} title={native ? undefined : '需要桌面客户端打开本机配置目录'} onClick={() => void perform('folder', async () => { await window.desktop!.invoke('open-data'); return null; })}><FolderOpen size={15}/>打开配置目录</Button>{native && <Button disabled={blocked} onClick={() => void perform('migration', async () => { await window.desktop!.invoke('migrate-legacy'); return null; })}>恢复旧版登录和外观</Button>}</ActionGroup>
    {confirming && <div className="nx-package-confirm" role="alert"><div><strong>导入会替换当前全部配置与素材</strong><p>{workspace ? `当前位于团队空间「${workspace.name}」，导入后会同步给全部成员。` : '导入前会自动保留当前配置的备份。'}</p></div><ActionGroup label="确认导入配置"><Button size="small" onClick={() => setConfirming(false)}>取消</Button>{native && <Button size="small" onClick={()=>{setConfirming(false);void perform("legacy",async()=>imported((await window.desktop!.invoke("import-legacy-studio"))?.backupName))}}>从原版工作区导入</Button>}<Button size="small" variant="primary" onClick={importPackage}><Upload size={14}/>选择配置包</Button></ActionGroup></div>}
    {notice && <p className={`nx-package-notice ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.tone === 'success' ? <Check size={15}/> : <X size={15}/>}<span>{notice.text}</span></p>}
    <footer className="nx-package-footer"><span><ShieldCheck size={15}/><span>{readOnly ? '当前配置只读，暂不能导入或导出。' : workspace ? `当前使用团队空间「${workspace.name}」的配置。` : '导入前自动保留本机备份。云同步开启时，导入内容会跟随同步。'}</span></span><Button size="small" variant="ghost" busy={busy === 'legacy'} disabled={blocked} onClick={() => legacyInput.current?.click()}>迁移旧版 JSON 设置</Button></footer>
    <input ref={packageInput} type="file" hidden accept=".fluentconfig" aria-label="选择 Fluent 配置包" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void perform('import', async () => imported((await importInBrowser(file)).backupName)); }}/>
    <input ref={legacyInput} type="file" hidden accept=".json,application/json" aria-label="选择旧版 JSON 设置" disabled={blocked} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void perform('legacy', async () => { const input = JSON.parse(await file.text()); await patchSettings(input.tournamentName ? convertLegacy(input) : input); return '旧版 JSON 设置已合并到当前配置。'; }); }}/>
  </Surface>;
}
