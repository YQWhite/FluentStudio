import { chromium } from 'playwright';
import { startServer } from '../server/index.mjs';
import fs from 'node:fs';
import path from 'node:path';
const service=await startServer({dataDir:path.resolve('.local/visual-review')});
const browser=await chromium.launch({headless:true});
const errors=[];
const post=(route,body,method='POST')=>fetch(`http://127.0.0.1:3199/api/${route}`,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
try{
 await post('settings',{broadcast:{scene:'game',motion:'full'},radar:{size:452}},'PATCH');await post('mode',{mode:'demo'});
 const page=await browser.newPage({viewport:{width:1920,height:1080}});page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:3199/preview');await page.waitForFunction(()=>window.__radarStats?.fps>0);await page.waitForTimeout(400);
 fs.mkdirSync('test-results',{recursive:true});await page.screenshot({path:'test-results/beijing-gameplay.png'});
 await post('demo',{scenario:'pause'});await page.locator('.equipment-row').first().waitFor();await page.waitForTimeout(800);await page.screenshot({path:'test-results/beijing-timeout.png'});
 const measured=await page.locator('.economy-summary').boundingBox();console.log({measured,errors});
 await post('demo',{scenario:'normal'});
}finally{await browser.close();await service.close();}
