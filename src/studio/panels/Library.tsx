import {
  ArrowDownToLine,
  Check,
  Plus,
  Save,
  Search,
  Trash2,
  UserRound,
  UsersRound,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isSteamId } from "../../../shared/library.mjs";
import { api } from "../../state/store";
import "../../styles/library.css";
import type { Library as LibraryData, PoolPlayer, PoolTeam } from "../../types";
import { AssetField, Card, Toggle } from "../controls";
import type { PanelContext } from "../types";
import RosterPicker from "../RosterPicker";
import PlayerCameraSettings from "../PlayerCameraSettings";
import AvatarJsonField from '../AvatarJsonField';

const emptyPlayer: PoolPlayer = {
  steamId: "",
  name: "",
  realName: "",
  country: "",
  avatar: "",
  portrait: "",
  cameraUrl: "",
  cameraEnabled: true,
};
const emptyTeam = (): PoolTeam => ({
  id: `team-${crypto.randomUUID()}`,
  name: "",
  short: "",
  logo: "",
  color: "#9bdcf1",
  roster: [],
});
export default function Library({ context: c }: { context: PanelContext }) {
  const [kind, setKind] = useState<"players" | "teams">("players"),
    [search, setSearch] = useState(""),
    [player, setPlayer] = useState<PoolPlayer | null>(null),
    [team, setTeam] = useState<PoolTeam | null>(null),
    [editingId, setEditingId] = useState(""),
    [dirty, setDirty] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false),
    [note, setNote] = useState(""),
    [pending, setPending] = useState(false);
  const data = c.settings.library;
  const draftRevision = useRef(0);
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("fluent-library-dirty", { detail: dirty }),
    );
    return () => {
      window.dispatchEvent(
        new CustomEvent("fluent-library-dirty", { detail: false }),
      );
    };
  }, [dirty]);
  const choose = (entry: PoolPlayer | PoolTeam, isNew = false) => {
    if (dirty) {
      setNote("有未保存的修改，请先保存或取消。");
      return;
    }
    setConfirmDelete(false);
    setEditingId(isNew ? "" : "steamId" in entry ? entry.steamId : entry.id);
    "steamId" in entry
      ? (setPlayer({ ...entry }), setTeam(null))
      : (setTeam({ ...entry, roster: [...entry.roster] }), setPlayer(null));
    setDirty(isNew);
    setNote("");
  };
  const changePlayer = (patch: Partial<PoolPlayer>) => {
    draftRevision.current++;
    setPlayer((p) => (p ? { ...p, ...patch } : null));
    setDirty(true);
  };
  const changeTeam = (patch: Partial<PoolTeam>) => {
    draftRevision.current++;
    setTeam((t) => (t ? { ...t, ...patch } : null));
    setDirty(true);
  };
  // 以最初选中的 ID 判断更新目标，并按草稿版本保留保存期间产生的新编辑。
  const save = () =>
    void c.run(async () => {
      setPending(true);
      const submittedRevision = draftRevision.current;
      try {
        let next: LibraryData;
        if (player) {
          if (!isSteamId(player.steamId))
            throw new Error(
              "SteamID64 必须为 17 位数字字符串，以 7656119 开头",
            );
          if (
            !editingId &&
            data.players.some((p) => p.steamId === player.steamId)
          )
            throw new Error("该 SteamID 已在选手池中，请选择现有条目编辑");
          next = {
            ...data,
            players: editingId
              ? data.players.map((p) => (p.steamId === editingId ? player : p))
              : [...data.players, player],
          };
        } else if (team)
          next = {
            ...data,
            teams: editingId
              ? data.teams.map((t) => (t.id === editingId ? team : t))
              : [...data.teams, team],
          };
        else return;
        await api("library", "PUT", next);
        setEditingId(player?.steamId || team!.id);
        const hasNewEdits = draftRevision.current !== submittedRevision;
        setDirty(hasNewEdits);
        setNote(
          hasNewEdits ? "已保存；之后的修改仍待保存。" : "已保存到本机。",
        );
      } finally {
        setPending(false);
      }
    });
  // 移除选手时同时清理战队池中引用该 SteamID 的阵容。
  const remove = () =>
    void c.run(async () => {
      if (!confirmDelete) {
        setConfirmDelete(true);
        return;
      }
      const next = player
        ? {
            players: data.players.filter((p) => p.steamId !== editingId),
            teams: data.teams.map((t) => ({
              ...t,
              roster: t.roster.filter((id) => id !== editingId),
            })),
          }
        : { ...data, teams: data.teams.filter((t) => t.id !== editingId) };
      await api("library", "PUT", next);
      setPlayer(null);
      setTeam(null);
      setEditingId("");
      setDirty(false);
      setNote("已从池中移除。");
      setConfirmDelete(false);
    });
  const list =
    kind === "players"
      ? data.players.filter((p) =>
          `${p.steamId} ${p.name} ${p.realName}`
            .toLowerCase()
            .includes(search.toLowerCase()),
        )
      : data.teams.filter((t) =>
          `${t.name} ${t.short}`.toLowerCase().includes(search.toLowerCase()),
        );
  return (
    <div className="settings-layout">
      <div className="library-toolbar">
        <div className="library-tabs">
          <button
            className={kind === "players" ? "selected" : ""}
            onClick={() => {
              if (dirty) {
                setNote("请先保存或取消修改。");
                return;
              }
              setKind("players");
              setPlayer(null);
              setTeam(null);
              setSearch("");
            }}
          >
            <UserRound size={15} />
            选手池 <b>{data.players.length}</b>
          </button>
          <button
            className={kind === "teams" ? "selected" : ""}
            onClick={() => {
              if (dirty) {
                setNote("请先保存或取消修改。");
                return;
              }
              setKind("teams");
              setPlayer(null);
              setTeam(null);
              setSearch("");
            }}
          >
            <UsersRound size={15} />
            战队池 <b>{data.teams.length}</b>
          </button>
        </div>
        <button
          className="button secondary"
          onClick={() =>
            void c.run(async () => {
              const result = await api<{
                added: number;
                updated: number;
                skipped: number;
              }>("library/import-current", "POST", {});
              setNote(
                `新增 ${result.added} 人，匹配 ${result.updated} 人，跳过 ${result.skipped} 个无效 ID`,
              );
            })
          }
        >
          <ArrowDownToLine size={14} />
          从当前 GSI 收录
        </button>
        <button
          className="button primary"
          onClick={() =>
            choose(kind === "players" ? { ...emptyPlayer } : emptyTeam(), true)
          }
        >
          <Plus size={15} />
          {kind === "players" ? "添加选手" : "添加战队"}
        </button>
      </div>
      {note && (
        <p className="library-note" role="status">
          {note}
        </p>
      )}
      <div className="library-layout">
        <section className="card library-list">
          <label className="library-search">
            <Search size={15} />
            <input
              aria-label="搜索池"
              placeholder={
                kind === "players" ? "搜索 SteamID / 昵称" : "搜索战队名称"
              }
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="library-items">
            {list.length ? (
              list.map((entry) => {
                const isPlayer = "steamId" in entry,
                  key = isPlayer ? entry.steamId : entry.id;
                return (
                  <button
                    key={key}
                    className={editingId === key ? "selected" : ""}
                    onClick={() => choose(entry)}
                  >
                    <div className="pool-thumb">
                      {(isPlayer ? entry.avatar : entry.logo) ? (
                        <img
                          src={isPlayer ? entry.avatar : entry.logo}
                          alt=""
                        />
                      ) : isPlayer ? (
                        <UserRound size={23} />
                      ) : (
                        <UsersRound size={23} />
                      )}
                    </div>
                    <span>
                      <strong>{entry.name}</strong>
                      <small>
                        {isPlayer
                          ? entry.steamId
                          : `${entry.short} · ${entry.roster.length} 名选手`}
                      </small>
                    </span>
                    {editingId === key && <Check size={15} />}
                  </button>
                );
              })
            ) : (
              <div className="pool-empty">
                <UsersRound size={30} />
                <strong>{search ? "没有匹配条目" : "池中还没有条目"}</strong>
                <p>手动添加 SteamID64，或在游戏连接后收录当前选手。</p>
              </div>
            )}
          </div>
        </section>
        <Card
          title={
            player ? "选手档案" : team ? "战队档案" : "以 SteamID64 为唯一身份"
          }
          kicker="PERSISTENT LIBRARY"
          className="library-editor"
        >
          {player ? (
            <>
              <div className="pool-editor-header">
                <div className="pool-large-thumb">
                  {player.avatar ? (
                    <img src={player.avatar} alt="" />
                  ) : (
                    <UserRound size={40} />
                  )}
                </div>
                <div>
                  <strong>{player.name || "新选手"}</strong>
                  <p>
                    {editingId
                      ? "SteamID 已锁定，改名不会生成重复条目"
                      : "请输入选手的 17 位 SteamID"}
                  </p>
                </div>
              </div>
              <div className="form-grid">
                <Input
                  label="SteamID64"
                  value={player.steamId}
                  onChange={(v) => changePlayer({ steamId: v.trim() })}
                  disabled={!!editingId || pending}
                  placeholder="76561198000000000"
                />
                <Input
                  label="比赛显示名"
                  value={player.name}
                  onChange={(v) => changePlayer({ name: v })}
                />
                <Input
                  label="真实姓名（可选）"
                  value={player.realName}
                  onChange={(v) => changePlayer({ realName: v })}
                />
                <Input
                  label="国家 / 地区（可选）"
                  value={player.country}
                  onChange={(v) => changePlayer({ country: v })}
                />
              </div>
              <div className="player-coach-setting">
                <div><strong>设为教练</strong><p className="hint">保存后，从 GSI 选手列表和直播侧栏排除此 SteamID。</p></div>
                <Toggle label="设为教练" checked={player.isCoach === true} onChange={(isCoach) => changePlayer({ isCoach })} disabled={pending} />
              </div>
              <AssetField
                label="选手头像"
                value={player.avatar}
                onSave={(avatar) => changePlayer({ avatar })}
              />
              <AssetField
                label="选手半身立绘"
                value={player.portrait || ""}
                onSave={(portrait) => changePlayer({ portrait })}
              />
              <AvatarJsonField key={player.steamId} steamId={player.steamId} url={player.avatarJsonUrl} field={player.avatarJsonPath} onChange={changePlayer} />
              <p className="hint">
                半身立绘按 SteamID64 绑定，独立显示在观战信息条上方。透明 PNG
                可保留轮廓，不受摄像头和备用头像开关影响。
              </p>
              <PlayerCameraSettings
                key={player.steamId || "new"}
                player={player}
                onChange={changePlayer}
              />
              <p className="hint">
                显示优先级：当前赛事别名 → 选手池名字 → GSI 名字。头像与昵称按
                SteamID 匹配。
              </p>
            </>
          ) : team ? (
            <>
              <div className="pool-editor-header">
                <div className="pool-large-thumb">
                  {team.logo ? (
                    <img src={team.logo} alt="" />
                  ) : (
                    <UsersRound size={40} />
                  )}
                </div>
                <div>
                  <strong>{team.name || "新战队"}</strong>
                  <p>将已有 SteamID 组成阵容，可一键套用到比赛 A / B。</p>
                </div>
              </div>
              <AssetField
                label="战队队标"
                value={team.logo}
                onSave={(logo) => changeTeam({ logo })}
              />
              <div className="form-grid">
                <Input
                  label="完整队名"
                  value={team.name}
                  onChange={(v) => changeTeam({ name: v })}
                />
                <Input
                  label="战队缩写"
                  value={team.short}
                  onChange={(v) => changeTeam({ short: v })}
                />
                <label className="field">
                  <span>品牌颜色</span>
                  <input
                    aria-label="战队品牌颜色"
                    type="color"
                    value={team.color}
                    onChange={(e) => changeTeam({ color: e.target.value })}
                  />
                </label>
              </div>
              <RosterPicker
                players={data.players}
                value={team.roster}
                onChange={(roster) => changeTeam({ roster })}
              />
              {editingId && (
                <div className="apply-team-actions">
                  {(["A", "B"] as const).map((slot) => (
                    <button
                      key={slot}
                      className="button secondary"
                      disabled={dirty}
                      onClick={() =>
                        void c.run(
                          () =>
                            api("library/apply", "POST", {
                              id: editingId,
                              slot,
                            }),
                          `已套用到队伍 ${slot}`,
                        )
                      }
                    >
                      套用到队伍 {slot}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="library-intro">
              <UserRound size={50} />
              <h2>一个 ID，一份档案。</h2>
              <p>
                同名选手不会混淆，改名和换观战槽位也不会丢失头像与战队关联。选手与战队池随配置一起备份，并在重启后恢复。
              </p>
            </div>
          )}
          {(player || team) && (
            <div className="pool-savebar">
              <button
                className="button primary"
                disabled={!dirty || pending}
                onClick={save}
              >
                <Save size={15} />
                保存档案
              </button>
              <button
                className="button secondary"
                disabled={pending}
                onClick={() => {
                  setPlayer(null);
                  setTeam(null);
                  setEditingId("");
                  setDirty(false);
                  setConfirmDelete(false);
                }}
              >
                取消编辑
              </button>
              {editingId && (
                <button
                  className="button danger"
                  disabled={pending}
                  onClick={remove}
                >
                  <Trash2 size={14} />
                  {confirmDelete ? "确认移除" : "移除条目"}
                </button>
              )}
              {dirty && <span>有未保存修改</span>}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
function Input({
  label,
  value,
  onChange,
  disabled = false,
  placeholder = "",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        placeholder={placeholder}
      />
    </label>
  );
}
