import { resolveTeams } from './match-rules.mjs';

// Player IDs own their cards. Observing a dead player or free camera never changes the survivors.
export function resolveClutchLayout(settings, match) {
  const teams = resolveTeams(settings, match);
  const players = [...new Map((match.players || []).filter(p => p.teamKnown !== false &&
    !settings.library?.players?.some(profile => profile.steamId === p.id && profile.isCoach)).map(p => [p.id,p])).values()];
  const alive = Object.fromEntries(['A','B'].map(slot => [slot,players.filter(p => p.team === teams[slot].side && p.hp > 0)]));
  const observed = players.find(p => p.id === match.observed);
  const standard = { mode:'standard', cards:observed ? [{id:observed.id,position:'center'}] : [], rosters:{A:true,B:true} };
  if (!['live','bomb','defuse'].includes(match.phase) || match.roundState === 'over' ||
      ['warmup','waiting','intermission','gameover'].includes(match.mapPhase) || !alive.A.length || !alive.B.length) return standard;
  if (settings.broadcast.duel1v1 && alive.A.length === 1 && alive.B.length === 1) {
    const a=alive.A[0].id,b=alive.B[0].id;
    return { mode:'1v1', rosters:{A:false,B:false}, cards:[
      {id:a,position:'split-left'},
      {id:b,position:'split-right'},
    ] };
  }
  if (!settings.broadcast.clutch1vN || (alive.A.length !== 1 && alive.B.length !== 1)) return standard;
  const cards=[],rosters={A:true,B:true};
  for(const slot of ['A','B']) if(alive[slot].length===1){
    rosters[slot]=false;cards.push({id:alive[slot][0].id,position:slot==='A'?'left':'right'});
  }
  if(observed?.hp>0 && !cards.some(p=>p.id===observed.id))cards.push({id:observed.id,position:'center'});
  return {mode:'1vN',cards,rosters};
}
