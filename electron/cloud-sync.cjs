const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { portableSettings, sanitize } = require('../shared/portable-configuration.mjs');
const { createLocalWorkCopy } = require('./local-work-copy.cjs');

const MAX_SETTINGS = 16 * 1024 * 1024, MAX_FILES = 1000;
const ASSET = /\.(png|jpe?g|webp|gif|avif|bmp|svg|ico|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a)$/i;
const SECRET = /^(?:__proto__|constructor|prototype|auth|token|accessToken|refreshToken|password|credentials|smtp|smtpPassword|gsiToken|apiKey|secret)$/i;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function cleanConfiguration(value, depth = 0, inStudioValues = false, studio = false) {
  if (depth > 80) throw new Error('配置嵌套层数过多');
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => cleanConfiguration(item, depth + 1, inStudioValues));
  const output = {};
  for (const key of Object.keys(value).sort()) {
    if (['__proto__', 'constructor', 'prototype'].includes(key) || (!inStudioValues && SECRET.test(key))) continue;
    output[key] = cleanConfiguration(value[key], depth + 1, inStudioValues || (studio && key === 'values'), key === 'studio');
  }
  return output;
}
function safeFile(relative) {
  if (typeof relative !== 'string' || relative.length > 240 || relative.includes('\\') || /[:\x00-\x1f\x7f]/.test(relative)) throw new Error('云同步文件路径无效');
  if (relative === 'settings.json') return relative;
  const parts = relative.split('/');
  if (parts.shift() !== 'uploads' || !parts.length || parts.length > 5 || !ASSET.test(relative) || parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) || /^(credentials?|account|auth|session|gsi-token|cache)(?:\.|$)/i.test(part))) throw new Error('云同步仅支持配置、图片、字体和音频');
  return relative;
}
function validateFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw new Error('云同步文件数量无效');
  let total = 0; const seen = new Set();
  for (const file of files) {
    safeFile(file.path);
    if (seen.has(file.path.toLowerCase()) || !/^[a-f0-9]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 1 || file.path === 'settings.json' && file.size > MAX_SETTINGS) throw new Error('云同步文件信息无效');
    seen.add(file.path.toLowerCase()); total += file.size;
  }
  if (!seen.has('settings.json') || !Number.isSafeInteger(total)) throw new Error('云同步配置缺失或超过总容量限制');
  return files;
}
function directUrl(value, userId, file, assetUrlPrefix) {
  let url; try { url = new URL(value); } catch { throw new Error('云同步直连地址无效'); }
  const prefix = assetUrlPrefix ? assetUrlPrefix(userId,file) : `/fluentstudio/users/${encodeURIComponent(userId)}/config-sync/v1/assets/${file.sha256}/`;
  if (url.protocol !== 'https:' || url.hostname !== 'cn-nb2.rains3.com' || url.port || url.username || url.password || url.hash || !url.pathname.startsWith(prefix) || !url.pathname.slice(prefix.length) || url.pathname.slice(prefix.length).includes('/')) throw new Error('云同步地址未指向当前账号的可信存储');
  return url.href;
}
function directHeaders(headers = {}) {
  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!['content-type', 'content-length', 'x-amz-meta-sha256', 'x-amz-checksum-sha256'].includes(key.toLowerCase()) || typeof value !== 'string' || /[\r\n]/.test(value)) throw new Error('云同步请求头无效');
    result[key] = value;
  }
  return result;
}
function atomicJson(filename, value) {
  const temporary = filename + '.tmp-' + crypto.randomBytes(5).toString('hex');
  try { fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {flag:'wx',mode:0o600}); fs.renameSync(temporary, filename); }
  finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

