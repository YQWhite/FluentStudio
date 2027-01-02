import { InputGroup, InputGroupInput, InputGroupAddon } from '@/components/ui/input-group';
import { Input } from '@/components/ui/input';
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, ImagePlus, Layers3, Radio, RotateCcw, Save, Search, UserRound } from "lucide-react";
import { isSteamId } from "../../../shared/library.mjs";
import { api } from "../../state/store";
import { useAccount } from "../../state/account";
import type { Library, PoolPlayer } from "../../types";
import type { PanelContext } from "../types";
import { AssetField, Card, Toggle } from "../controls";
import "../../styles/customization.css";
import StudioPageSlots from '../StudioPageSlots';
import AvatarJsonField from '../AvatarJsonField';

interface Draft { steamId: string; name: string; avatar: string; portrait: string; isCoach: boolean; avatarJsonUrl: string; avatarJsonPath: string }
interface Entry extends Draft { live: boolean; saved: boolean; side: string; slot: number | null; liveName: string }
type Target = { steamId?: string; section?: string };
const emptyDraft: Draft = { steamId: "", name: "", avatar: "", portrait: "", isCoach: false, avatarJsonUrl: '', avatarJsonPath: 'avatar' };
const signature = (value: Draft) => JSON.stringify(value);
// 旧版单独覆盖的昵称和头像优先，立绘和教练标记从选手档案读取。
function playerDraft(player: PoolPlayer | undefined, fallback: Entry | undefined, steamId: string, legacy?: { name?: string; avatar?: string }): Draft {
  return { steamId, name: legacy?.name || player?.name || fallback?.name || "", avatar: legacy?.avatar || player?.avatar || "", portrait: player?.portrait || "", isCoach: player?.isCoach === true, avatarJsonUrl: player?.avatarJsonUrl || '', avatarJsonPath: player?.avatarJsonPath ?? 'avatar' };
}

