import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Bot, CircleCheck, Crosshair, Eye, Film, Flag, Layers3, Link2, ListVideo, LockKeyhole, Megaphone, Monitor,
  Play, Radio, RadioTower, ScanLine, Shield, Square, Target, Trophy, Users, Video, Wifi, WifiOff,
} from "lucide-react";
import { ReplayTransport } from "../studio/ReplayTransport";
import { replayIsPreparing } from "../types";
import { LanError, message, request, useChannel, useReplayChannel } from "./api";
import { Game } from "./Game";
import ListenInPanel from '../listen-in/CommunicationsPanel';
import type { ListenRequest } from '../listen-in/types';
import "./style.css";
import LanguageGate from '../i18n/LanguageGate';

const listenMobileRequest: ListenRequest = <T,>(body?: object) => request<T>('listenin', body);
const chatMobileRequest: ListenRequest = <T,>(body?: object) => request<T>('chat-display', body);

const layers = [
  ["scoreboard", "顶部分数板", Trophy],
  ["rosters", "双侧选手栏", Users],
  ["radar", "原生小地图", Crosshair],
  ["focus", "当前观战选手", Target],
  ["series", "地图 BP 序列", Flag],
  ["announcement", "赛事播报层", Megaphone],
  ["killfeed", "击杀信息", ScanLine],
] as const;

type DirectorStatus = {
  outputActive: boolean;
  readOnly: boolean;
  visible: Record<(typeof layers)[number][0], boolean>;
  scenes: { id: string; name: string }[];
  scene: string;
  autoResults: boolean;
  sponsors: { enabled: boolean; interval: number; names: string[] };
  announcement: { visible: boolean; title: string; subtitle: string };
};

type DirectorChannel = ReturnType<typeof useChannel<DirectorStatus>>;

