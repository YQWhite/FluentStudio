import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { resultPushDefaults } from '../shared/result-push.mjs';

test('results settings save an outbound endpoint, select a report, push and expose JSON without changing the draft during polling', { timeout: 30000 }, async t => {
  if (!existsSync(chromium.executablePath())) return t.skip('Playwright Chromium is not installed');
  const built=await build({absWorkingDir:path.resolve('.'),bundle:true,write:false,format:'esm',jsx:'automatic',outfile:'result-push.js',logLevel:'silent',
    stdin:{resolveDir:path.resolve('.'),loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import Panel from './src/studio/ResultPushSettings';createRoot(document.getElementById('root')).render(<Panel/>);`}});
  const assets=new Map(built.outputFiles.map(f=>[path.basename(f.path),f.text]));
  const server=http.createServer((req,res)=>{
    const name=req.url.slice(1);res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');
    res.end(assets.get(name)||'<!doctype html><html><head><link rel="stylesheet" href="/result-push.css"></head><body><div id="root"></div><script type="module" src="/result-push.js"></script></body></html>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({headless:true,args:['--no-proxy-server']});t.after(()=>browser.close());
  const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const state={owner:'development',config:{...resultPushDefaults},busy:false,effectiveMatchId:'pulled-id',reports:[
    {reportId:'fixture-report',matchId:'pulled-id',map:'de_mirage',score:{A:13,B:8},players:10,phase:'ready',error:'',attempts:0,createdAt:Date.now(),deliveredAt:0,complete:false},
  ]};const saved=[],sent=[];
  await page.route('**/api/result-push',async route=>{
    if(route.request().method()==='PUT'){const c=route.request().postDataJSON();saved.push(c);state.config=c;}
    await route.fulfill({json:state});
  });
  await page.route('**/api/result-push/send',async route=>{
    sent.push(route.request().postDataJSON());state.reports[0].phase='sent';state.reports[0].deliveredAt=Date.now();await route.fulfill({json:state});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const address=page.getByLabel('完赛数据推送地址',{exact:true});await address.fill('https://stats.example.org/api/matches/{matchId}/results');
  await page.getByRole('switch',{name:'沿用当前已加载比赛的 ID',exact:true}).click();
  await page.getByLabel('完赛推送比赛 ID',{exact:true}).fill('manual-match');
  await page.getByLabel('完赛推送鉴权令牌',{exact:true}).fill('fixture-secret-token');
  await page.waitForTimeout(2100);
  assert.equal(await address.inputValue(),'https://stats.example.org/api/matches/{matchId}/results','polling preserves unsaved edits');
  await page.getByRole('button',{name:'保存设置',exact:true}).click();
  await page.getByText('完赛推送设置已保存。',{exact:true}).waitFor();
  assert.equal(saved[0].matchId,'manual-match');assert.equal(saved[0].token,'fixture-secret-token');assert.equal(saved[0].usePulledMatchId,false);
  await page.getByRole('button',{name:'保存并推送所选记录',exact:true}).click();
  await page.getByText('完赛数据已推送。',{exact:true}).waitFor();
  assert.deepEqual(sent,[{reportId:'fixture-report'}]);
  assert.equal(await page.getByRole('link',{name:'下载完赛 JSON'}).getAttribute('href'),'/api/result-push/reports/fixture-report');
  assert.equal(await page.getByLabel('完赛推送鉴权令牌',{exact:true}).getAttribute('type'),'password');
  assert.deepEqual(errors,[]);
});
