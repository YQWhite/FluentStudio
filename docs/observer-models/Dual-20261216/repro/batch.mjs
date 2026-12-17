import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {combine,checkDual} from '../server/observer/models/yuzi-dual.mjs';
const model=JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'../observer-assets/models/checkpoints/yuzi_dual_112_192.json')));
if(!checkDual(model))throw Error('checkpoint mismatch');
const raw=fs.readFileSync(0);
const values=new Float32Array(raw.buffer,raw.byteOffset,raw.byteLength/4);
if(values.length%380!==0)throw Error('truncated');
const out=new Float64Array(values.length/38*3);
for(let b=0;b<values.length;b+=380){
  const rows=Array.from({length:10},(_,j)=>{
    let p=b+38*j;
    return values[p]===1?Array.from(values.subarray(p+1,p+38)):null;
  });
  const val=combine(model.yuzibeiDual,rows);
  for(let j=0;j<10;j++){
    let q=(b/38+j)*3;
    if(val[j]){out[q]=val[j].engage192;out[q+1]=val[j].kill112;out[q+2]=val[j].priority;}
  }
}
process.stdout.write(Buffer.from(out.buffer));
