import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {spawn} from 'node:child_process';import {chromium} from 'playwright';
const source=path.resolve(import.meta.dirname,'..'),root=path.resolve(source,'../宣传片'),assets=path.join(root,'素材/新版'),project=path.join(root,'工程/新版'),preview=path.join(root,'预览/新版');
const output=path.join(root,'Fluent Studio 产品宣传片_1080p_新版.mp4'),music=path.join(root,'素材/soundtrack.wav');
fs.mkdirSync(project,{recursive:true});fs.mkdirSync(preview,{recursive:true});
const scenes=[
 {id:'intro',duration:3,still:true},
 {id:'hud',duration:8,file:'hud_motion.webm',text:'比分、选手状态与雷达，实时更新',y:158},
 {id:'setup',duration:6,file:'studio_setup.webm',text:'比赛准备、场景和音乐，集中设置',y:68},
 {id:'canvas',duration:9,file:'canvas_edit.webm',text:'直接拖动画布，调整布局与文字框',y:68},
 {id:'logic',duration:6,file:'logic_rules.webm',text:'用开关和游戏数据，控制图层显隐',y:68},
 {id:'timeout',duration:6,file:'timeout.webm',text:'暂停时切换包装，音乐也可按阵营设置',y:126},
 {id:'gg',duration:3,file:'endGG.png',still:true,text:'比赛结束，显示 GG',y:174},
 {id:'outro',duration:7.5,still:true},
];
const transitions=[];let end=0;for(const[at,scene]of scenes.entries()){scene.start=at?end-.5:0;if(at)transitions.push(scene.start);end=scene.start+scene.duration;}if(end!==45)throw Error('Timeline is not 45s');
function run(args){return new Promise((resolve,reject)=>{const child=spawn('ffmpeg',['-hide_banner','-loglevel','warning','-y',...args],{windowsHide:true,stdio:['ignore','ignore','pipe']});let stderr='';child.stderr.on('data',value=>{stderr+=value;});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(`FFmpeg ${code}: ${stderr.slice(-6000)}`)));});}
const logo=fs.readFileSync(path.join(source,'public/icon.svg'),'utf8');
let browser;
try{
 browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1});
 const css='*{box-sizing:border-box}html,body{margin:0;width:1920px;height:1080px;overflow:hidden;font-family:"Segoe UI","Microsoft YaHei",sans-serif}body{color:#f1f4ed;background:#101411}.brand{display:flex;align-items:center;justify-content:center;gap:24px}.brand svg{width:104px;height:104px}.brand b{font-size:88px;letter-spacing:-3px;font-weight:600}.intro{padding-top:330px}.tagline{font-size:42px;color:#e0e7d9;text-align:center;margin:55px 0 0;font-weight:500}.demo{font-size:25px;color:#9ba895;text-align:center;margin:48px 0 0}.outro{padding-top:205px}.outro .brand svg{width:88px;height:88px}.outro .brand b{font-size:76px}.end-links{width:1080px;margin:75px auto 0}.end-link{display:flex;align-items:center;gap:26px;padding:23px 0;border-bottom:1px solid #34412b}.end-link:last-child{border-bottom:0}.end-link span{width:130px;flex:none;color:#dfff00;font-size:32px}.end-link b{font-size:36px;font-weight:500;letter-spacing:0}.end-note{font-size:25px;color:#a7b69b;text-align:center;margin-top:38px}.label{position:absolute;left:50%;transform:translateX(-50%);font-size:32px;font-weight:500;line-height:1.4;white-space:nowrap;background:#111810eb;padding:12px 25px;border:1px solid #5c6c43;border-radius:5px;color:#f3f7ef}.cover .brand{justify-content:flex-start}.cover{padding:155px 120px}.cover h1{font-size:64px;font-weight:500;margin:90px 0 35px;line-height:1.5}.cover p{font-size:30px;color:#b8c7a9;line-height:1.8;margin:12px 0}';
 // 字幕图保留透明通道供 FFmpeg 叠加，片头、片尾和封面沿用实底。截图前等待字体就绪。
 async function png(filename,html,transparent=false){await page.setContent(`<meta charset="utf-8"><style>${css}${transparent?'body{background:transparent}':''}</style>${html}`);await page.evaluate(()=>document.fonts.ready);await page.screenshot({path:filename,omitBackground:transparent});}
 await png(path.join(project,'intro.png'),`<main class="intro"><div class="brand">${logo}<b>FluentStudio</b></div><p class="tagline">CS2 转播与 HUD 编辑</p><p class="demo">以下画面录制自软件内置模拟数据</p></main>`);
 await png(path.join(project,'outro.png'),`<main class="outro"><div class="brand">${logo}<b>FluentStudio</b></div><div class="end-links"><div class="end-link"><span>官网</span><b>https://fluent.shamirocloud.cn</b></div><div class="end-link"><span>爱发电</span><b>https://ifdian.net/a/fluentstudio</b></div></div><p class="end-note">下载软件、管理账号，或支持项目的持续开发。</p></main>`);
 await png(path.join(root,'封面_新版.png'),`<main class="cover"><div class="brand">${logo}<b>FluentStudio</b></div><h1>CS2 转播与 HUD 编辑</h1><p>画布布局 · 条件联动 · 比赛音乐</p><p>官网　fluent.shamirocloud.cn</p><p>爱发电　ifdian.net/a/fluentstudio</p></main>`);
 for(const scene of scenes)if(scene.text)await png(path.join(project,scene.id+'-caption.png'),`<div class="label" style="top:${scene.y}px">${scene.text}</div>`,true);
}finally{await browser?.close();}
for(const scene of scenes){
 const input=scene.file?path.join(assets,scene.file):path.join(project,scene.id+'.png'),target=path.join(project,scene.id+'.mp4');
 if(process.argv.includes('--reuse-segments')&&fs.existsSync(target)){console.log('Reusing '+scene.id);continue;}
 const args=['-threads','2',...(scene.still?['-loop','1','-framerate','30']:[]),'-i',input];
 if(scene.text){args.push('-loop','1','-framerate','30','-i',path.join(project,scene.id+'-caption.png'),'-filter_complex_threads','1','-filter_complex',`[0:v]fps=30,scale=1920:1080,setsar=1,setpts=PTS-STARTPTS[scene];[1:v]format=rgba,fade=t=in:st=0:d=0.25:alpha=1,fade=t=out:st=${scene.duration-.5}:d=0.25:alpha=1[caption];[scene][caption]overlay=0:0:shortest=1,format=yuv420p[v]`,'-map','[v]');}
 else args.push('-vf','fps=30,setsar=1,format=yuv420p');
 args.push('-t',String(scene.duration),'-an','-c:v','libx264','-preset','fast','-crf','17','-threads','2','-r','30','-pix_fmt','yuv420p','-color_range','tv','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709',target);
 await run(args);console.log(`Rendered ${scene.id}: ${scene.duration}s`);
}
const args=[];for(const scene of scenes)args.push('-threads','1','-i',path.join(project,scene.id+'.mp4'));args.push('-i',music);
const filters=scenes.map((scene,index)=>`[${index}:v]setpts=PTS-STARTPTS,fps=30,format=yuv420p[v${index}]`);let previous='v0';for(let i=1;i<scenes.length;i++){const name='mix'+i;filters.push(`[${previous}][v${i}]xfade=transition=fade:duration=0.5:offset=${scenes[i].start},fps=30[${name}]`);previous=name;}
filters.push(`[${previous}]fade=t=in:st=0:d=0.35,fade=t=out:st=44.5:d=0.5,format=yuv420p[v]`);filters.push(`[${scenes.length}:a]volume=0.64,afade=t=in:st=0:d=0.7,afade=t=out:st=43.5:d=1.5,aresample=48000[a]`);
fs.writeFileSync(path.join(project,'final-filter.txt'),filters.join(';\n'));args.push('-filter_complex_threads','1','-filter_complex_script',path.join(project,'final-filter.txt'),'-map','[v]','-map','[a]','-t','45','-c:v','libx264','-preset','slow','-crf','18','-threads','2','-r','30','-pix_fmt','yuv420p','-color_range','tv','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-c:a','aac','-b:a','192k','-ar','48000','-ac','2','-movflags','+faststart',output);await run(args);
for(const time of [1.5,7,13,20,27,33,36,41])await run(['-ss',String(time),'-i',output,'-frames:v','1',path.join(preview,`frame-${time}.png`)]);
const sha=filename=>crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
const assetSources=['icon.svg','assets/maps/mirage/overview.png','assets/logos/g2.webp','assets/logos/falcons.webp','assets/logos/hunter.webp','assets/logos/monesy.webp','assets/logos/niko.webp','assets/logos/kyousuke.webp','assets/logos/teses.webp'].filter(filename=>fs.existsSync(path.join(source,'public',filename))).map(filename=>path.join(source,'public',filename));
const manifest={createdAt:new Date().toISOString(),duration:45,width:1920,height:1080,fps:30,softwareVersion:JSON.parse(fs.readFileSync(path.join(source,'package.json'))).version,output,sha256:sha(output),bytes:fs.statSync(output).size,inputs:scenes.map(scene=>({id:scene.id,path:scene.file?path.join(assets,scene.file):path.join(project,scene.id+'.png'),start:scene.start,duration:scene.duration,caption:scene.text||''})),assetSources,music:{path:music,source:'Original project procedural soundtrack, reused at reduced volume.'},captureMetadata:path.join(assets,'metadata.json'),transition:{type:'full-frame crossfade',seconds:.5,starts:transitions},progressBar:false,endCardText:['https://fluent.shamirocloud.cn','https://ifdian.net/a/fluentstudio']};
fs.writeFileSync(path.join(project,'render-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
const srt=[['00:00:00,000','00:00:02,500','FluentStudio · CS2 转播与 HUD 编辑'],['00:00:03,000','00:00:10,000',scenes[1].text],['00:00:10,500','00:00:15,500',scenes[2].text],['00:00:16,000','00:00:24,000',scenes[3].text],['00:00:24,500','00:00:29,500',scenes[4].text],['00:00:30,000','00:00:35,000',scenes[5].text],['00:00:35,500','00:00:37,500',scenes[6].text],['00:00:38,000','00:00:45,000','官网 https://fluent.shamirocloud.cn\n爱发电 https://ifdian.net/a/fluentstudio']].map((row,index)=>`${index+1}\n${row[0]} --> ${row[1]}\n${row[2]}\n`).join('\n');fs.writeFileSync(path.join(root,'字幕_新版.srt'),srt);
console.log(JSON.stringify({ok:true,output,manifest:path.join(project,'render-manifest.json'),bytes:manifest.bytes,transitions}));
