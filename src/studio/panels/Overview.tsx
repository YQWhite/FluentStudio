import MediaSettings from '../MediaSettings';
import CurrentTournament from '../TournamentStatus';
import PreflightCheck from '../PreflightCheck';
import {
  Activity,
  ArrowUpRight,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  Layers3,
  LockKeyhole,
  Maximize2,
  Monitor,
  Play,
  Radio,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api, patchSettings, useTeams, useHudOutput } from "../../state/store";
import type { Settings } from "../../types";
import { Field, Metric, TeamPreview, Toggle } from "../controls";
import type { PanelContext } from "../types";
import { accountAllowed, useAccount } from "../../state/account";
import { openAccountDialog } from "../../components/Account";
import BroadcastDesk from "./BroadcastDesk";
import StudioPageSlots from '../StudioPageSlots';
import MapVetoEditor from "./MapVetoEditor";
import "../../styles/workflow.css";
const layerLabels = {
  scoreboard: "顶部分数板",
  rosters: "双侧选手栏",
  radar: "原生小地图",
  focus: "当前观战选手",
  series: "地图 BP 序列",
  announcement: "赛事播报层",
};
const battleExampleSteps = ['三连胜流动背景 · 正常布局','A 队 1v3 · 观战独存选手','A 队 1v3 · 观战对手',
  '1v1 · 仍在观战阵亡选手 C','1v1 · 观战存活选手 A','1v1 · 观战存活选手 B','1v1 · 自由视角',
  'B 队 1v3 · 右侧独存卡片','回合结束 · 恢复常规布局','下一回合准备 · 恢复侧栏'];
