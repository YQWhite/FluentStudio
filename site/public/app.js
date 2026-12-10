const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const accountDialog=$('#account-dialog'), content=$('#account-content'), message=$('#account-message');
let session=null, view='login', accountTab='overview', pendingEmail='', busy=false, sessionFlight, previousFocus, toastTimer;
let archivedOwner, archives = [], selectedArchive = null;
let syncState=null,syncOwner=null,syncLoading=false,syncFailure='',syncConsent=false,workspaceState=null,workspaceFailure='',workspaceCode=new URLSearchParams(location.search).get('workspace')||'',workspaceVerificationSent=false,workspaceAvatar='';
const tierNames={personal:'个人版',professional:'专业版',developer:'开发者版',flagship:'旗舰版'};
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const duration=seconds=>{const n=Math.max(0,Math.floor(Number(seconds)||0));return [Math.floor(n/3600),Math.floor(n/60)%60,n%60].map(v=>String(v).padStart(2,'0')).join(':')};
const date=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';
function toast(text){const node=$('#toast');node.textContent=text;node.classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>node.classList.remove('visible'),4500)}
function showMessage(text='',error=false){message.textContent=text;message.classList.toggle('error',error)}
async function request(route,{method='GET',body}={}){
  if(method!=='GET'&&!session?.csrf)await loadSession();
  const response=await fetch('/portal-api/'+route,{method,credentials:'same-origin',headers:{Accept:'application/json',...(body?{'Content-Type':'application/json'}:{}),...(method!=='GET'?{'X-CSRF-Token':session.csrf}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(response.status===204)return null;
  let data;try{data=await response.json()}catch{throw Error('连接暂时不可用，请稍后重试。')}
  if(!response.ok){if(response.status===401){session=null;updateHeader()}throw Object.assign(Error(data.error||'操作未完成，请重试。'),{code:data.code,status:response.status})}
  return data;
}
// 账号入口和弹窗可能同时读取会话，共用一次请求。
async function loadSession(){if(sessionFlight)return sessionFlight;sessionFlight=request('session').then(data=>{session=data;updateHeader();return data}).finally(()=>sessionFlight=null);return sessionFlight}
function updateHeader(){for(const button of $$('[data-account]'))if(button.closest('.nav-actions'))button.textContent=session?.authenticated?session.user.nickname:'登录 / 注册'}
function field(label,name,{type='text',auto,max=254,value='',required=true,min,pattern}={}){return `<label class="form-field">${label}<input name="${name}" type="${type}" ${required?'required':''} maxlength="${max}" ${min?`minlength="${min}"`:''} ${pattern?`pattern="${pattern}"`:''} autocomplete="${auto||'off'}" value="${esc(value)}"></label>`}
function switchButton(name,label){return `<button type="button" data-view="${name}">${label}</button>`}
function syncContent(){
 const status=syncLoading?'正在读取…':syncFailure||(!syncState?'暂时无法读取同步设置':syncState.enabled?'已开启':'已关闭，云端配置已保留');
 return `<section class="site-cloud-sync profile-card" id="site-cloud-sync" aria-label="个人云同步设置">
   <div class="site-sync-heading"><div><h3>个人云同步</h3><p>在客户端之间同步比赛配置、画布和素材。</p></div>
   <button type="button" role="switch" aria-label="个人云同步" aria-checked="${!!syncState?.enabled}" data-action="sync-toggle" ${busy||syncLoading||!syncState?'disabled':''}><i></i></button></div>
   <div class="profile-sync-meta">
     <p class="site-sync-status${syncFailure?' error':''}" role="status">${esc(status)}</p>
     ${syncState?.updatedAt?`<p class="site-sync-date">上次保存 ${date(syncState.updatedAt)}</p>`:''}
     ${syncFailure?'<button type="button" class="text-button" data-action="sync-refresh">重试</button>':''}
   </div>
 </section>`;
}
function paintSync(){const target=$('#site-cloud-sync');if(target)target.outerHTML=syncContent()}
async function loadSync(prompt=false){
 if(!session?.authenticated)return;
 const owner=session.user.id;if(syncOwner!==owner){syncState=null;syncConsent=false}syncOwner=owner;syncLoading=true;syncFailure='';paintSync();
 try{const next=await request('sync/state');if(session?.user?.id!==owner)return;syncState=next;if(prompt)syncConsent=next.decidedAt===null}
 catch(error){if(error.status===401){view='login';syncConsent=false}if(session?.user?.id===owner)syncFailure=error.message}
 finally{if(syncOwner===owner){syncLoading=false;paintSync()}}
}
function workspaceContent(){
 const w=workspaceState?.workspace,eligible=workspaceState?.eligible,admin=w?.role==='admin';
 const common='<section class="site-workspace profile-disclosure-body" id="site-workspace">';
 if(workspaceFailure)return common+`<p class="site-sync-status error">${esc(workspaceFailure)}</p><button class="text-button" data-action="workspace-refresh">重新读取</button></section>`;
 if(!workspaceState)return common+'<p class="site-sync-status">正在读取工作空间…</p></section>';
 if(w){return common+`<div class="site-space-summary">${w.avatar?`<img src="${esc(w.avatar)}" alt="">`:`<span>${esc(w.name.slice(0,1))}</span>`}<div><strong>${esc(w.name)}</strong><small>${admin?'管理员':'成员'} · ${w.members.length} 人 · ${w.passwordEnabled?'需密码':'开放加入'}</small></div></div><p class="site-sync-status">${w.syncEnabled?(w.syncReady?'空间配置已就绪':'正在初始化空间配置…'):'本账号的空间同步已暂停'}</p>${admin?`<div class="site-space-members"><strong>成员与权限</strong>${w.members.map(m=>`<div><span>${esc(m.nickname)} · ${m.owner?'创建者':m.role==='admin'?'管理员':'成员'}</span>${m.owner?'<span>管理员</span>':`<select aria-label="${esc(m.nickname)}权限" data-workspace-member="${esc(m.userId)}" data-member-field="role" ${!w.owner&&m.role==='admin'?'disabled':''}><option value="member" ${m.role==='member'?'selected':''}>成员</option><option value="admin" ${m.role==='admin'?'selected':''}>管理员</option></select>`}<label><input type="checkbox" data-workspace-member="${esc(m.userId)}" data-member-field="syncEnabled" ${m.syncEnabled?'checked':''} ${!w.owner&&m.role==='admin'?'disabled':''}>同步</label></div>`).join('')}</div><button class="button secondary" data-action="workspace-share" ${!w.syncReady?'disabled':''}>生成分享链接</button><div class="site-space-edit"><form data-form="workspace-settings">${field('空间名称','name',{max:40,value:w.name})}<label class="site-space-avatar">${workspaceAvatar||w.avatar?`<img src="${esc(workspaceAvatar||w.avatar)}" alt="空间头像预览">`:'设置空间头像'}<input type="file" data-workspace-avatar accept="image/png,image/jpeg,image/webp"></label>${field('更换密码（留空不变）','password',{type:'password',min:12,max:128,required:false})}<label class="site-workspace-check"><input type="checkbox" name="passwordEnabled" ${w.passwordEnabled?'checked':''}>加入需要密码</label><button class="button secondary">保存空间设置</button></form></div>`:''}<button class="button secondary" data-action="${w.owner?'workspace-disband':'workspace-leave'}">${w.owner?'解散工作空间':'退出工作空间'}</button></section>`}
 if(!eligible)return common+`<p class="site-sync-status">专业版、开发者版与旗舰版可创建或加入工作空间。</p></section>`;
 return common+`<div class="site-space-forms">${workspaceState.canCreate!==false?`${!session.user.registrationId&&!workspaceVerificationSent?`<button class="button secondary" data-action="workspace-verify">向注册邮箱发送创建验证码</button>`:`<form data-form="workspace-create">${field('空间名称','name',{max:40})}${session.user.registrationId ? '' : field('邮箱验证码','code',{max:6,min:6,pattern:'[0-9]{6}'})}${field('空间密码（可选，至少 12 位）','password',{type:'password',min:12,max:128,required:false})}<button class="button primary">${session.user.registrationId ? '创建空间' : '验证并创建'}</button></form>`}`:''}<form data-form="workspace-join"><h4>加入工作空间</h4>${field('空间邀请码','code',{max:24,value:workspaceCode})}${field('空间密码（若已设置）','password',{type:'password',max:128,required:false})}<button class="button secondary">加入空间</button></form></div></section>`;
}
function workspaceLabel(){
 const workspace=workspaceState?.workspace;
 if(workspaceFailure)return '读取失败';
 if(!workspaceState)return '正在读取…';
 if(workspace)return workspace.name;
 return workspaceState.eligible?'创建或加入':'未加入';
}
async function loadWorkspace(){
 const owner=session?.user?.id;
 if(!owner)return;
 workspaceFailure='';
 try{
   const state=await request('workspace/state');
   if(session?.user?.id===owner)workspaceState=state;
 }catch(error){
   if(session?.user?.id===owner)workspaceFailure=error.message;
 }
 if(session?.user?.id===owner)paintWorkspace();
}
function paintWorkspace(){
 const node=$('#site-workspace');
 if(!node)return;
 $('#profile-workspace-label').textContent=workspaceLabel();
 node.outerHTML=workspaceContent();
}
async function saveSync(enabled){
 const owner=session?.user?.id,result=await request('sync/state',{method:'PATCH',body:{enabled}});
 if(!owner||session?.user?.id!==owner)return;
 const wasConsent=syncConsent;syncState=result;syncConsent=false;syncFailure='';
 if(wasConsent)renderAccount();else paintSync();
 showMessage(enabled?'云同步已开启，客户端会自动同步。':'云同步已关闭，已有云端配置仍会保留。');
}
function authContent(){
  if(session?.sso) return '<h2 id="account-title">登录 FluentStudio</h2><p class="account-lead">使用 ShamiroCloud 账号继续。</p><a class="button primary" href="/api/auth/sso/start">使用 ShamiroCloud 登录</a>';
  if(view==='login')return `<h2 id="account-title">欢迎回到工作台。</h2><p class="account-lead">登录同一个 FluentStudio 账号，查看时长、兑换权益和每日签到。</p><form class="account-form" data-form="login">${field('登录 ID / 邮箱','loginId',{auto:'username',max:254})}${field('密码','password',{type:'password',auto:'current-password',min:8,max:128})}<button class="button primary" type="submit">登录账号 <span>↗</span></button></form><div class="form-links">${switchButton('register','创建账号')}${switchButton('forgot','忘记密码？')}</div>`;
  if(view==='register')return `<h2 id="account-title">准备好下一场转播。</h2><p class="account-lead">登录 ID、邮箱与展示昵称分别保存。注册后验证邮箱即可使用。</p><form class="account-form" data-form="register"><div class="form-row">${field('登录 ID','loginId',{auto:'username',max:32,min:3,pattern:'[a-zA-Z][a-zA-Z0-9_.\\-]{2,31}'})}${field('展示昵称','nickname',{auto:'nickname',max:40})}</div>${field('电子邮箱','email',{type:'email',auto:'email'})}${field('密码（至少 12 位）','password',{type:'password',auto:'new-password',min:12,max:128})}<button class="button primary" type="submit">注册并发送验证码 <span>↗</span></button></form><div class="form-links">${switchButton('login','已有账号，返回登录')}</div>`;
  if(view==='verify')return `<h2 id="account-title">验证你的邮箱。</h2><p class="account-lead">验证码会发送到你填写的邮箱，10 分钟内有效。</p><form class="account-form" data-form="verify">${field('电子邮箱','email',{type:'email',auto:'email',value:pendingEmail})}${field('6 位邮箱验证码','code',{auto:'one-time-code',max:6,min:6,pattern:'[0-9]{6}'})}<button class="button primary" type="submit">验证并登录 <span>↗</span></button></form><div class="form-links"><button type="button" data-action="resend">重新发送验证码</button>${switchButton('login','返回登录')}</div>`;
  if(view==='forgot')return `<h2 id="account-title">找回你的账号。</h2><p class="account-lead">输入注册邮箱，我们会发送密码重置验证码。</p><form class="account-form" data-form="forgot">${field('注册邮箱','email',{type:'email',auto:'email',value:pendingEmail})}<button class="button primary" type="submit">发送重置验证码 <span>↗</span></button></form><div class="form-links">${switchButton('reset','已有验证码')}${switchButton('login','返回登录')}</div>`;
  return `<h2 id="account-title">设置新密码。</h2><p class="account-lead">重置后，已有设备登录会失效，请重新登录客户端。</p><form class="account-form" data-form="reset">${field('注册邮箱','email',{type:'email',auto:'email',value:pendingEmail})}${field('6 位邮箱验证码','code',{auto:'one-time-code',max:6,min:6,pattern:'[0-9]{6}'})}${field('新密码（至少 12 位）','password',{type:'password',auto:'new-password',min:12,max:128})}<button class="button primary" type="submit">重置密码 <span>↗</span></button></form><div class="form-links">${switchButton('forgot','重新发送验证码')}${switchButton('login','返回登录')}</div>`;
}
function profileContent(user){
 const emailState=user.registrationId&&user.email
   ? `<span class="profile-email-state${user.emailVerified?' verified':''}">${user.emailVerified?'已验证':'未验证'}</span>`
   : '';
 const workspaceOpen=workspaceCode&&!workspaceState?.workspace;
 return `<div class="account-profile">
   <section class="profile-card profile-info" aria-labelledby="profile-info-title">
     <div class="profile-card-heading">
       <h3 id="profile-info-title">账号资料</h3>
       ${session.sso?'<a class="profile-account-link" href="https://profile.shamirocloud.cn">管理统一账号 <span aria-hidden="true">↗</span></a>':''}
     </div>
     <dl>
       <div><dt>登录 ID</dt><dd>${esc(user.loginId)}</dd></div>
       <div><dt>电子邮箱</dt><dd><span>${esc(user.email||'未设置')}</span>${emailState}</dd></div>
       ${user.registrationId?`<div><dt>注册 ID</dt><dd>${esc(user.registrationId)}</dd></div>`:''}
       <div><dt>身份有效期</dt><dd>${user.tierExpiresAt?date(user.tierExpiresAt):'未设置到期日'}</dd></div>
     </dl>
     ${session.sso?'':`<form class="account-form" data-form="profile">${field('展示昵称','nickname',{max:40,value:user.nickname})}<button class="button primary" type="submit">保存昵称</button></form>`}
   </section>
   ${syncContent()}
   <details class="profile-card profile-disclosure" id="profile-workspace" ${workspaceOpen?'open':''}>
     <summary><span>工作空间</span><span class="profile-disclosure-meta" id="profile-workspace-label">${esc(workspaceLabel())}</span></summary>
     ${workspaceContent()}
   </details>
   ${archiveContent()}
 </div>`;
}
function accountContent(){
 const {user,usage={},checkin,policy={}}=session;
 if(syncConsent)return `<h2 id="account-title">让你的工作台随账号同行。</h2><p class="account-lead">是否开启云同步？比赛配置、画布布局与上传素材会自动保存，换设备后可继续使用。</p><p class="site-sync-consent-note">你可以随时在「个人资料」中调整。关闭后，本机和云端已有内容都会保留。</p><div class="site-sync-consent-actions"><button type="button" class="button secondary" data-action="sync-decline">暂不启用</button><button type="button" class="button primary" data-action="sync-enable">开启自动同步</button></div>`;
 const initial=Array.from(user.nickname||user.loginId||'F')[0];
 const header=`<h2 id="account-title" class="sr-only">账号中心</h2>
   <div class="account-summary">
     <div class="account-monogram" aria-hidden="true">
       <span>${esc(initial)}</span>
       ${user.avatar?`<img src="${esc(user.avatar)}" alt="" referrerpolicy="no-referrer" width="55" height="55">`:''}
     </div>
     <div class="account-summary-text"><strong>${esc(user.nickname)}</strong><span>${esc(tierNames[user.tier]||user.tier)}</span></div>
   </div>
   <div class="account-tabs" role="tablist" aria-label="账号中心分区">
     ${[['overview','我的时长'],['redeem','兑换码'],['profile','个人资料']].map(([id,label])=>`<button type="button" role="tab" aria-selected="${accountTab===id}" class="${accountTab===id?'active':''}" data-tab="${id}">${label}</button>`).join('')}
   </div>`;
 let body='';
 if(accountTab==='redeem')body=`<p class="account-lead">兑换码可激活身份、增加时长，或同时领取两项权益。兑换结果会同步到客户端。</p><form class="account-form" data-form="redeem">${field('兑换码','code',{max:200})}<button class="button primary" type="submit">激活兑换码 <span>↗</span></button></form>`;
 else if(accountTab==='profile')body=profileContent(user);
 else{
   const prepaid=usage.prepaidSeconds??usage.creditSeconds??0,recurring=usage.cycleRemainingSeconds??usage.recurringRemainingSeconds??0;
   body=`<div class="usage-card"><small>${usage.unlimited?'当前权益':'剩余可用时长'}</small><div class="usage-total">${usage.unlimited?'不限时长':duration(usage.remainingSeconds)}</div><div class="usage-breakdown"><span>预付：${duration(prepaid)}</span>${user.tier==='developer'?`<span>周期：${duration(recurring)}</span>`:''}</div></div>${user.tier==='developer'?`<div class="account-info-row"><span>周期额度</span><span>${duration(policy.developerQuotaSeconds)} / ${Math.round((policy.developerPeriodSeconds||86400)/3600)} 小时</span></div><div class="account-info-row"><span>下次重置（北京时间）</span><span>${date(usage.resetAt)}</span></div>`:''}<div class="account-info-row"><span>功能权限</span><span>${session.capabilities?.canvas?'全部功能已解锁':'基础 HUD 与导播功能'}</span></div>`;
   if(user.tier==='personal'&&checkin){const done=checkin.checkedIn;body+=`<div class="checkin-card"><h3>${done?'今天已签到':'领取今天的创作时间'}</h3><p>${done?'签到奖励已加入预付余额，可在客户端启用 UI 后使用。':`签到可增加 ${Math.round((checkin.rewardSeconds??1800)/60)} 分钟预付时长。每日北京时间 00:00 重置。`}</p><button type="button" class="button ${done?'secondary':'primary'}" data-action="checkin" ${done||!checkin.eligible?'disabled':''}>${done?'已领取 · 明天再来':`每日签到 +${Math.round((checkin.rewardSeconds??1800)/60)} 分钟`}</button><p>下次签到：${date(checkin.nextResetAt)}</p></div>`}
 }
 return header+body+`<div class="account-refresh"><button type="button" data-action="refresh">↻ 刷新权益</button><button type="button" data-action="logout">退出网页登录</button></div><p class="account-privacy">网页账号管理不会自动启用客户端或开始计时。</p>`;
}
function renderAccount(){
 const openPanels=new Map([...content.querySelectorAll('.profile-disclosure')].map(panel=>[panel.id,panel.open]));
 content.innerHTML=session?.authenticated?accountContent():authContent();
 for(const panel of content.querySelectorAll('.profile-disclosure')){
   if(openPanels.has(panel.id))panel.open=openPanels.get(panel.id);
 }
 for(const input of content.querySelectorAll('input'))input.spellcheck=false;
 const avatar=content.querySelector('.account-monogram img');
 if(avatar){
   const showAvatar=()=>avatar.classList.toggle('loaded',avatar.naturalWidth>0);
   avatar.addEventListener('load',showAvatar,{once:true});
   if(avatar.complete)showAvatar();
 }
}
function openDialog(dialog){previousFocus=document.activeElement;dialog.showModal();document.body.classList.add('modal-open')}
// 账号窗口仍在等待云同步选择时，先保存选择再关闭；关闭宣传片时一并停播。
function closeDialog(dialog){if(dialog===accountDialog&&busy)return;if(dialog===accountDialog&&syncConsent){busy=true;void saveSync(false).then(()=>{busy=false;closeDialog(dialog)}).catch(error=>{busy=false;showMessage(error.message,true)});return}dialog.close();document.body.classList.remove('modal-open');previousFocus?.focus();if(dialog.id==='film-dialog')dialog.querySelector('video').pause()}
async function loadArchives() {
  const owner = session?.user?.id;
  if (!owner || !session.sso) return;
  if (archivedOwner !== owner) { selectedArchive = null; archives = []; archivedOwner = owner; }
  try {
    const result = await request('sync/archives');
    if (session?.user?.id === owner) archives = result.archives || [];
  } catch {}
}
function archiveContent() {
  if (archivedOwner !== session?.user?.id || !archives.length) return '';
  return `<details class="profile-card profile-disclosure" id="profile-archives">
    <summary><span>账号合并前的同步归档</span><span class="profile-disclosure-meta">${archives.length} 份</span></summary>
    <div class="profile-disclosure-body profile-archives-list">${archives.map(entry=>{
      const expanded=selectedArchive?.id===entry.id;
      return `<div class="profile-archive-entry">
        <button type="button" data-action="load-archive" data-archive="${esc(entry.id)}" aria-expanded="${expanded}">
          <span>${esc(entry.label)}</span><span>${esc(entry.fileCount)} 个文件</span>
        </button>
        <div data-archive-files>${expanded?archiveFileList(selectedArchive.files):''}</div>
      </div>`;
    }).join('')}</div>
  </details>`;
}
function archiveFileList(files){
 return files.length
   ? `<ul>${files.map(file=>`<li><a href="${esc(file.url)}" rel="noreferrer">${esc(file.path)}</a></li>`).join('')}</ul>`
   : '<p>没有可下载的文件。</p>';
}
// 首次展开时才读取归档清单，重复展开使用已加载的内容。
async function toggleArchive(button){
 const id=button.dataset.archive;
 const panel=button.closest('#profile-archives');
 const output=button.nextElementSibling;
 if(selectedArchive?.id===id){
   selectedArchive=null;
   button.setAttribute('aria-expanded','false');
   output.replaceChildren();
   return;
 }
 const result=await request('sync/archives/'+encodeURIComponent(id));
 if(archivedOwner!==session?.user?.id||!button.isConnected)return;
 for(const expanded of panel.querySelectorAll('button[aria-expanded="true"]')){
   expanded.setAttribute('aria-expanded','false');
   expanded.nextElementSibling.replaceChildren();
 }
 selectedArchive={id,files:result.files||[]};
 output.innerHTML=archiveFileList(selectedArchive.files);
 button.setAttribute('aria-expanded','true');
}
async function openAccount(){if(!accountDialog.open){openDialog(accountDialog);content.innerHTML='<h2 id="account-title">正在读取账号…</h2>';showMessage('')}try{await loadSession();view=session.authenticated?'account':'login';if(session.authenticated){await Promise.all([loadSync(true),loadWorkspace(),loadArchives()]); if (new URLSearchParams(location.search).get('account') === '1') accountTab='profile';if(workspaceCode&&!workspaceState?.workspace)accountTab='profile'}renderAccount()}catch(error){view='login';renderAccount();showMessage(error.message,true)}}
for(const button of $$('[data-account]'))button.addEventListener('click',()=>void openAccount());
if (new URLSearchParams(location.search).get('account') === '1') void openAccount();
for(const button of $$('[data-close]'))button.addEventListener('click',()=>closeDialog(document.getElementById(button.dataset.close)));
for(const dialog of $$('dialog')){dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)closeDialog(dialog)});dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if((event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)&&!busy)closeDialog(dialog)}})}
$('#watch-film').addEventListener('click',()=>{const d=$('#film-dialog');openDialog(d);void d.querySelector('video').play().catch(()=>{})});
accountDialog.addEventListener('click',async event=>{
 const button=event.target.closest('button');if(!button||busy)return;
 if(button.dataset.view){view=button.dataset.view;showMessage();renderAccount();return}
 if(button.dataset.tab){accountTab=button.dataset.tab;showMessage();renderAccount();if(accountTab==='profile')void Promise.all([loadSync(),loadWorkspace()]);return}
 const action=button.dataset.action;if(!action)return;
 busy=true;button.disabled=true;showMessage();
 try{
  if(action==='resend'){const input=content.querySelector('[name=email]');pendingEmail=input.value;await request('auth/resend',{method:'POST',body:{email:pendingEmail}});showMessage('验证码已提交发送，请留意邮箱。')}
  if(action==='load-archive')await toggleArchive(button);
  if(action==='refresh'){await loadSession();renderAccount();showMessage('权益已同步。')}
  if(action==='logout'){session=await request('auth/logout',{method:'POST',body:{}});if(session.logoutUrl){location.assign(session.logoutUrl);return;}syncState=null;syncOwner=null;syncConsent=false;syncFailure='';updateHeader();view='login';renderAccount();showMessage('已退出网页登录。客户端登录不受影响。')}
  if(action==='checkin'){const result=await request('checkin',{method:'POST',body:{}});session={...session,...result,authenticated:true};await loadSession();renderAccount();showMessage(result.credited===false?'今天已经签到，奖励不会重复发放。':'签到成功，预付时长已到账。')}
  if(action==='sync-toggle')await saveSync(!syncState?.enabled);
  if(action==='sync-enable')await saveSync(true);
  if(action==='sync-decline')await saveSync(false);
  if(action==='sync-refresh')await loadSync();
  if(action==='workspace-refresh')await loadWorkspace();
  if(action==='workspace-verify'){await request('workspace/verification-code',{method:'POST',body:{}});workspaceVerificationSent=true;showMessage('创建验证码已发送到注册邮箱。')}
  if(action==='workspace-share'){const result=await request('workspace/share-link',{method:'POST',body:{}});await navigator.clipboard?.writeText(result.url);showMessage('空间分享链接已复制。')}
  if(action==='workspace-leave'){await request('workspace/leave',{method:'POST',body:{}});workspaceState={...workspaceState,workspace:null};await loadWorkspace();showMessage('已退出工作空间；客户端会恢复个人配置。')}
  if(action==='workspace-disband'){if(!confirm('确定解散此工作空间？解散后成员将退出。'))return;await request('workspace',{method:'DELETE',body:{confirm:true}});workspaceState={...workspaceState,workspace:null};await loadWorkspace();showMessage('工作空间已解散。')}
  if(button.dataset.workspaceMember){const userId=button.dataset.workspaceMember,fieldName=button.dataset.memberField,value=fieldName==='syncEnabled'?button.checked:button.value;const patch=await request('workspace/members/'+encodeURIComponent(userId),{method:'PATCH',body:{[fieldName]:value}});workspaceState={...workspaceState,workspace:patch.workspace||patch};renderAccount()}
 }catch(error){showMessage(error.message,true);if(error.status===401){view='login';renderAccount()}}
 finally{busy=false;if(button.isConnected)button.disabled=false;if(action.startsWith('sync-'))paintSync();if(action.startsWith('workspace-'))paintWorkspace()}
});
accountDialog.addEventListener('change',async event=>{
 const input=event.target;if(!input.matches('[data-workspace-avatar]'))return;const file=input.files?.[0];if(!file)return;
 if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>64*1024){showMessage('空间头像仅支持 PNG、JPEG、WebP，且原文件不超过 64 KiB。',true);input.value='';return}
 try{const bitmap=await createImageBitmap(file),size=256,canvas=document.createElement('canvas');canvas.width=size;canvas.height=size;const context=canvas.getContext('2d');if(!context)throw Error('无法处理头像');const scale=Math.max(size/bitmap.width,size/bitmap.height);context.drawImage(bitmap,(size-bitmap.width*scale)/2,(size-bitmap.height*scale)/2,bitmap.width*scale,bitmap.height*scale);bitmap.close();workspaceAvatar=canvas.toDataURL('image/jpeg',.78);if(workspaceAvatar.length>88*1024)throw Error('头像过大，请选择更简单的图片');paintWorkspace()}catch(error){workspaceAvatar='';showMessage(error.message||'无法处理头像',true)}
});
accountDialog.addEventListener('change',async event=>{
 const control=event.target;if(!control.matches('[data-workspace-member]')||busy)return;const userId=control.dataset.workspaceMember,fieldName=control.dataset.memberField;if(!userId||!['role','syncEnabled'].includes(fieldName))return;
 busy=true;showMessage('');try{const value=fieldName==='syncEnabled'?control.checked:control.value;const result=await request('workspace/members/'+encodeURIComponent(userId),{method:'PATCH',body:{[fieldName]:value}});workspaceState={...workspaceState,workspace:result.workspace||result};renderAccount();showMessage('成员权限已更新。');}
 catch(error){showMessage(error.message,true);void loadWorkspace();}finally{busy=false;paintWorkspace()}
});
accountDialog.addEventListener('submit',async event=>{
 const form=event.target,kind=form.dataset.form;if(kind?.startsWith('workspace-'))return;
 event.preventDefault();if(busy)return;if(!kind||!form.reportValidity())return;
 const data=Object.fromEntries(new FormData(form));for(const key of Object.keys(data))if(key!=='password')data[key]=data[key].trim();
 const button=form.querySelector('[type=submit]'),label=button.textContent;busy=true;button.disabled=true;button.textContent='正在处理…';showMessage();
 try{
  if(kind==='profile'){await request('profile',{method:'PATCH',body:data});await loadSession();renderAccount();showMessage('昵称已更新。')}
  else if(kind==='workspace-create'||kind==='workspace-join'){
    workspaceState=await request('workspace/state');workspaceVerificationSent=false;if(kind==='workspace-join'){workspaceCode='';history.replaceState(null,'',location.pathname+location.hash)}renderAccount();showMessage(workspaceState.workspace?.syncReady?'已加入工作空间。':'工作空间已创建，正在初始化共享配置。');
  }
  else if(kind==='workspace-settings'){
    const values={name:data.name,passwordEnabled:form.elements.passwordEnabled.checked,password:data.password||undefined,avatar:workspaceAvatar||undefined};workspaceState=await request('workspace/settings',{method:'PATCH',body:values});workspaceAvatar='';renderAccount();showMessage('空间设置已保存。');
  }
  else if(kind==='redeem'){await request('redeem',{method:'POST',body:data});await loadSession();accountTab='overview';renderAccount();showMessage('兑换成功，权益已更新。请查收邮件通知。')}
  else{const result=await request('auth/'+kind,{method:'POST',body:data});
   if(['login','verify'].includes(kind)){session=result;updateHeader();accountTab='overview';await loadSync(true);renderAccount();showMessage('登录成功，欢迎回来。')}
   else if(kind==='register'){pendingEmail=data.email;view='verify';renderAccount();showMessage('请查收邮箱验证码，完成注册。')}
   else if(kind==='forgot'){pendingEmail=data.email;view='reset';renderAccount();showMessage('如果邮箱已注册，验证码会发送到该邮箱。')}
   else if(kind==='reset'){await loadSession();view='login';renderAccount();showMessage('密码已更新，请重新登录。')}
  }
 }catch(error){showMessage(error.message,true)}finally{busy=false;content.querySelectorAll('[data-tab],[data-view]').forEach(item=>item.disabled=false);if(button.isConnected){button.disabled=false;button.textContent=label}}
});
accountDialog.addEventListener('submit',async event=>{
 const form=event.target;if(!form.dataset.form?.startsWith('workspace-'))return;event.preventDefault();event.stopImmediatePropagation();if(busy||!form.reportValidity())return;
 const kind=form.dataset.form,data=Object.fromEntries(new FormData(form));for(const key of Object.keys(data))if(typeof data[key]==='string')data[key]=data[key].trim();
 const button=form.querySelector('[type=submit]'),label=button.textContent;busy=true;button.disabled=true;showMessage('');
 try{
  if(kind==='workspace-create'){await request('workspace/create',{method:'POST',body:{code:data.code,name:data.name,password:data.password||undefined}});workspaceVerificationSent=false}
  else if(kind==='workspace-join'){workspaceCode=data.code;await request('workspace/join',{method:'POST',body:{code:data.code,password:data.password||undefined}});workspaceCode='';history.replaceState(null,'',location.pathname+location.hash)}
  else if(kind==='workspace-settings'){await request('workspace/settings',{method:'PATCH',body:{name:data.name,passwordEnabled:form.elements.passwordEnabled.checked,password:data.password||undefined,avatar:workspaceAvatar||undefined}});workspaceAvatar=''}
  workspaceState=await request('workspace/state');renderAccount();showMessage(workspaceState.workspace?.syncReady?'工作空间操作已完成。':'工作空间正在初始化共享配置，请稍后刷新。');
 }catch(error){showMessage(error.message,true)}finally{busy=false;if(button.isConnected){button.disabled=false;button.textContent=label}paintWorkspace()}
});
// Account data refresh is read-only and never starts a usage lease.
setInterval(()=>{if(accountDialog.open&&!busy&&session?.authenticated&&accountTab==='overview')void loadSession().then(()=>{if(!busy&&accountDialog.open&&accountTab==='overview')renderAccount()}).catch(()=>{})},30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&accountDialog.open&&!busy)void loadSession().then(()=>{if(!busy)renderAccount()}).catch(()=>{})});
for(const link of $$('.download-link'))link.addEventListener('click',()=>{toast('正在获取最新版安装程序…')});
void request('plans').then(data=>{if(!data)return;const rules=data.policy||{},hours=(rules.developerQuotaSeconds??3600)/3600,period=(rules.developerPeriodSeconds??86400)/3600;$('.developer-quota').innerHTML=`${esc(Number(hours.toFixed(2)))} 小时 <small>/ ${esc(Number(period.toFixed(2)))} 小时</small>`;$('.developer-description').textContent=`每 ${Number(period.toFixed(2))} 小时恢复 ${Number(hours.toFixed(2))} 小时周期额度`;const reward=Math.round((rules.personalCheckinSeconds??1800)/60);$('.plan-checkin').textContent=`每日签到领取 ${reward} 分钟`;$('.checkin-visual>span').textContent=`+${reward}`;$('.checkin-banner>div:nth-child(2)>p:last-child').textContent=`个人版账号每天可领取 ${reward} 分钟预付时长。每日北京时间 00:00 开启新的签到。`}).catch(()=>{});
void request('release').then(data=>{if(data?.version)for(const node of $$('.release-version'))node.textContent=`v${data.version} LTS`}).catch(()=>{});
const replayDownload = $('.replay-download'), replayStatus = $('#replay-download-status');
replayStatus.textContent = '正在检查副机发布状态…';
void request('release?channel=replay').then(data => {
  if (!data) {
    replayStatus.textContent = '副机安装程序暂未发布';
    return;
  }
  if (data.packageFormat !== 'installer' || !/^\d+\.\d+\.\d+$/.test(data.version)) throw new Error('无效的副机发布信息');
  replayDownload.href = '/portal-api/download?channel=replay';
  replayDownload.removeAttribute('aria-disabled');
  replayStatus.textContent = `v${data.version} Replay · Windows x64`;
}).catch(() => {
  replayStatus.textContent = '暂时无法获取副机下载，请稍后再试';
});
$('#year').textContent=new Date().getFullYear();
const menu=$('.menu-toggle');menu.addEventListener('click',()=>{const expanded=menu.getAttribute('aria-expanded')!=='true';menu.setAttribute('aria-expanded',expanded);$('.site-header').classList.toggle('open',expanded)});for(const a of $$('.site-header nav a'))a.addEventListener('click',()=>{menu.setAttribute('aria-expanded','false');$('.site-header').classList.remove('open')});
// One passive scroll listener, one animation frame; the linked scene only paints transforms and opacity.
const reduce=matchMedia('(prefers-reduced-motion: reduce)'), hero=$('.hero'), product=$('.hero-product'), experience=$('.experience'), stage=$('.experience-stage'), glow=$('.experience-bg'), scenes=$$('.demo-scene'), dots=$$('.scene-dots i');
const captions=[['读懂每一秒，呈现每一刻。','比分、弹药、生命值与投掷物状态，随 GSI 数据实时更新。'],['把每一个元素，放在你想要的位置。','拖动缩放、吸附对齐、GSI 字段与 CSS，组合你的专属画面。'],['认准选手，也记住他的风格。','按 SteamID 绑定头像与半身立绘，换人、换边，自动跟随。']];
let ticking=false,lastScene=-1;
function onScroll(){ticking=false;const y=scrollY;$('.site-header').classList.toggle('scrolled',y>20);if(reduce.matches)return;const p=Math.min(1,Math.max(0,y/hero.offsetHeight));const mobile=innerWidth<950;product.style.transform=mobile?`translateY(${-p*45}px)`:`perspective(1500px) rotateY(${-13+12*p}deg) rotateX(${4-3*p}deg) translateY(${-p*75}px)`;$('.ambient-one').style.transform=`translate3d(${-p*90}px,${p*120}px,0)`;
const rect=experience.getBoundingClientRect(),progress=Math.min(1,Math.max(0,-rect.top/Math.max(1,experience.offsetHeight-innerHeight)));const scene=Math.min(2,Math.floor(progress*3));if(scene!==lastScene){scenes.forEach((node,i)=>{node.classList.toggle('active',i===scene);node.setAttribute('aria-hidden',i===scene?'false':'true')});dots.forEach((n,i)=>n.classList.toggle('active',i===scene));$('#scene-title').textContent=captions[scene][0];$('#scene-description').textContent=captions[scene][1];$('.scene-number').textContent=`0${scene+1} / 03`;lastScene=scene}stage.style.transform=`translate3d(0,${Math.sin(progress*Math.PI)*-10}px,0) scale(${1+Math.sin(progress*Math.PI)*.025})`;glow.style.transform=`translate3d(${(progress-.5)*150}px,${progress*50}px,0)`;$('.scroll-progress i').style.transform=`scaleX(${progress})`}
// 将滚动和窗口缩放合到下一帧，避免一帧内重复更新宣传页动画。
function queueScroll(){if(!ticking){ticking=true;requestAnimationFrame(onScroll)}}window.addEventListener('scroll',queueScroll,{passive:true});window.addEventListener('resize',queueScroll);reduce.addEventListener('change',()=>{product.removeAttribute('style');stage.removeAttribute('style');glow.removeAttribute('style');queueScroll()});queueScroll();
const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){entry.target.classList.add('visible');observer.unobserve(entry.target)}},{threshold:.1});for(const node of $$('.reveal'))observer.observe(node);
