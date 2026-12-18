import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { renderAnnouncementBody } from '../cloud/client-content.mjs';

const out = path.resolve('test-results/client-announcements'); fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><div id="root"></div><script type="module" src="./harness.tsx"></script></body></html>');
fs.writeFileSync(path.join(out, 'harness.tsx'), `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import ClientAnnouncementButton from '../../src/components/ClientAnnouncementButton';
import {ClientNotifications} from '../../src/components/ClientNotifications';
import '../../src/styles/base.css';
import '../../src/styles/studio.css';
const initial={overlay:false,shortcuts:false,displays:[],announcement:{active:null,announcements:[],unread:false,checked:true},whatsNew:{version:'2.12.2',notes:'Update',visible:false},update:{phase:'current',currentVersion:'2.12.2',release:null,downloadedBytes:0,totalBytes:0,progress:0,canCancel:false}};
window.calls=[];
function App(){
  const [state,setState]=useState(initial);
  window.configure=next=>setState(s=>({...s,...next}));
  window.desktop={invoke:async(action,payload)=>{
    window.calls.push({action,payload});
    if(action==='announcement-dismiss'){
      if(window.failAck){window.failAck=false;throw Error('保存失败，请重试');}
      setState(s=>{const items=s.announcement.announcements.filter(item=>item.id!==payload.id);return {...s,announcement:{active:items[0]||null,announcements:items,unread:items.some(item=>!item.read),checked:true}}});
    }
    if(action==='whats-new-dismiss')setState(s=>({...s,whatsNew:{...s.whatsNew,visible:false}}));
  },onState:()=>()=>{}};
  return <><ClientNotifications desktop={state} suppressAnnouncements/><ClientAnnouncementButton desktop={state}/></>;
}
createRoot(document.getElementById('root')).render(<App/>);`);
const vite = await createServer({ server: { port: 0, host: '127.0.0.1', hmr: false }, logLevel: 'error' });
await vite.listen(); let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 }, locale: 'zh-CN' }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/test-results/client-announcements/index.html`);
  await page.waitForFunction(() => typeof window.configure === 'function');
  assert.equal(await page.locator('.client-notice-launcher').count(), 0);
  const base = { revision: 1, read: false, publishedAt: Date.now() };
  const plain = { ...base, id: 'plain', title: '纯文本公告', body: '第一行\n第二行 <b>原样文字</b>', html: false };
  const markdown = { ...base, id: 'markdown', title: 'Markdown 公告', format: 'markdown', html: true, css: '', body: renderAnnouncementBody('# Markdown 标题\n\n**重要内容**\n\n- 第一项\n- 第二项\n\n| A | B |\n| --- | --- |\n| 1 | 2 |', 'markdown') };
  const html = { ...base, id: 'html', title: 'HTML 公告', html: true, css: '#client-announcement-content .notice{color:rgb(255, 0, 0)}', body: '<p class="notice">安全正文</p><script>window.injected=true</script><a href="javascript:alert(1)">坏链接</a>' };
  await page.evaluate(items => window.configure({ announcement: { active: items[0], announcements: items, unread: true, checked: true } }), [plain, markdown, html]);
  await page.getByRole('button', { name: '3 条新公告' }).click();
  const plainDialog = page.getByRole('dialog', { name: '纯文本公告', exact: true }); await plainDialog.waitFor();
  assert.equal(await plainDialog.locator('.client-modal-body').innerText(), plain.body);
  assert.equal(await plainDialog.locator('.client-modal-body b').count(), 0);
  assert.equal(await plainDialog.locator('style').count(), 0);
  await page.evaluate(() => { window.failAck = true; });
  await plainDialog.getByRole('button', { name: '我知道了' }).click();
  await plainDialog.getByRole('alert').waitFor();
  assert.match(await plainDialog.getByRole('alert').innerText(), /保存失败/);
  await plainDialog.getByRole('button', { name: '我知道了' }).click();
  await plainDialog.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '2 条新公告' }).click();
  const markdownDialog = page.getByRole('dialog', { name: 'Markdown 公告', exact: true }); await markdownDialog.waitFor();
  assert.equal(await markdownDialog.locator('.client-modal-body').evaluate(node => getComputedStyle(node).whiteSpace), 'normal');
  assert.equal(await markdownDialog.getByRole('heading', { name: 'Markdown 标题' }).count(), 1);
  assert.equal(await markdownDialog.locator('strong').innerText(), '重要内容');
  assert.equal(await markdownDialog.locator('li').count(), 2); assert.equal(await markdownDialog.locator('table').count(), 1);
  assert.equal(await markdownDialog.locator('style').count(), 0);
  await page.screenshot({ path: path.join(out, 'markdown-announcement.png') });
  await page.keyboard.press('Escape'); await markdownDialog.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '1 条新公告' }).click();
  const htmlDialog = page.getByRole('dialog', { name: 'HTML 公告', exact: true }); await htmlDialog.waitFor();
  assert.equal(await htmlDialog.locator('.notice').evaluate(node => getComputedStyle(node).color), 'rgb(255, 0, 0)');
  assert.equal(await htmlDialog.locator('script,[href^="javascript:"]').count(), 0);
  assert.equal(await page.evaluate(() => window.injected), undefined);
  await htmlDialog.getByRole('button', { name: '我知道了' }).click(); await htmlDialog.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.client-notice-launcher').count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, plainText: true, markdown: true, htmlCss: true, optionalCss: true, multipleNotices: true, retryRead: true, scriptFiltering: true }));
} finally { await browser?.close(); await vite.close(); }
