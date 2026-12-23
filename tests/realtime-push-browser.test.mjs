import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { validateRealtimePush } from '../shared/realtime-push.mjs';

test('live settings save independent switches and custom cadence without losing unsaved edits to polling', {timeout:30000},async t=>{
  if(!existsSync(chromium.executablePath()))return t.skip('Playwright Chromium is not installed');
  const built=await build({absWorkingDir:path.resolve('.'),bundle:true,write:false,format:'esm',jsx:'automatic',outfile:'live-push.js',logLevel:'silent',
    stdin:{resolveDir:path.resolve('.'),loader:'tsx',contents:`import {createRoot} from 'react-dom/client';import Panel from './src/studio/RealtimePushSettings';createRoot(document.getElementById('root')).render(<Panel/>);`}});
  const assets=new Map(built.outputFiles.map(f=>[path.basename(f.path),f.text]));
  const server=http.createServer((req,res)=>{const name=req.url.slice(1);res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');res.end(assets.get(name)||'<!doctype html><link rel="stylesheet" href="/live-push.css"><div id="root"></div><script type="module" src="/live-push.js"></script>');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const browser=await chromium.launch({headless:true,args:['--no-proxy-server']});t.after(()=>browser.close());const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const channel={phase:'idle',error:'',busy:false,lastAttempt:0,lastSuccess:0,sent:0};
  const state={owner:'development',config:validateRealtimePush({}),effectiveMatchId:'pulled-match',captureError:'',gsi:{...channel,lastCapturedAt:0},kills:{...channel,pending:2,paused:0,failed:1}},saved=[],retries=[];
  await page.route('**/api/realtime-push',async route=>{if(route.request().method()==='PUT'){state.config=route.request().postDataJSON();saved.push(state.config);}await route.fulfill({json:state});});
  await page.route('**/api/realtime-push/retry-kills',async route=>{retries.push(route.request().method());await route.fulfill({json:state});});
  await page.goto(`http://127.0.0.1:${server.address().port}`);await page.getByRole('button',{name:'保存实时推送设置',exact:true}).waitFor();
  assert.equal(await page.getByRole('spinbutton',{name:'GSI 推送间隔（秒）',exact:true}).inputValue(),'3');
  await page.getByRole('switch',{name:'推送 GSI 数据',exact:true}).click();await page.getByLabel('GSI 数据推送地址',{exact:true}).fill('https://example.org/{matchId}/gsi');
  await page.getByRole('spinbutton',{name:'GSI 推送间隔（秒）',exact:true}).fill('5');
  await page.getByLabel('实时推送鉴权令牌',{exact:true}).fill('test-live-token');
  await page.waitForTimeout(2150);assert.equal(await page.getByLabel('GSI 数据推送地址',{exact:true}).inputValue(),'https://example.org/{matchId}/gsi');
  await page.getByRole('button',{name:'保存实时推送设置',exact:true}).click();await page.getByText('实时推送设置已保存。',{exact:true}).waitFor();
  assert.equal(saved[0].gsi.intervalSeconds,5);assert.equal(saved[0].gsi.enabled,true);assert.equal(saved[0].kills.enabled,false);assert.equal(saved[0].usePulledMatchId,true);
  await page.getByRole('switch',{name:'推送击杀数据',exact:true}).click();await page.getByLabel('击杀数据推送地址',{exact:true}).fill('https://example.org/{matchId}/kills');
  await page.getByRole('switch',{name:'实时推送沿用当前已加载比赛的 ID',exact:true}).click();await page.getByLabel('实时推送比赛 ID',{exact:true}).fill('manual-live-match');
  await page.getByRole('button',{name:'保存并重试击杀',exact:true}).click();await page.getByText('实时推送设置已保存，待发击杀已安排重试。',{exact:true}).waitFor();
  assert.equal(saved[1].kills.enabled,true);assert.equal(saved[1].matchId,'manual-live-match');assert.equal(saved[1].gsi.intervalSeconds,5);assert.deepEqual(retries,['POST']);
  assert.equal(await page.getByLabel('实时推送鉴权令牌',{exact:true}).getAttribute('type'),'password');assert.deepEqual(errors,[]);
});
