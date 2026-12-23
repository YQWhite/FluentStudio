import { EyeOff, Layers3, Radio } from 'lucide-react';
import { AssetField, Card, Field, Toggle } from '../controls';
import { stockProgramScenes } from '../../../shared/program-scenes.mjs';
import type { PanelContext } from '../types';
import type { ProgramTransitionConfig } from '../../types';
import '../../styles/focus-settings.css';
import '../../styles/program-controls.css';
import BattleLayoutSettings from '../BattleLayoutSettings';
export default function BroadcastDesk({context}: {context:PanelContext}) {
 const {settings,save}=context;
 const transition=settings.broadcast.transition;
 const updateTransition=(patch:Partial<ProgramTransitionConfig>)=>save({broadcast:{transition:patch}});
 return <div className="broadcast-desk">
 <Card title="播出场景" kicker="ON AIR">
  <div className="onair-scenes" role="group" aria-label="播出场景">{[...stockProgramScenes,...settings.broadcast.customScenes].map(scene=><button key={scene.id} type="button" aria-pressed={settings.broadcast.scene===scene.id} className={settings.broadcast.scene===scene.id?'selected':''} onClick={()=>save({broadcast:{scene:scene.id}})}><i/>{scene.name}</button>)}</div>
  <button type="button" className="button secondary fit" onClick={()=>context.setTab('canvas')}><Layers3 size={15}/> 编辑场景</button>
  <div className="desk-toggle"><span>赛后 5 秒自动切换</span><Toggle label="赛后 5 秒自动切换" checked={settings.broadcast.autoResults} onChange={autoResults=>save({broadcast:{autoResults}})}/></div>
  <div className="desk-toggle"><span>经济走势 · {settings.broadcast.economyCurve ? '曲线' : '折线'}</span><Toggle label="经济走势用曲线" checked={settings.broadcast.economyCurve} onChange={economyCurve=>save({broadcast:{economyCurve}})}/></div>
  <details className="program-transition-settings">
    <summary>转场设置</summary>
    <div className="form-grid">
      <label className="field"><span>方式</span><select aria-label="转场方式" value={transition.style} onChange={event=>updateTransition({style:event.target.value as ProgramTransitionConfig['style']})}><option value="stinger">品牌遮罩</option><option value="fade">淡入淡出</option><option value="cut">直接切换</option></select></label>
      {transition.style!=='cut' && <label className="field"><span>时长（毫秒）</span><input key={transition.durationMs} aria-label="转场时长" type="number" min={400} max={3000} step={100} defaultValue={transition.durationMs} onBlur={event=>{const n=event.target.valueAsNumber;if(Number.isFinite(n))updateTransition({durationMs:Math.max(400,Math.min(3000,Math.round(n)))});else event.target.value=String(transition.durationMs);}} onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.blur();}}/></label>}
      {transition.style!=='cut' && <label className="field program-color"><span>遮罩颜色</span><input key={transition.color} type="color" aria-label="遮罩颜色" defaultValue={transition.color} onBlur={event=>{if(event.target.value!==transition.color)updateTransition({color:event.target.value});}}/></label>}
      {transition.style==='stinger' && <label className="field program-color"><span>点缀色</span><input key={transition.accent} type="color" aria-label="点缀色" defaultValue={transition.accent} onBlur={event=>{if(event.target.value!==transition.accent)updateTransition({accent:event.target.value});}}/></label>}
    </div>
    {transition.style==='stinger' && <AssetField label="转场标志（默认 Fluent）" value={transition.logo} onSave={logo=>updateTransition({logo})}/>}
  </details>
  <label className="field"><span>HUD 动效</span><select aria-label="HUD 动效" value={settings.broadcast.motion} onChange={e=>save({broadcast:{motion:e.target.value}})}><option value="full">完整动效</option><option value="reduced">简化动效</option><option value="off">关闭动效</option></select></label>
  <div className="desk-toggle"><span>赞助商轮播</span><Toggle label="显示赞助商横幅" checked={settings.sponsors.enabled} onChange={enabled=>save({sponsors:{enabled}})}/></div>
  <div className="desk-toggle"><span>自动跟随换边</span><Toggle label="自动跟随换边" checked={settings.matchRules.autoSides} onChange={autoSides=>save({matchRules:{autoSides}})}/></div>
  <div className="desk-toggle"><span>比赛结束显示 GG</span><Toggle label="比赛结束显示 GG" checked={settings.broadcast.showGG} onChange={showGG=>save({broadcast:{showGG}})}/></div>
  <div className="desk-toggle"><span>加时提示常驻</span><Toggle label="加时提示常驻" checked={settings.broadcast.overtimePersistent} onChange={overtimePersistent=>save({broadcast:{overtimePersistent}})}/></div>
  {!settings.broadcast.overtimePersistent && (
    <label className="field">
      <span>每回合开始前显示（秒）</span>
      <input key={settings.broadcast.overtimeIntroSeconds} type="number" min={1} max={60} step={1}
        defaultValue={settings.broadcast.overtimeIntroSeconds}
        onBlur={event=>{
          const value=event.currentTarget.valueAsNumber;
          if (Number.isFinite(value)) save({broadcast:{overtimeIntroSeconds:Math.max(1,Math.min(60,Math.round(value)))}});
          else event.currentTarget.value=String(settings.broadcast.overtimeIntroSeconds);
        }}
        onKeyDown={event=>{if(event.key==='Enter')event.currentTarget.blur();}}/>
    </label>
  )}
 </Card>
      <BattleLayoutSettings settings={settings} save={save}/>
      <Card title="当前观战选手" kicker="PLAYER FOCUS">
        <div className="form-grid">
          <AssetField label="CT 默认半身照" value={settings.focus.defaultAvatarCT} onSave={defaultAvatarCT=>save({focus:{defaultAvatarCT}})}/>
          <AssetField label="T 默认半身照" value={settings.focus.defaultAvatarT} onSave={defaultAvatarT=>save({focus:{defaultAvatarT}})}/>
        </div>
        <p className="muted">仅替换未绑定头像选手的默认图，跟随头像显隐开关；清除后恢复内置图片。独立半身立绘仍使用选手档案。</p>
        <div className="focus-setting">
          <div>
            <strong>显示选手头像</strong>
            <p>在未接入摄像头时显示选手头像</p>
          </div>
          <Toggle
            label="显示选手头像"
            checked={settings.focus?.showAvatar !== false}
            onChange={(showAvatar) => save({ focus: { showAvatar } })}
          />
        </div>
        <div className="focus-setting">
          <div>
            <strong>显示头像背景</strong>
            <p>仅在选手头像显示时生效。</p>
          </div>
          <Toggle
            label="显示头像背景"
            checked={
              settings.focus?.showAvatar !== false &&
              settings.focus?.showAvatarBackground !== false
            }
            disabled={settings.focus?.showAvatar === false}
            onChange={(showAvatarBackground) =>
              save({ focus: { showAvatarBackground } })
            }
          />
        </div>
        <div className="focus-setting">
          <div>
            <strong>无头像时自动隐藏默认头像</strong>
            <p>当前观战选手未绑定头像时，隐藏默认头像、头像背景和半身立绘。</p>
          </div>
          <Toggle
            label="无头像时自动隐藏默认头像"
            checked={!!settings.focus?.hideDefaultAvatar}
            onChange={(hideDefaultAvatar) => save({ focus: { hideDefaultAvatar } })}
          />
        </div>
        <div className="focus-setting">
          <div>
            <strong>同时隐藏侧边栏默认头像</strong>
            <p>开启上方开关后可选。侧边栏只隐藏未绑定头像选手的默认图。</p>
          </div>
          <Toggle
            label="同时隐藏侧边栏默认头像"
            checked={!!(settings.focus?.hideDefaultAvatar && settings.focus?.hideRosterDefaultAvatars)}
            disabled={!settings.focus?.hideDefaultAvatar}
            onChange={(hideRosterDefaultAvatars) => save({ focus: { hideRosterDefaultAvatars } })}
          />
        </div>
        <div className="focus-setting">
          <div>
            <strong>显示选手半身立绘</strong>
            <p>在信息条上方显示独立的选手立绘，可在选手档案上传透明 PNG。</p>
          </div>
          <Toggle
            label="显示选手半身立绘"
            checked={settings.focus?.showPortrait !== false}
            onChange={(showPortrait) => save({ focus: { showPortrait } })}
          />
        </div>
      </Card>
      <Card title="赛事播报" kicker="ON-AIR ANNOUNCEMENT">
        <div className="form-grid">
          <Field
            label="主标题"
            value={settings.announcement.title}
            onSave={(v) => save({ announcement: { title: v } })}
          />
          <Field
            label="副标题"
            value={settings.announcement.subtitle}
            onSave={(v) => save({ announcement: { subtitle: v } })}
          />
        </div>
        <button
          className={`button ${settings.announcement.visible ? "active" : "primary"} fit`}
          onClick={() =>
            save({ announcement: { visible: !settings.announcement.visible }, ...(!settings.announcement.visible ? { visible: { announcement: true } } : {}) })
          }
        >
          {settings.announcement.visible ? (
            <EyeOff size={16} />
          ) : (
            <Radio size={16} />
          )}{" "}
          {settings.announcement.visible ? "撤下播报" : "播出公告"}
        </button>
      </Card>
 </div>;
}