function Card({ title, icon, children, aside }: { title: string; icon: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return <section className="console-card">
    <header className="card-title"><div>{icon}<h2>{title}</h2></div>{aside}</header>
    {children}
  </section>;
}

function Switch({ label, value, disabled, onChange, icon }: {
  label: string; value: boolean; disabled: boolean; onChange: (checked: boolean) => void; icon?: ReactNode;
}) {
  return <button type="button" className="switch-row" role="switch" aria-checked={value} disabled={disabled} onClick={() => onChange(!value)}>
    <span>{icon}{label}</span><i className="switch-track" aria-hidden="true" />
  </button>;
}

function Sponsors({ state, disabled, send }: {
  state: DirectorStatus["sponsors"]; disabled: boolean; send: DirectorChannel["send"];
}) {
  const [draft, setDraft] = useState<string>();
  const save = async (event: FormEvent) => {
    event.preventDefault();
    await send({ action: "sponsor-interval", interval: Number(draft) });
    setDraft(undefined);
  };
  return <Card title="赞助商" icon={<Flag size={18} />}>
    <Switch label="显示赞助商横幅" value={state.enabled} disabled={disabled}
      onChange={enabled => void send({ action: "sponsors", enabled }).catch(() => {})} />
    <p className="card-detail">{state.names.length ? state.names.map(name => name || "未命名").join(" · ") : "请在桌面 Studio 添加赞助商素材。"}</p>
    <form className="inline-form" onSubmit={event => void save(event).catch(() => {})}>
      <label>轮播间隔（秒）<Input type="number" inputMode="decimal" min="3" max="120" step="any"
        value={draft ?? state.interval} onChange={event => setDraft(event.target.value)} disabled={disabled} required /></label>
      <button className="control" disabled={disabled || !draft || Number(draft) === state.interval}>应用间隔</button>
    </form>
  </Card>;
}

function Announcement({ state, layerVisible, disabled, send }: {
  state: DirectorStatus["announcement"]; layerVisible: boolean; disabled: boolean; send: DirectorChannel["send"];
}) {
  const [draft, setDraft] = useState<Pick<DirectorStatus["announcement"], "title" | "subtitle">>();
  const { title, subtitle } = draft || state;
  // 等桌面确认保存或播出再清空草稿，请求失败时保留输入供重试。
  const edit = async (action: "announcement-save" | "announcement-publish") => {
    await send({ action, title, subtitle });
    setDraft(undefined);
  };
  const label = state.visible ? layerVisible ? "已发布" : "图层已隐藏" : "未发布";
  return <Card title="赛事公告" icon={<Megaphone size={18} />} aside={<span className={state.visible && layerVisible ? "pill active" : "pill"}>{label}</span>}>
    <form className="announcement-form" onSubmit={event => { event.preventDefault(); void edit("announcement-publish").catch(() => {}); }}>
      <label>主标题<Input value={title} maxLength={120} disabled={disabled} onChange={event => setDraft({ title: event.target.value, subtitle })} /></label>
      <label>副标题<Textarea value={subtitle} maxLength={160} rows={2} disabled={disabled} onChange={event => setDraft({ title, subtitle: event.target.value })} /></label>
      <div className="actions">
        <button className="control primary" disabled={disabled || (!title.trim() && !subtitle.trim())}><Radio size={16} />{state.visible ? "更新并播出" : "播出公告"}</button>
        {state.visible
          ? <button type="button" className="control danger" disabled={disabled} onClick={() => void send({ action: "announcement-hide" }).catch(() => {})}>撤下公告</button>
          : <button type="button" className="control" disabled={disabled || !draft} onClick={() => void edit("announcement-save").catch(() => {})}>保存内容</button>}
      </div>
    </form>
  </Card>;
}

function Director({ channel }: { channel: DirectorChannel }) {
  const { state, fault, busy, error, send } = channel;
  if (!state) return <p className="feedback" role="status">{fault || "正在读取播出设置…"}</p>;
  const disabled = busy || !!fault || state.readOnly;
  const run = (command: object) => void send(command).catch(() => {});
  return <div className="panel-stack">
    {error && <p className="feedback error" role="alert">{error}</p>}
    {state.readOnly && <p className="feedback">桌面配置处于只读模式</p>}
    <Card title="播出场景" icon={<Layers3 size={18} />}>
      <div className="scene-grid" role="group" aria-label="播出场景">
        {state.scenes.map(scene => <button key={scene.id} type="button" className="scene-button"
          aria-pressed={scene.id === state.scene} disabled={disabled}
          onClick={() => { if (scene.id !== state.scene) run({ action: "scene", id: scene.id }); }}>
          {scene.id === state.scene ? <CircleCheck size={17} /> : <span aria-hidden="true" className="scene-dot" />}
          <span>{scene.name}</span>
        </button>)}
      </div>
      <Switch label="赛后 5 秒自动切换" value={state.autoResults} disabled={disabled} onChange={enabled => run({ action: "auto-results", enabled })} />
    </Card>
    <Card title="HUD 图层" icon={<Eye size={18} />}>
      <div className="layer-list">
        {layers.map(([id, label, Icon]) => <Switch key={id} label={label} value={state.visible[id]} disabled={disabled}
          icon={<Icon size={16} />} onChange={enabled => run({ action: "visibility", layer: id, enabled })} />)}
      </div>
    </Card>
    <Sponsors state={state.sponsors} disabled={disabled} send={send} />
    <Announcement state={state.announcement} layerVisible={state.visible.announcement} disabled={disabled} send={send} />
  </div>;
}

function Replay({ onUnpaired }: { onUnpaired: () => void }) {
  const { state, fault, busy, progress, invoke } = useReplayChannel(onUnpaired);
  if (!state) return <p className="feedback" role="status">{fault || (state === null ? "本地回放服务尚未启动" : "正在读取回放状态…")}</p>;
  const run = (action: string, data?: Record<string, unknown>) => void invoke(action, data).catch(() => {});
  const blocked = busy || !!fault || !!state.busy;
  const canPlay = state.configured && state.paired && state.obsReady && state.peerReady && !state.playing && !blocked;
  const stopping = busy && progress?.action === "stop";
  const status = progress?.phase === "sending" ? "正在发送回放指令…"
    : progress?.phase === "confirming" ? "正在确认桌面是否收到指令…"
    : stopping ? "正在返回直播…"
    : state.playing ? replayIsPreparing(state) ? "正在准备回放…" : "回放上屏中"
    : progress?.phase === "pending" ? "正在准备回放…"
    : progress?.phase === "cancelled" ? "播放已取消"
    : progress?.action === "stop" && progress.phase === "succeeded" ? "回放已结束"
    : "";
  return <div className="panel-stack">
    {(progress?.error || fault || state.error) && <p className="feedback error" role="alert">{progress?.error || fault || state.error}</p>}
    <Card title="回放控制" icon={<Film size={18} />} aside={status && <span className="pill active" role="status">{status}</span>}>
      <div className="replay-tags">
        <span className={state.paired ? "pill active" : "pill"}>{state.paired ? "副机已配对" : "等待副机"}</span>
        <span className={state.peerReady ? "pill active" : "pill"}>{state.peerReady ? "录制就绪" : "录制未就绪"}</span>
        <span className={state.obsReady ? "pill active" : "pill"}>{state.obsReady ? "OBS 就绪" : "OBS 未就绪"}</span>
      </div>
      <div className="replay-transport-host">
        <ReplayTransport state={blocked ? { ...state, busy: "lan" } : state} invoke={invoke} />
      </div>
      <div className="actions replay-actions">
        <button type="button" className="control primary" disabled={!state.latestRecordedRound || !canPlay} onClick={() => run("play-last-round")}>
          <Play size={16} />播放最后一回合
        </button>
        {(state.playing || stopping) && <button type="button" className="control danger" disabled={stopping || state.busy === "stop"} onClick={() => run("stop")}><Square size={15} />返回直播</button>}
      </div>
      {state.latestRecordedRound && <p className="card-detail">{state.latestRecordedRound.label.replace(/:(\d+)$/, " · 第 $1 回合")} · {state.latestRecordedRound.count} 段</p>}
    </Card>
    <Card title="副机片段" icon={<ListVideo size={18} />}>
      {state.clips.length ? <ul className="clip-list">{state.clips.map(clip => <li key={clip.id}>
        <div><strong>{clip.player || "选手"}{(clip.count ?? 1) > 1 && ` · ${clip.count} 杀`}</strong>
          <small>{clip.round.replace(/:(\d+)$/, " · 第 $1 回合")} · {clip.confirmed ? "视角已确认" : "视角未确认"}</small></div>
        <button type="button" className="control" disabled={!canPlay} aria-label={`播放 ${clip.player || "选手"} 的片段`}
          onClick={() => run("play", { id: clip.id })}><Play size={15} />播放</button>
      </li>)}</ul> : <p className="card-detail">等待副机录制片段。</p>}
    </Card>
  </div>;
}

const observerControls = [
  ["autoSwitchEnabled", "自动击杀预测切人", Target],
  ["cinematicEnabled", "自动第三人称运镜", Video],
  ["manualSuppressEnabled", "摄像机抑制", Shield],
] as const;

type ObserverStatus = { available: false } | {
  available: true;
  switches: Record<(typeof observerControls)[number][0], boolean>;
  mode: "live" | "demo_replay";
  live: boolean;
  hlaeConnected: boolean;
  source: string;
  map: string | null;
  round: number | null;
  observed: string | null;
  recommendation: string | null;
  killProbability: number | null;
  cinematicActive: boolean;
  cinematicName: string | null;
  recordingMode: boolean;
  manualSuppressRemainingMs: number;
};

function Observer({ onUnpaired }: { onUnpaired: () => void }) {
  const { state, busy, fault, error, send } = useChannel<ObserverStatus>("observer", true, 450, onUnpaired);
  if (!state) return <p className={fault ? "feedback error" : "feedback"} role="status">{fault || "正在读取 AI 导播状态…"}</p>;
  if (!state.available) return <Card title="AI 导播" icon={<LockKeyhole size={18} />}>
    <p className="card-detail">AI 导播仅对旗舰版开放。</p>
  </Card>;
  const map = state.map ? state.map.replace(/^de_/, "").toUpperCase() : "—";
  const source = state.mode === "demo_replay" ? "Demo 回放" : state.live ? state.source === "hlae" ? "HLAE 实况" : "GSI 实况" : "等待比赛";
  return <div className="panel-stack observer-panel">
    {(fault || error) && <p className="feedback error" role="alert">{fault || error}</p>}
    <Card title="自动控制" icon={<Bot size={18} />}>
      <div className="observer-controls">
        {observerControls.map(([control, label, Icon]) => <Switch key={control} label={label} icon={<Icon size={17} />}
          value={state.switches[control]} disabled={busy || !!fault}
          onChange={enabled => void send({ control, enabled }).catch(() => {})} />)}
      </div>
      {state.manualSuppressRemainingMs > 0 && <p className="card-detail observer-suppression" role="status">
        手动切人保护中 · {(state.manualSuppressRemainingMs / 1000).toFixed(1)} 秒
      </p>}
    </Card>
    <Card title="实时状态" icon={<Radio size={18} />}
      aside={<span className={state.hlaeConnected ? "pill active" : "pill"}>{state.hlaeConnected ? "HLAE 已连接" : "HLAE 未连接"}</span>}>
      <div className="observer-source">
        <strong>{map}{state.round ? ` · 第 ${state.round} 回合` : ""}</strong>
        <span>{source}{state.recordingMode ? " · 打点模式" : ""}</span>
      </div>
      <dl className="observer-stats">
        <div><dt>当前观战</dt><dd>{state.observed || "—"}</dd></div>
        <div><dt>AI 推荐视角</dt><dd>{state.recommendation || "—"}</dd></div>
        <div><dt>最高击杀概率</dt><dd>{state.killProbability === null ? "—" : `${Math.round(state.killProbability * 100)}%`}</dd></div>
        <div><dt>当前运镜</dt><dd>{state.cinematicActive ? state.cinematicName || "播放中" : "待机"}</dd></div>
      </dl>
    </Card>
  </div>;
}

function Pairing({ onPaired }: { onPaired: () => void }) {
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function pair(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      await request("pair", { code });
      onPaired();
    } catch (issue) {
      setError(message(issue));
    } finally {
      setPending(false);
    }
  }
  return <div className="pairing">
    <div className="pairing-icon"><Link2 size={27} /></div>
    <h2>与桌面 Studio 配对</h2>
    <p>在桌面「导播随身控制台」中查看本次配对码。</p>
    <form onSubmit={event => void pair(event)}>
      <label htmlFor="pair-code">六位配对码</label>
      <Input id="pair-code" className="pair-code" type="text" inputMode="numeric" autoComplete="one-time-code"
        maxLength={6} pattern="[0-9]{6}" placeholder="000000" required value={code}
        onChange={event => setCode(event.target.value.replace(/\D/g, ""))} />
      {error && <p className="feedback error" role="alert">{error}</p>}
      <button className="control primary" disabled={pending || code.length !== 6}>{pending ? "正在配对…" : "连接 Studio"}</button>
    </form>
  </div>;
}

