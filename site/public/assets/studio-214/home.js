const $=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)]
const media=file=>new URL(file,import.meta.url).href
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
function animate(node){
 if(!reduced.matches) node.animate([{opacity:.53,transform:'translateY(6px)'},{opacity:1,transform:'none'}],{duration:290,easing:'ease-out'})
}
const header=$('header'),menu=$('#menu'),links=all('nav a')
function setMenu(open){
 menu.setAttribute('aria-expanded',String(open))
 menu.setAttribute('aria-label',open?'收起导航':'展开导航')
}
menu.onclick=()=>setMenu(menu.getAttribute('aria-expanded')!=='true')
document.addEventListener('click',e=>{if(!menu.contains(e.target))setMenu(false)})
document.addEventListener('keydown',e=>{
 if(e.key==='Escape' && menu.getAttribute('aria-expanded')==='true'){setMenu(false);menu.focus()}
})
const sections=links.map(a=>$(a.hash))
function track(){
 header.classList.toggle('solid',scrollY>28)
 let current=sections.findLastIndex(section=>section.getBoundingClientRect().top<=130)
 if(scrollY+innerHeight>=document.documentElement.scrollHeight-3) current=links.length-1
 links.forEach((a,i)=>a.classList.toggle('active',current===i))
}
addEventListener('scroll',track,{passive:true})
addEventListener('resize',track)
track()

const previews={
 overview:'试试右侧的播出控制，切换左边的节目画面。',
 hud:'双方比分、经济和装备随比赛更新。试试上方的残局布局。',
 solo:'一队只剩一人时，侧栏换成这名选手的个人信息卡。',
 duel:'双方各剩一人时，两张选手卡并排居中，血量对比更直观。',
 canvas:'把比分条拖到合适的位置，换上自己的赛事标志。',
 tournament:'从赛程里选中下一场，点击「加载到导播」就能带入比赛配置。',
 listenin:'选中一段队内语音，听听刚才那波是怎么指挥的。',
 selected:'勾选想展示的公屏聊天，检查右侧预览，再决定什么时候上屏。',
 result:'按队伍查看选手表现，对照经济曲线和回合历史复盘。'
}
const tabs=all('[role=tab]'),screen=$('.screen-image'),panel=$('#panel')
const program=$('#program')
program.hidden=!screen.naturalWidth
screen.addEventListener('load',()=>{program.hidden=index!==0})
let index=0
function show(name,focus=false){
 const group=['duel','solo'].includes(name)?'hud':name==='selected'?'listenin':name
 index=tabs.findIndex(tab=>tab.dataset.name===group)
 const selected=tabs[index]
 $('#program').hidden=index!==0
 $('.mobile-select').hidden=index!==0
 tabs.forEach(tab=>{
  tab.setAttribute('aria-selected',String(tab===selected))
  tab.tabIndex=tab===selected?0:-1
 })
 if(focus) selected.focus({preventScroll:true})
 panel.setAttribute('aria-labelledby',selected.id)
 $('#modes').hidden=group!=='hud'
 $('#comms').hidden=group!=='listenin'
 all('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===name)))
 $('#counter').textContent='0'+(index+1)+' / 06'
 $('#description').textContent=previews[name]
 screen.alt=selected.textContent+' · '+previews[name]
 screen.src=media(name+'.webp')
 screen.classList.toggle('fit',['hud','result'].includes(group))
 animate(screen)
}
function step(n){show(tabs[(index+n+tabs.length)%tabs.length].dataset.name)}
tabs.forEach((tab,i)=>{
 tab.onclick=()=>show(tab.dataset.name)
 tab.onkeydown=e=>{
  const jump=matchMedia('(max-width:840px)').matches?3:1
  const to={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:tabs.length-1,ArrowUp:i-jump,ArrowDown:i+jump}[e.key]
  if(to==null)return
  e.preventDefault()
  show(tabs[(to+tabs.length)%tabs.length].dataset.name,true)
 }
})
all('[data-shift]').forEach(b=>b.onclick=()=>step(Number(b.dataset.shift)))
all('[data-view]').forEach(b=>b.onclick=()=>show(b.dataset.view))
all('[data-target]').forEach(a=>a.onclick=()=>show(a.dataset.target))
let touch
screen.addEventListener('touchstart',e=>{touch=e.touches.length===1?e.touches[0]:null},{passive:true})
screen.addEventListener('touchend',e=>{
 if(!touch)return
 const dx=e.changedTouches[0].clientX-touch.clientX,dy=e.changedTouches[0].clientY-touch.clientY
 if(Math.abs(dx)>60 && Math.abs(dx)>Math.abs(dy)*1.4)step(dx<0?1:-1)
 touch=null
},{passive:true})

const viewer=$('#viewer'),movie=$('#viewer video'),still=$('#viewer img')
function view(isFilm){
 movie.hidden=!isFilm;still.hidden=isFilm
 $('#viewer p').hidden=true
 if(isFilm) movie.src='/portal-api/film'
 else {const image=index===0&&!feed.hidden?$('.feed img'):screen;still.src=image.src;still.alt=image.alt}
 viewer.showModal()
 if(isFilm)movie.play().catch(()=>{})
 reconcile()
}
movie.onerror=()=>{if(viewer.open&&!movie.hidden)$('#viewer p').hidden=false}
$('.expand').onclick=screen.onclick=()=>view(false)
$('#watch-film').onclick=()=>view(true)
$('.close').onclick=()=>viewer.close()
viewer.onclick=e=>{if(e.target===viewer)viewer.close()}
viewer.onclose=()=>{
 movie.pause()
 if(movie.hasAttribute('src')){movie.removeAttribute('src');movie.load()}
 reconcile()
}
const director=$('.director'),graphic=$('.demo img'),control=$('.demo button')
const captions={director:'Mirage · 运镜与切人示意',clips:'Replay · 从副机片段中选择回放',listenin:'Listen-in · 多轨录音剪选',canvas:'画布编辑 · 拖动与对齐',result:'赛后战报 · 选手数据与经济走势'}
let visible=false,paused=reduced.matches
function reconcile(){
 const playing=visible&&!paused&&!viewer.open&&!document.hidden&&!director.hidden
 director.classList.toggle('playing',playing)
 renderControl(!playing)
}
function renderControl(stopped){
 control.setAttribute('aria-label',stopped?'播放动画':'暂停动画')
 control.innerHTML=stopped?'<svg viewBox="0 0 24 24" width="18" fill="currentColor" aria-hidden="true"><path d="M6 3v18l15-9z"/></svg>':'<svg viewBox="0 0 24 24" width="18" fill="currentColor" aria-hidden="true"><path d="M5 3h5v18H5zm9 0h5v18h-5z"/></svg>'
}

control.onclick=()=>{paused=!paused;reconcile()}
new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;reconcile()},{threshold:.18}).observe($('.demo'))
document.addEventListener('visibilitychange',reconcile)
reduced.addEventListener('change',()=>{paused=reduced.matches;reconcile()})
for(const d of all('[data-demo]'))d.ontoggle=()=>{
 if(!d.open)return
 const name=d.dataset.demo
 all('[data-demo]').forEach(other=>{if(other!==d)other.open=false})
 director.hidden=control.hidden=name!=='director'
 graphic.hidden=!director.hidden
 if(director.hidden){graphic.src=media(name+'.webp');graphic.alt=captions[name]}
 $('.demo-label span').textContent=captions[name]
 animate(director.hidden?graphic:director)
 reconcile()
}

