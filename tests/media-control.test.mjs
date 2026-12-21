import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaDefaults, validateMediaSettings, createMediaRule, createMediaIntentResolver } from '../shared/media-control.mjs';
import { createMediaPlayer } from '../shared/media-player.mjs';
import { createCanvasLogicContext } from '../shared/canvas-logic.mjs';
const config=()=>structuredClone(mediaDefaults);
const context=(media,match={},gsi={})=>createCanvasLogicContext({settings:{media,matchRules:{regulationHalf:12,overtimeHalf:3}},match:{map:'de_mirage',round:1,score:{CT:0,T:0},...match},gsi});
test('media schema preserves zero/false, validates shared expressions and rejects prototype/accessor/duplicate data',()=>{
  const value=config();value.volume=0;value.fadeInMs=0;value.pause.resume=false;value.rules=[createMediaRule({id:'media_zero',volume:0,priority:0,loop:false,resume:false,when:{kind:'gsi',path:'player.state.health',op:'eq',value:0}})];assert.deepEqual(validateMediaSettings(value),value);
  for(const patch of [{volume:2},{fadeOutMs:15001},{rules:[value.rules[0],value.rules[0]]},{rules:[{...value.rules[0],asset:'https://remote.invalid/audio.mp3'}]}])assert.throws(()=>validateMediaSettings({...value,...patch}));
  let reads=0;const access={...value};Object.defineProperty(access,'enabled',{enumerable:true,get(){reads++;return true;}});assert.throws(()=>validateMediaSettings(access));assert.equal(reads,0);assert.throws(()=>validateMediaSettings(JSON.parse('{"__proto__":{},"version":1}')));
});
test('pause sides and arbitrary shared conditions produce tracks; repeated packets do not retrigger enter',()=>{
  const media=config(),resolve=createMediaIntentResolver();media.pause={...media.pause,enabled:true,splitSides:true,CT:'/uploads/ct.wav',T:'/uploads/t.wav'};media.rules=[createMediaRule({id:'media_health',asset:'/uploads/health.mp3',trigger:'enter',loop:false,when:{kind:'gsi',path:'player.state.health',op:'eq',value:0}})];
  resolve.update(media,context(media,{}, {player:{state:{health:100}}}));
  const paused=resolve.update(media,context(media,{phase:'timeout_ct'},{player:{state:{health:0}}}));assert.equal(paused.loops[0].asset,'/uploads/ct.wav');assert.equal(paused.oneShots.length,1);
  assert.equal(resolve.update(media,context(media,{phase:'timeout_t'},{player:{state:{health:0}}})).oneShots.length,0);assert.equal(resolve.update(media,context(media,{phase:'timeout_t'})).loops[0].asset,'/uploads/t.wav');
  resolve.update(media,context(media,{},{player:{state:{health:1}}}));assert.equal(resolve.update(media,context(media,{},{player:{state:{health:0}}})).oneShots.length,1);
});
test('round victory uses the shared clinch result and never repeats on the following gameover packet',()=>{
  let now=0;const media=config(),resolve=createMediaIntentResolver({now:()=>now});media.roundWin={enabled:true,splitMatchWin:true,asset:'/uploads/round.wav',matchWin:'/uploads/final.wav'};
  resolve.update(media,context(media));const ordinary={round:2,roundState:'over',winner:'CT',score:{CT:1,T:0}};assert.equal(resolve.update(media,context(media,ordinary)).oneShots.length,0);now=300;assert.equal(resolve.update(media,context(media,ordinary)).oneShots[0].asset,'/uploads/round.wav');assert.equal(resolve.update(media,context(media,ordinary)).oneShots.length,0);
  const final={round:20,roundState:'over',winner:'CT',score:{CT:13,T:7}};const victory=resolve.update(media,context(media,final));assert.equal(victory.oneShots[0].asset,'/uploads/final.wav');assert.equal(victory.oneShots[0].priority,90);
  assert.equal(resolve.update(media,context(media,{...final,winner:null,mapPhase:'gameover'})).oneShots.length,0);
  const cold=createMediaIntentResolver();assert.equal(cold.update(media,context(media,final)).oneShots.length,0);resolve.update(media,context(media,{round:21,roundState:'over',winner:'T',score:{CT:13,T:8}}),{active:false});assert.equal(resolve.update(media,context(media,{round:21,roundState:'over',winner:'T',score:{CT:13,T:8}})).oneShots.length,0);
});
function fakePlayer(){const audios=[],timers=new Map(),ramps=[],errors=[];let serial=0,blocked=false;const context={currentTime:2,destination:{},createGain(){const gain={value:0,cancelScheduledValues(){},setValueAtTime(value){gain.value=value;},linearRampToValueAtTime(value,time){gain.value=value;ramps.push({value,time});}};return{gain,connect(){},disconnect(){}};},createMediaElementSource(){return{connect(){},disconnect(){}};}};
  const player=createMediaPlayer({context,createAudio(asset){const handlers={};const audio={asset,currentTime:0,ended:false,paused:true,plays:0,addEventListener(event,fn){handlers[event]=fn;},play(){audio.plays++;if(blocked)return Promise.reject(Object.assign(new Error('blocked'),{name:'NotAllowedError'}));audio.paused=false;return Promise.resolve();},pause(){audio.paused=true;},removeAttribute(){},load(){},emit(event){handlers[event]?.();},end(){audio.ended=true;handlers.ended();}};audios.push(audio);return audio;},setTimer(fn){timers.set(++serial,fn);return serial;},clearTimer(id){timers.delete(id);},onError:error=>errors.push(error)});
  return{player,audios,ramps,errors,block:value=>{blocked=value;},flush(){for(const fn of [...timers.values()])fn();timers.clear();}};
}
const track=(id,extras={})=>({id,asset:'/uploads/'+id+'.wav',key:id,volume:1,priority:20,loop:true,resume:true,...extras});

