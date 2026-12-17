/**
 * Offline source overlay for one specific FluentStudio version.
 * Use --check for a read-only inspection of a pristine checkout or a verified V1 checkout.
 */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const pkg=path.dirname(fileURLToPath(import.meta.url));
const obs='server/observer/', ck='observer-assets/models/checkpoints/';
const original=obs+'kill-predictor.mjs', backup=obs+'fluent-base.mjs';
const model=ck+'yuzi_dual_112_192.json';
const legacy=[backup,...['yuzi-items','yuzi-engagement','yuzi-dual'].map(n=>obs+'models/'+n+'.mjs'),model];
const extra=[obs+'fluent-camera.mjs',obs+'models/yuzi-camera.mjs'];
const additions=[...legacy,...extra];
const v1=obs+'dual-v1.mjs';
const sum=b=>createHash('sha256').update(b).digest('hex');
const lf=b=>Buffer.from(b.toString('utf8').replaceAll('\r\n','\n'),'utf8');
const read=rel=>fs.readFileSync(path.join(pkg,rel));
const {hashes}=JSON.parse(read('evaluation/runtime-lock.json'));

function main(){
  const [mode,where,...others]=process.argv.slice(2);
  if(!['--check','--apply','--upgrade','--verify','--restore','--downgrade'].includes(mode)||!where||others.length)
    throw Error('Usage: node integrate.mjs --check|--apply|--upgrade|--verify|--restore|--downgrade <FluentStudio source root>');
  const root=fs.realpathSync(where);
  if(root===fs.realpathSync(pkg))throw Error('Expected FluentStudio source, not this package');
  const target=rel=>{
    const parts=rel.split('/');
    assert.ok(!parts.some(p=>!p||p==='.'||p==='..'||p.includes('\\')));
    let name=root;
    for(const [i,p] of parts.entries()){
      name=path.join(name,p);
      const st=fs.lstatSync(name,{throwIfNoEntry:false});
      if(i<parts.length-1){
        assert.ok(st?.isDirectory()&&!st.isSymbolicLink(),'Missing or linked directory '+name);
      }else if(st)assert.ok(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1,'Unsafe destination '+name);
    }
    return name;
  };
  const bytes=rel=>fs.readFileSync(target(rel));
  const match=(rel,expected)=>assert.ok(bytes(rel).equals(expected),'Unexpected file '+rel+'; refusing overwrite');
  const sourceMatch=(rel,hash)=>assert.equal(sum(lf(bytes(rel))),hash,'Unsupported source '+rel);
  for(const rel of [original,v1,...additions,obs+'models/features.mjs'])
    assert.equal(sum(read(rel)),hashes[rel],'Damaged package file '+rel);
  sourceMatch(obs+'director.mjs','6d080dacc071eeacd6cd7fde0e48bcef43cb5e8768f8f378b546aa0a1ecf267b');
  sourceMatch(obs+'models/features.mjs',hashes[obs+'models/features.mjs']);
  const builtin=ck+'fluent_kill_transformer.json';
  const baseline=JSON.parse(read('evaluation/runtime-lock.json')).baselines['fluent_kill_transformer.json'];
  assert.ok([sum(bytes(builtin)),sum(lf(bytes(builtin)))].includes(baseline),'Unexpected bundled baseline model');
  const installed=['--verify','--restore','--downgrade'].includes(mode);
  const upgrade=mode==='--upgrade'||(mode==='--check'&&bytes(original).equals(read(v1)));
  const old=installed||upgrade?bytes(backup):bytes(original);
  assert.equal(sum(lf(old)),hashes[backup],'Original predictor has local changes or a different revision');
  const content=rel=>rel===backup?old:read(rel);
  const createdFiles=upgrade||mode==='--downgrade'?extra:additions;
  if(installed){
    for(const rel of [original,...additions])match(rel,content(rel));
  }else{
    if(upgrade){
      match(original,read(v1));
      for(const rel of legacy)match(rel,content(rel));
    }
    for(const rel of createdFiles)assert.ok(!fs.existsSync(target(rel)),'Already exists: '+rel);
  }
  if(mode==='--check'||mode==='--verify'){
    console.log(mode+' OK | '+(installed?'V2':upgrade?'V1, use --upgrade':'original, use --apply'));
    return;
  }
  function swapPredictor(before,after){
    const tmp=target(obs+'.yuzi-'+randomUUID()+'.tmp');
    fs.writeFileSync(tmp,after,{flag:'wx'});
    try{match(original,before);fs.renameSync(tmp,target(original));}
    finally{if(fs.existsSync(tmp)&&fs.readFileSync(tmp).equals(after))fs.unlinkSync(tmp);}
  }
  const removeAdded=rel=>{match(rel,content(rel));fs.unlinkSync(target(rel));};
  if(mode==='--apply'||mode==='--upgrade'){
    const created=[];
    try{
      for(const rel of createdFiles){
        fs.writeFileSync(target(rel),content(rel),{flag:'wx'});
        created.push(rel);
        match(rel,content(rel));
      }
      swapPredictor(upgrade?read(v1):old,read(original));
    }catch(e){
      for(const rel of created.reverse())removeAdded(rel);
      throw e;
    }
    console.log('Applied. Select YuziCup × FluentStudio · Dual 112/192 in the source build.');
  }else{
    const restore=mode==='--downgrade'?read(v1):old;
    swapPredictor(read(original),restore);
    for(const rel of [...createdFiles].reverse())removeAdded(rel);
    match(original,restore);
    console.log(mode==='--downgrade'?'Restored V1.':'Restored original source.');
  }
}
try{main()}catch(e){console.error(e.message);process.exitCode=1;}
