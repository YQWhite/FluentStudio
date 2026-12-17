import fs from 'node:fs';
import {expertFrame} from './deliver/runtime/experts.mjs';
const load=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const experts=load('cache/experts.json'),base=load('cache/old_head.json');
const input=JSON.parse(fs.readFileSync(0,'utf8'));
const buf=new Float32Array(input.length*10*104);
let k=0;
for(const frame of input){
  const rows=expertFrame(experts,frame,base);
  for(const row of rows){
    if(row){buf[k]=1;buf[k+1]=row.original;buf.set(row.x,k+2)}
    k+=104;
  }
}
fs.writeFileSync(process.argv[2],Buffer.from(buf.buffer),{flag:'w'});
