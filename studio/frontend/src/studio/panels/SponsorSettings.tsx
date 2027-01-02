import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { Settings } from "../../types";
import { AssetField, Card, Field, Toggle } from "../controls";
import type { PanelContext } from "../types";
import "../../styles/sponsor-settings.css";

export default function SponsorSettings({
  context,
}: {
  context: PanelContext;
}) {
  const { settings, save } = context;
  const config = settings.sponsors;
  const items: Settings["sponsors"]["items"] =
    config.items.length || !settings.broadcast.sponsorLogo
      ? config.items
      : [
          {
            id: "legacy-sponsor",
            name: "合作伙伴",
            image: settings.broadcast.sponsorLogo,
          },
        ];
  // 首次编辑轮播列表时同时清除旧版单图字段，避免删空列表后旧赞助商重新出现。
  const updateItems = (next: typeof items) =>
    save({ sponsors: { items: next }, broadcast: { sponsorLogo: "" } });
  const update = (id: string, patch: Partial<(typeof items)[number]>) =>
    updateItems(
      items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  const move = (index: number, direction: number) => {
    const next = [...items];
    [next[index], next[index + direction]] = [
      next[index + direction],
      next[index],
    ];
    updateItems(next);
  };
  return (
    <Card title="赞助商横幅" kicker="PARTNER ROTATION">
      <div className="sponsor-settings-header">
        <div>
          <strong>右上角合作伙伴轮播</strong>
          <p>上传图片后按列表顺序轮播，图片保持透明背景。</p>
        </div>
        <Toggle
          label="显示赞助商横幅"
          checked={config.enabled}
          onChange={(enabled) => save({ sponsors: { enabled } })}
        />
      </div>
      <Field
        label="轮播间隔（秒）"
        type="number"
        value={config.interval}
        onSave={(value) =>
          save({
            sponsors: {
              interval: Math.min(120, Math.max(3, Number(value) || 10)),
            },
          })
        }
        suffix="3–120 秒"
      />
      <div className="sponsor-settings-list">
        {items.map((item, index) => (
          <section className="sponsor-settings-item" key={item.id}>
            <div className="sponsor-settings-item-heading">
              <span>{String(index + 1).padStart(2, "0")}</span>
              <div className="sponsor-settings-item-actions">
                <button
                  className="icon-button"
                  type="button"
                  aria-label={`上移赞助商 ${index + 1}`}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp size={15} />
                </button>
                <button
                  className="icon-button"
                  type="button"
                  aria-label={`下移赞助商 ${index + 1}`}
                  disabled={index === items.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown size={15} />
                </button>
                <button
                  className="icon-button"
                  type="button"
                  aria-label={`移除赞助商 ${index + 1}`}
                  onClick={() =>
                    updateItems(items.filter((entry) => entry.id !== item.id))
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
            <Field
              label={`赞助商 ${index + 1} 名称`}
              value={item.name}
              onSave={(name) => update(item.id, { name: name.slice(0, 80) })}
            />
            <AssetField
              label={`赞助商 ${index + 1} 图片`}
              value={item.image}
              onSave={(image) => update(item.id, { image })}
            />
          </section>
        ))}
      </div>
      <button
        className="button secondary fit"
        type="button"
        disabled={items.length >= 24}
        onClick={() =>
          updateItems([
            ...items,
            { id: `sponsor-${crypto.randomUUID()}`, name: "", image: "" },
          ])
        }
      >
        <Plus size={15} /> 添加赞助商
      </button>
    </Card>
  );
}
