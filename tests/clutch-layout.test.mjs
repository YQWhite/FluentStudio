import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, emptyMatch, validateSettings } from '../shared/model.mjs';
import { migrateSettings } from '../shared/settings-migrations.mjs';
import { resolveClutchLayout } from '../shared/clutch-layout.mjs';
import { MatchResultsTracker } from '../shared/match-results.mjs';
import { clutchLayoutDemo } from '../server/demo.mjs';

const setup = () => { const s=structuredClone(defaults);s.broadcast.clutch1vN=true;s.broadcast.duel1v1=true;return s; };
const frame = (a,b,observed='a0',swap=false) => ({...emptyMatch(),mapPhase:'live',phase:'live',roundState:'live',roundIndex:7,round:8,
  teamSides:{A:swap?'T':'CT',B:swap?'CT':'T'},observed,
  players:['a','b'].flatMap((team,side)=>Array.from({length:5},(_,i)=>({id:team+i,team:(side===0)!==swap?'CT':'T',teamKnown:true,hp:i<(side===0?a:b)?100:0}))),
});
test('clutch layouts choose living identities, preserve A/B sides and give 1v1 precedence', () => {
  const s=setup();
  assert.equal(resolveClutchLayout(s,frame(5,5)).mode,'standard');
  assert.deepEqual(resolveClutchLayout(s,frame(1,3)).cards,[{id:'a0',position:'left'}]);
  assert.deepEqual(resolveClutchLayout(s,frame(1,3,'b1')).cards,[{id:'a0',position:'left'},{id:'b1',position:'center'}]);
  assert.deepEqual(resolveClutchLayout(s,frame(3,1,'b0',true)).cards,[{id:'b0',position:'right'}]);
  for(const observed of ['a2','b4','missing','']) {
    const layout=resolveClutchLayout(s,frame(1,1,observed));
    assert.equal(layout.mode,'1v1');assert.deepEqual(layout.rosters,{A:false,B:false});
    assert.deepEqual(layout.cards,[{id:'a0',position:'split-left'},{id:'b0',position:'split-right'}]);
  }
  assert.deepEqual(resolveClutchLayout(s,frame(1,1,'a0')).cards,[{id:'a0',position:'split-left'},{id:'b0',position:'split-right'}]);
  assert.deepEqual(resolveClutchLayout(s,frame(1,1,'b0')).cards,[{id:'a0',position:'split-left'},{id:'b0',position:'split-right'}]);
  s.broadcast.duel1v1=false;
  assert.deepEqual(resolveClutchLayout(s,frame(1,1)).cards,[{id:'a0',position:'left'},{id:'b0',position:'right'}]);
  s.broadcast.clutch1vN=false;s.broadcast.duel1v1=true;
  assert.equal(resolveClutchLayout(s,frame(1,3)).mode,'standard');
  assert.equal(resolveClutchLayout(s,frame(1,1)).mode,'1v1');
});
test('pauses, buy time, warmup, map end and an eliminated side restore normal layout; unassigned players and coaches do not count',()=>{
  const s=setup();
  for(const phase of ['freezetime','over','paused','technical','gameover','warmup','waiting'])
    assert.equal(resolveClutchLayout(s,{...frame(1,1),phase,roundState:phase}).mode,'standard');
  for(const phase of ['bomb','defuse'])assert.equal(resolveClutchLayout(s,{...frame(1,1),phase}).mode,'1v1');
  assert.equal(resolveClutchLayout(s,frame(0,1)).mode,'standard');
  const m=frame(1,1);m.players.push({id:'coach',team:'CT',hp:100},{id:'unknown',team:'T',hp:100,teamKnown:false});
  s.library.players.push({steamId:'coach',isCoach:true});assert.equal(resolveClutchLayout(s,m).mode,'1v1');
});
test('new options migrate disabled and validate booleans and integer streak thresholds',()=>{
  const older=structuredClone(defaults);for(const key of ['winStreakFlames','winStreakThreshold','clutch1vN','duel1v1'])delete older.broadcast[key];
  const restored=migrateSettings(older).settings.broadcast;
  assert.equal(restored.clutch1vN,false);assert.equal(restored.duel1v1,false);assert.equal(restored.winStreakFlames,false);assert.equal(restored.winStreakThreshold,3);
  for(const value of [1,31,2.4,'3',null])assert.throws(()=>validateSettings({broadcast:{winStreakThreshold:value}}));
  assert.throws(()=>validateSettings({broadcast:{duel1v1:'true'}}));
});
test('win streaks are deduplicated, reset on losses/gaps and stay with the team across half and overtime swaps',()=>{
  const s=setup(),tracker=new MatchResultsTracker();s.matchRules.regulationHalf=2;s.matchRules.overtimeHalf=1;
  const push=(history,index,aSide)=>{
    const m={...emptyMatch(),phase:'freezetime',roundState:'freezetime',mapPhase:'live',roundIndex:index,round:index+1,
      teamSides:{A:aSide,B:aSide==='CT'?'T':'CT'},score:{CT:index,T:0},receivedAt:1000+index};
    tracker.update(m,s,m.receivedAt,{map:{round_wins:history}});return tracker.winStreak(s);
  };
  assert.deepEqual(push({1:'ct_win_elimination',2:'ct_win_defuse'},2,'T'),{team:'A',wins:2});
  assert.deepEqual(push({1:'ct_win_elimination',2:'ct_win_defuse',3:'t_win_bomb'},3,'T'),{team:'A',wins:3});
  assert.deepEqual(push({1:'ct_win_elimination',2:'ct_win_defuse',3:'t_win_bomb'},3,'T'),{team:'A',wins:3});
  assert.deepEqual(push({1:'ct_win_elimination',2:'ct_win_defuse',3:'t_win_bomb',4:'ct_win_elimination'},4,'T'),{team:'B',wins:1});
  tracker.reset();
  assert.deepEqual(push({1:'t_win_bomb',2:'ct_win_defuse',3:'ct_win_elimination',4:'t_win_bomb',5:'t_win_bomb',6:'ct_win_defuse'},6,'CT'),{team:'A',wins:3});
  assert.deepEqual(push({8:'t_win_bomb'},8,'T'),{team:'A',wins:1});
  tracker.reset();assert.deepEqual(tracker.winStreak(s),{team:null,wins:0});
});
test('the dedicated simulation covers both solo sides, dead POV, both live POVs, free camera and round recovery',()=>{
  const s=setup();
  const examples=Array.from({length:10},(_,i)=>clutchLayoutDemo(i*50,s.teams,s.matchRules));
  assert.equal(examples[3].players.find(p=>p.id===examples[3].observed).hp,0);
  assert.equal(examples[4].observed,'demo-0');assert.equal(examples[5].observed,'demo-5');assert.equal(examples[6].observed,'');
  assert.deepEqual(examples.map(m=>resolveClutchLayout(s,m).mode),['standard','1vN','1vN','1v1','1v1','1v1','1v1','1vN','standard','standard']);
  assert.equal(examples[0].winStreak.wins,3);
  const reversed={A:{...s.teams.A,side:'T'},B:{...s.teams.B,side:'CT'}};
  assert.equal(clutchLayoutDemo(50,reversed,s.matchRules).teamNames.T,s.teams.A.name);
});