export default function Overview({ context }: { context: PanelContext }) {
  const account = useAccount();
  const active = accountAllowed(account);
  const hudEnabled = useHudOutput();
  const teams = useTeams();
  const [radarStats, setRadarStats] = useState<{
    fps: number;
    drawMs: number;
    mode: string;
  } | null>(null);
  useEffect(() => {
    // 只显示当前节目预览 iframe 报出的雷达统计，避免其他输出源覆盖数据。
    const listener = (event: MessageEvent) => {
      const iframe = document.querySelector<HTMLIFrameElement>(
        ".monitor-screen iframe",
      );
      if (
        event.origin === location.origin &&
        event.source === iframe?.contentWindow &&
        event.data?.type === "fluent-radar-stats"
      )
        setRadarStats(event.data.stats);
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);
  const {
    settings,
    status,
    connection,
    match,
    desktop,
    scenario,
    save,
    run,
    copy,
    setMode,
    toggleOverlay,
    download,
    setScenario,
    setTab,
    url,
    port,
    open,
  } = context;
  return (
    <StudioPageSlots section="overview" settings={settings}>
      <CurrentTournament settings={settings} onOpen={() => setTab('tournament')} readOnly={!!status.settingsReadOnly}/>
      <div className="onair-session">
        <span className="session-label">MATCH SESSION</span>
        <strong>{settings.teams.A.short} <span aria-label="系列赛比分">{settings.teams.A.series} : {settings.teams.B.series}</span> {settings.teams.B.short}</strong>
        <small>BO{settings.matchRules.bestOf} · {settings.event} · {settings.stage}</small>
        <button type="button" className="button secondary" onClick={() => setTab("match")}>比赛准备 <ArrowUpRight size={13}/></button>
      </div>
      <PreflightCheck context={context}/>
      <div className="overview-grid">
        <section className="card monitor-card">
          <div className="monitor-heading">
            <div>
              <span
                className={`live-pill ${status.mode === "demo" ? "demo" : ""}`}
              >
                <i />
                {status.mode === "demo"
                  ? "DEMO PREVIEW"
                  : status.connected
                    ? "LIVE INPUT"
                    : "STANDBY"}
              </span>
              <span className="monitor-caption">节目画面</span>
            </div>
            <div>
              <span>
                {settings.output.width} × {settings.output.height}
              </span>
              <button
                aria-label="展开预览"
                onClick={() =>
                  void open(`${url.replace("/overlay", "/preview")}`)
                }
              >
                <Maximize2 size={15} />
              </button>
            </div>
          </div>
          <div className="monitor-screen">
            {active ? hudEnabled ? <iframe title="节目预览" src="/preview" /> : <div className="preview-locked"><EyeOff size={25}/><strong>HUD 输出已关闭</strong><span>自动导播仍按内部开关运行；开启 HUD 输出后恢复画面。</span></div> : <div className="preview-locked"><LockKeyhole size={25} /><strong>{account?.user ? "UI 已停用" : "登录后启用 UI"}</strong><span>{account?.user ? "点击顶部「启用 UI」开启节目画面，停用期间不计时。" : "请先登录账号，节目预览与输出将在手动启用后开启。"}</span>{!account?.user && <button type="button" className="button secondary" onClick={() => openAccountDialog("login")}>登录 / 注册</button>}{account?.error && <small role="alert">{account.error}</small>}</div>}
          </div>
          <div className="monitor-footer">
            <span>
              <i className={status.connected ? "small-dot" : "small-dot dim"} />
              {status.mode === "demo"
                ? "模拟数据源"
                : status.connected
                  ? "CS2 · GSI 已连接"
                  : "等待 CS2 · GSI 输入"}
            </span>
            <span>
              16:9 <i />
              透明输出 <i /> {settings.radar.fps} FPS RADAR
            </span>
          </div>
        </section>
        <section className="card quick-panel">
          <div className="card-heading">
            <div>
              <span>QUICK CONTROLS</span>
              <h3>转播控制</h3>
            </div>
            <SlidersHorizontal size={17} />
          </div>
          <div className="hud-output-control"><div><strong>HUD 输出</strong><small>关闭后停止所有 HUD、预览和打点画面渲染，自动导播按自身开关继续运行。此开关不改变账户启用状态与计时。</small></div><Toggle label="HUD 输出" checked={hudEnabled} onChange={enabled => void run(() => api('hud-output', 'PUT', { enabled }))}/></div>
          <div className="source-switch">
            <button
              className={status.mode === "live" ? "selected" : ""}
              onClick={() => setMode("live")}
            >
              <Radio size={14} />
              实时数据
            </button>
            <button
              className={status.mode === "demo" ? "selected" : ""}
              onClick={() => setMode("demo")}
            >
              <Play size={13} />
              模拟对局
            </button>
          </div>
          <div className="quick-section-label">
            画面图层{" "}
            <span>
              {Object.values(settings.visible).filter(Boolean).length} /{" "}
              {Object.keys(settings.visible).length}
            </span>
          </div>
          <div className="quick-layers">
            {Object.entries(layerLabels).map(([key, label]) => (
              <div key={key}>
                <span>
                  {settings.visible[key as keyof Settings["visible"]] ? (
                    <Eye size={14} />
                  ) : (
                    <EyeOff size={14} />
                  )}{" "}
                  {label}
                </span>
                <Toggle
                  label={label}
                  checked={settings.visible[key as keyof Settings["visible"]]}
                  onChange={(v) => save({ visible: { [key]: v } })}
                />
              </div>
            ))}
          </div>
          <div className="quick-divider" />
          <button className="button source-copy" onClick={() => copy(url)}>
            <Copy size={14} />
            复制 OBS 捕获地址
            <ArrowUpRight size={14} />
          </button>
        </section>
      </div>
      <>
        <BroadcastDesk context={context}/>
        <MediaSettings settings={context.settings} onChange={patchSettings}/>
        <details className="preparation-section onair-maps"><summary><span className="preparation-number">MAP</span><span><strong>换图与地图 BP</strong><small>配置禁选顺序、操作队伍与系列赛比分</small></span><span className="preparation-chevron">⌄</span></summary><div className="preparation-body">
          <div className="map-session-controls">
            {(["A", "B"] as const).map(slot => <Field key={slot} label={`${settings.teams[slot].short} 系列赛胜场`} type="number" value={settings.teams[slot].series} onSave={value => save({ teams: { [slot]: { series: Math.max(0, Math.min(Math.ceil(settings.matchRules.bestOf / 2), Math.round(Number(value)) || 0)) } } })}/>)}
            <button type="button" className="button secondary" onClick={() => save({ teams: { A: { side: settings.teams.B.side }, B: { side: settings.teams.A.side } } })}>{settings.matchRules.autoSides ? "交换开局 CT / T" : "交换当前 CT / T"}</button>
          </div>
          <MapVetoEditor context={context}/>
        </div></details>
      </>
      <div className="metrics-grid">
        <Metric
          icon={<Activity size={18} />}
          label="数据连接"
          value={
            status.mode === "demo"
              ? "模拟对局"
              : status.connected
                ? "已连接"
                : "等待输入"
          }
          detail={
            status.mode === "demo"
              ? "内置场景 · 10 Hz"
              : "Game State Integration"
          }
          tag={status.connected ? "ACTIVE" : "STANDBY"}
        />
        <Metric
          icon={<Crosshair size={18} />}
          label="雷达渲染"
          value={active && hudEnabled ? "已启用" : "已停用"}
          detail={
            active && hudEnabled && radarStats && status.connected
              ? `当前 ${radarStats.fps} FPS`
              : "比赛小地图"
          }
          tag={
            active && hudEnabled && radarStats && status.connected
              ? `${radarStats.fps} FPS 实测`
              : `${settings.radar.fps} FPS 上限`
          }
        />
        <Metric
          icon={<Monitor size={18} />}
          label="输出分辨率"
          value={
            settings.output.width === 3840
              ? "4K UHD"
              : settings.output.width === 2560
                ? "QHD 1440p"
                : "FHD 1080p"
          }
          detail={`${settings.output.width} × ${settings.output.height} · 16:9`}
          tag="READY"
        />
        <Metric
          icon={<Layers3 size={18} />}
          label="活动捕获客户端"
          value={String(status.clients)}
          detail="包含控制台、预览及 OBS 图层"
          tag="LOCAL"
        />
      </div>
      <div className="bottom-grid">
        <div className="card session-card">
          <div className="section-inline-heading">
            <span className="eyebrow">MATCH SESSION</span>
            <button onClick={() => setTab("match")}>
              编辑赛事
              <ArrowUpRight size={13} />
            </button>
          </div>
          <div className="session-match">
            <TeamPreview team={teams.A} />
            <div className="session-score">
              <strong>
                {match.score[teams.A.side]}
                <span>:</span>
                {match.score[teams.B.side]}
              </strong>
              <small>
                {status.connected
                  ? match.map.replace("de_", "").toUpperCase()
                  : "MATCH READY"}
              </small>
            </div>
            <TeamPreview team={teams.B} />
          </div>
          <div className="session-footer">
            <span>{settings.event}</span>
            <span>{settings.stage}</span>
          </div>
        </div>
        <div className="card scene-card">
          <div className="section-inline-heading">
            <span className="eyebrow">SCENE TEST</span>
            <Sparkles size={15} />
          </div>
          <h3>开播前，先演练。</h3>
          <p>无需启动游戏，检查下包、暂停和烟火密集场景。</p>
          <div className="scenario-buttons">
            {[
              { id: "normal", label: "正常对局" },
              { id: "plant", label: "下包与烟雾状态" },
              { id: "bomb", label: "炸弹已安放" },
              { id: "pause", label: "战术暂停" },
              { id: "technical", label: "技术暂停" },
              { id: "stress", label: "40 组烟火" },
              { id: "motion", label: "30 秒动效演练" },
              { id: "overtime", label: "加时赛" },
              { id: "round", label: "回合胜利" },
              { id: "defuse", label: "拆弹动效" },
              { id: "results", label: "赛后结算" },
              { id: 'clutch-layouts', label: '连胜与残局布局示例' },
            ].map((item) => (
              <button
                key={item.id}
                className={
                  scenario === item.id && status.mode === "demo"
                    ? "selected"
                    : ""
                }
                onClick={() =>
                  void run(async () => {
                    await api("demo", "POST", { scenario: item.id });
                    if (status.mode !== "demo")
                      await api("mode", "POST", { mode: "demo" });
                    setScenario(item.id);
                  })
                }
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="battle-layout-example">
            <strong>连胜与残局布局示例</strong>
            <p>每 5 秒依次演示连胜、左右两队 1vN、1v1、观战阵亡选手、切换双方存活选手、自由视角和回合恢复。</p>
            <button type="button" className="button secondary" onClick={()=>void run(async()=>{
              await patchSettings({broadcast:{winStreakFlames:true,winStreakThreshold:3,clutch1vN:true,duel1v1:true}});
              await api('demo','POST',{scenario:'clutch-layouts'});
              if(status.mode!=='demo')await api('mode','POST',{mode:'demo'});
              setScenario('clutch-layouts');
            })}>启用三项并演示（3 连胜）</button>
            {status.mode==='demo' && scenario==='clutch-layouts' && <p role="status">{battleExampleSteps[Number(match.hudExample)] || ''}</p>}
          </div>
        </div>
      </div>
    </StudioPageSlots>
  );
}
