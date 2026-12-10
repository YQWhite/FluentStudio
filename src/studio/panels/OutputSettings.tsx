import { ChevronRight, Monitor } from "lucide-react";
import { Card, SourceRow } from "../controls";
import type { PanelContext } from "../types";
import StudioPageSlots from '../StudioPageSlots';
import { accountAllowed, useAccount } from '../../state/account';
const layerLabels = {
  scoreboard: "顶部分数板",
  rosters: "双侧选手栏",
  radar: "原生小地图",
  focus: "当前观战选手",
  series: "地图 BP 序列",
  announcement: "赛事播报层",
};
export default function OutputSettings({ context }: { context: PanelContext }) {
  const outputAllowed = accountAllowed(useAccount());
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
    <div className="settings-layout">
      <StudioPageSlots section="output" settings={settings}>
      <div className="two-columns">
        <Card title="画布分辨率" kicker="OUTPUT CANVAS">
          <label className="field">
            <span>OBS 输出预设</span>
            <select
              aria-label="输出分辨率"
              value={settings.output.width}
              onChange={(e) => {
                const width = Number(e.target.value);
                save({ output: { width, height: (width * 9) / 16 } });
              }}
            >
              <option value={1920}>1920 × 1080 · Full HD</option>
              <option value={2560}>2560 × 1440 · QHD</option>
              <option value={3840}>3840 × 2160 · 4K UHD</option>
            </select>
          </label>
          <label className="field range-field">
            <span>
              比赛 HUD 边距<b>{settings.output.safeArea}px</b>
            </span>
            <input
              aria-label="比赛 HUD 边距"
              type="range"
              min={0}
              max={80}
              step={2}
              value={settings.output.safeArea}
              onChange={(e) =>
                save({ output: { safeArea: Number(e.target.value) } })
              }
            />
          </label>
          <p className="hint">
            除独立雷达外，OBS 浏览器源宽高请与所选预设一致。
          </p>
        </Card>
        <Card title="桌面屏幕遮罩" kicker="DESKTOP OVERLAY">
          <label className="field">
            <span>输出显示器</span>
            <select
              aria-label="输出显示器"
              value={settings.output.displayId}
              onChange={(e) => save({ output: { displayId: e.target.value } })}
            >
              <option value="">主显示器</option>
              {desktop.displays.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <div className="setting-row">
            <div>
              <strong>透明 / 置顶 / 鼠标穿透</strong>
              <span>使用全屏窗口化游戏显示模式</span>
            </div>
            <span className="side-tag">
              {desktop.overlay ? "ON AIR" : "STANDBY"}
            </span>
          </div>
          <button
            className={`button ${desktop.overlay ? "active" : "primary"} fit`}
            onClick={toggleOverlay}
            disabled={!outputAllowed && !desktop.overlay}
          >
            <Monitor size={16} />
            {desktop.overlay ? "关闭遮罩" : "开启遮罩"}
          </button>
          <p className="hint">
            Ctrl + Shift + O 切换遮罩 · Ctrl + Shift + H
            显示控制台。
          </p>
        </Card>
      </div>
      <Card title="OBS 浏览器捕获" kicker="BROWSER SOURCES">
        <div className="obs-instructions">
          <span>
            01 <b>添加「浏览器」源</b>
          </span>
          <ChevronRight size={14} />
          <span>
            02 <b>粘贴下方地址</b>
          </span>
          <ChevronRight size={14} />
          <span>
            03 <b>设置画布宽高</b>
          </span>
        </div>
        <SourceRow
          name="节目输出"
          note="跟随导播场景与转场；比赛 HUD 保持透明"
          url={url}
          onCopy={copy}
        />
        <SourceRow
          name="地图 BP（独立）"
          note="固定播出地图 BP，不跟随节目切换"
          url={`${url}?scene=veto`}
          onCopy={copy}
        />
        {[
          { id: "hud", name: "信息层", note: "分数板、选手栏、BP 和观战卡" },
          {
            id: "radar",
            name: "原生雷达层",
            note: "比赛地图、选手位置与投掷物。建议将 OBS 浏览器源的宽高设为相同值。",
          },
          {
            id: "announcement",
            name: "赛事播报层",
            note: "独立控制暂停公告与赛事文字",
          },
        ].map((item) => (
          <SourceRow
            key={item.id}
            name={item.name}
            note={item.note}
            url={`${url}?layer=${item.id}`}
            onCopy={copy}
          />
        ))}
        <p className="hint">
          分层捕获时，请叠加上方三个浏览器源，并设置为 60 FPS。
        </p>
      </Card>
      </StudioPageSlots>
    </div>
  );
}
