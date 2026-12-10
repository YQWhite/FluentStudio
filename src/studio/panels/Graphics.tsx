import "../../styles/library.css";
import { AssetField, Card, Field } from "../controls";
import type { PanelContext } from "../types";
import SponsorSettings from "./SponsorSettings";
import "../../styles/focus-settings.css";
export default function Graphics({ context }: { context: PanelContext }) {
  const { settings, save } = context;
  return (
    <div className="settings-layout">
      <Card title="赛事包装文案" kicker="EVENT PRESENTATION">
        <div className="form-grid">
          <Field
            label="包装主标题"
            value={settings.broadcast.title}
            onSave={(v) => save({ broadcast: { title: v } })}
          />
          <Field
            label="包装副标题"
            value={settings.broadcast.subtitle}
            onSave={(v) => save({ broadcast: { subtitle: v } })}
          />
          <Field
            label="品牌文字（支持换行）"
            multiline
            value={settings.broadcast.brandText}
            onSave={(v) => save({ broadcast: { brandText: v } })}
          />
          <Field
            label="地点 / 年份"
            value={settings.broadcast.location}
            onSave={(v) => save({ broadcast: { location: v } })}
          />
        </div>
        <div className="form-grid">
          {(["ctColor", "tColor"] as const).map((key, i) => (
            <label className="color-field" key={key}>
              {i === 0 ? "CT 冰蓝" : "T 香槟金"}
              <input
                type="color"
                aria-label={i === 0 ? "CT 阵营色" : "T 阵营色"}
                value={settings.broadcast[key]}
                onChange={(e) => save({ broadcast: { [key]: e.target.value } })}
              />
              <code>{settings.broadcast[key]}</code>
            </label>
          ))}
        </div>
        <p className="hint">
          在画布编辑中调整位置与图层，在选手档案中上传头像和半身立绘。
        </p>
      </Card>

      <Card title="暂停包装素材" kicker="COACHES / PARTNER">
        <div className="form-grid">
          {(["A", "B"] as const).map((key) => (
            <div key={key}>
              <Field
                label={`队伍 ${key} 教练姓名`}
                value={settings.broadcast.coaches[key].name}
                onSave={(v) =>
                  save({ broadcast: { coaches: { [key]: { name: v } } } })
                }
              />
              <AssetField
                label={`队伍 ${key} 教练头像`}
                value={settings.broadcast.coaches[key].avatar}
                onSave={(v) =>
                  save({ broadcast: { coaches: { [key]: { avatar: v } } } })
                }
              />
            </div>
          ))}
        </div>
        <p className="hint">
          暂停次数、连败奖励、装备价值从 GSI 读取；字段缺失时显示破折号。GSI
          不提供语音活动，扬声器图标保持中性。
        </p>
      </Card>
      <SponsorSettings context={context} />



    </div>
  );
}