test('pause-specific fades travel with the pause track and leave victory/global fades unchanged',()=>{
  const media=config();media.pause={...media.pause,enabled:true,asset:'/uploads/pause.wav',fadeInMs:2400,fadeOutMs:3700};
  assert.deepEqual(validateMediaSettings(media).pause,media.pause);
  for(const key of ['fadeInMs','fadeOutMs'])for(const value of [-1,60001,NaN,'1'])assert.throws(()=>validateMediaSettings({...media,pause:{...media.pause,[key]:value}}));
  const intent=createMediaIntentResolver().update(media,context(media,{phase:'timeout_ct'}));
  assert.equal(intent.loops[0].fadeInMs,2400);assert.equal(intent.loops[0].fadeOutMs,3700);
  const f=fakePlayer();f.player.update(intent,{volume:.5,fadeInMs:800,fadeOutMs:1000});assert.deepEqual(f.ramps.at(-1),{value:.5,time:4.4});
  f.player.update({loops:[],oneShots:[track('victory',{priority:80,loop:false})]},{});
  assert.ok(f.ramps.some(r=>r.value===0&&r.time===5.7));assert.deepEqual(f.ramps.at(-1),{value:.5,time:2.8});
  f.player.stop();f.player.update({loops:[{...intent.loops[0],fadeInMs:0,fadeOutMs:0}],oneShots:[]},{});assert.equal(f.ramps.at(-1).time,2);
  f.player.update({loops:[],oneShots:[]},{});assert.ok(f.audios.every(a=>a.paused));f.player.close();
});
test('WebAudio crossfades are scheduled once, pause music resumes, and immediate stop mutes every stream',async()=>{
  const f=fakePlayer(),music=track('pause');f.player.update({loops:[music],oneShots:[]},{volume:.5,fadeInMs:800,fadeOutMs:1000});const first=f.audios[0];first.currentTime=12;
  for(let i=0;i<10;i++)f.player.update({loops:[music],oneShots:[]},{});assert.equal(first.plays,1);assert.equal(f.ramps.filter(value=>value.value===.5).length,1);
  f.player.update({loops:[music],oneShots:[track('victory',{priority:80,loop:false,resume:false})]},{});assert.equal(f.audios.length,2);assert.ok(f.ramps.some(value=>value.value===0&&value.time===3));f.flush();assert.equal(first.paused,true);assert.equal(first.currentTime,12);
  f.audios[1].end();assert.equal(f.player.snapshot().track,'pause');assert.equal(first.currentTime,12);assert.equal(first.plays,2);f.player.stop();assert.ok(f.audios.every(audio=>audio.paused));assert.equal(f.ramps.at(-1).value,0);f.player.close();
});
test('non-looping while tracks play once per activation and autoplay errors stay observable and retryable',async()=>{
  const f=fakePlayer(),one=track('once',{loop:false,resume:false});f.block(true);f.player.update({loops:[one],oneShots:[]},{});await Promise.resolve();await Promise.resolve();assert.equal(f.errors.length,1);f.block(false);f.player.retry();await Promise.resolve();assert.equal(f.audios[0].plays,2);f.audios[0].end();f.player.update({loops:[one],oneShots:[]},{});assert.equal(f.audios[0].plays,2);f.player.update({loops:[{...one,key:'once:2'}],oneShots:[]},{});assert.equal(f.audios[0].plays,3);f.player.close();
});

