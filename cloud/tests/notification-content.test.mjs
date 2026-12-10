import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.mjs';
import { openDb } from '../db.mjs';
import { createAdmin } from '../admin.mjs';
import { sha256, keyedHash } from '../crypto.mjs';
import { generateCdks, redeemCdk } from '../entitlements.mjs';

function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-friendly-mail-')),cfg=config({dataDir:dir,cookieSecure:false,adminOrigin:'https://admin.example.test'}),db=openDb(dir);
  t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
  const now=Date.now(),id=crypto.randomUUID();
  db.prepare('INSERT INTO users(id,login_id,email,nickname,password_hash,cycle_anchor_ms,created_at,password_changed_at) VALUES(?,?,?,?,?,?,?,?)').run(id,'mailplayer','mail@example.test','小明','unused',now,now,now);
  return{cfg,db,id};
}
test('administrator entitlement mail presents friendly identity, HH:MM:SS, expiry and account status without raw fields or JSON',async t=>{
  const {cfg,db,id}=fixture(t),inbox=[];
  const service=createAdmin({db,config:cfg,mail:{transport:{sendMail:async mail=>inbox.push(mail)}}});
  const server=await new Promise(resolve=>{const s=service.app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));service.close();});
  const now=Date.now(),token=crypto.randomBytes(32).toString('base64url'),csrf=keyedHash(cfg.key,`admin-csrf:${token}`);
  db.prepare('INSERT INTO admins(id,email,password_hash,totp_secret,created_at) VALUES(?,?,?,?,?)').run('admin','admin@example.test','unused','unused',now);
  db.prepare('INSERT INTO admin_sessions(token_hash,admin_id,csrf_hash,created_at,expires_at) VALUES(?,?,?,?,?)').run(sha256(token),'admin',sha256(csrf),now,now+60000);
  const response=await fetch(`http://127.0.0.1:${server.address().port}/api/users/${id}`,{method:'PATCH',headers:{Cookie:'fluent_admin='+token,Origin:cfg.adminOrigin,'X-CSRF-Token':csrf,'Content-Type':'application/json'},body:JSON.stringify({tier:'developer',addSeconds:3661,tierExpiresAt:now+86400000})});
  assert.equal(response.status,200);await service.mailer.drain();
  const mail=inbox.find(mail=>mail.subject.endsWith('账户权益已调整'));assert.ok(mail);
  assert.match(mail.text,/身份调整为：开发者版/);assert.match(mail.text,/增加预付时长：01:01:01/);assert.match(mail.text,/剩余可用时长：02:01:01/);assert.match(mail.text,/身份有效期调整为：.+北京时间/);assert.match(mail.text,/账户状态：正常/);
  assert.doesNotMatch(mail.text,/\{|\}|tierExpiresAt|addSeconds|creditSeconds|credit_ms|cycle_|"tier"/);assert.doesNotMatch(mail.text,new RegExp(id));
  assert.ok(mail.html.includes('01:01:01'));assert.ok(mail.html.includes('开发者版'));
});
test('time and identity redemption receipts show current usable balance and identity expiry without implementation data',t=>{
  const {cfg,db,id}=fixture(t),mails=[],enqueue=(...args)=>mails.push(args);
  const time=generateCdks(db,cfg.key,{kind:'time',seconds:1800},'test');
  redeemCdk(db,cfg.key,id,'s',time.codes[0],enqueue);
  const role=generateCdks(db,cfg.key,{kind:'role',tier:'flagship',roleDays:30},'test');
  redeemCdk(db,cfg.key,id,'s',role.codes[0],enqueue);
  assert.match(mails[0][2],/增加可用时长：00:30:00/);assert.match(mails[0][2],/剩余可用时长：00:30:00/);
  assert.match(mails[1][2],/兑换身份：旗舰版，有效期 30 天/);assert.match(mails[1][2],/剩余可用时长：不限时/);assert.match(mails[1][2],/身份有效期：.+北京时间/);
  for(const mail of mails){assert.doesNotMatch(mail[2],/\{|\}|tierExpiresAt|role_days|credit_ms/);assert.doesNotMatch(mail[2],new RegExp(id));}
});
