import React, { useState } from "react";
import {
  CheckCircle2,
  Cpu,
  Download,
  FolderSearch,
  GitBranch,
  Play,
  RefreshCw,
} from "lucide-react";
import type { CheckpointInfo, GithubCheckpointCatalogItem } from "../../types";

interface DemoItem {
  id: string;
  name: string;
  path: string;
  map: string;
  sizeMb: number;
}

interface TrainHistoryPoint {
  epoch: number;
  train_loss: number;
  val_loss: number;
  val_auc: number;
  top1_acc: number;
  top2_acc: number;
}

interface Props {
  demos: DemoItem[];
  checkpoints: CheckpointInfo[];
  githubState: {
    upstream_repo?: string;
    upstream_ready?: boolean;
    upstream_files_count?: number;
    upstream_files_total?: number;
    checkpoints: GithubCheckpointCatalogItem[];
  };
  trainingBusy: boolean;
  downloadingBusy: boolean;
  trainLogs: string[];
  trainHistory: TrainHistoryPoint[];
  downloadProgress: { label: string; ratio: number } | null;
  onRefreshDemos: () => void;
  onStartTrain: (payload: {
    demoPaths: string[];
    epochs: number;
    lr: number;
    lookaheadTicks: number;
    modelName: string;
  }) => Promise<void>;
  onDownloadGithub: (checkpointId: string) => Promise<void>;
  onSelectModel: (filename: string) => Promise<void>;
  onReplayDemo: (demoPath: string) => Promise<void>;
}

