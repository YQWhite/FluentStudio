// Audio routing is injected so fades, resumption and prioritization can be
// verified without opening an audio device or making a sound.
/** @param {any} options */
export function createMediaPlayer({context,createAudio,onState=()=>{},onError=()=>{},setTimer=setTimeout,clearTimer=clearTimeout}) {
  const cache=new Map(), completed=new Set(); let current=null, loops=[], config={volume:.7,fadeInMs:800,fadeOutMs:1000}, closed=false;
  const fade=(entry,key)=>entry.track[key]??config[key];
  const identity=track=>track.id+'|'+track.asset;
  function gain(entry,value,ms){if(ms>0&&entry.targetVolume===value)return;entry.targetVolume=value;const time=context.currentTime;if(entry.gain.gain.cancelAndHoldAtTime)entry.gain.gain.cancelAndHoldAtTime(time);else{const held=entry.gain.gain.value;entry.gain.gain.cancelScheduledValues(time);entry.gain.gain.setValueAtTime(held,time);}entry.gain.gain.linearRampToValueAtTime(value,time+ms/1000);}
  function cancel(entry){if(entry.timer!==undefined){clearTimer(entry.timer);entry.timer=undefined;}}
  function clearEnd(entry){if(entry.endTimer!==undefined){clearTimer(entry.endTimer);entry.endTimer=undefined;}}
  // 按剩余播放时间和当前速率安排淡出，缓冲或切换后重算。
  function scheduleEnd(entry){
    clearEnd(entry);if(current!==entry||entry.audio.loop||entry.audio.paused||entry.audio.ended||entry.ending||!Number.isFinite(entry.audio.duration))return;
    const remaining=Math.max(0,(entry.audio.duration-entry.audio.currentTime)*1000/Math.max(.1,entry.audio.playbackRate||1));
    const begin=()=>{entry.endTimer=undefined;if(current!==entry||entry.audio.paused||entry.audio.ended)return;entry.ending=true;gain(entry,0,Math.min(fade(entry,'fadeOutMs'),Math.max(0,(entry.audio.duration-entry.audio.currentTime)*1000/Math.max(.1,entry.audio.playbackRate||1))));};
    if(remaining<=fade(entry,'fadeOutMs'))begin();else entry.endTimer=setTimer(begin,remaining-fade(entry,'fadeOutMs'));
  }
  function pause(entry,immediate=false){cancel(entry);clearEnd(entry);gain(entry,0,immediate?0:fade(entry,'fadeOutMs'));const finish=()=>{entry.timer=undefined;entry.audio.pause();if(!entry.track.resume)entry.audio.currentTime=0;};if(immediate||!fade(entry,'fadeOutMs'))finish();else entry.timer=setTimer(finish,fade(entry,'fadeOutMs'));}
  function entryFor(track){const key=identity(track);let entry=cache.get(key);if(entry)return entry;
    if(cache.size>=64)for(const [oldKey,old]of cache){if(old!==current&&old.audio.paused&&old.timer===undefined){clearEnd(old);old.source.disconnect();old.gain.disconnect();old.audio.removeAttribute?.('src');old.audio.load?.();cache.delete(oldKey);break;}}
    const audio=createAudio(track.asset),source=context.createMediaElementSource(audio),node=context.createGain();node.gain.value=0;source.connect(node);node.connect(context.destination);audio.preload='none';audio.volume=1;
    entry={audio,source,gain:node,track,timer:undefined,endTimer:undefined,ending:false,type:'while'};cache.set(key,entry);
    for(const event of ['loadedmetadata','durationchange','timeupdate','ratechange','seeked'])audio.addEventListener(event,()=>scheduleEnd(entry));
    for(const event of ['waiting','stalled'])audio.addEventListener(event,()=>clearEnd(entry));
    audio.addEventListener('playing',()=>scheduleEnd(entry));
    audio.addEventListener('ended',()=>{clearEnd(entry);completed.add(entry.track.key);if(completed.size>256)completed.delete(completed.values().next().value);if(current===entry){current=null;reconcile([]);} });
    audio.addEventListener('error',()=>{if(current===entry){onError(new Error('无法播放音频，请检查文件或更换浏览器支持的格式'));pause(entry,true);current=null;}});
    return entry;
  }
  function play(entry){Promise.resolve(entry.audio.play()).then(()=>{if(current===entry){scheduleEnd(entry);onState({phase:'ready',track:entry.track.id});}}).catch(error=>{if(current===entry){clearEnd(entry);gain(entry,0,0);onError(error);}});}
  // 选出当前优先级最高的音轨，处理插播结束后是否续播，以及旧淡出的收尾。
  function reconcile(shots){
    if(closed)return;
    const candidates=[...shots.map(track=>({...track,type:'enter'})),...(current?.type==='enter'&&!current.audio.ended?[{...current.track,type:'enter'}]:[]),...loops.filter(track=>track.loop||!completed.has(track.key)).map(track=>({...track,type:'while'}))].sort((a,b)=>b.priority-a.priority);
    const winner=candidates[0];
    if(!winner){if(current){pause(current);current=null;}return;}
    if(current&&identity(current.track)===identity(winner)&&current.track.key===winner.key){current.track=winner;if(!current.ending)gain(current,winner.volume*config.volume,fade(current,'fadeInMs'));return;}
    const next=entryFor(winner);
    for(const entry of cache.values())if(entry!==current&&entry!==next&&entry.timer!==undefined)pause(entry,true);
    if(current&&current!==next)pause(current);
    cancel(next);clearEnd(next);next.ending=false;next.track=winner;next.type=winner.type;next.audio.loop=winner.loop;
    if(!winner.resume||next.audio.ended)next.audio.currentTime=0;
    current=next;gain(next,winner.volume*config.volume,fade(next,'fadeInMs'));play(next);
  }
  return {
    update(intents,settings){if(closed)return;config={...config,...settings};loops=intents.loops||[];reconcile(intents.oneShots||[]);},
    retry(){if(current){gain(current,current.track.volume*config.volume,fade(current,'fadeInMs'));play(current);}else reconcile([]);},
    stop(){loops=[];for(const entry of cache.values())pause(entry,true);current=null;},
    close(){if(closed)return;closed=true;for(const entry of cache.values()){pause(entry,true);entry.source.disconnect();entry.gain.disconnect();entry.audio.removeAttribute?.('src');entry.audio.load?.();}cache.clear();current=null;},
    snapshot(){return{track:current?.track.id||null,asset:current?.track.asset||null,cacheSize:cache.size};},
  };
}
