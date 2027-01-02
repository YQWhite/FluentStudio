import { SliderControl } from '../../design/SliderControl';
import { Crosshair, Play } from "lucide-react";
import { api } from "../../state/store";
import { Card, Toggle } from "../controls";
import type { PanelContext } from "../types";
import StudioPageSlots from '../StudioPageSlots';
const layerLabels = {
  scoreboard: "顶部分数板",
  rosters: "双侧选手栏",
  radar: "原生小地图",
  focus: "当前观战选手",
  series: "地图 BP 序列",
  announcement: "赛事播报层",
};
export default function RadarSettings({ context }: { context: PanelContext }) {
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
      <StudioPageSlots section="radar" settings={settings}>
      <div className="feature-banner">
        <Crosshair size={35} />
        <div>
          <span className="eyebrow">BUILT FOR BROADCAST</span>
          <h2>掌握比赛的每个位置。</h2>
        </div>
      </div>
      <div className="two-columns">
        <Card title="渲染与性能" kicker="PERFORMANCE">
          <label className="field">
            <span>雷达帧率</span>
            <select
              aria-label="雷达帧率"
              value={settings.radar.fps}
              onChange={(e) => save({ radar: { fps: Number(e.target.value) } })}
            >
              <option value={15}>15 FPS · 低负载</option>
              <option value={30}>30 FPS · 推荐</option>
              <option value={60}>60 FPS · 平滑</option>
            </select>
          </label>
          <label className="field">
            <span>效果质量</span>
            <select
              aria-label="效果质量"
              value={settings.radar.quality}
              onChange={(e) => save({ radar: { quality: e.target.value } })}
            >
              <option value="balanced">均衡 · 40 组特效上限</option>
              <option value="low">低负载 · 16 组特效上限</option>
            </select>
          </label>
          <div className="setting-row">
            <div>
              <strong>烟雾 / 燃烧区域</strong>
            </div>
            <Toggle
              label="烟火特效"
              checked={settings.radar.effects}
              onChange={(v) => save({ radar: { effects: v } })}
            />
          </div>
        </Card>
        <Card title="雷达布局" kicker="LAYOUT">
          <label className="field range-field">
            <SliderControl
              label="雷达尺寸" formatValue={value => `${value}px`}
              aria-label="雷达尺寸"
              type="range"
              min={240}
              max={460}
              step={2}
              value={settings.radar.size}
              onChange={(e) =>
                save({ radar: { size: Number(e.target.value) } })
              }
            />
          </label>
          <label className="field range-field">
            <SliderControl
              label="底图透明度" formatValue={value => `${Math.round(value * 100)}%`}
              aria-label="底图透明度"
              type="range"
              min={0.2}
              max={1}
              step={0.05}
              value={settings.radar.opacity}
              onChange={(e) =>
                save({ radar: { opacity: Number(e.target.value) } })
              }
            />
          </label>
          <p className="hint">
            自带 10 张地图的底图与标定，Nuke / Vertigo
            支持楼层显示。
          </p>
          <div className="map-tags">
            {[
              "Mirage",
              "Dust2",
              "Inferno",
              "Nuke",
              "Ancient",
              "Anubis",
              "Overpass",
              "Train",
              "Vertigo",
              "Cache",
            ].map((n) => (
              <span key={n}>{n}</span>
            ))}
          </div>
        </Card>
      </div>
      <Card title="本机压力场景" kicker="LOCAL VALIDATION">
        <p className="hint">
          同时绘制 40 组烟火区域与 10
          名移动选手；比分与倒计时持续更新。可在导播总览查看完整效果。
        </p>
        <button
          className="button primary fit"
          onClick={() =>
            void run(async () => {
              // 先设定压力场景，再切到模拟数据源打开总览。
              await api("demo", "POST", { scenario: "stress" });
              await api("mode", "POST", { mode: "demo" });
              setScenario("stress");
              setTab("overview");
            })
          }
        >
          <Play size={15} />
          启动 40 组烟火测试
        </button>
      </Card>
      </StudioPageSlots>
    </div>
  );
}
