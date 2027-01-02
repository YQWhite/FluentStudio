function startStudio(config) {
 if(window!==window.top || location.origin!==config.origin || location.pathname!==new URL(config.url).pathname)return;
 const ctrl=config.label==='main';
 const startup={expanded:!!config.hidden,anchor:null};
 let startupChanged=()=>{};
 function receiveStartup(value){
   if(!value||typeof value!=='object')return;
   if(value.expanded===true)startup.expanded=true;
   if(value.anchor&&['x','y','size'].every(k=>Number.isFinite(value.anchor[k])))startup.anchor=value.anchor;
   startupChanged();
 }
 if(ctrl){
   Object.defineProperty(window,'__fluentStartupState',{get:()=>({...startup,anchor:startup.anchor&&{...startup.anchor}})});
   addEventListener('studio-startup-state',e=>receiveStartup(e.detail));
   addEventListener('studio-expanded',()=>receiveStartup({expanded:true}));
 }
 const pending=new Map(), queue=[], subscriptions=new Map();
 let seq=0,visible=false,socket;
 function subscribe(topic,fn){
    let set=subscriptions.get(topic);if(!set)subscriptions.set(topic,set=new Set());
    set.add(fn);return ()=>set.delete(fn);
 }
 function send(event){
    const json=JSON.stringify(event);
    if(socket?.readyState===1)socket.send(json);else queue.push(json);
 }
 function connect(){
    const ws=socket=new WebSocket('ws://127.0.0.1:'+config.port+'/desktop');
    ws.onopen=()=>{
      ws.send(JSON.stringify({label:config.label,token:config.token}));
      for(const json of queue.splice(0))ws.send(json);
    };
    ws.onmessage=e=>{
      const {topic,value,id,error}=JSON.parse(e.data);
      if(topic){
        if(topic==='ping'){send({type:'pong',id:value});return}
        if(topic==='startup-state'){receiveStartup(value);return}
        if(topic==='output-visibility')visible=!!value;
        subscriptions.get(topic)?.forEach(f=>f(value));
      }else if(pending.has(id)){
        const action=pending.get(id);pending.delete(id);if(error)action.reject(Error(error));else action.resolve(value);
      }
    };
    ws.onclose=()=>{
      for(const action of pending.values())action.reject(Error('Local host disconnected'));
      pending.clear();
      if(!closing)setTimeout(connect,800);
    };
 }
 let closing=false;
 addEventListener('pagehide',()=>{closing=true;socket.close()},{once:true});
 connect();
 if(ctrl){
   const openWindow=window.open.bind(window);
   window.open=(url,name,features)=>{
     const match=/^studio-tools-(tools|inspector)-(left|right)$/.exec(name);
     if(!match||url!=='about:blank')return null;
     const [,tool,side]=match;
     const left=side==='left',width=tool==='tools'?128:360;
     const min=screen.availLeft??0,max=min+(screen.availWidth||outerWidth);
     const leftGap=screenX-width-12, rightGap=screenX+outerWidth+12;
     const canLeft=leftGap>=min, canRight=rightGap+width<=max;
     const x=left ? (canLeft?leftGap:(canRight?rightGap:min)) : (canRight?rightGap:(canLeft?leftGap:max-width));
     const height=Math.min(760,Math.max(240,outerHeight-72));
     const top=Math.max(screen.availTop??0,Math.min((screen.availTop??0)+(screen.availHeight||height)-height,screenY+44));
     const popupFeatures=[features,`width=${width}`,`height=${height}`,`left=${Math.max(min,Math.min(max-width,x))}`,`top=${top}`,'location=no','toolbar=no','menubar=no','status=no','scrollbars=no'].filter(Boolean).join(',');
     const pop=openWindow('about:blank#'+name,name,popupFeatures);
     if(!pop)return null;
     let last='';
     const place=()=>{
       if(pop.closed){clearInterval(watch);return}
       const size=[screenX,screenY,outerWidth,outerHeight].join();
       if(size===last)return;
       last=size;
       const min=screen.availLeft??0,max=min+(screen.availWidth||outerWidth);
       const leftGap=screenX-width-12, rightGap=screenX+outerWidth+12;
       const canLeft=leftGap>=min, canRight=rightGap+width<=max;
       const x=left ? (canLeft?leftGap:(canRight?rightGap:min)) : (canRight?rightGap:(canLeft?leftGap:max-width));
       const height=Math.min(760,Math.max(240,outerHeight-72));
       pop.resizeTo(width,height);
       const top=Math.max(screen.availTop??0,Math.min((screen.availTop??0)+(screen.availHeight||height)-height,screenY+44));
       pop.moveTo(Math.max(min,Math.min(max-width,x)),top);
     };
     const watch=setInterval(place,250);place();
     addEventListener('pagehide',()=>{clearInterval(watch);if(!pop.closed)pop.close()},{once:true});
     return pop;
   };
   const invoke=(action,payload)=>new Promise((resolve,reject)=>{
     const id=++seq;pending.set(id,{resolve,reject});send({id,action,payload});
   });
   Object.defineProperty(window,'desktop',{value:Object.freeze({
     kind:'desktop',invoke,onState:f=>subscribe('desktop-state',f),onVoice:f=>subscribe('voice-state',f)
   })});
   function draggable(node){
     if(node.closest('button,input,a,select,textarea,[role=button],[contenteditable]'))return false;
     while(node&&node.nodeType===1){
       const s=getComputedStyle(node).getPropertyValue('-webkit-app-region');
       if(s==='drag'||node.hasAttribute('data-tauri-drag-region'))return true;
       if(s==='no-drag')return false;
       node=node.parentElement;
     }
     return false;
   }
   document.addEventListener('mousedown',e=>{
      if(e.button===0&&draggable(e.target)){e.preventDefault();if(e.detail===2)invoke('maximize');else send({type:'drag'})}
   });
 }else{
   Object.defineProperty(window,'fluentOutput',{value:{isVisible:()=>visible,onVisibility:fn=>{fn(visible);return subscribe('output-visibility',fn)}}});
 }
 function mountStartup(){
   if(!ctrl){send({type:'paint'});return}
   let ready=false,revealing=false,mask,recovery;
   let first=true;
   try{first=!sessionStorage.getItem('studio-started');sessionStorage.setItem('studio-started','1');}catch{}
   if(!config.hidden && first){
     mask=document.createElement('div');
     mask.dataset.studioStartupMask='';
     mask.style.cssText='position:fixed;inset:0;background:#101214;display:grid;place-items:center;z-index:2147483647';
     mask.innerHTML='<svg xmlns="http://www.w3.org/2000/svg" width="104" height="104" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="#dfff00"/><path d="M19 15h31L28 37h17L14 55l9-25h-9z" fill="#111411"/></svg>';
     document.body.append(mask);
   }
   function reveal(){
     if(!mask)return;
     if(startup.anchor){
       const a=startup.anchor,dpr=devicePixelRatio||1;
       mask.firstChild.style.cssText='position:absolute;left:'+a.x/dpr+'px;top:'+a.y/dpr+'px;width:'+a.size/dpr+'px;height:'+a.size/dpr+'px;transform:translate(-50%,-50%)';
     }
     if(!ready||!startup.expanded||revealing)return;
     revealing=true;
     const remove=()=>{mask?.remove();mask=null;};
     setTimeout(remove,220);
     try{mask.animate([{opacity:1},{opacity:0}],{duration:130,fill:'forwards'}).finished.then(remove,remove);}
     catch{remove();}
   }
   startupChanged=reveal;
   reveal();
   const observer=new MutationObserver(check);
   const timer=setTimeout(showRecovery,10000);
   function check(){if(document.querySelector('[data-language-gate],.nx-app,.nx-panel-content,.module-error'))finish()}
   function finish(){
     if(ready)return;
     ready=true;
     observer.disconnect();clearTimeout(timer);
     recovery?.remove();
     // DOM readiness must not wait on animation frames in a clipped or
     // temporarily occluded WebView.
     dispatchEvent(new Event('studio-content'));send({type:'ready'});reveal();
   }
   function showRecovery(){
     if(ready||recovery)return;
     mask?.remove();mask=null;
     const strings={
       'zh-CN':['界面加载未完成','可以重新加载界面，后台服务会继续运行。','重新加载界面'],
       'zh-TW':['介面尚未載入完成','可以重新載入介面，背景服務會繼續執行。','重新載入介面'],
       'ja-JP':['画面の読み込みが完了していません','バックグラウンド処理を続けたまま、画面を再読み込みできます。','画面を再読み込み'],
       'ko-KR':['화면을 불러오지 못했습니다','백그라운드 서비스를 유지하며 화면을 다시 불러올 수 있습니다.','화면 다시 불러오기'],
       'ru-RU':['Интерфейс не загрузился','Можно перезагрузить интерфейс. Фоновые службы продолжат работу.','Перезагрузить интерфейс'],
       'en-US':['The interface has not finished loading','Reload the interface while background services keep running.','Reload interface'],
     };
     const text=strings[config.locale]||strings['en-US'];
     recovery=document.createElement('section');recovery.dataset.studioStartupError='';
     recovery.setAttribute('role','alert');
     recovery.style.cssText='position:fixed;inset:0;z-index:2147483646;background:#101214;color:#eef3ed;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;font:14px "Segoe UI",sans-serif';
     const heading=document.createElement('h2');heading.textContent=text[0];
     const detail=document.createElement('p');detail.textContent=text[1];
     const retry=document.createElement('button');retry.textContent=text[2];
     retry.style.cssText='background:#dfff00;color:#111411;padding:10px 20px;border:0;border-radius:6px;cursor:pointer;font:inherit';
     retry.addEventListener('click',()=>location.reload());
     recovery.append(heading,detail,retry);document.body.append(recovery);
     send({type:'startup-error'});
   }
   observer.observe(document.body,{subtree:true,childList:true});
   send({type:'paint'});check();
 }
 if(ctrl){
   if(document.body)mountStartup();
   else{
     const bodyObserver=new MutationObserver(()=>{if(document.body){bodyObserver.disconnect();mountStartup();}});
     bodyObserver.observe(document,{childList:true,subtree:true});
   }
 }else if(document.readyState==='loading')addEventListener('DOMContentLoaded',mountStartup,{once:true});
 else mountStartup();
}
