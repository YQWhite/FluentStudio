/**
 * Offline dual outcome scorer. All arrays use CT slots 1..5 then T slots 6..10.
 * This file never starts the game, installs a checkpoint, or switches a camera.
 */
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import readline from 'node:readline';
import {expertFrame} from './experts.mjs';
import {sigmoid} from './encoder.mjs';
const builtIn=new URL('../fusion.json',import.meta.url);
function matFeat(x,matrix,bias){
  const z=Float32Array.from(bias);
  for(let i=0;i<x.length;i++){
    const row=matrix[i],v=x[i];
    for(let j=0;j<z.length;j++)z[j]+=v*row[j];
  }
  return z;
}
function leaky(a){
  for(let i=0;i<a.length;i++)if(a[i]<0)a[i]*=.1;
  return a;
}
export function scoreVector(joint,vector){
  const n=joint.mean.length;
  if(vector.length!==n || !vector.every(Number.isFinite))throw Error('Expected a finite 102-value vector');
  const x=new Float32Array(n);
  for(let i=0;i<n;i++){
    const centered=Math.fround(Math.fround(vector[i])-joint.mean[i]);
    x[i]=Math.max(-7,Math.min(7,centered/joint.std[i]));
  }
  let e=0,k=0;
  for(const {params:[w1,b1,w2,b2,w3,b3,skip]} of joint.members){
    const a=leaky(matFeat(x,w1,b1));
    const b=leaky(matFeat(a,w2,b2));
    const pair=matFeat(x,skip,matFeat(b,w3,b3));
    const pe=sigmoid(pair[0]);
    e+=pe;k+=pe*sigmoid(pair[1]);
  }
  const probs=[e/joint.members.length,k/joint.members.length];
  if(!(0<=probs[1] && probs[1]<=probs[0] && probs[0]<=1)) throw Error('Invalid output');
  return probs;
}
export function loadFusion(filename=builtIn){
  const m=JSON.parse(fs.readFileSync(filename,'utf8'));
  if(m.format!=='yuzibei-fluent-dual-v1'||m.joint.members.length!==3||m.joint.mean.length!==102||
     m.experts.forest.trees.length!==120 || m.experts.transformer.feature_names.length!==20 ||
     m.windows.engagement!==192||m.windows.kill!==112)throw Error('Unrecognized fusion checkpoint');
  return {
    tickrate:m.tickrate,windows:m.windows,
    predict(frame){
      if(!Array.isArray(frame.legacy)||!Array.isArray(frame.history)||frame.history.some(h=>!Array.isArray(h)||h.length!==5||h.some(v=>!(Number.isFinite(v)&&v>=0&&v<=1))))throw Error('Missing event history or invalid shape');
      if(frame.features){
        if(frame.features.length!==200||!frame.features.every(Number.isFinite)||frame.aliveMask.length!==10||frame.teamIds.length!==10||
          frame.teamIds.some((v,i)=>v!==(i<5?0:1))||frame.aliveMask.some(v=>v!==0&&v!==1))throw Error('Invalid native feature frame');
      }else if(!Array.isArray(frame.players)||frame.players.length!==10||frame.players.some((p,i)=>p.team_num!==(i<5?3:2)))throw Error('Expected 10 slots ordered CT then T');
      const r=expertFrame(m.experts,frame);
      return r.map((v,i)=>{
        const [pEngage,pKill]=v?scoreVector(m.joint,v.x):[0,0];
        return {slot:i+1,alive:!!v,legacyAvailable:!!(v&&v.x[3]),pEngage,pKill};
      });
    }
  };
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const model=loadFusion();
  if(process.argv[2]==='--stdin'){
    const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
    for await(const line of lines){
      if(line.trim())process.stdout.write(JSON.stringify(model.predict(JSON.parse(line)))+'\n');
    }
  }else{
    const input=process.argv[2]||new URL('../example.json',import.meta.url);
    const data=JSON.parse(fs.readFileSync(input,'utf8').replace(/^\uFEFF/,''));
    console.log(JSON.stringify(model.predict(data.frame??data),null,2));
  }
}
