import "../../styles/library.css";
import { Card, Field } from "../controls";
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
              <label className="field">{settings.teams[key].name} · 暂停教练
                <select aria-label={`队伍 ${key} 暂停教练`} value={settings.broadcast.coaches[key].steamId || ''}
                  onChange={e => save({ broadcast: { coaches: { [key]: { steamId: e.target.value } } } })}>
                  <option value="">跟随当前队伍阵容中的教练</option>
                  {settings.library.players.filter(player => player.isCoach).map(player =>
                    <option key={player.steamId} value={player.steamId}>{player.name} · {player.steamId}</option>)}
                </select>
              </label>
            </div>
          ))}
        </div>
        <p className="hint">
          在选手池打开「设为教练」后即可选择，姓名和头像跟随选手档案。暂停次数与装备从 GSI 读取，发言状态在「语音捕获」中连接 OOPZ。
        </p>
      </Card>
      <SponsorSettings context={context} />



    </div>
  );
}
