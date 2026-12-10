import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createSite } from '../site.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-invite-ui-'));
const output=path.join(root,'site','test-results');fs.mkdirSync(output,{recursive:true});
const errors=[];let service,server,browser;
try {
  service=createSite({config:{dataDir:temp,cookieSecure:false,siteOrigin:'http://127.0.0.1'},siteDir:path.join(root,'site/public'),fetchImpl:async()=>{throw Error('Invite UI QA cannot call production');}});
  server=await new Promise(resolve=>{const pending=service.app.listen(0,'127.0.0.1',()=>resolve(pending));});
  const base=`http://127.0.0.1:${server.address().port}`;
  browser=await chromium.launch({headless:true,args:['--mute-audio']});
  async function scenario({width=1440,height=1000,authenticated=false,protectedSpace=true,tier='professional',current=null,full=false,ready=true,invalid=false}={}) {
    const context=await browser.newContext({viewport:{width,height},locale:'zh-CN'});
    let user={id:'invited-user',loginId:'inviteplayer',nickname:'邀请用户',tier},csrf='invite-csrf',isAuthenticated=authenticated,workspace=current;
    const calls=[],joins=[];
    const state=()=>({authenticated:isAuthenticated,csrf,user:isAuthenticated?user:null});
    const invitation={id:'invited-space',name:'周末联赛转播组',avatar:null,passwordEnabled:protectedSpace,syncReady:ready,memberCount:full?32:3,memberLimit:32,full};
    await context.route('https://shamirocloud.cn/beian.png',route=>route.fulfill({status:204}));
    await context.route('**/portal-api/**',async route=>{
      const request=route.request(),url=new URL(request.url()),body=request.postDataJSON();
      calls.push({path:url.pathname,method:request.method(),body});
      if(url.pathname==='/portal-api/session')return route.fulfill({json:state()});
      if(url.pathname.startsWith('/portal-api/workspace/invitations/'))return invalid?route.fulfill({status:404,json:{error:'这份邀请已失效，或工作空间已解散'}}):route.fulfill({json:{workspace:invitation}});
      if(url.pathname==='/portal-api/workspace/state')return route.fulfill({json:{eligible:user.tier!=='personal',workspace}});
      if(url.pathname==='/portal-api/auth/login'||url.pathname==='/portal-api/auth/verify'){isAuthenticated=true;csrf+='-rotated';return route.fulfill({json:state()});}
      if(url.pathname==='/portal-api/auth/register')return route.fulfill({json:{ok:true}});
      if(url.pathname==='/portal-api/auth/logout'){isAuthenticated=false;csrf+='-logout';workspace=null;return route.fulfill({json:state()});}
      if(url.pathname==='/portal-api/workspace/join'){
        assert.equal(request.headers()['x-csrf-token'],csrf);
        joins.push(body);workspace={id:invitation.id,name:invitation.name};return route.fulfill({json:{ok:true,workspace}});
      }
      throw Error('Unexpected invite UI endpoint '+url.pathname);
    });
    const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
    await page.goto(base+'/workspace/invite?code=ABCDEFGH2345');if(!invalid)await page.getByText(invitation.name,{exact:true}).first().waitFor();
    return {context,page,joins,calls,setUser(value){user={...user,...value};}};
  }
  for(const [name,width,height] of [['desktop',1440,1000],['mobile',390,844]]) {
    const s=await scenario({width,height}),{page}=s;
    await page.getByRole('button',{name:'登录账号',exact:true}).waitFor();
    assert.equal(s.joins.length,0);assert.equal(await page.locator('h1').textContent(),'你收到一份空间邀请。');
    await page.getByRole('button',{name:'登录账号',exact:true}).click();
    await page.getByRole('textbox',{name:'登录 ID / 邮箱'}).fill('inviteplayer');await page.getByLabel('密码',{exact:true}).fill('fixture-account-password');
    await page.getByRole('dialog').getByRole('button',{name:'登录账号',exact:true}).click();
    await page.getByRole('button',{name:'同意并加入',exact:true}).waitFor();
    assert.equal(s.joins.length,0,'Login must never join the workspace');
    assert.equal(new URL(page.url()).pathname,'/workspace/invite');assert.equal(new URL(page.url()).searchParams.get('code'),'ABCDEFGH2345');
    assert.equal(await page.locator('#invite-content').getByLabel('空间密码').count(),1);
    const bounds=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));assert.ok(bounds.scroll<=bounds.width);
    await page.screenshot({path:path.join(output,`workspace-invite-${name}.png`),fullPage:true});
    await page.getByLabel('空间密码',{exact:true}).fill('fixture-space-password');await page.getByRole('button',{name:'同意并加入',exact:true}).click();
    await page.getByText('你已加入这个工作空间。',{exact:false}).waitFor();assert.deepEqual(s.joins,[{code:'ABCDEFGH2345',password:'fixture-space-password'}]);
    assert.equal(await page.locator('.beian-link').count(),2);await s.context.close();
  }
  const existing=await scenario({authenticated:true,protectedSpace:false});
  await existing.page.getByRole('button',{name:'同意并加入',exact:true}).waitFor();assert.equal(existing.joins.length,0);assert.equal(await existing.page.getByLabel('空间密码',{exact:true}).count(),0);
  existing.setUser({id:'different-user',nickname:'另一个账号'});await existing.page.getByRole('button',{name:'同意并加入',exact:true}).click();
  await existing.page.getByText('当前登录账号已改变，请确认账号后重新点击同意。',{exact:true}).waitFor();assert.equal(existing.joins.length,0,'A changed account must consent again');await existing.context.close();
  const registration=await scenario({tier:'personal'});
  await registration.page.getByRole('button',{name:'注册新账号',exact:true}).click();
  await registration.page.getByLabel('登录 ID',{exact:true}).fill('inviteplayer');await registration.page.getByLabel('展示昵称').fill('邀请用户');await registration.page.getByLabel('注册邮箱').fill('invite@example.test');await registration.page.getByLabel('密码（至少 12 位）').fill('fixture-account-password');
  await registration.page.getByRole('button',{name:'注册并发送验证码',exact:true}).click();await registration.page.getByLabel('6 位邮箱验证码').fill('123456');await registration.page.getByRole('button',{name:'验证并登录',exact:true}).click();
  await registration.page.getByText('当前账号为个人版。',{exact:false}).waitFor();assert.equal(registration.joins.length,0);await registration.context.close();
  for(const [options,text] of [
    [{authenticated:true,full:true},'这个空间的成员名额已满'],
    [{authenticated:true,ready:false},'管理员正在准备空间初始配置'],
    [{authenticated:true,current:{id:'other-space',name:'原有空间'}},'你当前在「原有空间」中'],
    [{authenticated:true,current:{id:'invited-space',name:'周末联赛转播组'}},'你已加入这个工作空间'],
    [{invalid:true},'这份邀请已失效'],
  ]) {
    const s=await scenario(options);await s.page.getByText(text,{exact:false}).waitFor();assert.equal(await s.page.getByRole('button',{name:'同意并加入',exact:true}).count(),0);assert.equal(s.joins.length,0);await s.context.close();
  }
  assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,separateInvitation:true,loginNeverJoins:true,explicitConsent:true,sharedSession:true,csrfRotation:true,password:true,registration:true,accountSwitch:true,unavailableStates:true,mobile:true,errors}));
} finally {
  await browser?.close();await new Promise(resolve=>server?.close(resolve)||resolve());service?.close();fs.rmSync(temp,{recursive:true,force:true});
}
