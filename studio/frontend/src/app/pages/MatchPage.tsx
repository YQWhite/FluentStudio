import { Flag, Image, Map, Users } from 'lucide-react';
import { SectionTabs } from '../../design/ui';
import MatchSetup from '../../studio/panels/MatchSetup';
import MapVetoEditor from '../../studio/panels/MapVetoEditor';
import Graphics from '../../studio/panels/Graphics';
import Library from '../../studio/panels/Library';
import CurrentTournament from '../../studio/TournamentStatus';
import type { PanelContext } from '../../studio/types';

export default function MatchPage({ context }: { context: PanelContext }) {
  return <div className="nx-match-page" data-tour="match-configuration"><CurrentTournament settings={context.settings} onOpen={() => context.setTab('tournament')} readOnly={!!context.status.settingsReadOnly}/><SectionTabs label="比赛配置分区" items={[
    { id: 'teams', label: '赛制与阵容', description: '赛事信息 · 队伍 · 出场名单', icon: <Flag size={17}/>, content: <MatchSetup context={context}/> },
    { id: 'maps', label: '地图 BP', description: '地图禁选 · 比分 · 系列赛', icon: <Map size={17}/>, content: <MapVetoEditor context={context}/> },
    { id: 'branding', label: '赛事包装', description: '播报文案 · 赞助商 · 素材', icon: <Image size={17}/>, content: <Graphics context={context}/> },
    { id: 'library', label: '战队与选手池', description: '常备名单 · 选手档案', icon: <Users size={17}/>, content: <Library context={context}/> },
  ]}/></div>;
}