function Desk({ onUnpaired }: { onUnpaired: () => void }) {
  const [tab, setTab] = useState<"director" | "replay" | "game" | "observer" | "listenin">("director");
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState("");
  const channel = useChannel<DirectorStatus>("director", true, 1000, onUnpaired);
  const reconnecting = !!channel.fault && !channel.timedOut;
  function navigate(next: typeof tab) {
    if (next === tab) return;
    setTab(next);
    window.scrollTo(0, 0);
  }
  async function disconnect() {
    setDisconnecting(true);
    setError("");
    try {
      await request("disconnect", {});
      onUnpaired();
    } catch (issue) {
      if (issue instanceof LanError && issue.status === 401) onUnpaired();
      else setError(message(issue));
    } finally {
      setDisconnecting(false);
    }
  }
  return <>
    <div className="console-toolbar">
      <nav className="console-nav" aria-label="控制台页面">
        <button type="button" aria-current={tab === "director" ? "page" : undefined} onClick={() => navigate("director")}><Monitor size={17} />导播</button>
        <button type="button" aria-current={tab === "replay" ? "page" : undefined} onClick={() => navigate("replay")}><Film size={17} />回放</button>
        <button type="button" aria-current={tab === "game" ? "page" : undefined} onClick={() => navigate("game")}><Crosshair size={17} />比赛</button>
        <button type="button" aria-current={tab === "observer" ? "page" : undefined} onClick={() => navigate("observer")}><Bot size={17} />AI 导播</button>
        <button type="button" aria-current={tab === 'listenin' ? 'page' : undefined} onClick={() => navigate('listenin')}><Radio size={17} />语音文字</button>
      </nav>
    </div>
    <main className="console-main">
      <div className="connection-row" role="status">
        <span className={reconnecting ? "connection offline" : "connection"}>
          {reconnecting ? <WifiOff size={16} /> : <Wifi size={16} />}
          {channel.timedOut ? channel.fault : reconnecting ? "正在重连" : channel.state ? "已连接 Studio" : "正在连接"}
        </span>
        {channel.state && <span className={channel.state.outputActive ? "pill active" : "pill"}>
          {channel.state.outputActive ? "UI 已启用" : "UI 已停用"}
        </span>}
      </div>
      <div hidden={tab !== "director"}><Director channel={channel} /></div>
      {tab === "replay" && <Replay onUnpaired={onUnpaired} />}
      {tab === "game" && <Game onUnpaired={onUnpaired} />}
      {tab === "observer" && <Observer onUnpaired={onUnpaired} />}
      {tab === 'listenin' && <ListenInPanel mobile request={listenMobileRequest} chatRequest={chatMobileRequest} />}
      <footer className="console-footer">
        {error && <p className="feedback error" role="alert">{error}</p>}
        <button type="button" className="text-button" disabled={disconnecting} onClick={() => void disconnect()}>断开此设备</button>
      </footer>
    </main>
  </>;
}

function App() {
  const [phase, setPhase] = useState<"loading" | "pair" | "paired">("loading");
  useEffect(() => {
    let active = true;
    void request("director").then(() => {
      if (active) setPhase("paired");
    }).catch(() => {
      if (active) setPhase("pair");
    });
    return () => { active = false; };
  }, []);
  return <div className="console-shell">
    <header className="console-header">
      <div className="console-icon"><RadioTower size={23} /></div>
      <div><span>FLUENT STUDIO</span><h1>导播随身控制台</h1></div>
    </header>
    {phase === "paired"
      ? <Desk onUnpaired={() => setPhase("pair")} />
      : <main className="console-main">{phase === "pair"
        ? <Pairing onPaired={() => setPhase("paired")} />
        : <p className="feedback" role="status">正在连接 Studio…</p>}</main>}
  </div>;
}

createRoot(document.getElementById("root")!).render(<LanguageGate><App /></LanguageGate>);