const installer=$('#installer'),statusLine=$('#status'),retry=$('#retry')
const channels={
 lts:{title:'Studio 主端',suffix:'',tag:'LTS'},
 replay:{title:'Replay 副端',suffix:'?channel=replay',tag:'Replay'}
}
function refresh(){
 const key=$('[name=edition]:checked').value
 const channel=channels[key]
 const available=channel.ready||(key==='lts'&&!channel.unpublished)
 if(available){installer.href='/portal-api/download'+channel.suffix;installer.removeAttribute('aria-disabled')}
 else {installer.removeAttribute('href');installer.setAttribute('aria-disabled','true')}
 installer.querySelector('span').textContent='下载 '+channel.title
 statusLine.textContent=channel.status||'正在查询版本…'
 retry.hidden=!channel.error
}
async function check(key){
 const channel=channels[key]
 Object.assign(channel,{ready:false,error:false,unpublished:false,status:''})
 refresh()
 try {
  const res=await fetch('/portal-api/release'+channel.suffix,{cache:'no-store',signal:AbortSignal.timeout(9000)})
  if(res.status===204){channel.unpublished=true;channel.status=channel.title+'暂未发布';channel.error=true;return}
  if(!res.ok)throw new Error()
  const data=await res.json()
  if(!/^\d+\.\d+\.\d+$/.test(data.version)||data.packageFormat!=='installer')throw new Error()
  channel.ready=true
  channel.status='v'+data.version+' '+channel.tag+'  ·  Windows x64'+(data.size>0?'  ·  '+(data.size/1e6).toFixed(1)+' MB':'')
  if(key==='lts')$('[data-version]').textContent='v'+data.version
 }catch{
  channel.error=true
  channel.status=key==='lts'?'Windows x64 · 暂时无法读取版本号':'暂时无法获取副端下载，请稍后重试'
 }finally{refresh()}
}
all('[name=edition]').forEach(radio=>radio.onchange=refresh)
$('[data-replay]').onclick=()=>{$('[value=replay]').checked=true;refresh()}
retry.onclick=()=>check($('[name=edition]:checked').value)
check('lts');check('replay')



// The preview operates entirely in the page and never changes a live broadcast.
const sceneButtons=all('[data-scene]'), select=$('.mobile-select select'), feed=$('.feed')
function switchScene(name){
 const selected=sceneButtons.find(button=>button.dataset.scene===name)
 if(!selected)return
 select.value=name
 sceneButtons.forEach(button=>button.setAttribute('aria-pressed',String(button===selected)))
 feed.hidden=name==='hud'
 if(!feed.hidden){
  const img=$('.feed img')
  img.alt=selected.textContent+' · 模拟比赛'
  img.src=media(name+'.webp')
  animate(img)
 }
 $('#description').textContent='正在预览「'+selected.textContent+'」 · 使用模拟比赛数据'
}
sceneButtons.forEach(button=>button.onclick=()=>switchScene(button.dataset.scene))
select.onchange=()=>switchScene(select.value)
feed.onclick=()=>view(false)