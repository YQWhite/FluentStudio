import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {createVersionNotice} = require('../electron/whats-new.cjs');
function fixture(run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),'fluent-whats-new-'));
  try { return run(dataDir); }
  finally {
    assert.equal(path.dirname(dataDir),os.tmpdir());
    assert.ok(path.basename(dataDir).startsWith('fluent-whats-new-'));
    fs.rmSync(dataDir,{recursive:true,force:true});
  }
}
const options = dataDir => ({currentVersion:'2.5.2',dataDir,notes:'本次更新\n• 专业版与开发者版开放全部画布功能。'});
test('a fresh installation establishes a baseline without displaying update notes or starting usage',()=>fixture(dataDir=>{
  const notice=createVersionNotice(options(dataDir));assert.equal(notice.getState().visible,false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir,'version-history.json'),'utf8')).currentVersion,'2.5.2');
  assert.equal(createVersionNotice(options(dataDir)).getState().visible,false);
}));
test('a confirmed update with no old history persists one notice until dismissed and never repeats for the same version',()=>fixture(dataDir=>{
  const notice=createVersionNotice({...options(dataDir),updated:true});assert.equal(notice.getState().visible,true);
  assert.equal(createVersionNotice(options(dataDir)).getState().visible,true);
  notice.dismiss();assert.equal(notice.getState().visible,false);
  assert.equal(createVersionNotice({...options(dataDir),updated:true}).getState().visible,false);
}));
test('later versions show their own notes once, while downgrades never masquerade as upgrades',()=>fixture(dataDir=>{
  createVersionNotice({...options(dataDir),currentVersion:'2.5.1'});
  const current=createVersionNotice(options(dataDir));assert.equal(current.getState().visible,true);current.dismiss();
  assert.equal(createVersionNotice({...options(dataDir),currentVersion:'2.5.1'}).getState().visible,false);
  const next=createVersionNotice({...options(dataDir),currentVersion:'2.6.0'});assert.equal(next.getState().visible,true);next.dismiss();
  assert.equal(createVersionNotice({...options(dataDir),currentVersion:'2.6.0'}).getState().visible,false);
}));
test('manual install metadata can identify an upgrade without opening notes on a fresh install',()=>fixture(dataDir=>{
  const notice=createVersionNotice({...options(dataDir),previousVersion:'2.5.1'});assert.equal(notice.getState().visible,true);
  notice.dismiss();assert.equal(createVersionNotice({...options(dataDir),previousVersion:'2.5.1'}).getState().visible,false);
}));
test('empty notes stay hidden, malformed history is retained, and UI text never executes',()=>fixture(dataDir=>{
  const filename=path.join(dataDir,'version-history.json');fs.writeFileSync(filename,'{broken');
  const notice=createVersionNotice({...options(dataDir),updated:true,notes:'<script>anything</script>'});assert.equal(notice.getState().notes,'<script>anything</script>');
  assert.ok(fs.readdirSync(dataDir).some(name=>name.startsWith('version-history.json.invalid-')));
  assert.equal(createVersionNotice({...options(dataDir),currentVersion:'2.6.0',updated:true,notes:'  '}).getState().visible,false);
  assert.throws(()=>createVersionNotice({...options(dataDir),currentVersion:'2.5.2-beta'}),/版本号/);
}));