export const ModelTraining: React.FC<Props> = ({
  demos,
  checkpoints,
  githubState,
  trainingBusy,
  downloadingBusy,
  trainLogs,
  trainHistory,
  downloadProgress,
  onRefreshDemos,
  onStartTrain,
  onDownloadGithub,
  onSelectModel,
  onReplayDemo,
}) => {
  const [selectedDemos, setSelectedDemos] = useState<string[]>(() =>
    demos.slice(0, 2).map((d) => d.path)
  );
  const [customDemoPath, setCustomDemoPath] = useState("");
  const [epochs, setEpochs] = useState(24);
  const [lr, setLr] = useState(0.0015);
  const [lookaheadTicks, setLookaheadTicks] = useState(112);
  const [modelName, setModelName] = useState("FluentKill-Custom-Demo");

  const toggleDemo = (p: string) => {
    setSelectedDemos((prev) =>
      prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]
    );
  };

  const activeCkpt = checkpoints.find((c) => c.active) || checkpoints[0];
  const chartData =
    trainHistory.length > 0 ? trainHistory : activeCkpt?.history || [];

  // SVG poly-points for Loss & AUC curve
  const buildPolyline = (vals: number[], minV: number, maxV: number) => {
    if (vals.length === 0) return "";
    return vals
      .map((v, i) => {
        const x = vals.length === 1 ? 200 : 12 + (i / (vals.length - 1)) * 376;
        const norm = Math.max(0, Math.min(1, (v - minV) / Math.max(1e-4, maxV - minV)));
        const y = 128 - norm * 112;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  // 自填路径和列表选项可能指向同一份 Demo，合并后按路径去重再提交训练。
  const handleTrain = () => {
    const list = [...selectedDemos];
    if (customDemoPath.trim()) list.push(customDemoPath.trim());
    void onStartTrain({
      demoPaths: Array.from(new Set(list)),
      epochs,
      lr,
      lookaheadTicks,
      modelName,
    });
  };

  return (
    <div className="settings-layout">
      <div className="feature-banner">
        <Cpu size={34} />
        <div>
          <span className="eyebrow">GITHUB OPEN-SOURCE + PYTORCH DEMO TRAINING</span>
          <h2>GitHub 开源模型库与本地 Demo 训练工坊</h2>
          <p>
            已同步 GitHub 开源项目 <code>Gary2005/cs-net</code> 架构并预置基于真实 CS2 Demo 训练的 Transformer 权重；你也可以随时勾选任意本地 <code>.dem</code> 对局文件重新训练定制自己的导播风格。
          </p>
        </div>
        <span className="feature-tag">PYTORCH + DEMOPARSER2</span>
      </div>

      {/* GitHub Open-Source Models */}
      <section className="card" style={{ padding: 20 }}>
        <div className="card-heading">
          <div>
            <span>GITHUB UPSTREAM & PRETRAINED CHECKPOINTS</span>
            <h3>GitHub 开源击杀预测模型 (Gary2005/cs-net)</h3>
          </div>
          <span className={`badge ${githubState.upstream_ready ? "lime" : ""}`}>
            <GitBranch size={11} style={{ verticalAlign: "middle", marginRight: 4 }} />
            源码架构同步 {githubState.upstream_files_count ?? 17}/{githubState.upstream_files_total ?? 17}
          </span>
        </div>

        {downloadProgress && (
          <div className="callout" style={{ marginBottom: 14 }}>
            <Download size={16} />
            <p>
              正在下载 <strong>{downloadProgress.label}</strong> —{" "}
              {Math.round((downloadProgress.ratio || 0) * 100)}%
            </p>
          </div>
        )}

        <div className="preset-grid">
          {(githubState.checkpoints || []).map((ckpt) => (
            <div key={ckpt.id} className="preset-card" style={{ padding: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong style={{ fontSize: 13 }}>{ckpt.name}</strong>
                <span className={`badge ${ckpt.installed ? "lime" : ""}`}>
                  {ckpt.installed ? "已下载" : `${ckpt.expected_mb} MB`}
                </span>
              </div>
              <small style={{ color: "#7f8f76", fontSize: 10, marginTop: 6, lineHeight: 1.5 }}>
                {ckpt.description}
              </small>
              <code style={{ fontSize: 9, color: "#687a5e", marginTop: 6 }}>{ckpt.source}</code>
              <button
                type="button"
                className="button secondary"
                style={{ marginTop: 10 }}
                disabled={downloadingBusy}
                onClick={() => void onDownloadGithub(ckpt.id)}
              >
                <Download size={13} />
                {ckpt.installed ? "校验 / 重新下载权重" : "从 GitHub / HF 下载权重"}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Local Demo Training */}
      <div className="two-columns">
        <section className="card">
          <div className="card-heading">
            <div>
              <span>LOCAL CS2 DEMOS</span>
              <h3>选择用于训练的 .dem 对局录像</h3>
            </div>
            <button type="button" className="button secondary" onClick={onRefreshDemos}>
              <RefreshCw size={13} /> 重新扫描
            </button>
          </div>

          <div className="demo-list">
            {demos.map((d) => {
              const checked = selectedDemos.includes(d.path);
              return (
                <div
                  key={d.path}
                  className={`demo-item ${checked ? "selected" : ""}`}
                  onClick={() => toggleDemo(d.path)}
                >
                  <input type="checkbox" checked={checked} readOnly style={{ width: 15, height: 15 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong>{d.name}</strong>
                    <small>
                      {d.map} · {d.sizeMb} MB
                    </small>
                  </div>
                  <button
                    type="button"
                    className="button secondary"
                    style={{ minHeight: 28, padding: "4px 9px" }}
                    onClick={(e) => {
                      e.stopPropagation();
                      void onReplayDemo(d.path);
                    }}
                    title="在导播总览中回放此 Demo 片段"
                  >
                    <Play size={12} /> 实时试看
                  </button>
                </div>
              );
            })}
          </div>

          <label className="field" style={{ marginTop: 12, marginBottom: 0 }}>
            <span>额外指定 .dem 绝对路径 (可选)</span>
            <input
              placeholder="例如 D:\demos\match.dem"
              value={customDemoPath}
              onChange={(e) => setCustomDemoPath(e.target.value)}
            />
          </label>
        </section>

        <section className="card">
          <div className="card-heading">
            <div>
              <span>PYTORCH TRAINING CONFIG</span>
              <h3>训练超参数与实时 Loss / AUC 曲线</h3>
            </div>
            <FolderSearch size={17} />
          </div>

          <div className="form-grid">
            <label className="field">
              <span>输出模型名称</span>
              <input value={modelName} onChange={(e) => setModelName(e.target.value)} />
            </label>
            <label className="field">
              <span>训练轮数 (Epochs)</span>
              <input
                type="number"
                min={5}
                max={80}
                value={epochs}
                onChange={(e) => setEpochs(Number(e.target.value) || 24)}
              />
            </label>
            <label className="field">
              <span>提前预测窗口 (Ticks @64Hz)</span>
              <input
                type="number"
                min={32}
                max={256}
                step={16}
                value={lookaheadTicks}
                onChange={(e) => setLookaheadTicks(Number(e.target.value) || 112)}
              />
            </label>
            <label className="field">
              <span>学习率 (AdamW LR)</span>
              <input
                type="number"
                step={0.0002}
                value={lr}
                onChange={(e) => setLr(Number(e.target.value) || 0.0015)}
              />
            </label>
          </div>

          <button
            type="button"
            className="button primary"
            style={{ width: "100%", marginBottom: 14 }}
            disabled={trainingBusy || (selectedDemos.length === 0 && !customDemoPath.trim())}
            onClick={handleTrain}
          >
            <Cpu size={15} />
            {trainingBusy
              ? "正在提取特征并训练 PyTorch 模型…"
              : `开始解析 Demo 并训练模型 (${selectedDemos.length} 个已选)`}
          </button>

          <div className="train-chart-box">
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, marginBottom: 6 }}>
              <span style={{ color: "#90a084" }}>训练收敛曲线 (绿: Val AUC · 蓝: Top-2 命中率 · 橙: Loss)</span>
              {chartData.length > 0 && (
                <span className="lime-text">
                  AUC {chartData[chartData.length - 1].val_auc} · Top2{" "}
                  {Math.round(chartData[chartData.length - 1].top2_acc * 100)}%
                </span>
              )}
            </div>
            <svg viewBox="0 0 400 140" style={{ width: "100%", height: 130, display: "block" }}>
              <line x1="12" y1="128" x2="388" y2="128" stroke="#263026" />
              <line x1="12" y1="72" x2="388" y2="72" stroke="#1e261e" strokeDasharray="4 4" />
              <line x1="12" y1="16" x2="388" y2="16" stroke="#1e261e" strokeDasharray="4 4" />
              {chartData.length > 0 && (
                <>
                  <polyline
                    fill="none"
                    stroke="#f6b33d"
                    strokeWidth="2"
                    points={buildPolyline(chartData.map((h) => h.train_loss), 0.4, 1.6)}
                  />
                  <polyline
                    fill="none"
                    stroke="#5eb2ff"
                    strokeWidth="2"
                    points={buildPolyline(chartData.map((h) => h.top2_acc), 0.4, 1.0)}
                  />
                  <polyline
                    fill="none"
                    stroke="#dfff00"
                    strokeWidth="2.5"
                    points={buildPolyline(chartData.map((h) => h.val_auc), 0.4, 1.0)}
                  />
                </>
              )}
            </svg>
          </div>

          {trainLogs.length > 0 && (
            <div className="log-list" style={{ marginTop: 10, maxHeight: 110 }}>
              {trainLogs.map((line, i) => (
                <div key={i} className="log-item" style={{ padding: "5px 8px" }}>
                  <span>{line}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Trained Checkpoints Selector */}
      <section className="card" style={{ padding: 20 }}>
        <div className="card-heading">
          <div>
            <span>TRAINED CHECKPOINTS</span>
            <h3>已训练模型仓库 (支持一键热切换为当前导播模型)</h3>
          </div>
        </div>
        <div className="log-list" style={{ maxHeight: "none" }}>
          {checkpoints.map((c) => (
            <div key={c.filename} className="log-item" style={{ padding: "11px 14px" }}>
              <div>
                <strong style={{ fontSize: 12 }}>{c.name}</strong>
                <div style={{ fontSize: 10, color: "#7f8f76", marginTop: 4 }}>
                  样本数: {c.samples} 帧 · ROC-AUC: <b className="lime-text">{c.bestAuc}</b> · Top-1 击杀命中:{" "}
                  <b>{Math.round(c.top1Acc * 100)}%</b> · Top-2 命中: <b>{Math.round(c.top2Acc * 100)}%</b> ·{" "}
                  <code>{c.filename}</code>
                </div>
              </div>
              {c.active ? (
                <span className="badge lime">
                  <CheckCircle2 size={11} style={{ verticalAlign: "middle", marginRight: 4 }} />
                  当前激活中
                </span>
              ) : (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void onSelectModel(c.filename)}
                >
                  设为当前导播模型
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
