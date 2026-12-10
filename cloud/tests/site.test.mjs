import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.mjs';
import { openDb } from '../db.mjs';
import { createApi } from '../api.mjs';
import { createSite } from '../site.mjs';
import { createSession } from '../auth.mjs';
import { decrypt, hashPassword, keyedHash, sha256 } from '../crypto.mjs';
import { generateCdks } from '../entitlements.mjs';

async function setup(t, secure = false, storage = {configured:false}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-site-test-')), cfg = config({dataDir:dir,cookieSecure:secure,siteOrigin:'https://fluent.example.test'}), db = openDb(dir);
  const inbox = [], api = createApi({db,config:cfg,releaseStorage:storage,mail:{transport:{sendMail:async value=>inbox.push(value),verify:async()=>true}}});
  const apiServer = await new Promise(resolve=>{const s=api.app.listen(0,'127.0.0.1',()=>resolve(s));});
  const siteDir=path.join(dir,'public'); fs.mkdirSync(siteDir); fs.writeFileSync(path.join(siteDir,'index.html'),'<h1>Fluent website</h1>');
  fs.writeFileSync(path.join(siteDir,'invite.html'),'<h1>Fluent workspace invitation</h1>');
  fs.writeFileSync(path.join(siteDir,'.secret'),'hidden');
  const site = createSite({db,config:cfg,siteDir,apiBase:`http://127.0.0.1:${apiServer.address().port}`});
  const siteServer=await new Promise(resolve=>{const s=site.app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{await Promise.all([apiServer,siteServer].map(s=>new Promise(resolve=>s.close(resolve)))); site.close();api.close();db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const apiBase=`http://127.0.0.1:${apiServer.address().port}`, base=`http://127.0.0.1:${siteServer.address().port}`;
  let cookie='', csrf='';
  async function request(route, body, overrides={}, method=body===undefined?'GET':'POST') {
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{Origin:cfg.siteOrigin,'X-CSRF-Token':csrf}),...overrides},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual'});
    if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];
    const text=await response.text(); const data=response.headers.get('Content-Type')?.includes('application/json')&&text?JSON.parse(text):text;
    if(data?.csrf)csrf=data.csrf;
    return{response,data};
  }
  async function addUser() {
    const now=Date.now(), password='web-and-desktop-password', id='fixture-user';
    db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,credit_ms,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,'playerone','player@example.test','网站用户',await hashPassword(password),120000,now,now,now);
    return{id,password};
  }
  return {cfg,db,inbox,request,apiBase,base,addUser,getCookie:()=>cookie,getCsrf:()=>csrf};
}
test('website establishes signed host-only secure HttpOnly CSRF sessions; origin, token, cookie and allowlist are enforced',async t=>{
  const h=await setup(t,true);
  const session=await h.request('/portal-api/session'); assert.equal(session.response.status,200);assert.equal(session.data.authenticated,false);assert.ok(session.data.csrf);
  const setCookie=session.response.headers.get('Set-Cookie');
  assert.match(setCookie,/^__Host-fluent_portal=/);assert.match(setCookie,/HttpOnly/);assert.match(setCookie,/Secure/);assert.match(setCookie,/SameSite=Lax/);assert.doesNotMatch(setCookie,/Domain=/i);
  assert.equal((await h.request('/portal-api/auth/forgot',{email:'a@example.test'},{Origin:'https://evil.test'})).response.status,403);
  assert.equal((await h.request('/portal-api/auth/forgot',{email:'a@example.test'},{'X-CSRF-Token':'wrong'})).response.status,403);
  assert.equal((await h.request('/portal-api/auth/forgot',{email:'a@example.test'},{Cookie:h.getCookie().slice(0,-1)+'z'})).response.status,403);
  assert.equal((await h.request('/portal-api/usage/start',{deviceId:'hacker'})).response.status,404);
  assert.equal((await h.request('/portal-api/v1/usage/start',{deviceId:'hacker'})).response.status,404);
  assert.equal((await h.request('/portal-api/auth/forgot',{email:'a@example.test'})).response.status,200);
  assert.equal((await h.request('/portal-api/checkin')).response.status,401);
  const html=await h.request('/');assert.match(html.data,/Fluent website/);assert.match(html.response.headers.get('Content-Security-Policy'),/https:\/\/shamirocloud\.cn/);assert.match(html.response.headers.get('Content-Security-Policy'),/script-src 'self'/);
  assert.equal((await h.request('/.secret')).response.status,404);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,0);
});
test('website tokens remain encrypted server-side; login, polling, profile, CDK, checkin and logout preserve desktop session/lease',async t=>{
  const h=await setup(t), {id,password}=await h.addUser();
  const desktopToken=createSession(h.db,id), desktopHash=sha256(desktopToken);
  await h.request('/portal-api/session'); const oldCsrf=h.getCsrf();
  const login=await h.request('/portal-api/auth/login',{loginId:'playerone',password});
  assert.equal(login.response.status,200); assert.equal(login.data.authenticated,true);assert.notEqual(login.data.csrf,oldCsrf);
  assert.equal(login.data.usage.leaseId,null);assert.doesNotMatch(JSON.stringify(login.data),/"token"|token_cipher|api_session_hash/);
  const row=h.db.prepare('SELECT * FROM site_sessions WHERE user_id=?').get(id), token=decrypt(h.cfg.key,row.token_cipher);
  assert.notEqual(row.token_cipher,token);assert.equal(sha256(token),row.api_session_hash);assert.doesNotMatch(h.getCookie(),new RegExp(token));
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,0);
  for(let i=0;i<3;i++){const state=await h.request('/portal-api/session');assert.equal(state.data.usage.remainingSeconds,120);assert.equal(state.data.usage.leaseId,null);}
  const started=await fetch(h.apiBase+'/v1/usage/start',{method:'POST',headers:{Authorization:'Bearer '+desktopToken,'Content-Type':'application/json'},body:JSON.stringify({deviceId:'desktop-device-one'})}).then(r=>r.json());
  const leaseId=started.usage.leaseId;assert.ok(leaseId);
  const profile=await h.request('/portal-api/profile',{nickname:'独立显示名'}, {}, 'PATCH');assert.equal(profile.data.user.nickname,'独立显示名');
  const code=generateCdks(h.db,h.cfg.key,{kind:'time',seconds:60},'test').codes[0];
  assert.equal((await h.request('/portal-api/redeem',{code})).response.status,200);
  const checkin=await h.request('/portal-api/checkin',{});assert.equal(checkin.data.credited,true);assert.equal(checkin.data.checkin.checkedIn,true);
  assert.equal((await h.request('/portal-api/checkin',{})).data.credited,false);
  const leaseBefore=h.db.prepare('SELECT * FROM leases WHERE id=?').get(leaseId);
  const creditBefore=h.db.prepare('SELECT credit_ms FROM users WHERE id=?').get(id).credit_ms;
  const logout=await h.request('/portal-api/auth/logout',{});assert.equal(logout.data.authenticated,false);
  const leaseAfter=h.db.prepare('SELECT * FROM leases WHERE id=?').get(leaseId);
  assert.deepEqual(leaseAfter,leaseBefore,'Web logout does not settle, stop or change desktop lease');
  assert.equal(h.db.prepare('SELECT credit_ms FROM users WHERE id=?').get(id).credit_ms,creditBefore);
  assert.ok(h.db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(desktopHash));
  assert.equal(h.db.prepare('SELECT 1 FROM sessions WHERE token_hash=?').get(row.api_session_hash),undefined);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,1);
});
test('website redeems both benefits of a new code and still accepts an existing long code', async t=>{
  const h=await setup(t), {password}=await h.addUser();
  await h.request('/portal-api/session');
  await h.request('/portal-api/auth/login',{loginId:'playerone',password});
  const combo=generateCdks(h.db,h.cfg.key,{kind:'combo',tier:'professional',roleDays:3,seconds:1800},'test').codes[0];
  const comboRedeemed=await h.request('/portal-api/redeem',{code:combo});
  assert.equal(comboRedeemed.response.status,200);
  assert.equal(comboRedeemed.data.user.tier,'professional');
  assert.equal(comboRedeemed.data.usage.prepaidSeconds,1920);
  const legacyCode='FS-01234-56789-ABCDE-F0123-45678-9ABCD-EF012-34567';
  h.db.prepare(`INSERT INTO cdk(id,code_hash,preview,kind,seconds,created_at,batch_id)
    VALUES (?,?,?,'time',60,?,?)`).run('legacy-cdk', keyedHash(h.cfg.key,legacyCode),'FS-01234…34567',Date.now(),'legacy-batch');
  const legacyRedeemed=await h.request('/portal-api/redeem',{code:legacyCode});
  assert.equal(legacyRedeemed.response.status,200);
  assert.equal(legacyRedeemed.data.usage.prepaidSeconds,1980);
});
test('website uses real registration/reset mail flows and password reset invalidates web and desktop tokens',async t=>{
  const h=await setup(t);await h.request('/portal-api/session');
  const registration={loginId:'newplayer',nickname:'独立昵称',email:'newplayer@example.test',password:'initial-password-long-enough'};
  assert.equal((await h.request('/portal-api/auth/register',registration)).response.status,200);
  const code=/验证码是：(\d{6})/.exec(h.inbox.find(m=>m.subject.includes('注册验证')).text)[1];
  const verified=await h.request('/portal-api/auth/verify',{email:registration.email,code});
  assert.equal(verified.data.authenticated,true);assert.equal(verified.data.user.nickname,registration.nickname);
  assert.doesNotMatch(JSON.stringify(verified.data),/"token"/);
  const desktop=createSession(h.db,verified.data.user.id);
  const anonymous=await h.request('/portal-api/auth/forgot',{email:registration.email});assert.equal(anonymous.response.status,200);
  const resetCode=/验证码是：(\d{6})/.exec(h.inbox.find(m=>m.subject.includes('密码重置验证')).text)[1];
  const reset=await h.request('/portal-api/auth/reset',{email:registration.email,code:resetCode,password:'replacement-password-long-enough'});assert.equal(reset.response.status,200);
  assert.equal((await h.request('/portal-api/session')).data.authenticated,false);
  assert.equal((await fetch(h.apiBase+'/v1/me',{headers:{Authorization:'Bearer '+desktop}})).status,401);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM site_sessions WHERE user_id IS NOT NULL').get().n,0);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,0);
});
test('website plans use server policy; absent release has no download and public link redirects to server-generated S3 only',async t=>{
  let presignRequest;
  const storage={configured:true,presignedGet:async(key,options)=>{presignRequest={key,options};return 'https://fluentstudio.cn-nb2.rains3.com/private-setup.exe?X-Amz-Signature=fixture';}};
  const h=await setup(t,false,storage);
  const plans=await h.request('/portal-api/plans');assert.equal(plans.data.policy.developerQuotaSeconds,3600);
  assert.equal(plans.data.plans.find(p=>p.tier==='personal').canvas,false);
  assert.equal(plans.data.plans.find(p=>p.tier==='personal').checkinRewardSeconds,1800);
  for(const tier of ['professional','developer','flagship'])assert.equal(plans.data.plans.find(p=>p.tier===tier).canvas,true);
  assert.equal((await h.request('/portal-api/release')).response.status,204);
  assert.equal((await h.request('/portal-api/download')).response.status,404);
  const now=Date.now(), payload={version:'2.5.2',channel:'lts',platform:'win32',arch:'x64',packageFormat:'installer',sha256:'a'.repeat(64),size:500,publishedAt:now,notes:'官网安装程序',url:h.cfg.apiOrigin+'/v1/client/releases/download?version=2.5.2'};
  h.db.prepare('INSERT INTO app_releases(id,version,channel,platform,arch,sha256,size,object_key,payload,signature,published_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run('release','2.5.2','lts','win32','x64',payload.sha256,500,'private-key',JSON.stringify(payload),'fixture',now);
  h.db.prepare('INSERT INTO release_channels(channel,platform,arch,release_id,updated_at) VALUES(?,?,?,?,?)').run('lts','win32','x64','release',now);
  const summary=await h.request('/portal-api/release');assert.deepEqual(summary.data,{version:'2.5.2',size:500,packageFormat:'installer',notes:'官网安装程序',publishedAt:now});
  const download=await h.request('/portal-api/download?url=https://evil.test');assert.equal(download.response.status,302);
  assert.equal(download.response.headers.get('Location'),'https://fluentstudio.cn-nb2.rains3.com/private-setup.exe?X-Amz-Signature=fixture');
  assert.equal(presignRequest.key,'private-key');assert.equal(presignRequest.options.expiresIn,300);
});

test('Replay download only redirects to the active Replay installer even when Main has the same version', async (t) => {
  const signedKeys = [];
  const storage = { configured: true, presignedGet: async (key) => {
    signedKeys.push(key);
    return `https://fluentstudio.cn-nb2.rains3.com/${key}?X-Amz-Signature=fixture`;
  } };
  const h = await setup(t, false, storage);
  const now = Date.now(), version = '2.9.0';
  function addRelease(channel, { packageFormat = 'installer', active = true } = {}) {
    const id = `release-${channel}`;
    const payload = { version, channel, platform: 'win32', arch: 'x64', packageFormat, sha256: 'b'.repeat(64), size: 500, publishedAt: now, notes: channel };
    h.db.prepare('INSERT INTO app_releases(id,version,channel,platform,arch,sha256,size,object_key,payload,signature,published_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, version, channel, 'win32', 'x64', payload.sha256, payload.size, `${channel}-private-key`, JSON.stringify(payload), 'fixture', now);
    if (active) h.db.prepare('INSERT INTO release_channels(channel,platform,arch,release_id,updated_at) VALUES(?,?,?,?,?)').run(channel, 'win32', 'x64', id, now);
  }
  const summaryPath = '/portal-api/release?channel=replay', downloadPath = '/portal-api/download/replay';
  async function assertReplayUnavailable() {
    assert.equal((await h.request(summaryPath)).response.status, 204);
    const download = await h.request(downloadPath);
    assert.equal(download.response.status, 404);
    assert.equal(download.response.headers.get('Location'), null);
    assert.match(download.data.error, /副机 Replay 安装程序暂未发布/);
  }
  addRelease('lts');
  addRelease('replay', { packageFormat: 'zip', active: false });
  await assertReplayUnavailable();
  h.db.prepare('INSERT INTO release_channels(channel,platform,arch,release_id,updated_at) VALUES(?,?,?,?,?)').run('replay', 'win32', 'x64', 'release-replay', now);
  await assertReplayUnavailable();
  assert.deepEqual(signedKeys, []);
  h.db.prepare("UPDATE app_releases SET payload=json_set(payload,'$.packageFormat','installer') WHERE id='release-replay'").run();
  const summary = await h.request(summaryPath);
  assert.equal(summary.response.status, 200);
  assert.equal(summary.data.notes, 'replay');
  assert.equal((await h.request('/portal-api/release')).data.notes, 'lts');
  const replay = await h.request(downloadPath + '?version=1.0.0&url=https://evil.test');
  assert.equal(replay.response.status, 302);
  assert.equal(replay.response.headers.get('Location'), 'https://fluentstudio.cn-nb2.rains3.com/replay-private-key?X-Amz-Signature=fixture');
  assert.equal((await h.request('/portal-api/download')).response.headers.get('Location'), 'https://fluentstudio.cn-nb2.rains3.com/lts-private-key?X-Amz-Signature=fixture');
  assert.equal((await h.request('/portal-api/download?channel=replay&channel=lts')).response.status, 400);
  assert.equal((await h.request('/portal-api/download?channel=other')).response.status, 400);
  h.db.prepare("UPDATE app_releases SET enabled=0 WHERE id='release-replay'").run();
  await assertReplayUnavailable();
  assert.deepEqual(signedKeys, ['replay-private-key', 'lts-private-key']);
});

test('website cloud-sync preference is authenticated, CSRF protected, shared across account sessions and leaves desktop usage untouched',async t=>{
  const h=await setup(t),{id,password}=await h.addUser();
  assert.equal((await h.request('/portal-api/sync/state')).response.status,401);
  await h.request('/portal-api/session');await h.request('/portal-api/auth/login',{loginId:'playerone',password});
  const initial=await h.request('/portal-api/sync/state');assert.equal(initial.data.enabled,false);assert.equal(initial.data.decidedAt,null);
  assert.equal((await h.request('/portal-api/sync/state',{enabled:true},{'X-CSRF-Token':'bad'},'PATCH')).response.status,403);
  const desktop=createSession(h.db,id);
  const lease=await fetch(h.apiBase+'/v1/usage/start',{method:'POST',headers:{Authorization:'Bearer '+desktop,'Content-Type':'application/json'},body:JSON.stringify({deviceId:'desktop-sync-guard'})}).then(r=>r.json());
  const before=h.db.prepare('SELECT * FROM leases WHERE id=?').get(lease.usage.leaseId),credit=h.db.prepare('SELECT credit_ms FROM users WHERE id=?').get(id).credit_ms;
  const enabled=await h.request('/portal-api/sync/state',{enabled:true},{},'PATCH');assert.equal(enabled.data.enabled,true);assert.ok(enabled.data.decidedAt);
  const desktopState=await fetch(h.apiBase+'/v1/sync/state',{headers:{Authorization:'Bearer '+desktop}}).then(r=>r.json());assert.equal(desktopState.enabled,true);
  const disabled=await h.request('/portal-api/sync/state',{enabled:false},{},'PATCH');assert.equal(disabled.data.enabled,false);
  assert.deepEqual(h.db.prepare('SELECT * FROM leases WHERE id=?').get(lease.usage.leaseId),before);
  assert.equal(h.db.prepare('SELECT credit_ms FROM users WHERE id=?').get(id).credit_ms,credit);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,1);
  assert.equal((await h.request('/portal-api/sync/prepare',{files:[]})).response.status,404,'Website never proxies binary synchronization or upload preparation');
});

test('website workspace BFF authenticates, preserves CSRF, forwards verification/avatar/member settings and confirmed disband',async t=>{
  const h=await setup(t),{id,password}=await h.addUser();h.db.prepare("UPDATE users SET tier='flagship' WHERE id=?").run(id);
  assert.equal((await h.request('/portal-api/workspace/state')).response.status,401);
  await h.request('/portal-api/session');await h.request('/portal-api/auth/login',{loginId:'playerone',password});
  assert.equal((await h.request('/portal-api/workspace/state')).data.workspace,null);
  assert.equal((await h.request('/portal-api/workspace/verification-code',{}, {'X-CSRF-Token':'bad'})).response.status,403);
  const otp=await h.request('/portal-api/workspace/verification-code',{});assert.equal(otp.response.status,200);
  const match=/工作空间创建验证码是：([0-9]{6})/.exec(h.inbox.at(-1).text);assert.ok(match,'workspace OTP is delivered in the themed account email');
  const png=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(60*1024)]),avatar='data:image/png;base64,'+png.toString('base64');
  const created=await h.request('/portal-api/workspace/create',{code:match[1],name:'Web Shared Space',avatar});assert.equal(created.response.status,200);assert.equal(created.data.workspace.role,'admin');assert.equal(created.data.workspace.owner,true);assert.equal(created.data.workspace.avatar,avatar);
  const changed=await h.request(`/portal-api/workspace/members/${id}`,{syncEnabled:false}, {}, 'PATCH');assert.equal(changed.response.status,200);assert.equal(changed.data.workspace.members[0].syncEnabled,false);
  const settings=await h.request('/portal-api/workspace/settings',{name:'Avatar Updated',avatar}, {}, 'PATCH');assert.equal(settings.response.status,200);assert.equal(settings.data.workspace.name,'Avatar Updated');
  const disband=await h.request('/portal-api/workspace',{confirm:true},{},'DELETE');assert.equal(disband.response.status,200);assert.equal((await h.request('/portal-api/workspace/state')).data.workspace,null);
});

