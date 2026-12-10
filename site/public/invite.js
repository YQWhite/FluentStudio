const content = document.querySelector('#invite-content');
const message = document.querySelector('#invite-message');
const dialog = document.querySelector('#invite-auth');
const authContent = document.querySelector('#auth-content');
const authMessage = document.querySelector('#auth-message');
const params = new URLSearchParams(location.search);
const code = (params.get('code') || params.get('workspace') || '').trim().toUpperCase();
const tiers = { personal:'个人版', professional:'专业版', developer:'开发者版', flagship:'旗舰版' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let session, invitation, workspaceState, invitationError = '', stateError = '', busy = false, authView = 'login', pendingEmail = '', previousFocus;

function showMessage(text = '', error = false, target = message) {
  target.textContent = text;
  target.classList.toggle('error', error);
}
async function request(route, { method = 'GET', body } = {}) {
  if (method !== 'GET' && !session?.csrf) session = await request('session');
  const response = await fetch('/portal-api/' + route, {
    method, credentials:'same-origin', headers:{ Accept:'application/json', ...(body ? {'Content-Type':'application/json'} : {}), ...(method !== 'GET' ? {'X-CSRF-Token':session.csrf} : {}) },
    ...(body ? { body:JSON.stringify(body) } : {}),
  });
  let data;
  try { data = await response.json(); } catch { throw Error('连接暂时不可用，请稍后重试。'); }
  if (!response.ok) {
    if (response.status === 401) session = null;
    throw Object.assign(Error(data.error || '操作未完成，请重试。'), { status:response.status, code:data.code });
  }
  return data;
}
// 同时刷新邀请信息和登录状态，按当前账号决定显示哪一步。
async function refresh() {
  const [account, preview] = await Promise.allSettled([request('session'), request('workspace/invitations/' + encodeURIComponent(code || 'invalid'))]);
  session = account.status === 'fulfilled' ? account.value : null;
  invitation = preview.status === 'fulfilled' ? preview.value.workspace : null;
  invitationError = preview.status === 'rejected' ? preview.reason.message : '';
  stateError = account.status === 'rejected' ? account.reason.message : '';
  workspaceState = null;
  if (session?.authenticated) {
    try { workspaceState = await request('workspace/state'); }
    catch (error) { stateError = error.message; }
  }
  render();
}
function render() {
  const w = invitation;
  if (!w) {
    content.innerHTML = `<div class="invite-state error">${esc(invitationError || '邀请暂时无法读取，请稍后重试。')}</div><button class="button secondary invite-primary" data-action="refresh">重新读取邀请</button>`;
    return;
  }
  document.title = `${w.name} · 团队空间邀请 · FluentStudio`;
  const account = session?.authenticated ? `<div class="invite-account"><div><small>当前官网登录账号 · ${esc(tiers[session.user.tier] || session.user.tier)}</small><strong>${esc(session.user.nickname)} <small>（${esc(session.user.loginId)}）</small></strong></div><button class="text-button" data-action="switch-account" ${busy?'disabled':''}>换个账号</button></div>` : '';
  const current = workspaceState?.workspace;
  let action;
  if (current?.id === w.id) action = '<div class="invite-state success">你已加入这个工作空间。下次打开客户端时，会自动载入空间配置。</div><a class="button secondary invite-primary" href="/portal-api/download">下载 / 安装客户端</a>';
  else if (!w.syncReady) action = '<div class="invite-state">管理员正在准备空间初始配置，暂时还不能加入。请稍后重新读取邀请。</div><button class="button secondary invite-primary" data-action="refresh">重新读取邀请</button>';
  else if (w.full) action = '<div class="invite-state">这个空间的成员名额已满，请联系管理员处理。</div><button class="button secondary invite-primary" data-action="refresh">重新读取邀请</button>';
  else if (!session?.authenticated && session?.sso) action = '<p class="invite-note">登录后确认是否接受这份邀请。</p><a class="button primary" href="/api/auth/sso/start?return=' + encodeURIComponent('/invite?code=' + code) + '">使用 ShamiroCloud 登录</a>';
  else if (!session?.authenticated) action = '<p class="invite-note">使用你的 FluentStudio 官网账号继续。登录或注册后，仍需要你确认是否接受这份邀请。</p><div class="invite-actions"><button class="button primary" data-action="login">登录账号</button><button class="button secondary" data-action="register">注册新账号</button></div>';
  else if (stateError || !workspaceState) action = `<div class="invite-state error">${esc(stateError || '无法确认当前空间状态。')}</div><button class="button secondary invite-primary" data-action="refresh">重新读取账号状态</button>`;
  else if (current) action = `<div class="invite-state">你当前在「${esc(current.name)}」中。请先在客户端退出当前空间，再回来接受这份邀请；个人配置会保留。</div><button class="button secondary invite-primary" data-action="refresh">我已退出，重新读取</button>`;
  else if (!workspaceState.eligible) action = '<div class="invite-state">当前账号为个人版。专业版、开发者版和旗舰版账号可加入团队空间。</div><a class="button secondary invite-primary" href="/#plans" target="_blank" rel="noopener noreferrer">查看版本与权益 ↗</a>';
  else action = `<form class="invite-form" data-form="join">${w.passwordEnabled ? field('空间密码','password',{type:'password',auto:'current-password',max:128}) : ''}<button type="submit" class="button primary invite-primary" ${busy?'disabled':''}>${busy?'正在加入…':'同意并加入'}</button></form><p class="invite-note">点击即同意使用空间的共享配置。离开空间后，你的个人配置将恢复。个人版本与时长保持独立。</p>`;
  content.innerHTML = `<div class="invite-space"><div class="invite-avatar">${w.avatar ? `<img src="${esc(w.avatar)}" alt="空间头像">` : esc(w.name.slice(0,1))}</div><div><h2>${esc(w.name)}</h2><p>${w.memberCount} / ${w.memberLimit} 位成员 · ${w.passwordEnabled?'加入需要密码':'无需空间密码'}</p></div></div><ul class="invite-details"><li>共享完整比赛配置、画布布局与上传素材。</li><li>你的个人配置单独保留，离开后恢复。</li></ul>${account}${action}`;
}
function field(label, name, {type='text',auto='off',value='',max=254,min,pattern}={}) {
  return `<label class="form-field">${label}<input required name="${name}" type="${type}" autocomplete="${auto}" maxlength="${max}" ${min?`minlength="${min}"`:''} ${pattern?`pattern="${pattern}"`:''} value="${esc(value)}" spellcheck="false"></label>`;
}
function viewButton(view, label) { return `<button type="button" data-view="${view}">${label}</button>`; }
// 根据当前账号操作切换弹窗内容，提交结果仍由同一个消息区显示。
function renderAuth() {
  const email = () => field('注册邮箱','email',{type:'email',auto:'email',value:pendingEmail});
  const otp = () => field('6 位邮箱验证码','code',{auto:'one-time-code',max:6,min:6,pattern:'[0-9]{6}'});
  let title, lead, fields, submit, links;
  if (authView === 'login') {
    title='登录后，确认这份邀请。'; lead='使用与官网、客户端相同的账号。登录完成后不会自动加入空间。';
    fields=field('登录 ID / 邮箱','loginId',{auto:'username'})+field('密码','password',{type:'password',auto:'current-password',max:128}); submit='登录账号';
    links=viewButton('register','创建账号')+viewButton('forgot','忘记密码？');
  } else if (authView === 'register') {
    title='创建你的 FluentStudio 账号。'; lead='完成邮箱验证后回到邀请页，再决定是否加入。';
    fields=field('登录 ID','loginId',{auto:'username',max:32,min:3,pattern:'[a-zA-Z][a-zA-Z0-9_.\\-]{2,31}'})+field('展示昵称','nickname',{auto:'nickname',max:40})+email()+field('密码（至少 12 位）','password',{type:'password',auto:'new-password',min:12,max:128}); submit='注册并发送验证码'; links=viewButton('login','已有账号，返回登录');
  } else if (authView === 'verify') {
    title='验证你的邮箱。'; lead='输入邮箱收到的 6 位验证码，10 分钟内有效。'; fields=email()+otp(); submit='验证并登录';
    links='<button type="button" data-action="resend">重新发送验证码</button>'+viewButton('login','返回登录');
  } else if (authView === 'forgot') {
    title='找回你的账号。'; lead='我们会向注册邮箱发送密码重置验证码。'; fields=email(); submit='发送重置验证码';
    links=viewButton('reset','已有验证码')+viewButton('login','返回登录');
  } else {
    title='设置新密码。'; lead='重置后，已有设备需要重新登录。邀请会保留在当前页面。'; fields=email()+otp()+field('新密码（至少 12 位）','password',{type:'password',auto:'new-password',min:12,max:128}); submit='重置密码';
    links=viewButton('forgot','重新获取验证码')+viewButton('login','返回登录');
  }
  authContent.innerHTML = `<h2 id="auth-title">${title}</h2><p class="account-lead">${lead}</p><form class="account-form" data-form="${authView}">${fields}<button type="submit" class="button primary">${submit}</button></form><div class="form-links">${links}</div>`;
}
function openAuth(view) { authView=view; renderAuth(); showMessage('',false,authMessage); previousFocus=document.activeElement; dialog.showModal(); document.body.classList.add('modal-open'); }
function closeAuth() { if(busy)return; dialog.close(); document.body.classList.remove('modal-open'); if(previousFocus?.isConnected)previousFocus.focus(); }
content.addEventListener('click', async event => {
  const action=event.target.closest('button')?.dataset.action;
  if (!action || busy) return;
  if (action==='login'||action==='register') { openAuth(action); return; }
  busy=true;showMessage();
  try { if(action==='switch-account'){session=await request('auth/logout',{method:'POST',body:{}});if(session.sso){location.assign('/api/auth/sso/start?switch=1&return='+encodeURIComponent('/invite?code='+code));return;}}await refresh(); }
  catch(error){showMessage(error.message,true);}
  finally{busy=false;render();}
});
content.addEventListener('submit', async event => {
  const form=event.target;if(form.dataset.form!=='join')return;event.preventDefault();
  if(busy||!form.reportValidity())return;
  const userId=session?.user?.id, password=new FormData(form).get('password');busy=true;showMessage();
  const button=form.querySelector('button');button.disabled=true;button.textContent='正在加入…';
  try {
    // Another tab may have changed accounts. A new identity must consent again.
    session=await request('session');
    if(!session.authenticated||session.user.id!==userId){await refresh();throw Error('当前登录账号已改变，请确认账号后重新点击同意。');}
    await request('workspace/join',{method:'POST',body:{code,...(password?{password}:{})}});
    await refresh();showMessage('已接受邀请，客户端会自动载入这个工作空间。');
  } catch(error) { await refresh();showMessage(error.message,true); }
  finally{busy=false;render();}
});
dialog.addEventListener('cancel',event=>{event.preventDefault();closeAuth();});
dialog.addEventListener('click',async event=>{
  const button=event.target.closest('button');if(!button||busy)return;
  if(button.dataset.action==='close-auth'){closeAuth();return;}
  if(button.dataset.view){authView=button.dataset.view;renderAuth();showMessage('',false,authMessage);return;}
  if(button.dataset.action==='resend'){
    busy=true;button.disabled=true;
    try{pendingEmail=authContent.querySelector('[name=email]').value.trim();await request('auth/resend',{method:'POST',body:{email:pendingEmail}});showMessage('验证码已发送，请留意邮箱。',false,authMessage);}
    catch(error){showMessage(error.message,true,authMessage);}finally{busy=false;button.disabled=false;}
  }
});
dialog.addEventListener('submit',async event=>{
  event.preventDefault();const form=event.target;if(busy||!form.reportValidity())return;
  const kind=form.dataset.form,data=Object.fromEntries(new FormData(form));for(const key of Object.keys(data))if(key!=='password')data[key]=data[key].trim();
  const button=form.querySelector('[type=submit]'),label=button.textContent;busy=true;button.disabled=true;button.textContent='正在处理…';showMessage('',false,authMessage);
  try{
    const result=await request('auth/'+kind,{method:'POST',body:data});
    if(['login','verify'].includes(kind)){
      session=result;await refresh();busy=false;closeAuth();showMessage('已登录。请确认空间信息，再点击「同意并加入」。');
    } else if(kind==='register'){pendingEmail=data.email;authView='verify';renderAuth();showMessage('请查收邮箱验证码，完成注册。',false,authMessage);}
    else if(kind==='forgot'){pendingEmail=data.email;authView='reset';renderAuth();showMessage('如果邮箱已注册，验证码会发送到该邮箱。',false,authMessage);}
    else if(kind==='reset'){session=await request('session');authView='login';renderAuth();showMessage('密码已更新，请重新登录。',false,authMessage);}
  }catch(error){showMessage(error.message,true,authMessage);}
  finally{busy=false;if(button.isConnected){button.disabled=false;button.textContent=label;}render();}
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy&&!dialog.open)void refresh().catch(error=>showMessage(error.message,true));});
void refresh().catch(error=>showMessage(error.message,true));
