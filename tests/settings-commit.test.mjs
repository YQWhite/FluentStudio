import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.mjs';
import { defaults, merge, validateSettings } from '../shared/model.mjs';
import { captureLayout } from '../shared/layout-library.mjs';
import { createSettingsValidation } from '../server/settings-validation.mjs';

test('only committed immutable branches skip revalidation; new JSON and cross-field references remain validated',()=>{
  const validator=createSettingsValidation();
  let settings=structuredClone(defaults);settings.schemaVersion=2;
  settings.layoutLibrary={version:2,activeId:'layout-one',items:['one','two'].map(id=>({id:'layout-'+id,name:id,configuration:captureLayout(settings),createdAt:1,updatedAt:1}))};
  settings=validator.remember(validator.validate(settings));
  const previous=settings,counts=validator.diagnostics();
  const next=validator.validate(validator.capture(merge(settings,{broadcast:{title:'A title'}}),settings));
  assert.equal(next.tournaments,previous.tournaments);assert.equal(next.layoutLibrary.items[1],previous.layoutLibrary.items[1]);
  assert.equal(validator.diagnostics().sections.tournaments,counts.sections.tournaments);
  assert.throws(()=>{previous.layoutLibrary.items[1].name='changed';},TypeError);
  const incoming=structuredClone(next);incoming.tournaments.items=[{id:'invalid/id'}];assert.throws(()=>validator.validate(incoming));
  const bad=structuredClone(next);bad.layoutLibrary.items[1].configuration.matchRules.bestOf=17;assert.throws(()=>validator.validate(bad));
  const duplicate={...next,layoutLibrary:{...next.layoutLibrary,items:[previous.layoutLibrary.items[0],previous.layoutLibrary.items[0]]}};assert.throws(()=>validator.validate(duplicate));
  // Even a reused trusted item may not bypass legacy layout format restrictions.
  assert.throws(()=>validator.validate({...next,layoutLibrary:{...next.layoutLibrary,version:1}}));
  validateSettings(next);
});
test('one HTTP settings commit validates once and a failed disk rename never advances memory or notifies sync',async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'fluent-settings-commit-'));let changed=0;
  const service=await startServer({port:0,dataDir:directory,onConfigurationChanged:()=>changed++});
  t.after(async()=>{await service.close();assert.equal(path.dirname(directory),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('fluent-settings-commit-'));fs.rmSync(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
  const patch=body=>fetch('http://127.0.0.1:'+service.port+'/api/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const before=service.readConfigurationDiagnostics().passes;const saved=await patch({event:'Saved event'});assert.equal(saved.status,200);await saved.arrayBuffer();assert.equal(service.readConfigurationDiagnostics().passes,before+1);
  const filtered=await patch({unrecognizedRoot:{token:'not-config'},_observerConfigOwner:'other-account'});assert.equal(filtered.status,200);await filtered.arrayBuffer();assert.equal(service.getSettings().unrecognizedRoot,undefined);assert.equal(service.getSettings()._observerConfigOwner,undefined);
  const file=path.join(directory,'settings.json'),bytes=fs.readFileSync(file),old=service.getSettings(),notifications=changed,original=fs.renameSync;
  fs.renameSync=(from,to)=>{if(path.resolve(to)===file)throw new Error('Disk commit fixture');return original(from,to);};
  try{const rejected=await patch({event:'Must not be confirmed'});assert.equal(rejected.status,400);await rejected.arrayBuffer();}
  finally{fs.renameSync=original;}
  assert.equal(service.getSettings(),old);assert.equal(changed,notifications);assert.deepEqual(fs.readFileSync(file),bytes);assert.equal(fs.readdirSync(directory).some(name=>name.startsWith('settings.json.')&&name.endsWith('.tmp')),false);
});
