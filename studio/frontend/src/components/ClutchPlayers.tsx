import { useLayoutEffect, useRef } from 'react';
import { programFor } from '../hud/program';
import { useMatch, useSettings, useTeams } from '../state/store';
import { FocusCard } from './FocusCard';
import { Roster } from './Roster';
import '../styles/clutch-layout.css';

const coordinates:Record<string,[string,string]> = {
  center:['0px','0px'],
  left:['calc(var(--rosterLeft-x) + var(--offset) - var(--focus-x))','calc(var(--rosterLeft-y) + var(--rosterLeft-h) - var(--focus-h) - var(--focus-y))'],
  right:['calc(1920px - 16px - var(--offset) - var(--focus-w) - var(--focus-x))','calc(var(--rosterRight-y) + var(--rosterRight-h) - var(--focus-h) - var(--focus-y))'],
  'split-left':['calc(var(--duel-center-x, 148px) - var(--duel-card-w, var(--focus-w)) - 12px)','0px'],
  'split-right':['calc(var(--duel-center-x, 148px) + 12px)','0px'],
};

export function ClutchPlayers({left,right,focus}:{left:boolean;right:boolean;focus:boolean}) {
  const settings=useSettings(),match=useMatch(),teams=useTeams();
  const layout=programFor(match)?.clutch ?? { mode:'standard', cards:[], rosters:{A:true,B:true} };
  const positions=useRef(new Map<string,string>());
  const anchor=useRef<HTMLDivElement>(null);
  // Center the complete two-card union (including its gap) on the actual top bar,
  // independently of the normal POV card's position, size or canvas scale.
  useLayoutEffect(()=>{
    const root=anchor.current;if(!root)return;
    const stage=root.closest('.overlay-stage'),score=stage?.querySelector('.scoreboard');
    const measure=()=>{
      const r=root.getBoundingClientRect(),header=score?.getBoundingClientRect(),screen=stage?.getBoundingClientRect();
      if(!r.width||!root.offsetWidth)return;
      const center=header?.width?header.x+header.width/2:screen?screen.x+screen.width/2:r.x+r.width/2;
      const value=`${(center-r.x)/(r.width/root.offsetWidth)}px`,width=`${root.offsetWidth}px`;
      if(root.style.getPropertyValue('--duel-center-x')!==value)root.style.setProperty('--duel-center-x',value);
      if(root.style.getPropertyValue('--duel-card-w')!==width)root.style.setProperty('--duel-card-w',width);
    };
    measure();const settled=requestAnimationFrame(measure);const resize=new ResizeObserver(measure);resize.observe(root);if(score)resize.observe(score);
    const changes=new MutationObserver(measure);changes.observe(root,{attributes:true,attributeFilter:['style']});if(score)changes.observe(score,{attributes:true,attributeFilter:['style']});
    window.addEventListener('resize',measure);
    return()=>{cancelAnimationFrame(settled);resize.disconnect();changes.disconnect();window.removeEventListener('resize',measure);};
  },[settings.canvas]);
  const order=useRef({map:match.map,ids:[] as string[]});
  if(order.current.map!==match.map){order.current={map:match.map,ids:[]};positions.current.clear();}
  const players=[...new Map(match.players.filter(p=>p.teamKnown!==false).map(p=>[p.id,p])).values()];
  for(const player of players)if(!order.current.ids.includes(player.id))order.current.ids.push(player.id);
  players.sort((a,b)=>order.current.ids.indexOf(a.id)-order.current.ids.indexOf(b.id));
  const roster={A:left&&layout.rosters.A,B:right&&layout.rosters.B};
  return <div className="clutch-players" data-clutch-layout={layout.mode}>
    <div className="clutch-roster-shell" data-active={roster.A} aria-hidden={!roster.A}><Roster team={teams.A} align="left"/></div>
    <div className="clutch-roster-shell" data-active={roster.B} aria-hidden={!roster.B}><Roster team={teams.B} align="right"/></div>
    <div ref={anchor} className="focus-card focus-adaptive-root" data-ui-node="focus">
      {players.map(player=>{
        const target=layout.cards.find(card=>card.id===player.id);
        const active=!!target && (target.position==='left'?left:target.position==='right'?right:
          layout.mode==='1v1' ? focus || (player.team===teams.A.side?left:right) : focus);
        if(target)positions.current.set(player.id,target.position);
        const position=positions.current.get(player.id)||'center', [x,y]=coordinates[position]||coordinates.center;
        return <div key={player.id} className="clutch-player-slot" data-player={player.id} data-position={position} data-active={active} data-observed={player.id===match.observed} aria-hidden={!active}
          style={{'--clutch-x':x,'--clutch-y':y} as React.CSSProperties}>
          <FocusCard player={player} embedded cameraActive={active}/>
        </div>;
      })}
    </div>
  </div>;
}
