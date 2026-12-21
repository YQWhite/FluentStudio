import { validateCanvasExpression, evaluateCanvasExpression, canvasMatchOutcome } from './canvas-logic.mjs';
/** @typedef {import('./canvas-logic.mjs').CanvasLogicExpression} MediaExpression */
/** @typedef {{id:string,name:string,asset:string,when:MediaExpression,trigger:'enter'|'while',loop:boolean,resume:boolean,volume:number,priority:number}} MediaRule */
/** @typedef {{enabled:boolean,splitKinds:boolean,splitSides:boolean,resume:boolean,asset:string,technical:string,tactical:string,CT:string,T:string,when?:MediaExpression,fadeInMs?:number,fadeOutMs?:number}} PauseMusic */
/** @typedef {{version:1,enabled:boolean,volume:number,fadeInMs:number,fadeOutMs:number,pause:PauseMusic,roundWin:{enabled:boolean,splitMatchWin:boolean,asset:string,matchWin:string,when?:MediaExpression},rules:MediaRule[]}} MediaSettings */
export const mediaDefaults = Object.freeze({ version: 1, enabled: true, volume: .7, fadeInMs: 800, fadeOutMs: 1000, pause: Object.freeze({ enabled: false, splitKinds: false, splitSides: false, resume: true, asset: '', technical: '', tactical: '', CT: '', T: '' }), roundWin: Object.freeze({ enabled: false, splitMatchWin: false, asset: '', matchWin: '' }), rules: [] });
const own = (value,key) => Object.getOwnPropertyDescriptor(value,key)?.value;
function record(input,keys) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype,null].includes(Object.getPrototypeOf(input)) || Object.keys(input).some(key => !keys.includes(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(input,key),'value'))) throw new Error('音频配置包含无效字段');
}
const boolean = value => { if (typeof value !== 'boolean') throw new Error('音频开关需要布尔值'); return value; };
const number = (value,min,max,integer=false) => { if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || integer && !Number.isInteger(value)) throw new Error('音频音量、优先级或淡入淡出时长无效'); return value; };
export function validateAudioAsset(value) {
  if (typeof value !== 'string' || value.length > 240 || value && (!/^\/(uploads|assets)\/[A-Za-z0-9_./-]+\.(wav|mp3|ogg|flac|m4a)$/i.test(value) || value.split('/').some(part => part === '.' || part === '..'))) throw new Error('音频需要上传的 WAV、MP3、OGG、FLAC 或 M4A 文件');
  return value;
}
/** @param {unknown} input @returns {MediaRule} */
export function validateMediaRule(input) {
  record(input,['id','name','asset','when','trigger','loop','resume','volume','priority']);
  const id=own(input,'id'), name=own(input,'name'), trigger=own(input,'trigger');
  if (typeof id !== 'string' || !/^media_[A-Za-z0-9_-]{1,80}$/.test(id) || typeof name !== 'string' || !name.trim() || name.length>80 || /[\x00-\x1f\x7f]/.test(name) || !['enter','while'].includes(trigger)) throw new Error('音轨名称、标识或触发方式无效');
  return { id,name:name.trim(),asset:validateAudioAsset(own(input,'asset')),when:validateCanvasExpression(own(input,'when')),trigger,loop:boolean(own(input,'loop')),resume:boolean(own(input,'resume')),volume:number(own(input,'volume'),0,1),priority:number(own(input,'priority'),0,100,true) };
}
/** @param {Partial<MediaRule>} overrides @returns {MediaRule} */
export function createMediaRule(overrides={}) {
  return validateMediaRule({ id:'media_'+globalThis.crypto.randomUUID(),name:'自定义音轨',asset:'',when:{kind:'state',path:'always',op:'eq',value:true},trigger:'while',loop:true,resume:false,volume:1,priority:50,...overrides });
}
/** @param {unknown} input @returns {MediaSettings} */
export function validateMediaSettings(input) {
  if (input === undefined) return structuredClone(mediaDefaults);
  record(input,['version','enabled','volume','fadeInMs','fadeOutMs','pause','roundWin','rules']);
  const pause=own(input,'pause'), round=own(input,'roundWin'), rules=own(input,'rules');
  record(pause,['enabled','splitKinds','splitSides','resume','asset','technical','tactical','CT','T','when','fadeInMs','fadeOutMs']); record(round,['enabled','splitMatchWin','asset','matchWin','when']);
  if (own(input,'version') !== 1 || !Array.isArray(rules) || rules.length>32 || Object.keys(rules).some(key=>!/^\d+$/.test(key))) throw new Error('音频版本无效或音轨超过 32 条');
  const result=[];for(let index=0;index<rules.length;index++)result.push(validateMediaRule(own(rules,String(index)))); if(new Set(result.map(rule=>rule.id)).size!==result.length)throw new Error('音轨标识不能重复');
  const optionalPauseValue = (key, validate) => Object.hasOwn(pause,key) ? validate(own(pause,key)) : mediaDefaults.pause[key];
  return {
    version:1,enabled:boolean(own(input,'enabled')),volume:number(own(input,'volume'),0,1),
    fadeInMs:number(own(input,'fadeInMs'),0,15000,true),fadeOutMs:number(own(input,'fadeOutMs'),0,15000,true),
    pause:{
      enabled:boolean(own(pause,'enabled')),splitKinds:optionalPauseValue('splitKinds',boolean),
      splitSides:boolean(own(pause,'splitSides')),resume:boolean(own(pause,'resume')),asset:validateAudioAsset(own(pause,'asset')),
      technical:optionalPauseValue('technical',validateAudioAsset),tactical:optionalPauseValue('tactical',validateAudioAsset),
      CT:validateAudioAsset(own(pause,'CT')),T:validateAudioAsset(own(pause,'T')),
      ...(Object.hasOwn(pause,'when')?{when:validateCanvasExpression(own(pause,'when'))}:{}),
      ...(Object.hasOwn(pause,'fadeInMs')?{fadeInMs:number(own(pause,'fadeInMs'),0,60000,true)}:{}),
      ...(Object.hasOwn(pause,'fadeOutMs')?{fadeOutMs:number(own(pause,'fadeOutMs'),0,60000,true)}:{})
    },
    roundWin:{enabled:boolean(own(round,'enabled')),splitMatchWin:boolean(own(round,'splitMatchWin')),asset:validateAudioAsset(own(round,'asset')),matchWin:validateAudioAsset(own(round,'matchWin')),...(Object.hasOwn(round,'when')?{when:validateCanvasExpression(own(round,'when'))}:{})},
    rules:result
  };
}
const flag = path => ({kind:'state',path,op:'eq',value:true});
const active = (context,...paths) => evaluateCanvasExpression({kind:'all',items:paths.map(flag)},context) === true;
/** Shared edge detector: repeated GSI packets cannot restart a victory track. */
export function createMediaIntentResolver({now=()=>performance.now(),settleMs=300}={}) {
  const previous = new Map(), episodes = new Map(), seen = new Set(); let primed = false, pending=null;
  const historical = new Set(), retired = new Set();
  let session=0, map='', provider='', resetting=false, armed=true, progress={round:null,total:null,scores:null};
  return { update(config,context,{active:allowed=true}={}) {
    const media=validateMediaSettings(config), loops=[], oneShots=[];
    const time=now();
    const track=(id,asset,extras={})=>({id,asset,volume:1,loop:false,resume:false,priority:50,key:session+':'+id,...extras});
    const match=context.match||{}, raw=context.gsi||{};
    const round=active(context,'roundOver'), final=active(context,'matchWin');
    const nextMap=typeof match.map==='string'&&match.map.trim()?match.map:map;
    const nextProvider=String(match.providerId||raw.provider?.steamid||provider);
    const identity=JSON.stringify([nextMap,nextProvider]), oldIdentity=JSON.stringify([map,provider]);
    const changed=!!(map&&nextMap!==map||provider&&nextProvider!==provider);
    const preMatch=['warmup','waiting'].includes(match.phase)||['warmup','waiting'].includes(match.mapPhase);
    const index=match.roundIndex??match.round, indexKnown=Number.isSafeInteger(index)&&index>=0;
    const indexTrusted=indexKnown&&(!Object.hasOwn(raw,'map')||Number.isSafeInteger(raw.map?.round));
    const scoreKnown=Number.isSafeInteger(match.score?.CT)&&match.score.CT>=0&&Number.isSafeInteger(match.score?.T)&&match.score.T>=0;
    // A partial raw map block can normalize absent scores to zero. Such a
    // packet is not evidence that a match restarted.
    const resetScoreKnown=scoreKnown&&(!Object.hasOwn(raw,'map')||Number.isFinite(raw.map?.team_ct?.score)&&Number.isFinite(raw.map?.team_t?.score));
    const total=scoreKnown?match.score.CT+match.score.T:null;
    const zeroRestart=resetScoreKnown&&total===0&&indexTrusted&&progress.round!==null&&index<progress.round&&progress.total>0;
    let stale=changed&&(round||final)&&retired.has(identity);
    if(!stale&&(changed||preMatch&&!resetting||zeroRestart)){
      if(map||provider)retired.add(oldIdentity);if(retired.size>32)retired.delete(retired.values().next().value);
      session++;seen.clear();pending=null;armed=false;progress={round:null,total:null,scores:null};
    }
    const stable={...match,map:nextMap,roundIndex:indexTrusted?index:progress.round??index,score:resetScoreKnown?match.score:progress.scores||match.score};
    const outcome=canvasMatchOutcome(context.settings,stable,raw);
    const rawKey=final?'match:'+outcome.matchKey:'round:'+(media.roundWin.when?JSON.stringify([stable.map,stable.roundIndex??stable.round]):outcome.roundKey);
    // A trailing old over/gameover packet must not promote the new match's
    // progress. Once its rounds genuinely reach this result it may play again.
    if(!stale&&session>0&&(round||final)&&historical.has(rawKey))stale=!armed||progress.total!==null&&scoreKnown&&total>progress.total+1||progress.round!==null&&indexKnown&&index>progress.round+1;
    if(!stale){
      map=nextMap;provider=nextProvider;resetting=preMatch;
      if(!preMatch&&!(round||final))armed=true;
      if(!preMatch){if(indexTrusted)progress.round=index;if(resetScoreKnown){progress.total=total;progress.scores=match.score;}}
    }
    const victory=armed&&!preMatch&&!stale&&(media.roundWin.when?evaluateCanvasExpression(media.roundWin.when,context)===true:round||final);
    if(!allowed||!media.enabled||!media.roundWin.enabled)pending=null;
    if(final&&pending?.matchKey===outcome.matchKey)pending=null;
    if (victory) {
      const key=session+':'+rawKey;
      if(final)seen.add(session+':round:'+outcome.roundKey);
      historical.add(rawKey);if(historical.size>256)historical.delete(historical.values().next().value);
      if (!seen.has(key)) {
        seen.add(key); if(seen.size>256)seen.delete(seen.values().next().value);
        if (primed && media.enabled && media.roundWin.enabled && allowed) {
          const asset=final&&media.roundWin.splitMatchWin?media.roundWin.matchWin:media.roundWin.asset;
          if(asset){const value=track(final?'match-win':'round-win',asset,{key,priority:final?90:80});if(final)oneShots.push(value);else pending={track:value,matchKey:outcome.matchKey,at:time+settleMs};}
        }
      }
    }
    if(pending&&pending.at<=time){oneShots.push(pending.track);pending=null;}
    const pause=media.pause;
    if (media.enabled && pause.enabled && evaluateCanvasExpression(pause.when||flag('timeout'),context)===true) {
      const side=active(context,'pauseSideCT')?'CT':active(context,'pauseSideT')?'T':null;
      let asset=pause.asset, channel=pause.splitKinds?'all':side||'all';
      if (pause.splitSides && side && pause[side]) {
        asset=pause[side];
        channel=side;
      } else if (pause.splitKinds) {
        const kind=active(context,'technical')?'technical':side?'tactical':null;
        if (kind && pause[kind]) {
          asset=pause[kind];
          channel=kind;
        }
      }
      if(asset)loops.push(track('pause-'+channel,asset,{loop:true,resume:pause.resume,priority:20,...(pause.fadeInMs!==undefined?{fadeInMs:pause.fadeInMs}:{}),...(pause.fadeOutMs!==undefined?{fadeOutMs:pause.fadeOutMs}:{})}));
    }
    for(const rule of media.rules){
      const yes=evaluateCanvasExpression(rule.when,context)===true, before=previous.get(rule.id)===true;
      if(yes&&!before)episodes.set(rule.id,(episodes.get(rule.id)||0)+1);
      previous.set(rule.id,yes);
      if(!yes||!rule.asset||!media.enabled)continue;
      const value=track(rule.id,rule.asset,{volume:rule.volume,loop:rule.loop,resume:rule.resume,priority:rule.priority,key:session+':'+rule.id+':'+episodes.get(rule.id)});
      if(rule.trigger==='while'||rule.loop)loops.push(value);
      else if(primed&&!before&&allowed)oneShots.push(value);
    }
    const ids=new Set(media.rules.map(rule=>rule.id));for(const id of previous.keys())if(!ids.has(id)){previous.delete(id);episodes.delete(id);}
    primed=true;
    return {loops:allowed&&media.enabled?loops:[],oneShots:allowed&&media.enabled?oneShots:[],nextInMs:pending?Math.max(1,pending.at-time):null};
  } };
}