function createCloudSync({dataDir, clientVersion, getAccount, cloudRequest, readSettings, applySettings, defaultSettings, onState = () => {}, fetchImpl = fetch, intervalMilliseconds = 2000, pollMilliseconds = 8000, localScanMilliseconds = 60000, now = Date.now, routePrefix = '/v1/sync', metadataFilename = 'cloud-sync-state.json', assetUrlPrefix, onScopeChange}) {
  fs.mkdirSync(dataDir, {recursive:true});
  const metadataPath = path.join(dataDir,metadataFilename);
  let metadata = {schemaVersion:1,deviceId:crypto.randomUUID(),workspaceUserId:null,accounts:{}};
  try {
    const saved = JSON.parse(fs.readFileSync(metadataPath,'utf8'));
    if (saved.schemaVersion === 1 && typeof saved.deviceId === 'string' && saved.accounts && typeof saved.accounts === 'object') metadata = saved;
  } catch {}
  let accountId = null, generation = 0, controller = null, running = null, preferenceFlight = null, timer = null, closed = false, paused = false, closing = null, nextPoll = 0, nextLocalScan = 0, localDirty = true, metadataError = null;
  const ownership = routePrefix === '/v1/sync' ? createLocalWorkCopy({dataDir,readSettings,applySettings,defaultSettings,now,onScopeChange}) : null;
  const diagnostics = {stateRequests:0,localScans:0,assetStats:0,assetReads:0,assetBytesRead:0};
  let state = {phase:'idle',enabled:false,prompt:false,decidedAt:null,revision:0,lastSyncedAt:null,progress:0,error:'',conflict:null};
  const cache = new Map();
  const getState = () => ({...structuredClone(state),...(ownership && {localRecovery:ownership.getScope().quarantines})});
  const notify = patch => { state = {...state,...patch}; try { onState(getState()); } catch {} };
  const user = () => getAccount()?.user?.id || null;
  function identity() {
    const next = user();
    if (next !== accountId) {
      generation++; controller?.abort(); accountId = next; nextPoll = 0; cache.clear();
      localDirty=true;nextLocalScan=0;
      notify({phase:next?'checking':'idle',enabled:false,prompt:false,decidedAt:null,revision:0,lastSyncedAt:next?metadata.accounts[next]?.lastSyncedAt || null:null,progress:0,error:'',conflict:null});
    }
    return accountId;
  }
  function assertActive(id, epoch, signal) {
    signal?.throwIfAborted();
    if (closed || generation !== epoch || user() !== id) throw new DOMException('同步已取消','AbortError');
  }
  function save() { atomicJson(metadataPath, metadata); }
  // 从便携配置和素材清单计算本地指纹，配置序列化和清单排序保持稳定以便跨轮比较。
  async function localFiles() {
    diagnostics.localScans++;
    const bytes = Buffer.from(JSON.stringify(cleanConfiguration(portableSettings(sanitize(await readSettings())))) + '\n');
    const files = [{path:'settings.json',size:bytes.length,sha256:hash(bytes)}];
    async function scan(directory, relative) {
      let entries; try { if((await fsp.lstat(directory)).isSymbolicLink())throw new Error('云同步不能读取目录链接');entries = await fsp.readdir(directory, {withFileTypes:true}); } catch (error) { if(error.code==='ENOENT')return; throw error; }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) throw new Error('云同步不能读取目录链接');
        const filename = path.join(directory,entry.name), name = relative + '/' + entry.name;
        if (entry.isDirectory()) { await scan(filename,name); continue; }
        if (!entry.isFile() || !ASSET.test(entry.name)) continue;
        safeFile(name); diagnostics.assetStats++; const stat = await fsp.stat(filename);
        const old = cache.get(name); let sha256 = old?.size === stat.size && old?.mtime === stat.mtimeMs && old?.ctime===stat.ctimeMs && old?.ino===stat.ino ? old.sha256 : null;
        if (!sha256) { diagnostics.assetReads++; const digest = crypto.createHash('sha256'); for await(const chunk of fs.createReadStream(filename)){diagnostics.assetBytesRead+=chunk.length;digest.update(chunk);} sha256 = digest.digest('hex'); cache.set(name,{size:stat.size,mtime:stat.mtimeMs,ctime:stat.ctimeMs,ino:stat.ino,sha256}); }
        files.push({path:name,size:stat.size,sha256});
      }
    }
    await scan(path.join(dataDir,'uploads'),'uploads'); files.sort((a,b)=>a.path.localeCompare(b.path)); validateFiles(files);
    return {files,bytes,fingerprint:hash(Buffer.from(JSON.stringify(files)))};
  }
  async function api(route, body, method, id, epoch, signal) {
    assertActive(id,epoch,signal);
    if(route==='/state'&&method==='GET')diagnostics.stateRequests++;
    const result = await cloudRequest(routePrefix + route,body,method,signal);
    assertActive(id,epoch,signal); return result;
  }
  function accept(remote) {
    if (typeof remote.enabled !== 'boolean' || !Number.isSafeInteger(remote.revision) || remote.revision < 0) throw new Error('云同步状态无效');
    notify({enabled:remote.enabled,decidedAt:remote.decidedAt ?? null,prompt:remote.decidedAt == null,revision:remote.revision});
  }
  async function upload(remote, local, id, epoch, signal) {
    if (metadata.workspaceUserId && metadata.workspaceUserId !== id) throw new Error('本地配置属于其他账号，已阻止上传');
    notify({phase:'uploading',progress:0,error:'',conflict:null});
    const prepared = await api('/prepare',{baseRevision:remote.revision,clientVersion,deviceId:metadata.deviceId,files:local.files},'POST',id,epoch,signal);
    if (typeof prepared.uploadId !== 'string' || !Array.isArray(prepared.uploads) || prepared.baseRevision !== remote.revision) throw new Error('云同步上传会话无效');
    let committedSession=false;
    try {
    const expected = new Map(local.files.map(file=>[file.path,file])); let sent = 0;
    for (const item of prepared.uploads) {
      assertActive(id,epoch,signal); const file = expected.get(item.path);
      if (!file) throw new Error('云同步上传文件未在清单中'); expected.delete(item.path);
      const filename = path.join(dataDir,...safeFile(item.path).split('/'));
      let body, stream, transferred = 0;
      const digest = crypto.createHash('sha256');
      if (item.path === 'settings.json' || file.size <= 8 * 1024 * 1024) {
        body = item.path === 'settings.json' ? local.bytes : await fsp.readFile(filename);
        if(body.length!==file.size || hash(body)!==file.sha256) throw new Error('同步期间本地文件已改变，请重试');
      } else {
        stream = fs.createReadStream(filename);
        body = (async function* () {
          for await (const chunk of stream) {
            assertActive(id,epoch,signal); transferred += chunk.length;
            if (transferred > file.size) throw new Error('同步期间本地文件已改变，请重试');
            digest.update(chunk); yield chunk;
          }
        })();
      }
      let response;
      try {
        response = await fetchImpl(directUrl(item.url,id,file,assetUrlPrefix),{method:'PUT',headers:directHeaders(item.headers),body,signal,redirect:'error',...(stream && {duplex:'half'})});
        if (stream && (transferred !== file.size || digest.digest('hex') !== file.sha256)) throw new Error('同步期间本地文件已改变，请重试');
      } finally { stream?.destroy(); }
      if (!response.ok) throw new Error(`素材直连上传失败 (${response.status})`);
      assertActive(id,epoch,signal); sent++; notify({progress:sent/Math.max(1,prepared.uploads.length)});
    }
    // Existing immutable S3 objects may be omitted from uploads by the server.
    const current = await localFiles(); if(current.fingerprint!==local.fingerprint)throw new Error('同步期间本地配置已改变，请重试');
    const committed = await api('/commit',{uploadId:prepared.uploadId},'POST',id,epoch,signal); accept(committed);
    committedSession=true;
    metadata.workspaceUserId=id;metadata.accounts[id]={revision:committed.revision,lastHash:local.fingerprint,lastSyncedAt:now()};save();
    notify({phase:'synced',progress:1,lastSyncedAt:metadata.accounts[id].lastSyncedAt,error:'',conflict:null});
    } finally {
      // Cancel in the original authenticated scope. Never cancel through a new account.
      if(!committedSession && user()===id)await cloudRequest(routePrefix+'/cancel',{uploadId:prepared.uploadId},'POST').catch(()=>{});
    }
  }
  // 先下载到临时目录并校验整份快照，替换前再比较本地指纹，保留下载期间产生的编辑。
  async function restore(snapshot, id, epoch, signal, initialHash) {
    validateFiles(snapshot.files);
    if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision <= 0) throw new Error('云端快照版本无效');
    notify({phase:'downloading',progress:0,error:'',conflict:null});
    const temporary = path.join(dataDir,'.cloud-sync-download-'+crypto.randomBytes(8).toString('hex'));
    await fsp.mkdir(path.join(temporary,'uploads'),{recursive:true}); let total = 0;
    try {
      for (const file of snapshot.files) {
        assertActive(id,epoch,signal);
        const response = await fetchImpl(directUrl(file.url,id,file,assetUrlPrefix),{headers:directHeaders(file.headers),signal,redirect:'error'});
        if(!response.ok || !response.body)throw new Error(`素材直连下载失败 (${response.status})`);
        const declared=response.headers.get('content-length');if(declared && Number(declared)!==file.size)throw new Error('云同步下载长度不符');
        const filename=path.join(temporary,...file.path.split('/'));await fsp.mkdir(path.dirname(filename),{recursive:true});
        const handle=await fsp.open(filename,'wx'),digest=crypto.createHash('sha256');let bytes=0;
        try {for await(const chunk of response.body){assertActive(id,epoch,signal);bytes+=chunk.length;if(bytes>file.size)throw new Error('云同步下载超过声明大小');digest.update(chunk);await handle.writeFile(chunk);}}finally{await handle.close();}
        if(bytes!==file.size || digest.digest('hex')!==file.sha256)throw new Error('云同步素材校验失败');
        total++;notify({progress:total/snapshot.files.length});
      }
      const settings=JSON.parse(await fsp.readFile(path.join(temporary,'settings.json'),'utf8'));
      const current=await localFiles();if(current.fingerprint!==initialHash)throw new Error('下载期间本地配置已改变，请重新选择同步方向');
      assertActive(id,epoch,signal);
      const sameOwner = metadata.workspaceUserId === id;
      const preserveMissing = sameOwner && !settings.configurationExtras &&
        (routePrefix === '/v1/sync' || !!metadata.accounts[id]);
      await applyRestored(settings,temporary,id,epoch,signal,{ preserveMissing });
      const applied=await localFiles();
      const cloudHash=hash(Buffer.from(JSON.stringify(snapshot.files.map(({path,size,sha256})=>({path,size,sha256})).sort((a,b)=>a.path.localeCompare(b.path)))));
      metadata.workspaceUserId=id;
      metadata.accounts[id]={revision:snapshot.revision,lastHash:preserveMissing?cloudHash:applied.fingerprint,lastSyncedAt:now()};
      save();
      notify({phase:'synced',revision:snapshot.revision,progress:1,lastSyncedAt:metadata.accounts[id].lastSyncedAt,error:'',conflict:null});
    } finally { await fsp.rm(temporary,{recursive:true,force:true,maxRetries:10,retryDelay:80}).catch(()=>{}); }
  }
  // 先备份配置与素材，再切换素材目录并应用设置。出错时尝试从备份回退。
  async function applyRestored(settings, temporary, id, epoch, signal, options) {
    const originalSettings=structuredClone(await readSettings());
    const backup=path.join(dataDir,'cloud-sync-backups',new Date(now()).toISOString().replace(/[:.]/g,'-')+'-'+crypto.randomBytes(4).toString('hex'));
    await fsp.mkdir(backup,{recursive:true});
    await fsp.writeFile(path.join(backup,'settings.json'),JSON.stringify(originalSettings,null,2)+'\n',{mode:0o600});
    const uploads=path.join(dataDir,'uploads'),old=path.join(backup,'uploads'),prepared=path.join(temporary,'uploads');let moved=false,newMoved=false,settingsApplied=false;
    try {
      assertActive(id,epoch,signal);
      if(fs.existsSync(uploads)){await fsp.rename(uploads,old);moved=true;}
      await fsp.rename(prepared,uploads);newMoved=true;
      assertActive(id,epoch,signal);
      if(JSON.stringify(cleanConfiguration(await readSettings()))!==JSON.stringify(cleanConfiguration(originalSettings)))throw new Error('恢复期间本地配置已改变，请重新选择同步方向');
      await applySettings(cleanConfiguration(settings), options);settingsApplied=true;
      assertActive(id,epoch,signal);
    } catch(error){
      if(newMoved)await fsp.rename(uploads,path.join(temporary,'rejected-uploads')).catch(()=>{});
      if(moved && !fs.existsSync(uploads))await fsp.rename(old,uploads);
      if(settingsApplied)await applySettings(originalSettings);
      throw error;
    }
    cache.clear();
  }
  async function resetForeign(id,epoch,signal) {
    if(typeof defaultSettings!=='function')throw new Error('当前本地配置属于其他账号，请先恢复此账号云端配置');
    const temporary=path.join(dataDir,'.cloud-sync-download-'+crypto.randomBytes(8).toString('hex'));await fsp.mkdir(path.join(temporary,'uploads'),{recursive:true});
    try{await applyRestored(await defaultSettings(),temporary,id,epoch,signal);metadata.workspaceUserId=id;save();}finally{await fsp.rm(temporary,{recursive:true,force:true}).catch(()=>{});}
  }
  // 以该账号上次同步的修订号和本地指纹为基线，自动同步遇到双端修改时交由用户选择。
  async function run(mode='auto',scheduled=false) {
    const id=identity();if(!id || closed || paused)return getState();
    if(metadataError){try{save();metadataError=null;}catch(error){notify({phase:'error',error:'无法保存本地同步状态，请检查配置目录写入权限',enabled:false});return getState();}}
    if(running)return running;
    const epoch=generation;controller=new AbortController();const signal=controller.signal;
    running=(async()=>{
      try{
        if(ownership){const owned=await ownership.ensurePersonal(id,()=>assertActive(id,epoch,signal));if(owned.replaced&&!owned.restoredFromCopy)delete metadata.accounts[id];metadata.workspaceUserId=id;}
        const remote=await api('/state',undefined,'GET',id,epoch,signal);nextPoll=now()+pollMilliseconds;accept(remote);
        if(!remote.enabled){notify({phase:remote.decidedAt==null?'prompt':'disabled',progress:0,error:'',conflict:null});return getState();}
        if(scheduled&&!localDirty&&now()<nextLocalScan&&remote.revision===metadata.accounts[id]?.revision){notify({phase:'synced',error:'',conflict:null});return getState();}
        let local=await localFiles();assertActive(id,epoch,signal);
        localDirty=false;nextLocalScan=now()+localScanMilliseconds;
        const saved=metadata.accounts[id],foreign=metadata.workspaceUserId && metadata.workspaceUserId!==id;
        if(remote.revision>0 && (mode==='cloud' || !saved || foreign)){
          const snapshot=await api('/snapshot',undefined,'GET',id,epoch,signal);await restore(snapshot,id,epoch,signal,local.fingerprint);
        }else{
          if(foreign){await resetForeign(id,epoch,signal);local=await localFiles();}
          const dirty=!saved || local.fingerprint!==saved.lastHash,advanced=!!saved && remote.revision>saved.revision;
          if(advanced && dirty && mode!=='local'){notify({phase:'conflict',error:'本地与云端配置都有修改，请选择要保留的版本',conflict:{localChanged:true,remoteRevision:remote.revision}});return getState();}
          if(mode==='cloud' || (advanced && !dirty)){
            if(!remote.revision)throw new Error('当前账号还没有云端快照');
            const snapshot=await api('/snapshot',undefined,'GET',id,epoch,signal);await restore(snapshot,id,epoch,signal,local.fingerprint);
          }else if(dirty || mode==='local')await upload(remote,local,id,epoch,signal);
          else notify({phase:'synced',progress:1,error:'',conflict:null});
        }
      }catch(error){if(error.name!=='AbortError' && epoch===generation && user()===id){localDirty=true;if(error.status===409 && (!error.code||error.code==='sync_conflict')){notify({phase:'conflict',error:'云端配置已更新，请重新选择保留本地或云端',conflict:{localChanged:true,remoteRevision:state.revision}});}else notify({phase:'error',error:error.message || '云同步失败，请稍后重试',progress:0,conflict:null});}}
      return getState();
    })().finally(()=>{running=null;controller=null;});return running;
  }
  async function setEnabled(enabled) {
    if(typeof enabled!=='boolean')throw new Error('云同步开关无效');
    const id=identity();if(!id)throw new Error('请先登录');
    const previous=getState();
    generation++;controller?.abort();const epoch=generation;
    notify({enabled,prompt:false,phase:enabled?'checking':'disabled',error:'',conflict:null,progress:0});
    let response;
    try { response=await cloudRequest(routePrefix+'/state',{enabled},'PATCH'); }
    catch(error){if(user()===id && generation===epoch)notify({...previous,phase:previous.prompt?'prompt':'error',error:error.message || '无法保存云同步设置，请重试'});throw error;}
    if(user()!==id || generation!==epoch)return getState();accept(response);nextPoll=0;
    if(running)await running;
    if(!enabled&&ownership){const owned=await ownership.ensurePersonal(id,()=>assertActive(id,epoch));if(owned.replaced&&!owned.restoredFromCopy)delete metadata.accounts[id];metadata.workspaceUserId=id;}
    if(enabled)return run();return getState();
  }
  function start() {
    if(timer || closed)return;
    void run();timer=setInterval(()=>{
      if(paused || closed)return;
      const before=accountId;identity();
      if(accountId && running && !preferenceFlight && now()>=nextPoll){
        const id=accountId,epoch=generation;nextPoll=now()+pollMilliseconds;diagnostics.stateRequests++;
        preferenceFlight=cloudRequest(routePrefix+'/state',undefined,'GET',controller?.signal).then(remote=>{
          if(closed || generation!==epoch || user()!==id)return;
          if(!remote.enabled){generation++;controller?.abort();accept(remote);notify({phase:remote.decidedAt==null?'prompt':'disabled',error:'',progress:0,conflict:null});}
        }).catch(error=>{if(error.status===403&&generation===epoch&&user()===id){generation++;controller?.abort();notify({phase:'disabled',enabled:false,error:error.message||'同步权限已停用',progress:0,conflict:null});}}).finally(()=>{preferenceFlight=null;});
      }
      if(accountId && !running && (before!==accountId || now()>=nextPoll))void run('auto',true);
    },intervalMilliseconds);timer.unref?.();
  }
  async function settle(){paused=true;generation++;controller?.abort();await Promise.allSettled([running,preferenceFlight].filter(Boolean));return getState();}
  function resume(){if(closed||!paused)return;paused=false;nextPoll=0;void run();}
  function markDirty(){localDirty=true;nextPoll=Math.min(nextPoll,now()+intervalMilliseconds);}
  // Declare who owns the configuration currently on disk. The workspace context swaps
  // personal and workspace files under a paused engine; without this the next automatic
  // run would treat the swapped files as local edits of the previous owner and upload them.
  // keepBaseline=false means the local files are not a descendant of this owner's last sync,
  // so an existing cloud snapshot is restored instead of being overwritten.
  function adoptLocal(owner,{keepBaseline=true}={}){
    if(typeof owner!=='string'||!owner)throw new Error('同步身份无效');
    if(!paused&&running)throw new Error('同步进行中，不能切换本地配置归属');
    metadata.workspaceUserId=owner;if(!keepBaseline)delete metadata.accounts[owner];
    save();cache.clear();localDirty=true;nextLocalScan=0;
  }
  async function pause(){paused=true;generation++;controller?.abort();await Promise.allSettled([running,preferenceFlight].filter(Boolean));return getState();}
  function close(){if(closing)return closing;closed=true;if(timer)clearInterval(timer);timer=null;closing=settle();return closing;}
  // Explicit syncs (manual button, flush before leaving a workspace or signing out) must include
  // edits made after an in-flight automatic run started, so wait for it and run a fresh pass.
  // A restore reports 'synced' before its temp cleanup finishes, which used to return the old run.
  const syncNow=async()=>{if(running)await running.catch(()=>{});return run();};
  return {getState,start,close,settle,pause,resume,markDirty,getDiagnostics:()=>({...diagnostics,running:!!running}),ownership,adoptLocal,isPaused:()=>paused,setEnabled,accountChanged:()=>identity(),syncNow,useCloud:async()=>{if(running)await running;return run('cloud');},useLocal:async()=>{if(running)await running;return run('local');}};
}
module.exports={createCloudSync,cleanConfiguration,safeFile,validateFiles,directUrl};
