import { Copy, Download, Radio, Wifi } from "lucide-react";
import { GsiInstallationPanel } from "../../../components/GsiInstallPrompt";
import { HlaeSetupPanel } from "../../../components/HlaeSetup";
import { OBSERVER_BOOTSTRAP_COMMAND } from "../../constants/shortcuts";
import type { HlaeStatus } from "../../types";
import { CodeBlock } from '../../../design/CodeBlock';

interface Props {
  liveConnected: boolean;
  hlae: HlaeStatus;
  onCopy: (text: string) => void;
  onDownloadGsi: () => void;
}

export function ConnectionSetup({ liveConnected, hlae, onCopy, onDownloadGsi }: Props) {
  return (
    <div className="settings-layout">
      <div className="two-columns">
        <section className="card">
          <div className="connection-summary">
            <div className={`connection-orb ${liveConnected ? "active" : ""}`}><Radio size={24} /></div>
            <div><h3>{liveConnected ? "CS2 实时数据已连接" : "等待 CS2 GSI 数据"}</h3>
              <p>AI 导播使用 Studio 已配置的 GSI。</p></div>
          </div>
          <button type="button" className="button secondary fit" onClick={onDownloadGsi}>
            <Download size={14} /> 导出 CS2 GSI 配置文件
          </button>
        </section>
        <section className="card">
          <div className="card-heading">
            <div><span>HLAE TELEMETRY</span><h3>游戏脚本连接</h3></div><Wifi size={17} />
          </div>
          <dl className="status-list">
            <dt>脚本连接状态</dt><dd>{hlae.connected ? "已连接" : "等待连接"}</dd>
            <dt>当前路径点</dt><dd>{hlae.waypoints.length} 个</dd>
          </dl>
          <p className="hint">HLAE 启动 CS2 后，在游戏控制台执行。</p>
          <CodeBlock title="广播配置命令" language="Console" code={OBSERVER_BOOTSTRAP_COMMAND}/>
        </section>
      </div>
      <GsiInstallationPanel />
      <HlaeSetupPanel />
    </div>
  );
}
