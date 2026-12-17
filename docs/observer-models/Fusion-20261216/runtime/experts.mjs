import {encode,linearVec,gelu,sigmoid} from './encoder.mjs';
import {buildTickFeatures} from './features.mjs';
export function forestScore(forest, x) {
  let sum = 0;
  for (const t of forest.trees) {
    let j=0;
    while(t.left[j]!==-1) j=x[t.feature[j]]<=t.threshold[j]?t.left[j]:t.right[j];
    const [a,b]=t.value[j];sum+=b/(a+b);
  }
  return sum/forest.trees.length;
}
export function scoreHead(hidden,i,W) {
  const h=linearVec(hidden,i*64,64,W.head_fc1).map(gelu);
  const logit=linearVec(h,0,h.length,W.head_fc2)[0];
  return [Math.fround(sigmoid(logit)),logit];
}
export function expertFrame(experts,frame,original=null) {
  const {features,aliveMask,teamIds}=frame.features?frame:buildTickFeatures(frame.players,frame.bomb);
  if(features.length!==200||aliveMask.length!==10||teamIds.length!==10||frame.legacy.length!==10||frame.history.length!==10)throw Error('Frame shape mismatch');
  const h=encode(experts.transformer,features,aliveMask,teamIds);
  const rows=[];
  for(let i=0;i<10;i++){
    if(!aliveMask[i]){rows.push(null);continue;}
    const [fluent,logit]=scoreHead(h,i,experts.transformer.weights);
    const legacy=frame.legacy[i], hist=frame.history[i];
    if((legacy!==null&&legacy.length!==9)||hist.length!==5)throw Error('Input length mismatch');
    const lx=legacy?legacy.slice(1):Array(8).fill(0);
    const forest=legacy?forestScore(experts.forest,lx):0;
    const x=[fluent,logit,forest,legacy?1:0,legacy?legacy[0]:0,...lx,...hist,...features.slice(i*20,i*20+20),...h.slice(i*64,i*64+64)];
    if(x.length!==102||!x.every(Number.isFinite))throw Error('Nonfinite features');
    rows.push({x,original:original?scoreHead(h,i,original)[0]:null});
  }
  return rows;
}
