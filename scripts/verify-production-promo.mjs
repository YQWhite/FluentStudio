import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium } from 'playwright';

const root=path.resolve(import.meta.dirname,'..');
const redact=value=>String(value).replace(/https?:\/\/[^\s"'<>]+/g,text=>{try{const url=new URL(text);return url.origin+url.pathname;}catch{return'[redacted URL]';}});
function options(args){
  const value={site:'https://fluent.shamirocloud.cn',duration:45,width:1920,height:1080,label:'latest',browser:true};
  const names=new Map([['--site','site'],['--sha256','sha256'],['--size','size'],['--duration','duration'],['--width','width'],['--height','height'],['--label','label'],['--output','output'],['--backup-path','backupPath'],['--poster-file','posterFile']]);
  for(let index=0;index<args.length;index++){if(args[index]==='--skip-browser'){value.browser=false;continue;}const name=names.get(args[index]);assert.ok(name&&args[index+1],'Unknown option or missing value; use --help');value[name]=args[++index];}
  assert.match(value.sha256||'',/^[a-f0-9]{64}$/,'An approved --sha256 is required');assert.match(value.label,/^[A-Za-z0-9_.-]{1,40}$/);
  for(const key of ['size','duration','width','height']){value[key]=Number(value[key]);assert.ok(Number.isFinite(value[key])&&value[key]>0,'Expected '+key+' is required');}
  const site=new URL(value.site);assert.equal(site.protocol,'https:');assert.equal(site.pathname,'/');assert.equal(site.username+site.password+site.search+site.hash,'');value.site=site.origin;
  value.output=path.resolve(root,value.output||`.local/production-promo-${value.label}.json`);return value;
}
// 按批准的摘要锁定存储对象，依次核对官网跳转、分段读取和完整视频。浏览器播放检查可选。
async function verify(cfg){
  const report={ok:false,label:cfg.label,checkedAt:new Date().toISOString(),websiteOrigin:cfg.site,approvedSha256:cfg.sha256,expectedSize:cfg.size,...(cfg.backupPath?{backupPath:cfg.backupPath}:{}),requests:[]};let browser;
  const site=new URL(cfg.site),storage='cn-nb2.rains3.com',expectedPath=`/fluentstudio/website/promo/${cfg.sha256}.mp4`;
  // 手动处理跳转，访问存储前先核对目标。报告只记录主机、路径和响应元数据，避免暴露预签名参数。
  const read=async(input,init={})=>{
    const url=new URL(input),method=init.method||'GET';assert.ok(['GET','HEAD'].includes(method));assert.equal(url.protocol,'https:');assert.ok([site.host,storage].includes(url.host));
    if(url.host===storage)assert.equal(url.pathname,expectedPath);
    const result=await fetch(url,{...init,method,redirect:'manual',signal:AbortSignal.timeout(60000)});
    report.requests.push({method,host:url.host,path:url.pathname,status:result.status,contentType:result.headers.get('content-type'),contentLength:result.headers.get('content-length')});return result;
  };
  try{
    const htmlResponse=await read(cfg.site+'/?promo-validation='+Date.now(),{headers:{'Cache-Control':'no-cache'}});assert.equal(htmlResponse.status,200);const html=await htmlResponse.text();assert.match(html,/src="\/portal-api\/film"/);assert.match(html,/https:\/\/ifdian.net\/a\/fluentstudio/);
    const csp=htmlResponse.headers.get('content-security-policy');assert.ok(csp?.includes('media-src')&&csp.includes('https://'+storage));report.cspAllowsOnlyConfiguredStorage=true;
    if(cfg.posterFile){const posterPath=/<video\b[^>]*\bposter="([^"]+)"/i.exec(html)?.[1];assert.ok(posterPath&&/^\/assets\/[A-Za-z0-9_.-]+\.(jpg|jpeg|png|webp)$/i.test(posterPath),'A local poster path is required');const source=await fs.readFile(path.resolve(root,cfg.posterFile));const response=await read(cfg.site+posterPath);assert.equal(response.status,200);const published=Buffer.from(await response.arrayBuffer());const sha256=crypto.createHash('sha256').update(source).digest('hex');assert.equal(crypto.createHash('sha256').update(published).digest('hex'),sha256);report.poster={path:posterPath,size:published.length,sha256,approvedLocalPosterMatches:true};}
    const film=await read(cfg.site+'/portal-api/film');assert.equal(film.status,302);const location=new URL(film.headers.get('location'));assert.equal(location.hostname,storage);assert.equal(location.pathname,expectedPath);await film.body?.cancel();
    const range=await read(location,{headers:{Range:'bytes=0-31','Accept-Encoding':'identity'}});assert.equal(range.status,206);assert.equal(range.headers.get('content-range'),`bytes 0-31/${cfg.size}`);const prefix=Buffer.from(await range.arrayBuffer());assert.equal(prefix.length,32);assert.equal(prefix.toString('ascii',4,8),'ftyp');
    const started=performance.now(),object=await read(location,{headers:{'Accept-Encoding':'identity'}});assert.equal(object.status,200);assert.equal(object.headers.get('content-type')?.split(';')[0],'video/mp4');let size=0;const hash=crypto.createHash('sha256');for await(const chunk of object.body){size+=chunk.length;assert.ok(size<=cfg.size);hash.update(chunk);}const sha256=hash.digest('hex');assert.equal(size,cfg.size);assert.equal(sha256,cfg.sha256);
    report.video={host:location.host,path:location.pathname,size,sha256,rangeStatus:206,downloadSeconds:Number(((performance.now()-started)/1000).toFixed(3))};
    const headRedirect=await read(cfg.site+'/portal-api/film',{method:'HEAD'});assert.equal(headRedirect.status,302);const headLocation=new URL(headRedirect.headers.get('location'));assert.equal(headLocation.pathname,expectedPath);const head=await read(headLocation,{method:'HEAD'});assert.equal(head.status,200);assert.equal(Number(head.headers.get('content-length')),cfg.size);report.headMethodSignedCorrectly=true;
    if(cfg.browser){
      browser=await chromium.launch({headless:true,args:['--mute-audio']});const browserErrors=[],views=[];
      for(const viewport of [{width:1440,height:1000},{width:390,height:844}]){
        const context=await browser.newContext({viewport,locale:'zh-CN'});
        await context.route('**/*',route=>['GET','HEAD'].includes(route.request().method())?route.continue():route.abort());
        const page=await context.newPage();page.on('pageerror',error=>browserErrors.push(redact(error.message)));
        await page.goto(cfg.site,{waitUntil:'networkidle'});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        const links=page.locator('a[href="https://ifdian.net/a/fluentstudio"]');assert.ok(await links.count()>=2);assert.equal(await page.locator('.support-link a').count(),1);assert.equal(await page.locator('.support-actions .button[href="https://ifdian.net/a/fluentstudio"]').count(),1);
        await page.locator('#film-dialog video').evaluate(video=>{video.muted=true;});await page.locator('#watch-film').click();
        await page.waitForFunction(()=>document.querySelector('#film-dialog video').readyState>=2,{},{timeout:30000});
        const metadata=await page.locator('#film-dialog video').evaluate(video=>({duration:video.duration,width:video.videoWidth,height:video.videoHeight,paused:video.paused}));assert.ok(Math.abs(metadata.duration-cfg.duration)<.2);assert.equal(metadata.width,cfg.width);assert.equal(metadata.height,cfg.height);
        await page.waitForFunction(()=>document.querySelector('#film-dialog video').currentTime>.05,{},{timeout:15000});const seekTarget=Math.min(30,cfg.duration-1);await page.locator('#film-dialog video').evaluate((video,target)=>{video.currentTime=target;},seekTarget);await page.waitForFunction(target=>{const video=document.querySelector('#film-dialog video');return !video.seeking&&video.currentTime>=target-.2;},seekTarget,{timeout:15000});
        await page.getByRole('button',{name:'关闭短片',exact:true}).click();assert.equal(await page.locator('#film-dialog').evaluate(dialog=>dialog.open),false);assert.equal(await page.locator('#film-dialog video').evaluate(video=>video.paused),true);
        assert.equal(await page.getByText('京ICP备2026059361号-1',{exact:true}).getAttribute('href'),'https://beian.miit.gov.cn/');assert.equal(await page.locator('.beian-icon').getAttribute('src'),'https://shamirocloud.cn/beian.png');
        views.push({viewport,metadata,noHorizontalOverflow:true,supportButtons:2,playSeekAndClosePassed:true,beianUnchanged:true});await context.close();
      }
      assert.deepEqual(browserErrors,[]);report.browser={views,errors:browserErrors,muted:true};
    }
    report.ok=true;
  }catch(error){report.error=redact(error.message);}
  finally{await browser?.close();report.completedAt=new Date().toISOString();await fs.mkdir(path.dirname(cfg.output),{recursive:true});await fs.writeFile(cfg.output,JSON.stringify(report,null,2)+'\n');}
  console.log(`${report.ok?'PASS':'FAIL'} approved promo ${cfg.label}: ${cfg.output}`);if(!report.ok){console.error(report.error);process.exitCode=1;}return report;
}
if(process.argv.includes('--help'))console.log('Read-only: node scripts/verify-production-promo.mjs --label v3 --sha256 APPROVED_SHA --size BYTES [--duration 45 --width 1920 --height 1080] [--poster-file LOCAL_APPROVED_POSTER] [--backup-path REMOTE_PATH] [--skip-browser]');
else{try{await verify(options(process.argv.slice(2)));}catch(error){console.error(error.message);process.exitCode=1;}}
