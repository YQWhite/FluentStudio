import { useRef } from "react";
import type { PanelContext } from "../types";
import MatchSetup from "./MatchSetup";
import MapVetoEditor from "./MapVetoEditor";
import Graphics from "./Graphics";
import Library from "./Library";
import "../../styles/workflow.css";
import CurrentTournament from '../TournamentStatus';

const sections = [
  { id: "teams", title: "赛制与队伍", detail: "赛事信息 · 阵营 · 本场阵容", open: true },
  { id: "maps", title: "地图 BP", detail: "选图顺序 · 比分 · 系列赛进度", open: true },
  { id: "branding", title: "赛事素材", detail: "包装文案 · 教练 · 赞助商", open: false },
  { id: "library", title: "战队与选手池", detail: "常备阵容 · 选手头像 · 摄像头 · 立绘", open: false },
] as const;

export default function MatchPreparation({ context }: { context: PanelContext }) {
  const panels = useRef<Record<string, HTMLDetailsElement | null>>({});
  return <div className="match-preparation">
    <CurrentTournament settings={context.settings} onOpen={() => context.setTab('tournament')} readOnly={!!context.status.settingsReadOnly}/>
    <nav className="preparation-jumps" aria-label="比赛准备分区">
      {sections.map((section, index) => <button type="button" key={section.id} onClick={() => {
        const panel = panels.current[section.id];
        if (panel) { panel.open = true; panel.scrollIntoView({ behavior: "smooth", block: "start" }); }
      }}><span>0{index + 1}</span>{section.title}</button>)}
    </nav>
    {sections.map((section, index) => <details className="preparation-section" data-match-section={section.id} key={section.id} open={section.open} ref={node => { panels.current[section.id] = node; }}>
      <summary><span className="preparation-number">0{index + 1}</span><span><strong>{section.title}</strong><small>{section.detail}</small></span><span className="preparation-chevron">⌄</span></summary>
      <div className="preparation-body">
        {section.id === "teams" && <MatchSetup context={context} />}
        {section.id === "maps" && <MapVetoEditor context={context} />}
        {section.id === "branding" && <Graphics context={context} />}
        {section.id === "library" && <Library context={context} />}
      </div>
    </details>)}
  </div>;
}
