const fs = process.versions.electron ? require('original-fs') : require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { createCloudSync } = require('./cloud-sync.cjs');
const { createLocalWorkCopy } = require('./local-work-copy.cjs');

// Local data model
// - settings.json + uploads/ always hold exactly one configuration: the signed-in account's
//   personal configuration, the active workspace configuration, or defaults (signed out from
//   a workspace).
// - workspace-local-backups/<user>: personal configuration captured when entering a workspace;
//   restored when leaving it. It is only refreshed while the local files are personal.
// - workspace-local-cache/<user>: workspace files captured on sign-out/account switch (and on
//   leave as a safety copy). workspace.json records which workspace they belong to.
// - workspace-context.json accounts[user].workspaceId is non-null while the local files (or the
//   pending sign-out state) belong to that workspace, so personal sync stays paused.
function createWorkspaceContext({dataDir,clientVersion,getAccount,cloudRequest,readSettings,applySettings,defaultSettings,personalSync,onState=()=>{},onScopeChange,fetchImpl=fetch,now=Date.now}) {
  fs.mkdirSync(dataDir,{recursive:true});
  const metadataPath=path.join(dataDir,'workspace-context.json');
  let metadata={schemaVersion:1,workspaceId:null,userId:null,restoreWorkspaceOnLogin:false,accounts:{}};
  try { const saved=JSON.parse(fs.readFileSync(metadataPath,'utf8'));if(saved.schemaVersion===1)metadata={...metadata,...saved,accounts:saved.accounts||{}}; } catch {}
  let workspace=null,eligible=false,accountId=null,activeId=null,busy=false,closed=false,timer=null,identityEpoch=0,refreshFlight=null,error='',workspaceSync=null;
  let queue=Promise.resolve();
  const ownership=createLocalWorkCopy({dataDir,readSettings,applySettings,defaultSettings,now,onScopeChange});
  const blank=()=>({eligible,workspace:workspace?structuredClone(workspace):null,active:!!activeId,phase:busy?'switching':error?'error':workspace?.syncEnabled===false?'paused':workspace?'active':'idle',error,sync:workspaceSync?.getState?.()||null,localRecovery:ownership.getScope().quarantines,localBackup:localBackup(),...getLocalScope()});
  function getLocalScope(){const scope=ownership.getScope();return {userId:scope.userId,workspaceId:scope.workspaceId,generation:scope.generation,switching:busy||scope.switching};}
  function localBackup(){const id=user()?.id;if(!id)return null;try{const marker=JSON.parse(fs.readFileSync(path.join(dataDir,'workspace-local-cache',safeUserId(id),'workspace.json'),'utf8'));if(marker.userId===id)return {...marker,path:path.join(dataDir,'workspace-local-cache',id)};}catch{}return null;}
  let state=blank();
  const notify=()=>{state=blank();try{onState();}catch{}};
  const getState=()=>structuredClone(state);
  function user(){return getAccount()?.user||null;}
  const message=(failure,fallback)=>failure instanceof Error&&failure.message?failure.message:fallback;
  function safeUserId(id){if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(id))throw new Error('账号标识无效');return id;}
  const backupRoot=id=>path.join(dataDir,'workspace-local-backups',safeUserId(id));
  const workspaceCache=id=>path.join(dataDir,'workspace-local-cache',safeUserId(id));
  const emptySource=path.join(dataDir,'workspace-empty');
  const syncIdentity=id=>'workspace_'+id;
  const userContext=id=>metadata.accounts?.[id]||(metadata.userId===id?{workspaceId:metadata.workspaceId,restoreWorkspaceOnLogin:metadata.restoreWorkspaceOnLogin}:null)||{workspaceId:null,restoreWorkspaceOnLogin:false};
  // Serialises every operation that swaps local files or membership state. Inner helpers never
  // take the lock themselves, so nested calls cannot deadlock.
  function exclusive(task){const result=queue.then(task,task);queue=result.catch(()=>{});return result;}
  function saveMetadata(workspaceId,userId,restoreWorkspaceOnLogin=false){
    const accounts={...(metadata.accounts||{})};
    if(userId)accounts[userId]={workspaceId,restoreWorkspaceOnLogin};
    const temp=metadataPath+'.tmp-'+crypto.randomBytes(5).toString('hex');
    try{fs.writeFileSync(temp,JSON.stringify({schemaVersion:1,workspaceId,userId,restoreWorkspaceOnLogin,accounts,updatedAt:now()},null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,metadataPath);}
    finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
    metadata={schemaVersion:1,workspaceId,userId,restoreWorkspaceOnLogin,accounts};
  }
  async function copyTree(source,destination){
    let entries;try{entries=await fsp.readdir(source,{withFileTypes:true});}catch(error){if(error.code==='ENOENT')return;throw error;}
    await fsp.mkdir(destination,{recursive:true});
    for(const entry of entries){
      const from=path.join(source,entry.name),to=path.join(destination,entry.name),info=await fsp.lstat(from);
      if(info.isSymbolicLink())throw new Error('工作空间配置不能复制目录链接');
      if(info.isDirectory())await copyTree(from,to);else if(info.isFile())await fsp.copyFile(from,to);
    }
  }
  async function saveSnapshot(target,marker){
    const temporary=target+'.tmp-'+crypto.randomBytes(5).toString('hex');
    await fsp.rm(temporary,{recursive:true,force:true});await fsp.mkdir(path.join(temporary,'uploads'),{recursive:true});
    try{
      const snapshot = await readSettings();
      const settingsFile = path.join(dataDir,'settings.json');
      const original = await fsp.readFile(settingsFile,'utf8').catch(issue => {
        if(issue.code!=='ENOENT')throw issue;
        return null;
      });
      let bytes = JSON.stringify(snapshot,null,2)+'\n';
      try { if(original && JSON.stringify(JSON.parse(original)) === JSON.stringify(snapshot)) bytes = original; }
      catch { /* The live snapshot remains the recoverable configuration. */ }
      await fsp.writeFile(path.join(temporary,'settings.json'),bytes,{mode:0o600});
      await copyTree(path.join(dataDir,'uploads'),path.join(temporary,'uploads'));
      if(marker)await fsp.writeFile(path.join(temporary,'workspace.json'),JSON.stringify(marker)+'\n',{mode:0o600});
      const previous=target+'.previous-'+crypto.randomBytes(4).toString('hex');
      if(fs.existsSync(target))await fsp.rename(target,previous);
      try{await fsp.rename(temporary,target);}catch(error){if(fs.existsSync(previous))await fsp.rename(previous,target);throw error;}
      // Previous snapshots may contain unsynced personal/team edits. Keep the versioned
      // sibling rather than silently discarding it when refreshing a backup.
      return target;
    }catch(error){await fsp.rm(temporary,{recursive:true,force:true});throw error;}
  }
  const savePersonalBackup=id=>saveSnapshot(backupRoot(id));
  const saveWorkspaceCache=(id,workspaceId)=>saveSnapshot(workspaceCache(id),{userId:id,workspaceId,savedAt:now()});
  function cachedWorkspaceId(id){
    if(!fs.existsSync(path.join(workspaceCache(id),'settings.json')))return null;
    try{const marker=JSON.parse(fs.readFileSync(path.join(workspaceCache(id),'workspace.json'),'utf8'));if(marker.userId===id&&typeof marker.workspaceId==='string')return marker.workspaceId;}catch{}
    return null;
  }
  // Replace uploads/ with source/uploads while keeping the old directory until settings apply.
  async function applySnapshot(settings,source){return ownership.withReplacement(async()=>{
    const live=path.join(dataDir,'uploads'),temporary=path.join(dataDir,'.workspace-uploads-'+crypto.randomBytes(6).toString('hex')),old=path.join(dataDir,'.workspace-old-uploads-'+crypto.randomBytes(6).toString('hex'));
    await fsp.mkdir(temporary,{recursive:true});
    try{await copyTree(path.join(source,'uploads'),temporary);}catch(error){await fsp.rm(temporary,{recursive:true,force:true});throw error;}
    let moved=false,newInstalled=false;
    const rollback=async()=>{
      if(newInstalled)await fsp.rename(live,temporary);
      if(moved)await fsp.rename(old,live);
      await fsp.rm(temporary,{recursive:true,force:true});
    };
    try{if(fs.existsSync(live)){await fsp.rename(live,old);moved=true;}await fsp.rename(temporary,live);newInstalled=true;}
    catch(error){await rollback().catch(()=>{});throw error;}
    try{await applySettings(settings);}
    catch(error){await rollback().catch(()=>{});throw error;}
    if(moved)await fsp.rm(old,{recursive:true,force:true,maxRetries:5,retryDelay:50}).catch(()=>{});
  });}
  const resetToDefaults=async()=>applySnapshot(await defaultSettings(),emptySource);
  async function restoreSnapshot(source){await applySnapshot(JSON.parse(await fsp.readFile(path.join(source,'settings.json'),'utf8')),source);}
  async function restorePersonalLocal(id){
    if(!fs.existsSync(path.join(backupRoot(id),'settings.json'))){await resetToDefaults();return false;}
    await restoreSnapshot(backupRoot(id));return true;
  }
  // After personal files are back on disk, tell the personal engine they are its own. A restored
  // backup keeps the last-sync baseline so the normal rules apply (download newer cloud edits,
  // upload unsynced local edits, or ask on a real conflict). Without a backup the defaults on disk
  // must never be uploaded over the personal cloud snapshot, so the baseline is dropped.
  function adoptPersonal(id,restoredFromBackup){personalSync.adoptLocal?.(id,{keepBaseline:restoredFromBackup});}
  workspaceSync=createCloudSync({
    dataDir,clientVersion,getAccount:()=>activeId&&accountId===user()?.id&&workspace?.syncEnabled!==false?{user:{id:syncIdentity(activeId)}}:null,
    cloudRequest,readSettings,applySettings,defaultSettings,onState:notify,fetchImpl,now,
    routePrefix:'/v1/workspace/sync',metadataFilename:'workspace-sync-state.json',
    assetUrlPrefix:(_userId,file)=>`/fluentstudio/workspaces/${encodeURIComponent(activeId)}/config-sync/v1/assets/${file.sha256}/`,
  });
  // Swap local files from personal (or another workspace) to `remote` for user id.
  async function enterWorkspace(remote,id,{personalCaptured=false}={}){
    await personalSync.pause();await workspaceSync.pause();
    if(activeId&&activeId!==remote.id)await leaveLocal({leavePersonalRunning:false});
    const context=userContext(id);
    // Only personal files may refresh the personal backup; pending sign-out or restart state
    // already has an unrestored backup that must be kept.
    if(!context.workspaceId){await ownership.ensurePersonal(id,()=>{if(user()?.id!==id)throw new Error('账号已切换，请重试');});if(!personalCaptured)await savePersonalBackup(id);}
    let keepBaseline=false;
    if(context.workspaceId===remote.id&&!context.restoreWorkspaceOnLogin&&ownership.same({userId:id,workspaceId:remote.id}))keepBaseline=true;
    else if(context.restoreWorkspaceOnLogin&&cachedWorkspaceId(id)===remote.id){await restoreSnapshot(workspaceCache(id));keepBaseline=true;}
    else if(!ownership.same({userId:id,workspaceId:null})){await ownership.ensurePersonal(id,()=>{if(user()?.id!==id)throw new Error('账号已切换，请重试');});}
    activeId=remote.id;accountId=id;workspace=remote;
    ownership.setScope(id,remote.id);
    // Without a baseline the first sync downloads the workspace snapshot, or seeds an empty new
    // workspace with the current files; it never merges personal files into a shared space.
    workspaceSync.adoptLocal(syncIdentity(remote.id),{keepBaseline});
    saveMetadata(remote.id,id,false);workspaceSync.accountChanged();
  }
  async function activate(remote,id,options){
    busy=true;error='';notify();
    try{
      await enterWorkspace(remote,id,options);
      if(workspace?.syncEnabled!==false){workspaceSync.resume();await workspaceSync.syncNow();}
      else await workspaceSync.pause();
      return getState();
    }catch(failure){
      error=message(failure,'无法切换工作空间');
      if(!activeId&&!userContext(id).workspaceId)personalSync.resume();
      throw failure;
    }finally{busy=false;notify();}
  }
  // 切换磁盘内容前暂停两个同步引擎。只有仍登录原账号时才恢复其个人备份。
  async function leaveLocal({leavePersonalRunning=true,cache=true}={}){
    const oldId=activeId,oldUser=accountId;
    if(!oldId)return;
    await workspaceSync.pause();await personalSync.pause();
    if(cache&&oldUser)await saveWorkspaceCache(oldUser,oldId);
    const current=user()?.id||null,sameUser=!!oldUser&&current===oldUser;
    const restored=sameUser?await restorePersonalLocal(oldUser):(await resetToDefaults(),false);
    activeId=null;workspace=null;accountId=current;saveMetadata(null,current);workspaceSync.accountChanged();
    ownership.setScope(current,null);
    if(sameUser)adoptPersonal(oldUser,restored);
    if(leavePersonalRunning)personalSync.resume();
  }
  async function deactivate(options){
    if(!activeId)return getState();
    busy=true;error='';notify();
    try{await leaveLocal(options);return getState();}
    catch(failure){error=message(failure,'无法恢复个人配置');throw failure;}
    finally{busy=false;notify();}
  }
  // Sign-out or account switch while a workspace is active: keep its files privately, leave
  // defaults on disk and remember to restore the cache on the next sign-in.
  async function suspendWorkspace(){
    const oldId=activeId,oldUser=accountId;
    if(!oldId)return;
    await workspaceSync.pause();await personalSync.pause();
    if(oldUser){await saveWorkspaceCache(oldUser,oldId);saveMetadata(oldId,oldUser,true);}
    await resetToDefaults();
    ownership.setScope(null,null);
    activeId=null;workspace=null;workspaceSync.accountChanged();
  }
  async function refreshNow({startup=false}={}){
    if(closed)return getState();
    const current=user(),refreshIdentity=identityEpoch;
    if(!current){
      if(activeId){busy=true;notify();try{await suspendWorkspace();}finally{busy=false;}accountId=null;}
      else{accountId=null;workspace=null;eligible=false;await personalSync.pause();workspaceSync.accountChanged();}
      notify();return getState();
    }
    if(accountId&&accountId!==current.id&&activeId){busy=true;notify();try{await suspendWorkspace();}finally{busy=false;}}
    if(refreshIdentity!==identityEpoch||user()?.id!==current.id)return getState();
    accountId=current.id;
    try{
      // Ownership is local and must be settled even when cloud sync is disabled or offline.
      const contextBefore=userContext(current.id);
      if(!activeId&&!contextBefore.workspaceId&&!ownership.same({userId:current.id,workspaceId:null})){await personalSync.pause();const owned=await ownership.ensurePersonal(current.id,()=>{if(refreshIdentity!==identityEpoch||user()?.id!==current.id)throw new Error('账号已切换，请重试');});personalSync.adoptLocal?.(current.id,{keepBaseline:!!owned.restoredFromCopy});}
      const remote=await cloudRequest('/v1/workspace/state',undefined,'GET');
      if(refreshIdentity!==identityEpoch||user()?.id!==current.id)return getState();
      eligible=!!remote.eligible;
      const next=remote.workspace||null;
      if(next){
        if(activeId!==next.id)await activate(next,current.id);
        else{
          workspace=next;await personalSync.pause();
          if(next.syncEnabled!==false){workspaceSync.resume();if(startup||workspaceSync.getState().phase==='idle')await workspaceSync.syncNow();}
          else await workspaceSync.pause();
        }
      }else{
        const context=userContext(current.id);
        if(!activeId&&context.workspaceId){
          // Membership ended while signed out or while the client was closed: the local files are
          // defaults (sign-out) or that workspace's files (restart). Restore the personal backup.
          activeId=context.workspaceId;accountId=current.id;workspaceSync.accountChanged();
          await deactivate({cache:!context.restoreWorkspaceOnLogin});
        }else if(activeId)await deactivate();
        workspace=null;personalSync.resume();workspaceSync.accountChanged();
      }
      error='';
    }catch(failure){
      error=message(failure,'读取工作空间失败');
      // Never let personal sync run over files that may still belong to a workspace.
      if(activeId||userContext(current.id).workspaceId)await personalSync.pause();else personalSync.resume();
    }
    notify();return getState();
  }
  function refresh(options={}){
    if(closed)return Promise.resolve(getState());
    if(refreshFlight)return refreshFlight;
    refreshFlight=exclusive(()=>refreshNow(options)).finally(()=>{refreshFlight=null;});
    return refreshFlight;
  }
  // 启用个人同步时须先完成同步。创建或加入空间前保存本地备份，供离开时恢复个人配置。
  async function enterRemote(action,route,payload){
    const id=user()?.id;if(!id)throw new Error('请先登录');
    if(activeId||userContext(id).workspaceId)throw new Error('请先退出当前工作空间，或等待工作空间状态恢复后再试。');
    await personalSync.pause();
    const owned=await ownership.ensurePersonal(id,()=>{if(user()?.id!==id)throw new Error('账号已切换，请重试');});
    personalSync.adoptLocal?.(id,{keepBaseline:!owned.replaced||!!owned.restoredFromCopy});personalSync.resume();
    const personal=personalSync.getState();
    if(personal.enabled){const flushed=await personalSync.syncNow();if(flushed.phase!=='synced')throw new Error(flushed.error||'个人云同步尚未完成。请先解决个人同步冲突或网络问题，再加入工作空间。');}
    await personalSync.pause();
    const capturedGeneration=ownership.getScope().generation,capturedChanges=ownership.getScope().contentGeneration;
    try{await savePersonalBackup(id);}catch(failure){personalSync.resume();throw failure;}
    if(user()?.id!==id||!ownership.same({userId:id,workspaceId:null})||ownership.getScope().generation!==capturedGeneration||ownership.getScope().contentGeneration!==capturedChanges)throw new Error('账号或本地工作副本已改变，请重试');
    let result;
    try{result=await cloudRequest(route[0],payload,route[1]);}
    catch(failure){personalSync.resume();throw failure;}
    let remote=null;try{remote=await cloudRequest('/v1/workspace/state',undefined,'GET');}catch{}
    if(remote?.workspace&&user()?.id===id){eligible=!!remote.eligible;await activate(remote.workspace,id,{personalCaptured:true});}
    else await refreshNow();
    return result;
  }
  // 启用同步的工作空间须先提交最新配置，再退出或解散，以免丢失空间内的编辑。
  async function leaveRemote(action,{localBackup=false}={}){
    if(!workspace||!activeId)throw new Error('当前未加入工作空间');
    if(workspace.syncEnabled!==false){
      const flushed=await workspaceSync.syncNow();
      if(flushed.phase!=='synced'||flushed.revision<1){
        if(!localBackup)throw new Error((flushed.error||'工作空间配置尚未同步完成')+'。可选择“保留本地备份并退出”，备份可在本机恢复。');
        await saveWorkspaceCache(accountId,activeId);
      }
    }
    if(action==='workspace-leave')await cloudRequest('/v1/workspace/leave',{},'POST');
    else await cloudRequest('/v1/workspace',{confirm:true},'DELETE');
    return deactivate();
  }
  async function invoke(action,payload={}){
    if(!user())throw new Error('请先登录');
    const routes={
      'workspace-verification-code':['/v1/workspace/verification-code','POST'],
      'workspace-create':['/v1/workspace/create','POST'],
      'workspace-join':['/v1/workspace/join','POST'],
      'workspace-settings':['/v1/workspace/settings','PATCH'],
      'workspace-share-link':['/v1/workspace/share-link','POST'],
      'workspace-member':['/v1/workspace/members/'+encodeURIComponent(payload?.userId||''),'PATCH'],
    };
    if(action==='workspace-state')return refresh();
    if(action==='workspace-sync-now')return workspaceSync.syncNow();
    if(action==='workspace-use-cloud')return workspaceSync.useCloud();
    if(action==='workspace-use-local')return workspaceSync.useLocal();
    if(action==='workspace-leave'||action==='workspace-disband')return exclusive(()=>leaveRemote(action,payload));
    if(action==='local-work-copy-import')return exclusive(async()=>{
      const id=user()?.id;if(activeId||userContext(id).workspaceId)throw new Error('请先退出工作空间，再导入隔离备份');
      await personalSync.pause();
      try{await ownership.ensurePersonal(id);await ownership.importQuarantine(id,payload.id,()=>{if(user()?.id!==id)throw new Error('账号已切换，请重试');});personalSync.adoptLocal?.(id,{keepBaseline:true});personalSync.markDirty?.();return getState();}
      finally{personalSync.resume();notify();}
    });
    if(action==='workspace-restore-backup')return exclusive(async()=>{
      const id=user()?.id,backup=localBackup();
      if(!id||!activeId||backup?.workspaceId!==activeId)throw new Error('只能在原账号的同一工作空间恢复这份本地备份');
      await workspaceSync.pause();busy=true;notify();
      try{await ownership.snapshotCurrent();await restoreSnapshot(workspaceCache(id));workspaceSync.markDirty();return getState();}
      finally{busy=false;workspaceSync.resume();notify();}
    });
    const route=routes[action];if(!route)throw new Error('未知工作空间操作');
    if(action==='workspace-create'||action==='workspace-join')return exclusive(async()=>{busy=true;notify();try{return await enterRemote(action,route,payload);}finally{busy=false;notify();}});
    if(action==='workspace-share-link'){
      const synced=workspaceSync.getState();
      if(!workspace?.syncReady||synced.phase!=='synced'||synced.revision<1)throw new Error('空间配置尚未完成首次同步，请稍后再生成分享链接');
    }
    const result=await cloudRequest(route[0],action==='workspace-member'?{role:payload.role,syncEnabled:payload.syncEnabled}:payload,route[1]);
    if(action!=='workspace-share-link'&&action!=='workspace-verification-code')await refresh();
    return result;
  }
  function start(){if(timer||closed)return;void refresh({startup:true});timer=setInterval(()=>{if(!closed&&!busy&&!refreshFlight)void refresh();},10000);timer.unref?.();workspaceSync.start();}
  async function close(){if(closed)return;await workspaceSync.syncNow().catch(()=>{});closed=true;if(timer)clearInterval(timer);timer=null;await workspaceSync.close();}
  async function accountChanged(){
    identityEpoch++;
    workspaceSync.accountChanged();
    const pending=refreshFlight;
    if(pending)await pending.catch(()=>{});
    return refresh();
  }
  async function prepareLogout(){
    return exclusive(async()=>{
      if(!activeId||!accountId){await personalSync.pause();return getState();}
      busy=true;error='';notify();
      try{
        if(workspace?.syncEnabled!==false){const flushed=await workspaceSync.syncNow().catch(failure=>({phase:'error',error:message(failure,'')}));if(flushed.phase!=='synced')error=flushed.error||'空间同步失败；已保留本地副本。';}
        await suspendWorkspace();accountId=null;return getState();
      }finally{busy=false;notify();}
    });
  }
  // Re-run the context decision instead of resuming a specific engine (e.g. after an updater
  // aborted quitting): personal sync must stay paused while workspace files are on disk.
  function resumeSync(){if(closed||busy||refreshFlight)return;void refresh().catch(()=>{});}
  // 配置包操作与工作空间切换共用队列，操作结束后只恢复进入时未暂停的引擎。
  function withConfigurationPackage(task) {
    return exclusive(async () => {
      const engines = [personalSync, workspaceSync].filter(engine => !engine.isPaused());
      try {
        await Promise.all(engines.map(engine => engine.pause()));
        return await task();
      } finally {
        for (const engine of engines) engine.resume();
      }
    });
  }
  return {getState,getLocalScope,start,refresh,accountChanged,prepareLogout,invoke,close,workspaceSync,resumeSync,withConfigurationPackage,markDirty(){ownership.markChanged();personalSync.markDirty?.();workspaceSync.markDirty?.();},async settle(){await workspaceSync.settle();},resume(){workspaceSync.resume();}};
}
module.exports={createWorkspaceContext};
