import { Input } from '@/components/ui/input';
import { Card, Toggle } from './controls';
import type { Settings } from '../types';
import { SettingRow } from '../design/ui';
import '../design/broadcast-controls.css';

export default function BattleLayoutSettings({settings,save}:{settings:Settings;save:(patch:unknown)=>void}) {
  const broadcast=settings.broadcast;
  return <Card title="连胜与残局布局" kicker="MATCH MOMENTS" className="nx-battle-settings">
    <SettingRow title="连胜比分背景" description="在连胜队伍的比分后显示浅阵营色流动背景，按当前地图连续获胜回合计算。"><Toggle label="连胜比分背景" checked={broadcast.winStreakFlames} onChange={winStreakFlames=>save({broadcast:{winStreakFlames}})}/></SettingRow>
    {broadcast.winStreakFlames && <label className="field"><span>触发连胜回合数</span><Input aria-label="触发连胜回合数" type="number" min={2} max={30} step={1} key={broadcast.winStreakThreshold} defaultValue={broadcast.winStreakThreshold}
      onBlur={event=>{const value=event.currentTarget.valueAsNumber;if(Number.isFinite(value))save({broadcast:{winStreakThreshold:Math.max(2,Math.min(30,Math.round(value)))}});else event.currentTarget.value=String(broadcast.winStreakThreshold);}}
      onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.blur();}}/></label>}
    <div className="nx-setting-list"><SettingRow title="1vN布局" description="一队仅剩一名存活选手时，以观战选手框样式替换该队侧栏。"><Toggle label="1vN布局" checked={broadcast.clutch1vN} onChange={clutch1vN=>save({broadcast:{clutch1vN}})}/></SettingRow>
    <SettingRow title="1v1布局" description="双方各剩一人时隐藏侧栏，两位存活选手平滑展开；切换观战目标时总框保持居中。"><Toggle label="1v1布局" checked={broadcast.duel1v1} onChange={duel1v1=>save({broadcast:{duel1v1}})}/></SettingRow></div>
    <p className="nx-feature-note">同时开启时优先使用 1v1布局，其余残局使用 1vN布局。动画跟随 HUD 动效设置。</p>
  </Card>;
}