export default function Customization({ context: c }: { context: PanelContext }) {
  const account = useAccount();
  const canvasAllowed = true;
  const entries = useMemo(() => {
    const found = new Map<string, Entry>();
    for (const player of c.settings.library.players) found.set(player.steamId, { ...playerDraft(player, undefined, player.steamId, c.settings.players[player.steamId]), live: false, saved: true, side: "", slot: null, liveName: "" });
    for (const player of c.match.players) {
      if (!isSteamId(player.id)) continue;
      const saved = found.get(player.id);
      found.set(player.id, { ...playerDraft(c.settings.library.players.find(entry => entry.steamId === player.id), saved, player.id, c.settings.players[player.id]), name: c.settings.players[player.id]?.name || saved?.name || player.name, live: true, saved: !!saved, side: player.team, slot: player.slot, liveName: player.name });
    }
    return [...found.values()].sort((a, b) => Number(b.live) - Number(a.live) || (a.slot ?? 999) - (b.slot ?? 999) || a.name.localeCompare(b.name));
  }, [c.settings.library.players, c.settings.players, c.match.players]);
  const [search, setSearch] = useState(""), [filter, setFilter] = useState<"all" | "live">("all"), [idInput, setIdInput] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null), [baseline, setBaseline] = useState<Draft>(emptyDraft);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [error, setError] = useState("");
  const revision = useRef(0), selectedRef = useRef<Draft | null>(draft), dirtyRef = useRef(false), currentEntries = useRef(entries), library = useRef(c.settings.library);
  const legacy = useRef(c.settings.players); legacy.current = c.settings.players;
  selectedRef.current = draft; currentEntries.current = entries; library.current = c.settings.library;
  const dirty = !!draft && signature(draft) !== signature(baseline); dirtyRef.current = dirty;
  const panel = useRef<HTMLElement>(null);
  const matches = entries.filter((entry) => (filter === "all" || entry.live) && `${entry.steamId} ${entry.name} ${entry.liveName}`.toLowerCase().includes(search.trim().toLowerCase()));
  const selected = entries.find((entry) => entry.steamId === draft?.steamId);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("fluent-customization-dirty", { detail: dirty }));
    return () => { window.dispatchEvent(new CustomEvent("fluent-customization-dirty", { detail: false })); };
  }, [dirty]);
  function choose(steamId: string) {
    if (!isSteamId(steamId)) { setError("请输入有效的 17 位 SteamID64（以 7656119 开头）。"); return false; }
    if (dirtyRef.current) { setError("有未保存的素材修改，请先保存或取消。"); return false; }
    const profile = library.current.players.find((player) => player.steamId === steamId), live = currentEntries.current.find((entry) => entry.steamId === steamId);
    const value = playerDraft(profile, live, steamId, legacy.current[steamId]);
    revision.current++; selectedRef.current = value; setDraft(value); setBaseline(value); setIdInput(steamId); setNotice(""); setError("");
    return true;
  }
  useEffect(() => {
    const listener = (event: Event) => {
      const target = (event as CustomEvent<Target>).detail || {};
      if (target.steamId && !choose(target.steamId)) return;
      if (target.section === "portrait" || target.section === "avatar") requestAnimationFrame(() => panel.current?.querySelector(`[data-customization-section="${target.section}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
    };
    window.addEventListener("fluent-customization-target", listener);
    window.dispatchEvent(new CustomEvent("fluent-customization-ready"));
    return () => window.removeEventListener("fluent-customization-target", listener);
  }, []);
  useEffect(() => {
    const selectedDraft = selectedRef.current;
    if (!selectedDraft || dirtyRef.current) return;
    const next = playerDraft(c.settings.library.players.find((player) => player.steamId === selectedDraft.steamId), currentEntries.current.find((entry) => entry.steamId === selectedDraft.steamId), selectedDraft.steamId, c.settings.players[selectedDraft.steamId]);
    if (signature(next) !== signature(selectedDraft)) { setDraft(next); setBaseline(next); }
  }, [c.settings.library.players, c.settings.players]);
  // 按 SteamID 丢弃切换选手后才返回的素材上传结果，避免覆盖当前草稿。
  function change(steamId: string, patch: Partial<Draft>) {
    if (selectedRef.current?.steamId !== steamId) return;
    revision.current++;
    setDraft((value) => value?.steamId === steamId ? { ...value, ...patch } : value);
    setNotice(""); setError("");
  }
  function cancel() {
    if (!draft || busy) return;
    const next = playerDraft(c.settings.library.players.find((player) => player.steamId === draft.steamId), selected, draft.steamId, c.settings.players[draft.steamId]);
    revision.current++; setDraft(next); setBaseline(next); setError(""); setNotice("已取消未保存的素材修改。");
  }
  // 成功后从服务端结果更新基线，只在期间没有新编辑且仍选中同一人时替换草稿。
  async function save() {
    if (!draft || !dirty || busy) return;
    const submitted = { ...draft }, submittedRevision = revision.current;
    const existing = c.settings.library.players.find((player) => player.steamId === submitted.steamId);
    if (!submitted.name.trim() && (existing || !submitted.isCoach)) { setError("请填写选手显示名。"); return; }
    const body: { steamId: string; name?: string; avatar?: string; portrait?: string; isCoach?: boolean; avatarJsonUrl?: string; avatarJsonPath?: string } = { steamId: submitted.steamId };
    if (submitted.name.trim() && (!existing || submitted.name !== baseline.name)) body.name = submitted.name.trim();
    if (!existing || submitted.avatar !== baseline.avatar) body.avatar = submitted.avatar;
    if (!existing || submitted.portrait !== baseline.portrait) body.portrait = submitted.portrait;
    if (submitted.isCoach !== baseline.isCoach) body.isCoach = submitted.isCoach;
    if (submitted.avatarJsonUrl !== baseline.avatarJsonUrl) body.avatarJsonUrl = submitted.avatarJsonUrl;
    if (submitted.avatarJsonPath !== baseline.avatarJsonPath) body.avatarJsonPath = submitted.avatarJsonPath;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api<Library>("customization/player", "POST", body);
      const stored = result.players.find((player) => player.steamId === submitted.steamId);
      if (!stored) throw new Error("服务未返回已保存的选手，请重新读取。");
      const remainingLegacy = { ...c.settings.players[submitted.steamId] };
      if (Object.hasOwn(body, "name")) delete remainingLegacy.name;
      if (Object.hasOwn(body, "avatar")) delete remainingLegacy.avatar;
      const saved = playerDraft(stored, undefined, submitted.steamId, remainingLegacy);
      setBaseline(saved);
      if (revision.current === submittedRevision && selectedRef.current?.steamId === submitted.steamId) setDraft(saved);
      setNotice(revision.current === submittedRevision ? "素材已按 SteamID64 保存，节目画面会自动更新。" : "本次素材已保存，之后的修改仍待保存。");
    } catch (issue) { setError(issue instanceof Error ? issue.message : "素材保存失败，请重试。"); }
    finally { setBusy(false); }
  }
  return <div className="customization-page" data-testid="customization-page" data-tour="assets-layout">
    <StudioPageSlots section="customize" settings={c.settings}>
    <div className="customization-intro"><div><span className="customization-kicker">CUSTOMIZATION / PLAYER ASSETS</span><h2>让每位选手都有自己的画面</h2><p>用 SteamID64 绑定头像与半身立绘，观战切人、换边和昵称变化时自动跟随选手。</p></div><ImagePlus size={27} /></div>
    <div className="customization-layout">
      <section className="customization-picker" aria-label="选择自定义选手">
        <header><strong>选手素材库</strong><span>{entries.length} 位</span></header>
        <InputGroup className="customization-search"><InputGroupAddon><Search size={14} /></InputGroupAddon><InputGroupInput aria-label="搜索选手素材" placeholder="SteamID64 / 昵称" value={search} onChange={(event) => setSearch(event.target.value)} /></InputGroup>
        <div className="customization-filters"><button type="button" className={filter === "all" ? "selected" : ""} onClick={() => setFilter("all")}>全部选手</button><button type="button" className={filter === "live" ? "selected" : ""} onClick={() => setFilter("live")}><Radio size={12} />当前比赛</button></div>
        <div className="customization-player-list">{matches.length ? matches.map((entry) => <button type="button" key={entry.steamId} data-steamid={entry.steamId} className={`customization-player${draft?.steamId === entry.steamId ? " selected" : ""}`} onClick={() => choose(entry.steamId)}>
          <span className="customization-thumb">{entry.avatar ? <img src={entry.avatar} alt="" /> : <UserRound size={20} />}</span><span><strong>{entry.name}</strong><small>{entry.steamId}</small><em>{entry.live ? `${entry.side} · 当前比赛` : "已保存素材"}</em></span>{draft?.steamId === entry.steamId && <Check size={15} />}
        </button>) : <div className="customization-empty"><UserRound size={26} /><strong>{search ? "没有找到匹配选手" : filter === "live" ? "当前没有真实比赛选手" : "还没有保存选手素材"}</strong><p>连接 GSI 后可直接选择当前选手，也可在下方输入 SteamID64。</p></div>}</div>
        <form className="customization-add" onSubmit={(event) => { event.preventDefault(); choose(idInput.trim()); }}><label>指定 SteamID64<Input aria-label="指定 SteamID64" inputMode="numeric" maxLength={17} placeholder="76561198000000000" value={idInput} onChange={(event) => setIdInput(event.target.value)} /></label><button type="submit" className="button secondary">打开素材档案<ArrowUpRight size={13} /></button></form>
      </section>
      <section className="customization-editor" ref={panel}>
        <Card title={draft ? `${draft.name || "选手"} · 素材档案` : "选手头像与立绘"} kicker="STEAMID64 LINKED ASSETS">
          {draft ? <>
            <div className="customization-identity"><span className="customization-large-thumb">{draft.avatar ? <img src={draft.avatar} alt="当前选手头像" /> : <UserRound size={32} />}</span><div><strong>{draft.name || "新建选手"}</strong><code>{draft.steamId}</code><span>{selected?.live ? "当前比赛中的选手" : selected?.saved ? "选手池中的固定素材" : "首次保存后加入选手池"}</span></div>{dirty && <b>未保存</b>}</div>
            <label className="customization-name">选手显示名<Input aria-label="自定义选手显示名" maxLength={60} value={draft.name} onChange={(event) => change(draft.steamId, { name: event.target.value })} /></label>
            <div className="player-coach-setting">
              <div><strong>设为教练</strong><p className="hint">保存后，从 GSI 选手列表和直播侧栏排除此 SteamID。</p></div>
              <Toggle label="设为教练" checked={draft.isCoach} onChange={(isCoach) => change(draft.steamId, { isCoach })} disabled={busy} />
            </div>
            <div className="customization-uploads"><section data-customization-section="avatar"><AssetField key={`${draft.steamId}:avatar`} label="绑定头像" value={draft.avatar} onSave={(avatar) => change(draft.steamId, { avatar })} /><p>用于双侧选手栏、观战卡备用头像、暂停装备表与阵容介绍。</p></section><section data-customization-section="portrait"><AssetField key={`${draft.steamId}:portrait`} label="绑定半身立绘" value={draft.portrait} onSave={(portrait) => change(draft.steamId, { portrait })} /><p>用于当前观战卡上方的独立立绘。透明 PNG 可保留人物轮廓。</p></section></div>
            <AvatarJsonField key={draft.steamId} steamId={draft.steamId} url={draft.avatarJsonUrl} field={draft.avatarJsonPath} onChange={patch => change(draft.steamId, patch)} />
            {error && <p role="alert" className="customization-error">{error}</p>}
            {notice && <p role="status" className="customization-notice"><Check size={15} />{notice}</p>}
            <div className="customization-savebar"><span>素材绑定当前 SteamID64</span><button type="button" className="button secondary" onClick={cancel} disabled={!dirty || busy}><RotateCcw size={14} />取消修改</button><button type="button" className="button primary" onClick={() => void save()} disabled={!dirty || busy}><Save size={14} />{busy ? "正在保存…" : "保存选手素材"}</button></div>
          </> : <div className="customization-select-hint"><UserRound size={40} /><h3>先选择一位选手</h3><p>从左侧选择已保存或当前 GSI 比赛中的选手，或输入 SteamID64 新建素材档案。</p>{error && <p role="alert" className="customization-error">{error}</p>}</div>}
        </Card>
        <div className="customization-links"><div><Layers3 size={20} /><span><strong>画布中的选手图片也可自动跟随</strong><p>专业版、开发者版和旗舰版均可在画布添加选手图片，选择当前观战选手、左右队伍槽位或固定 SteamID，分别读取头像与立绘。</p></span></div>{canvasAllowed ? <button type="button" className="button secondary" onClick={() => c.setTab("canvas")}>打开画布编辑<ArrowUpRight size={13} /></button> : <span className="customization-plan">画布编辑 · 专业版及以上可用</span>}</div>
        <div className="customization-data-note"><strong>一份素材，跟随每个比赛位置</strong><p>这里与选手池共用素材档案。修改显示名或头像后，当前选手会使用本次保存的内容。摄像头链接、阵容关系与其他个人资料继续保留。</p></div>
      </section>
    </div>
    </StudioPageSlots>
  </div>;
}