test('a final-game packet upgrades a pending ordinary round win before either track plays',()=>{
  let now=0;const media=config(),resolve=createMediaIntentResolver({now:()=>now});media.roundWin={enabled:true,splitMatchWin:true,asset:'/uploads/round.wav',matchWin:'/uploads/final.wav'};resolve.update(media,context(media));
  const ordinary={round:8,roundState:'over',winner:'CT',score:{CT:8,T:4}};const first=resolve.update(media,context(media,ordinary));assert.equal(first.oneShots.length,0);assert.equal(first.nextInMs,300);
  now=100;const final=resolve.update(media,context(media,{...ordinary,mapPhase:'gameover'}));assert.equal(final.oneShots.length,1);assert.equal(final.oneShots[0].asset,'/uploads/final.wav');assert.equal(final.nextInMs,null);
  now=1000;assert.equal(resolve.update(media,context(media,{...ordinary,mapPhase:'gameover',winner:null})).oneShots.length,0);
});
test('default media conditions are editable shared expressions while enabled switches remain mandatory',()=>{
  let now=0;const media=config(),resolve=createMediaIntentResolver({now:()=>now});const condition={kind:'gsi',path:'player.state.health',op:'eq',value:0};media.pause={...media.pause,enabled:true,asset:'/uploads/pause.wav',when:condition};media.roundWin={...media.roundWin,enabled:true,asset:'/uploads/round.wav',when:condition};assert.deepEqual(validateMediaSettings(media).pause.when,condition);
  resolve.update(media,context(media));const custom=context(media,{round:2},{player:{state:{health:0}}});assert.equal(resolve.update(media,custom).loops.length,1);now=300;assert.equal(resolve.update(media,custom).oneShots.length,1);assert.equal(resolve.update(media,{...custom,match:{...custom.match,winner:'CT'}}).oneShots.length,0);
  media.pause.enabled=false;media.roundWin.enabled=false;now=1000;const off=resolve.update(media,context(media,{round:3},{player:{state:{health:0}}}));assert.equal(off.loops.length,0);assert.equal(off.oneShots.length,0);
});
test('non-looping files fade before their natural end and repeated GSI reconciliation cannot raise the fading gain',async()=>{
  const f=fakePlayer(),one=track('natural',{loop:false,resume:false});f.player.update({loops:[one],oneShots:[]},{volume:.6,fadeInMs:100,fadeOutMs:1000});await Promise.resolve();const audio=f.audios[0];audio.duration=10;audio.currentTime=8;audio.emit('loadedmetadata');audio.currentTime=9;f.flush();assert.equal(audio.ended,false);assert.equal(f.ramps.at(-1).value,0);const count=f.ramps.length;
  for(let i=0;i<10;i++)f.player.update({loops:[one],oneShots:[]},{});assert.equal(f.ramps.length,count);assert.equal(f.player.snapshot().track,'natural');audio.end();assert.equal(f.player.snapshot().track,null);f.player.close();
});
test('same-map new matches replay ordinary and final music with fresh player keys after explicit reset evidence',()=>{
  for(const resetKind of ['warmup','waiting','zero-score']){
    let now=0;const media=config(),resolve=createMediaIntentResolver({now:()=>now});media.roundWin={enabled:true,splitMatchWin:true,asset:'/uploads/round.wav',matchWin:'/uploads/final.wav'};
    const live={phase:'live',mapPhase:'live',roundState:'live',round:1,roundIndex:0,winner:null,score:{CT:0,T:0}};
    const ordinary={...live,roundState:'over',winner:'CT',score:{CT:1,T:0}};
    const beforeFinal={...live,round:20,roundIndex:19,score:{CT:12,T:7}};
    const final={...beforeFinal,roundState:'over',winner:'CT',score:{CT:13,T:7}};
    resolve.update(media,context(media,live));resolve.update(media,context(media,ordinary));now=300;
    const roundA=resolve.update(media,context(media,ordinary)).oneShots[0];assert.equal(roundA.asset,'/uploads/round.wav');resolve.update(media,context(media,beforeFinal));
    const finalA=resolve.update(media,context(media,final)).oneShots[0];assert.equal(finalA.asset,'/uploads/final.wav');assert.equal(resolve.update(media,context(media,final)).oneShots.length,0);
    const reset=resetKind==='zero-score'?live:{...live,phase:resetKind,mapPhase:resetKind};resolve.update(media,context(media,reset));
    assert.equal(resolve.update(media,context(media,{...final,mapPhase:'gameover'})).oneShots.length,0,'tail before fresh live: '+resetKind);
    resolve.update(media,context(media,live));assert.equal(resolve.update(media,context(media,{...final,mapPhase:'gameover'})).oneShots.length,0,'old final must not advance new-match progress');
    resolve.update(media,context(media,ordinary));now=600;const roundB=resolve.update(media,context(media,ordinary)).oneShots[0];assert.equal(roundB.asset,'/uploads/round.wav');assert.notEqual(roundB.key,roundA.key);
    assert.equal(resolve.update(media,context(media,ordinary)).oneShots.length,0);resolve.update(media,context(media,beforeFinal));
    const finalB=resolve.update(media,context(media,final)).oneShots[0];assert.equal(finalB.asset,'/uploads/final.wav');assert.notEqual(finalB.key,finalA.key);assert.equal(resolve.update(media,context(media,{...final,mapPhase:'gameover',winner:null})).oneShots.length,0);
  }
});
test('temporary map, provider and score metadata loss cannot reset match deduplication',()=>{
  let now=0;const media=config(),resolve=createMediaIntentResolver({now:()=>now});media.roundWin={enabled:true,splitMatchWin:true,asset:'/uploads/round.wav',matchWin:'/uploads/final.wav'};
  const live={phase:'live',roundState:'live',providerId:'provider-a',roundIndex:7,score:{CT:4,T:3}};resolve.update(media,context(media,live));
  const over={...live,roundState:'over',winner:'CT',score:{CT:5,T:3}};resolve.update(media,context(media,over));now=300;const first=resolve.update(media,context(media,over)).oneShots[0];assert.ok(first);
  const absent={...over,map:'',providerId:'',roundIndex:undefined,round:undefined,score:undefined};assert.equal(resolve.update(media,context(media,absent)).nextInMs,null);
  const partial={...over,roundIndex:0,round:0,score:{CT:0,T:0}};assert.equal(resolve.update(media,context(media,partial,{map:{name:'de_mirage'}})).nextInMs,null);
  assert.equal(resolve.update(media,context(media,over)).oneShots.length,0);
  const nextLive={...live,roundIndex:8,score:{CT:5,T:3}};resolve.update(media,context(media,nextLive));const next={...nextLive,roundState:'over',winner:'CT',score:{CT:6,T:3}};resolve.update(media,context(media,next));now=600;
  const second=resolve.update(media,context(media,next)).oneShots[0];assert.equal(first.key.split(':')[0],second.key.split(':')[0]);
});
test('new-match session also distinguishes non-looping custom rule player keys',()=>{
  const media=config(),resolve=createMediaIntentResolver();media.rules=[createMediaRule({id:'media_per_match',asset:'/uploads/once.wav',loop:false,trigger:'while'})];
  const first=resolve.update(media,context(media,{phase:'live',roundIndex:10,score:{CT:6,T:4}})).loops[0];resolve.update(media,context(media,{phase:'warmup',roundIndex:0,score:{CT:0,T:0}}));
  const next=resolve.update(media,context(media,{phase:'live',roundIndex:0,score:{CT:0,T:0}})).loops[0];assert.notEqual(next.key,first.key);
});
