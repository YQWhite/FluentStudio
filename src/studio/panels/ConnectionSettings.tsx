import { ArrowDownToLine, Radio, ShieldCheck } from "lucide-react";
import { Card } from "../controls";
import type { PanelContext } from "../types";
import { GsiInstallationPanel } from "../../components/GsiInstallPrompt";
import { HlaeSetupPanel } from "../../components/HlaeSetup";
import { UpdateSettings } from "../../components/ClientNotifications";
import StudioPageSlots from '../StudioPageSlots';
import ConfigPackageCard from '../ConfigPackageCard';
import { PerformanceDiagnostics } from '../PerformanceDiagnostics';
import DataSourceSettings from '../DataSourceSettings';
import ResultPushSettings from '../ResultPushSettings';
import RealtimePushSettings from '../RealtimePushSettings';
import LanguageSettings from '../LanguageSettings';
import ClientAppearanceSettings from '../ClientAppearanceSettings';
import '../../styles/setup-page.css';

export default function ConnectionSettings({
  context,
}: {
  context: PanelContext;
}) {
  const { settings, status, connection, desktop, download, port } = context;
  const live = status.mode !== "demo";
  const statusItems: { label: string; value: string; tone?: "ok" | "warn" | "muted" }[] = [
    { label: "本地服务", value: connection ? "已连接" : "未连接", tone: connection ? "ok" : "warn" },
    { label: "数据源", value: live ? "实时 GSI" : "模拟数据", tone: live ? undefined : "muted" },
    { label: "游戏数据包", value: String(status.packets) },
    { label: "运行时间", value: `${Math.floor(status.uptime / 60)} 分 ${status.uptime % 60} 秒` },
    { label: "桌面快捷键", value: window.desktop ? (desktop.shortcuts ? "已注册" : "注册失败 / 已被占用") : "请使用桌面程序", tone: window.desktop && desktop.shortcuts ? "ok" : "warn" },
    { label: "最后 GSI 输入", value: status.lastGsi ? new Date(status.lastGsi).toLocaleTimeString() : "尚未收到", tone: status.lastGsi ? undefined : "muted" },
  ];
  return (
    <div className="settings-layout setup-page">
      <StudioPageSlots section="setup" settings={settings}>
      <div className="setup-grid">
        <Card title="CS2 数据连接" kicker="GAME STATE INTEGRATION" className="setup-gsi-card">
          <div className="connection-summary">
            <div className={status.connected ? "connection-orb active" : "connection-orb"}>
              <Radio size={26} />
            </div>
            <div>
              <h3>{status.mode === "demo" ? "正在使用模拟数据" : status.connected ? "CS2 GSI 已连接" : "等待游戏连接"}</h3>
              <p>HTTP · 127.0.0.1:{port}/gsi</p>
            </div>
            <span className={`setup-live-pill${status.connected ? " on" : ""}`}><i />{status.connected ? "ONLINE" : "STANDBY"}</span>
          </div>
          <GsiInstallationPanel />
          <ol className="setup-steps">
            <li><b>1</b>选择已识别的 CS2 目录并安装 GSI 配置。</li>
            <li><b>2</b>安装成功后，重启 CS2 以加载连接配置。</li>
            <li><b>3</b>进入 OB / GOTV 观战以接收完整数据。</li>
            <li><b>4</b>在本控制台切换到「实时数据」。</li>
          </ol>
          <div className="setup-gsi-footer">
            <button className="button secondary" onClick={download}>
              <ArrowDownToLine size={15} />
              手动导出 GSI 配置
            </button>
            <p className="hint">游戏未启动时，可先使用模拟对局检查画面。</p>
          </div>
        </Card>
        <div className="setup-side">
          <Card title="运行状态" kicker="STATUS" className="setup-status-card">
            <dl className="setup-status-grid">
              {statusItems.map((item) => (
                <div key={item.label} className={item.tone ? `tone-${item.tone}` : undefined}>
                  <dt>{item.label}</dt>
                  <dd>{item.value}</dd>
                </div>
              ))}
            </dl>
            <div className="callout">
              <ShieldCheck size={18} />
              <p>请在同一台电脑运行 CS2 与 OBS。重新导出配置后，请同步替换游戏目录中的配置文件。</p>
            </div>
          </Card>
          <ConfigPackageCard desktop={desktop} readOnly={!!status.settingsReadOnly} />
        </div>
      </div>
      <DataSourceSettings readOnly={!!status.settingsReadOnly} />
      <ResultPushSettings readOnly={!!status.settingsReadOnly} />
      <RealtimePushSettings readOnly={!!status.settingsReadOnly} />
      <LanguageSettings />
      <ClientAppearanceSettings />
      <HlaeSetupPanel />
      <PerformanceDiagnostics desktop={desktop}/>
      <Card title="软件更新" kicker="LONG TERM SUPPORT" className="setup-update-card"><UpdateSettings desktop={desktop}/></Card>
      </StudioPageSlots>
    </div>
  );
}
