import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root=path.resolve('.');

test('workspace manual sync is allowed through preload and dispatched by the desktop IPC handler',async()=>{
  const calls=[];let desktop;
  const source=fs.readFileSync(path.join(root,'electron/preload.cjs'),'utf8');
  vm.runInNewContext(source,{
    require(name){
      assert.equal(name,'electron');
      return {
        contextBridge:{exposeInMainWorld(name,value){assert.equal(name,'desktop');desktop=value;}},
        ipcRenderer:{invoke(...args){calls.push(args);return Promise.resolve({phase:'synced',revision:2});},on(){},removeListener(){}},
      };
    },
  },{filename:'electron/preload.cjs'});
  assert.deepEqual(await desktop.invoke('workspace-sync-now'),{phase:'synced',revision:2});
  assert.deepEqual(calls,[['desktop','workspace-sync-now',undefined]]);
  const main=fs.readFileSync(path.join(root,'electron/main.cjs'),'utf8');
  assert.match(main,/case ['"]workspace-sync-now['"]:/);
  assert.match(main,/return workspaceContext\.invoke\(action,payload\)/);
});

test('preload still rejects desktop actions outside its explicit allowlist',async()=>{
  let desktop;
  vm.runInNewContext(fs.readFileSync(path.join(root,'electron/preload.cjs'),'utf8'),{
    require:()=>({contextBridge:{exposeInMainWorld(_name,value){desktop=value;}},ipcRenderer:{invoke(){assert.fail('unknown actions must not reach IPC');},on(){},removeListener(){}}}),
  });
  await assert.rejects(desktop.invoke('workspace-sync-drop-database'),/Unsupported action/);
});
