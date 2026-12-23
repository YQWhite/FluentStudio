import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import {
  preflightLabels,
  summarizePreflight,
  type PreflightItem,
  type PreflightReport,
  type PreflightTarget,
} from "../../shared/preflight.mjs";
import { useAccount } from "../state/account";
import { useHudOutput } from "../state/store";
import { openAccountDialog } from "../components/Account";
import type { PanelContext } from "./types";
import { Card, Toggle } from "./controls";
import {
  probeAssets,
  probeDesktop,
  type AssetProblem,
} from "./preflight-probes";
import "../styles/preflight.css";

type Report = PreflightReport & { problems: AssetProblem[] };
export default function PreflightCheck({ context }: { context: PanelContext }) {
  const account = useAccount(),
    hudEnabled = useHudOutput();
  const [scope, setScope] = useState({ obs: false, replay: false });
  const [report, setReport] = useState<Report | null>(null),
    [busy, setBusy] = useState(false),
    [stale, setStale] = useState(false),
    [onlyProblems, setOnlyProblems] = useState(true);
  const operation = useRef<AbortController | null>(null),
    latest = useRef(context);
  latest.current = context;
  const owner =
    account?.user?.id || (account?.development ? "development" : "signed-out");
  useEffect(() => {
    operation.current?.abort();
    operation.current = null;
    setBusy(false);
    setReport(null);
    return () => {
      operation.current?.abort();
    };
  }, [owner]);
  useEffect(() => {
    if (report) setStale(true);
  }, [
    context.settings,
    context.connection,
    context.status.mode,
    context.status.connected,
    hudEnabled,
    account?.usage?.allowed,
    scope,
  ]);
  useEffect(() => {
    if (!report) return;
    const timer = window.setTimeout(
      () => setStale(true),
      Math.max(0, 60000 - (Date.now() - report.checkedAt)),
    );
    return () => clearTimeout(timer);
  }, [report]);
  function open(target: PreflightTarget, id = "") {
    if (target === "account")
      openAccountDialog(account?.user ? "profile" : "login");
    else {
      context.setTab(target);
      const selector =
        id === "mode"
          ? ".source-switch"
          : id === "hud"
            ? ".hud-output-control"
            : id === "scene"
              ? ".onair-scenes"
              : id === "result"
                ? ".result-push-card"
                : ["gsi-push", "kill-push"].includes(id)
                  ? ".realtime-push-card"
                  : target === "overview"
                    ? ".broadcast-desk"
                    : target === "setup"
                      ? ".setup-page"
                      : "";
      if (selector)
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            document
              .querySelector(selector)
              ?.scrollIntoView({ behavior: "smooth", block: "center" }),
          ),
        );
    }
  }
  async function run() {
    if (operation.current && !operation.current.signal.aborted) return;
    const controller = new AbortController();
    operation.current = controller;
    const signal = controller.signal,
      started = latest.current;
    setBusy(true);
    setStale(false);
    try {
      const [server, desktop] = await Promise.allSettled([
        (async () => {
          const request = new AbortController();
          const cancel = () => request.abort();
          signal.addEventListener("abort", cancel, { once: true });
          const timeout = window.setTimeout(cancel, 6000);
          try {
            const response = await fetch("/api/preflight", {
              cache: "no-store",
              signal: request.signal,
            });
            if (!response.ok) throw new Error("preflight unavailable");
            const data = (await response.json()) as PreflightReport;
            if (!Array.isArray(data.items) || !Array.isArray(data.assets))
              throw new Error("invalid report");
            return data;
          } finally {
            clearTimeout(timeout);
            signal.removeEventListener("abort", cancel);
          }
        })(),
        probeDesktop(scope, signal),
      ]);
      if (signal.aborted) return;
      const data: PreflightReport =
        server.status === "fulfilled"
          ? server.value
          : {
              checkedAt: Date.now(),
              assets: [],
              summary: summarizePreflight([]),
              items: [
                {
                  id: "local",
                  title: "本地服务",
                  status: "fail",
                  detail:
                    "无法读取开播检查接口，请确认本地服务正常并已完成客户端更新。",
                  target: "setup",
                },
              ],
            };
      const resources =
        server.status === "fulfilled"
          ? await probeAssets(data.assets, signal)
          : null;
      if (signal.aborted) return;
      const items: PreflightItem[] = [
        ...data.items,
        ...(desktop.status === "fulfilled"
          ? desktop.value
          : [
              {
                id: "desktop",
                title: "桌面环境",
                status: "warn" as const,
                detail: "桌面环境检查暂不可用，请在软件设置手动核对。",
                target: "setup" as const,
              },
            ]),
        ...(resources ? [resources.item] : []),
      ];
      setReport({
        ...data,
        items,
        summary: summarizePreflight(items),
        problems: resources?.problems || [],
      });
      setStale(
        latest.current.settings !== started.settings ||
          latest.current.status.mode !== started.status.mode ||
          latest.current.connection !== started.connection ||
          latest.current.status.connected !== started.status.connected,
      );
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setBusy(false);
      }
    }
  }
  const visible =
    report?.items.filter(
      (item) =>
        !onlyProblems || item.status === "warn" || item.status === "fail",
    ) || [];
  return (
    <Card title="开播一键检查" kicker="PREFLIGHT" className="preflight-card">
      <div className="preflight-intro">
        <ClipboardCheck size={23} />
        <p>
          汇总游戏连接、当前比赛、播出开关、素材与网站推送状态，帮助确认开播准备。
        </p>
        <button
          type="button"
          className="button primary"
          disabled={busy}
          onClick={() => void run()}
        >
          {busy ? (
            <LoaderCircle size={15} className="preflight-spin" />
          ) : (
            <RefreshCw size={15} />
          )}{" "}
          {busy ? "正在检查…" : report ? "重新检查" : "开始检查"}
        </button>
      </div>
      <details className="preflight-scope">
        <summary>检查范围</summary>
        <p>已开启的功能自动纳入检查，也可指定 OBS 与回放为本场必需项。</p>
        <div>
          <span>本场使用 OBS WebSocket 控制</span>
          <Toggle
            label="本场使用 OBS WebSocket 控制"
            checked={scope.obs}
            disabled={busy}
            onChange={(obs) => setScope((value) => ({ ...value, obs }))}
          />
        </div>
        <div>
          <span>本场使用击杀回放</span>
          <Toggle
            label="本场使用击杀回放"
            checked={scope.replay}
            disabled={busy}
            onChange={(replay) => setScope((value) => ({ ...value, replay }))}
          />
        </div>
      </details>
      <p className="preflight-note">
        检查不会切换场景、启动游戏、启用 UI、修改配置或发送测试比赛数据。OBS
        浏览器源是否已加入节目画面，仍需在 OBS 中确认。
      </p>
      {report && (
        <div
          className="preflight-report"
          aria-live="polite"
          data-preflight-status={report.summary.status}
        >
          <div className={`preflight-summary ${report.summary.status}`}>
            <strong>
              {report.summary.fail
                ? "有阻断项，请先处理"
                : report.summary.warn
                  ? "有提醒，开播前请确认"
                  : "本次检查已通过"}
            </strong>
            <span>{`已通过 ${report.summary.pass} 项 · 需确认 ${report.summary.warn} 项 · 需处理 ${report.summary.fail} 项 · 未使用 ${report.summary.skip} 项`}</span>
            <small>{`检查时间：${new Date(report.checkedAt).toLocaleTimeString()}`}</small>
          </div>
          {stale && (
            <p className="preflight-stale" role="status">
              配置或连接状态已变化，或结果已超过一分钟，请重新检查。
            </p>
          )}
          <div className="preflight-toolbar">
            <label>
              <input
                type="checkbox"
                checked={onlyProblems}
                onChange={(event) => setOnlyProblems(event.target.checked)}
              />
              只看需处理与需确认项
            </label>
            <button
              type="button"
              className="button secondary"
              onClick={() =>
                context.copy(
                  JSON.stringify(
                    {
                      checkedAt: report.checkedAt,
                      stale,
                      items: report.items,
                      summary: report.summary,
                      resources: report.problems,
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              <Copy size={13} />
              复制检查报告
            </button>
          </div>
          <ul className="preflight-items">
            {visible.map((item) => (
              <li
                key={item.id}
                data-check-id={item.id}
                className={`preflight-item ${item.status}`}
              >
                {item.status === "pass" ? (
                  <CheckCircle2 size={18} />
                ) : item.status === "fail" ? (
                  <XCircle size={18} />
                ) : (
                  <TriangleAlert size={18} />
                )}
                <div>
                  <strong>
                    {item.title}
                    <small>{preflightLabels[item.status]}</small>
                  </strong>
                  <p>{item.detail}</p>
                </div>
                {(item.status === "warn" || item.status === "fail") && (
                  <button
                    type="button"
                    className="button secondary"
                    aria-label={`处理${item.title}`}
                    onClick={() => open(item.target, item.id)}
                  >
                    前往处理
                    <ArrowUpRight size={13} />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!visible.length && (
            <p className="preflight-note">
              没有需处理或需确认的项目，可取消筛选查看全部结果。
            </p>
          )}
          {!!report.problems.length && (
            <details className="preflight-resources">
              <summary>{`无法加载的素材：${report.problems.length} 项`}</summary>
              <ul>
                {report.problems.map((asset) => (
                  <li key={asset.path}>
                    <code>{asset.path}</code>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => open(asset.target)}
                    >
                      前往处理
                      <ArrowUpRight size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </Card>
  );
}