test('website invitation has its own route, preserves legacy links, and does not join until authenticated explicit POST',async t=>{
  const h=await setup(t), {id,password}=await h.addUser(), now=Date.now(), code='ABCDEFGH2345', owner='invite-owner';
  h.db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,tier,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?,?)').run(owner,'inviteowner','owner@example.test','Owner','unused','flagship',now,now,now);
  h.db.prepare('INSERT INTO workspaces(id,code,owner_id,name,sync_revision,created_at) VALUES(?,?,?,?,1,?)').run('invite-space',code,owner,'Shared Invite',now);
  h.db.prepare("INSERT INTO workspace_members(workspace_id,user_id,role,joined_at) VALUES(?,?,'admin',?)").run('invite-space',owner,now);
  const legacy=await h.request('/?workspace='+code);
  assert.equal(legacy.response.status,302);assert.equal(legacy.response.headers.get('Location'),'/workspace/invite?code='+code);
  const page=await h.request('/workspace/invite?code='+code);assert.equal(page.response.status,200);assert.match(page.data,/workspace invitation/);assert.doesNotMatch(page.data,/<h1>Fluent website/);
  const preview=await h.request('/portal-api/workspace/invitations/'+code);assert.equal(preview.response.status,200);assert.equal(preview.data.workspace.name,'Shared Invite');
  assert.equal(h.db.prepare('SELECT 1 FROM workspace_members WHERE user_id=?').get(id),undefined);
  await h.request('/portal-api/session');
  assert.equal((await h.request('/portal-api/workspace/join',{code})).response.status,401);
  h.db.prepare("UPDATE users SET tier='professional' WHERE id=?").run(id);
  assert.equal((await h.request('/portal-api/auth/login',{loginId:'playerone',password})).data.authenticated,true);
  assert.equal((await h.request('/portal-api/workspace/state')).data.workspace,null);
  await h.request('/workspace/invite?code='+code);await h.request('/portal-api/workspace/invitations/'+code);
  assert.equal(h.db.prepare('SELECT 1 FROM workspace_members WHERE user_id=?').get(id),undefined,'page load and login never imply acceptance');
  assert.equal((await h.request('/portal-api/workspace/join',{code},{'X-CSRF-Token':'bad'})).response.status,403);
  const joined=await h.request('/portal-api/workspace/join',{code});assert.equal(joined.response.status,200);assert.equal(joined.data.workspace.id,'invite-space');
  assert.equal((await h.request('/portal-api/session')).data.authenticated,true,'the same website session remains active');
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM leases').get().n,0);
});
