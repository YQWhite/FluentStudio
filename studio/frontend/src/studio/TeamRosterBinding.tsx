import { useEffect, useState } from "react";
import { api } from "../state/store";
import type { PanelContext } from "./types";
import RosterPicker from "./RosterPicker";

export default function TeamRosterBinding({
  context,
  slot,
}: {
  context: PanelContext;
  slot: "A" | "B";
}) {
  const { settings, run, setTab } = context;
  const team = settings.teams[slot];
  const bound = settings.library.teams.find(
    (entry) => entry.id === team.poolId,
  );
  const roster = bound?.roster || team.roster || [];
  const [draft, setDraft] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const dirty =
    draft !== null && JSON.stringify(draft) !== JSON.stringify(roster);
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("fluent-roster-dirty", { detail: { slot, dirty } }),
    );
    return () => {
      window.dispatchEvent(
        new CustomEvent("fluent-roster-dirty", {
          detail: { slot, dirty: false },
        }),
      );
    };
  }, [slot, dirty]);
  // 通过同一次绑定请求更新本场阵容和战队池，确认成功后再清除草稿。
  const save = () =>
    void run(async () => {
      if (!draft) return;
      setPending(true);
      try {
        await api("library/bind-roster", "POST", { slot, roster: draft });
        setDraft(null);
        setMessage("阵容已绑定并保存到战队池。");
      } finally {
        setPending(false);
      }
    }, "阵容已绑定并保存到战队池。");
  return (
    <div className="match-roster-summary" data-team-roster={slot}>
      <strong>绑定阵容 · {roster.length} 人</strong>
      <p>
        {bound
          ? `已关联战队池：${bound.name}`
          : "绑定后会将当前战队与阵容一起存入战队池，下次可直接套用。"}
      </p>
      {draft ? (
        <>
          <RosterPicker
            label={`队伍 ${slot} 绑定选手`}
            players={settings.library.players}
            value={draft}
            onChange={setDraft}
            disabled={pending}
          />
          <div className="match-roster-actions">
            <button
              className="button primary"
              disabled={pending}
              onClick={save}
            >
              {pending ? "正在保存…" : "保存阵容绑定"}
            </button>
            <button
              className="button secondary"
              disabled={pending}
              onClick={() => setDraft(null)}
            >
              取消
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="lineup-names">
            {roster.map((id) => (
              <span key={id} title={id}>
                {settings.library.players.find((p) => p.steamId === id)?.name ||
                  id}
              </span>
            ))}
          </div>
          <div className="match-roster-actions">
            <button
              className="button secondary"
              onClick={() => {
                setDraft([...roster]);
                setMessage("");
              }}
            >
              选择绑定选手
            </button>
            <button
              className="button secondary"
              onClick={() => {
                setTab("match");
                const panel = document.querySelector<HTMLDetailsElement>('[data-match-section="library"]');
                if (panel) { panel.open = true; panel.scrollIntoView({ behavior: "smooth", block: "start" }); }
              }}
            >
              管理战队 / 选手池
            </button>
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
